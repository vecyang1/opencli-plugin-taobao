import { cli, Strategy } from '@jackwener/opencli/registry';
import { AuthRequiredError, CliError } from '@jackwener/opencli/errors';

import fs from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';

function detectTaobaoPageState() {
  const url = new URL(window.location.href);
  const title = (document.title || '').trim();
  const bodyText = document.body ? (document.body.innerText || '') : '';
  const challengeVisible = Array.from(
    document.querySelectorAll('#nocaptcha, #nc_1_wrapper, #baxia-dialog-content, #punish')
  ).some(node => {
    if (node.closest('[hidden], [aria-hidden="true"]')) return false;
    for (let parent = node; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity || 1) === 0) {
        return false;
      }
    }
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  });

  if (
    /(?:^|\/)(?:punish|captcha|verify)(?:\/|$)/i.test(url.pathname) ||
    /^(?:sec|verify)\.(?:taobao|tmall)\.com$/i.test(url.hostname) ||
    url.searchParams.has('_____tmd_____') ||
    url.searchParams.has('x5sec') ||
    /安全验证|滑块验证|访问受限|账号异常|账户异常|captcha|security verification/i.test(title) ||
    /按住滑块|RGV587|滑动滑块完成验证/.test(bodyText) ||
    challengeVisible
  ) {
    return 'blocked';
  }

  if (
    /^(?:login|passport)\.(?:taobao|tmall|alibaba)\.com$/i.test(url.hostname) ||
    /^(?:登录|登入)(?:\s|[-_—]|$)/.test(title) ||
    /\/member\/login\.jhtml$/.test(url.pathname) ||
    (bodyText.includes('亲，请登录') && !bodyText.includes('商品详情') && !bodyText.includes('宝贝详情') && !window.__ICE_APP_CONTEXT__)
  ) {
    return 'login';
  }

  if (/宝贝不存在|商品不存在|商品已下架|商品已失效|页面不存在|访问错误|页面出错/.test(title)) return 'unavailable';
  return 'ok';
}

const CANONICAL_TAOBAO_HOSTS = new Set([
  'item.taobao.com',
  'detail.tmall.com',
  'detail.tmall.hk',
  'chaoshi.detail.tmall.com',
]);

function isValidSkuId(skuId) {
  return /^\d{6,20}$/.test(String(skuId ?? '').trim());
}

