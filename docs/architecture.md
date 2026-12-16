# Applyst 技术路线

## 核心决策

当前面向单台 Mac、单个 BOSS 账号。Chrome MV3 扩展使用用户已有的登录会话读取页面并执行操作。Tauri 2 应用负责资料、人工确认、持久化和任务裁决。SQLite 是任务状态的唯一依据。MV3 后台随时可能休眠，内存锁只适合减少并发，不能保证只发送一次。

沿用回环 HTTP 让扩展主动拉取任务，安装时只需配对，无需部署云端队列或注册 Native Messaging 主机。代价是固定端口需要单实例，配对码持有者可领取任务。协议变更要考虑 App 和扩展分别升级的时间差。

## BOSS 只读 MCP 服务

[只读服务](mcp-boss.md)通过独立 Node.js stdio 入口提供异步采集、进度、取消和查库。服务管理自己的 Chrome 和 CDP 会话，限推荐页当前选中的意向。按岗位编号核对网络数据和 DOM，岗位、任务去重记录和每屏回执同事务落库。任务遇到登录、验证、访问限制或意向变化时停止。已提交的批次保留，重新发起时从推荐页开始。专用 SQLite 库独立于桌面和演练库，不迁移桌面数据。现有扩展协议及演练工具保持兼容。

岗位快照附加可选公司和招聘者 ID 及图片来源摘要。单岗 `get_jobs` 可显式请求图片，只读核对桌面 company_logos 和 recruiter_avatars，未匹配时返回空值。独立库不复制旧图、沟通和投递历史。省略 includeImages 时保持原查询方式。

## 独立的 MCP 合成演练

[候选与投递演练](mcp-sandbox.md)使用独立 Node.js stdio 服务和 MCP Apps 资源，协议、失败行为和运行方式见该文档。用户或 Agent 主动触发异步采集，任务进度单独持久化。全部岗位按 ID 合并，供规则与 Agent 查询。候选会话允许多版提案和舍弃重做，执行任务绑定授权版本。三个页面分别使用 jobs、candidates、log 资源。用户核对选中的岗位、招呼与附件后直接授权本批模拟任务。模拟投递、阶段回执与日志只写生成目录内的演练库。现有 Tauri、扩展、回环协议和正式数据库不参与，不需要同步升级。

## 扩展招呼文案

桌面配置组件挂载和保存时通过 Tauri set_greeting_prompt 同步 localStorage.planTemplate，空白使用内置预设，仅缓存在进程内。以下两个回环 POST 都校验 X-Token。面板打开调用 /greeting_prompt，提交 `{}` 返回 `{"prompt":"…","requiresJob":true}`。点击生成才调用 /greeting，提交 `{"prompt":"…","job":{"title":"…","company":"…","description":"…"}}`（去空白后 1 至 2000 字），返回 `{"text":"…"}`。面板编辑不回写。未配对或旧 App 返回 403，模板未就绪、并发生成、配置缺失、模型异常返回 400 和 `{"error":"…"}`，不自动重试。新扩展缺少 requiresJob 时提示升级 App，旧扩展缺少岗位时返回 400 提示升级。其他协议保持兼容。

扩展限 www.zhipin.com 的 /job_detail/编号.html，复用 renderedDetail，在请求前、展示及复制前核对当前标签和岗位。独立线程直接请求配置的 /chat/completions，使用固定系统指令、提示词、岗位名称、公司、JD 和简历文字，无工具、图片或会话历史。招呼模型请求超时 45 秒，面板请求超时 50 秒。扩展只收到预设和生成正文。无数据库迁移，不写 Agent 记录、投递计划或任务状态。

已鉴权的 /greeting 请求按随机短编号写入 extension_log，记录收到请求、开始调用模型、最终状态和累计毫秒数。仅记录字数和固定错误提示，写日志失败不影响生成。

## 采集与参考实现

