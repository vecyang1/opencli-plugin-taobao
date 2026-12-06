import { cli, Strategy } from '@jackwener/opencli/registry';
import { AuthRequiredError } from '@jackwener/opencli/errors';

const EMPTY_ORDER_MARKERS = [
  '没有找到符合条件的订单',
  '暂无订单',
  '暂时还没有购买任何宝贝',
];

function isEmptyOrderPageText(text) {
  const raw = String(text || '');
  return EMPTY_ORDER_MARKERS.some((marker) => raw.includes(marker));
}

function evaluateAuthHydrationProbe(probe) {
  if (!probe) return { isAuth: false, ready: false };
  const isAuth = Boolean(probe.hasShell || probe.hasOrders || probe.hasEmpty);
  const ready = Boolean(probe.hasOrders || probe.hasEmpty);
  return { isAuth, ready };
}

function shouldThrowUnhydrated({ pageIndex, pageOrdersLength, startPage, query, statusFilter, emptyState }) {
  return pageIndex === 1 && pageOrdersLength === 0 && startPage === 1 && !query && !statusFilter && !emptyState;
}

export const command = cli({
  site: 'taobao',
  name: 'orders',
  access: 'read',
  description: '获取淘宝已买到的宝贝 / 历史订单列表 (支持跨页翻页拉取、关键词搜索、状态过滤)',
  domain: 'buyertrade.taobao.com',
  strategy: Strategy.COOKIE,
  browser: true,
  navigateBefore: false,
  args: [
    { name: 'query', positional: true, required: false, help: '按商品名称、店铺名或订单号搜索筛选' },
    { name: 'page', type: 'int', default: 1, help: '从第几页开始拉取 (默认第 1 页, 支持跳转任意历史页)' },
    { name: 'pages', type: 'int', default: 1, help: '翻页抓取的总页数 (默认 1 页 = 30条, 设为 5 可拉取 150条)' },
    { name: 'limit', type: 'int', default: 50, help: '返回的最大订单数量' },
    { name: 'all', type: 'bool', default: false, help: '是否全量翻页拉取全部历史订单 (遍历至最后一页, 最多 200 页)' },
    { name: 'status', required: false, help: '按订单状态筛选 (如: 交易成功, 待发货, 待收货, 待付款)' },
  ],
  columns: [
    'order_date',
    'shop',
    'status',
    'title',
    'spec',
    'price',
    'quantity',
    'total_paid',
    'payment_method',
    'order_id'
  ],
  func: async (page, kwargs) => {
    const startPage = kwargs.page || 1;
    const maxPages = kwargs.all ? 200 : (kwargs.pages || 1);
    const query = (kwargs.query || '').trim().toLowerCase();
    const statusFilter = (kwargs.status || '').trim();
    const limit = kwargs.all ? 10000 : (kwargs.limit || 50);

    await page.goto('https://buyertrade.taobao.com/trade/itemlist/list_bought_items.htm');

    // Poll for SPA hydration & SSO bounce completion (up to 15s), waiting for actual order rows or explicit empty state
    let isAuth = false;
    const authPollStart = Date.now();
    await page.wait(1.0);
    while (Date.now() - authPollStart < 15000) {
      const probe = await page.evaluate(`
        (() => {
          const href = window.location.href || '';
          const text = document.body?.innerText || '';
          const hasShell = text.includes('已买到的宝贝') || text.includes('所有订单');
          const hasOrders = /订单号:\\s*\\d+/.test(text);
          const hasEmpty = text.includes('没有找到符合条件的订单') || text.includes('暂无订单') || text.includes('暂时还没有购买任何宝贝');
          const isLogin = href.includes('login.taobao.com') || href.includes('passport.taobao.com');
          return { hasShell, hasOrders, hasEmpty, isLogin };
        })()
      `);
      const status = evaluateAuthHydrationProbe(probe);
      if (status.isAuth) {
        isAuth = true;
        if (status.ready) {
          break;
        }
      }
      if (probe && probe.isLogin && Date.now() - authPollStart >= 3000) {
        break;
      }
      await page.wait(0.5);
    }

    if (!isAuth) {
      throw new AuthRequiredError('淘宝已买到的宝贝需要已登录的浏览器会话');
    }

    // Jump to startPage if requested
    if (startPage > 1) {
      const topIdBeforeJump = await page.evaluate(`
        (() => {
          const m = (document.body?.innerText || '').match(/订单号:\\s*(\\d+)/);
          return m ? m[1] : '';
        })()
      `);

      const jumped = await page.evaluate(`
        ((target) => {
          const item = document.querySelector('.ant-pagination-item[title="' + target + '"], .ant-pagination-item-' + target + ', li[title="' + target + '"]');
          if (item) {
            item.click();
            return true;
          }
          const jumper = document.querySelector('.ant-pagination-options-quick-jumper input, .next-pagination-jump-input input');
          if (jumper) {
            jumper.focus();
            jumper.value = target;
            jumper.dispatchEvent(new Event('input', { bubbles: true }));
            jumper.dispatchEvent(new Event('change', { bubbles: true }));
            jumper.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
            jumper.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
            const goBtn = jumper.parentElement?.querySelector('button, .ant-pagination-options-quick-jumper-button');
            if (goBtn) goBtn.click();
            return true;
          }
          return false;
        })(${startPage})
      `);

      if (jumped) {
        let waitJump = 0;
        while (waitJump < 3000) {
          await page.wait(0.2);
          waitJump += 200;
          const topIdAfter = await page.evaluate(`
            (() => {
              const m = (document.body?.innerText || '').match(/订单号:\\s*(\\d+)/);
              return m ? m[1] : '';
            })()
          `);
          if (topIdAfter && topIdAfter !== topIdBeforeJump) break;
        }
      }
    }

    const allOrders = [];

    for (let p = 1; p <= maxPages; p++) {
      const pageOrders = await page.evaluate(`
        (() => {
          const text = document.body?.innerText || '';
          const parts = text.split(/(?=\\d{4}-\\d{2}-\\d{2}\\s*\\n\\s*订单号:)/);

          const parsedOrders = [];
          for (const p of parts) {
            const lines = p.split('\\n').map(s => s.trim()).filter(Boolean);
            const orderMatch = p.match(/订单号:\\s*(\\d+)/);
            const dateMatch = p.match(/(\\d{4}-\\d{2}-\\d{2})/);
            if (!orderMatch) continue;

            const orderId = orderMatch[1];
            const orderDate = dateMatch ? dateMatch[1] : '';

            // Shop name
            let shopName = '';
            const orderIdx = lines.findIndex(l => l.includes('订单号:'));
            if (orderIdx >= 0 && lines[orderIdx + 1] && !lines[orderIdx + 1].includes('订单详情')) {
              shopName = lines[orderIdx + 1];
            }

            // Status
            let status = '交易成功';
            if (p.includes('退款成功') || p.includes('交易关闭')) status = '交易关闭/已退款';
            else if (p.includes('买家已付款')) status = '买家已付款';
            else if (p.includes('待发货')) status = '待发货';
            else if (p.includes('卖家已发货')) status = '卖家已发货';
            else if (p.includes('待付款')) status = '待付款';
            else if (p.includes('待收货')) status = '待收货';
            else if (p.includes('交易成功')) status = '交易成功';

            // Payment method
            let paymentMethod = '其他/未注明';
            if (p.includes('该订单使用信用卡支付') || p.includes('信用卡支付')) {
              paymentMethod = '信用卡支付';
            } else if (p.includes('支付宝') || p.includes('Alipay')) {
              paymentMethod = '支付宝';
            } else if (p.includes('微信支付') || p.includes('WeChat')) {
              paymentMethod = '微信支付';
            } else if (p.includes('花呗')) {
              paymentMethod = '花呗';
            } else if (p.includes('手机订单')) {
              paymentMethod = '手机支付(支付宝/免密)';
            }

            // Total paid
            let total = '';
            const totalMatch = p.match(/实付款\\s*[¥￥]\\s*([\\d.]+)/);
            if (totalMatch) {
              total = totalMatch[1];
            }

            // Title & Spec
            let title = '';
            let spec = '';
            let detailIdx = lines.findIndex(l => l === '订单详情');
            if (detailIdx >= 0) {
              let cur = detailIdx + 1;
              while (cur < lines.length && (
                lines[cur] === '买家已付款' ||
                lines[cur] === '交易成功' ||
                lines[cur] === '交易关闭' ||
                lines[cur] === '卖家已发货' ||
                lines[cur] === '采购订单' ||
                lines[cur].startsWith('待发货') ||
                lines[cur].startsWith('待收货')
              )) {
                cur++;
              }
              if (cur < lines.length) {
                title = lines[cur].replace(/\\[交易快照\\]/g, '').trim();
                cur++;
                if (cur < lines.length && !lines[cur].match(/^(不支持|申请售后|退货宝|极速退款|退款|加入购物车|[¥￥]|x\\d|实付款|待发货)/)) {
                  spec = lines[cur].replace(/\\[交易快照\\]/g, '').trim();
                }
              }
            }

            // Quantity & Price
            let quantity = 1;
            const qtyMatch = p.match(/x(\\d+)/);
            if (qtyMatch) quantity = parseInt(qtyMatch[1], 10);

            const priceMatches = Array.from(p.matchAll(/[¥￥]([\\d.]+)/g)).map(m => m[1]);
            let price = priceMatches.length > 0 ? priceMatches[0] : (total || '0');

            parsedOrders.push({
              order_id: orderId,
              order_date: orderDate,
              shop: shopName,
              status: status,
              title: title.slice(0, 150),
              spec: spec.slice(0, 150),
              price: '￥' + price,
              quantity: quantity,
              total_paid: total ? '￥' + total : ('￥' + price),
              payment_method: paymentMethod
            });
          }

          return parsedOrders;
        })()
      `);

      if (p === 1 && pageOrders.length === 0 && startPage === 1 && !query && !statusFilter) {
        const emptyState = await page.evaluate(`
          (() => {
            const text = document.body?.innerText || '';
            return text.includes('没有找到符合条件的订单') || text.includes('暂无订单') || text.includes('暂时还没有购买任何宝贝');
          })()
        `);
        if (shouldThrowUnhydrated({
          pageIndex: p,
          pageOrdersLength: pageOrders.length,
          startPage,
          query,
          statusFilter,
          emptyState,
        })) {
          throw new Error('淘宝订单列表未完成水合渲染 (未检测到订单号或空状态提示)');
        }
      }

      for (const ord of pageOrders) {
        if (!allOrders.some(existing => existing.order_id === ord.order_id)) {
          allOrders.push(ord);
        }
      }

      if (allOrders.length >= limit || p >= maxPages) break;

      // Attempt click next page
      const paginationInfo = await page.evaluate(`
        (() => {
          const nextBtn = document.querySelector('.ant-pagination-next button, .ant-pagination-next .ant-pagination-item-link, .next-pagination-item-link, .pagination-next');
          const nextContainer = document.querySelector('.ant-pagination-next, .next-pagination-next');
          const isDisabled = nextContainer ? (nextContainer.classList.contains('ant-pagination-disabled') || nextContainer.classList.contains('next-disabled')) : true;

          let clicked = false;
          if (nextBtn && !isDisabled) {
            nextBtn.click();
            clicked = true;
          }
          return { clicked, isDisabled };
        })()
      `);

      if (!paginationInfo.clicked) break;

      // Smart wait: poll until the top order ID changes, or up to 3 seconds
      const prevTopId = pageOrders[0]?.order_id;
      let waited = 0;
      while (waited < 3000) {
        await page.wait(0.2);
        waited += 200;
        const newTopId = await page.evaluate(`
          (() => {
            const m = (document.body?.innerText || '').match(/订单号:\\s*(\\d+)/);
            return m ? m[1] : '';
          })()
        `);
        if (newTopId && newTopId !== prevTopId) {
          break;
        }
      }
    }

    let filtered = allOrders;
    if (query) {
      filtered = filtered.filter(o =>
        o.title.toLowerCase().includes(query) ||
        o.shop.toLowerCase().includes(query) ||
        o.order_id.includes(query) ||
        o.spec.toLowerCase().includes(query)
      );
    }

    if (statusFilter) {
      filtered = filtered.filter(o => o.status.includes(statusFilter));
    }

    return filtered.slice(0, limit);
  }
});

export const __test__ = {
  EMPTY_ORDER_MARKERS,
  isEmptyOrderPageText,
  evaluateAuthHydrationProbe,
  shouldThrowUnhydrated,
};
