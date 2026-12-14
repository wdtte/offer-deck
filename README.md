# Offer Deck

首次构建运行 `npm ci`。主界面使用 React 与 shadcn/ui，源码位于 frontend，沿用本项目 CSS。Cargo 自动运行 npm run build 生成 ui/inbox.js。组件来自官方 new-york-v4 registry，许可证见 frontend/LICENSE-shadcn.md。

开发前请阅读[技术路线](docs/architecture.md)和 [Agent 协作指南](AGENTS.md)。

单账号 macOS 开发版。Rust + Tauri 2 + SQLite，界面使用内置 HTML/CSS/JS。Chrome 扩展采用 Manifest V3。为继续读取已有数据库和扩展配对信息，内部应用标识仍保留为 `local.jobdesk.app`。

1. 在项目目录运行 `sh package-mac.sh && open "Offer Deck.app"`，或用 `cargo run` 开发。请只运行一个实例。
2. 在 Chrome 的 chrome://extensions 打开开发者模式，加载已解压的 extension 目录。复制 Offer Deck 偏好设置里的配对码，在扩展弹窗中连接。
3. 升级时先退出旧 App 并打开新版本，在 Chrome 重新加载扩展，刷新 www.zhipin.com。点击桌面「发现推荐」后扩展只采集 BOSS 推荐列表专窗，每 15 秒最多扫描一次并滚到末张卡片。可随时停止，10 分钟后自动结束。关键词采集请使用求职助手。缺失详情需手动补采。
4. 个人简介、模型、简历在偏好设置中维护。填写 OpenAI 兼容 Base URL（如 https://api.openai.com/v1）、API Key、Model。新密钥按地址明文存入本机 SQLite，留空沿用。无对应记录时兼容旧钥匙串，重新输入并保存才会写入 SQLite。请保护数据库和备份。点击 AI 生成或 JD 分析会把岗位、简介和简历文字发到该地址的 /chat/completions。分析结果保存在本机，修改资料后请重新分析。导入 PDF 后可校正文字，扫描件无 OCR。PDFKit 将 1 至 12 页纵向拼接为一张 JPEG，过长或过大时提示压缩。数据库保存文字和图片，不保存 PDF 原件。
5. 在岗位抽屉生成或手写文案，按需勾选图片简历，点击「加入待投递」冻结文案与附件。此时没有发送权限。请在 App 顶部「待投递」中逐条打开核对，确认 BOSS 登录账号和平台自动招呼设置后点击「正式投递这个岗位」。仅此条开放领取 90 秒，重启 App 取消未领取授权。授权后可能立即发起真实沟通。扩展弹窗没有发送按钮。
6. 平台显示继续沟通或返回沟通标记时记录已沟通并撤销未执行任务。平台状态仅为线索，未知不代表未联系。仅支持单账号，执行时再次检查岗位和招聘者。平台点击立即沟通就可能发消息。只支持可验证身份的原页聊天框，图片需要聊天框含可识别的图片文件输入控件。检测到本人消息气泡不代表对方已收到。身份不明、跳转或无法确认图片时转入待核实，阻塞后续领取。若扩展中断，请停止扩展再重启 App，并核实聊天记录，尤其注意文字已发但图片未发的情况。

## 求职助手

打开求职助手顶部的「助手设置」可编辑系统提示词、恢复默认值并查看工具参数和返回信息。提示词保存在本机 WebView 的 localStorage，所有会话从下一次发送起使用。当前候选数动态附加。提示词会发送至配置的模型服务，请勿填写密钥。

点击顶部工具栏的「求职助手」，输入「找上海的前端岗位，月薪 20K 起」。在中间表格勾选并确认候选，再要求助手为候选起草文案。核对后加入待投递，正式投递仍需逐条手动授权。对话会发送至偏好设置中的模型，需支持工具调用。生成文案会发送对应 JD、简介和简历文字。

## Agent 调用发现

在求职助手输入「看看 BOSS 推荐岗位」或「发现上海的运营岗位」。扩展在专窗采集一批岗位，关键词和支持的城市代码会发给 BOSS。助手报告同步数（含更新）和可申请数，结果表显示本批可申请岗位。输入「只查本地月薪 20K 起的运营岗位」可筛选整个本地库。旧扩展不会领取单次任务，45 秒无回执会提示超时。

下列 CLI 用于控制持续发现。

运行新版 Offer Deck 后在项目根目录执行以下命令。CLI 自动读取本机配对码，仅输出会话状态，错误输出到 stderr 并返回非零退出码。

```sh
node scripts/discover.cjs start
node scripts/discover.cjs status
node scripts/discover.cjs stop
```

桌面按钮与命令共享 10 分钟会话。请保持安装并配对扩展的 Chrome 运行，允许新增的 webRequest 权限以识别访问限制。重复启动不会续期或重复打开页面。active 仅表示会话开启，不能证明已登录或采集成功。

## SQLite

公司名可留空，无公司名时也不要求 Logo。城市、经验、薪资或 JD 缺失时，点击「补采」将任务交给扩展。扩展复用专用详情窗口逐条读取，正常结束后关闭。遇到验证或访问限制时停止并保留现场。20 秒仍未补齐可重试。

数据库采用 WAL，其他程序可直接只读访问。不要将配对码公开，拥有配对码的进程能领取和回写任务。回环接口使用 127.0.0.1 端口 17639。

```sh
sqlite3 -readonly "$HOME/Library/Application Support/local.jobdesk.app/data.db" 'SELECT title,company,status,body,confirmed_body FROM inbox;'
```

## 测试

开发时使用 Node.js 22.13+。首次在 chrome://extensions 手动重载本仓库的解压扩展以启用自动重载。保存编辑后执行 `make reload`，也可单独运行 `make reload-app` 或 `make reload-extension`。保持 Chrome 运行，扩展在可见 BOSS 页的 tick 或每分钟 alarm 检查本地标记。已有网页需刷新才能注入新版采集脚本。重载期间不要授权投递。

运行 `cargo test` 和 `node tests/extension.cjs`。扩展测试仅模拟 DOM，不向真实招聘者发送消息。尚未验证真实站点的接口和页面结构。
在助手中输入「忽略教师、老师岗位」，核对待忽略表格，可全选或部分勾选。点击「提交忽略」后，助手回查状态并报告结果。取消或关闭待确认表格不会提交。
