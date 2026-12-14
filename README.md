# JobDesk

单账号 macOS 开发版。Rust + Tauri 2 + SQLite，界面使用内置 HTML/CSS/JS。Chrome 扩展采用 Manifest V3。

1. 在项目目录运行 `sh package-mac.sh && open JobDesk.app`，或用 `cargo run` 开发。请只运行一个实例。
2. 在 Chrome 的 chrome://extensions 打开开发者模式，加载已解压的 extension 目录。复制 JobDesk 偏好设置里的配对码，在扩展弹窗中连接。
3. 刷新 www.zhipin.com 的职位列表，打开详情补充 JD。连接后浏览即采集，App 离线时扩展暂存，恢复后每分钟重试。卸载扩展会丢失尚未同步的数据。
4. 在收件箱点击岗位，右侧编辑文案。保存仅存草稿，确认投递会冻结文案并排队。缺少招聘者标识时禁止排队。
5. 仅在确定要真实发起沟通时启动扩展队列。请先自行核对登录账号、关闭平台自动招呼，全程不要切换账号。点击立即沟通本身可能产生平台消息。当前仅支持原页可校验招聘者标识的聊天框，页面跳转、缺少标识等情况可能进入待核实。本人消息气泡只代表网页显示，不能证明 HR 收到。待核实会阻塞后续任务。请先查看网页聊天记录再处理。若扩展中断导致投递中状态卡住，请先停止扩展并重启 App 转入待核实。
6. AI 可选。先在偏好设置填写个人简介。退出 App 后在已设置 OPENAI_API_KEY 的终端运行 `./JobDesk.app/Contents/MacOS/JobDesk`。可通过 OPENAI_BASE_URL（含 /v1）和 OPENAI_MODEL 指定兼容 Chat Completions 的服务。默认使用 OpenAI gpt-4.1-mini。仅点击生成时向模型发送简介、岗位名称、公司和 JD。草稿需手动保存。个人简介保存在本地 WebView 存储。

## SQLite

数据库采用 WAL，其他程序可直接只读访问。不要将配对码公开，拥有配对码的进程能领取和回写任务。回环接口使用 127.0.0.1 端口 17639。

```sh
sqlite3 -readonly "$HOME/Library/Application Support/local.jobdesk.app/data.db" 'SELECT title,company,status,body,confirmed_body FROM inbox;'
```

## 测试

运行 `cargo test` 和 `node tests/extension.cjs`。扩展测试仅模拟 DOM，不向真实招聘者发送消息。尚未验证真实站点的接口和页面结构。
