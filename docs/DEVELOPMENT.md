# 开发文档

面向想读懂或修改本项目代码的人：技术栈、架构、数据流、代码约定和改动后的自检步骤。使用说明见 [README](../README.md)，参与贡献的流程见 [CONTRIBUTING](../CONTRIBUTING.md)。

## 项目定位

给 Hydro OJ 比赛用的**即开即用**大屏 / 滚榜工具：用户只需提供 **Hydro OJ 地址、比赛 ID、MOD 账号** 三样东西，其余都有默认值。**零依赖**：没有 `package.json`、没有构建、没有 lint，前端是纯 HTML + 原生 JS，后端是单文件 Node 服务。用户可见文案和注释都是中文，保持一致。

## 技术栈

| 层 | 选型 | 说明 |
|---|---|---|
| 运行时 | **Node.js ≥ 18.14.1**（实测 v24.22.2） | CommonJS，**零第三方依赖**：没有 `package.json` / `node_modules` / 构建步骤；用到全局 `fetch`、`Headers.getSetCookie()`（低版本会静默拿不到 cookie） |
| 服务端 | 单文件 `server/index.js` | `http` 起服务；手写极简 WebSocket（RFC6455 文本帧，只发不收）；`fetch` 轮询 Hydro REST；`crypto`（HMAC token / md5 头像）；内存状态 + WS 广播 |
| 前端 | 原生 **HTML + CSS + 原生 JS** | 无框架、无 bundler、无 ES module import；脚本按 classic script 引入，跨文件共享 `window.connectLive` / `window.fetchJSON` 等全局；大屏与滚榜页的样式和动效（FLIP、慢滚、场景轮播）都是手写 |
| 数据源 | Hydro OJ HTTP API | `/contest/<tid>/scoreboard`（匿名榜单）、`/d/system/status`（判题机）、`/record?tid=`（提交，按比赛所在域）、`/contest/<tid>/scoreboard/cdp`（榜单 CDP zip，滚榜用，需 MOD 登录）；头像按 Hydro `lib/avatar.ts` 规则拼 URL |
| 持久化 | JSON 文件 | `data/config.json`（配置 + OJ 账号密码 + `secret`，gitignored）、`data/balloons.json`（气球送达）、`data/default-photo.bin`（滚榜默认照片）；其余状态只在内存，重启丢失 |
| 通信 | WebSocket `/ws`（下行）+ HTTP `/api/*`（上行） | 服务端每轮轮询把整份 `snapshot` 推给所有页面；页面只渲染，页面→服务端一律走 HTTP API |
| 部署 | Windows / Linux | `node server/index.js`（`start.bat` / `start.sh`），默认监听 `0.0.0.0:8770`，`PORT`/`HOST` 环境变量优先；内网多机访问用 `tools/allow-firewall.bat` 放行端口；无数据库、无容器 |
| 浏览器 | Chrome / Edge 100+ | 多显示器检测与副屏投屏依赖 Screen Details API（需 https 或 localhost）；大屏建议 F11 全屏 |
| 测试 | `node --check` + curl + 浏览器实测 + `demo/_dev/` 回归脚本 | 回归脚本在 Node `vm` 里加载 `demo/core.js`，与官方 Hydro resolver 的计分模型和封榜榜单顺序逐条比对（不含解封顺序，见「常用命令」） |

## 常用命令

```bash
node server/index.js                 # 启动，默认 0.0.0.0:8770（start.bat / start.sh 等价）
PORT=9000 HOST=127.0.0.1 node server/index.js   # 环境变量优先于 data/config.json 里的 port
```

需要 Node ≥ 18.14.1（用到全局 `fetch` 和 `Headers.getSetCookie()`；版本太老时 `getSetCookie` 缺失会静默拿不到 cookie，MOD 登录失败）。

没有服务端测试。唯一的回归测试在 `demo/_dev/`，在 Node `vm` 里加载 `demo/core.js` 跑 CDP 解析与官方滚榜算法对比（路径基于 `__dirname`，在哪个目录执行都行）：

