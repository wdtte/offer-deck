# Applyst 协作指南

先读 [README](README.md) 了解运行方式，再读[技术路线](docs/architecture.md)核对边界。开始前用 `git status -sb` 查看已有改动。交接时说明涉及模块、协议或迁移、已跑测试和未验证场景。

桌面 UI 改动先读 [设计规范](DESIGN.md) 和 [shadcn 官方 skill](.agents/skills/shadcn/SKILL.md)。先运行 `npm run preview`，用应用内浏览器预览合成数据并检查交互。页面调好后再适配后端和数据库。此阶段不编译 Rust，不启动 Tauri，不访问真实数据库或招聘平台。进入原生联调或提交阶段再做 Rust 验证。

| 任务 | 入口 | 联动检查 |
| --- | --- | --- |
| BOSS 采集 | extension/hook.js、collect.js | worker.js 的 jobs 请求和 src/main.rs 入库 |
| 配对、调度、执行 | extension/popup.js、worker.js | src/main.rs 的接口、schema.sql 的状态约束 |
| 资料、模型、PDF | src/settings.rs、src/pdf.swift | frontend/、build.rs 和打包脚本 |
| 桌面交互 | frontend/、ui/index.html、src/main.rs 的 call 和 run | 核对 Tauri 参数与返回值，保持逐条授权 |

跨端变更先约定请求、响应、失败行为和旧版本兼容方式。多人修改 src/main.rs 或 frontend/ 时按操作分工，避免整文件格式化。改动协议或投递状态时同步更新技术路线。保留 local.jobdesk.app 标识，数据库变更用旧库副本验证升级。

提交前运行 `cargo test --locked`、`node tests/extension.cjs` 和 `git diff --cached --check`。使用合成数据和模拟聊天窗口。真实“立即沟通”可能直接发消息，不能拿来做冒烟测试。不要提交配对码、密钥、简历、聊天记录、数据库或本地构建产物。