参考 [autocast-boss-assistant v1.7.45 的源码快照](https://github.com/gstranded/autocast-boss-assistant/tree/82601b1/extension/content)。对照时先看 page-network-hook.js 对 fetch 和 XHR 的处理，再看 content-main.js 的 getJobCards、parseJobCard 和 listCardIdentityMismatch。借鉴的是网络与 DOM 双来源采集和操作前复核身份。本站点适配、队列与授权以本仓库代码为准。

1. [hook.js](../extension/hook.js) 在页面环境观察响应，提取岗位字段，通过 postMessage 交给 [collect.js](../extension/collect.js)。网络数据有机会提供卡片缺失的标识。页面也能构造消息，采集内容只能作为候选数据。
2. collect.js 定时扫描卡片和详情，解析 job_detail 链接中的 key。列表可先入库，详情后补。按平台和 job_key 识别岗位，不能靠同名职位合并。招聘者标识和岗位标识用途不同。
3. 桌面「发现推荐」与 CLI 共用持续发现会话，默认关闭。POST /discovery 用 enabled 控制开关，省略参数查询。扩展使用 /detail_wait 等待唤醒，通过 /scan 每 15 秒最多扫描一次求职意向专窗，合并页面响应与 DOM 后沿末张可见岗位卡片向上查找滚动容器，滚到容器底部触发加载，找不到时使用文档滚动区域。10 分钟后自动停止。专窗切到带 query 关键词的搜索页时停止并保留现场。助手单次采集仍可指定关键词。 持续采集按「推荐」右侧的职位（城市）标签轮换，仅保存当前列表内的岗位。每个意向最多连续扫描四轮，列表无变化时提前切换。无法确认意向时停止，不回退到综合推荐。
4. /detail 仅分配手动补采。扩展复用另一专窗逐条导航，核对窗口、标签页和岗位 ID，最多等待 12 秒。正常结束仅关闭仍匹配的自建标签页。遇到登录、验证、访问限制或身份异常时停止并保留现场。webRequest 仅读取响应状态。


## Connector 与本地迁移

桌面 call("connector", {action}) 接收 refresh 或 install，返回 browser、version、connected、pairing、logs。browser 由 macOS 查询 HTTPS 默认处理程序。当前仅支持 Chrome 安装。install 释放内嵌扩展至应用私有目录，打开 Chrome 和 Finder，用户确认加载后才能连接。每次准备生成新的随机票据，旧票据立即失效。扩展启动时从本地 pair.json 读取票据，以 X-Token 调用 POST /pair。票据限用一次，5 分钟过期，重启作废。失败返回 403，不修改已有配对。成功返回 token，随后通过 /ping 校验再写入扩展存储。手动配对及旧版 /ping 仍可用。

扩展请求可附加 X-Applyst-Version。最近 90 秒内有经过认证的扩展请求才显示已连接，旧扩展可通过 /detail_wait、/jobs、/claim_v2 报活，CLI 的无版本 /ping 不计入。未上报版本时单独提示。extension_log 只保留最近 100 条工作记录，不写入原始请求、票据、配对码和文案。岗位同步的 detail 存本批按岗位 ID 去重后的标题 JSON 数组，随入库事务提交。Connector 快照返回日志 id、数量摘要和可选 titles，旧纯文本记录原样展示。

取得单实例端口后，[storage.rs](../src/storage.rs) 在同一目录的临时库创建 v2 表，通过只读 ATTACH 导入 data.db。保留岗位 ID、平台键、采集时间、JD、标签、会话、候选、计划、历史投递和配置。旧 job_extra、browser_activity、ignored、local 草稿合并到 jobs，deliveries 和 dispatch 合并到 delivery_queue。索引从岗位内容重新分词。逐列比较原岗位，检查外键、数据库完整性和 FTS 索引后关闭并发布 applyst.db。失败不覆盖原库。后续启动只打开版本 2 的新库，不重复导入，也不回写旧库。不要交替使用旧版，旧版看不到新投递。

## 两端契约

桌面 batch_reset_failed 接收北京时间 day 和非空 items（id、item、task），仅允许 resettable_failures 中未发出、未沟通且无后续安排的失败岗位。事务写入 delivery_resets 并恢复今日 pending，返回 count，任一冲突整批回滚。旧回执保留，重置不产生授权，须重新核对。plan_rows 新增 resettable，旧接口缺省时禁用重置。delivery_progress.claimedJobs 按岗位去重，attempts 仍计每次领取。

delivery_progress 增加 plannedJobs、failedJobs、reviewJobs 和 attempts。今日计划按北京时间合并有效排期和未取消的当日批次任务，按岗位去重，保留归档失败记录，failedJobs 按失败过的岗位去重。累计领取按 attempted 计次，包含领取后取消的任务。used 按北京时间当天已领取或排队中的岗位 ID 去重，同日重新授权只占一个名额。授权校验按已有岗位与本批的并集计算，occupied 按有效计划与已占名额的并集统计。plan_rows.executedAt 返回领取时刻（北京时间，精确到秒），未领取为空。页面各筛选计数从同一份计划行按岗位去重，执行进度包含失败与待核实，已确认发送只含 sent 和 done。旧字段保留。扩展点击前最多观察 5 秒，仅在沟通入口唯一、岗位和招聘者匹配时点击一次。缺失、冲突和不匹配分别回报原因。

开发重载脚本写入本地标记后，通过已配对的 POST /reload_check 请求立即检查。返回 true 只表示桌面端接受通知。带 X-Applyst-Reload: 1 的 /detail_wait 可收到字符串 reload，扩展只检查自身目录的有效标记，不领取投递。并发的普通唤醒保留给下次等待。旧扩展收到布尔值 false，旧桌面端不支持通知时保留定时检查。只有扩展重启后回传本次标记对应的回执才算重载成功。

/jobs 的岗位可带 tags 字符串数组，来自岗位技能字段与页面技能标签。按岗位 ID 合并到 job_tags，忽略空值和 ASCII 大小写重复，缺省或空数组保留旧值。旧桌面忽略该字段。list 返回 tags 数组，供本地搜索和详情展示。标签缺失不触发补采。扩展 0.3.32 优先读取可见技能文字。桌面启动和标签写入时，仅当同一岗位已存在去除品牌片段后的中文标签，才移除对应的重复变体，沿用原有索引刷新流程。

聊天页通过 /jobs 发送仅含 key、boss 和 activity（contact 或 resume）的记录。桌面只匹配已有岗位和招聘者，旧版跳过无标题且无 contacted 的记录。仅本人结构化简历卡片带已发送或已读标记时记录手动投递。jobs.first_seen 和 jobs.resume_seen 保存首次观察时间（UTC），旧版仅保存状态，0.3.4 的文字同步见下文，不创建投递或授权。列表返回 browserSeen、resumeSeen 和 appSent。执行中和待核实优先，普通沟通只撤销 queued。

日常浏览时扩展每 2 秒检查可见页的沟通按钮，同时接收接口线索。独立于发现，首次明确或变为已沟通时通过 /jobs 上报仅含 key 和 contacted 的记录。按平台与岗位 ID 更新已有岗位，缺失岗位忽略，旧版桌面跳过无标题记录。沿用离线重试和原回执。已沟通不可降级，同一事务撤销尚未执行的 queued 任务。App 每 4 秒用 inbox_version 在固定连接检查 SQLite data_version，数据变化或当前页存在有效授权时刷新。

从扩展 0.3.1 起，独立岗位详情页还会在页面变化、切换可见性和离开页面时检查沟通状态。识别可见的“继续沟通”按钮，或唯一聊天弹窗中本人消息的已发送、已读回执。弹窗缺少招聘者 ID 时允许按当前岗位 URL 上报，发现岗位或招聘者冲突时忽略弹窗。仅发送现有的 key 和 contacted，不携带聊天正文，不标记简历投递。补采复用同一判断逻辑。

扩展 0.3.2 在 /jobs 中追加可选布尔值 exchanged。识别到同岗位的“有交换”时一并上报 contacted=true。App 在同一事务记录 job_exchanges 首次观察时间，沿用已沟通防重，不推断简历已发送。旧库启动时幂等建表，缺失字段保留历史。旧 App 可按 contacted 处理。job_detail 返回 exchanged，桌面 open_chat 仅接受有交换记录的岗位 ID，打开固定的 BOSS 私信列表，不从网页或模型接收跳转地址。

配对扩展负责创建专窗，无需用户预先打开 BOSS 页面。启动和停止发现会唤醒后台监听。

扩展内部 renderedDetail 消息携带目标 URL，页面返回渲染后的岗位、空值或 blocked。/detail_done 可附带 reason 和 http，桌面只将已知原因和状态码映射到固定日志文案。旧扩展缺省时保留通用提示，旧桌面忽略新字段。已关闭的补采专窗在下次请求时重新创建，页面跳转、验证、访问限制仍停止并保留现场。

扩展通过 /detail_wait 长轮询等待手动补采，最长 18 秒。请求串行、起始间隔至少 0.5 秒，拒绝或跳转后暂停 60 秒。投递轮询独立。授权后也会唤醒等待中的扩展检查队列，能否领取仍由 /claim_v3 裁决。遇阻的新版扩展在 /discovery 停止请求中附带 blocked=true，供桌面记录固定提醒，旧版忽略此字段。

公司名可留空，扩展不等待公司名，Logo 也不参与补齐判定。桌面保留旧扩展使用的 companyHint 响应兼容性。

批量补采按当前筛选结果逐条发出带 ticket 的 prioritize_detail。支持回执的扩展在 /detail 传 receipts=true，批量任务返回 url 和 ticket，普通任务仍返回字符串。扩展写入岗位后通过 /detail_done 上报 read、empty 或 blocked，桌面通过 detail_status 读取。详情主文档 404、410 回传 empty 并附 unavailable:true，旧桌面按 empty 继续，新桌面记录 unavailable 并从批量补采排除，单条可重试。read 仅代表已解析，是否补齐以刷新后的岗位为准。旧扩展没有回执，批次会超时停止。

手动补采通过 prioritize_detail 将岗位标为优先。/detail 传 manualOnly=true。先升级 App 再重载扩展并刷新网页，旧扩展不创建专窗。

扩展向 127.0.0.1:17639 发 POST，正文为 JSON，X-Token 携带配对码。对照 [worker.js](../extension/worker.js) 的 api、poll 和 [main.rs](../src/main.rs) 的服务入口与 run。桌面 UI 走 Tauri call，网页消息不得直接控制授权。

| 路径 | 请求与返回 | 注意事项 |
| --- | --- | --- |
| /ping | 用候选配对码请求，成功后保存 | 失败检查实例和配对 |
| /jobs | 岗位数组，含 key、title 等 | 响应丢失时同批可能再次到达 |
| /claim_v3 | 空对象，返回任务或 null | 领取会改变状态，不能当健康检查 |
| /detail | 空对象，返回待补链接或空值 | 取得链接不代表已补齐 |
| /result | id、state、detail | 回写失败时页面操作可能已发生 |

## 投递计划页面

新计划默认当天 30 个，按北京时间执行，用户指定数量或排期时遵照指定条件。请求单日超 150 或当日剩余不足时拒绝，不自动顺延。delivery_progress.occupied 统计当天未移除排期及未被排期覆盖的已尝试或已领取额度，避免重复扣减。保留既有计划日期和授权流程。

桌面 plan_rows 仅汇总已保存排期、已授权任务及历史回执。候选和计划预览不占用预算，不进入投递计划。plan_save 和旧版 plan_enqueue 均要求已有 item，并复核 expected。create_apply_plan 在同一事务内保存排期、招呼和附件选择。新计划固定文案，更新候选草稿不会覆盖计划。启动时替换 revoke_draft 触发器，旧计划尚未固定招呼时保留修改前的内容。生成成功后，聊天中的 savedPlanId 标识对应的选择组件。「继续做投递计划」发起下一批规划，「去执行计划」只切换页面。delivery_progress 返回北京时间 day、跨会话排期 scheduled、本地占用 used、完成数 completed、待执行 ready、暂停 paused、平台耗尽 exhausted 和异常 issues。核对前平台实际剩余额度未知。Agent 只可查询进度，不可授权。batch_pause 阻止下一次领取，batch_skip 接受非空 items 数组，每项含计划项 item、岗位 id、排期 date 和可空的授权任务 task，保留旧版单项调用。表头只全选当前筛选内已排期、已授权或已过期的计划，切换筛选清空选择。批量取消前核对每项排期、授权和执行状态，任一项已变化、已领取或重复则整批回滚。确认退回待处理后，系统在同一事务移出未领取的排期、撤销对应授权并释放名额。该会话没有其他有效排期时移出候选，保留搜索结果及其他会话的候选。历史计划项保留为 removed，不新增已跳过记录。已领取、待核实、已沟通或已发送的岗位不能退回。扩展执行时上报的 skipped 和历史手动跳过记录维持原义。

投递计划仅表格内容滚动，表头、进度、筛选与批量操作保持可见。批量 batch_skip 返回 token、count，单项调用仍返回 true。plan_return_undo 只保存最近一次成功批量取消前后的本地快照，启动时自动建表，删除关联计划项时清除记录。delivery_progress.undo 返回可撤销批次的标识及数量。桌面 batch_undo_skip 按 token 检查当前状态，在同一事务内恢复原计划项、日期、顺序、文案、候选和本地草稿，保留附件选项。岗位或排期变化、额度冲突时整批回滚。已撤销的投递授权始终失效，过期的计划仍需改期。

## 投递与恢复

batch_preview 返回本地账号今日待授权岗位，按 priority 和计划项 id 排序，包含接收方、岗位、招呼和附件。只有桌面 batch_authorize 带 confirmed=true 且 expected 与重新读取的整批完全一致时，才在同一事务冻结快照并生成 ready（delivery_queue.queued 与 batch_tasks 关联）。修改岗位、文案、日期、附件撤销相应待执行任务。北京时间零点过期，未执行项回到过期计划。未来排期需到日核对。旧版任务启动时清除授权，/claim_v2 不可领取新任务。升级幂等增加 delivery_days、batch_tasks、plan_options、plan_skips 及跨会话每天 150 条的插入和改期检查。

/claim_v3 仅原子领取当日未过期的首条符合领取条件的授权任务，返回 expires（Unix 秒）、platformDefault、body 和 image 等。空白招呼等待本人消息气泡，未确认则不补发。/result 另带 conversation、text、attachment（ok、none 或 unknown）和 quota。平台提示耗尽写入当日停止原因，跨日重新核对。领取后中断或 3 分钟无回执转 review，仅该岗位需人工核实，其他岗位可继续领取。启动时重建 eligible_queue 视图，旧待核实记录保留原状态。已领取项保守占用本地预算。

| 当前状态 | 允许的下一状态 | 处理方式 |
| --- | --- | --- |
| queued | sending、cancelled | 领取或撤销，已沟通时避免再发 |
| sending | sent、cancelled、review | 确认未发送或已沟通时归档并释放岗位 |
| review | sent、cancelled | 保留回执，不自动重发该岗位，不阻塞其他岗位 |

扩展点击前校验失败时仍以 review、precheckFailed=true 且三阶段均为 none、无 quota 上报。桌面端在同一事务将失败记录写入 delivery_outcomes（failed），撤销队列占位并移除本次排期，保留岗位原有沟通、草稿和简历状态。旧扩展的 skipped 回执表示已沟通，归档为 contacted。启动时迁移能确定未执行的旧 skipped 记录，保留原始回执和累计领取次数。未知结果仍需核实，归档后重新投递需重新授权。

同账号同岗位最多一条未取消记录。sent 只表示观察到本人消息气泡，无法证明送达。文字已发但附件不明、页面跳转或结果回写中断时，禁止自动重发。若任务卡在 sending，先停止扩展再重启 App，按待核实流程处理。

## 桌面求职助手

[工具设计](tools.md)列出可用工具和交互约定。模型直接选工具，前端由 tool-definitions.ts 生成工具参数，按步骤串行执行。系统提示词在每次发送时替换本地日期、数据库统计、当前视图和求职偏好。恢复旧会话时沿用 assistant_jobs，旧展示模式回退到浏览，不恢复任何未确认操作。

桌面通过 Tauri call 的 agent_tool 传 session、name、args。查询工具按会话校验结果集，返回完整摘要行给 UI，前端只把有限摘要、总数与结果集句柄发给模型。result_sets 保存有序 ID，当前结果和候选分别使用 assistant_jobs 的 results、pool。数据库根据 inbox、浏览器沟通和手动后续状态计算当前状态，助手再叠加本会话的 planned、candidate。aggregate_jobs 使用同一过滤范围，在 SQLite 中分组。classify_jobs 读取全局配置，使用 lower(title) GLOB lower(pattern) 确定性匹配。classification_rules 读取设置，save_classification_rules 接收并保存 {"rules":{"include":[],"exclude":[]}} 至 classification_config。空 include 表示不限，排除优先。保留旧表，单套旧规则自动转义并读取，多套旧规则须在编辑器选一套导入或重新配置，避免静默混合。规则不自动发给模型。

### 本地全文检索

search_jobs 支持可选 query 和 sort=relevance。src/agent/fts.rs 统一转换全角 ASCII、大小写和技术词，用 jieba-rs 搜索分词，保留两字词。MATCH 使用双引号包裹各个词，按 OR 连接，整体作为 SQL 参数。jobs_fts 是 SQLite FTS5 表，rowid 与 jobs.id 一致，使用 bm25(jobs_fts,8,5,2,1) 按升序排序，分数相同按岗位 ID 倒序。无 query 时不访问全文表。筛选、结果集范围及排序在数据库执行，UI 保留完整集合，模型只接收限量摘要。分类和分组统计仍按确定性条件执行。

jobs、job_tags、job_state.tags、job_enrichment.tech_tags 的触发器标记 jobs_fts_dirty。同一批次中多次更改同一岗位只索引一次。采集与详情补采、标签编辑、信息提取和撤销在原事务提交前调用 flush，更新失败一起回滚。删除岗位直接清除索引。仅修改 last_seen_at、薪资或备注不触发分词。启动时按 jobs_fts_version 比对分词版本，首次或版本不一致时事务内重建，其他情况只刷新旧版本留下的变更。修改词典、归一化或字段时同步调整 fts.rs 的 VERSION。

### 写入与兼容

job_state 记录手动跟进状态、原因、备注和自定义标签。手动已投与平台发送证据分开，不能再加入待投递。忽略写入 jobs.ignored。job_enrichment 在首次升级及薪资变化时解析月薪 K、薪数，JD 变化清除旧提取字段。Agent 创建的 apply_plans 和 apply_plan_items 只记录会话排期，不写 delivery_queue。新增表和触发器由 schema.sql 幂等创建。旧版不识别新的手动跟进状态，降级后需另行核实已投岗位。

写入由前端生成 request。首次调用在事务中演算并回滚，返回影响行和前后快照，快照仅供本地比对。需要确认时由应用弹窗展示，取消不提交。正式调用携带 commit、expected 和撤销目标 operation，事务内重新计算并比较，冲突回滚。operation_log 保存操作、原因、前后快照及回执，按会话和请求去重。undo_last_operation 仅在现状仍匹配时恢复，不能撤销外部动作。删除会话级联清理结果集、候选、计划与撤销日志，保留岗位的全局状态。保留旧版 session_ignore 和 assistant_receipts 兼容入口。以上操作不暴露给扩展。

发现工具和 Tauri discover_jobs 接收 query 和 city，空 query 读取默认推荐页。关键词采集由扩展构造固定 BOSS 列表 URL，单城市按 worker.js 的城市表传码，未指定或未收录城市搜索全国。结果表展示本批可申请岗位，工具回报来源、同步数（含更新）和可申请数。仅 search_jobs 对本地库筛选标题、薪资等条件。每次最多读取 100 条，不滚动翻页。

单次任务只在内存保留一份，忙时拒绝。通过 /detail_wait 唤醒扩展，POST /discovery 带 once=true 时可返回 ticket、query、city，或 waiting=true 表示等待共享的 15 秒间隔。无任务或旧桌面仍返回持续发现布尔值。旧扩展不带 once，只收到布尔值。POST /discover_done 带 ticket 和 jobs 数组或 error，桌面校验后复用 jobs 事务并返回去重 ID 给助手。45 秒无回执、读取失败或登录验证时保留原结果，过期回执拒绝。页面受阻沿用停止持续发现并保留现场的处理。

桌面聊天使用 agent_stream，接收 messages、tools 和 Tauri Channel。Rust 请求 stream=true，按行转发 SSE，收到 [DONE] 后通过通道发送 null。提前断流报错，保留已显示的文字，不自动重试。前端使用 streamText 消费增量，旧版 agent_chat 仍可调用。

Tauri agent_chat 接收 messages 和 tools，Rust 使用偏好设置请求兼容 OpenAI 的 chat/completions，返回原始 JSON，失败时向界面报错。Vercel AI SDK 最多执行 16 步，最后一步禁用工具并根据已有结果作答。同一工具连续失败两次后本轮停用。岗位搜索与聚合支持 experiences 多档匹配、exclude_titles 仅按标题排除，不接受模型提交的 SQL。assistant_rows 保留候选读取和旧版接口，搜索按数据库结构化月薪下限筛选。application_plan 复用 ai 逐条生成空白文案，失败可手动补写。

### 对话与执行记录

assistant_sessions 继续保存标题、对话和界面状态。session_list 按最近写入排序，标题取完整首条用户消息，缺失时使用原标题。用户在本机重命名优先。session_save 在发送和流结束时写 history，新版不再嵌套写入工具明细。session_read 从 agent_trace 还原按用户消息下标分组的 traces，保持原返回结构。session_delete 级联删除对应执行记录。打开会话不重放调用，也不恢复用户授权。

最后一条用户消息的最新 run 超时、失败、达到步数上限、停止或意外中断时，session_read 提供可选 recovery，包含 turn、runId、reason 和本轮已落库的 planId 或 candidateIds。模型返回 HTTP 400 时 reason 为 rejected。聊天顶部通知提供「继续」按钮，点击后复核 runId，在原 turn 新建 run，保留已保存的部分回答。最近两个搜索结果集按原 ID 重新读取有限的岗位摘要，重新核对候选和计划预算。恢复请求将岗位摘要和已保存的部分回答作为只读资料附在原请求中，不向模型构造历史工具调用，不修改本地用户消息。写操作重新预览和确认，已保存的计划直接查看。确认记录须匹配 operation_log 才认定为已提交。恢复不触发投递授权或发送。流式模型请求连接超时 30 秒，单次写入和读取超时分别为 90 秒和 180 秒，非流式请求保持 90 秒总时限。

单表 agent_trace 用 session、run_id 和 step 定位一次用户发送及其模型步骤，turn 是该用户消息在 history.messages 中的下标。kind 区分 run、model、tool 和 confirmation。工具与确认通过 call_id 关联。Tauri trace_start 传入上下文、类型、名称、参数和可选调用编号，返回行 ID。trace_finish 按 ID、session、run_id 更新仍在运行的记录，写回结果、错误与耗时。记录失败会报错，写操作结果有疑问时应先核对数据库。operation_log 仍负责撤销和幂等。

session_read 的 traces 按执行顺序混排工具和失败的模型请求。模型错误项包含 kind=model、name、step、status、durationMs、可空的 httpStatus 和脱敏 error，不返回模型请求、响应正文或请求头。HTTP 错误仅解析至多 32 KiB 的 JSON，提取 message、type、code、param，流式错误沿用同一组字段。旧会话只有状态码时展示对应排查提示。错误详情不进入模型上下文。

agent_stream 可带本地 trace 元数据。Rust 保存实际请求 JSON 和合并后的可见流式输出、调用参数及服务返回的 usage。请求头与本地 trace 字段不进入模型请求体。没有 trace 的旧客户端仍可调用。模型的下一步由 SDK 传递工具回执，跨轮只补充[受限摘要](tools.md#执行记录与模型上下文)。

升级事务按会话和轮次导入旧 history.traces，缺失的时刻、模型输入和用量不补造。旧 JSON 在该会话下次保存后移除。再次启动时把遗留的 running 标记为 interrupted，保留现场供核对。降级后旧版看不到只在新表里的工具明细。

assistant_jobs 按会话、类别和岗位保存候选、候选文案和最近搜索结果。session_jobs 返回 pool、results 和 drafts，session_set_jobs 按 session 和 kind 原子替换 ids，session_draft 按 session 和 id 保存正文，删除会话级联清理。legacy_pool 将旧 localStorage 候选迁入历史候选，成功后移除旧键。切换失败保留原视图并提示。

聊天候选页可直接前往投递计划，无需单独入队。

## 招聘者资料

推荐与详情岗位可选传 recruiterName、recruiterRole、recruiterActivity。旧扩展缺省时沿用同一招聘者资料，换人清除。桌面端随岗位事务写入新增的 recruiter_profiles 表，失败回滚。旧库启动时自动建表，旧记录未采集时显示未知。在线和刚刚活跃信号 15 分钟过期，小时级标签 1 小时过期，所有活跃标签跨本地日期过期。未识别的时间描述不推算为长期未活跃。启动时重建 recruiter_activity 视图，原始记录保留。列表和详情返回上次采集的 observedActivity、Unix 秒 observedAt 和当前有效的 activityLabel。超过时限的活跃度按未知筛选和排序，Agent 摘要只收到未知和空的 activityMinute，不据此降低匹配度或排除岗位。filters.activity 控制列表和跨页选择，activeFirst 控制排序。岗位列表返回 observedAt 与首次采集日期时间 date。Agent 的 collectedMinute、activityMinute 分别是本地时间的岗位首次采集和活跃度采集分钟。Agent 可指定 activity 排序，同等级优先活跃度采集较新的岗位，投递需当日整批授权。

打开岗位抽屉时自动补采招聘者活跃度和沟通状态。手动刷新与 Agent 工具 refresh_recruiter_activity 共用同岗位的在途请求。工具接收单个岗位 id，返回 updated、activityLabel、activityMinute、contacted 和 contactChanged。updated 仅表示活跃度采集时间更新，contactChanged 仅比较刷新前后的本地沟通记录。沿用 prioritize_detail 和 detail_status，不触发投递授权。

采集列表时按岗位 ID 缓存先于标题到达的沟通信号，首次入库也携带 contacted。详情页合并相同岗位且招聘者信息无冲突的接口记录和沟通按钮，正文齐全后最多再观察三轮，等候延迟加载的按钮。已有沟通证据优先于“立即沟通”，未观察到明确信号时省略 contacted 并保留本地记录。表格与抽屉标题点击只调用一次系统 open，不触发整行补采。

## 会话同步检查

agent_tool 新增无参数的 sync_status，返回 day、added、active。按北京时间零点对应的 UTC 时间范围统计 jobs.collected_at，沿用平台和岗位标识唯一约束。查询失败不推断为零，聊天可继续。用户确认时复用 discovery 开启持续采集，保留当前会话。扩展协议和数据库结构不变。

## 首页分页

inbox_page 接收 folder、filters、q、page、size，按 ID 倒序用 LIMIT 和 OFFSET 返回当前页摘要、计数与筛选选项，越界回退至最后一页。跨页操作用 inbox_ids 按相同条件取 eligible 或 missing 的 ID。job_detail 按 ID 读取单条详情。旧 list 接口保留。以上只供桌面端使用，不涉及扩展或数据库升级。

## 数据边界

首页全部岗位排除 ignored，按筛选后的岗位 ID 跨页勾选，切换筛选条件清空选择。桌面 Tauri ignore_many 接收 ids 整数数组，单条 SQL 更新 jobs.ignored 并返回实际新增数。仅处理 new 和 draft，跳过已沟通、已发送简历及状态已变化的岗位。失败时保留选择。沿用 restore 恢复，草稿保留。扩展协议和数据库结构不变。

公司卡片可通过 /jobs 单独上报仅含 company 和 logo 的记录。新版本只更新公司缓存，不新增岗位，旧版本跳过无 key 的记录。

扩展可在 /jobs 的岗位对象中附带 logo（公司图片地址），缺省时沿用原缓存。App 用去除首尾空格的公司名关联 company_logos。列表只携带图片编号，进入可视区域后通过 Tauri logo 操作读取。首次加载从允许的 HTTPS 图片域获取最多 512 KiB 的 PNG、JPEG 或 WebP，存入 SQLite。来源地址变化时更换编号并重新缓存。同名公司共享头像，头像不参与岗位识别和投递判断。

SQLite 使用 WAL，保存岗位、草稿、分析、简历文字和图片。PDFKit 在本机处理 PDF，扫描件需要人工校正文案。model_keys 表按去掉末尾斜杠的服务地址保存明文密钥，与偏好设置一起提交。留空不覆盖，无对应记录时读取旧钥匙串。settings 不返回密钥。用户触发生成或分析时，岗位、简介和简历文字会离开本机，发往配置的模型服务。测试样本应脱敏，日志只记录必要的状态和原因。

## 后续优先级（建议）

1. 先建立采集回归样本。用同一岗位的列表响应、卡片和详情乱序回放，断言只有一行、完整 JD 不被空值覆盖、错误 key 不串岗。再用真实页面只读核对选择器，记录验证日期。
2. 覆盖中断恢复。模拟 App 离线、worker 重启、授权过期、文字成功图片失败和结果回写丢失。验收标准是岗位可重复同步，发送动作不会自动重放。
3. 增加协议版本协商和脱敏诊断。区分未配对、字段缺失、页面需登录和队列阻塞。旧扩展无法理解新任务时停止领取。多账号支持需先解决浏览器账号与本地任务的可靠绑定。

## 私信进度与默认招呼核实（扩展 0.3.3）

沿用已配对的 POST /jobs 和原响应。activity 为 contact 或 resume 时可追加 chat。last 和 first 使用 me 或 boss，first 只取有首条或完整历史标记的会话。at、mine、peer、receipt 是最近消息、本人、招聘者及本人文字成功回执关联消息的 Unix 毫秒，0 或缺省表示未知。read 和 replied 为布尔值，intent 只接受 invite、decline、unknown。列表按每批最多 50 条上报，沿用 worker 本地暂存和重试。旧 App 忽略 chat，旧扩展缺省不清空进度。岗位和招聘者必须同时匹配。无方向的列表摘要跳过。扩展本机按文字规则判断意向，0.3.3 不上报原文，不改 job_state。

旧库启动幂等创建 job_conversations 和 chat_summary，换招聘者时清除对应进度。inbox_page 和 inbox_ids 共用 filters.progress。job_detail 返回 progress、initiator、chatTime（Unix 秒）、intent、replied。open_chat 也接受有进度或待核实的岗位，只打开固定私信页面。

投递时观察原按钮变成继续沟通并核对同招聘者新出现的本人文字成功回执，保留原有消息检测。延迟核实仅覆盖已领取、无附件的批次默认招呼，回执需有消息时间，处于领取到结束后两秒内，最长 60 秒。按秒记录的领取时间有秒内误差。/jobs 与 /result 两种到达顺序都检查 review → sent，更新批次阶段；不重新执行。窗口内本人手动发送也可能匹配。无凭据时保持 review。列表和会话 DOM 适配使用模拟数据验证，真实页面覆盖率待核对。

## 已沟通与会话文字（扩展 0.3.4）

沿用 /jobs 的身份匹配和响应。具体会话可附带 chat.messages 数组，每批最多 50 条，字段为 key、sender（me 或 boss）、at（毫秒，缺失为 0）、text（最长 2000）。列表摘要不入正文。旧 App 忽略新增字段，旧扩展不清空历史。按岗位、招聘者条件核对已有岗位，每批事务一并写入 conversation_messages、job_conversations、jobs.contacted 和必要的队列变更，失败回滚。原有扩展离线队列暂存并重试。旧库启动自动建表和索引。按岗位和平台消息编号去重，无编号时按方向、时间、内容去重，缺时间的相同文字可能合并。招聘者变更会清除原会话及其文字。

桌面 conversation_list 提供已沟通岗位和摘要，conversation_history 接收 id、limit、repliesOnly，按时间返回最近消息，缺时间按入库顺序。open_messages 只打开固定的 BOSS 消息列表。聊天记录以纯文本显示，本地表情按岗位及消息编号保存在 localStorage。Agent 读取范围见 tools.md。

「主动采集」调用 collect_messages，唤醒扩展。支持此功能的扩展在 /discovery 传 once 和 messages，领取一次 messageTicket 后打开固定私信页，最多观察 24 轮，按可滚动容器翻屏。/messages_done 提交 ticket、jobs 或 blocked，桌面按岗位去重返回本次匹配数。未登录、出现验证或离开目标页时停止，旧扩展不领取，45 秒未回执超时。只读当前打开的聊天和列表，不点击会话。

## 点击会话与共用专窗（扩展 0.3.5）

用户点击已沟通行调用 collect_messages({id})。桌面按已沟通岗位获取 key 和 boss，/discovery 仅向声明 targetChat:true 的扩展返回定向 messageTicket 和 target。旧扩展无法领取定向任务，45 秒超时。无 id 沿用列表同步。定向任务只点击唯一匹配两个标识的会话行一次，等候聊天窗口再次匹配，/messages_done 再过滤目标并沿用事务入库。未匹配时保留已有记录。打开聊天可能改变平台已读状态。快速切换时等待当前任务结束，只执行最后一个排队的选择。

投递和主动消息同步在 MV3 后台串行执行，使用 chrome.storage.session 记录扩展自行创建的窗口和标签。仅原窗口、原标签且仍是原页面路径时复用，遇草稿或验证保留现场。关闭后按需重建。未增加数据库迁移，既有投递授权和任务领取规则沿用。

扩展 0.3.6 在私信列表优先匹配岗位和招聘者，缺少岗位标识时允许点击唯一匹配招聘者且无岗位冲突的会话行。打开后必须从会话重新取得相符的岗位和招聘者才能写入。messages_done 增加 clicked 便于区分尚未定位、窗口身份未确认及无文字。已有结果不依赖滚动位置。

0.3.7 的定向任务附带本地招聘者姓名、职位、公司和同公司同名唯一性。无招聘者 ID 的列表行只在本地姓名公司组合唯一、页面精确匹配且没有标识冲突时点击 .friend-content。无完整编号的聊天窗口还需选中行与目标一致且职位链接编号或职位标题相符。未验证时不写入。

## 0.3.8 批量同步私信

单击会话只读取本地数据。collect_messages 不再接受 id。扩展在 /discovery 声明 batchChats，按 messageTicket、targets 领取任务，旧扩展不领取。一个专窗内按列表顺序定位可唯一匹配的岗位，跳过冲突项。打开间隔至少 0.5 秒，下一次允许点击的时间写入 chrome.storage.session。每 0.5 秒观察一次结果，单条最多等 8 秒，每个岗位本轮最多打开一次。

/messages_done 带 partial=true 时按票据校验范围，每次最多写入同一岗位的 50 条消息，空数组用于更新进度。逐批事务提交，60 秒无回执超时。结束时提交 attempted，返回已同步岗位数 count 与已尝试但未读到记录的岗位数 skipped，未定位的会话不计入。登录、验证或访问限制时终止并保留已写入的数据。无数据库迁移。

0.3.9 按滚动容器可见高度的 80% 逐屏滚动，滚到底部且连续 6 秒高度、位置、行数与末行未变、无加载提示时结束。即使所有候选已处理也继续扫描到底，支持固定 40 行的虚拟列表。每个可匹配岗位只打开一次。消息读取与保存完成后才会继续，打开间隔最短 500 毫秒。

扩展 0.3.10 从已匹配的私信行读取招聘者头像。/messages_done 的 partial 回执可附 portrait（key、boss、source），旧版忽略。核对任务和当前岗位后按 recruiter_key 写入新增的 recruiter_avatars 表。conversation_list 只返回 avatarId，桌面端可见时调用 recruiter_avatar，沿用公司图片域名、格式和 512 KiB 限制。相同来源复用本地缓存，缺失时保留已有头像，来源变化时替换。头像不计入消息同步数量。

2026-12-15 在 Chrome 核对私信页。0.3.11 识别 .friend-content.selected、.chat-position-content .position-name 和 .chat-record .im-list 中的 .text p .text-content。校验会话标题中的招聘者姓名，跳过混在 item-friend 中的平台卡片，避免混入已读回执。

0.3.12 增量同步按所有有招聘者编号的本地 BOSS 岗位生成 targets。只有存在消息正文时才附加 saved，包含去空白末条文字的 FNV-1a 64 位摘要、方向和已读标记。按招聘者编号或姓名索引候选，唯一定位并核对岗位。扫描列表时跳过摘要、方向和回执一致的已读过的会话行，未读提示或缺少证据时重新打开。messages_done 可选报告 unchanged，旧版缺省为零。工作日志区分跳过数和同步数。未知时间下同文同方向的重复消息可能被合并。沿用消息批次事务，无迁移。

0.3.13 私信任务要求 discovery.safeUnread=true 和内容脚本就绪回执。遇到未读提示跳过点击，仅唯一匹配时通过 messages_done.partial 的 unread 数组提交岗位和招聘者编号。旧桌面端忽略该字段，新桌面端不向旧扩展派发私信任务。新增 chat_sync_state 表记录未读和新版采集完成情况，换招聘者清理。首次升级补采一次旧正文，成功写入时在消息事务内清除未读。列表 replyState 与进度 progress 分开。多岗位时仅在聊天页唯一核对通过后保存，未读且岗位不明时跳过。图片表情优先使用可读标签，缺失时用 [表情]。legacy 用于匹配旧版丢失表情的正文。

0.3.14 discovery 与任务响应增加 allThreads。未匹配的列表项也参加扫描，messages_done.partial.thread 每批最多 50 条。新增 pending_threads、pending_messages，负数会话 ID 只用于列表和历史。仅 incomingUnread 高亮并跳过，招聘者回执独立显示。岗位标识、公司及标题齐全时补建，或在后续同步唯一核对后同事务迁移正文、更新 contacted、撤销排队任务。无稳定会话编号时用姓名、公司、职务及头像路径辅助去重。

## 私信时间与岗位反向关联（扩展 0.3.15）

/messages_done 的 partial 回执可随 unread 数组附 times 数组，每项为 key、boss、at（毫秒）、dateOnly。摘要未变或未读时也可更新。桌面核对票据候选和当前招聘者后写入启动时幂等创建的 chat_list_times，招聘者变更时清除。待关联会话通过 thread.listTime 传 at 和 dateOnly。conversation_list 取消息与列表较新时间，按秒返回 at，只有日期时标记 dateOnly。列表时间不写入单条消息或发送回执。旧版本忽略新增字段，缺失时间不按同步时间推算。

已打开会话核对选中行、姓名与岗位卡片，唯一候选不符时允许读取不同岗位编号。有效岗位编号和标题齐全，且有公司或招聘者编号，即使无文字也能补建岗位。已有岗位仍需核对招聘者，冲突保留待关联。沿用已沟通防重和历史合并，未读不打开。

## 同步会话时解析可点击岗位标题（扩展 0.3.16）

批量同步中，已选中的已读会话缺少岗位编号时，扩展复核招聘者和标题，只点击带「查看职位」的唯一可见岗位标题。只读取同窗口内由私信标签新开的唯一子标签，校验 BOSS 详情地址、岗位编号、标题、公司和已有招聘者信息，复核会话后关闭已确认的详情页。无法确认时沿用原有匹配和待关联流程，登录或验证中断时保留现场及已读到的会话。

沿用 /messages_done 的 partial.thread.jobKey，新增可选 detail 对象，包含 salary、location、experience、description。在关联事务内只补齐同编号、同公司、同标题岗位的空字段。旧桌面端忽略 detail，旧扩展缺省不影响既有记录。无新增迁移。

## 默认招呼回执延迟检查（扩展 0.3.17）

无附件的平台默认招呼返回 review 后，扩展复用已有私信列表，缺少时打开后台列表标签。预检失败或平台额度耗尽时跳过。多个任务共用检查，每项最多 30 秒，每秒只读当前已加载的列表行，不点击会话、不重发。遇验证、登录或导航异常停止。仅当岗位与招聘者唯一匹配、本人文字有成功状态和任务开始后精确消息时间时，经原 /jobs 提交 chat.receipt。桌面继续按领取和完成时间核实。列表分钟、行更新时间和仅有已沟通标志均不作回执。未能核实的保留 review，原手动同步仍可补充证据。无数据库迁移。

## 扩展 0.3.18 快速核对

Chrome 扩展面板的「快速核对沟通状态」在后台标签逐页读取 /web/geek/recommend?tab=1&page=1&tag=5。确认已沟通标签和总数后按岗位链接去重，经原 /jobs 提交 key 和 contacted=true。只更新已有岗位，沿用取消排队任务的逻辑。识别数表示页面岗位数，未必全部存在于本地。未出现的岗位保持原状。总数变化、重复页、访问受限或标签被接管时停止，保留已提交结果。完整私信同步与发送回执核实独立运行。无协议变更或迁移。页面结构仅用模拟数据验证。

## 按已沟通确认投递执行成功

本规则取代此前仅按限时默认招呼回执核实的条件。同一 BOSS 岗位和招聘者已沟通时，本地待核实任务直接从 review 转为 sent。分页列表、私信和详情同步沿用 /jobs 或原会话事务。沟通信号先到时在任务进入待核实后处理，启动时补核历史记录。保留领取时间及已有结束时间，不重发。执行成功按平台沟通状态统计，不证明具体文案或附件已送达。无需协议或表结构变更。

## 消息同步与岗位绑定分离（扩展 0.3.19）

桌面「同步消息」使用原 collect_messages 与 /messages_done。已匹配的消息仅写会话数据。未匹配的 thread 存入 pending_threads 和 pending_messages，meta 增加 jobKey、boss 和 listTime。私信页不点击职位、不再补采详情。/jobs 中附带 chat 的 activity 同样只写消息，投递后停止打开私信页轮询回执。以上取代此前私信补建岗位、修改沟通状态、撤销队列和核实投递的逻辑。

扩展「核对沟通状态并补齐岗位」沿用 /jobs 和原响应，分页提交 key、contacted=true，可选 contactCard 传 title、company、boss、recruiterName、salary、location。有效编号和标题加公司或招聘者编号可补建岗位。招聘者编号冲突跳过。按原规则核实投递，每页事务内用已沟通岗位唯一匹配待关联会话并迁移文字、未读和时间。匹配不确定时保留待关联，失败回滚当页，既有页保留。旧扩展缺少 contactCard 时仅核对已有岗位，旧桌面忽略新增字段且仍可能从私信更新沟通状态，需同时升级并刷新网页。无表结构变更。
## 私信列表全量扫描与变化监听（扩展 0.3.20）

私信页通过 MutationObserver 合并 200 毫秒内的变化，每 5 秒补查，按会话标识和内容去重。打开的私信页在后台也可监听，页面休眠或虚拟列表未挂载的行需等待页面恢复或手动扫描。沿用 /jobs 数组，每项可带 chatRow，包含 ref、name、company、role、boss、jobKey、preview、listTime、avatar 和 unread。列表摘要最多 90 字，不进入消息正文或投递核实。匹配到唯一岗位时写入新增的 chat_list_previews，换招聘者时清理。其他记录保存在 pending_threads。启动时幂等建表。

手动同步使用 /messages_done.partial.snapshots 每批最多 50 行，先保存列表再读已读会话。到底稳定 8 秒后回滚再探底，再次稳定才结束，发现新会话后重置重试。结束时可传 seenRows 表示本轮识别的不同会话数，区别于同步正文 count。旧端忽略新字段。失败时保留已提交批次。只覆盖平台加载的列表与聊天正文。

## 扩展 0.3.22 专窗与自适应调度

后台单循环轮询本机队列，空闲时经 detail_wait 等待最多 18 秒，桌面授权和手动操作可唤醒。投递期间及领取后两分钟每轮结束等待 5 秒，发现推荐仍由 /scan 限制到至少 15 秒一次，沿用十分钟开关。网页取消逐标签 tick，消息变化继续即时上报，已加载页面补查间隔活跃 5 秒、空闲 30 秒。连接中断逐步退避到 60 秒。

chrome.storage.session 保存 managedTabs 和上次核对时间。串行分配扩展自建窗口及分用途标签，复用前检查窗口、标签、路径、固定状态、验证和草稿。自动核对仅在专窗内读取第一页，活跃至少间隔 90 秒，空闲仅在已有标签上至少间隔 15 分钟，手动核对才翻页。核对失败、限流、额度耗尽时暂停自动核对，手动成功恢复。无协议和数据库变更。

## 扩展 0.3.23 专窗关闭恢复

Chrome 会话内关闭整个扩展专窗时记录窗口编号和原有同步用途。3 秒后用 /ping 确认连接，再通过同一个窗口创建队列检查是否已有新专窗。恢复私信、沟通列表首页，只有投递、推荐或补采标签时打开推荐页。恢复不领取或重放任务。应用离线或后台休眠时保留待恢复标记，每分钟闹钟重查。自动核对暂停时跳过恢复，关闭单个标签或无关窗口不触发。无协议和数据库变更。

## 扩展 0.3.24 会话修复、推荐调度与事件

本节更新 0.3.19 的反向关联流程。手动批量同步先分批保存列表快照，滚动到底并复查，再回到顶部读取已读会话。未读仅同步列表。/messages_done 新增可选 listed、confirmedRef、checkPosition、position、stop 字段。识别数 seenRows 和正文数 count 分开统计。列表无总数且无明确末尾时返回 totalUnknown，已知总数不足、滚动停滞、加载失败或验证中断时报告异常并保留已提交批次。

最后一批 thread 写入后，checkPosition 请求返回 needsPosition。仍待关联且已读时，扩展复用详情标签或读取选中会话的唯一「查看职位」子页，复核会话后用相同票据单独提交 position（ref 和 detail）。桌面按编号、标题、公司及招聘者校验并补空字段。冲突保留待关联，私信和反向补采不更新沟通状态及投递结果。旧端缺少 needsPosition 时跳过补采，旧扩展沿用原回执。升级后刷新私信页。

SQLite 版本仍为 2，启动幂等创建 chat_refs 与 connector_events。启动和岗位入库时重查待关联记录，唯一匹配后迁移历史、摘要、时间、头像和未读状态。招聘者变更清除引用。仅有沟通标记且无消息、摘要、时间或未读证据的岗位不进入会话列表。

扩展在连接后的首次空闲启动推荐采集，chrome.storage.local 保存下次到期时间。每 3 小时复用 /discovery 与 /scan，沿用 10 分钟窗口及 15 秒间隔。已有采集时复用该轮，投递忙碌或核对暂停时延后，离线后只补一轮。

认证 POST /extension_event 只接受预定义 action，成功返回 true。旧端或记录失败不阻塞扩展工作。connector 快照新增可选 events，按来源、对象、原因、Normal 或 Warning 聚合，保存首次与最近毫秒时间、次数和最新摘要，保留最近 500 组。摘要使用固定文案和计数，不保存消息正文、页面地址或凭据。

## 扩展 0.3.25 私信触底与监听

会话列表内或末行下方可见的「没有更多了」优先于加载提示。识别到末尾或触底且已达到总数时，保存最后一批并停止下拉。没有明确标记时在底部静候 10 秒，允许延迟加载，取消回拉重试和末行对齐。手动同步沿返回顶部的方向补读已读会话，全部未读时直接回顶。保留页面变化监听和本地定时补查，监听不滚动、不打开未读会话。内容脚本通过 backfillUp 标记支持回程补读，旧脚本仍按原流程处理。桌面接口和 SQLite 结构不变。

## 扩展 0.3.26 会话岗位补采

沟通状态页限定招聘者姓名的读取范围，忽略与公司名相同的占位值。启动和重新关联时，对于有消息、有职位名、缺少岗位和招聘者编号的旧会话，仅在同公司同职位的岗位与会话各自唯一、岗位已沟通、没有其他会话占用或招聘者冲突时，补全缺失或误填公司名的招聘者并沿用原绑定事务。保留原沟通和投递状态，无表结构变更。

同步正文时等候岗位卡片，正文先出现时会保留。列表数量不足时先处理可见的已读会话，最终仍报告缺口。沿用 /messages_done.stop，新增 window、channel、snapshot、blocked。/extension_event 新增 positionMissing、positionControl，旧桌面端忽略未知扩展事件并沿用通用失败提示。

## 扩展 0.3.27 会话正文补采

手动同步在列表扫描时每屏先读取一个新发现的已读会话，剩余会话在回程补读。全量任务即使末条预览一致也复查正文，等待相邻两次正文一致或达到原等候上限。只采集网页已加载的文字段落和内嵌表情，不自动打开未读会话。

页面监听沿用 /jobs，新增可选 chatThread，确认唯一选中行、标题栏姓名及已读状态后，每批最多提交 50 条，沿用会话暂存与绑定事务，不更新投递状态。无平台消息编号时，用可选 occurrence 表示当前面板内同方向、时间和正文的第几次出现。首次沿用原唯一键，后续重复按序号去重。legacy 用于升级旧的首段文字。旧扩展省略新字段，旧桌面端忽略 chatThread，需配套升级。无需 SQLite 结构迁移。

## 扩展 0.3.28 会话同步进度

/messages_done 的 partial 回执可附 seenRows、expected、processed，分别为本轮已识别的会话数、页面标出的总数和已处理数。页面未给总数时取列表扫描结束时的 listed。已处理包含跳过和未读到正文的会话。正文保存数沿用结束回执的 count。

桌面端通过 message_sync_progress 读取当前同步任务的 seen、total、processed，空闲时返回 null。进入页面时查询一次，任务期间约每 650 毫秒刷新一次。总数未知时显示扫描数量，完成或中止后恢复会话总数。旧扩展缺少计数时沿用 listed 和已保存数。进度只存在内存中，无 SQLite 迁移。

## 扩展 0.3.29 岗位补采

批量、抽屉、手动刷新和助手共用同一页面内同一岗位的在途请求。停止批量时只在没有其他等待者的情况下取消排队。扩展按请求时间先后领取，已接单任务仍可完成写入。手动同步消息期间，每隔至少 5 秒在会话之间检查本地补采队列，一次最多处理一条，继续遵守冷却时间。

桌面 detail_status 增加可选 verbose=true，返回 phase 为 queued、reading 或 done。queued 附带 syncing，done 附带 result 和可选 message。排队最多 90 秒，接单后单独等待 35 秒。未指定 verbose 时仍返回 null 或原结果字符串。SQLite 沿用 detail_requests.result，受阻时用 blocked: 前缀保存桌面端的固定诊断文案，兼容旧记录。无需迁移。

/detail_done 的 blocked 新增 reason=sync 表示岗位写入失败。单岗或单次查询页面超时、变更时保留冷却，不再误报推荐停止。推荐列表本身失败或遇到登录、验证、401、403、429 时仍停止推荐，/discovery 可附带 reason 和 http，旧桌面端忽略附加字段。

## 扩展 0.3.30 详情页登录提示

复用详情标签时通过扩展内部 checkDetailLogin 检查可见登录弹窗、表单和登录页标题。旧页面脚本无响应时沿用保守检查。读取岗位时遇到登录提示，在原页面下一轮复核，持续出现或无法确认恢复时暂停。登录跳转、验证和访问限制仍立即停止。扩展日志只记录提示类型，桌面回执沿用 login，无数据库迁移。


## 扩展 0.3.31 今日打招呼额度

扩展复用沟通过列表，优先读取明确的今日主动沟通汇总。没有汇总时按沟通日期和岗位编号去重，排除明确由对方发起的记录。默认列表按时间倒序，自动核对读至首个历史日期或列表结束，最多 10 页。手动和启动核对在确认今日记录边界后立即上报，再继续全量翻页。后续历史分页中断不影响已保存的今日统计。沟通历史页只读取本列表的分页控件，页码或分页结构连续等待 24 轮仍不符时，在原标签重载一次并重新验证。登录或受限时停止。今日统计请求异常时用同一快照最多补报两次，桌面明确拒绝时停止补报。助手优先报告平台今日主动沟通总数和核对时间，缺少快照时单列 Applyst 今日计划完成数和有失败记录的岗位数，并说明平台总数尚未核实。日期缺失、分页重叠或未到统计边界时不发布推算值。历史总数不用于当日额度。

扩展通过 POST /greeting_usage 提交北京时间 day、开始核对的毫秒时间 at 和 used。SQLite 启动时新增 greeting_usage 表和 greeting_budget 视图，更新 plan_budget。按日保存最近一次有效快照，拒绝跨日、迟到、倒退和异常数值。旧桌面忽略不支持的请求，旧扩展未上报时保留本地预算保护。Connector 记录汇总事件。

delivery_progress 增加 greetingUsed、greetingRemaining 和 greetingAt，未核对时为 null。batch_preview 返回相同用量和剩余次数。核对后以页面统计为准，排期另预留未执行的岗位，执行中和快照后尚待核对的发送临时占用额度。达到 150 或平台明确提示耗尽时停止领取。保留授权前内容一致性检查。

## 扩展 0.3.33 启动全量同步

新版扩展向 /discovery 的 once 请求附加 bootstrap、paused 和 contactsReady。桌面进程首次分配 startupContacts 标识，扩展复用专窗逐页核对沟通过岗位。当前页面的「累计沟通职位数量」仅供展示，按选中页码和末页禁用的下一页判断可访问范围。旧页面保留总数核对。/jobs 的沟通卡片批次首项可带 contactReceipt，返回 imported 表示成功匹配或导入的数量。/extension_event 的 contactSummary 汇报 total、seen、imported 和 verified。身份冲突保留缺口，继续读取聊天记录。没有明确的今日汇总或可核对的发起日期时，今日用量保持未知。

完成翻页后扩展在当前浏览器会话保存标识，下次请求回传 contactsReady。桌面端仅接受本次启动标识，随后复用手动同步的 messageTicket、心跳和进度。targets 的 missingBody 标记仅有摘要的待关联会话。优先补读缺失的已读记录，未读仅保存摘要。核对会话后向上加载历史，每个会话最多等约 30 秒，按 50 条分批保存。/messages_done 的 absent 表示未出现在本轮列表的待补会话数，Connector 单列未取得正文和未出现的数量。缺席会话在 15 分钟后额外复查一次。失败保留已写批次并退避 15 分钟，登录、验证或访问受限时暂停。startupDeferred 期间保留 active，暂缓定时增量核对。被动页面监听继续接收变化，避免全量读取时漏掉新消息。

推荐采集在详情任务和会话读取间隙使用 /scan 的原有 15 秒限频。旧扩展不发 bootstrap，旧桌面继续返回布尔值，两者都沿用旧调度。无数据库迁移。

## 0.3.34 手动深度同步

仅桌面确认后 collect_messages({deep:true}) 创建一次性深度任务。启动和普通同步默认 false。discovery 与页面 reset 均须声明 deepCapable，旧扩展拒领并提示更新，旧页面中断。领取返回 deep。先扫描列表，再按 ref 回程逐一打开（可能触发已读），等选中行未读标识消失并通过原身份核验才采集。每次最多轮询 120 次，正文稳定约 5 秒且没有更早记录变化时停止，未核实重试一次。登录、受限、断连时停止，保留已提交批次。

沿用 messages_done.partial.snapshots，深度任务回传 resume 和 refresh 标识数组。thread 每批最多 50 条，audit 提交 ref、complete、length、tail、preview，回传 verified。历史起点、相邻窗口连续性、摘要、本地正文数及末条存在性同时满足才核实。启动幂等创建 deep_chat_checks，按 ref 保留最近状态，deep_report 返回名称和原因。再次确认后只复用有时间、摘要与身份快照一致、仍有本地正文的已核实已读会话。未出现在列表的历史项单独标记。同步仅覆盖网页可识别文字，不保证附件及未展示记录。投递协议不变。

## 0.3.35 同步排查

沟通核对失败时 /extension_event 的 contactFailed 可附 code、mode、page、seen、total、samples、elapsed。桌面端用固定原因和数字生成摘要，同事务更新聚合事件并在 extension_log 追加独立工作日志，沿用最近 100 条限制。旧扩展缺少字段时标为未知，旧桌面端忽略新字段。私信 /messages_done 最终回执增加可选 expected、maxRows、scrollHeight、viewport、probes、elapsed，耗时按毫秒记录。区分已识别但无正文与待补会话未出现。列表无明确末尾且底部稳定 10 秒时，向上回滚再探底，同一识别数只重试一次，每轮最多三次。无表结构变化。

## 0.3.36 私信列表补扫

同步时激活专窗内的私信标签，不聚焦窗口。页面 reset 声明 rescan 能力。底部稳定但仍缺待补会话、未见明确末尾时，保留本轮清单并从顶部以较小步长再扫一次。仅尝试列表内独立的加载更多按钮，避开会话、链接和表单。旧页面跳过补扫，原有未读保护、存储和桌面协议不变。

## 0.3.37 列表停滞与已读补采

补扫采用直接滚动，未移动时隔轮重试。下行停滞且已有清单时先回读，最终保留停滞告警。支持 lookupCapable 的私信页回程结束后按待补 ref 中的公司名使用空白侧栏搜索框，按完整 ref 唯一匹配且再次确认已读后才点击。用户已输入内容时停用此路径，退出时仅清理本轮查询。补采沿用原批次和身份校验，深度记录保守标为未核实。旧页面跳过。无桌面协议和表结构变化。

## 0.3.38 深度同步优先

深度任务占用专窗队列，暂停推荐、搜索、沟通核对及详情补采。普通同步仍可在会话间处理补采。结束后调度器重新检查有效任务。私信跳转到登录或验证页时按 blocked 回执，保留已提交批次，在 Chrome 会话中暂停站点调度。用户处理验证后通过扩展手动核对沟通状态，成功后恢复。无新增回环字段和数据库迁移。

详情补采处于 queued 且桌面报告 syncing 时暂停计算 90 秒接单期限，取消仍立即生效，已接单的 35 秒回执期限不变。

## 0.3.39 聊天记录顺序

同一网页面板按显示顺序提交，每批上限 50 条，相邻批次重叠一条作为定位依据。沿用消息编号或方向、时间、正文和出现序号去重。已存在的消息保持原行号。桌面按首个共享消息定位，按本批排列更新顺序，未覆盖的记录保留。没有共同消息时追加。待关联会话转入岗位时按已记录顺序分批重放。

启动幂等创建 chat_display_order，正数对应岗位消息，负数对应待关联消息，删除消息时同步清理。旧记录无顺序时沿用原排序，再次收到包含重叠消息的页面后校正。旧扩展没有跨批重叠时仅能利用批内证据。无新增接口字段，投递状态不变。缺少时间和平台编号时无法单靠同文判断是否重复发送。
