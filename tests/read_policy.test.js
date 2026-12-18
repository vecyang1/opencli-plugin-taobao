import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  readFileSync,
  writeFileSync,
  mkdtempSync,
  rmSync,
  readdirSync,
  statSync,
  existsSync,
  symlinkSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import vm from 'node:vm';

async function command(name) {
  const script = readFileSync(new URL('../clis/taobao/' + name + '.js', import.meta.url), 'utf8')
    .replace(/^import .*opencli\/registry';$/m, 'const Strategy={COOKIE:"cookie"}; const cli=c=>c;')
    .replace(
      /^import .*opencli\/errors';$/m,
      [
        'class CliError extends Error { constructor(code,msg,hint){super(msg);this.code=code;this.hint=hint} }',
        'class AuthRequiredError extends CliError { constructor(domain,msg){super("AUTH_REQUIRED",msg)} }',
      ].join('\n')
    );
  return (await import('data:text/javascript;base64,' + Buffer.from(script).toString('base64'))).command.func;
}
const detail = await command('detail');
const market = await command('market');
const id = '123456789012',
  sku = '550001234567',
  other = '550001234568';
const product = 'https://item.taobao.com/item.htm?id=' + id;
const link = product + '&skuId=' + sku;
const args = { id, sku, 'reuse-page': true };
const pair = id + ':' + sku;
const more = id + ':' + other;

// Run the actual injected expressions against isolated documents, without a bridge or network.
function browser(opts = {}) {
  const goto = [],
    waits = [];
  let current = opts.url || 'about:blank';
  let clicks = 0,
    scrolls = 0;
  let reviewAttempts = 0,
    actions = 0;
  const timeOrigin = Date.now() - (opts.age ?? 10);
  return {
    visits: goto,
    waits,
    get clicks() {
      return clicks;
    },
    async goto(url) {
      goto.push(url);
      current = opts.redirect || url;
    },
    async getCurrentUrl() {
      return current;
    },
    async wait(seconds) {
      waits.push(seconds);
    },
    get reviewAttempts() {
      return reviewAttempts;
    },
    get actions() {
      return actions;
    },
    async evaluateOnce(js) {
      actions++;
      return this.evaluate(js);
    },
    async evaluate(js) {
      const url = new URL(current);
      const selected = opts.selected ?? url.searchParams.get('skuId');
      const blocked =
        (opts.blockVisit != null && goto.length === opts.blockVisit) ||
        (opts.blockAfterClick && clicks > 0) ||
        (opts.blockAfterScroll && scrolls > 0);
      const res = {
        item: { itemId: opts.pageId || url.searchParams.get('id'), title: '试装用轮' },
        skuBase: {
          props: [],
          skus: [
            { skuId: sku, propPath: '12:33' },
            { skuId: opts.duplicateSku ? sku : other, propPath: opts.ambiguous ? '12:33' : '12:34' },
          ],
        },
        skuCore: {
          sku2info: {
            0: { price: { priceText: opts.main || '49' } },
            [sku]: opts.noPrice ? {} : { price: opts.price || { priceText: '299' }, quantity: 2 },
            [other]: { price: { priceText: '99' }, quantity: 4 },
          },
        },
        componentsVO: {
          deliveryVO: { deliveryFromAddr: '上海' },
          rateVO: { group: { items: [{ content: '私人评论' }] } },
        },
      };
      const next = {
        disabled: opts.end || clicks + 1 >= opts.lastPage,
        classList: { contains: () => false },
        innerText: '下一页',
        closest: () => null,
        getAttribute: () => null,
        scrollIntoView() {},
        click() {
          clicks++;
          if (opts.nextUrl) current = opts.nextUrl;
        },
      };
      const input = { value: selected, getAttribute: () => null, ...opts.control };
      const doc = {
        get title() {
          return blocked ||
            (opts.blockDuring === 'scroll' && scrolls >= 1) ||
            (opts.blockDuring === 'click' && clicks > 0)
            ? '安全验证'
            : opts.error
              ? '商品已下架'
              : '商品详情';
        },
        readyState: opts.loading ? 'loading' : 'complete',
        documentElement: { innerHTML: '' },
        createElement() {
          return { remove() {} };
        },
        head: {
          appendChild(script) {
            reviewAttempts++;
            script.onerror();
          },
        },
        body: { innerText: opts.empty ? '没有找到相关商品' : '所有宝贝 综合 试装用轮', scrollHeight: 1000 },
        querySelector(sel) {
          if (sel.includes('next-current') && !opts.noPage)
            return { innerText: String(clicks && !opts.stall ? opts.jump || clicks + 1 : opts.firstPage || 1) };
          if (sel.includes('next-pagination-item.next-next') && !opts.noNext) return next;
          if (sel.includes('name="skuId"') && selected) return input;
          return null;
        },
        querySelectorAll(sel) {
          if (sel.includes('data-pv') && opts.ambiguous) return [{ getAttribute: () => '12:33' }];
          if (sel.includes('tabItem'))
            return [
              {
                innerText: '图文详情',
                click() {
                  clicks++;
                },
              },
            ];
          if (sel.includes('data-sku-id') && selected)
            return opts.invalidControl ? [input, { getAttribute: () => 'invalid' }] : [input];
          if (sel === '[id^="item_id_"]' && clicks && !opts.stall) return [{ id: 'item_id_123456789013' }];
          return [];
        },
      };
      const context = {
        URL,
        document: doc,
        location: url,
        performance: { timeOrigin },
        __ICE_APP_CONTEXT__: { loaderData: { home: { data: { res } } } },
        scrollTo: () => scrolls++,
        setTimeout: (fn) => fn(),
      };
      context.window = context;
      if (js.includes('function extractCard') || js.includes('const extractCard')) {
        if (opts.empty || opts.notReady || (opts.emptySecond && clicks)) return [];
        if (opts.size)
          return Array.from({ length: opts.size }, (_, i) => ({
            item_id: String(Number(id) + clicks * (opts.size - (opts.overlap || 0)) + i),
            url: product,
          }));
        return [{ item_id: clicks && !opts.duplicate ? '123456789013' : id, url: product }];
      }
      return await vm.runInNewContext(js, context, { timeout: 1000 });
    },
  };
}
test('only a complete positive amount corroborated by cents is a SKU quote', async () => {
  for (const price of [
    { priceText: '299-899' },
    { priceText: '-299' },
    { priceText: '299起' },
    { priceText: '2,99' },
    { priceText: '299.999' },
    { priceText: '299', priceMoney: 50000 },
    { priceText: '299-899', priceMoney: 50000 },
    { priceText: '-299', priceMoney: 50000 },
    { priceText: '299', priceMoney: '29900x' },
  ]) {
    const row = await detail(browser({ main: '299', price }), args);
    assert.equal(row.requested_sku_price, null);
    assert.equal(row.price_status, 'unknown');
  }
  for (const price of [{ priceMoney: 29900 }, { priceText: '￥299.00', priceMoney: '29900' }]) {
    const row = await detail(browser({ main: '299', price }), args);
    assert.equal(row.requested_sku_price, 299);
    assert.equal(row.price_status, 'consistent');
  }
});
test('a requested SKU must exist exactly once in the matrix before quoting or reuse', async (t) => {
  const dir = setupBatch(t);
  const b = browser({ url: link, main: '299', duplicateSku: true });
  await assert.rejects(detail(b, args), { code: 'SKU_AMBIGUOUS' });
  assert.deepEqual(b.visits, [link]);
  await assert.rejects(detail(b, { id: pair, checkpoint: 'duplicates' }), { code: 'SKU_AMBIGUOUS' });
  const checkpoint = JSON.parse(readFileSync(join(dir, 'duplicates.json'), 'utf8'));
  assert.equal(checkpoint.rows.length, 0);
  await assert.rejects(detail(browser(), { id, sku: '660001234567' }), { code: 'SKU_NOT_FOUND' });
});
test('unchecked and disabled SKU controls cannot establish selection or reuse', async () => {
  for (const control of [
    { type: 'radio', checked: false },
    { type: 'checkbox', checked: false },
    { type: 'radio', checked: true, disabled: true },
    { type: 'hidden', disabled: true },
    { type: 'radio', checked: true, getAttribute: (k) => (k === 'aria-disabled' ? 'true' : null) },
  ]) {
    const b = browser({ url: link, main: '299', control });
    const row = await detail(b, args);
    assert.equal(row.price_status, 'unconfirmed');
    assert.equal(row.observed_sku_id, null);
    assert.equal(row.read_source, 'navigation');
    assert.deepEqual(b.visits, [link]);
  }
  const selected = browser({ url: link, main: '299', control: { type: 'radio', checked: true } });
  assert.equal((await detail(selected, args)).read_source, 'open_page');
  assert.equal(selected.visits.length, 0);
});
test('page loading, ambiguous properties and unclear controls cannot establish a match', async () => {
  for (const [opts, code] of [
    [{ loading: true }, 'DETAIL_NOT_READY'],
    [{ ambiguous: true }, 'SKU_MISMATCH'],
    [{ invalidControl: true }, 'SKU_MISMATCH'],
  ]) {
    const page = browser({ url: link, main: '299', ...opts });
    await assert.rejects(detail(page, args), { code });
    assert.equal(page.visits.length, 1);
  }
});
test('changed query or skipped page cannot be accepted on card changes alone', async () => {
  for (const opts of [
    { jump: 3 },
    { nextUrl: 'https://s.taobao.com/search?q=other' },
    { noPage: true },
    { redirect: 'https://s.taobao.com/search?q=other' },
    { firstPage: 4 },
  ]) {
    const b = browser(opts);
    await assert.rejects(market(b, { query: '试装用轮', pages: 2 }));
    assert(b.clicks <= 1);
  }
});
test('old bridges cannot perform actions that could be replayed', async () => {
  for (const [run, input] of [
    [market, { query: '试装用轮', pages: 2 }],
    [detail, { ...args, desc: true }],
    [detail, { ...args, reviews: true }],
  ]) {
    const b = browser();
    delete b.evaluateOnce;
    await assert.rejects(run(b, input), { code: 'SINGLE_EXECUTION_REQUIRED' });
    assert.equal(b.clicks, 0);
    assert.equal(b.reviewAttempts, 0);
  }
});
test('a challenge during description scrolling or tab click prevents later actions', async () => {
  for (const at of ['scroll', 'click']) {
    const b = browser({ blockDuring: at });
    await assert.rejects(detail(b, { ...args, desc: true, reviews: true }), { code: 'SECURITY_BLOCK' });
    assert.equal(b.reviewAttempts, 0);
    assert.equal(b.clicks, at === 'click' ? 1 : 0);
    assert.equal(b.actions, 1);
  }
});
test('requested review fallback executes just once through the single-execution bridge', async () => {
  const b = browser();
  await detail(b, { ...args, reviews: true });
  assert.equal(b.reviewAttempts, 1);
  assert.equal(b.actions, 1);
});
function work(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tb-read-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function setupBatch(t) {
  const dir = work(t);
  const prev = process.env.TAOBAO_CHECKPOINT_DIR;
  process.env.TAOBAO_CHECKPOINT_DIR = dir;
  t.after(() => {
    if (prev === undefined) delete process.env.TAOBAO_CHECKPOINT_DIR;
    else process.env.TAOBAO_CHECKPOINT_DIR = prev;
  });
  return dir;
}
test('one navigation only, direct item and explicit SKU override tracking links', async () => {
  const b = browser();
  const data = await detail(b, { id: product.replace('id=', 'spm=99999999999&id=') + '&skuId=' + other, sku });
  assert.deepEqual(b.visits, [link]);
  assert.equal(data.item_id, id);
  assert.equal(data.read_source, 'navigation');
  assert.equal(data.price, 49);
  assert.equal(data.price_source, 'sku_matrix_default');
  assert.equal(data.requested_sku_price, 299);
  assert.equal(data.price_status, 'conflict');
  assert.equal(data.observed_sku_id, sku);
  assert.equal(data.location, '上海');
  assert.equal(data.url, link);
});
test('explicit reuse needs exact loaded item, active SKU and page age', async () => {
  const b = browser({ url: link });
  const x = await detail(b, args);
  assert.equal(x.read_source, 'open_page');
  assert.equal(b.visits.length, 0);
  for (const opts of [
    { url: link, age: 180000 },
    { url: link.replace(sku, other) },
    { url: link.replace(id, '999999999999') },
  ]) {
    const browserPage = browser(opts);
    assert.equal((await detail(browserPage, args)).read_source, 'navigation');
    assert.deepEqual(browserPage.visits, [link]);
  }
  const normal = browser({ url: link });
  await detail(normal, { id, sku });
  assert.deepEqual(normal.visits, [link]);
});
test('never treat a different SKU, item, login or error as the requested price', async () => {
  for (const [opts, code] of [
    [{ selected: other }, 'SKU_MISMATCH'],
    [{ url: link, selected: other }, 'SKU_MISMATCH'],
    [{ pageId: '999999999999' }, 'ITEM_MISMATCH'],
    [{ error: true }, 'DETAIL_NOT_READY'],
    [{ redirect: 'https://login.taobao.com/login' }, 'AUTH_REQUIRED'],
    [{ redirect: link.replace(sku, other) }, 'SKU_MISMATCH'],
  ]) {
    const b = browser(opts);
    await assert.rejects(detail(b, args), { code });
    assert.equal(b.visits.length, 1);
  }
  const b = browser({ noPrice: true });
  const r = await detail(b, args);
  assert.equal(r.requested_sku_price, null);
  assert.equal(r.sku_variants[0].price, null);
  assert.equal(r.price_status, 'unknown');
});
test('validation before request rejects a malformed ID, unknown host, or credentials', async () => {
  for (const query of [
    { id: 'https://bad.invalid/?id=' + id },
    { id: 'https://user:pass@item.taobao.com/item.htm?id=' + id },
    { id: 'abc' + id },
    { id, sku: 'not-a-sku' },
    { id: link + '&id=112233445566' },
  ]) {
    const b = browser();
    await assert.rejects(detail(b, query));
    assert.equal(b.visits.length, 0);
  }
});
test('existing blocked page does not trigger any request', async () => {
  for (const run of [detail, market]) {
    const b = browser({ url: 'https://sec.taobao.com/verify' });
    await assert.rejects(run(b, { ...args, query: '试装用轮' }), { code: 'SECURITY_BLOCK' });
    assert.equal(b.visits.length, 0);
  }
});
test('checkpoint is explicit, deduplicates exact SKU, separates prior observations and stops on a challenge', async (t) => {
  const dir = setupBatch(t);
  const batch = { id: [pair, pair, more].join(','), checkpoint: 'trial' };
  const b = browser({ blockVisit: 2 });
  await assert.rejects(detail(b, batch), { code: 'SECURITY_BLOCK' });
  assert.deepEqual(b.visits, [link, link.replace(sku, other)]);
  assert(b.waits.some((s) => s >= 6));
  const file = join(dir, 'trial.json');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(readdirSync(dir).length, 1);
  const raw = readFileSync(file, 'utf8');
  assert(!/私人评论|seller|shop_url|location|http|cookie|token/i.test(raw));
  assert.equal(JSON.parse(raw).rows.length, 1);
  const next = browser();
  await assert.rejects(detail(next, batch), { code: 'CHECKPOINT_EXISTS' });
  await assert.rejects(detail(next, { ...batch, id: more, resume: true }), { code: 'CHECKPOINT_MISMATCH' });
  assert.equal(next.visits.length, 0);
  const r = await detail(next, { ...batch, resume: true });
  assert.equal(r.complete, true);
  assert.equal(r.fresh.length, 1);
  assert.equal(r.history.length, 1);
  assert.equal(r.history[0].requested_sku_price, 299);
  assert.equal(r.history[0].price_source, 'sku_matrix_default');
  assert.equal(r.fresh[0].requested_sku_price, 99);
  assert.deepEqual(next.visits, [link.replace(sku, other)]);
  const done = await detail(next, { ...batch, resume: true });
  assert.equal(done.fresh.length, 0);
  assert.equal(done.history.length, 2);
  assert.equal(next.visits.length, 1);
});
test('checkpoints refuse unsafe names, links, stale state, partial writes and injected fields', async (t) => {
  const dir = setupBatch(t);
  const b = browser();
  const job = { id: pair, checkpoint: 'trial' };
  for (const q of [
    { ...job, checkpoint: '../a' },
    { ...job, id: pair + ',bad' },
    { ...job, resume: true },
    { ...job, reviews: true },
    { ...job, 'reuse-page': true },
  ]) {
    await assert.rejects(detail(b, q));
  }
  assert.equal(b.visits.length, 0);
  await detail(b, job);
  const file = join(dir, 'trial.json');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  for (const change of [
    (state) => {
      state.started = 0;
    },
    (state) => {
      state.rows[0].token = 'private';
    },
    (state) => {
      state.rows[0].sku_id = other;
    },
  ]) {
    const state = structuredClone(saved);
    change(state);
    writeFileSync(file, JSON.stringify(state));
    await assert.rejects(detail(b, { ...job, resume: true }));
  }
  writeFileSync(file, '{');
  await assert.rejects(detail(b, { ...job, resume: true }));
  symlinkSync(file, join(dir, 'link.json'));
  await assert.rejects(detail(b, { ...job, checkpoint: 'link', resume: true }));
  assert.equal(b.visits.length, 1);
});
test('one batch invocation limits new requests and leaves a named continuation', async (t) => {
  setupBatch(t);
  const b = browser();
  const job = { id: [pair, more, '112233445566:' + sku, '223344556677:' + other].join(','), checkpoint: 'trial' };
  const result = await detail(b, job);
  assert.equal(result.complete, false);
  assert.equal(result.remaining, 1);
  assert.equal(b.visits.length, 3);
  const next = await detail(b, { ...job, resume: true });
  assert.equal(next.complete, true);
  assert.equal(next.history.length, 3);
  assert.equal(next.fresh.length, 1);
});
test('a lost page-change acknowledgement is never replayed and never hides a challenge', async () => {
  for (const blocked of [true, false]) {
    const b = browser({ blockAfterClick: blocked });
    let singleAttempts = 0;
    b.evaluateOnce = async function (js) {
      singleAttempts++;
      assert(js.includes('nextBtn.click()'));
      await this.evaluate(js);
      throw new Error('navigation interrupted the acknowledgement');
    };
    const code = blocked ? 'SECURITY_BLOCK' : 'PAGINATION_UNCONFIRMED';
    await assert.rejects(market(b, { query: '试装用轮', pages: 2 }), { code });
    assert.equal(b.clicks, 1);
    assert.equal(singleAttempts, 1);
    assert.equal(b.visits.length, 1);
  }
});
test('market explicit pages return all distinct cards and enforce a requested limit', async () => {
  const query = '试装用轮';
  for (const [opts, total, clicks] of [
    [{ pages: 2 }, 110, 1],
    [{ pages: 2, limit: 60 }, 60, 1],
    [{ pages: 2, limit: 55 }, 55, 0],
    [{ pages: 1 }, 55, 0],
    [{ pages: 5 }, 110, 1],
    [{ pages: 3, 'max-pages': 1 }, 55, 0],
    [{}, 80, 1],
  ]) {
    const b = browser({ size: 55, lastPage: 2 });
    const rows = await market(b, { query, ...opts });
    assert.equal(rows.length, total);
    assert.equal(new Set(rows.map((r) => r.item_id)).size, total);
    assert.equal(rows.at(-1).page, clicks + 1);
    assert.equal(b.clicks, clicks);
  }
  const deDup = await market(browser({ size: 55, overlap: 3 }), { query, pages: 2 });
  assert.equal(deDup.length, 107);
  assert.equal(deDup[54].page, 1);
  assert.equal(deDup[55].page, 2);
});
test('market all honours the page cap and explicit limit without inferred per-page counts', async () => {
  for (const [opts, total, clicks] of [
    [{ 'max-pages': 2 }, 110, 1],
    [{ 'max-pages': 2, limit: 60 }, 60, 1],
    [{ limit: 55 }, 55, 0],
    [{ pages: 1 }, 55, 0],
    [{}, 550, 9],
    [{ pages: 12 }, 660, 11],
  ]) {
    const b = browser({ size: 55 });
    const rows = await market(b, { query: '试装用轮', all: true, ...opts });
    assert.equal(rows.length, total);
    assert.equal(b.clicks, clicks);
  }
});
test('invalid page or item counts stop before market navigation', async () => {
  for (const opts of [{ limit: 0 }, { pages: -1 }, { pages: 21 }, { 'max-pages': 21 }]) {
    const b = browser({ size: 55 });
    await assert.rejects(market(b, { query: '试装用轮', ...opts }), { code: 'INVALID_PAGINATION' });
    assert.equal(b.visits.length, 0);
  }
});
if (process.env.TAOBAO_OFFLINE_SDK) {
  test('OpenCLI SDK coerces search arguments before paginated reads', async () => {
    const { prepareCommandArgs } = await import(process.env.TAOBAO_OFFLINE_SDK);
    const root = process.env.TAOBAO_ADAPTER_DEST || join(homedir(), '.opencli', 'clis', 'taobao');
    const { command } = await import(join(root, 'market.js'));
    const input = { query: '试装用轮', pages: '2', 'max-pages': '2' };
    const args = prepareCommandArgs(command, input);
    assert.equal(args.pages, 2);
    assert.equal(args['max-pages'], 2);
    assert.equal(args.all, false);
    assert.equal(args.limit, undefined);
    const b = browser({ size: 55 });
    assert.equal((await command.func(b, args)).length, 110);
    const limited = prepareCommandArgs(command, { ...input, limit: '60', all: 'true' });
    assert.equal(limited.limit, 60);
    assert.equal(limited.all, true);
    assert.equal((await command.func(browser({ size: 55 }), limited)).length, 60);
  });
}
test('search honours explicit last page, no unknown extra navigation', async () => {
  const done = browser({ end: true });
  assert.equal((await market(done, { query: '试装用轮', pages: 3 })).length, 1);
  assert.equal(done.visits.length, 1);
  assert.equal(done.clicks, 0);
  const b = browser();
  const rows = await market(b, { query: '试装用轮', pages: 2 });
  assert.deepEqual(
    rows.map((r) => r.page),
    [1, 2]
  );
  assert.equal(b.visits.length, 1);
  assert.equal(b.clicks, 1);
  const empty = browser({ empty: true });
  assert.deepEqual(await market(empty, { query: '试装用轮', pages: 2 }), []);
});
test('search never hides a partial page on protection, stall or duplicate data', async () => {
  for (const [opts, code] of [
    [{ blockAfterClick: true }, 'SECURITY_BLOCK'],
    [{ blockAfterScroll: true }, 'SECURITY_BLOCK'],
    [{ stall: true }, 'PAGINATION_STALLED'],
    [{ duplicate: true }, 'PAGINATION_STALLED'],
    [{ emptySecond: true }, 'MARKET_NOT_READY'],
    [{ notReady: true }, 'MARKET_NOT_READY'],
  ]) {
    const b = browser(opts);
    await assert.rejects(market(b, { query: '试装用轮', pages: 3 }), { code });
    assert.equal(b.visits.length, 1);
    assert(b.clicks <= 1);
  }
});
test('sandbox install keeps unrelated files and excludes drafts, even if broken', (t) => {
  const dir = work(t);
  const source = join(dir, 'src'),
    dest = join(dir, 'dst');
  const fake = join(dir, 'opencli');
  writeFileSync(fake, '#!/bin/sh\ntouch "$TAOBAO_ADAPTER_DEST/unexpected-opencli"\nexit 1\n', { mode: 0o700 });
  const env = {
    ...process.env,
    PATH: dir + ':' + process.env.PATH,
    TAOBAO_ADAPTER_SRC: source,
    TAOBAO_ADAPTER_DEST: dest,
    TAOBAO_SKIP_DAEMON_RESTART: '1',
  };
  for (const d of [source, dest]) execFileSync('mkdir', [d]);
  writeFileSync(join(source, 'detail.js'), '1');
  writeFileSync(join(source, 'market.js'), '2');
  writeFileSync(join(source, 'future.todo.js'), 'function ???');
  writeFileSync(join(dest, 'market.js'), 'local');
  const install = (...names) =>
    execFileSync('bash', ['scripts/install-adapters.sh', ...names], { env, stdio: 'pipe' });
  install('detail.js');
  assert.equal(readFileSync(join(dest, 'market.js'), 'utf8'), 'local');
  install();
  assert.equal(readFileSync(join(dest, 'market.js'), 'utf8'), '2');
  assert(!existsSync(join(dest, 'future.todo.js')));
  assert(!existsSync(join(dest, 'unexpected-opencli')));
  assert.throws(() => install('future.todo.js'));
  assert.throws(() => install('../detail.js'));
});

test('unknown pagination, active login and protection stop before any extra navigation', async () => {
  const b = browser({ noNext: true });
  await assert.rejects(market(b, { query: '试装用轮', pages: 2 }), { code: 'PAGINATION_UNCONFIRMED' });
  assert.equal(b.visits.length, 1);
  for (const [url, code] of [
    ['https://login.taobao.com/', 'AUTH_REQUIRED'],
    ['https://sec.taobao.com/', 'SECURITY_BLOCK'],
  ]) {
    const p = browser({ url });
    await assert.rejects(detail(p, args), { code });
    await assert.rejects(market(p, { query: '试装用轮' }), { code });
    assert.equal(p.visits.length, 0);
  }
});
test('extra checkpoint metadata or concurrent writer never gets used', async (t) => {
  const dir = setupBatch(t),
    b = browser();
  const job = { id: pair, checkpoint: 'trial' };
  await detail(b, job);
  const file = join(dir, 'trial.json');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...saved, extra: 'private' }));
  await assert.rejects(detail(b, { ...job, resume: true }), { code: 'CHECKPOINT_MISMATCH' });
  writeFileSync(join(dir, '.reading'), '1');
  await assert.rejects(detail(b, { ...job, checkpoint: 'trial2' }), { code: 'BATCH_BUSY' });
  assert.equal(b.visits.length, 1);
});

