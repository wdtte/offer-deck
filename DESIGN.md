# Applyst 桌面设计规范

## 先预览，再联调

1. 修改桌面 UI 前读 README、技术路线和 [.agents/skills/shadcn/SKILL.md](.agents/skills/shadcn/SKILL.md)。先运行 `npx shadcn@latest info --json` 核对项目配置。
2. 首次运行 `npm ci`，然后运行 `npm run preview`。在 **Codex 应用内浏览器** 打开终端输出的回环地址。修改后运行 `npm run build` 并刷新页面。端口占用时用 `PORT=4174 npm run preview`。
3. 页面调整阶段只处理前端和模拟数据。不要编译 Rust、启动 Tauri、运行 Cargo 或打包脚本，保持后端、数据库、扩展和协议不变。预览使用 scripts/preview-data.js，由 scripts/preview.mjs 单独注入，禁止进入 ui 构建产物。只用合成数据，禁止填写真实密钥、简历或聊天记录。
4. 页面确认后按任务范围另行安排原生适配。进入提交阶段再遵守 AGENTS.md 的完整检查。

## 布局

- 产品名为 Applyst。桌面、扩展和 Connector 使用方形静态 Logo。聊天头像使用 56px 圆形 Avatar，静态和动画共用同一裁切区域。下方 Applyst 胶囊标签左右内边距为 12px，上下为 4px。默认显示从 `agent.gif` 首帧提取的 `agent.png`。仅在 Agent 回复、执行工具和撰写文案时叠加 GIF，任务结束或失败后恢复静态。会话切换等普通界面操作不触发动画。
- 参考 Muse 的分栏和对齐。固定左侧图标 Tabs 的顺序为聊天、全部岗位、投递计划、Connector。投递计划页仅汇总已保存的排期和执行记录。生成成功后在聊天内提供「继续做投递计划」和「去执行计划」两项选择。保留聊天内排期，正式投递复用岗位核对抽屉。
- 左侧导航和主题切换作为一组在侧栏水平、垂直居中，中间用 28px 短分隔线区分。图标 24px，点击区域为 44px 圆形，导航项间距 12px。选中项显示圆形底色，整组背景透明。高度不足时允许纵向滚动。
- 悬停侧栏图标显示圆形底色，右侧用 SidebarTooltip 展示入口名称。提示与图标垂直居中，使用半透明圆角背景，不带箭头。鼠标点击后只保留选中底色，不叠加白色粗框。键盘导航时使用 1px 蓝色焦点轮廓。
- 扩展配对统一放在 Connector，聊天设置不重复提供入口。Connector 用 Field 展示浏览器和扩展信息，用 Table 按时间倒序展示脱敏工作日志，窄窗将详情并入任务列。预览需标明模拟状态。安装须经浏览器确认。只有收到扩展连接回执才能显示已连接，不能用配对码存在、发现开关或历史记录代替。配对码不进入日志。
- 聊天默认打开。侧栏标题统一为「历史会话」，提供搜索、新建和切换，窄窗改用 Dialog。聊天区上方居中显示头像，右上角固定配置 Agent。底部保留输入框，消息区独立滚动。
- 全部岗位用 TanStack Table 和 shadcn Table。桌面沿用 inbox_page 分页、job_detail 取单条、inbox_ids 跨页选取。页脚用 Pagination 显示当前页、相邻页和首尾页，长列表用省略号。状态收进筛选器。保持筛选条件与页码，改变条件回第一页并清除选择。由全部岗位打开的 Drawer 不展示打招呼文案、附件或投递授权，也不放 AI 生成或 JD 分析。
- 原生滚动区和 ScrollArea 使用透明轨道、细圆角滑块，明暗模式下保持低对比度。
- 草稿、加入待投递、正式授权是独立动作。正式授权必须逐条核对账号、正文与附件。禁止批量授权、自动重试或在真实平台做冒烟测试。

## 输入框与焦点

- 鼠标或键盘聚焦时，Input、Textarea、SelectTrigger、搜索等 InputGroup 和 CodeMirror 统一显示 1px 蓝色细边框。使用 `--field-focus`，在原有边框上换色，去掉额外的焦点环，避免尺寸变化。组合输入框只在外层显示一次。保留按钮等其他控件的键盘焦点提示。
- 浅色模式下，页面、导航、历史区、输入框外围和滚动边缘沿用同一浅灰色工作区底色（`--workspace`）。聊天输入框、Config、搜索框和助手气泡用白色实底（`--card`）。不要在面板上重设通用 `--background`，以免子控件与页面融为一体。浅色 Config 和聊天输入框不加内外阴影，深色模式保留原有轻阴影。
- 聊天输入框使用 InputGroupAddon，左侧为加号，右侧为麦克风。两个图标在单行时居中，多行时靠下，距左右外沿各 29px。功能接入前使用禁用的 InputGroupButton，不触发文件选择或麦克风授权。有非空内容时，发送按钮出现在麦克风右侧。
- 聊天输入框是例外。使用 `chat-composer`，默认和聚焦时均无边框、无焦点环，保留可见光标和实色背景。单行高 58px，呈胶囊形。多行向上撑开，圆角半径上限 32px，行高 24px。发送按钮随最后一行靠右下对齐，输入非空内容时显示蓝色圆形按钮。
- 以上规则统一维护在 [assistant.css](frontend/assistant.css)，不要在单个页面重复设置焦点样式。

