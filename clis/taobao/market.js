import { cli, Strategy } from '@jackwener/opencli/registry';
import { AuthRequiredError, CliError } from '@jackwener/opencli/errors';

function extractItemIdFromAttrs({ id = '', spmActId = '', dataNid = '', href = '' } = {}) {
  const candidates = [id, spmActId, dataNid];
  for (const raw of candidates) {
    const s = String(raw || '').trim();
    const m = s.match(/^(?:item_id_)?(\d{8,16})$/);
    if (m) return m[1];
  }
  const h = String(href || '');
  const hm = h.match(/[?&](?:id|item_id|itemId|nid)=(\d{8,16})/);
  return hm ? hm[1] : null;
}

function normalizeMarketItemUrl(rawHref, itemId) {
  const id = String(itemId || '').trim();
  const h = String(rawHref || '').trim();
  const normalized = h.startsWith('//') ? 'https:' + h : h;
  if (/^https?:\/\/(?:item\.taobao\.com|detail\.tmall\.com|detail\.tmall\.hk|chaoshi\.detail\.tmall\.com)\/item\.htm/i.test(normalized)) {
    try {
      const u = new URL(normalized);
      return `https://${u.hostname.toLowerCase()}/item.htm?id=${encodeURIComponent(id)}`;
    } catch {
      // fall through
    }
  }
  return `https://item.taobao.com/item.htm?id=${encodeURIComponent(id)}`;
}

// This check is local to the existing document. Never request a guessed page
// after a failed click, a login redirect or a challenge.
function searchStatus(query, expectedPage, switching) {
  const href = new URL(window.location.href);
  const title = document.title || '';
  const text = document.body?.innerText || '';
  const challenge = Array.from(
    document.querySelectorAll('#nc_1_wrapper, .nc-container, #nocaptcha, #baxia-dialog-content, #punish')
  ).some((node) => {
    if (node.closest('[hidden], [aria-hidden="true"]')) return false;
    const style = getComputedStyle(node),
      rect = node.getBoundingClientRect();
    return style.visibility !== 'hidden' && Number(style.opacity || 1) > 0 && rect.width > 0 && rect.height > 0;
  });
  if (
    /^(sec|verify)\.(taobao|tmall)\.com$/i.test(href.hostname) ||
    /\/(punish|captcha|verify)(\/|$)/i.test(href.pathname) ||
    href.searchParams.has('_____tmd_____') ||
    href.searchParams.has('x5sec') ||
    /安全验证|滑块验证|访问受限|账户异常|帐号异常|账号异常|captcha|security verification/i.test(title) ||
    /按住滑块|RGV587|滑动滑块完成验证/.test(text) ||
    challenge
  )
    return 'blocked';
  if (
    /^(login|passport)\.(taobao|tmall|alibaba)\.com$/i.test(href.hostname) ||
    /^(登录|登入)(\s|[-_—]|$)/.test(title) ||
    (/亲，请登录|登录后查看/.test(text) && !/所有宝贝|综合/.test(text))
  )
    return 'login';
  if (href.protocol !== 'https:' || href.hostname !== 's.taobao.com' || href.pathname !== '/search')
    return 'unexpected';
  if (query != null && (href.searchParams.getAll('q').length !== 1 || href.searchParams.get('q') !== query)) {
    return 'query_changed';
  }
  if (expectedPage != null) {
    const marker = document.querySelector(
      '.next-pagination-item.next-current, .ant-pagination-item-active, nav [aria-current="page"]'
    );
    const pageNumbers = [...href.searchParams.getAll('page'), ...href.searchParams.getAll('pageNum')];
    if (marker) pageNumbers.push((marker.innerText || '').trim());
    if (!pageNumbers.length && expectedPage > 1) return 'page_unknown';
    for (const value of pageNumbers) {
      if (!/^[1-9]\d*$/.test(value)) return 'page_unknown';
      if (Number(value) === expectedPage) continue;
      if (switching && Number(value) === expectedPage - 1) return 'pending';
      return 'page_changed';
    }
  }
  if (/没有找到相关商品|暂无相关商品|没有找到相关宝贝|没有找到符合.{0,15}的商品/.test(text)) return 'empty';
  if (/没有更多了|没有更多商品|已显示全部结果|已经到底了/.test(text)) return 'last';
  return 'ok';
}

async function checkSearch(page, query, expectedPage, switching = false) {
  const args = JSON.stringify([query, expectedPage, switching]);
  const status = await page.evaluate('(' + searchStatus.toString() + ')(...' + args + ')');
  return validateSearch(status, query != null);
}