function extractSkuIdFromUrl(rawUrl) {
  if (!rawUrl || !/^https?:\/\//i.test(String(rawUrl).trim())) return null;
  try {
    const u = new URL(String(rawUrl).trim());
    const val = u.searchParams.get('skuId') || u.searchParams.get('skuid') || '';
    return isValidSkuId(val) ? val.trim() : null;
  } catch {
    return null;
  }
}

function resolveCanonicalBaseUrl(itemId, ...candidateUrls) {
  let host = 'item.taobao.com';
  for (const raw of candidateUrls) {
    if (!raw || !/^https?:\/\//i.test(String(raw).trim())) continue;
    try {
      const h = new URL(String(raw).trim()).hostname.toLowerCase();
      if (CANONICAL_TAOBAO_HOSTS.has(h)) {
        host = h;
        break;
      }
    } catch {
      // ignore invalid URL candidates
    }
  }
  return `https://${host}/item.htm?id=${encodeURIComponent(String(itemId))}`;
}

function buildTaobaoSkuUrl(baseUrl, skuId) {
  if (!isValidSkuId(skuId)) return baseUrl;
  const sep = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${sep}skuId=${encodeURIComponent(String(skuId).trim())}`;
}

function pickDefaultSkuId(variants, { basePrice = 0, requestedSkuId = null, pageSkuId = null } = {}) {
  const realVariants = variants.filter((v) => v._realSkuId && isValidSkuId(v.sku_id));
  if (isValidSkuId(requestedSkuId)) return String(requestedSkuId).trim();
  if (isValidSkuId(pageSkuId)) {
    const pSku = String(pageSkuId).trim();
    if (realVariants.length === 0 || realVariants.some((v) => v.sku_id === pSku)) {
      return pSku;
    }
  }
  if (realVariants.length === 0) return null;

  const inStockCore = realVariants.filter((v) => !v.disabled && !v.is_accessory);
  const priceMatch = basePrice > 0
    ? inStockCore.find((v) => Number(v.price) > 0 && Math.abs(Number(v.price) - Number(basePrice)) < 0.01)
    : null;
  if (priceMatch) return priceMatch.sku_id;

  const pricedCore = inStockCore
    .filter((v) => Number(v.price) > 0)
    .sort((a, b) => Number(a.price) - Number(b.price));
  if (pricedCore.length > 0) return pricedCore[0].sku_id;
  if (inStockCore.length > 0) return inStockCore[0].sku_id;

  const inStockAny = realVariants.find((v) => !v.disabled);
  return inStockAny ? inStockAny.sku_id : realVariants[0].sku_id;
}

function enrichDetailWithSkuUrls(detailData, { itemId, requestedUrl = '', requestedSkuId = null } = {}) {
  if (!detailData || typeof detailData !== 'object') return detailData;
  const resolvedItemId = String(itemId || detailData.item_id || '').trim();
  const baseUrl = resolveCanonicalBaseUrl(
    resolvedItemId,
    detailData.page_url,
    detailData.base_url,
    detailData.url,
    requestedUrl
  );
  const rawVariants = Array.isArray(detailData.sku_variants) ? detailData.sku_variants : [];
  const taggedVariants = rawVariants.map((variant) => {
    const skuStr = variant?.sku_id != null ? String(variant.sku_id).trim() : '';
    const isReal = variant?.has_real_sku_id !== false && isValidSkuId(skuStr);
    return { ...variant, sku_id: skuStr || variant?.sku_id, _realSkuId: isReal };
  });

  const explicitSku = isValidSkuId(requestedSkuId)
    ? String(requestedSkuId).trim()
    : extractSkuIdFromUrl(requestedUrl);
  const pageSku = extractSkuIdFromUrl(detailData.page_url);
  const selectedSkuId = pickDefaultSkuId(taggedVariants, {
    basePrice: Number(detailData.price) || 0,
    requestedSkuId: explicitSku,
    pageSkuId: pageSku,
  });

  const skuVariants = taggedVariants.map((variant) => {
    const { has_real_sku_id: _h, _realSkuId, ...clean } = variant;
    return {
      ...clean,
      url: _realSkuId ? buildTaobaoSkuUrl(baseUrl, clean.sku_id) : baseUrl,
    };
  });

  const { page_url: _pageUrl, ...rest } = detailData;
  return {
    ...rest,
    item_id: resolvedItemId,
    base_url: baseUrl,
    selected_sku_id: selectedSkuId,
    url: buildTaobaoSkuUrl(baseUrl, selectedSkuId),
    sku_variants: skuVariants,
  };
}

function extractSellerMeta(res, domShopHref = '') {
  const seller = res?.seller || {};
  const storeCard = res?.componentsVO?.storeCardVO || {};
  const sellerIdRaw = seller.userId || seller.sellerId || storeCard.sellerId || storeCard.userId || '';
  const sellerId = /^\d+$/.test(String(sellerIdRaw).trim()) ? String(sellerIdRaw).trim() : null;

  let shopIdRaw = seller.shopId || seller.shopID || storeCard.shopId || storeCard.shopID || '';
  let shopUrlRaw = storeCard.shopUrl || storeCard.shopLink || seller.shopUrl || seller.taoShopUrl || domShopHref || '';
  if (typeof shopUrlRaw === 'string') {
    shopUrlRaw = shopUrlRaw.trim();
    if (shopUrlRaw.startsWith('//')) shopUrlRaw = 'https:' + shopUrlRaw;
    if (shopUrlRaw.startsWith('http://')) shopUrlRaw = 'https://' + shopUrlRaw.slice(7);
  } else {
    shopUrlRaw = '';
  }

  if (!shopIdRaw && shopUrlRaw) {
    const m = shopUrlRaw.match(/shop(\d+)\.(?:taobao|tmall)\.com/i);
    if (m) shopIdRaw = m[1];
  }
  const shopId = /^\d+$/.test(String(shopIdRaw).trim()) ? String(shopIdRaw).trim() : null;
  const shopUrl = /^https:\/\//i.test(shopUrlRaw)
    ? shopUrlRaw
    : (shopId ? `https://shop${shopId}.taobao.com` : null);

  return {
    seller_id: sellerId,
    shop_id: shopId,
    shop_url: shopUrl,
  };
}

function parseRateVoReviews(rateVO) {
  if (!rateVO || typeof rateVO !== 'object') return [];
  const rawItems = Array.isArray(rateVO?.group?.items)
    ? rateVO.group.items
    : (Array.isArray(rateVO?.rateList) ? rateVO.rateList : []);
  const out = [];
  for (const item of rawItems.slice(0, 20)) {
    const content = String(item?.content || item?.rateContent || item?.feedback || '').replace(/[\r\n]+/g, ' ').trim();
    if (!content) continue;
    const rawPics = Array.isArray(item?.images)
      ? item.images
      : (Array.isArray(item?.feedPicList) ? item.feedPicList : (Array.isArray(item?.pics) ? item.pics : []));
    const photos = rawPics
      .map((p) => {
        const raw = typeof p === 'string' ? p : (p?.url || p?.thumbnail || '');
        let s = String(raw || '').trim();
        if (!s || s.startsWith('data:')) return '';
        if (s.startsWith('//')) s = 'https:' + s;
        if (s.startsWith('http://')) s = 'https://' + s.slice(7);
        return s.replace(/(\.(?:jpe?g|png|gif))_.+$/i, '$1');
      })
      .filter((u) => /^https:\/\//i.test(u));
    out.push({
      user: String(item?.userName || item?.displayUserNick || item?.userNick || '淘友').slice(0, 15),
      date: String(item?.dateTime || item?.rateDate || item?.createTime || '').slice(0, 12),
      sku: String(item?.skuInfo || item?.auctionSku || '').replace(/^已购\s*/, '').replace(/[\r\n]+/g, ' ').slice(0, 60),
      content: content.slice(0, 260),
      photos: Array.from(new Set(photos)),
    });
  }
  return out;
}

const POLICY = Object.freeze({
  maxAgeMs: 90_000,
  lifetimeMs: 15 * 60_000,
  maxTargets: 20,
  perCall: 3,
  pauseSeconds: 6,
});

function targetFor(id, sku) {
  const raw = String(id ?? '').trim();
  let itemId = raw;
  let base = null;
  let fromUrl = null;
  if (/^https?:\/\//i.test(raw)) {
    let url;
    try {
      url = new URL(raw);
    } catch {
      throw new CliError('INVALID_ITEM', '无效的商品链接');
    }
    if (
      !CANONICAL_TAOBAO_HOSTS.has(url.hostname) ||
      url.username ||
      url.password ||
      url.port ||
      url.searchParams.getAll('id').length !== 1
    ) {
      throw new CliError('INVALID_ITEM', '需要单一商品的淘宝或天猫详情链接，短链先用 resolve-link 解析');
    }
    itemId = url.searchParams.get('id');
    base = url.href;
    const ids = [...url.searchParams.getAll('skuId'), ...url.searchParams.getAll('skuid')];
    if (ids.length > 1) throw new CliError('INVALID_SKU', '链接中有多个规格');
    fromUrl = ids[0];
  }
  if (!/^\d{8,16}$/.test(itemId)) throw new CliError('INVALID_ITEM', '需要 8 至 16 位商品号');
  const selected = sku ?? fromUrl;
  if (selected != null && !isValidSkuId(selected)) throw new CliError('INVALID_SKU', '需要 6 至 20 位规格号');
  const requestedSkuId = selected == null ? null : String(selected).trim();
  // Discard tracking and unrelated URL parameters. --sku overrides the URL.
  const targetUrl = buildTaobaoSkuUrl(resolveCanonicalBaseUrl(itemId, base), requestedSkuId);
  return { itemId, requestedSkuId, targetUrl };
}

// Runs inside the already-open tab. Keep URL selection distinct from observed controls.
function detailIdentity() {
  const data = window.__ICE_APP_CONTEXT__?.loaderData?.home?.data?.res;
  const item = data?.item?.itemId ?? data?.item?.id;
  const enabledSelection = (el) => {
    if (
      el.disabled ||
      el.matches?.(':disabled') ||
      el.getAttribute('aria-disabled') === 'true' ||
      el.closest?.('[aria-disabled="true"]')
    )
      return false;
    if (/^(radio|checkbox)$/i.test(el.type || '') && el.checked !== true) return false;
    return el.getAttribute('aria-checked') !== 'false' && el.getAttribute('aria-selected') !== 'false';
  };
  const values = Array.from(
    document.querySelectorAll(
      'input[name="skuId"], [data-sku-id][aria-checked="true"], [data-sku-id][aria-selected="true"]'
    )
  )
    .filter(enabledSelection)
    .map((el) => el.getAttribute('data-sku-id') || el.value);
  let ambiguous = values.some((s) => !/^\d{6,20}$/.test(s));
  const props = Array.from(
    document.querySelectorAll(
      '[data-pv][aria-checked="true"], [data-pv][aria-selected="true"], [data-pv][class^="selected--"], [data-pv][class*=" selected--"]'
    )
  )
    .filter(enabledSelection)
    .map((el) => el.getAttribute('data-pv'));
  if (props.length) {
    const choices = (data?.skuBase?.skus || []).filter((s) => {
      const parts = (s.propPath || '').split(';').filter(Boolean);
      return parts.length === props.length && parts.every((p) => props.includes(p));
    });
    if (
      choices.length !== 1 ||
      new Set(props).size !== props.length ||
      props.some((p) => !p) ||
      !/^\d{6,20}$/.test(choices[0]?.skuId)
    )
      ambiguous = true;
    else values.push(String(choices[0].skuId));
  }
  const active = [...new Set(values)];
  const matrix = data?.skuBase?.skus;
  const unique =
    active.length === 1 &&
    Array.isArray(matrix) &&
    matrix.filter((entry) => String(entry.skuId) === active[0]).length === 1;
  return {
    href: window.location.href,
    item: item == null ? null : String(item),
    sku: active[0] || null,
    unique,
    ambiguous: ambiguous || active.length > 1,
    ready: document.readyState === 'complete',
    loaded: window.performance?.timeOrigin || 0,
  };
}

function checkState(state) {
  if (state === 'blocked') {
    throw new CliError('SECURITY_BLOCK', '淘宝要求人工验证，已停止读取', '在浏览器中完成验证后再手动继续。');
  }
  if (state === 'login') throw new AuthRequiredError('taobao.com', '淘宝需要已登录的浏览器会话');
  if (state !== 'ok') throw new CliError('DETAIL_NOT_READY', '页面未就绪或商品已失效');
}

async function inspectDetail(page) {
  const state = await page.evaluate('(' + detectTaobaoPageState.toString() + ')()');
  if (state !== 'unavailable') checkState(state);
  const snap = await page.evaluate('(' + detailIdentity.toString() + ')()');
  return { ...snap, state };
}

function matchTarget(snap, target) {
  let url;
  try {
    url = new URL(snap.href);
  } catch {
    return 'ITEM_MISMATCH';
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !CANONICAL_TAOBAO_HOSTS.has(url.hostname) ||
    url.pathname !== '/item.htm' ||
    url.searchParams.getAll('id').length !== 1 ||
    url.searchParams.get('id') !== target.itemId ||
    (snap.item && snap.item !== target.itemId)
  ) {
    return 'ITEM_MISMATCH';
  }
  const variants = [...url.searchParams.getAll('skuId'), ...url.searchParams.getAll('skuid')];
  if (
    snap.ambiguous ||
    variants.length > 1 ||
    (target.requestedSkuId &&
      ((variants[0] && variants[0] !== target.requestedSkuId) || (snap.sku && snap.sku !== target.requestedSkuId)))
  ) {
    return 'SKU_MISMATCH';
  }
  return null;
}

async function openDetail(page, target, allowReuse) {
  const href = await page.getCurrentUrl?.();
  if (href && /^https?:\/\//.test(href)) {
    const snap = await inspectDetail(page);
    const age = Date.now() - snap.loaded;
    if (
      allowReuse &&
      target.requestedSkuId &&
      snap.state === 'ok' &&
      snap.ready &&
      age >= 0 &&
      age <= POLICY.maxAgeMs &&
      matchTarget(snap, target) === null &&
      snap.item === target.itemId &&
      snap.unique &&
      snap.sku === target.requestedSkuId &&
      extractSkuIdFromUrl(snap.href) === target.requestedSkuId
    )
      return 'open_page';
  }
  await page.goto(target.targetUrl);
  await page.wait(4.5);
  return 'navigation';
}

async function confirmDetail(page, target) {
  const snap = await inspectDetail(page);
  checkState(snap.state);
  if (!snap.ready) throw new CliError('DETAIL_NOT_READY', '商品页未加载完成，已停止核价');
  const mismatch = matchTarget(snap, target);
  if (mismatch) throw new CliError(mismatch, '页面与目标商品或规格不一致，停止核价');
  return snap;
}

// Browser-side parser. Accept a complete yuan amount or integral cents only.
// A malformed side or contradictory pair is not evidence for a price.
function exactPrices(...offers) {
  const prices = [];
  for (const offer of offers) {
    if (!offer) continue;
    const { priceText, priceMoney } = offer;
    const text = priceText == null ? '' : String(priceText).trim();
    const money = priceMoney == null ? '' : String(priceMoney).trim();
    if (!text && !money) continue;
    let cents;
    if (text) {
      const match = /^(?:[¥￥]\s*)?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(?:\s*元)?$/.exec(text);
      if (!match || !['number', 'string'].includes(typeof priceText)) return [];
      cents = Number(match[1].replace(/,/g, '') + (match[2] || '').padEnd(2, '0'));
    }
    if (money) {
      if (!/^\d+$/.test(money) || !['number', 'string'].includes(typeof priceMoney)) return [];
      if (cents != null && cents !== Number(money)) return [];
      cents = Number(money);
    }
    if (!Number.isSafeInteger(cents) || cents <= 0) return [];
    prices.push(cents / 100);
  }
  return prices;
}

function summarizePrice(data, target, snap, source) {
  const sku = target.requestedSkuId;
  const hits = sku ? data.sku_variants.filter((v) => v.has_real_sku_id && v.sku_id === sku) : [];
  if (sku && !hits.length) throw new CliError('SKU_NOT_FOUND', '当前商品没有可核实的目标规格');
  if (hits.length > 1) throw new CliError('SKU_AMBIGUOUS', '同一规格号在商品中出现多次，无法确认价格');
  const [hit] = hits;
  const amount = hit?.price ?? null;
  const status = !sku
    ? 'item_only'
    : hit.disabled
      ? 'disabled'
      : amount == null
        ? 'unknown'
        : data.price > 0 && data.price !== amount
          ? 'conflict'
          : !snap.unique || snap.sku !== sku || snap.item !== target.itemId || !data.price
            ? 'unconfirmed'
            : 'consistent';
  return {
    read_source: source,
    observed_at: new Date().toISOString(),
    page_loaded_at: snap.loaded ? new Date(snap.loaded).toISOString() : null,
    observed_sku_id: snap.sku,
    requested_sku_id: sku,
    requested_sku_price: amount,
    price_status: status,
  };
}

// Checkpoints are explicit, private to the local account and never reused for a normal detail read.
function parseQuoteList(kwargs) {
  const label = String(kwargs.checkpoint || '');
  if (
    !/^[a-zA-Z0-9_-]{1,48}$/.test(label) ||
    kwargs.sku ||
    kwargs.reviews ||
    kwargs.desc ||
    kwargs['reuse-page'] ||
    kwargs.reusePage
  ) {
    throw new CliError('INVALID_BATCH', '批量只接受商品号:规格号列表、英文断点名和可选的 --resume');
  }
  const raw = String(kwargs.id)
    .split(',')
    .map((k) => k.trim());
  const keys = [...new Set(raw)];
  if (keys.length > POLICY.maxTargets || keys.some((k) => !/^\d{8,16}:\d{6,20}$/.test(k))) {
    throw new CliError('INVALID_BATCH', '每批最多 ' + POLICY.maxTargets + ' 个商品号:规格号，多个用半角逗号分隔');
  }
  return { label, keys, count: raw.length };
}

function checkProgress(state, keys) {
  const now = Date.now();
  const valid =
    state &&
    Object.keys(state).length === 4 &&
    state.version === 1 &&
    JSON.stringify(state.keys) === JSON.stringify(keys) &&
    Number.isSafeInteger(state.started) &&
    state.started <= now &&
    Array.isArray(state.rows) &&
    state.rows.length <= keys.length &&
    state.rows.every((r, i) => {
      const fields = [
        'item_id',
        'sku_id',
        'price',
        'price_source',
        'requested_sku_price',
        'price_status',
        'observed_at',
        'read_source',
      ];
      const price = (n) => n === null || (Number.isFinite(n) && n > 0);
      const when = Date.parse(r?.observed_at);
      return (
        r &&
        Object.keys(r).length === fields.length &&
        fields.every((k) => Object.hasOwn(r, k)) &&
        typeof r.item_id === 'string' &&
        typeof r.sku_id === 'string' &&
        keys[i] === r.item_id + ':' + r.sku_id &&
        when >= state.started &&
        when <= now &&
        r.observed_at === new Date(when).toISOString() &&
        price(r.price) &&
        price(r.requested_sku_price) &&
        r.read_source === 'navigation' &&
        (r.price === null
          ? r.price_source === null
          : ['sku_matrix_default', 'item_summary', 'price_element'].includes(r.price_source)) &&
        ['unknown', 'conflict', 'disabled', 'unconfirmed', 'consistent'].includes(r.price_status)
      );
    });
  if (!valid) throw new CliError('CHECKPOINT_MISMATCH', '断点损坏或核价清单不匹配');
  if (now - state.started >= POLICY.lifetimeMs) {
    throw new CliError('CHECKPOINT_EXPIRED', '本批记录已过期，另取断点名重新核价');
  }
}

function saveProgress(file, state) {
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, JSON.stringify(state), { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function progressFor(file, keys, resume) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!resume) {
    if (stat) throw new CliError('CHECKPOINT_EXISTS', '断点已存在，使用原清单加 --resume true，或另取新名');
    const state = { version: 1, started: Date.now(), keys, rows: [] };
    saveProgress(file, state);
    return state;
  }
  if (
    !stat?.isFile() ||
    stat.size > 32768 ||
    stat.mode & 0o077 ||
    (process.getuid && stat.uid !== process.getuid())
  ) {
    throw new CliError('CHECKPOINT_INVALID', '本机断点不存在、权限过宽或格式异常');
  }
  let state;
  try {
    state = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new CliError('CHECKPOINT_INVALID', '无法读取或解析断点');
  }
  checkProgress(state, keys);
  return state;
}

async function readQuotes(page, kwargs) {
  const { keys, label, count } = parseQuoteList(kwargs);
  const dir = process.env.TAOBAO_CHECKPOINT_DIR || join(homedir(), '.cache', 'opencli-taobao', 'quotes');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const folder = fs.lstatSync(dir);
  if (!folder.isDirectory() || folder.mode & 0o077 || (process.getuid && folder.uid !== process.getuid())) {
    throw new CliError('CHECKPOINT_INVALID', '断点目录必须是本用户私有的普通目录');
  }
  const file = join(dir, label + '.json'),
    lock = join(dir, '.reading');
  try {
    fs.writeFileSync(lock, String(process.pid), { mode: 0o600, flag: 'wx' });
  } catch (e) {
    if (e.code === 'EEXIST') throw new CliError('BATCH_BUSY', '已有一批正在读取，先核对断点目录的 .reading 文件');
    throw e;
  }
  try {
    const state = progressFor(file, keys, kwargs.resume);
    const history = state.rows.slice();
    const fresh = [];
    while (state.rows.length < keys.length && fresh.length < POLICY.perCall) {
      if (state.rows.length) await page.wait(POLICY.pauseSeconds);
      checkProgress(state, keys);
      const [id, sku] = keys[state.rows.length].split(':');
      const data = await readOne(page, { id, sku }, true);
      // Allowlist only market amounts, identifiers and evidence. No page text, shop,
      // buyer, tracking link, review, session data or cookies enter the checkpoint.
      const row = {
        item_id: id,
        sku_id: sku,
        price: data.price || null,
        price_source: data.price_source,
        requested_sku_price: data.requested_sku_price,
        price_status: data.price_status,
        observed_at: data.observed_at,
        read_source: data.read_source,
      };
      state.rows.push(row);
      fresh.push(row);
      checkProgress(state, keys);
      saveProgress(file, state);
    }
    const remaining = keys.length - state.rows.length;
    return {
      checkpoint: label,
      requested: count,
      distinct: keys.length,
      complete: remaining === 0,
      remaining,
      expires_at: new Date(state.started + POLICY.lifetimeMs).toISOString(),
      fresh,
      history,
      next: remaining ? '原命令增加 --resume true 继续余项' : null,
    };
  } finally {
    fs.unlinkSync(lock);
  }
}

export const command = cli({
  site: 'taobao',
  name: 'detail',
  access: 'read',
  description: '读取商品页与分规格参考价，支持显式复用同一规格标签和断点核价。价格冲突需另核。批量使用 -f json。',
  domain: 'item.taobao.com',
  strategy: Strategy.COOKIE,
  browser: true,
  navigateBefore: false,
  args: [
    { name: 'id', positional: true, required: true, help: '商品号或详情链接。批量用 商品号:规格号,商品号:规格号 并提供 --checkpoint' },
    { name: 'sku', type: 'str', help: '指定要核对的规格号，优先于链接。未指定时仅推荐一个链接' },
    { name: 'reuse-page', type: 'bool', default: false, help: '指定规格且标签匹配时允许读取近期已有页面，数据来源标为 open_page' },
    { name: 'checkpoint', type: 'str', help: '批量核价的本地断点名，id 改为商品号:规格号列表，半角逗号分隔' },
    { name: 'resume', type: 'bool', default: false, help: '显式读取同批断点继续余项。历史价与本次读取分开返回' },
    { name: 'reviews', type: 'bool', default: false, help: '是否抓取买家评价与实拍晒图' },
    { name: 'desc', type: 'bool', default: false, help: '是否抓取详情页图文长图与规格参数' },
  ],
  columns: [
    'item_id',
    'title',
    'price',
    'original_price',
    'shop',
    'shop_rating',
    'location',
    'sales',
    'sku_count',
    'selected_sku_id',
    'requested_sku_price',
    'price_status',
    'read_source',
    'observed_at',
    'images_count',
    'url',
  ],
  func: (page, kwargs) => (kwargs.checkpoint != null || kwargs.resume) ? readQuotes(page, kwargs) : readOne(page, kwargs),
});

async function readExpression(page, target, expand, expression) {
  if (!expand) return page.evaluate(expression);
  if (typeof page.evaluateOnce !== 'function') {
    throw new CliError('SINGLE_EXECUTION_REQUIRED', '当前浏览器桥无法保证单次操作，已停止滚动和加载详情');
  }
  try {
    return await page.evaluateOnce(expression);
  } catch {
    await confirmDetail(page, target);
    throw new CliError('DETAIL_NOT_READY', '无法确认详情操作结果，已停止，不重复执行');
  }
}

async function readOne(page, kwargs, quoteOnly = false) {
    const target = targetFor(kwargs.id, kwargs.sku);
    const { itemId, requestedSkuId, targetUrl } = target;
    const fetchReviews = Boolean(kwargs.reviews);
    const fetchDesc = Boolean(kwargs.desc);
    const source = await openDetail(page, target, kwargs['reuse-page'] ?? kwargs.reusePage);
    const initial = await confirmDetail(page, target);
    const expand = fetchDesc || fetchReviews;
    const detailData = await readExpression(page, target, expand, `
      (async () => {
        const guard = () => {
          const state = (${detectTaobaoPageState.toString()})();
          if (state !== 'ok') return { guard_error: state };
          const identity = (${detailIdentity.toString()})();
          const CANONICAL_TAOBAO_HOSTS = new Set(${JSON.stringify([...CANONICAL_TAOBAO_HOSTS])});
          const mismatch = (${matchTarget.toString()})(identity, ${JSON.stringify({ itemId, requestedSkuId })});
          if (mismatch || !identity.ready || identity.loaded !== ${JSON.stringify(initial.loaded)} ||
              identity.sku !== ${JSON.stringify(initial.sku)} || identity.item !== ${JSON.stringify(initial.item)}) {
            return { guard_error: 'unavailable' };
          }
          return null;
        };
        if (${expand}) {
          for (const [max, ratio, wait] of [[1200, 0.4, 700], [2800, 0.75, 800]]) {
            const stop = guard();
            if (stop) return stop;
            window.scrollTo(0, Math.min(max, document.body.scrollHeight * ratio));
            await new Promise(r => setTimeout(r, wait));
          }
          const stop = guard();
          if (stop) return stop;
        }
        function cleanImageUrl(src) {
          if (!src || typeof src !== 'string') return '';
          let s = src.trim();
          if (!s || s.startsWith('data:') || s.includes('clear.png') || s.includes('blank.gif')) return '';
          if (s.startsWith('//')) s = 'https:' + s;
          if (!/^https?:\\/\\//i.test(s)) return '';
          if (s.startsWith('http://')) s = 'https://' + s.slice(7);
          s = s.replace(/(\\.(?:jpe?g|png|gif))_.+$/i, '$1');
          return s;
        }

        const exactPrices = ${exactPrices.toString()};

        function isAccessorySkuName(text, parsedPrice) {
          const t = String(text || '');
          const isBaitToken = /(?:定金|预付款|补差价|专拍|邮费|运费|链接|勿拍)/i.test(t);
          if (isBaitToken && parsedPrice < 500) return true;
          const hasExplicitTargetPrefix = /^(?:适用|专用|兼容|配赠|赠品|单买|单独购买|加购)/i.test(t);
          const hasAccessoryNoun = /(?:类纸膜|防蓝光膜|钢化膜|保护膜|贴膜|保护套|保护壳|折叠支架|支架|转接线|转接头|独立笔|手写笔单买|原装笔|数字笔|电磁笔|笔尖|笔芯|毛毡笔芯|替换笔芯|收纳包|内胆包|电源线|数据线|手套)/i.test(t);
          const hasDeviceBundleToken = /(?:套餐|标配|标准版|豪华版|尊享版|专业版|全套|单机|主机)/i.test(t);
          if (parsedPrice >= 500 && !isBaitToken) return false;
          if (hasExplicitTargetPrefix && hasAccessoryNoun) return true;
          if (hasAccessoryNoun && !hasDeviceBundleToken && parsedPrice < 500) return true;
          return false;
        }

        const ctx = window.__ICE_APP_CONTEXT__ || null;
        const res = ctx?.loaderData?.home?.data?.res || null;
        const bodyText = document.body ? (document.body.innerText || '') : '';

        // 1. Title
        const titleEl = document.querySelector('[class*="mainTitle--"], [class*="ItemTitle--"], [class*="itemTitle--"], [class*="Title--title--"], [class*="header--title--"], h1, .tb-main-title, #J_Title h3, #J_DetailMeta h1');
        let rawTitle = '';
        const tvTitle = res?.componentsVO?.titleVO?.title;
        if (typeof tvTitle === 'string' && tvTitle.trim()) {
          rawTitle = tvTitle.trim();
        } else if (tvTitle && typeof tvTitle === 'object' && tvTitle.title) {
          rawTitle = String(tvTitle.title).trim();
        } else if (typeof res?.item?.title === 'string' && res.item.title.trim()) {
          rawTitle = res.item.title.trim();
        } else if (titleEl && titleEl.innerText) {
          rawTitle = titleEl.innerText.trim();
        } else {
          rawTitle = document.title.replace(/-(?:淘宝网|天猫).*$/, '').trim();
        }
        if (/Captcha Interception|安全验证|滑块|访问受限/i.test(rawTitle)) rawTitle = '';
        const title = String(rawTitle || '').replace(/[\\r\\n]+/g, ' ').replace(/^【[^】]+】/, '').trim();

        // 2. Shop Info & Seller (absorbs JustOneAPI v12 sellerInfo fields)
        const extractSellerMeta = ${extractSellerMeta.toString()};
        const domShopAnchor = document.querySelector('a[href*="shop.taobao.com"], a[href*="store.taobao.com"], [class*="shopHeader--"] a[href], [class*="ShopInfo--"] a[href]');
        const sellerMeta = extractSellerMeta(res, domShopAnchor ? (domShopAnchor.getAttribute('href') || '') : '');
        let shopName = res?.componentsVO?.storeCardVO?.shopName || res?.seller?.shopName || res?.seller?.sellerNick || '淘宝店铺';
        let shopRating = null;
        let shopService = [];
        const evaluates = res?.componentsVO?.storeCardVO?.evaluates || res?.seller?.evaluates || [];
        if (Array.isArray(evaluates) && evaluates.length > 0) {
          const scores = evaluates.map(e => parseFloat(e.score)).filter(n => Number.isFinite(n) && n > 0 && n <= 5);
          if (scores.length > 0) {
            shopRating = (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(2);
          }
          shopService = evaluates.map(e => (e.title || '') + (e.score || '')).filter(Boolean);
        }
        const shopLabels = res?.componentsVO?.storeCardVO?.labels || [];
        if (Array.isArray(shopLabels)) {
          for (const lb of shopLabels) {
            if (lb?.text) shopService.push(lb.text);
          }
        }
        if (shopName === '淘宝店铺') {
          const shopHeaderEl = document.querySelector('[class*="shopHeader--"], [class*="ShopInfo--"], a[href*="shop.taobao.com"], a[href*="store.taobao.com"]');
          if (shopHeaderEl && shopHeaderEl.innerText) {
            const firstLine = shopHeaderEl.innerText.split('\\n').map(s => s.trim()).filter(Boolean)[0];
            if (firstLine) shopName = firstLine;
          }
        }

        // 3. Location & Logistics
        let location = res?.componentsVO?.deliveryVO?.deliveryFromAddr || res?.componentsVO?.deliveryVO?.from || '';
        if (!location) {
          const locMatch = bodyText.match(/(?:发货地[：:]*\\s*|配送至[\\s\\S]*?从\\s*)([\\u4e00-\\u9fa5]{2,10}(?:省|市)?)/);
          if (locMatch) location = locMatch[1].trim();
        }
        const freight = String(res?.componentsVO?.deliveryVO?.freight || '').trim();
        const agingDesc = String(res?.componentsVO?.deliveryVO?.agingDesc || '').trim();
        let salesText = res?.componentsVO?.titleVO?.salesDesc || '';
        if (!salesText) {
          const salesMatch = bodyText.match(/月销\\s*(\\d+(?:\\.\\d+)?[万kw]?\\+?)|已售\\s*(\\d+(?:\\.\\d+)?[万kw]?\\+?)|(\\d+(?:\\.\\d+)?[万kw]?\\+?)\\s*人付款/);
          if (salesMatch) salesText = salesMatch[0];
        }

        // 4. Gallery Images (ICE structured first, DOM fallback)
        const gallerySet = new Set();
        const iceImgs = [
          ...(Array.isArray(res?.componentsVO?.headImageVO?.images) ? res.componentsVO.headImageVO.images : []),
          ...(Array.isArray(res?.item?.images) ? res.item.images : []),
        ];
        for (const src of iceImgs) {
          const clean = cleanImageUrl(src);
          if (clean) gallerySet.add(clean);
        }
        if (gallerySet.size === 0) {
          const imgElements = Array.from(document.querySelectorAll('[class*="thumbnailPic--"], [class*="mainPic--"], [class*="PicGallery--"] img, #J_UlThumb img, .tb-gallery img'));
          for (const el of imgElements) {
            const clean = cleanImageUrl(el.src || el.getAttribute('data-src') || '');
            if (clean) gallerySet.add(clean);
          }
        }
        const galleryImages = Array.from(gallerySet);

        // 5. Base Price & Original Price
        const sku2info = res?.skuCore?.sku2info || {};
        const defaultInfo = sku2info['0'] || null;
        let basePrice = 0;
        let priceSource = null;
        let originalPrice = 0;

        if (defaultInfo) {
          const candidates = exactPrices(defaultInfo.price, defaultInfo.subPrice);
          if (candidates.length > 0) {
            priceSource = 'sku_matrix_default';
            basePrice = Math.min(...candidates);
            const maxP = Math.max(...candidates);
            if (maxP > basePrice) originalPrice = maxP;
          }
        }
        if (basePrice <= 0 && res?.componentsVO?.priceVO) {
          const pv = res.componentsVO.priceVO;
          const candidates = exactPrices(pv.price, pv.subPrice || pv.extraPrice);
          if (candidates.length > 0) {
            priceSource = 'item_summary';
            basePrice = Math.min(...candidates);
            const maxP = Math.max(...candidates);
            if (maxP > basePrice) originalPrice = maxP;
          }
        }
        if (basePrice <= 0) {
          const priceBlock = document.querySelector('[class*="block2--"], [class*="priceWrap--"], [class*="Price--priceText--"], [class*="Price--"], .tm-price, .tb-rmb-num');
          if (priceBlock && priceBlock.innerText) {
            basePrice = exactPrices({priceText: priceBlock.innerText})[0] || 0;
            if (basePrice > 0) priceSource = 'price_element';
          }
        }

        // 6. Programmatic SKU Matrix (ZERO sequential clicks!)
        const skuVariants = [];
        const skuBase = res?.skuBase;
        if (skuBase && Array.isArray(skuBase.props)) {
          const propMap = new Map();
          for (const prop of skuBase.props) {
            const pName = prop.name || '';
            for (const val of (prop.values || [])) {
              propMap.set(prop.pid + ':' + val.vid, {
                propName: pName,
                valueName: val.name || '',
                image: cleanImageUrl(val.image || ''),
              });
            }
          }

          if (Array.isArray(skuBase.skus) && skuBase.skus.length > 0) {
            skuBase.skus.forEach((sku, idx) => {
              const parts = String(sku.propPath || '').split(';').filter(Boolean);
              const names = [];
              let skuImg = '';
              for (const part of parts) {
                const entry = propMap.get(part);
                if (entry) {
                  names.push(entry.valueName);
                  if (!skuImg && entry.image) skuImg = entry.image;
                }
              }
              const name = names.join(' / ') || ('SKU-' + sku.skuId);
              const info = sku2info[String(sku.skuId)] || {};
              const priceNums = exactPrices(info.price, info.subPrice);
              const skuPrice = priceNums.length > 0 ? Math.min(...priceNums) : null;
              const skuOrigPrice = priceNums.length > 1 ? Math.max(...priceNums) : null;
              const qty = info.quantity != null && info.quantity !== '' ? Number(info.quantity) : NaN;
              const isAccessory = isAccessorySkuName(name, skuPrice);

              skuVariants.push({
                index: idx,
                sku_id: String(sku.skuId),
                has_real_sku_id: true,
                prop_path: sku.propPath ? String(sku.propPath) : null,
                name,
                price: skuPrice,
                original_price: skuOrigPrice && skuOrigPrice > skuPrice ? skuOrigPrice : null,
                quantity: Number.isFinite(qty) ? qty : null,
                image_url: skuImg,
                is_accessory: isAccessory,
                is_core_product: !isAccessory,
                disabled: Number.isFinite(qty) ? qty <= 0 : false,
              });
            });
          } else {
            // Fallback to prop values without clicking
            let idx = 0;
            for (const prop of skuBase.props) {
              for (const val of (prop.values || [])) {
                const name = val.name || '';
                if (!name) continue;
                skuVariants.push({
                  index: idx++,
                  sku_id: String(val.vid || idx),
                  has_real_sku_id: false,
                  name,
                  price: null,
                  original_price: originalPrice || null,
                  quantity: null,
                  image_url: cleanImageUrl(val.image || ''),
                  is_accessory: isAccessorySkuName(name, basePrice),
                  is_core_product: !isAccessorySkuName(name, basePrice),
                  disabled: false,
                });
              }
            }
          }
        } else {
          // Non-clicking DOM fallback for legacy pages without __ICE_APP_CONTEXT__
          const skuEls = Array.from(document.querySelectorAll('[class*="valueItem--"], [class*="skuItem--"] [role="button"], .tb-sku li, .J_TSaleProp li'));
          skuEls.forEach((el, idx) => {
            const text = (el.innerText || '').trim().replace(/[\\r\\n]+/g, ' ');
            if (!text) return;
            const img = el.querySelector('img');
            const skuImg = img ? cleanImageUrl(img.src || img.getAttribute('data-src') || '') : '';
            const isDisabled = String(el.className || '').includes('disabled');
            const isAccessory = isAccessorySkuName(text, basePrice);
            skuVariants.push({
              index: idx,
              has_real_sku_id: false,
              name: text,
              price: null,
              image_url: skuImg,
              is_accessory: isAccessory,
              is_core_product: !isAccessory,
              disabled: isDisabled,
            });
          });
        }

        // In batch mode no reviews, shop data or images cross the browser bridge.
        if (${quoteOnly}) return {
          title: Boolean(title),
          page_url: window.location.href,
          price: basePrice || null,
          price_source: priceSource,
          sku_variants: skuVariants.filter(v => v.has_real_sku_id && v.sku_id === ${JSON.stringify(requestedSkuId)})
            .map(({sku_id,has_real_sku_id,price,disabled}) => ({sku_id,has_real_sku_id,price,disabled})),
        };

        // 7. Promotional & Guarantee Tags
        const promoSet = new Set();
        if (freight) promoSet.add(freight);
        if (agingDesc) promoSet.add(agingDesc);

        const extInfos = res?.componentsVO?.extensionInfoVO?.infos || [];
        for (const inf of extInfos) {
          if (inf?.type === 'GUARANTEE' && Array.isArray(inf?.items)) {
            for (const sub of inf.items) {
              if (Array.isArray(sub?.text)) {
                for (const t of sub.text) if (typeof t === 'string' && t.trim().length <= 20) promoSet.add(t.trim());
              } else if (typeof sub?.text === 'string' && sub.text.trim().length <= 20) {
                promoSet.add(sub.text.trim());
              }
            }
          } else if (inf?.type === 'GUARANTEE_NEW' && Array.isArray(inf?.items)) {
            for (const sub of inf.items) {
              if (sub?.title && typeof sub.title === 'string' && sub.title.trim().length <= 20) {
                promoSet.add(sub.title.trim());
              }
            }
          } else if (inf?.title && typeof inf.title === 'string' && inf.title.trim().length <= 15) {
            if (!/保障/.test(inf.title)) promoSet.add(inf.title.trim());
          }
        }
        const tagPatterns = ['退货宝', '顺丰包邮', '顺丰速运', '全国联保', '质保2年', '官方立减', '分期免息', '7天无理由', '极速退款', '大促', '消费券'];
        for (const p of tagPatterns) {
          if (bodyText.includes(p)) promoSet.add(p);
        }
        const promoTags = Array.from(promoSet).filter(Boolean);

        // 8. Specifications Table (skuBase.props + extensionInfoVO + DOM)
        const specs = {};
        if (skuBase && Array.isArray(skuBase.props)) {
          for (const prop of skuBase.props) {
            const pName = (prop.name || '').trim();
            if (pName && Array.isArray(prop.values) && prop.values.length > 0) {
              const valStr = prop.values.map(v => (v.name || '').trim()).filter(Boolean).join('、');
              if (valStr && !specs[pName]) {
                specs[pName] = valStr;
              }
            }
          }
        }
        if (Array.isArray(extInfos)) {
          for (const inf of extInfos) {
            if (inf?.type === 'BASE_PROPS' || /参数|规格/.test(inf?.title || '')) {
              for (const row of (inf.items || [])) {
                if (row?.title && row?.text) specs[String(row.title).trim()] = String(row.text).trim();
              }
            }
          }
        }
        const specItems = Array.from(document.querySelectorAll('[class*="parameter--"] li, [class*="attrs--"] li, [class*="props--"] li, [class*="infoItem--"], #J_AttrUL li'));
        for (const s of specItems) {
          const t = (s.innerText || '').trim();
          const parts = t.split(/[:：\\n]/).map(x => x.trim()).filter(Boolean);
          if (parts.length >= 2) {
            const k = parts[0];
            const v = parts.slice(1).join(' ');
            if (k && v && k.length <= 24 && !specs[k]) specs[k] = v;
          }
        }

        // 9. Long-Scroll Description Images (if requested)
        const descImages = [];
        if (${fetchDesc}) {
          for (const offset of [1200, 2400]) {
            const stop = guard();
            if (stop) return stop;
            window.scrollTo(0, offset);
            await new Promise(r => setTimeout(r, 600));
          }

          const descTab = Array.from(document.querySelectorAll('[class*="tabItem"], [role="tab"], a, button, div'))
            .find(el => /^(?:图文详情|商品详情|宝贝详情)$/.test((el.innerText || '').trim()));
          if (descTab) {
            const stop = guard();
            if (stop) return stop;
            descTab.click();
            await new Promise(r => setTimeout(r, 800));
          }

          const stop = guard();
          if (stop) return stop;
          const descEls = Array.from(document.querySelectorAll('#J_DivItemDesc img, [class*="desc--"] img, [class*="detailDesc--"] img, [class*="descImg"] img, [class*="desc-"] img, .descV8 img, #description img, [class*="content--"] img'));
          for (const d of descEls) {
            const raw = d.getAttribute('data-ks-lazyload') || d.getAttribute('data-src') || d.src || '';
            const dSrc = cleanImageUrl(raw);
            if (dSrc && !descImages.includes(dSrc) && !galleryImages.includes(dSrc) && !dSrc.includes('tps/TB1') && !dSrc.includes('spacer') && !dSrc.includes('avatar') && !dSrc.includes('icon')) {
              descImages.push(dSrc);
            }
          }
        }

        // 10. Customer Reviews & Rate Summary (always harvest zero-cost structured rateVO.group.items; expand on --reviews)
        const rateVO = res?.componentsVO?.rateVO || null;
        const favorableRate = (typeof rateVO?.favorableRate === 'string' || typeof rateVO?.favorableRate === 'number') ? String(rateVO.favorableRate) : null;
        const rateKeywords = Array.isArray(rateVO?.keywords)
          ? rateVO.keywords.map(k => (typeof k === 'object' && k.title ? (k.count ? (k.title + '(' + k.count + ')') : k.title) : String(k))).filter(Boolean)
          : [];

        const structuredRateItems = [];
        const rawRateList = Array.isArray(rateVO?.group?.items)
          ? rateVO.group.items
          : (Array.isArray(rateVO?.rateList) ? rateVO.rateList : []);
        for (const item of rawRateList.slice(0, 20)) {
          const content = String(item?.content || item?.rateContent || item?.feedback || '').replace(/[\\r\\n]+/g, ' ').trim();
          if (!content) continue;
          const rawPics = Array.isArray(item?.images)
            ? item.images
            : (Array.isArray(item?.feedPicList) ? item.feedPicList : (Array.isArray(item?.pics) ? item.pics : []));
          const photos = rawPics.map(p => cleanImageUrl(typeof p === 'string' ? p : (p?.url || p?.thumbnail || ''))).filter(Boolean);
          structuredRateItems.push({
            user: String(item?.userName || item?.displayUserNick || item?.userNick || '淘友').slice(0, 15),
            date: String(item?.dateTime || item?.rateDate || item?.createTime || '').slice(0, 12),
            sku: String(item?.skuInfo || item?.auctionSku || '').replace(/^已购\\s*/, '').replace(/[\\r\\n]+/g, ' ').slice(0, 60),
            content: content.slice(0, 260),
            photos: Array.from(new Set(photos)),
          });
        }

        let reviewData = {
          review_count: parseInt(String(rateVO?.totalCount || '0').replace(/\\D/g, ''), 10) || structuredRateItems.length || 0,
          favorable_rate: favorableRate,
          rate_keywords: rateKeywords,
          reviews: structuredRateItems
        };

        if (${fetchReviews}) {
          const seenReviewKeys = new Set(structuredRateItems.map(r => (r.date + '|' + r.content.slice(0, 30))));

          // 10a. Extract rendered DOM review cards (filtering out pure date/meta lines)
          const domReviews = [];
          const domCards = Array.from(document.querySelectorAll('[class*="Comment--"], [class*="commentItem--"], [class*="rateItem--"], [class*="RateItem--"]'));
          for (const card of domCards.slice(0, 20)) {
            const cardText = (card.innerText || '').trim();
            if (cardText.length < 8) continue;
            const pics = Array.from(card.querySelectorAll('img')).map(im => cleanImageUrl(im.getAttribute('data-src') || im.src || '')).filter(u => u && !u.includes('avatar') && !u.includes('star') && !u.includes('icon'));
            const lines = cardText.split('\\n').map(l => l.trim()).filter(Boolean);
            const contentCandidates = lines.filter(l => !/^\\d{4}[-./年]\\d{1,2}[-./月]\\d{1,2}/.test(l) && !/^(?:已购|颜色分类|规格|赞|评论|有用|\\d+天前|\\d+个月前)/.test(l) && l.length >= 2);
            const contentLine = contentCandidates.slice().sort((a, b) => b.length - a.length)[0] || '';
            if (!contentLine || /^\\d{4}[-./年]\\d{1,2}/.test(contentLine)) continue;
            const dateStr = (cardText.match(/\\d{4}[-./年]\\d{1,2}[-./月]\\d{1,2}/)?.[0] || '').slice(0, 12);
            const key = dateStr + '|' + contentLine.slice(0, 30);
            if (seenReviewKeys.has(key)) continue;
            seenReviewKeys.add(key);
            domReviews.push({
              user: (lines[0] || '淘友').slice(0, 15),
              date: dateStr,
              sku: (lines.find(l => /规格|颜色|套餐|版本|已购/.test(l)) || '').replace(/^已购\\s*/, '').slice(0, 60),
              content: contentLine.replace(/[\\r\\n]+/g, ' ').slice(0, 260),
              photos: Array.from(new Set(pics)),
            });
          }

          if (domReviews.length > 0) {
            reviewData.reviews = [...reviewData.reviews, ...domReviews].slice(0, 20);
          }

          // 10b. Try rate.tmall.com JSONP fallback if reviews still sparse
          if (reviewData.reviews.length < 3) {
            let sellerId = sellerMeta.seller_id || '';
            if (!sellerId) {
              const pageHtml = document.documentElement.innerHTML || '';
              const sm = pageHtml.match(/sellerId['":\\s]+['"]?(\\d+)/) || pageHtml.match(/userId['":\\s]+['"]?(\\d+)/);
              if (sm) sellerId = sm[1];
            }

            const fetched = await new Promise((resolve) => {
              const cb = '_ocli_rate_' + Date.now();
              let resolved = false;
              const cleanup = (val) => {
                if (resolved) return;
                resolved = true;
                delete window[cb];
                script.remove();
                resolve(val);
              };
              window[cb] = (payload) => {
                const list = payload?.rateDetail?.rateList || payload?.comments || [];
                const parsed = list.slice(0, 15).map(item => {
                  const photos = Array.isArray(item.pics) ? item.pics : (Array.isArray(item.photos) ? item.photos.map(p => p.url) : []);
                  return {
                    user: (item.displayUserNick || item.userNick || item.user?.nick || '淘友').slice(0, 15),
                    date: (item.rateDate || item.date || '').slice(0, 12),
                    sku: (item.auctionSku || item.auction?.sku || '').replace(/[\\r\\n]+/g, ' ').slice(0, 60),
                    content: (item.rateContent || item.content || '').replace(/[\\r\\n]+/g, ' ').slice(0, 260),
                    photos: photos.map(p => cleanImageUrl(p)).filter(Boolean),
                  };
                });
                cleanup({
                  review_count: payload?.rateDetail?.rateCount?.total || list.length || reviewData.review_count,
                  reviews: parsed
                });
              };
              const script = document.createElement('script');
              script.src = 'https://rate.tmall.com/list_detail_rate.htm?itemId=' + ${JSON.stringify(itemId)} + (sellerId ? '&sellerId=' + sellerId : '') + '&order=3&currentPage=1&content=1&callback=' + cb;
              script.onerror = () => cleanup({ review_count: reviewData.review_count, reviews: [] });
              const stop = guard();
              if (stop) return cleanup(stop);
              document.head.appendChild(script);
              setTimeout(() => cleanup({ review_count: reviewData.review_count, reviews: [] }), 6000);
            });
            if (fetched.guard_error) return fetched;
            reviewData.review_count = fetched.review_count || reviewData.review_count;
            for (const r of (fetched.reviews || [])) {
              const key = (r.date || '') + '|' + (r.content || '').slice(0, 30);
              if (r.content && !seenReviewKeys.has(key)) {
                seenReviewKeys.add(key);
                reviewData.reviews.push(r);
              }
            }
            reviewData.reviews = reviewData.reviews.slice(0, 20);
          }
        }

        return {
          item_id: ${JSON.stringify(itemId)},
          title,
          price: basePrice || null,
          price_source: priceSource,
          original_price: originalPrice > basePrice ? originalPrice : null,
          shop: String(shopName || '').trim(),
          seller_id: sellerMeta.seller_id,
          shop_id: sellerMeta.shop_id,
          shop_url: sellerMeta.shop_url,
          shop_rating: shopRating,
          shop_service: shopService,
          location,
          sales: salesText,
          sku_count: skuVariants.length,
          images_count: galleryImages.length,
          promo_tags: promoTags,
          gallery_images: galleryImages,
          sku_variants: skuVariants,
          specifications: specs,
          desc_images: descImages,
          reviews: reviewData,
          page_url: window.location.href,
          url: 'https://item.taobao.com/item.htm?id=' + ${JSON.stringify(itemId)},
          extraction_mode: res ? 'ice_app_context' : 'dom_fallback',
        };
      })()
    `);

    if (detailData?.guard_error) checkState(detailData.guard_error);
    const final = await confirmDetail(page, target);
    if (
      !detailData?.title ||
      !detailData.page_url ||
      initial.loaded !== final.loaded || initial.sku !== final.sku || initial.item !== final.item ||
      matchTarget({ ...final, href: detailData.page_url }, target) ||
      (source === 'open_page' && (final.sku !== requestedSkuId || final.item !== itemId))
    ) {
      throw new CliError('DETAIL_NOT_READY', '页面内容不足或读取中发生切换');
    }
    const observed = { ...detailData, ...summarizePrice(detailData, target, final, source) };
    if (quoteOnly) return observed;
    return enrichDetailWithSkuUrls(observed, { itemId, requestedUrl: targetUrl, requestedSkuId });
}

export const __test__ = {
  isValidSkuId,
  extractSkuIdFromUrl,
  resolveCanonicalBaseUrl,
  buildTaobaoSkuUrl,
  pickDefaultSkuId,
  enrichDetailWithSkuUrls,
  extractSellerMeta,
  parseRateVoReviews,
};