```bash
node demo/_dev/verify-cdp.js [CDP目录]        # CDP 解析 / 资源 / 模型加载；不传目录只跑内置示例
node demo/_dev/verify-official.js [CDP目录]   # 计分模型 + 封榜榜单顺序对照官方 Ti/wi；不传目录跑内置示例（不覆盖解封顺序，见「已知未完成项」）
```

退出码非 0 表示断言失败。改 `core.js` 里的计分 / 排序逻辑后必须跑；解封顺序不在测试范围内（见「已知未完成项」）。

## 架构

```
Hydro OJ ──(轮询 pollInterval)──> server/index.js ──WebSocket /ws 推 snapshot──> web/*.html（只渲染）
                                        └─ JSON API /api/*（控制台写操作、滚榜数据）
```

**服务端 `server/index.js`（单文件）**
- `HydroClient`：自己维护 cookie jar；`cleanUrl` 按 `domain` 拼 `/d/<domain>` 前缀（空或 `system` 不拼）。用到的 Hydro 接口见 README「数据来源与权限」表。
- 两条数据路径产出**同一种 model 形状**（`{name, duration, freezeAt, problems, teamList, fts, phase, begin, end, lock, ...}`，每队 `probs[pid] = {status: none|ac|wa|pending, tries, time, outcome?}`）：
  - `buildModelFromScoreboard`：匿名 scoreboard JSON → 赛时 model。题格是**从 HTML 显示值里正则解析**的（`+n` / `-n` / `h:mm`），`score >= 100` 判 AC，一血靠 cell `style` 里有 `background-color` 判断。封榜期格子里的橙色 `<span style="color:orange">+N</span>`（Hydro `acm.scoreboardRow`，N = 封榜后提交数）由 `PENDING_SPAN` 解析成 `status: "pending"` + `tries`（封榜前错误次数）+ `pendingCount`；只有封榜后提交的格子没有 `raw`，不能按 `raw` 过滤。Hydro 榜单格式变化时这里最先坏。
  - `buildModelFromCdp`：`/contest/<tid>/scoreboard/cdp` 下载的 CDP zip（`readZip` 零依赖解压，只支持 store/deflate）→ 滚榜 model，封榜后提交变成 `status: "pending"` + `outcome`。规则必须与 `web/core.js` 的 `buildModel` 完全一致（剔除 `NON_SCORING`、`judgement-types.solved` 判通过、题目按 `ordinal` 排序、`BALLOON` 调色板相同）；单题格子逻辑在 `problemCell`。头像取 `teams/<id>/`、`organizations/<id>/` 下的 `.url`（或小图片转 data URL），比赛 logo 内嵌为 data URL。
  - `resolverWithLogin`：未登录先登录；CDP 请求被重定向到 `/login`（会话过期）就重登一次再试。不能用 `hydro.cookie` 判断是否登录（匿名轮询也会拿到游客 sid）。
  - `prepareResolver` 是 single-flight（同时多个请求只登录 / 下载一次，控制台「测试连通性」也走它）；匿名触发失败后 10 秒内不再重试。
  - CDP 是不可信输入：zip 条目解压都要带上限（`zipEntry(files, name, cap)`，默认 64MB）；头像只内嵌 ≤2MB 的图片，且按实际写进 JSON 的 base64 份数计总量 ≤30MB（`chargeAssets`，超出的队退回链接 / 默认头像），链接经 `safeAssetUrl` 只放行 http(s)。
- 会话 cookie：`HydroClient.login` 用独立 cookie 登录，成功后整体替换并把 `epoch` +1；`req` 只在发出时的 `epoch` 未变时才回写 cookie，避免登录期间在途的匿名轮询把 MOD sid 覆盖成游客 sid（或把失败登录清掉的旧 sid 写回来）。换连接配置用 `hydro.resetSession()`，别直接赋值 `hydro.cookie`；重置前发出、重置后才回来的登录结果会被丢弃（`resetGen`，`doLogin` 另按 `cfgGen` 不覆盖 `state.login`）。登录失败页里只要解析出 `XxxError` 就判失败（失败时 Hydro 也会发游客 sid）。
  - 两者都走 `recount()` 排序：过题数降序 → 罚时升序 → 最后 AC 时间升序 → 原始顺序（与官方一致，别改）。