function validateSearch(status, requireResults) {
  if (status === 'blocked')
    throw new CliError(
      'SECURITY_BLOCK',
      '淘宝要求人工验证，已停止整次搜索',
      '在浏览器中完成验证后再手动继续，当前结果可能不完整。'
    );
  if (status === 'login') throw new AuthRequiredError('taobao.com', '搜索需要已登录的淘宝会话');
  if (status === 'query_changed') throw new CliError('MARKET_QUERY_MISMATCH', '搜索词已改变，已停止搜索');
  if (status === 'page_changed' || status === 'page_unknown') {
    throw new CliError('PAGINATION_UNCONFIRMED', '无法确认当前页码，已停止搜索');
  }
  if (requireResults && !['ok', 'empty', 'last', 'pending'].includes(status)) {
    throw new CliError('MARKET_NOT_READY', '当前页面不再是淘宝搜索结果');
  }
  return status;
}

// On navigation OpenCLI may replay evaluate(). A second click could skip a page.
async function clickNextOnce(page, query, expression) {
  if (typeof page.evaluateOnce !== 'function') {
    throw new CliError('SINGLE_EXECUTION_REQUIRED', '当前浏览器桥无法保证单次操作，已停止翻页');
  }
  let outcome;
  try {
    outcome = await page.evaluateOnce(expression);
  } catch {
    await checkSearch(page, query);
    throw new CliError('PAGINATION_UNCONFIRMED', '无法确认翻页结果，已停止，不重复点击');
  }
  if (typeof outcome === 'object' && outcome?.guard) validateSearch(outcome.guard, true);
  return outcome;
}

// Page count and item count are independent. A card count per page is not a limit.
function searchBounds(kwargs) {
  function positive(value, max = Number.MAX_SAFE_INTEGER) {
    if (value == null) return null;
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < 1 || n > max) {
      throw new CliError('INVALID_PAGINATION', '页数和上限须为 1 到 20 的整数，商品数必须为正整数');
    }
    return n;
  }
  const pages = positive(kwargs.pages, 20);
  const cap = positive(kwargs['max-pages'] ?? kwargs.maxPages, 20);
  const requestedLimit = positive(kwargs.limit);
  const defaultSearch = !kwargs.all && pages == null && requestedLimit == null;
  const maxPages = Math.min(pages ?? (defaultSearch ? 3 : cap ?? 10), cap ?? 20);
  const limit = requestedLimit ?? (defaultSearch ? 80 : null);
  return { maxPages, limit };
}

