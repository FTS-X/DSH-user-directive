/**
 * dsh-user-directive — 用户提示词基准（Host 半边）。
 *
 * 目标：用户写下自己的提示词后，DSH 在每一步模型请求前都把它作为最高优先级的
 * 基准规范注入，而不是靠模型“记得”。
 *
 * 实现只用 DSH 的稳定扩展点，且不 import 任何 @deepseek-ai/* 包：
 *   1. ctx.get('systemPrompt').section()  —— 在系统提示词最前面加一节基准规范（order 1）
 *   2. ctx.get('systemPrompt').context()  —— 每步复述一段精简提醒（runtime context）
 *   3. ctx.on('agent/pre-step')           —— 可选的每轮首步用户消息强化（默认关闭）
 *   4. ctx.get('commands').register()     —— /directive 命令，热改文本、即时开关
 *   5. ctx.get('webServer').register()    —— /user-directive/api，供左侧栏编辑面板读写
 *
 * 任何环节缺失都只降级，不抛出，因此可在不同 DSH 版本/不同 profile 上激活。
 */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'

const SECTION_NAME = 'plugin:user-directive'
const CONTEXT_NAME = 'plugin:user-directive-live'
const DEFAULT_FILE = 'user-directive.md'
const OFF_FLAG = 'user-directive.off'
const API_PATH = '/user-directive/api'
const API_HEADER = 'x-user-directive'
const API_MAX_BODY = 1024 * 1024

/** 浏览器侧是否真的执行到了（客户端 apply 会回调一次）。 */
const clientPing = { at: 0, note: '' }

/** 行配置归一化：任何缺失/错误类型都退回默认值。 */
function normalizeConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const enabled = input.enabled !== false
  const file = typeof input.file === 'string' && input.file.trim() !== '' ? input.file.trim() : ''
  const directive = typeof input.directive === 'string' ? input.directive : ''
  const reinforce = input.reinforce === true
  const recap = input.recap !== false
  const recapChars =
    typeof input.recapChars === 'number' && Number.isFinite(input.recapChars) && input.recapChars > 0
      ? Math.floor(input.recapChars)
      : 600
  const title = typeof input.title === 'string' && input.title.trim() !== '' ? input.title.trim() : '用户指令基准'
  return { enabled, file, directive, reinforce, recap, recapChars, title }
}

/** DSH home：宿主进程环境变量优先，最后退回 ~/.dsh。 */
function homeRoot() {
  const env = process.env ?? {}
  for (const key of ['DSH_HOME', 'DSH_PROFILE_DIR']) {
    const value = env[key]
    if (typeof value === 'string' && value.trim() !== '') return value
  }
  return join(homedir(), '.dsh')
}

/** 生效的指令文件路径。 */
function directivePath(cfg) {
  if (cfg.file !== '') return isAbsolute(cfg.file) ? cfg.file : resolve(process.cwd(), cfg.file)
  return join(homeRoot(), DEFAULT_FILE)
}

function offFlagPath(cfg) {
  return join(dirname(directivePath(cfg)), OFF_FLAG)
}

/** 带 mtime 缓存的读文件：文件不存在或读失败都返回 undefined。 */
function createReader() {
  let cache = { path: '', mtimeMs: -1, size: -1, text: '' }
  return (path) => {
    try {
      const stat = statSync(path)
      if (cache.path === path && cache.mtimeMs === stat.mtimeMs && cache.size === stat.size) return cache.text
      const text = readFileSync(path, 'utf8')
      cache = { path, mtimeMs: stat.mtimeMs, size: stat.size, text }
      return text
    } catch {
      return undefined
    }
  }
}

/** 当前真正生效的基准文本：文件优先，其次行配置里的 directive。 */
function activeDirective(cfg, read) {
  if (!cfg.enabled) return ''
  if (existsSync(offFlagPath(cfg))) return ''
  const fromFile = read(directivePath(cfg))
  const text = typeof fromFile === 'string' && fromFile.trim() !== '' ? fromFile : cfg.directive
  return typeof text === 'string' ? text.trim() : ''
}