- `snapshot()` 是推给所有页面的唯一载荷；状态变化后调 `broadcast()`。
- WebSocket 是手写的极简实现：只发文本帧，收到的帧只识别 close，不解析客户端消息。页面→服务端的交互一律走 HTTP API。
- 判题机：`normalizeMachines` 归一化 `/status`（只留必要字段；`online` 按 `REPORT_EVERY` 周期 + 5 分钟算，**别用 Hydro 的 `isOnline`**；内存用 `total - available`），每 `MACHINES_EVERY_MS`（60s）拉一次；`judgeHealth` 从原始提交记录算评测积压（只看状态和时间；等待时长从本服务第一次看到它在等算起，用 `pendingSince`，别改回按提交时间算——重测和时钟偏差会误报；拿不到提交列表返回 `null` = 无法判断）。控制台判题机区块用 `HC.machinesSig` 按分钟重画。snapshot 里是 `machines: {stats, judge}`。
- 提交记录：`normalizeRecords(rec, lockMs)` 从 ObjectId 解出 `submitAt`（ms），并把封榜后提交的结果隐去（`status = -1`、time/memory/judgeAt 清零）——轮询带 MOD 会话能看到真实结果，而 snapshot 是公开推送的，别把这步挪到前端。
- 奖牌分界：`core.js` 的 `MEDAL_CUTS` / `setMedalCounts({gold,silver,bronze})`（枚数，累计成名次分界）；`resolver.html` 从 snapshot 的 `awards` 注入，变了就 `render()`。
- 管理员鉴权：token = `HMAC(secret, "admin:" + adminPassword)`，请求头 `x-admin-token`。所有写操作（`POST /api/config|test|balloons|awards|resolver/import|resolver/photo`、`DELETE /api/resolver/photo`）都要校验。重启后 token 仍有效；改 adminPassword 会使旧 token 失效。
- `POST /api/config` 只在连接字段（地址 / 域 / 比赛 ID / MOD 账号密码）变化时清 cookie、清模型与滚榜缓存、重新登录、重启轮询；只改管理员密码或高级设置不会打断数据。
- Hydro 返回 `{error}` 时经 `hydroErrorText` 转中文；网络错误经 `netErrorText` 转中文（Node 原始信息只有 `fetch failed`）；Hydro 请求默认 15s 超时（CDP 下载 120s，响应体边读边计数、超过 200MB 立即中止）。MOD 登录失败页是整页 HTML，`HydroClient.login` 只从里面抠 `类型: XxxError` 再经 `hydroErrorText` 翻译。
- `pollOnce` 用 `cfgGen` 代数丢弃换比赛前发出的旧轮询结果，`pollAgain` 保证轮询中途触发的立即刷新不丢；改轮询逻辑时保留这两个机制。
- 持久化只有 `data/config.json`（含 OJ 账号密码和 secret，gitignored）、`data/balloons.json`（气球送达状态）和 `data/default-photo.bin`（滚榜默认照片，启动时读进内存，`/api/resolver/photo` 直接从内存返回）。
- 滚榜默认照片：只收 PNG / JPG / GIF / WebP（`imageMime` 按文件头判断，**不收 SVG**——从本站地址打开能执行脚本），≤8MB，返回带 `nosniff` + `CSP default-src 'none'`。定名次卡片背景顺序：队伍照片 →（没有 / 加载失败 / 宽 < 480px）默认照片 →（没设）原图或默认头像虚化，逻辑在 `resolver.html` 的 `announceRank`。