export const command = cli({
  site: 'taobao',
  name: 'market',
  access: 'read',
  description: '搜索淘宝全网在售商品进行市场调研与价格分析 (默认多页翻页抓取，覆盖热卖榜与自然商品卡片，支持排序、价格区间与频道筛选)',
  domain: 's.taobao.com',
  strategy: Strategy.COOKIE,
  browser: true,
  navigateBefore: false,
  args: [
    { name: 'query', positional: true, required: true, help: '商品搜索关键词，例如: 背带裙、充电宝' },
    { name: 'pages', type: 'int', required: false, help: '读取 1 到 20 页，未指定商品数时返回页内全部去重商品' },
    { name: 'limit', type: 'int', required: false, help: '去重后最多返回的商品数，默认搜索最多 80 件、3 页' },
    { name: 'max-pages', type: 'int', required: false, help: '硬性页数上限，1 到 20 页。与 pages 同时使用取较小值' },
    { name: 'all', type: 'bool', default: false, help: '读到末页或页数上限，默认最多 10 页。仍遵守显式 pages、limit 和 max-pages' },
    { name: 'sort', required: false, help: '排序规则: default (综合), sale-desc (销量高到低), price-asc (价格低到高), price-desc (价格高到低)' },
    { name: 'tab', required: false, help: '频道筛选: all (所有宝贝), mall (天猫)' },
    { name: 'min-price', type: 'float', required: false, help: '最低价格筛选 (元)' },
    { name: 'max-price', type: 'float', required: false, help: '最高价格筛选 (元)' },
  ],
  columns: [
    'item_id',
    'title',
    'price',
    'sales',
    'shop',
    'location',
    'badges',
    'page',
    'url',
    'image_url',
  ],
  func: async (page, kwargs) => {
    const query = String(kwargs.query || '').trim();
    if (!query) {
      throw new Error('请提供搜索关键词');
    }

    const { maxPages, limit } = searchBounds(kwargs);

    let sortParam = '';
    if (kwargs.sort === 'sale-desc' || kwargs.sort === 'sales') {
      sortParam = '&sort=sale-desc';
    } else if (kwargs.sort === 'price-asc') {
      sortParam = '&sort=price-asc';
    } else if (kwargs.sort === 'price-desc') {
      sortParam = '&sort=price-desc';
    }

    let tabParam = '';
    if (kwargs.tab === 'mall' || kwargs.tab === 'tmall') {
      tabParam = '&tab=mall';
    }

    const minPriceRaw = kwargs['min-price'] ?? kwargs.minPrice;
    const maxPriceRaw = kwargs['max-price'] ?? kwargs.maxPrice;
    const minPrice = (minPriceRaw !== undefined && minPriceRaw !== null && minPriceRaw !== '' && Number.isFinite(Number(minPriceRaw))) ? Number(minPriceRaw) : null;
    const maxPrice = (maxPriceRaw !== undefined && maxPriceRaw !== null && maxPriceRaw !== '' && Number.isFinite(Number(maxPriceRaw))) ? Number(maxPriceRaw) : null;

    let priceParam = '';
    if (minPrice !== null || maxPrice !== null) {
      priceParam = '&filter=reserve_price%5B' + (minPrice !== null ? minPrice : '') + '%2C' + (maxPrice !== null ? maxPrice : '') + '%5D';
    }

    const searchUrl = 'https://s.taobao.com/search?q=' + encodeURIComponent(query) + sortParam + tabParam + priceParam;
    const href=await page.getCurrentUrl?.();
    if (href && /^https?:\/\//.test(href)) await checkSearch(page);
    await page.goto(searchUrl);
    await page.wait(3.5);

    const allItems = [];
    const seenIds = new Set();
    for (let p = 1; p <= maxPages; p++) {
      await checkSearch(page, query, p);
      for (const ratio of [0.25, 0.5, 0.75, 1.0]) {
        await page.evaluate(`
          (() => {
            window.scrollTo(0, Math.floor(document.body.scrollHeight * ${ratio}));
          })()
        `);
        await page.wait(0.55);
        await checkSearch(page, query, p);
      }

      const pageItems = await page.evaluate(`
        (() => {
          const results = [];
          const seenInPage = new Set();

          function extractCard(node, explicitItemId, rawHref) {
            const itemId = explicitItemId;
            if (!itemId || seenInPage.has(itemId)) return;

            let card = node.matches && node.matches('[id^="item_id_"], [class*="doubleCardWrapper"], [class*="Card--"]')
              ? node
              : (node.closest('[id^="item_id_"], [class*="doubleCardWrapper"], [class*="Card--"], [class*="item--"], [class*="itemWrapper"]') || node.parentElement);
            for (let i = 0; i < 4 && card && card.innerText && card.innerText.length < 30; i++) {
              if (card.parentElement) card = card.parentElement;
            }

            const cardText = card ? card.innerText : (node.innerText || '');
            if (!cardText || cardText.length < 10) return;

            let title = '';
            const titleEl = card ? card.querySelector('[class*="title--"], [class*="Title--"], [class*="itemTitle"], h3, h4') : null;
            if (titleEl && titleEl.innerText.trim()) {
              title = titleEl.innerText.trim();
            } else {
              const lines = cardText.split('\\n').map(s => s.trim()).filter(Boolean);
              const textLines = lines.filter(l => !l.startsWith('¥') && !l.startsWith('￥') && !l.includes('人付款') && l.length > 5);
              title = textLines[0] || lines[0] || '';
            }
            if (!title) return;

            let price = '0';
            const intEl = card ? card.querySelector('[class*="priceInt--"], [class*="PriceInt--"]') : null;
            const floatEl = card ? card.querySelector('[class*="priceFloat--"], [class*="PriceFloat--"]') : null;
            if (intEl && intEl.innerText.trim()) {
              price = intEl.innerText.trim() + (floatEl ? floatEl.innerText.trim() : '');
            } else {
              const priceEl = card ? card.querySelector('[class*="priceWrapper--"], [class*="price--"], [class*="Price--"], [class*="mainPrice"]') : null;
              const textToMatch = priceEl ? priceEl.innerText : cardText;
              const priceMatch = textToMatch.match(/[¥￥]\\s*([\\d.]+)/);
              if (priceMatch) {
                price = priceMatch[1];
              }
            }

            let sales = '0人付款';
            const salesMatch = cardText.match(/(\\d+(?:\\.\\d+)?[万kw]?\\+?)\\s*人付款|(\\d+(?:\\.\\d+)?[万kw]?\\+?)\\s*人收货|已售\\s*(\\d+(?:\\.\\d+)?[万kw]?\\+?)/);
            if (salesMatch) {
              sales = salesMatch[0];
            }

            let shop = '淘宝店铺';
            const shopEl = card ? card.querySelector('[class*="shopNameText--"], [class*="ShopInfo--"], [class*="shopName--"], [class*="shop--"], a[href*="shop.taobao.com"], a[href*="store.taobao.com"]') : null;
            if (shopEl && shopEl.innerText.trim()) {
              shop = shopEl.innerText.trim();
            } else {
              const lines = cardText.split('\\n').map(s => s.trim()).filter(Boolean);
              const shopLine = lines.find(l => l.includes('旗舰店') || l.includes('专营店') || l.includes('企业店') || l.includes('达人店') || l.includes('老店') || l.includes('店'));
              if (shopLine) shop = shopLine;
            }
            shop = shop.replace(/^买过的店\\s*/, '').replace(/[\\r\\n]+/g, ' ').trim();

            let location = '';
            const locMatch = cardText.match(/(北京|上海|天津|重庆|河北|山西|辽宁|吉林|黑龙江|江苏|浙江|安徽|福建|江西|山东|河南|湖北|湖南|广东|海南|四川|贵州|云南|陕西|甘肃|青海|台湾|内蒙古|广西|西藏|宁夏|新疆|香港|澳门)(?:[ \\t]+[\\u4e00-\\u9fa5]+)?/);
            if (locMatch) {
              location = locMatch[0].replace(/[\\r\\n]+/g, ' ').replace(/\\s*(包邮|官方立减|退货宝|双11|公益宝贝).*/g, '').trim();
            }

            const badges = [];
            if (/热卖|榜/.test(cardText)) badges.push('热卖榜');
            if (/百亿补贴/.test(cardText)) badges.push('百亿补贴');
            if (/双11/.test(cardText)) badges.push('双11');
            if (/退货宝/.test(cardText)) badges.push('退货宝');
            if (/包邮/.test(cardText)) badges.push('包邮');
            if (/官方立减/.test(cardText)) badges.push('官方立减');
            if (/ifashion/i.test(cardText)) badges.push('ifashion');
            if (/3期|免息/.test(cardText)) badges.push('分期免息');
            if (/公益宝贝/.test(cardText)) badges.push('公益宝贝');

            let detailUrl = String(rawHref || '');
            if (detailUrl.startsWith('//')) detailUrl = 'https:' + detailUrl;
            const isDirectItem = /^https?:\\/\\/(?:item\\.taobao\\.com|detail\\.tmall\\.com|detail\\.tmall\\.hk|chaoshi\\.detail\\.tmall\\.com)\\/item\\.htm/i.test(detailUrl);
            if (!isDirectItem) {
              const isTmallCard = /天猫|旗舰店|官方旗舰/.test(shop) && /tmall/i.test(card?.innerHTML || '');
              detailUrl = (isTmallCard ? 'https://detail.tmall.com/item.htm?id=' : 'https://item.taobao.com/item.htm?id=') + itemId;
            }

            let imageUrl = '';
            const imgEl = card ? card.querySelector('img[src*="alicdn"], img[src*="taobaocdn"], img[data-src*="alicdn"], img[class*="mainPic"], img[class*="pic"], img') : null;
            if (imgEl) {
              let src = imgEl.getAttribute('data-src') || imgEl.getAttribute('data-ks-lazyload') || imgEl.getAttribute('data-lazyload-src') || imgEl.getAttribute('src') || '';
              if (src.startsWith('data:image') || src.includes('clear.png') || src.includes('blank.gif')) {
                src = imgEl.getAttribute('data-src') || imgEl.getAttribute('data-ks-lazyload') || imgEl.getAttribute('data-lazyload-src') || '';
              }
              if (src) {
                let cleanSrc = src.startsWith('//') ? 'https:' + src : src;
                cleanSrc = cleanSrc.replace(/(\\.(?:jpe?g|png|gif))_.+$/i, '$1');
                imageUrl = cleanSrc;
              }
            }

            seenInPage.add(itemId);
            results.push({
              item_id: itemId,
              title: title.slice(0, 150),
              price: price,
              sales: sales,
              shop: shop,
              location: location,
              badges: badges.join(' | '),
              url: detailUrl,
              image_url: imageUrl,
            });
          }

          // Pass 1: Unified Taobao 2025/2026 search cards carrying id="item_id_<id>" (covers hot-ranked & simba-wrapped listings as well as organic cards)
          const idCards = Array.from(document.querySelectorAll('[id^="item_id_"], [data-spm-act-id]'));
          for (const el of idCards) {
            const idAttr = (el.getAttribute('id') || '').trim();
            const spmAttr = (el.getAttribute('data-spm-act-id') || '').trim();
            const m = idAttr.match(/^item_id_(\\d{8,16})$/) || spmAttr.match(/^(\\d{8,16})$/);
            if (!m) continue;
            const href = el.getAttribute('href') || (el.querySelector('a[href]') ? el.querySelector('a[href]').getAttribute('href') : '') || '';
            extractCard(el, m[1], href);
          }

          // Pass 2: Direct item.taobao.com / detail.tmall.com links fallback
          const links = Array.from(document.querySelectorAll('a[href*="item.taobao.com/item.htm"], a[href*="detail.tmall.com/item.htm"], a[href*="detail.tmall.hk/"], a[href*="chaoshi.detail.tmall.com/item.htm"], a[href*="yao.95095.com/"]'));
          for (const a of links) {
            const href = a.getAttribute('href') || '';
            const idMatch = href.match(/[?&]id=(\\d{8,16})/);
            if (!idMatch) continue;
            extractCard(a, idMatch[1], href);
          }

          return results;
        })()
      `);

      const status = await checkSearch(page, query, p);
      if (!pageItems.length) {
        if (p===1 && status==='empty') break;
        throw new CliError('MARKET_NOT_READY','第 '+p+' 页未读取到可确认的商品，不能视为无结果');
      }
      const prevTotal = allItems.length;
      for (const item of pageItems) {
        if (!seenIds.has(item.item_id)) {
          seenIds.add(item.item_id);
          allItems.push({
            ...item,
            page: p,
            url: normalizeMarketItemUrl(item.url, item.item_id),
          });
        }
      }
      if (allItems.length === prevTotal) {
        throw new CliError('PAGINATION_STALLED','翻页后没有新增商品，未完成第 '+p+' 页');
      }
      if ((limit != null && allItems.length >= limit) || p >= maxPages || status === 'last') break;

      const hasNext = await clickNextOnce(page, query, `
        (() => {
          const guard = (${searchStatus.toString()})(${JSON.stringify(query)}, ${p}, false);
          if (guard === 'last') return 'last';
          if (guard !== 'ok') return { guard };
          const selectors = [
            'button.next-pagination-item.next-next',
            '.next-pagination-item.next-next button',
            '.next-pagination-item.next-next a',
            '.next-pagination-item.next-next',
            'button.next-next',
            '.next-pagination-item-next',
            'button[aria-label="下一页"]',
            'button[aria-label="Next Page"]',
            '.ant-pagination-next button',
          ];
          let nextBtn = null;
          for (const s of selectors) {
            const el = document.querySelector(s);
            if (el) {
              nextBtn = el;
              break;
            }
          }
          if (!nextBtn) {
            const allBtns = Array.from(document.querySelectorAll('button, a, div[role="button"], span.next'));
            nextBtn = allBtns.find(el => el.innerText && (el.innerText.trim() === '下一页' || (el.innerText.trim().includes('下一页') && el.innerText.trim().length <= 6)));
          }
          if (nextBtn) {
            const container = nextBtn.closest('.next-pagination-item, .ant-pagination-next') || nextBtn;
            const isDisabled = nextBtn.disabled || container.disabled ||
              container.classList.contains('next-disabled') ||
              nextBtn.classList.contains('next-btn-disabled') ||
              nextBtn.classList.contains('next-disabled') ||
              container.classList.contains('ant-pagination-disabled') ||
              nextBtn.classList.contains('disabled') ||
              (nextBtn.getAttribute('aria-disabled') === 'true') ||
              container.classList.contains('disabled') ||
              (container.getAttribute('aria-disabled') === 'true');
            if (!isDisabled) {
              nextBtn.scrollIntoView({ block: 'center' });
              nextBtn.click();
              return 'clicked';
            }
            return 'last';
          }
          return 'missing';
        })()
      `);

      await checkSearch(page, query);
      if (hasNext === 'last') break;
      if (hasNext === 'clicked') {
        let flipped = false;
        for (let waitStep = 0; waitStep < 12; waitStep++) {
          await page.wait(0.6);
          const state = await checkSearch(page, query, p + 1, true);
          if (state !== 'pending') {
            flipped = true;
            await page.wait(0.8);
            break;
          }
        }
        if (!flipped) {
          throw new CliError('PAGINATION_STALLED','下一页未切换，已停止搜索');
        }
      } else {
        throw new CliError('PAGINATION_UNCONFIRMED','不能确认第 '+p+' 页是否末页，已停止搜索',
          '核对搜索页状态，只需当前页时可指定 --pages 1。');
      }
    }

    return limit == null ? allItems : allItems.slice(0, limit);
  },
});

export const __test__ = {
  extractItemIdFromAttrs,
  normalizeMarketItemUrl,
};
