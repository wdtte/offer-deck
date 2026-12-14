# Offer Deck 技术路线

## 核心决策

当前面向单台 Mac、单个 BOSS 账号。Chrome MV3 扩展使用用户已有的登录会话读取页面并执行操作。Tauri 2 应用负责资料、人工确认、持久化和任务裁决。SQLite 是任务状态的唯一依据。MV3 后台随时可能休眠，内存锁只适合减少并发，不能保证只发送一次。

沿用回环 HTTP 让扩展主动拉取任务，安装时只需配对，无需部署云端队列或注册 Native Messaging 主机。代价是固定端口需要单实例，配对码持有者可领取任务。协议变更要考虑 App 和扩展分别升级的时间差。

## 采集与参考实现

参考 [autocast-boss-assistant v1.7.45 的源码快照](https://github.com/gstranded/autocast-boss-assistant/tree/82601b1/extension/content)。对照时先看 page-network-hook.js 对 fetch 和 XHR 的处理，再看 content-main.js 的 getJobCards、parseJobCard 和 listCardIdentityMismatch。借鉴的是网络与 DOM 双来源采集和操作前复核身份。本站点适配、队列与授权以本仓库代码为准。

1. [hook.js](../extension/hook.js) 在页面环境观察响应，提取岗位字段，通过 postMessage 交给 [collect.js](../extension/collect.js)。网络数据有机会提供卡片缺失的标识。页面也能构造消息，采集内容只能作为候选数据。
2. collect.js 定时扫描卡片和详情，解析 job_detail 链接中的 key。列表可先入库，详情后补。按平台和 job_key 识别岗位，不能靠同名职位合并。招聘者标识和岗位标识用途不同。
3. [worker.js](../extension/worker.js) 配对后把上报批次写入 chrome.storage.local 的 pending-*，串行同步，成功才删除。每分钟的 alarm 触发重试。未配对时不会缓存。重复回放由 jobs 的唯一键约束去重。
4. 可见页面发 tick，worker 优先领取投递，无任务才请求缺失详情。当前实例间隔至少 12 秒，缺少描述时退避到 60 秒，App 对同一岗位限制为 24 小时一次。详情回传核对 URL 与 key，直接上报，未经过 pending-*。遇到登录或验证页时由用户打开原岗位补采。

## 两端契约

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

## 数据边界

SQLite 使用 WAL，保存岗位、草稿、分析、简历文字和图片。PDFKit 在本机处理 PDF，扫描件需要人工校正文案。模型密钥按服务地址放入钥匙串。用户触发生成或分析时，岗位、简介和简历文字会离开本机，发往配置的模型服务。测试样本应脱敏，日志只记录必要的状态和原因。

## 后续优先级（建议）

1. 先建立采集回归样本。用同一岗位的列表响应、卡片和详情乱序回放，断言只有一行、完整 JD 不被空值覆盖、错误 key 不串岗。再用真实页面只读核对选择器，记录验证日期。
2. 覆盖中断恢复。模拟 App 离线、worker 重启、授权过期、文字成功图片失败和结果回写丢失。验收标准是岗位可重复同步，发送动作不会自动重放。
3. 增加协议版本协商和脱敏诊断。区分未配对、字段缺失、页面需登录和队列阻塞。旧扩展无法理解新任务时停止领取。多账号支持需先解决浏览器账号与本地任务的可靠绑定。