// Optional end-to-end check of all injected expressions in a real, isolated browser.
// HTTP requests are intercepted by Playwright in an offline context. No live login is used.
if (process.env.TAOBAO_OFFLINE_BROWSER === '1') {
  test('Chromium offline renders controls, price matrix, pagination and a challenge', async (t) => {
    const { createRequire } = await import('node:module');
    const { chromium } = createRequire(import.meta.url)('playwright');
    const engine = await chromium.launch({ headless: true });
    t.after(() => engine.close());
    const context = await engine.newContext({ offline: true, serviceWorkers: 'block' });
    const requests = [];
    const cards = Array.from(
      { length: 55 },
      (_, index) =>
        '<div id="item_id_' +
        (Number(id) + index) +
        '"><h3>可供试装的轮子原始价格不含运费</h3><span>￥299</span>试验用轮毂总成安装支架</div>'
    ).join('');
    let protect = false;
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      const variant = url.searchParams.get('skuId');
      requests.push(url.href);
      const res = {
        item: { itemId: id, title: '试装用轮' },
        skuBase: {
          props: [],
          skus: [
            { skuId: sku, propPath: '12:33' },
            { skuId: other, propPath: '12:34' },
          ],
        },
        skuCore: {
          sku2info: {
            0: { price: { priceText: '299' } },
            [sku]: { price: { priceText: '299' }, quantity: 1 },
            [other]: { price: { priceText: '99' }, quantity: 4 },
          },
        },
      };
      const doc =
        url.hostname === 's.taobao.com'
          ? '<title>试装用轮</title>' +
            cards +
            '<span class="next-pagination-item next-current">1</span><button class="next-pagination-item next-next">下一页</button><script>document.querySelector("button").onclick=function(){' +
            (protect
              ? 'document.title="安全验证";'
              : 'document.querySelectorAll("div").forEach(el=>el.id="item_id_"+(Number(el.id.slice(8))+55));document.querySelector(".next-current").innerText="2";this.disabled=true;') +
            '}</script>'
          : '<title>商品详情</title><div data-pv="' +
            (variant === sku ? '12:33' : '12:34') +
            '" aria-checked="true">规格</div>' +
            '<input name="skuId" type="radio" value="660001234567"><input name="skuId" type="checkbox" value="660001234568" checked disabled>' +
            '<div id="nocaptcha" style="display:none"></div><script>window.__ICE_APP_CONTEXT__=' +
            JSON.stringify({ loaderData: { home: { data: { res } } } }) +
            '</script>';
      await route.fulfill({ contentType: 'text/html; charset=utf-8', body: doc });
    });
    const tab = await context.newPage();
    const page = {
      goto: (url) => tab.goto(url),
      getCurrentUrl: () => tab.url(),
      wait: async () => {},
      evaluate: (js) => tab.evaluate(js),
      evaluateOnce: (js) => tab.evaluate(js),
    };
    const first = await detail(page, args);
    assert.equal(first.price_status, 'consistent');
    assert.equal(first.requested_sku_price, 299);
    assert.equal((await detail(page, args)).read_source, 'open_page');
    await tab.evaluate(() => document.querySelector('[data-pv]').setAttribute('data-pv', '12:34'));
    assert.equal((await detail(page, args)).read_source, 'navigation');
    assert.deepEqual(requests, [link, link]);
    await tab.evaluate(() => {
      const detailTab = document.createElement('button');
      detailTab.innerText = '图文详情';
      detailTab.onclick = () => {
        document.title = '安全验证';
      };
      document.body.appendChild(detailTab);
    });
    await assert.rejects(detail(page, { ...args, desc: true, reviews: true }), { code: 'SECURITY_BLOCK' });
    assert.deepEqual(requests, [link, link]);
    await tab.evaluate(() => {
      document.title = '商品详情';
    });
    const rows = await market(page, { query: '试装用轮', pages: 2 });
    assert.equal(rows.length, 110);
    assert.equal(rows[0].item_id, id);
    assert.equal(rows[54].page, 1);
    assert.equal(rows[55].page, 2);
    assert.equal(rows[109].item_id, String(Number(id) + 109));
    const limited = await market(page, { query: '试装用轮', all: true, limit: 60 });
    assert.equal(limited.length, 60);
    assert.equal(limited[59].item_id, String(Number(id) + 59));
    assert.equal(rows[0].price, '299');
    protect = true;
    await assert.rejects(market(page, { query: '试装用轮', pages: 3 }), { code: 'SECURITY_BLOCK' });
    await assert.rejects(detail(page, args), { code: 'SECURITY_BLOCK' });
    assert.equal(requests.length, 5);
  });
}