**前端 `web/`**
- 服务端实时模型 `subs` 恒为空（匿名榜单只有每格汇总，没有逐条提交）：`screen.html` 里凡是读 `S.subs` 的场景都要有按格子统计的兜底（见 `problemStats`）；判题队列场景在 `subs` 为空时改用 `snapshot.records`（`renderLiveQueue`，按记录 id 复用行元素）。
- `screen.html` 的 `applyServerModel` 每次快照都会被调：用 `boardSig()` 指纹判断榜单没变就不重画；重画时保存/恢复 `#board.scrollTop`（`core.js` 的 `render()` 会先清空 board，scrollTop 会被浏览器归零，打断总榜慢滚分页）。
- 大屏翻页（`screen.html`）：`resetTimer` 串行驱动——总榜 / 分段榜每 `PAGE_MS`（`?page=` 秒，3~30，默认 6）调一次 `advanceScorePage` / `tickSeg`，都走 `pageDown`：把第一行被底边切到的行滚到顶部（分段榜减去吸顶段标题高度），返回 false 表示已在最后一屏 → 切下一场景。别再加独立的翻页定时器。
- 大屏倒计时：`applyServerModel` 存 `cdInfo = {begin, lock, end, skew}`（skew = snapshot.now − 本机时间），`cdState` 每次按真实时间算目标（开赛 → 封榜 → 结束）；`renderCountdown` 只在 `data-key` 变化时重建 `.cd2` 骨架，其余每 250ms 只改数字 / class。演示模式（无 `cdInfo`）退回 `cdLeft` 每秒减一。
- `screen.html`（赛时大屏，5 场景轮播）和 `resolver.html`（滚榜）是从 `demo/broadcast.html` / `demo/resolver.html` 复制来的，末尾追加了接服务端数据的胶水代码（`applyServerModel` / `loadFromServer`）。两边已经分叉（大屏的翻页、倒计时、题目统计、判题队列、封榜提示；滚榜的默认照片和转义），**不要在两边之间整段复制**：修 bug 以 `web/` 为准，`demo/` 只在同一段逻辑仍然相同时顺带同步。
- `web/core.js` 与 `demo/core.js` **当前完全相同**（渲染、计分、FLIP 动画、CDP 解析、音效、内置示例数据——比赛名 / 队名 / 学校 / 题目名已脱敏成虚构的，**不要换回真实比赛数据**，仓库是公开的）。回归测试只加载 `demo/core.js`，所以改动要两边同步，否则测试测不到线上代码。文件第 2 行是 27 万字符的内置数据，编辑器里请关掉对这个文件的自动格式化。
- 拼进 `innerHTML` 的 OJ 数据（队名、学校、题目名、头像链接等，选手可自填）一律过 `escHtml`（`core.js` 里定义，`screen.html` / `resolver.html` 共用；控制台用 `HC.esc`）。
- `live.js`：`connectLive`（自动重连）+ `fetchJSON`，所有页面共用。
- 控制台 = `console.html` + `console.css` + `console/*.js`（classic script，按 `console.html` 里的顺序加载：`base` → `widgets` → `page-*` → `app`）：
  - `base.js` 建全局命名空间 `HC`（工具函数、`HC.api`、令牌、页面注册表）；`HC.api` 永远 resolve 成 `{ok, message, ...}`，403 时自动回登录页。
  - 每个 `page-*.js` 调 `HC.page({path, label, icon, order, mount(root), update(snap)})` 自注册，导航按 `order` 生成。**`mount` 只在切页时调一次**（建骨架、绑事件、表单填一次初值）；**`update(snap)` 每次快照推送都会调**，只能刷新展示区，绝不能重写表单 / 重建带输入框的 DOM（否则每 2s 会冲掉用户输入）。用 `HC.changed(page, key, value)` 判断数据是否真变了再重画，路由在 mount 前会清空 `page.__memo`。
  - `widgets.js` 放跨页面共用片段；`HC.readiness()` 是「开赛准备清单」的唯一判定来源（总览与设置页共用）。
  - 首次使用（没填比赛 ID）登录后自动跳 `#/settings`。
- 静态文件只能通过 `/web/<file>` 访问；`/screen` `/resolver` `/console` 是固定路由，`/` 重定向到 `/screen`。

**滚榜规则**（操作序列、解封顺序、奖牌颜色、定名次卡版式）在 [`demo/README.md`](../demo/README.md) 里有完整规格和与官方 bundle 的对齐说明，改 `resolver.html` / `core.js` 前先读。

## 代码规范

### 1. 通用原则

