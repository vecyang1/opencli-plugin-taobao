# Changelog - OpenCLI Plugin Taobao

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2026-12-21] - 2026-12-21

### Added
- `clis/taobao/shop.js`: Absorbed JustOneAPI `shop-product-list-v6` capabilities — added `seller:<sellerId>` / `store.taobao.com` lookup resolution, `comprehensive` and `favorites` (`hotkeep_desc`) sort options, tightened sales regex, `biz30_sold`, `shop_id`, and `seller_id` fields, and removed leftover `shop-product-list-v6.todo.js` scaffold.
- `tests/market_and_reviews.test.js`: Added regression test verifying `resolveShopTargetUrl` (`seller:<id>`, `favorites`, `comprehensive`) and `parseExactMonthlySales`.

## [1.4.0] - 2026-12-18

- 单项详情直接打开商品，按需复用同一已选规格的近期页面。分开返回商品参考价、规格表价格、页面来源和观察时间。拒绝区间、负数、分值冲突、重复规格号及未就绪或控件矛盾的页面，忽略禁用或未勾选的控件。
- 在 `detail` 内增加 `--checkpoint` 和 `--resume`，按商品和规格成对去重，分离本次与历史记录，限量串行并在验证或登录时停止。
- 搜索核对关键词及实际页码，卡片更新不能单独证明翻页。加载图文、补充评论和翻页只允许执行一次。登录、验证、数据缺失或翻页停滞时报告明确错误。
- 显式页数与全量搜索保留目标页中的全部去重商品。明确指定商品数后按此截断，修复每页隐含 48 件或 50 件上限造成的漏项。
- 安装器支持只同步指定适配器并跳过浏览器桥重启。排除草稿，补充断点、异常和断网 Chromium 的回归测试。

## [2026-12-13] - 2026-12-13

### Maintenance
- Auto-sanitize privacy files and local paths (`9392140`)

## [2026-12-10] - 2026-12-10

### Added
- `detail.js`: Absorbed JustOneAPI `product-details-v12` seller & SKU metadata fields into `taobao detail` (`seller_id`, `shop_id`, `shop_url` via exported `extractSellerMeta`, plus `prop_path` on `sku_variants`).
- `tests/market_and_reviews.test.js`: Added deterministic unit test verifying `extractSellerMeta` and `prop_path` contract.

## [2026-12-07] - 2026-12-07

### Fixed
- `orders.js`: Synced runtime SPA hydration polling upgrade (15s timeout, waiting for actual `hasOrders || hasEmpty` instead of premature break on SPA shell `hasShell`, and throwing an explicit hydration error when page 1 yields zero orders without an empty-state marker) back into SSOT repo and exported `__test__` helpers.

### Hardened
- `tests/orders_hydration.test.js`: Added deterministic contract tests covering `evaluateAuthHydrationProbe`, `isEmptyOrderPageText`, and `shouldThrowUnhydrated`.
- `scripts/install-adapters.sh` & `AGENTS.md`: Added unified `npm run install-adapters` deployment script and SSOT anti-drift rule prohibiting direct edits to `~/.opencli/clis/taobao`.
- `.github/workflows/ci.yml`: Added automated Node 22 CI workflow running `npm test` on push/PR.

## [2026-11-28] - 2026-11-28

### Fixed
- `market.js`: Fixed 70%+ top-seller drop on 2025/2026 Taobao search pages by scanning `[id^="item_id_"]` and `data-spm-act-id` cards first (capturing hot-ranked and `click.simba.taobao.com`-wrapped official flagship listings) before direct link fallback, normalizing item URLs, tagging each item with `page`, and tightening next-page click + fingerprint flip detection.
- `detail.js`: Extracted structured buyer reviews directly from `window.__ICE_APP_CONTEXT__` (`componentsVO.rateVO.group.items` / `rateList`) at zero extra network cost (even without `--reviews`), and hardened DOM fallback review parsing to exclude date/metadata lines from review content.

### Changed
- `market.js`: Raised default multi-page capture when neither `--limit` nor `--pages` is passed from 1 page (40 items) to aggressive multi-page discovery (80 items / up to 3 pages), while strictly honoring explicit `--pages` and `--limit`.
- `tests/market_and_reviews.test.js`: Added Rung 4 tests covering `item_id_` / `simba` card ID extraction, canonical URL normalization, pagination selectors, and `rateVO` structured review parsing.

## [2026-11-22] - 2026-11-22

