# Changelog

本插件遵循语义化版本；`MAJOR.MINOR.PATCH`。

## 1.5.1

- 修复冷启动（重启 DSH 后）面板接口 404：`registerApi` 在 `webServer` 尚未就绪时不再直接放弃，改为挂到 `ctx.inject(['webServer'])` 等它出现；`commands`、`agents` 同理
- 路由注册改为幂等，热重载不会重复注册

## 1.5.0

- 移除「弹窗打开」按钮与整个 `shell.overlay` 浮层（面板本身即可编辑）
- 移除「重新载入」按钮
- 修复「打开文件夹」不弹窗：改用 `detached` 启动且 `windowsHide: false`（旧参数会把 explorer 窗口一起隐藏）
- 新增 `lastReveal` 诊断字段（命令 / 参数 / pid / 错误）

## 1.4.0

- 移除输入框工具行的入口按钮，只保留左侧栏图标
- 修复主按钮悬停时白底白字（`.udx-btn:hover` 覆盖了主按钮背景）
- 「生效范围」改为草稿 + 独立「保存生效范围」按钮
- 底部新增「打开文件夹」按钮（Windows 下 `explorer.exe /select,<文件>`）

## 1.3.0

- 工作区归属改为**最长路径前缀**判定，父工作区不再吞掉子工作区
- 新增 `conversation.input.left` 按钮与浮层（1.4.0 起移除该按钮，1.5.0 起移除浮层）
- 新增浏览器侧存活探针 `clientPing`

## 1.2.0

- 新增生效范围：全部工作区 / 指定工作区，设置持久化到 `user-directive.json`

## 1.1.0

- 新增左侧栏入口（`sidebar.panellist`）与编辑面板（`main`）
- 新增 `GET/POST /user-directive/api`（同源 + 自定义请求头校验）

## 1.0.0

- 首个可用版本：`systemPrompt.section` 注入基准、`systemPrompt.context` 每步复述、可选 `agent/pre-step` 强化
- `/directive` 斜杠命令：查看 / 设置 / 暂停 / 恢复 / 清空
- 基准正文按 mtime 热读，保存后无需重启