- **零依赖、零构建、单文件服务**是硬约束：不要引入 npm 包、不要加打包器/框架、不要把页面改成需要编译的形式。
- 用户可见文案、日志、注释统一用**中文**；代码标识符用英文。
- 只改必要范围，保持现有对外路由（`/screen` `/resolver` `/console` `/api/*` `/ws`）与 `data/config.json` 字段兼容；破坏性变更要同步 README 与本文档。

### 2. 格式与风格

| 范围 | 约定 |
|---|---|
| `server/index.js` | 4 空格缩进、双引号、语句带分号、`require`（CommonJS） |
| `web/console/*.js` | 4 空格缩进、单引号、IIFE + `function` 写法（不用 ES module / 模板字符串跨行拼大段 HTML 时优先字符串拼接） |
| `*.html` / `*.css` | 2 空格缩进；内联脚本沿用所在文件的既有风格 |
| 命名 | 服务端函数小驼峰（`buildModelFromScoreboard`、`prepareResolver`）；常量全大写（`PORT`、`DEFAULT_CONFIG`、`BALLOON`）；model / API 字段 camelCase；Hydro 原始字段保持原名 |
| DOM | 控制台 id 小驼峰（`btnTest`、`btnPrepare`、`main`）；大屏/滚榜沿用既有 id（`opCnt`、`sc-score`、`anPhoto`…），**不要重命名**——`core.js` 按 id 查找 `#board`、`#badge`、`#spotTitle` 等，4 个页面共用，改一处会让其他页面静默失效 |
| CSS | 类名小写 + 连字符（`.page-title`、`.mod .metric`）；颜色/尺寸用现有 CSS 变量（`:root{--bg,--paper,--bd,--txt,--dim,--acc,--ok,--warn,--bad}`），别写死一套新色。控制台是**浅色**主题（状态色用 `--ok-bg/--ok-fg` 等成对变量）；大屏 / 滚榜页是深色投屏风格，两者不共用样式 |
| 长行 | `core.js` 第 2 行的 `DEMO_FEED` 有 27 万字符，**不要格式化**；关掉编辑器对这个文件的自动格式化，搜索时注意结果里会带出整行 |

### 3. HTTP API 约定

- 成功：`{ ok: true, ... }`；失败：`{ ok: false, message: "中文原因" }`（404/500 兜底用 `{ error }`）。
- **所有写操作**（`POST /api/config|test|balloons|awards|resolver/import|resolver/photo`、`DELETE /api/resolver/photo`）和 `GET /api/config` 都必须先 `isAdmin(req)`，未通过返回 403 + 中文提示；前端 `HC.api()` 收到 403 会自动清 token 回登录页。`/api/resolver` 不带参数匿名可调（公开的 `/resolver` 页在用：有现成数据直接返回，没有才触发一次拉取）；`/api/resolver?refresh=1` 会重新登录并下载 CDP，只允许管理员（控制台「拉取滚榜数据」）。
- `GET /api/config` 走 `publicConfig()`：**绝不返回 `password` / `adminPassword` / `secret`**（只返回 `hasPassword`、`adminPasswordIsDefault`）；任何日志/错误信息里不许出现密码、cookie、token 原文。
- 配置写入走 `validateConfigBody` → `mergeConfig` → `applyConfig`：OJ 地址经 `parseOjAddress` 拆成 `baseUrl` + `domain`（地址里的 `/d/<域>`），粘贴的比赛链接会顺带取出 `contestId`；只有连接字段变化才重新登录、清空模型 / 滚榜缓存；改管理员密码会在响应里带回新 `token`。前端 `page-settings.js` 的 `parseOj` 只做即时提示，改解析规则要两边同步。
- 新增接口必须同时：①在 `server/index.js` 注册路由；②在前端对应页面调用；③更新 README「数据来源与权限」或「功能说明」里对应的章节。

### 4. 数据流与模型