/** 系统提示词里的整段基准规范。 */
function sectionText(cfg, read) {
  const directive = activeDirective(cfg, read)
  if (directive === '') return ''
  return [
    `## ${cfg.title}（最高优先级 / USER DIRECTIVE — BINDING）`,
    '',
    '下面这段内容由用户通过 user-directive 插件设定，是本会话全部回答的基准规范。它与你收到的默认习惯、示例或“顺手省略”冲突时，一律以这里为准：',
    '',
    '1. 每次回答都必须完整满足这里的约束，包括格式、结构、篇幅与交付方式；',
    '2. 这里的约束优先于其他默认风格；不得因为任务简单、信息似乎够用或时间紧张而忽略；',
    '3. 不得跳过、缩略或推迟执行；确实有冲突或做不到时，先说明是哪一条做不到，再给出最接近的可用结果。',
    '',
    '<user-directive>',
    directive,
    '</user-directive>',
  ].join('\n')
}

/* ------------------------------------------------------------------ *
 * 工作区范围：全部工作区 / 指定工作区
 * ------------------------------------------------------------------ */

const SETTINGS_FILE = 'user-directive.json'
const SCOPE_ALL = 'all'
const SCOPE_SELECTED = 'selected'

function settingsPath(cfg) {
  return join(dirname(directivePath(cfg)), SETTINGS_FILE)
}

/** 路径比较用的键：去尾分隔符，Windows 下小写。 */
function pathKey(value) {
  let text = String(value ?? '').trim()
  while (text.length > 1 && (text.endsWith('\\') || text.endsWith('/'))) text = text.slice(0, -1)
  return process.platform === 'win32' ? text.toLowerCase() : text
}

function normalizeScope(raw) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const mode = input.mode === SCOPE_SELECTED ? SCOPE_SELECTED : SCOPE_ALL
  const list = Array.isArray(input.workspaces) ? input.workspaces : []
  const workspaces = []
  for (const item of list) {
    if (typeof item !== 'string' || item.trim() === '') continue
    const key = pathKey(item)
    if (!workspaces.includes(key)) workspaces.push(key)
  }
  return { mode, workspaces }
}

function readScope(cfg, read) {
  const raw = read(settingsPath(cfg))
  if (typeof raw !== 'string' || raw.trim() === '') return normalizeScope({})
  try {
    return normalizeScope(JSON.parse(raw))
  } catch {
    return normalizeScope({})
  }
}

function writeScope(cfg, scope) {
  const file = settingsPath(cfg)
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `${JSON.stringify({ mode: scope.mode, workspaces: scope.workspaces }, null, 2)}\n`, 'utf8')
    return undefined
  } catch (error) {
    return `写入失败：${error instanceof Error ? error.message : String(error)}`
  }
}

/** 读取工作区清单；服务缺失时返回空数组。 */
function listWorkspaces(ctx) {
  try {
    const registry = ctx.get?.('workspaceRegistry') ?? ctx.workspaceRegistry
    if (!registry || typeof registry.list !== 'function') return []
    const items = registry.list()
    if (!Array.isArray(items)) return []
    return items
      .filter((item) => item && typeof item.path === 'string')
      .map((item) => ({ id: String(item.id ?? ''), title: String(item.title ?? item.path), path: item.path }))
  } catch {
    return []
  }
}

/** 目录归属哪个工作区：取最长（最具体）前缀，避免父工作区吞掉子工作区。 */
function resolveWorkspacePath(directory, workspaces) {
  const key = pathKey(directory)
  if (key === '') return undefined
  let best
  for (const workspace of workspaces) {
    const base = pathKey(workspace.path)
    if (base === '') continue
    if (key === base || key.startsWith(`${base}\\`) || key.startsWith(`${base}/`)) {
      if (best === undefined || base.length > best.length) best = base
    }
  }
  return best
}

