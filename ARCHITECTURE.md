# V0.3 技术架构

## V0.7 第四阶段本地加密归档（2026-12-20）

vault.mjs 使用 Node 内置 crypto。运行时从 BACKUP_KEY_FILE 读取单独保管的 32 字节随机主密钥及格式校验，主库旁 .backup-key-id 只记录指纹。归档使用随机盐及 HKDF-SHA256 派生独立的 AES-256-GCM 与 HMAC-SHA256 索引密钥。每条记录使用随机 12 字节 nonce 和 16 字节认证标签。认证附加数据区分归档头、块标识与恢复点编号、时间及修订。archive_v2 认证头绑定最新恢复点编号与密文摘要。先压缩再加密块，清单也加密，备份不经临时明文整库。读取校验后才解压，恢复到受保护的新路径并复检。

日期、大小、修订、恢复点数量及块复用等元数据可见。整个文件被回退到历史副本或被删除无法仅靠归档检测。运行设备需要持有对称密钥，不能防止同时取得密钥和文件的人读取备份。主库、账号库、库内快照及恢复结果未额外加密。下方第三阶段为历史设计，v1 仅显式读取。

## V0.7 第三阶段自动归档（2026-12-20）

archive.mjs 使用 Node 内置文件、SQLite、压缩和摘要功能。一个 UTC 日一个独立 SQLite 归档，archive_v1 记录标识与日期，blocks 按 SHA-256 索引压缩块，points 保存时间、版本、每条记录的摘要与块序列。按内容切分 store 与 snapshots 原始 JSON 字节，单块至多 64 KiB。一个事务写新增块和清单，重组检查后提交。每个恢复点直接引用当日块，无跨日依赖。摘要用于发现意外损坏，不能防恶意修改。增量节省写入空间，检查仍同步遍历数据，可能短暂阻塞请求。手动副本摘要改为分块读取。

server.mjs 在磁盘模式使用五分钟定时器，启动、导入前、手动备份前、恢复前和 SIGINT/SIGTERM 补查。管理员轮询返回 automatic 的最近检查、保存时间、修订与可用容量。异常通过终端与应用内告警停写。无独立守护进程。

## V0.7 登录与会话（2026-12-20）

auth.mjs 独立 SQLite 保存 users、sessions、events，密码使用随机盐及 scrypt，随机会话凭据仅存摘要。POST /auth 需自定义请求头，核对浏览器来源。HttpOnly、SameSite=Strict，HTTPS 启用 Secure。可信会话按请求续期，约每分钟更新，未勾选用浏览器会话 Cookie 并限制闲置 12 小时。按来源地址限制密码失败次数，重启清零。同步密码校验会占用约 128 MiB 工作内存并短暂阻塞服务，待压测。新登录按账号及管理员工作台轮询提示，非离线通知。

新服务按会话提供 account.html 或为 index.html 注入账号、岗位和会话标识。业务与 AI 还需匹配会话标识。服务端覆盖 role，开单员限制操作和订单归属、过滤返回数据。旧服务仍读原页面的共享码分支。

## V0.7 首批保护（未发布）

safety.mjs 对磁盘库先只读检查，再以 SQLite mode=rw 打开。检查完整性、表和主记录、快照及部分业务字段。写前比对文件身份、大小与时间，现行手动和自动归档均按第四阶段加密，在立即事务内再次检查后一起写快照及主记录。失败锁定本进程写入。内存库仅供测试。未实现防恶意篡改、跨进程互斥或持续监控。

## 清单解析

浏览器 catalogBlock 优先按车型标题和档案规格逐项匹配，唯一有价且左右条件相符才预选。解析不全时预览回退整单模型，提示核对改量和取消。规则入口拦截未解析的常见修改语句。

## 源码与边界

| 文件 | 实际职责 |
|---|---|
| [index.html](index.html) | 原生 HTML、CSS、JavaScript，单页导航、手机布局、表格读取、规则匹配、账本汇总、打印模板 |
| [server.mjs](server.mjs) | Node HTTP 单进程，启动、鉴权、状态同步、订单锁、快照、持久化 |
| [ledger.mjs](ledger.mjs) | blank、catalog、post、batch，业务校验和写入 |
| [ai.mjs](ai.mjs) | 可选本地订单文字适配器 |
| [xlsx.full.min.js](xlsx.full.min.js) | 本地浏览器表格组件，来自 @e965/xlsx，见 [许可证](XLSX-LICENSE.txt) |
| [启动.command](启动.command) / [本机私密试用.command](本机私密试用.command) | macOS 下局域网与回环启动 |

运行时使用 Node 内置 node:sqlite、http、crypto、fs、os、child_process。无需前端构建或 npm 启动。未使用 Vue、FastAPI、Socket.IO、向量库、OCR 或真实 LLM。测试脚本另有依赖。

## 存储模型

SQLite 文件默认位于程序目录，文件名为 `试用.sqlite`。以下由源码确认，实际记录值不入文档。

| 表 | 列与用途 |
|---|---|
| store | id INTEGER PRIMARY KEY，data TEXT。id=1 存整个账套的 JSON |
| snapshots | id INTEGER PRIMARY KEY 为毫秒时间戳，data TEXT 为当时的全量 JSON。界面仅列最近 25 个，未见过期清理 |

业务对象均在 JSON 内，没有单独的 SQL 商品表或流水表。字段如下。

