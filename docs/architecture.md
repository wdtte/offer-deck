# Applyst 技术路线

## 核心决策

当前面向单台 Mac、单个 BOSS 账号。Chrome MV3 扩展使用用户已有的登录会话读取页面并执行操作。Tauri 2 应用负责资料、人工确认、持久化和任务裁决。SQLite 是任务状态的唯一依据。MV3 后台随时可能休眠，内存锁只适合减少并发，不能保证只发送一次。

沿用回环 HTTP 让扩展主动拉取任务，安装时只需配对，无需部署云端队列或注册 Native Messaging 主机。代价是固定端口需要单实例，配对码持有者可领取任务。协议变更要考虑 App 和扩展分别升级的时间差。

## 扩展招呼文案

桌面配置组件挂载和保存时通过 Tauri set_greeting_prompt 同步 localStorage.planTemplate，空白使用内置预设，仅缓存在进程内。以下两个回环 POST 都校验 X-Token。面板打开调用 /greeting_prompt，提交 `{}` 返回 `{"prompt":"…"}`。点击生成才调用 /greeting，提交 `{"prompt":"…"}`（去空白后 1 至 2000 字），返回 `{"text":"…"}`。面板编辑不回写。未配对或旧 App 返回 403，模板未就绪、并发生成、配置缺失、模型异常返回 400 和 `{"error":"…"}`，不自动重试。旧扩展继续使用原协议。

独立线程直接请求配置的 /chat/completions，使用固定系统指令、提示词和简历文字，无工具、网页内容、图片或会话历史。扩展只收到预设和生成正文。无数据库迁移，不写 Agent 记录、投递计划或任务状态。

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

delivery_progress 增加 plannedJobs、failedJobs、reviewJobs 和 attempts。今日计划按北京时间合并有效排期和未取消的当日批次任务，按岗位去重，保留归档失败记录，failedJobs 按失败过的岗位去重。累计领取按 attempted 计次，包含领取后取消的任务。used 仍按已领取及排队中的授权计算本地预算。旧字段保留。扩展点击前最多观察 5 秒，仅在沟通入口唯一、岗位和招聘者匹配时点击一次。缺失、冲突和不匹配分别回报原因。

开发重载脚本写入本地标记后，通过已配对的 POST /reload_check 请求立即检查。返回 true 只表示桌面端接受通知。带 X-Applyst-Reload: 1 的 /detail_wait 可收到字符串 reload，扩展只检查自身目录的有效标记，不领取投递。并发的普通唤醒保留给下次等待。旧扩展收到布尔值 false，旧桌面端不支持通知时保留定时检查。只有扩展重启后回传本次标记对应的回执才算重载成功。

/jobs 的岗位可带 tags 字符串数组，来自岗位技能字段与页面技能标签。按岗位 ID 合并到 job_tags，忽略空值和 ASCII 大小写重复，缺省或空数组保留旧值。旧桌面忽略该字段。list 返回 tags 数组，供本地搜索和详情展示。标签缺失不触发补采。

聊天页通过 /jobs 发送仅含 key、boss 和 activity（contact 或 resume）的记录。桌面只匹配已有岗位和招聘者，旧版跳过无标题且无 contacted 的记录。仅本人结构化简历卡片带已发送或已读标记时记录手动投递。jobs.first_seen 和 jobs.resume_seen 保存首次观察时间（UTC），不保存聊天正文，不创建投递或授权。列表返回 browserSeen、resumeSeen 和 appSent。执行中和待核实优先，普通沟通只撤销 queued。

日常浏览时扩展每 2 秒检查可见页的沟通按钮，同时接收接口线索。独立于发现，首次明确或变为已沟通时通过 /jobs 上报仅含 key 和 contacted 的记录。按平台与岗位 ID 更新已有岗位，缺失岗位忽略，旧版桌面跳过无标题记录。沿用离线重试和原回执。已沟通不可降级，同一事务撤销尚未执行的 queued 任务。App 每 4 秒用 inbox_version 在固定连接检查 SQLite data_version，数据变化或当前页存在有效授权时刷新。