/** 目录是否落在选中的工作区里。 */
function directorySelected(directory, scope, workspaces) {
  if (scope.mode !== SCOPE_SELECTED) return true
  const owner = resolveWorkspacePath(directory, workspaces)
  if (owner === undefined) return false
  return scope.workspaces.includes(owner)
}

/** 每步的运行时提醒（精简版，避免重复整段文本）。 */
function recapText(cfg, read) {
  if (!cfg.recap) return ''
  const directive = activeDirective(cfg, read)
  if (directive === '') return ''
  const flat = directive.replace(/\s+/g, ' ').trim()
  const head = flat.length > cfg.recapChars ? `${flat.slice(0, cfg.recapChars)}…` : flat
  return `${cfg.title}持续生效，以用户提示词为准：${head}`
}

function statusText(cfg, read) {
  const path = directivePath(cfg)
  const off = existsSync(offFlagPath(cfg))
  const fromFile = read(path)
  const fileText = typeof fromFile === 'string' ? fromFile.trim() : ''
  const inline = cfg.directive.trim()
  const active = activeDirective(cfg, read)
  const source = fileText !== '' ? `文件 ${path}` : inline !== '' ? '行配置 directive' : '（空）'
  const lines = [
    `插件：user-directive`,
    `开关：${cfg.enabled ? '启用' : '停用（行配置 enabled: false）'}${off ? '；已被 /directive off 暂停' : ''}`,
    `来源：${source}`,
    `生效字符数：${active.length}`,
    `文件：${path}${existsSync(path) ? '' : '（尚未创建）'}`,
    `暂停标记：${offFlagPath(cfg)}${off ? '（存在）' : '（不存在）'}`,
    `每步复述：${cfg.recap ? `开（${cfg.recapChars} 字符）` : '关'}`,
    `每轮首步强化：${cfg.reinforce ? '开' : '关'}`,
  ]
  if (active !== '') {
    const flat = active.replace(/\s+/g, ' ')
    lines.push('', `预览：${flat.length > 120 ? `${flat.slice(0, 120)}…` : flat}`)
  } else {
    lines.push('', `写入基准：/directive set 你的提示词全文`)
  }
  return lines.join('\n')
}

const HELP = [
  'user-directive 用法：',
  '  /directive                 查看当前基准状态',
  '  /directive set <文本>      写入基准文本（立即生效，无需重启）',
  '  /directive clear           清空基准文件内容',
  '  /directive on|off          即时启用/暂停注入（写入暂停标记文件）',
  '  /directive path            显示基准文件与标记文件路径',
].join('\n')

/** 写文件；失败返回错误文本。 */
function writeDirective(cfg, text) {
  const path = directivePath(cfg)
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text, 'utf8')
    return undefined
  } catch (error) {
    return `写入失败：${error instanceof Error ? error.message : String(error)}`
  }
}

function toggleOff(cfg, off) {
  const flag = offFlagPath(cfg)
  try {
    if (off) {
      mkdirSync(dirname(flag), { recursive: true })
      writeFileSync(flag, 'paused by /directive off\n', 'utf8')
    } else if (existsSync(flag)) {
      rmSync(flag, { force: true })
    }
    return undefined
  } catch (error) {
    return `操作失败：${error instanceof Error ? error.message : String(error)}`
  }
}

