# Offer Deck

开发前请阅读[技术路线](docs/architecture.md)和 [Agent 协作指南](AGENTS.md)。

单账号 macOS 开发版。Rust + Tauri 2 + SQLite，界面使用内置 HTML/CSS/JS。Chrome 扩展采用 Manifest V3。为继续读取已有数据库和扩展配对信息，内部应用标识仍保留为 `local.jobdesk.app`。

1. 在项目目录运行 `sh package-mac.sh && open "Offer Deck.app"`，或用 `cargo run` 开发。请只运行一个实例。
2. 在 Chrome 的 chrome://extensions 打开开发者模式，加载已解压的 extension 目录。复制 Offer Deck 偏好设置里的配对码，在扩展弹窗中连接。
3. 升级时先退出旧 App 并打开新版本，在 Chrome 重新加载扩展，刷新 www.zhipin.com。浏览职位时扩展采集列表，并在页面可见时每隔至少 12 秒读取一条缺失详情，优先补全 JD。每条自动尝试间隔 24 小时。若网站需要登录、验证或动态加载，请直接打开原岗位，扩展也会从页面和接口采集。App 离线时扩展暂存新岗位。
4. 个人简介、模型、简历在偏好设置中维护。填写 OpenAI 兼容 Base URL（如 https://api.openai.com/v1）、API Key、Model。密钥按地址存入 macOS 钥匙串，留空沿用。点击 AI 生成或 JD 分析会把岗位、简介和简历文字发到该地址的 /chat/completions。分析结果保存在本机，修改资料后请重新分析。导入 PDF 后可校正文字，扫描件无 OCR。PDFKit 将 1 至 12 页纵向拼接为一张 JPEG，过长或过大时提示压缩。数据库保存文字和图片，不保存 PDF 原件。
5. 在岗位抽屉生成或手写文案，按需勾选图片简历，点击「加入待投递」冻结文案与附件。此时没有发送权限。请在 App 顶部「待投递」中逐条打开核对，确认 BOSS 登录账号和平台自动招呼设置后点击「正式投递这个岗位」。仅此条开放领取 90 秒，重启 App 取消未领取授权。授权后可能立即发起真实沟通。扩展弹窗没有发送按钮。
6. 平台显示继续沟通或返回沟通标记时记录已沟通并撤销未执行任务。平台状态仅为线索，未知不代表未联系。仅支持单账号，执行时再次检查岗位和招聘者。平台点击立即沟通就可能发消息。只支持可验证身份的原页聊天框，图片需要聊天框含可识别的图片文件输入控件。检测到本人消息气泡不代表对方已收到。身份不明、跳转或无法确认图片时转入待核实，阻塞后续领取。若扩展中断，请停止扩展再重启 App，并核实聊天记录，尤其注意文字已发但图片未发的情况。

## SQLite

数据库采用 WAL，其他程序可直接只读访问。不要将配对码公开，拥有配对码的进程能领取和回写任务。回环接口使用 127.0.0.1 端口 17639。

```sh
sqlite3 -readonly "$HOME/Library/Application Support/local.jobdesk.app/data.db" 'SELECT title,company,status,body,confirmed_body FROM inbox;'
```

## 测试

运行 `cargo test` 和 `node tests/extension.cjs`。扩展测试仅模拟 DOM，不向真实招聘者发送消息。尚未验证真实站点的接口和页面结构。