从扩展 0.3.1 起，独立岗位详情页还会在页面变化、切换可见性和离开页面时检查沟通状态。识别可见的“继续沟通”按钮，或唯一聊天弹窗中本人消息的已发送、已读回执。弹窗缺少招聘者 ID 时允许按当前岗位 URL 上报，发现岗位或招聘者冲突时忽略弹窗。仅发送现有的 key 和 contacted，不携带聊天正文，不标记简历投递。补采复用同一判断逻辑。

扩展 0.3.2 在 /jobs 中追加可选布尔值 exchanged。识别到同岗位的“有交换”时一并上报 contacted=true。App 在同一事务记录 job_exchanges 首次观察时间，沿用已沟通防重，不推断简历已发送。旧库启动时幂等建表，缺失字段保留历史。旧 App 可按 contacted 处理。job_detail 返回 exchanged，桌面 open_chat 仅接受有交换记录的岗位 ID，打开固定的 BOSS 私信列表，不从网页或模型接收跳转地址。

配对扩展负责创建专窗，无需用户预先打开 BOSS 页面。启动和停止发现会唤醒后台监听。

扩展内部 renderedDetail 消息携带目标 URL，页面返回渲染后的岗位、空值或 blocked。/detail_done 可附带 reason 和 http，桌面只将已知原因和状态码映射到固定日志文案。旧扩展缺省时保留通用提示，旧桌面忽略新字段。已关闭的补采专窗在下次请求时重新创建，页面跳转、验证、访问限制仍停止并保留现场。

扩展通过 /detail_wait 长轮询等待手动补采，最长 18 秒。请求串行、起始间隔至少 5 秒，拒绝或跳转后暂停 60 秒。投递轮询独立。授权后也会唤醒等待中的扩展检查队列，能否领取仍由 /claim_v3 裁决。遇阻的新版扩展在 /discovery 停止请求中附带 blocked=true，供桌面记录固定提醒，旧版忽略此字段。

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

桌面 plan_rows 仅汇总已保存排期、已授权任务及历史回执。候选和计划预览不占用预算，不进入投递计划。plan_save 和旧版 plan_enqueue 均要求已有 item，并复核 expected。create_apply_plan 在同一事务内保存排期、招呼和附件选择。新计划固定文案，更新候选草稿不会覆盖计划。启动时替换 revoke_draft 触发器，旧计划尚未固定招呼时保留修改前的内容。生成成功后，聊天中的 savedPlanId 标识对应的选择组件。「继续做投递计划」发起下一批规划，「去执行计划」只切换页面。delivery_progress 返回北京时间 day、跨会话排期 scheduled、本地占用 used、完成数 completed、待执行 ready、暂停 paused、平台耗尽 exhausted 和异常 issues。平台实际剩余额度未知。Agent 只可查询进度，不可授权。batch_pause 阻止下一次领取，batch_skip 接受非空 items 数组，每项含计划项 item、岗位 id、排期 date 和可空的授权任务 task，保留旧版单项调用。表头只全选当前筛选内已排期、已授权或已过期的计划，切换筛选清空选择。批量取消前核对每项排期、授权和执行状态，任一项已变化、已领取或重复则整批回滚。确认退回待处理后，系统在同一事务移出未领取的排期、撤销对应授权并释放名额。该会话没有其他有效排期时移出候选，保留搜索结果及其他会话的候选。历史计划项保留为 removed，不新增已跳过记录。已领取、待核实、已沟通或已发送的岗位不能退回。扩展执行时上报的 skipped 和历史手动跳过记录维持原义。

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

推荐与详情岗位可选传 recruiterName、recruiterRole、recruiterActivity。旧扩展缺省时沿用同一招聘者资料，换人清除。桌面端随岗位事务写入新增的 recruiter_profiles 表，失败回滚。旧库启动时自动建表，旧记录未采集时显示未知。在线和刚刚活跃信号 15 分钟过期，小时级标签 1 小时过期，所有活跃标签跨本地日期过期。未识别的时间描述不推算为长期未活跃。列表和详情返回 activityLabel，详情 observedAt 为 Unix 秒。filters.activity 控制列表和跨页选择，activeFirst 控制排序。岗位列表返回 observedAt 与首次采集日期时间 date。Agent 的 collectedMinute、activityMinute 分别是本地时间的岗位首次采集和活跃度采集分钟。Agent 可指定 activity 排序，同等级优先活跃度采集较新的岗位，投递需当日整批授权。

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