| 键 | 内容 |
|---|---|
| p | 商品 id、name、code、price（元，可空）、alias、cat |
| c / s | 客户 / 供应商 id、name、code。用户业务编码与内部 ID 分开 |
| o | id、client、raw、nick、lines、status、v、time、role，确认后含 issued。行含 word、q、p、name、price、cat，未匹配时部分字段缺省 |
| mem / nick | 客户 c 与原话 word 对应商品 p；微信名称 name 对应客户 c |
| entries | id、party、date、kind、amount（整数分）、ref、note、other、base，可选 qty 和 unit（单价分）。base 指向原流水 id |
| audit / rev | 操作摘要 at、op、role、info 与全局版本计数。无逐字段差异或防篡改保证 |

服务启动读入全量状态。写入在副本上校验，成功后整份替换。业务变动增加 rev 并记操作摘要。batch、backup、restore 写入前留快照，恢复保留当前操作历史及版本演进。V0.7 快照与主状态在同一事务。禁止多个服务同时写同一文件。订单锁、去重集合、同步戳仅在内存，重启失效。数据库没有显式 schema 版本，变更须兼容旧记录并验证迁移。

## 请求与同步

- GET / 返回页面，GET /xlsx.js 返回本地依赖。仅旧版连接码每次启动随机生成，浏览器从 URL 片段读取，通过 x-key 请求头发送。不要记录实际值。
- GET /api 约每 1.5 秒轮询，x-stamp 相同返回 same，否则按权限返回状态、锁、同步戳、是否本机及本机可见的快照编号。前端要判断 JSON 的 error 字段。新版操作人取自会话。
- POST /api 共用 JSON，字段含 op、user、role、token、rev、id、v 与业务载荷。catalog / entry / batch / restore 检查 rev。batch / backup / restore 限回环管理员。请求按字符串长度限制在 12000000 以下。
- new 创建草稿并取锁，lock / ask / release 分别处理编辑、申请、释放。租期约 45 秒，前端近期活跃时续租。save / confirm 校验锁和版本，print 校验订单版本及状态。订单状态 0 草稿、1 已确认待打印、2 已标记打印。浏览器调用系统打印与更新状态分离。
- index.html 的 loadTable、mapping、prepare、commitBatch 负责读取及预览，服务端 batch 再校验。book 做双方流水核对，exportBook 导出。rank 排候选，binFor 分组，sheet / landscapeSheet 排版。

## 本地 AI 试用

LOCAL_AI=1 开启，/api 返回 aiEnabled。新版 /ai 校验登录会话，GET 查询 enabled，POST 仅接收 input（1–1000 字）。每实例一次一单，服务端固定请求本机回环端口 11434 的 Ollama qwen3.5:9b，两次请求共 85 秒，无云端回退。目录按 [临时序号,商品名] 编码，序列化长度上限 4000 字符。首轮读取原文与目录，复核补入推荐商品全名。服务端核对编号、数量、方向、目录快照，返回 items 行含 word、side、unit、q、product 及可选冲突信息。两次不同需人工勾选，冲突编号手选。无价不能预选。浏览器可改选目录中其他商品。用 node --test ai.test.mjs 检查模拟服务边界。微信两入口和输入提示共用 bumperOrder，规则入口命中的行复用 ai 标记以保留单位，学习另看人工核对标记，无需模型。该函数 优先在浏览器解析单项保险杠短句，按年款车型、前后杠、上下体和可选孔数过滤，唯一有价且规格格式受支持才预选。其余句式调用本机模型，档案提供价格。预览不落库。

订单 JSON 行新增可选 ai、side、unit，打印显示方向和单位。无数据库结构及余额算法变化。截图、自动执行和模型财务写入均未开放。

## 扩展限制

全量 JSON 写入、全量同步、客户端逐项匹配和名称查找会随规模增长。大表与多用户需压测。公网化前评估独立关系表、索引、持久化幂等、事务、按权限增量同步和真正的账号隔离。当前没有这些保证。

### V0.5 学习
learning.js 在服务端和页面共用。SQLite 原 JSON 可选 learning 事件数组，旧 mem 只读展示。confirm 带 verified=true 才在同次保存中记确认，按订单、上下文、商品去重。条件含原文、词、方向、单位，单项可去掉明确的尾部件数，多项保留整段车型与规格。命中改量取消词的单跳过学习，仍走整单解析。review 限回环、校验 rev 和事件索引，复核重置，撤销停用，审核后才跨客户使用。目录写入有差异就全部失效。按数组顺序重放，事件含角色和时间，快照恢复回到当时状态。无独立身份认证。历史购买和本地同义词仅提示，无向量服务。

### V0.5 检索及模型评估
learning.history 在页面上按客户、已确认或已打印订单聚合商品，单单去重，按 issued 取最近单号。evidence 归一化俗称并比对车型、年款、孔数、配置和包装等文本线索。存在明确冲突则降分，匹配时购买单数最多加 8 分，不能触发精确匹配或预选。未接入向量模型。历史信息不进入 Ollama。套装商品疑似被换算时 /ai 可附 checkPack 并清空数量和单位，页面要求重新填入。
运行 node evaluate.mjs 只用独立回环端口和内存库，通过 /ai 测本机 9B，不含页面规则捷径。标准答案仅评分端使用。按商品和方向匹配，再比数量和单位，未选用 0 表示，行数不足计漏项，未匹配的非空选择计错选或多选。预计修改为不匹配行数（增删替换每行一次），不含点击次数或人工耗时。接口失败另计。
