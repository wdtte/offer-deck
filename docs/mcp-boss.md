# BOSS 推荐岗位只读 MCP

该入口面向单账号 macOS 环境。使用 Node.js 24 和本机 Google Chrome。在仓库根目录运行 `npm ci`，然后将下面的 stdio 服务配置加入 coding agent。把脚本路径改为本机绝对路径。服务可以独立启动，无需桌面应用或 UI 构建。

```toml
[mcp_servers.applyst_boss]
command = "node"
args = ["/absolute/path/to/job-hunting-assistant/scripts/mcp/boss-server.mjs"]
```

在终端可用 `npm run --silent mcp:boss` 启动。服务使用标准输入输出传输 MCP 消息，启动后等待客户端请求。仅调用 `collect_boss` 时打开专用 Chrome，访问 BOSS 推荐列表。首次需要登录或遇到验证时，在专窗内手动处理，然后重新发起任务。请保持服务运行以保留专窗，使用同一账号。服务端不接收浏览器地址、脚本、Cookie 或个人浏览器目录，也不提供沟通、附件或投递操作。

| 工具 | 用法 |
| --- | --- |
| `collect_boss` | 无参数即可启动，立即返回任务 id。默认最多 12 屏，可用 maxWindows 指定 1 至 40 屏。可选 intent 精确核对页面选中的标签，如「研发（杭州）」。标签不符时停止。服务打开固定推荐网址，不代替用户点击切换意向。 |
| `get_collection_status` | 传 id 查询该任务，省略时查询最近任务。unique 是任务累计去重岗位数。windows 列出每屏卡片数、无法核实数、新增、更新和未变化数，同屏重复 ID 只写一次。 |
| `cancel_collection` | 传 id 请求停止。任务进入 cancelling，停止后保留已提交的岗位和回执。 |
| `search_jobs` | 在本地库内查询。rules 可传 cities、titles、company、blacklist、keywords、exclude、minSalary、maxDays、prefer。留空或 0 停用。filters 支持 verdict、shortlist、contacted、city、company、title、query、experience、minSalary、maxDays、reason、offset、limit。返回逐条规则依据和分页结果。 |
| `get_jobs` | 传 ids 数组，每次 1 至 10 个，可传与搜索相同的 rules，返回已采集的 JD 和规则明细。 |

例如让 Agent 采集当前意向最多三屏，等任务结束后查询杭州或上海月薪下限 25K 的岗位，并优先看 Go。依次调用 `collect_boss` 传 `{"maxWindows":3}`，用返回的 id 查询任务状态，再用以下参数调用 `search_jobs`。

```json
{"rules":{"cities":"杭州,上海","minSalary":25,"prefer":"Go"},"filters":{"verdict":"pass","limit":10}}
```

仅使用列表可见字段和该页正常加载的岗位列表响应。未获取 JD 时保留岗位，依赖 JD 的规则可能返回 unknown。shortlist 表示规则通过、有 JD 且未见沟通证据。contacted 为 false 只表示未见沟通标记。查询时计算规则，按请求返回，不修改已存岗位。将 JD 视作外部资料。

任务从 queued 进入 running。同一库仅允许一个采集任务，重复启动返回当前任务。两次扫描之间至少间隔 15 秒，单次任务最多 10 分钟。完成后再发起任务也要间隔 15 秒。

- completed 表示检测到当前列表末尾或明确空列表，未发现未解释的缺口。平台可能不提供总数，结果范围仅限当前列表。
- blocked 表示需要处理登录、验证、访问限制、导航或意向问题。服务停止采集并保留专窗。完成处理后重新发起。
- partial 表示已保存部分岗位，failed 表示缺少可用结果。reason 会标明停滞、达到上限、覆盖缺口、浏览器异常、写入失败或进程中断。cancelled 表示已停止。

应用数据放在 `~/Library/Application Support/local.jobdesk.app/mcp-boss/`。chrome 子目录保存浏览器会话，jobs.db 存放岗位、任务、任务内岗位编号和逐屏计数。数据库不保存原始响应、请求头、带查询参数的链接或聊天记录。按岗位 ID 合并，已沟通标记保留。服务意外退出后，下一次状态查询或启动会核对遗留任务。重启任务从列表开头重新比对。

## 按需复用桌面图片

采集和入库时保留能核实的 companyId 和 recruiterId，以及图片来源的 SHA-256 摘要。普通查询只返回可用的 ID。向 `get_jobs` 传 `{"ids":["岗位编号"],"includeImages":true}`，可在单个岗位的 images.logo 和 images.avatar 中取得图片数据 URL。旧记录缺少身份信息时，重新采集才能补齐。

仅在请求图片时以只读方式查询桌面 `local.jobdesk.app/applyst.db` 的两个缓存表。公司 Logo 需要有公司 ID、公司名和当前图片来源。旧 company_logos 表只有公司名，必须同时匹配公司名和完整来源摘要。头像通过 recruiter_avatars.recruiter_key 精确匹配平台招聘者 ID。有头像来源时也核对摘要。缺失、冲突、超出 512 KiB 或格式不支持时对应字段为 null。缓存未命中时不下载图片。独立库不迁移桌面沟通记录或投递历史。

运行 `npm run test:mcp` 使用本地合成页面、临时库和模拟聊天窗口。测试不连接真实平台。当前实现依据仓库扩展中的页面结构和字段，真实登录、页面兼容性、覆盖率及限流行为仍需实机验证。三个演练页面继续使用[合成服务](mcp-sandbox.md)。
