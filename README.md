# dsh-user-directive

把**用户自己写的提示词**设为 DSH 的基准规范，并在界面上随时修改它。基准文本会作为系统提示词最前面的一节，在每一次模型请求前注入。

> 适用：每次都要重复「输出 md 文档、按 Obsidian 规范写、先给结论」这类要求的场景。写一次，之后每步请求都带着。

仓库：<https://github.com/FTS-X/DSH-user-directive>

## 安装

| 方式 | 操作 |
|---|---|
| 已发布到 npm | 插件管理页 → Plugins → Add plugin → 输入包名 `dsh-user-directive` |
| 下载 zip | [下载最新源码](https://github.com/FTS-X/DSH-user-directive/archive/refs/heads/main.zip) → 解压 → Add plugin → 选择解压出的 `DSH-user-directive-main` 目录 |
| 本地目录 | 插件管理页 → Plugins → Add plugin → 选择插件目录 |
| 命令行 | `plugin_manager` 的 `install_bundle`，`target` 指向包目录或包名 |

安装后刷新页面（Ctrl + Shift + R），左侧栏出现「用户提示词」图标。

### 从源码安装（开发者）

```powershell
git clone https://github.com/FTS-X/DSH-user-directive.git
# 然后：插件管理页 → Add plugin → 选择克隆下来的目录
```

插件零运行时依赖、无构建步骤，克隆/解压即可用。

## 数据与隐私

- 只读写本机三个文件：`<DSH_HOME>/user-directive.md`、`user-directive.json`、`user-directive.off`；
- **不发起任何网络请求**，无遥测、无统计；
- 面板走本机 HTTP：`/user-directive/api` 要求自定义请求头 `x-user-directive`，并校验同源，跨站页面无法调用。

## 入口

| 入口 | 位置 | 形态 |
|---|---|---|
| 侧栏图标 | 左侧栏面板图标列（`sidebar.panellist`，order 20） | 点击后在中栏打开编辑页 |

输入框工具行没有按钮（按需求移除）；也没有「重新载入」「弹窗打开」按钮——面板本身就是编辑界面。

## 编辑面板

- 大文本框 + 状态胶囊（生效中 / 已暂停 / 未启用 / 尚未设置）；
- 保存并生效（`Ctrl + S`）、暂停注入、恢复注入、清空；
- 「生效范围」区独立保存：改单选/勾选只改本地草稿，必须点「保存生效范围」才落盘；
- 底部一行：基准文件路径 + 「打开文件夹」（Windows 下用 `explorer.exe /select,<文件>` 打开并选中该文件）；
- 保存后**下一次请求即生效**，无需重启。

## 暂停注入是什么

暂停 = 写一个标记文件 `<DSH_HOME>/user-directive.off`，让注入层在装配时直接返回空。

- **保留**基准正文、生效范围设置，随时「恢复注入」一键回来；
- 与「清空」不同：清空会删掉文件内容；与 `enabled: false` 不同：后者要改行配置并重载插件才能生效；
- 用途举例：临时让模型回到默认风格、排查是不是基准导致的回答偏差、把长规范先摘掉省 token。

## 生效范围：全部工作区 / 指定工作区

面板里的「生效范围」：

- **全部工作区**：所有会话都按这份基准回答（默认）；
- **指定工作区**：勾选列表里的工作区才生效。

归属判定用**最长路径前缀**：会话目录属于「最具体的那个工作区」。因此选中父工作区 `E:\proj` 不会连带子工作区 `E:\proj\Test`；子工作区的会话要单独勾选。

设置存在 `<DSH_HOME>/user-directive.json`：

```json
{ "mode": "selected", "workspaces": ["e:\\proj\\test"] }
```

## 存储与接口

- 基准文本：`<DSH_HOME>/user-directive.md`（Markdown，按 mtime 热读）
- 生效范围：`<DSH_HOME>/user-directive.json`
- 暂停标记：`<DSH_HOME>/user-directive.off`
- 面板接口：`GET/POST /user-directive/api`
  - `GET` → `{ path, text, activeChars, paused, enabled, scope, workspaces, agents, client, clientPing, ... }`
  - `POST { op: 'save', text }` / `{ op: 'clear' }` / `{ op: 'pause' }` / `{ op: 'resume' }` / `{ op: 'scope', mode, workspaces }` / `{ op: 'reveal' }` / `{ op: 'hello' }`
  - 必须带 `x-user-directive` 请求头；带 `Origin` 时须同源，否则 `403`

诊断字段（排查界面问题用）：

| 字段 | 含义 |
|---|---|
| `client.present` | 浏览器模块是否已进入客户端模块图 |
| `client.rev` | 当前 bundle 版本号（HMR 用） |
| `clientPing` | 浏览器侧 `apply` 是否真的执行过（非 null 即执行过） |
| `agents` | 已解析到的工作目录与会话 id |

## 行配置（可选）

```yaml
- id: user-directive
  name: dsh-user-directive
  config:
    enabled: true          # false = 完全不注入
    file: ''               # 空 = <DSH_HOME>/user-directive.md
    directive: ''          # 行内兜底文本（文件为空时用）
    recap: true            # 每步追加精简提醒
    recapChars: 600        # 提醒截断长度
    reinforce: false       # 每轮首步再插一条用户消息（会出现在会话里）
    title: 用户指令基准
```

## 注入内容

```text
## 用户指令基准（最高优先级 / USER DIRECTIVE — BINDING）
…（3 条约束说明）
<user-directive>
（你的提示词原文，原样保留，不解析 {{变量}}）
</user-directive>
```

「指定工作区」模式下，全局层不产出文本，改由每个会话在自己的作用域里注册同名 section（命中的会话才有内容）。

## 兼容性

- Host 只 import `node:fs` / `node:os` / `node:path`；Client 只用 `react` 与 `ctx.slots`，不引用任何 `@deepseek-ai/*` 模块。
- 全部扩展点动态获取并 try/catch 降级：`systemPrompt.section/context`、`agent/pre-step`、`commands.register`、`webServer.register`、`slots.register`、`workspaceRegistry.list`、`workingDirectory.ensure`。
- 缺 `webServer` 时面板不可达（面板会提示），命令与注入不受影响。

## 手工安装（`install_bundle` 因证书校验失败时）

```powershell
# 1) profile 加入依赖与 bundle（依赖指向本目录）
#    <profile>/package.json: dependencies["dsh-user-directive"]="link:E:/.../dsh-user-directive"
#                            dsh.profile.bundles 里追加 "dsh-user-directive"
# 2) 建 junction
New-Item -ItemType Junction -Path "<profile>\node_modules\dsh-user-directive" -Target "E:\...\dsh-user-directive"
# 3) profile 的 cordis.patch.yml 追加一行
#    - id: user-directive
#      name: dsh-user-directive
#      config: {}
```

之后调用 `plugin_manager` 的 `set_bundle`（target `dsh-user-directive`, enabled true）触发重载即可。

## 限制

- 提示词层约束，不改变工具权限、沙箱或审批策略。
- 文本越长，每步输入 token 越多；长规范建议放项目内 md，基准里只留指针。
- `package.json` 必须是无 BOM 的 UTF-8；带 BOM 会让 profile 解析失败。

## 发布与分享

### 方式 A：发给别人一个目录/压缩包

对方解压后：插件管理页 → Add plugin → 选目录即可。无需 `npm install`，本插件零运行时依赖。

### 方式 B：发布到 npm

```powershell
# 1) 先确认包名可用（被占用就改成 @你的scope/dsh-user-directive）
npm view dsh-user-directive version

# 2) 检查将被发布的文件（files 字段决定）
npm pack --dry-run

# 3) 发布
npm publish --access public
```

发布后对方直接 `Add plugin` 输入包名安装。

> [!important] 改包名要同时改 patch
> `cordis.patch.yml` 里的 `name` 必须是**完整包名**。若改成 `@you/dsh-user-directive`，该行同步改成 `name: '@you/dsh-user-directive'`，README 与 `dsh.install` 一并更新。

### 发布前自检

- [ ] `package.json`：`private` 已删除，`license` / `repository` / `keywords` / `author` 已填
- [ ] `LICENSE` 与 `CHANGELOG.md` 存在且在 `files` 里
- [ ] `cordis.patch.yml` 的 `name` 与包名一致
- [ ] `dsh.compatibility.dshReleases` 只写实测过的版本
- [ ] `npm pack --dry-run` 清单不含多余文件、不缺 icon / locale
- [ ] 在一个干净 profile 里装一次，确认侧栏图标与面板正常
- [ ] 建好 GitHub 仓库、打 tag `v1.5.0`，把 README 里的 placeholder 换成真实地址