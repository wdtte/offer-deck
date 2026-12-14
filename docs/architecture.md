# Offer Deck 技术路线

## 核心决策

当前面向单台 Mac、单个 BOSS 账号。Chrome MV3 扩展使用用户已有的登录会话读取页面并执行操作。Tauri 2 应用负责资料、人工确认、持久化和任务裁决。SQLite 是任务状态的唯一依据。MV3 后台随时可能休眠，内存锁只适合减少并发，不能保证只发送一次。

沿用回环 HTTP 让扩展主动拉取任务，安装时只需配对，无需部署云端队列或注册 Native Messaging 主机。代价是固定端口需要单实例，配对码持有者可领取任务。协议变更要考虑 App 和扩展分别升级的时间差。

## 采集与参考实现

参考 [autocast-boss-assistant v1.7.45 的源码快照](https://github.com/gstranded/autocast-boss-assistant/tree/82601b1/extension/content)。对照时先看 page-network-hook.js 对 fetch 和 XHR 的处理，再看 content-main.js 的 getJobCards、parseJobCard 和 listCardIdentityMismatch。借鉴的是网络与 DOM 双来源采集和操作前复核身份。本站点适配、队列与授权以本仓库代码为准。

1. [hook.js](../extension/hook.js) 在页面环境观察响应，提取岗位字段，通过 postMessage 交给 [collect.js](../extension/collect.js)。网络数据有机会提供卡片缺失的标识。页面也能构造消息，采集内容只能作为候选数据。
2. collect.js 定时扫描卡片和详情，解析 job_detail 链接中的 key。列表可先入库，详情后补。按平台和 job_key 识别岗位，不能靠同名职位合并。招聘者标识和岗位标识用途不同。
3. 发现默认关闭。桌面和 Agent 共用 POST /discovery 会话，enabled 控制开关，省略参数查询。扩展使用 /detail_wait 等待唤醒，通过 /scan 每 15 秒最多扫描一次列表专窗，合并页面响应与 DOM 后滚到末张卡片。10 分钟后自动停止。
4. /detail 仅分配手动补采。扩展复用另一专窗逐条导航，核对窗口、标签页和岗位 ID，最多等待 12 秒。正常结束仅关闭仍匹配的自建标签页。遇到登录、验证、访问限制或身份异常时停止并保留现场。webRequest 仅读取响应状态。


## 两端契约

聊天页通过 /jobs 发送仅含 key、boss 和 activity（contact 或 resume）的记录。桌面只匹配已有岗位和招聘者，旧版跳过无标题且无 contacted 的记录。仅本人结构化简历卡片带已发送或已读标记时记录手动投递。browser_activity 保存首次观察时间（UTC），不保存聊天正文，不创建投递或授权。列表返回 browserSeen、resumeSeen 和 appSent。执行中和待核实优先，普通沟通只撤销 queued。

日常浏览时扩展每 2 秒检查可见页的沟通按钮，同时接收接口线索。独立于发现，首次明确或变为已沟通时通过 /jobs 上报仅含 key 和 contacted 的记录。按平台与岗位 ID 更新已有岗位，缺失岗位忽略，旧版桌面跳过无标题记录。沿用离线重试和原回执。已沟通不可降级，同一事务撤销尚未执行的 queued 任务。App 每 4 秒从 SQLite 刷新。

配对扩展负责创建专窗，无需用户预先打开 BOSS 页面。启动和停止发现会唤醒后台监听。

扩展内部 renderedDetail 消息携带目标 URL，页面返回渲染后的岗位、空值或 blocked。沿用 /jobs、/detail_done 和最近 100 条脱敏 detailLog。

扩展通过 /detail_wait 长轮询等待手动补采，最长 18 秒。请求串行、起始间隔至少 5 秒，拒绝或跳转后暂停 60 秒。投递轮询独立。

公司名可留空，扩展不等待公司名，Logo 也不参与补齐判定。桌面保留旧扩展使用的 companyHint 响应兼容性。

批量补采按当前筛选结果逐条发出带 ticket 的 prioritize_detail。支持回执的扩展在 /detail 传 receipts=true，批量任务返回 url 和 ticket，普通任务仍返回字符串。扩展写入岗位后通过 /detail_done 上报 read、empty 或 blocked，桌面通过 detail_status 读取。详情主文档 404、410 回传 empty 并附 unavailable:true，旧桌面按 empty 继续，新桌面记录 unavailable 并从批量补采排除，单条可重试。read 仅代表已解析，是否补齐以刷新后的岗位为准。旧扩展没有回执，批次会超时停止。

手动补采通过 prioritize_detail 将岗位标为优先。/detail 传 manualOnly=true。先升级 App 再重载扩展并刷新网页，旧扩展不创建专窗。

扩展向 127.0.0.1:17639 发 POST，正文为 JSON，X-Token 携带配对码。对照 [worker.js](../extension/worker.js) 的 api、poll 和 [main.rs](../src/main.rs) 的服务入口与 run。桌面 UI 走 Tauri call，网页消息不得直接控制授权。

| 路径 | 请求与返回 | 注意事项 |
| --- | --- | --- |
| /ping | 用候选配对码请求，成功后保存 | 失败检查实例和配对 |
| /jobs | 岗位数组，含 key、title 等 | 响应丢失时同批可能再次到达 |
| /claim_v2 | 空对象，返回任务或 null | 领取会改变状态，不能当健康检查 |
| /detail | 空对象，返回待补链接或空值 | 取得链接不代表已补齐 |
| /result | id、state、detail | 回写失败时页面操作可能已发生 |

## 投递与恢复

[schema.sql](../schema.sql) 中 drafts 可编辑，deliveries 冻结正文与招聘者，dispatch 保存标题、公司、图片和授权期限。加入待投递生成 queued。用户逐条正式确认后开放 90 秒领取窗口，重启撤销未领取授权。该期限只约束领取，不能用超时推断消息未发。

| 当前状态 | 允许的下一状态 | 处理方式 |
| --- | --- | --- |
| queued | sending、cancelled | 领取或撤销，已沟通时避免再发 |
| sending | sent、skipped、review | 核对原页、标题、招聘者和聊天窗口，继续沟通则跳过 |
| review | sent、cancelled、skipped | 阻塞后续领取，先核对聊天记录 |

同账号同岗位最多一条未取消记录。sent 只表示观察到本人消息气泡，无法证明送达。文字已发但附件不明、页面跳转或结果回写中断时，禁止自动重发。若任务卡在 sending，先停止扩展再重启 App，按待核实流程处理。

## 桌面求职助手

Tauri agent_chat 接收 messages 和 tools，Rust 使用偏好设置请求兼容 OpenAI 的 chat/completions，返回原始 JSON，失败时向界面报错。Vercel AI SDK 最多执行五步。search_jobs 在 list 返回的 new 和 draft 岗位上筛选，模型只收到匹配数。用户确认的候选 ID 保存在本机 localStorage。application_plan 复用 ai 逐条生成空白文案，失败可手动补写。对话和未保存文案仅在内存中。

用户点击加入待投递才逐条 save 和 confirm，失败项保留，成功项无附件、无授权。工具不提供 authorize。扩展协议与数据库结构不变。

## 数据边界

公司卡片可通过 /jobs 单独上报仅含 company 和 logo 的记录。新版本只更新公司缓存，不新增岗位，旧版本跳过无 key 的记录。

扩展可在 /jobs 的岗位对象中附带 logo（公司图片地址），缺省时沿用原缓存。App 用去除首尾空格的公司名关联 company_logos。列表只携带图片编号，进入可视区域后通过 Tauri logo 操作读取。首次加载从允许的 HTTPS 图片域获取最多 512 KiB 的 PNG、JPEG 或 WebP，存入 SQLite。来源地址变化时更换编号并重新缓存。同名公司共享头像，头像不参与岗位识别和投递判断。

SQLite 使用 WAL，保存岗位、草稿、分析、简历文字和图片。PDFKit 在本机处理 PDF，扫描件需要人工校正文案。model_keys 表按去掉末尾斜杠的服务地址保存明文密钥，与偏好设置一起提交。留空不覆盖，无对应记录时读取旧钥匙串。settings 不返回密钥。用户触发生成或分析时，岗位、简介和简历文字会离开本机，发往配置的模型服务。测试样本应脱敏，日志只记录必要的状态和原因。

## 后续优先级（建议）

1. 先建立采集回归样本。用同一岗位的列表响应、卡片和详情乱序回放，断言只有一行、完整 JD 不被空值覆盖、错误 key 不串岗。再用真实页面只读核对选择器，记录验证日期。
2. 覆盖中断恢复。模拟 App 离线、worker 重启、授权过期、文字成功图片失败和结果回写丢失。验收标准是岗位可重复同步，发送动作不会自动重放。
3. 增加协议版本协商和脱敏诊断。区分未配对、字段缺失、页面需登录和队列阻塞。旧扩展无法理解新任务时停止领取。多账号支持需先解决浏览器账号与本地任务的可靠绑定。