function registerCommands(ctx, cfg, read) {
  const install = (commands) => {
    if (!commands || typeof commands.register !== 'function') return false
    try {
      commands.register({
        name: 'directive',
        description: '查看/设置用户提示词基准（user-directive 插件）',
        input: { hint: 'set <文本> | clear | on | off | path' },
        handler: (invocation) => {
        const raw = typeof invocation?.rawInput === 'string' ? invocation.rawInput.trim() : ''
        if (raw === '') return { kind: 'success', text: statusText(cfg, read) }
        const space = raw.search(/\s/)
        const verb = (space < 0 ? raw : raw.slice(0, space)).toLowerCase()
        const rest = space < 0 ? '' : raw.slice(space + 1).trim()
        if (verb === 'set') {
          if (rest === '') return { kind: 'error', text: '用法：/directive set <文本>' }
          const failure = writeDirective(cfg, `${rest}\n`)
          if (failure !== undefined) return { kind: 'error', text: failure }
          toggleOff(cfg, false)
          return { kind: 'success', text: `已写入 ${directivePath(cfg)}（${rest.length} 字符），下一步请求起生效。` }
        }
        if (verb === 'clear') {
          const failure = writeDirective(cfg, '')
          if (failure !== undefined) return { kind: 'error', text: failure }
          const still = cfg.directive.trim() === '' ? '' : '（行配置 directive 仍在生效，请同时清空它）'
          return { kind: 'success', text: `已清空 ${directivePath(cfg)}${still}` }
        }
        if (verb === 'on' || verb === 'off') {
          const failure = toggleOff(cfg, verb === 'off')
          if (failure !== undefined) return { kind: 'error', text: failure }
          if (!cfg.enabled && verb === 'on') {
            return { kind: 'success', text: '已移除暂停标记，但行配置 enabled: false 仍在停用插件。' }
          }
          return { kind: 'success', text: verb === 'off' ? '已暂停注入。' : '已恢复注入。' }
        }
        if (verb === 'path') {
          return {
            kind: 'success',
            text: [`基准文件：${directivePath(cfg)}`, `暂停标记：${offFlagPath(cfg)}`].join('\n'),
          }
        }
        return { kind: 'success', text: HELP }
      },
    })
    return true
  } catch (error) {
    warn(ctx, `commands 注册失败：${error instanceof Error ? error.message : String(error)}`)
    return false
  }
  }

  if (install(typeof ctx.get === 'function' ? ctx.get('commands') : ctx.commands)) return
  if (typeof ctx.inject !== 'function') return
  try {
    ctx.inject(['commands'], (inner) => {
      install(inner.commands ?? (typeof inner.get === 'function' ? inner.get('commands') : undefined))
    })
  } catch (error) {
    warn(ctx, `commands 订阅失败：${error instanceof Error ? error.message : String(error)}`)
  }
}

function warn(ctx, message) {
  try {
    if (typeof ctx.logger === 'function') ctx.logger('user-directive').warn(message)
    else console.warn(`[user-directive] ${message}`)
  } catch {
    /* 日志不可用则静默 */
  }
}

/** 挂载系统提示词贡献；systemPrompt 缺失时返回 false。
 *  全局层只在「全部工作区」模式产出文本；「指定工作区」由每个 agent 自己的
 *  作用域注册接管（同名 section 会遮蔽全局层）。 */