### Added
- `detail.js`: Default SKU-pinned URLs (`&skuId=<skuId>`) on both top-level `url` and every real `sku_variants[].url`, preserving canonical Tmall/Taobao hosts (`detail.tmall.com` vs `item.taobao.com`), exposing `base_url` + `selected_sku_id`, and adding optional `--sku <skuId>` targeting (never fabricating `skuId` on non-SKU prop `vid` fallbacks).
- `resolve-link.js`: Preserves `skuId` and Tmall host in `canonical_url` and emits `sku_id`.
- `tests/sku_url.test.js`: Added deterministic Rung 4 contract tests covering default SKU pinning, explicit `--sku` / URL `skuId`, Tmall host preservation, fallback non-fabrication, and `resolve-link` preservation.

## [2026-11-19] - 2026-11-19

### Fixed
- `orders.js`: Synced runtime SPA hydration & SSO bounce 12s polling fix from `~/.opencli/clis/taobao/orders.js` back into SSOT repo (replaces rigid 3.5s wait).

### Hardened
- `tests/adapter_scripts.test.js`: Added byte-for-byte SHA-256 drift gate between `clis/taobao/*.js` and `~/.opencli/clis/taobao/*.js` when the runtime directory exists.

## [2026-11-16] - 2026-11-16

### Documentation
- Document new Taobao parity commands (`a7a2405`)

## [1.4.0] - 2026-11-13

### Features
- **OneBound & JustOneAPI 淘宝轮子全量对标补齐**：
  - `market.js` 新增 `--min-price` 与 `--max-price` 价格区间筛选参数。
  - 新增 `shop.js`：淘宝/天猫店铺档案与全店商品多页抓取（支持销量/上新/价格排序及店内搜索）。
  - 新增 `questions.js`：商品「问大家」买家真实问答提取。
  - 新增 `image-search.js`：淘宝拍立淘以图搜同款。
  - 新增 `similar.js`：同款、相似款与看了又看推荐提取。
  - 新增 `suggest.js`：零登录极速搜索下拉联想词推荐。
  - 新增 `resolve-link.js`：淘宝/天猫/1688 分享短链（`m.tb.cn`）规范链接与商品 ID 解析。
  - 新增 `tests/adapter_scripts.test.js`：全量 16 个适配器语法、`cli()` 契约与注入脚本编译校验。

## [2026-11-13] - 2026-11-13

### Features
- Add safe visual detail extractor, SKU unmasking, and review photo inspection (`2ddc8b7`)

### Fixes
- Progressive 4-step scroll, tmall.hk selector, adaptive max-pages and 2-page zero-yield guard (`69d0323`)
- Smart pagination polling, dynamic ceiling and ad attrition compensation (`43bf0fe`)
- Dynamic multi-page calculation from limit and auto-expanded limit from pages (`7e3eb8b`)

### Maintenance
- Auto-sanitize privacy files and local paths (`cab6834`)

## [1.3.2] - 2026-11-10

### Added
- **Direct Page Jumping (`--page`)**: Added `--page <N>` argument in `opencli taobao orders` to jump directly to any arbitrary historical page.
- **Deep Order History Traversal (`--all`)**: Expanded `--all` traversal boundary up to 200 pages (10,000 orders).
- **Enriched Order Fields**: Added unit price, quantity, and payment method extraction in order records.

### Fixed
- **Smart Pagination Polling**: Replaced fixed sleep wait in order pagination with smart DOM polling that detects order ID state transitions.
- **Market Scraper Cleaning**: Stripped repeated shop prefix markers and cleaned location field pollution in `opencli taobao market`.

## [1.3.1] - 2026-11-10

### Fixed
- Enhanced Fusion pagination selector matching and fallback URL query parameters (`&s=${page*44}&page=${page+1}`).
- Added human captcha challenge detection (`sec.taobao.com` and `#nc_1_wrapper`) with fail-safe error envelopes.
- High-precision price extraction combining `priceInt` and `priceFloat` DOM selectors.

## [1.3.0] - 2026-11-09

### Added
- **Market Research Command (`market`)**: Added `opencli taobao market` adapter for extracting active marketplace listings by keyword with multi-page pagination, item IDs, live prices, sales volumes, shop names, and service tags.
- Added typed `AUTH_REQUIRED` contract handling for market search redirects to login.

## [1.1.1] - 2026-09-02

### Fixed
- Fixed injected script parsing in `sync` and `chat` commands after role sanitization.
- Cleaned empty custom payload formatting to prevent rendering empty `{}` brackets in message logs.
- Sanitized hardcoded usernames and contact identifiers across examples and help documentation.

## [1.1.0] - 2026-08-30

### Added
- **Time Offset Synchronization (`sync --offset`)**: Added backward-offset time cursor pagination to extract historical chat threads.
- **Typed Auth Error Contracts**: Added explicit `AUTH_REQUIRED` status code and guidance when redirected to Taobao login pages.

## [1.0.0] - 2026-08-29

### Added
- Initial release of `opencli-plugin-taobao`.
- Browser-bridge integration accessing buyer chat histories, 10-year historical order ledgers, purchased shop directories, and saved favorites without triggering bot detection.
