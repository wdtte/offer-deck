# MCP 候选与投递演练

这个独立原型只操作合成数据。它启动临时 Chrome，通过 Playwright 和 CDP 读取本地虚拟列表，使用真实 MCP stdio 连接、MCP Apps 资源和独立 SQLite 文件。模拟聊天页没有真实收件人，网络访问被拦截。不要输入个人资料、真实简历或密钥。

## 本地运行

使用 Node.js 24 和本机已安装的 Google Chrome。在仓库根目录运行下列命令。

```sh
npm ci
npm run mcp:preview
```

打开[全部岗位](http://127.0.0.1:4175/?view=jobs)。可用 PORT 调整本地端口。预览宿主启动 stdio 子进程，在沙箱 iframe 内加载 MCP Apps 资源。页面刷新和切换只查询本地库。

1. **全部岗位**。点击「开始采集」，或让 Agent 调用 `collect_demo`。三屏合成列表替换 DOM 节点，按岗位 ID 核对 CDP 响应。读取 14 次，去重后 12 个岗位。任务完成前可以离开页面或继续查旧数据。表格每页 6 条，支持全文搜索和「未处理」「已沟通」筛选。点击行查看 JD 与逐条规则判定。
2. **候选**。点击「新建候选」按整个岗位库和最近保存的规则生成示例，表格的搜索和沟通筛选只影响浏览。全新演练的默认规则下有 7 个岗位通过，4 个不符合，1 个待补充。通过项中 1 个已经沟通，剩余 6 个生成示例分析。Agent 也可以直接选择岗位并提交分析。每批候选有独立的 `?view=candidates&session=<会话编号>`。在会话内重新筛选会生成新版本和示例分析，Agent 重新提案可以替换本批名单和分析。点刷新按钮读取最新版本。舍弃后旧页面不可授权，重做时另开会话。
3. **核对**。点击卡片打开右侧抽屉，查看完整 JD、推荐理由、引文、风险与规则明细。勾选后可编辑招呼、逐项选择模拟附件。仅在核对清单中点击「确认并开始模拟投递」才直接授权所选批次。修改版本后需重新勾选。
4. **执行任务**。每个授权版本对应一个 `?view=log&run=<授权版本编号>`，可用下拉框切换历史任务。页面展示进度、执行结果与完整日志。支持暂停后续领取、继续、停止及日志搜索。已开始的沟通可能继续完成。展开结果可查看确认过的招呼与附件。
5. **异常场景**。全新演练中选松岚云两岗可观察同招聘者跳过，选澄川科技观察文字待核实和附件保护，选雾岛系统观察身份变更跳过。模拟附件只验证文件名和接收回执，不含真实 PDF 内容。

## 接入 Coding Agent

先运行 `npm run mcp:build` 生成 jobs、candidates、log 三个 UI 资源。让 MCP 客户端以 stdio 启动 `node`，参数为本仓库 `scripts/mcp/server.mjs` 的绝对路径。以下是 Codex 配置示例。

```toml
[mcp_servers.applyst_demo]
command = "node"
args = ["/absolute/path/to/job-hunting-assistant/scripts/mcp/server.mjs"]
```

可以让 Agent 先查库，必要时主动采集，再交叉筛选并逐岗分析。要修改一批候选时，先用 `show_candidates` 拿到当前 run。更新时必须使用该版本，成功后再保存返回的新 run。session 保持不变。

| 工具 | 输入及结果 |
| --- | --- |
| `show_jobs` | 无参数。打开全部岗位，返回最近采集状态、会话及任务索引。 |
| `collect_demo` | 无参数。异步返回 collection.id，同一库同时只运行一个采集任务。旧客户端需改为查询任务状态，完成后另外调用筛选工具。 |
| `get_collection_status` | 传 id。queued、running 表示处理中，completed 表示已到末尾，partial 表示仅取得部分，failed 保留已有库并返回错误。 |
| `search_jobs` | 省略 run 查询岗位库，传 run 查询该版本快照。filters 支持 verdict、eligible、contacted、city、company、title、query、experience、minSalary、maxDays、reason、offset、limit。条件间取交集，同字段多个关键词以逗号分隔取并集。返回规则、总数、分页摘要和规则证据。 |
| `get_jobs` | 传 ids，每次最多 10 个。省略 run 读取库中最新 JD，传 run 读取历史快照。 |
| `screen_jobs` | 传完整 rules。省略 run 从库中新建候选会话，传最新 run 对该会话的岗位快照重新应用规则并保存新版本。 |
| `propose_candidates` | 传按优先顺序排列的完整 items，每项包含 id、why、risk、evidence、greeting。evidence 必须是原文片段。省略 run 从岗位库新建会话，传最新 run 修改当前会话。服务端拒绝不合格、重复、引文不符的提案。 |
| `discard_candidates` | 用户要求舍弃时传最新 run，保留审计记录并禁止继续编辑或授权。重做时不传 run 新建候选。已授权任务不可舍弃。 |
| `show_candidates` / `show_delivery` | 前者用 run 传会话编号或历史版本，打开会话最新版。后者用 run 指定授权版本，摘要附最近十条事件。省略参数打开最近一项。 |

宿主没有 MCP Apps 渲染能力时，可保持预览进程运行，用上面的页面地址查看同一个生成目录内的演练记录。旧式 `?run=<版本编号>` 链接仍可打开。测试使用内存库或临时文件。

## 存储和边界

- `gen/mcp/synthetic.db` 新增 demo_library、demo_collections、demo_discarded。旧演练库首次打开时从已有快照回填岗位，保留原版本、授权清单、事件和回执。demo_sources 关联同一候选会话的各个版本。不同会话独立修改，授权前检查最新版本和舍弃标记。
- 采集按屏更新进度，结束时用事务按岗位 ID 合并入库，保留本次未出现的岗位。采集进程退出后将遗留任务标为失败，需主动重启采集。平台已沟通标记或模拟会话回执均计为已沟通。文字、附件等阶段结果只在任务中独立展示。规则重筛和提案会保存每岗判定和证据。
- 投递按选中顺序执行，启动时检查版本、名单和当前任务。模拟沟通后按岗位、招聘者 30 天和公司每日 3 次限制重复。进程中断后下一次启动核对执行器，运行中项目标为待核实，排队项取消。不会回放已发动作。
- `authorize_demo` 和 `control_demo` 仅声明给 App 使用，授权需本批 UI 票据。此设计用于验证合成流程，不能证明真实用户身份。正式接入前必须由可信界面绑定授权快照，并由 Rust 对实际接收方、岗位、文案、附件、预算和有效期重新裁决。
- 仅对照 [AutoCast](https://github.com/gstranded/autocast-boss-assistant/tree/82601b1/extension) 的滚动合并、筛选、队列与回执流程。尚未接入 BOSS 实际页面、自动补采、真实消息、动态补量投递或桌面正式队列。合成列表没有覆盖所有站点变化，演练结果不代表真实送达。

运行 `npm run test:mcp` 验证 CDP、stdio 工具、规则、逐岗分析、确认与 SQLite 回执。桌面构建和浏览器预览仍使用原有命令。