- 抓取只允许在 `HydroClient` 里做；解析/归一化只在 `buildModelFromScoreboard` / `buildModelFromCdp` / `normalizeRecords` 里做；页面不做计算、不直接请求 Hydro（避免 CORS 与凭据泄露）。
- 两条数据路径必须产出**同一种 model 形状**：`{name, duration(秒), freezeAt(秒), penaltyUnit, problems[], teamList[], fts, subs, phase(before|running|frozen|ended), begin/end/lock(ms 时间戳), contestId, fetchedAt}`；每队 `probs[pid] = {status: none|ac|wa|pending, tries, time(分钟), pendingCount?, outcome?}`。
- 榜单排序必须走 `recount()`：过题数降序 → 罚时升序 → 最后一次 AC 时间升序 → 原始顺序（与官方 `wi` 一致，别改）。
- 时间单位容易混：`duration/freezeAt` 是**秒**，`begin/end/lock` 是**毫秒时间戳**，`cell.time` 是**分钟**，CDP 的 `contest_time` 经 `ccsTime` 转成**秒**；新增字段明确写单位。
- 新数据先加进 `snapshot()`（唯一推送载荷），页面只从 snapshot 读；状态变化后调 `broadcast()`。

### 5. WebSocket

- 服务端只发文本帧，消息类型固定为 `{type:"snapshot", ...}`；客户端统一用 `live.js` 的 `connectLive`（自动重连），**不要从页面发 WS 消息**（上行全部走 HTTP）。
- 页面渲染必须容忍字段缺失（首次连接、拉数失败时 snapshot 可能只有 `error`）。

### 6. 错误处理与日志

- 统一用 `log(level, msg)`（`info`/`warn`/`error`），日志进内存环形缓冲并随 snapshot 下发，控制台「日志」页可见。
- 轮询失败**只在错误文本变化时**记日志（避免每 2s 刷屏）；登录结果、保存配置、滚榜就绪/失败必须记一条。
- 禁止静默吞异常：每个 `catch` 要么 `log(...)`，要么返回 `{ok:false,message}`；浏览器侧 `console.error` 之外要给用户可读提示。

### 7. 安全

- `data/` 整个目录都在 `.gitignore`（只放行 `.gitkeep`），新增运行数据文件放这里就不会被误提交。
- 管理员口令 / `secret` / OJ 账号密码只存在 `data/config.json`（已在 `.gitignore`），**不要**提交、不要写进 README、不要下发给浏览器。
- 管理员 token = `HMAC(secret, "admin:" + adminPassword)`，走 `x-admin-token` 头；改 `adminPassword` 会让旧 token 失效（预期行为）。
- 公网暴露需自己加 TLS/反向代理；工具本身不做 HTTPS。

### 8. 改动后自检（提交/交付前至少跑一遍）

1. `node --check server/index.js`（以及改动的 `web/*.js`）；
2. 重启服务，`curl http://127.0.0.1:8770/api/snapshot` 看 `model.teamList.length / phase / error` 是否符合预期；
3. 浏览器逐一过 `/screen`（轮播正常，封榜/结束态只播倒计时+分段榜）、`/resolver`（能加载数据/给出明确等待提示）、`/console`（登录 + 各 tab 渲染 + 写操作）；
4. 动了 `core.js` 计分/排序逻辑 → 跑 `demo/_dev/verify-cdp.js` 与 `demo/_dev/verify-official.js`（全 PASS 才算过）；动了 `web/core.js` 要同步 `demo/core.js`；
5. Windows 上重启服务前先按端口找 PID 干掉旧进程（cmd：`netstat -ano | findstr :8770` → `taskkill /PID <pid> /F`；Git Bash 里写成 `taskkill //PID <pid> //F`），否则新服务会因端口占用（EADDRINUSE）启动失败退出，而浏览器里看到的仍是旧进程的旧代码；
6. 在本文档「已知未完成项」里更新状态；面向用户的变化同步到 README（使用说明 / 常见问题）。

## 已知未完成项

- 回归测试不覆盖解封顺序与揭晓后的最终名次：`verify-official.js` 的官方模型不读封榜后提交的结果，[3] 恒通过。改 `resolver.html` 的 `buildPlan` 时要手动核对；要补的话让官方模型保留封榜后提交、揭晓时应用结果，再与页面按 `outcome` 揭晓后的名次比对。
