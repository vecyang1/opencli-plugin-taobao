# 🛍️ opencli-plugin-taobao

[![Latest Release](https://img.shields.io/github/v/release/vecyang1/opencli-plugin-taobao)](https://github.com/vecyang1/opencli-plugin-taobao/releases/latest)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](https://www.gnu.org/licenses/agpl-3.0)
[![OpenCLI](https://img.shields.io/badge/OpenCLI->=1.8.6-orange.svg)](https://github.com/jackwener/OpenCLI)

> **Taobao Buyer Chat History, 10-Year Historical Orders, Bought Shops, Collected Favorites, and AI Semantic Reasoning Suite for OpenCLI.**

淘宝买家旺旺聊天记录、已买到的宝贝（跨年订单流水）、购买过的店铺与宝贝收藏夹全域智能套件插件。

---

## 🌟 Highlights

1. **按需读取。** 商品详情可在确认商品、规格和页面状态后复用已有标签。淘宝仍可能要求登录或人工验证。遇到验证立即停止，不自动重试。
2. **⚡ Deep Backward Time Cursor Pagination**: Automatically pages backwards through `_imsdk` time cursors (`listPrevMsgs`) to pull complete historical chat logs across years.
3. **📦 10-Year Multi-Tier Retrieval**:
   - `opencli taobao orders`: Multi-page order extraction (order ID, date, shop, SKU spec, paid amount, status).
   - `opencli taobao bought-shops`: Multi-category shop inventory (24+ categories like Digital, Home, Apparel).
   - `opencli taobao favorites`: Virtual scroll extractor for collected items, prices, and discounts.
   - `opencli taobao cart`: Live shopping cart items.
4. **🧠 AI Semantic Reasoning**: Structured extraction of seller warranty commitments (保修/包邮), customized product specifications, dispute evidence chains, and out-of-platform payment risks.

---

## 🚀 Installation

```bash
opencli plugin install github:vecyang1/opencli-plugin-taobao
```

源码安装使用仓库脚本。脚本只复制可发布的适配器，排除测试和草稿。只同步指定命令时可保留正在使用的浏览器桥。

```sh
TAOBAO_SKIP_DAEMON_RESTART=1 npm run install-adapters -- detail.js market.js
```

## 小批量只读核价

先在搜索结果中选少量候选。单项默认直接打开商品页一次，不先访问首页。使用已有会话时可显式允许复用近期页面。下方数字只演示格式，运行前换成待查的商品号、规格号和一个新断点名。

```sh
opencli taobao market "试装用轮" --pages 1 -f json
opencli taobao detail 123456789012 --sku 550001234567 -f json
opencli taobao detail 123456789012 --sku 550001234567 --site-session persistent --keep-tab true --reuse-page true -f json
items='123456789012:550001234567,123456789012:550001234568'
opencli taobao detail "$items" --checkpoint wheels01 -f json
opencli taobao detail "$items" --checkpoint wheels01 --resume true -f json
```

- 复用仅适用于单项。要求当前标签加载完成、打开不超过 90 秒、页面数据与链接中的商品号相同、目标规格与链接及选中控件相同。无法确认时重新导航一次。页面未就绪、规格控件相互矛盾或对应多个规格时不采信。禁用的控件和未勾选的单选框、复选框不参与判定。规格表缺少目标编号时报 `SKU_NOT_FOUND`，同一编号有多行时报 `SKU_AMBIGUOUS`。登录或验证页会立即停止。常规读取不用本地断点价。
- 批量仅查明确的商品号和规格号。相同组合保留首个，同商品不同规格分开。每份清单最多 20 项，每次串行读最多 3 项，相邻两项之间至少暂停 6 秒。批量不能附带评论、长图、单独的 `--sku` 或页面复用。只查看 `fresh` 获取本次新读数据。`history` 保留旧记录原始时间。`complete` 和 `remaining` 表示清单进度，不能当成价格已确认。
- 只有主动加 `--resume true` 才读历史。清单去重后的顺序必须相同，从首次创建起 15 分钟内有效。完成后再续读只返回历史。过期需用新断点名重新核价。不自动覆盖或删除记录。
- `SECURITY_BLOCK` 表示页面要求人工验证，`AUTH_REQUIRED` 表示需要登录。立即停下，人工处理后再决定是否续读。每完成一项原子保存一次，遇错不继续下一项。搜索按可确认的末页停止。翻页要求搜索词一致，且第 2 页起有匹配的活动页码或地址页码。只有卡片变动、缺少翻页控件、页码跳跃、重复或无法解析时，报错并丢弃当次部分结果。
- 翻页、加载图文和补充评论要求浏览器桥支持 `evaluateOnce`。每次动作前核对当前页。`SINGLE_EXECUTION_REQUIRED` 表示浏览器桥无法保证动作只执行一次，可用单页搜索或默认详情读取。

### 搜索数量和翻页

`market` 按商品号全程去重，保留首次出现的页码。遇到已确认的末页或已取足指定数量就停。每页实际条数可以不同。

| 参数 | 返回范围 |
| --- | --- |
| 默认 | 最多 3 页、80 件 |
| `--pages 2` | 前 2 页的全部去重商品。两页各 55 件且没有重复时返回 110 件 |
| `--pages 2 --limit 60` | 前 2 页中最先出现的 60 件去重商品，若不足则保留实际数量 |
| `--all true` | 读到末页或页数上限，默认最多 10 页，不给每页或整批设定推算件数 |
| `--limit 60` | 只给商品数时最多 10 页，取足后停止。与 `--all true` 同用仍限制为 60 件 |

`--pages` 和 `--max-pages` 均接受 1 至 20 的整数。两者同用取较小值，指定页数后也适用于 `--all true`。只有 `--max-pages` 时仍执行默认的 3 页、80 件限制。商品数必须为正整数。

### 怎样读价格

| 字段 | 判断依据 |
| --- | --- |
| `price`、`price_source` | 商品参考价。依次取默认价格项 `sku_matrix_default`、商品摘要 `item_summary` 或价格元素 `price_element`。同一来源有主价和副价时取较低正价。缺价为 `null` |
| `requested_sku_price` | 仅取请求规格在页面规格表中的价格。只接受完整正金额，金额文本和分值同时存在时必须相符。区间、负值、不一致或缺价返回 `null`，不回填商品价 |
| `price_status` | `consistent` 表示选中规格和请求吻合，且两种参考价相同。`conflict` 表示两价不同。`unconfirmed` 表示选中状态或商品参考价缺证。`unknown` 缺规格价。`disabled` 无可用库存。`item_only` 仅查商品 |
| `read_source`、`observed_at` | `navigation` 本次导航，`open_page` 已有标签。观察时间是实际读取时间。单项另给出 `page_loaded_at` 便于核对旧页 |
| `selected_sku_id`、`observed_sku_id` | 单项链接指向的建议规格与页面控件实际选中规格分开。控件不明确时后者为空 |

这些价格只能用来筛选候选。下单前另核规格、数量、运费和最终应付价。

### 断点与诊断

断点默认写到 `~/.cache/opencli-taobao/quotes`。可以用 `TAOBAO_CHECKPOINT_DIR` 指向仅本用户可读写的目录。断点名限 1 至 48 个英文字母、数字、下划线和连字符。仅存清单编号、时间、价格、来源和状态。目录内的 `.reading` 保存正在工作的进程号。若异常退出造成 `BATCH_BUSY`，先检查进程是否仍在，确认已退出后只清理这一个锁文件。阅读策略集中在 `clis/taobao/detail.js` 的 `POLICY`。

---

## 📖 Available Commands

```bash
# 1. List seller conversations
opencli taobao sessions --limit 20 -f table

# 2. Extract full chat history with a seller (auto backward pagination)
opencli taobao chat "某数码专营店" --limit 50 -f table

# 3. Extract 10-year historical orders (supports arbitrary page jumping & deep traversal)
opencli taobao orders --pages 3 -f table
opencli taobao orders --page 5 --pages 2 -f table
opencli taobao orders --all -f json

# 4. Extract bought shops
opencli taobao bought-shops --category "数码" -f table

# 5. Extract favorites
opencli taobao favorites --limit 20 -f table

# 6. Check shopping cart
opencli taobao cart -f table

# 7. AI Semantic Reasoning on seller commitments & dispute evidence
opencli taobao reason "某官方旗舰店" -f yaml

# 8. Market research across active listings (with price range filter)
opencli taobao market "小个子秋装连衣裙" --pages 2 --min-price 50 --max-price 300 -f table

# 9. Shop detail & full in-shop product listing
opencli taobao shop "anker" --sort sales --pages 2 --limit 24 -f table

# 9b. Item landing-page detail with default SKU-pinned direct URLs (`&skuId=`)
opencli taobao detail 818133532091 --sku 5803089158235 -f json

# 10. Product Q&A ("问大家"), visual image search, similar items, suggestions & short-link resolver
opencli taobao questions 818133532091 --limit 20 -f table
opencli taobao image-search ./sample.jpg --limit 20 -f table
opencli taobao similar 818133532091 --limit 20 -f table
opencli taobao suggest "折叠椅" --limit 10 -f json
opencli taobao resolve-link "https://m.tb.cn/h.gX12345" -f json

# 11. Export chat history to Markdown / HTML
opencli taobao export "某品牌专卖店" --format html --output ./chat.html

# 12. High-speed batch sync
opencli taobao sync --limit 30 -f json
# Chunked / resumable sync: skip the first N conversations (added in 1.1.0).
# Without --offset every call re-syncs the top N; chunked callers must advance it.
opencli taobao sync --offset 30 --limit 30 -f json
```

---

## 🔐 Login state

When the browser session is logged out, Taobao redirects the IM page to `login.taobao.com`; every chat-page command (`sessions`, `chat`, `sync`, `reason`, `export`) then raises a typed `AUTH_REQUIRED` (exit 77) instead of a cross-origin `SecurityError`. Fix it with:

```bash
opencli taobao login
```

Note for consumers: OpenCLI prints its error envelope as YAML even under `-f json`, and folds long messages across lines.

## 本地安装与复核

安装器仅复制普通适配器文件，跳过带额外后缀的草稿和测试。默认安装全部并重启浏览器桥。局部更新用上方带文件名的命令，避免覆盖无关文件。跳过重启时需另查当前命令注册是否生效。

```sh
opencli taobao detail --help
opencli list --site taobao -f json
```

沙箱测试不会写入运行目录。只有本机已有 Playwright 和 Chromium 时才执行最后一行。浏览器用隔离的离线环境，通过内存中的模拟响应验证完整页面脚本和翻页，不连接淘宝。

```sh
sandbox="$(mktemp -d)"
TAOBAO_ADAPTER_DEST="$sandbox" TAOBAO_SKIP_DAEMON_RESTART=1 npm run install-adapters
TAOBAO_ADAPTER_DEST="$sandbox" npm test
TAOBAO_ADAPTER_DEST="$sandbox" TAOBAO_OFFLINE_BROWSER=1 npm test
```

若沙箱可以解析已安装的 OpenCLI SDK，设置 `TAOBAO_OFFLINE_SDK` 为该版本 `dist/src/execution.js` 的绝对路径，可加测实际参数转换。该测试只向模拟页面读取商品。

线上复核要另行确认真实商品和实际选中规格，再核对返回的价格来源。离线测试不能证明平台验证出现的频率。

## 📝 Changelog

- **1.3.0** — feat: `opencli taobao market` adapter for active Taobao market research with price, sales, shop, service tags, and multi-page pagination.
- **1.1.1** — fix: the `sync`/`chat` injected scripts failed to parse (`senderNick` declared twice) since 1.1.0's sanitize commit; empty custom payloads no longer render as `{}`; `sync --msg-limit` help states its 20–2000 clamp.
- **1.1.0** — `sync --offset` for chunked sync; typed `AUTH_REQUIRED` on the login redirect; README/help privacy scrub.

## Agent 接入与分布式共建

Agent接入后可自行推理, 也可以完善和提交回改进。

- **自主推理与执行**：Agent 接入本仓库后，可通过 `--help`、结构化输出或内置诊断命令自行推理调用链路与参数契约，无需人工逐步拆解。
- **分布式改进与回馈**：当在实际使用中由 Agent 扩展了新适配器、修复了边界问题或优化了工作流，欢迎直接让 Agent 运行测试套件并通过 `gh pr create` 提交改进，共同演进本仓库。

## 📄 License

This project is licensed under the [GNU Affero General Public License v3.0 (AGPL-3.0-or-later)](./LICENSE).