## 入口与会话

- 消息按时间正序排列，短对话贴近输入区，新消息追加在底部，已有消息向上移动。第一条消息用自动上边距吸收空白，内容填满后再滚动。不要给用户消息设置顶部锚点。每次发送消息后滚动到会话底部，恢复 MessageScroller 自动跟随。用户再次上翻时保留阅读位置，直到下次发送或主动回到底部。
- MessageScroller 从聊天面板顶部延伸至输入框上沿。消息可从悬浮头像和岗位工具按钮下方滚过，输入框始终完全不透明。仅在滚动视口上下边缘渐隐并模糊消息。根据头像和工具区的实际高度设置首尾留白，保持末条消息和回到最新消息按钮可见。减少透明度或不支持背景模糊时仅渐隐。
- 输入框随换行、粘贴和删减内容自动增高或回缩，滚动区下边界同步移动。文本区最高约占聊天面板的 40%，空间不足时优先保留消息阅读空间，超出上限后仅在文本区内滚动。
- 上翻时，32px 高的蓝色 MessageScrollerButton 胶囊与「结果 / 候选」ButtonGroup 同行，垂直居中对齐。胶囊优先在聊天区水平居中，空间不足时向右让位。显示下方消息数（如「4 messages」），右侧为 ChevronDown。推理和工具步骤不单独计数。点击回到最新消息，到底后隐藏。
- 消息使用 rounded-3xl 的 BubbleContent。用户气泡和回底胶囊共用 `--chat-accent` 和 `--chat-accent-foreground`，浅色模式用浅蓝底深色字，深色模式沿用蓝底白字。发送按钮始终使用 `--chat-blue` 蓝底和白色前景。助手长回复可利用整行宽度。双方气泡下方均不显示操作栏。输入框上方不重复显示「处理中」，进度由消息内的 ChainOfThought 和 Reasoning 展示。
- 仅助手气泡提供右键 ContextMenu。菜单使用 rounded-2xl，顶部为六个快捷表情和「更多表情」，分隔线下保留图标和「复制」，复制整条回复的原始 Markdown。每条回复最多一个表情，用 BubbleReactions 贴在气泡右下角。再次选择或点击已选表情即可取消。表情按会话保存在本机，删除会话时清理，不进入模型上下文。
- 导航、排期等工具入口只显示 Lucide 图标。使用 Button 或 InputGroupButton 的 icon 尺寸，提供 aria-label 和 Tooltip。聊天右上角的 Agent 配置入口使用 36px 高的 secondary 胶囊按钮，左侧为 Settings2 图标，右侧为「Config」。Config 按钮在所有宽度下均不显示悬停气泡。聊天面板窄于 300px 时只显示图标，保留可访问名称。保存、取消、确认等操作保留明确的文字。
- 历史会话搜索框独占一行，使用 rounded-full 的 InputGroup、type="search" 的 InputGroupInput 和带 Search 图标的 InputGroupAddon。新建会话加号与「历史会话」标题同排右对齐。
- 会话标题默认占满整行，长标题单行截断。悬停、键盘聚焦或菜单打开时，标题右端渐隐并叠放省略号，行宽保持不变。无悬停能力的设备常显省略号。点击打开 DropdownMenu，菜单项统一用图标加文字。重命名使用 Dialog，删除使用 destructive 样式和 AlertDialog 二次确认，明确展示目标会话名。操作始终绑定所选行的 ID。
- 按 [Chat](https://ui.shadcn.com/docs/ai-elements/radix/chat) 和 [Prompt Input](https://ui.shadcn.com/docs/ai-elements/radix/prompt-input) 组合官方组件。搜索结果和候选入口用描边 ButtonGroup 并排放在输入框上方，图标旁显示短名称和当前会话数量，如「结果·3」「候选·1」。发送按钮使用 inline-end 的 InputGroupAddon。Enter 提交，Shift+Enter 换行，输入法组字时禁止提交。双方消息均渲染 Markdown，禁用原始 HTML 与远程图片。
- 会话岗位结果、候选和排期通过 Resizable 在聊天旁展开，允许拖动分隔条、关闭面板并继续输入。窄窗优先折叠历史会话，空间仍不足时上下分栏。会话工作区不使用模态弹窗或遮罩，单个岗位详情继续使用 Drawer。

## 操作菜单

- 历史会话的省略号菜单使用 `side="right"`，对齐触发按钮上沿，向右展开以避开下方会话。空间不足时由组件自动避让。
- 右键菜单和省略号操作菜单统一使用 [ActionMenuContent](frontend/components/action-menu.tsx)。右键入口使用 shadcn ContextMenu 和 ContextMenuTrigger，传入 `kind="context"`。点击入口使用 DropdownMenu 和 DropdownMenuTrigger，传入 `kind="dropdown"`。保留原生键盘操作、焦点管理和边缘避让。
- 以助手消息右键菜单为视觉基准。面板宽 240px，距视口边缘至少 8px，使用 rounded-2xl、p-2、主题色半透明背景、backdrop-blur-xl 和 shadow-xl。菜单项高 36px，使用 rounded-xl，左侧为 Lucide 图标，右侧为文字。所有样式由共享组件维护。
- 通过 `actions` 传入名称、图标和操作。删除等危险操作使用 `variant="destructive"`，需要确认时使用 AlertDialog。可选的 `header` 用于表情等专属内容，由组件添加分隔线。普通菜单省略顶部区域和分隔线。

## 顶部通知

- 应用只挂载一个 [Notifications](frontend/components/notifications.tsx)，基于 shadcn Sonner。复制、保存等短反馈调用 `toast.success`、`toast.error` 等方法。聊天页从头像下方居中弹出，随聊天分栏移动。其他页面从窗口顶部居中弹出。
- 通知使用主题色胶囊、圆形底衬的状态图标、简短文字和阴影。宽度随内容变化，长文本在面板内换行。默认显示 2.5 秒，不挤压布局。需要用户处理的错误和撤销操作保留在对应位置，使用 Alert。

## 组件选择

- 排版沿用 shadcn 的 [Typography](https://ui.shadcn.com/docs/components/typography) 层级。正文和标题共用本地 Geist，中文依次回退到苹方、微软雅黑、Noto Sans CJK SC 和系统字体。字重集中在 [assistant.css](frontend/assistant.css) 的主题中维护，正文用 `font-normal`（380），按钮和表头用 `font-medium`（460），页面标题和正文强调用 `font-semibold`（550）。系统字体按可用字重匹配。
- 以 [官方索引](https://ui.shadcn.com/llms.txt) 和 components.json 为准。先找 frontend/components/ui 已安装组件，再用 `npx shadcn@latest search @shadcn -q 关键词`、`npx shadcn@latest docs 组件名` 核对用法，按需 `npx shadcn@latest add 组件名`。官方 skill 通过 `npx skills add shadcn/ui --skill shadcn -a codex` 更新，提交 skills-lock.json。单数目录 .agents/skill 指向 .agents/skills。
- 使用 Radix Nova、Neutral 默认主题、Lucide 和本地 Geist。首次深色，明暗切换使用主题 token。保留官方 variants 和 size。业务层处理布局、间距、滚动与断点。设置窗口和设置分组分别使用 rounded-4xl 和 rounded-2xl。输入框遵循上面的焦点与圆角规范，其他组件沿用默认样式。禁止在业务层另写颜色、覆盖组件外观、拼 HTML 或手写同类控件。
- 消息使用 MessageScroller、Message、Bubble，流式文本沿用 AI Elements MessageResponse。输入使用 InputGroup，组合操作用 ButtonGroup，状态用 Badge，Avatar 配 Fallback。错误用 Alert，空态用 Empty，加载用 Skeleton 或 Spinner。
- 每轮工具调用用 AI Elements ChainOfThought 按顺序排列，步骤内使用 Trace 和 CodeBlock 展示状态、参数、结果与错误。Reasoning 仅展示模型流返回的推理内容，无内容时隐藏。推理与消息正文分离，仅在当前会话页面临时显示，不写入会话历史、工具记录或后续对话上下文。
- 处理步骤和推理摘要用状态图标、简短文字和右箭头，完成时用 CircleCheck，展开时箭头朝下。折叠摘要与下方回复气泡间距为 8px。
- 等待正文时，在推理和工具步骤下方的助手 Bubble 中显示三个依次明暗变化的圆点。收到首段非空正文后原位流式展示，出错或中断时移除占位。等待气泡不提供复制和表情操作，不进入历史记录。启用减少动态效果时圆点保持静止。
- Agent 工作时，输入框最右侧显示圆形「停止工作」按钮，使用实心方块图标，空输入时也可用。点击后中断本轮回复、取消待确认操作并停止调度后续工具。保留已生成的正文和输入草稿，恢复静态头像。停止不会撤销已提交的操作。
- 表单用 FieldGroup 和 Field。设置窗口用 Dialog 和纵向 Tabs，左侧为带图标的分类，右侧为独立滚动的 FieldGroup，标题和操作区固定。确认使用 AlertDialog。所有弹层提供标题，图标按钮提供可访问名称，保留键盘焦点和中文输入法处理。

## 验收

运行 `npm run typecheck` 和 `npm run build`。应用内浏览器检查桌面和窄窗、明暗主题、会话切换、逐行重命名与删除确认、Markdown 复制、分栏与配置、翻页、筛选、空态、抽屉关闭与未保存保护。交接明确模拟与原生验证的范围。