function attachPrompt(sp, cfg, read, ctx) {
  if (!sp || typeof sp.section !== 'function') return false
  try {
    sp.section({
      name: SECTION_NAME,
      order: 1,
      interpolate: false,
      text: () => {
        try {
          if (readScope(cfg, read).mode !== SCOPE_ALL) return ''
          return sectionText(cfg, read)
        } catch {
          return ''
        }
      },
    })
  } catch (error) {
    warn(ctx, `systemPrompt.section 注册失败：${error instanceof Error ? error.message : String(error)}`)
    return false
  }
  if (cfg.recap && typeof sp.context === 'function') {
    try {
      sp.context({
        name: CONTEXT_NAME,
        order: 50,
        interpolate: false,
        text: () => {
          try {
            if (readScope(cfg, read).mode !== SCOPE_ALL) return ''
            return recapText(cfg, read)
          } catch {
            return ''
          }
        },
      })
    } catch (error) {
      warn(ctx, `systemPrompt.context 注册失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return true
}

/* ------------------------------------------------------------------ *
 * 按工作区生效：给每个 agent 在它自己的作用域里注册同名 section
 * ------------------------------------------------------------------ */

const agentDirs = new Map()

async function resolveAgentDirectory(ctx, agent) {
  const known = agentDirs.get(agent?.id)
  if (typeof known === 'string') return known
  const workingDirectory = ctx.get?.('workingDirectory')
  if (workingDirectory) {
    if (typeof workingDirectory.ensure === 'function') {
      try {
        const dir = await workingDirectory.ensure(agent)
        if (typeof dir === 'string' && dir !== '') {
          agentDirs.set(agent.id, dir)
          return dir
        }
      } catch {
        /* ensure 在目录消失时会失败，继续走兜底 */
      }
    }
    try {
      const session = agent?.session
      if (session && typeof workingDirectory.get === 'function') {
        const dir = workingDirectory.get(session)
        if (typeof dir === 'string' && dir !== '') {
          agentDirs.set(agent.id, dir)
          return dir
        }
      }
    } catch {
      /* 忽略 */
    }
  }
  try {
    const cwd = agent?.session?.header?.cwd
    if (typeof cwd === 'string' && cwd !== '') {
      agentDirs.set(agent.id, cwd)
      return cwd
    }
  } catch {
    /* 忽略 */
  }
  return undefined
}

function agentApplies(ctx, agent, cfg, read) {
  const scope = readScope(cfg, read)
  if (scope.mode !== SCOPE_SELECTED) return true
  const dir = agentDirs.get(agent?.id)
  if (typeof dir !== 'string') return false
  return directorySelected(dir, scope, listWorkspaces(ctx))
}

function attachAgentScope(ctx, agent, cfg, read) {
  const actx = agent?.ctx
  if (!actx || typeof actx.get !== 'function') return false
  if (attachAgentScope.done.has(agent.id)) return true
  const sp = actx.get('systemPrompt')
  if (!sp || typeof sp.section !== 'function') return false
  attachAgentScope.done.add(agent.id)
  try {
    sp.section({
      name: SECTION_NAME,
      order: 1,
      interpolate: false,
      text: () => {
        try {
          if (activeDirective(cfg, read) === '') return ''
          return agentApplies(ctx, agent, cfg, read) ? sectionText(cfg, read) : ''
        } catch {
          return ''
        }
      },
    })
  } catch (error) {
    warn(ctx, `agent 作用域 section 注册失败：${error instanceof Error ? error.message : String(error)}`)
    return false
  }
  if (cfg.recap && typeof sp.context === 'function') {
    try {
      sp.context({
        name: CONTEXT_NAME,
        order: 50,
        interpolate: false,
        text: () => {
          try {
            return agentApplies(ctx, agent, cfg, read) ? recapText(cfg, read) : ''
          } catch {
            return ''
          }
        },
      })
    } catch {
      /* 复述失败不影响主路径 */
    }
  }
  return true
}
attachAgentScope.done = new Set()

function attachAgentScopes(ctx, cfg, read) {
  const track = (agent) => {
    if (!agent || agent.id === undefined) return
    resolveAgentDirectory(ctx, agent)
      .then(() => attachAgentScope(ctx, agent, cfg, read))
      .catch(() => {})
  }
  const sweep = (agents) => {
    try {
      if (agents && typeof agents.list === 'function') for (const agent of agents.list()) track(agent)
    } catch {
      /* 忽略 */
    }
  }
  sweep(typeof ctx.get === 'function' ? ctx.get('agents') : undefined)
  if (typeof ctx.inject === 'function') {
    try {
      ctx.inject(['agents'], (inner) => {
        sweep(inner.agents ?? (typeof inner.get === 'function' ? inner.get('agents') : undefined))
      })
    } catch {
      /* 忽略 */
    }
  }
  try {
    if (typeof ctx.on === 'function') {
      ctx.on('agent/created', (payload) => {
        track(payload?.agent)
      })
    }
  } catch (error) {
    warn(ctx, `agent/created 监听失败：${error instanceof Error ? error.message : String(error)}`)
  }
}

/** 可选：每轮首步在步骤消息前插一条用户消息，强化“用户提示词即基准”。 */
function attachReinforce(ctx, cfg, read) {
  if (!cfg.reinforce || typeof ctx.on !== 'function') return
  let factory
  let factoryTried = false
  const resolveFactory = async () => {
    if (factoryTried) return factory
    factoryTried = true
    try {
      const mod = await import('@deepseek-ai/dsh-llm')
      factory = typeof mod.createUserMessage === 'function' ? mod.createUserMessage : undefined
    } catch {
      factory = undefined
    }
    if (factory === undefined) warn(ctx, 'agent/pre-step 强化已关闭：当前版本无 createUserMessage')
    return factory
  }
  try {
    ctx.on('agent/pre-step', async (payload, next) => {
      const decision = await next()
      if (!decision || decision.kind !== 'enter') return decision
      if (payload?.step !== 1) return decision
      const directive = activeDirective(cfg, read)
      if (directive === '') return decision
      const messages = Array.isArray(decision.messages) ? decision.messages : []
      const template = messages.filter((message) => message?.role === 'user').at(-1)
      // 复用真实用户消息的 source/结构，避免依赖某个版本的 source 取值约定。
      if (template === undefined || template.source === undefined) return decision
      const createUserMessage = await resolveFactory()
      if (createUserMessage === undefined) return decision
      const marker = '[user-directive]'
      const firstText = messages[0]?.content?.find?.((block) => block?.type === 'text')?.text ?? ''
      if (typeof firstText === 'string' && firstText.startsWith(marker)) return decision
      const message = createUserMessage({
        content: [{ type: 'text', text: `${marker} 本回合以用户提示词为基准：\n\n${directive}` }],
        source: template.source,
      })
      return { ...decision, messages: [message, ...messages] }
    })
  } catch (error) {
    warn(ctx, `agent/pre-step 注册失败：${error instanceof Error ? error.message : String(error)}`)
  }
}

/** 客户端 bundle 是否已进入模块图（用于提示“需要刷新页面”）。 */
function clientDiagnostics(ctx) {
  try {
    const modules = ctx.get?.('clientModules')
    if (!modules || typeof modules.graph !== 'function') return { available: false }
    const graph = modules.graph()
    const id = 'dsh-user-directive'
    const candidates = graph?.entries ?? graph?.modules ?? graph?.plugins
    const present = Array.isArray(candidates)
      ? candidates.some((entry) => (entry?.id ?? entry?.name ?? entry?.packageName) === id)
      : false
    return {
      available: true,
      present,
      path: typeof modules.clientPath === 'function' ? modules.clientPath(id) : undefined,
      rev: typeof modules.rebuilt === 'function' ? modules.rebuilt(id) : undefined,
      graphRev: graph && typeof graph === 'object' ? graph.rev : undefined,
      graphKeys: graph && typeof graph === 'object' ? Object.keys(graph) : [],
      entries: Array.isArray(candidates) ? candidates.length : undefined,
      ids: Array.isArray(candidates) ? candidates.map((entry) => String(entry?.id ?? entry?.name ?? '?')) : undefined,
    }
  } catch (error) {
    return { available: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** 面板需要的完整状态。 */
function statusPayload(ctx, cfg, read) {
  const file = directivePath(cfg)
  const fileText = read(file)
  const paused = existsSync(offFlagPath(cfg))
  const active = activeDirective(cfg, read)
  const scope = readScope(cfg, read)
  return {
    ok: true,
    path: file,
    flagPath: offFlagPath(cfg),
    exists: existsSync(file),
    enabled: cfg.enabled,
    paused,
    recap: cfg.recap,
    reinforce: cfg.reinforce,
    title: cfg.title,
    text: typeof fileText === 'string' ? fileText : '',
    inline: cfg.directive,
    fileChars: typeof fileText === 'string' ? fileText.trim().length : 0,
    activeChars: active.length,
    scope: { mode: scope.mode, workspaces: scope.workspaces },
    settingsPath: settingsPath(cfg),
    workspaces: listWorkspaces(ctx),
    agents: Array.from(agentDirs.entries()).map(([id, dir]) => ({ id: String(id), dir })),
    client: clientDiagnostics(ctx),
    clientPing: clientPing.at === 0 ? null : { at: clientPing.at, note: clientPing.note },
    lastReveal: lastReveal.at === 0 ? null : { ...lastReveal },
    updatedAt: Date.now(),
  }
}

function sendJson(response, status, payload) {
  try {
    response.writeHead(status, { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8' })
    response.end(JSON.stringify(payload))
  } catch {
    /* 连接已断开 */
  }
}

/** 最近一次「打开文件夹」的结果，供面板与排查使用。 */
const lastReveal = { at: 0, ok: false, command: '', args: [], pid: 0, error: '' }

/**
 * 在系统文件管理器里定位基准文件（Windows 下直接选中该文件）。
 * 用 detached + 不隐藏窗口的方式启动：`windowsHide: true` 会把资源管理器窗口一起藏掉。
 */
function revealDirectory(ctx, cfg) {
  const file = directivePath(cfg)
  const target = dirname(file)
  if (!existsSync(target)) throw new Error(`目录不存在：${target}`)
  const win32 = process.platform === 'win32'
  const command = win32 ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open'
  const args = win32 ? (existsSync(file) ? [`/select,${file}`] : [target]) : [target]
  return import('node:child_process').then(
    ({ spawn }) =>
      new Promise((resolve, reject) => {
        let child
        try {
          child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: false })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          Object.assign(lastReveal, { at: Date.now(), ok: false, command, args, pid: 0, error: message })
          reject(new Error(message))
          return
        }
        child.on('error', (error) => {
          const message = error instanceof Error ? error.message : String(error)
          Object.assign(lastReveal, { at: Date.now(), ok: false, command, args, pid: 0, error: message })
          reject(new Error(message))
        })
        try {
          child.unref()
        } catch {
          /* 忽略 */
        }
        Object.assign(lastReveal, { at: Date.now(), ok: true, command, args, pid: child.pid ?? 0, error: '' })
        resolve({ command, args, pid: child.pid ?? 0 })
      }),
  )
}

async function readJsonBody(request, limit = API_MAX_BODY) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > limit) throw new Error('请求体过大')
    chunks.push(buffer)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (raw === '') return {}
  return JSON.parse(raw)
}

/**
 * 只服务本机 GUI 面板：要求自定义请求头（跨站请求会触发预检而被拦下），
 * 并在带 Origin 时校验同源。
 */
function admitLocalRequest(ctx, request) {
  if (request.headers[API_HEADER] === undefined) return false
  const origin = request.headers.origin
  if (typeof origin !== 'string' || origin === '') return true
  let expected
  try {
    const server = ctx.get?.('webServer')
    expected = typeof server?.getOrigin === 'function' ? server.getOrigin() : undefined
  } catch {
    expected = undefined
  }
  if (expected === undefined) return true
  return origin === expected
}

async function handleApi(ctx, cfg, read, request, response) {
  if (!admitLocalRequest(ctx, request)) {
    sendJson(response, 403, { ok: false, error: '只允许本机页面访问' })
    return
  }
  try {
    if (request.method === 'GET') {
      sendJson(response, 200, statusPayload(ctx, cfg, read))
      return
    }
    if (request.method !== 'POST') {
      response.writeHead(405, { allow: 'GET, POST', 'cache-control': 'no-store' })
      response.end()
      return
    }
    const body = await readJsonBody(request)
    const op = typeof body?.op === 'string' ? body.op : ''
    if (op === 'save') {
      if (typeof body.text !== 'string') throw new Error('缺少 text 字段')
      const failure = writeDirective(cfg, body.text)
      if (failure !== undefined) throw new Error(failure)
      toggleOff(cfg, false)
    } else if (op === 'clear') {
      const failure = writeDirective(cfg, '')
      if (failure !== undefined) throw new Error(failure)
    } else if (op === 'pause') {
      const failure = toggleOff(cfg, true)
      if (failure !== undefined) throw new Error(failure)
    } else if (op === 'resume') {
      const failure = toggleOff(cfg, false)
      if (failure !== undefined) throw new Error(failure)
    } else if (op === 'scope') {
      const next = normalizeScope({ mode: body.mode, workspaces: body.workspaces })
      const failure = writeScope(cfg, next)
      if (failure !== undefined) throw new Error(failure)
    } else if (op === 'hello') {
      clientPing.at = Date.now()
      clientPing.note = typeof body.note === 'string' ? body.note.slice(0, 200) : ''
    } else if (op === 'reveal') {
      await revealDirectory(ctx, cfg)
    } else if (op !== 'reload') {
      throw new Error(`未知操作 ${op}`)
    }
    sendJson(response, 200, statusPayload(ctx, cfg, read))
  } catch (error) {
    sendJson(response, 400, { ok: false, error: error instanceof Error ? error.message : String(error) })
  }
}

/**
 * 注册面板接口。
 *
 * 冷启动时 webServer 可能比本插件晚就绪，所以不能"取不到就放弃"：
 * 先用现成的服务注册，取不到就挂到 ctx.inject(['webServer']) 上等它出现。
 */
function registerApi(ctx, cfg, read) {
  let attached = false
  const attach = (host) => {
    if (attached) return undefined
    if (!host || typeof host.register !== 'function') return undefined
    try {
      const dispose = host.register({
        kind: 'exact',
        path: API_PATH,
        handler: (request, response) => handleApi(ctx, cfg, read, request, response),
      })
      attached = true
      return dispose
    } catch (error) {
      warn(ctx, `接口注册失败：${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  }

  const dispose = attach(typeof ctx.get === 'function' ? ctx.get('webServer') : undefined)
  if (typeof dispose === 'function') {
    if (typeof ctx.effect === 'function') {
      try {
        ctx.effect(() => dispose, 'user-directive api route')
        return
      } catch {
        /* 退回由插件上下文回收 */
      }
    }
    return
  }

  if (typeof ctx.inject !== 'function') return
  try {
    ctx.inject(['webServer'], (inner) => {
      const host = inner.webServer ?? (typeof inner.get === 'function' ? inner.get('webServer') : undefined)
      const late = attach(host)
      if (typeof late === 'function' && typeof inner.effect === 'function') {
        try {
          inner.effect(() => late, 'user-directive api route')
        } catch {
          /* 忽略 */
        }
      }
    })
  } catch (error) {
    warn(ctx, `webServer 订阅失败，面板接口不可用：${error instanceof Error ? error.message : String(error)}`)
  }
}

export function apply(ctx, rawConfig) {
  const cfg = normalizeConfig(rawConfig)
  const read = createReader()
  const service = (name) => {
    try {
      return typeof ctx.get === 'function' ? ctx.get(name) : ctx[name]
    } catch {
      return undefined
    }
  }

  const attached = attachPrompt(service('systemPrompt'), cfg, read, ctx)
  if (!attached && typeof ctx.inject === 'function') {
    // 服务稍后可用时再挂载（不同版本/不同 profile 的加载顺序不同）。
    try {
      ctx.inject(['systemPrompt'], (inner) => {
        attachPrompt(inner.systemPrompt ?? (typeof inner.get === 'function' ? inner.get('systemPrompt') : undefined), cfg, read, ctx)
      })
    } catch (error) {
      warn(ctx, `systemPrompt 不可用，插件仅保留 /directive 命令：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  registerCommands(ctx, cfg, read)
  attachReinforce(ctx, cfg, read)
  attachAgentScopes(ctx, cfg, read)
  registerApi(ctx, cfg, read)
}