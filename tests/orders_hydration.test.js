import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ORDERS_PATH = path.resolve(__dirname, '../clis/taobao/orders.js');

async function importOrdersWithStubs() {
  const raw = fs.readFileSync(ORDERS_PATH, 'utf-8');
  const stubbed = raw
    .replace(
      /import\s+\{[^}]*\}\s+from\s+['"]@jackwener\/opencli\/registry['"];?/g,
      'const Strategy = { COOKIE: "cookie", PUBLIC: "public" }; const cli = (cfg) => cfg;'
    )
    .replace(
      /import\s+\{[^}]*\}\s+from\s+['"]@jackwener\/opencli\/errors['"];?/g,
      'class AuthRequiredError extends Error {} class CliError extends Error {}'
    );
  const dataUrl = `data:text/javascript;base64,${Buffer.from(stubbed, 'utf-8').toString('base64')}`;
  return await import(dataUrl);
}

describe('Taobao Orders SPA Hydration & Empty-State Guard', () => {
  test('orders.js waits for actual order rows or explicit empty state instead of breaking on SPA shell alone', async () => {
    const mod = await importOrdersWithStubs();
    const { evaluateAuthHydrationProbe, isEmptyOrderPageText, shouldThrowUnhydrated } = mod.__test__;

    assert.deepEqual(evaluateAuthHydrationProbe(null), { isAuth: false, ready: false });
    assert.deepEqual(
      evaluateAuthHydrationProbe({ hasShell: true, hasOrders: false, hasEmpty: false, isLogin: false }),
      { isAuth: true, ready: false }
    );
    assert.deepEqual(
      evaluateAuthHydrationProbe({ hasShell: true, hasOrders: true, hasEmpty: false, isLogin: false }),
      { isAuth: true, ready: true }
    );
    assert.deepEqual(
      evaluateAuthHydrationProbe({ hasShell: true, hasOrders: false, hasEmpty: true, isLogin: false }),
      { isAuth: true, ready: true }
    );

    assert.equal(isEmptyOrderPageText('已买到的宝贝 没有找到符合条件的订单'), true);
    assert.equal(isEmptyOrderPageText('已买到的宝贝 加载中...'), false);

    assert.equal(
      shouldThrowUnhydrated({
        pageIndex: 1,
        pageOrdersLength: 0,
        startPage: 1,
        query: '',
        statusFilter: '',
        emptyState: false,
      }),
      true
    );
    assert.equal(
      shouldThrowUnhydrated({
        pageIndex: 1,
        pageOrdersLength: 0,
        startPage: 1,
        query: '',
        statusFilter: '',
        emptyState: true,
      }),
      false
    );
    assert.equal(
      shouldThrowUnhydrated({
        pageIndex: 1,
        pageOrdersLength: 0,
        startPage: 2,
        query: '',
        statusFilter: '',
        emptyState: false,
      }),
      false
    );

    const src = fs.readFileSync(ORDERS_PATH, 'utf-8');
    assert.match(src, /15000/, 'orders.js must poll up to 15s for SPA hydration');
    assert.match(src, /淘宝订单列表未完成水合渲染/, 'orders.js must fail loudly when page 1 stays unhydrated');
  });
});
