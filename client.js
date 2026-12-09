/**
 * dsh-user-directive — 浏览器半边。
 *
 * 左侧栏加一个「用户提示词」入口，点击后在中栏打开编辑面板：
 * 直接读写 Host 侧的基准文件，保存即生效（Host 按 mtime 热读）。
 *
 * 只用稳定接口：window.__ModuleLoader__ / react / ctx.slots / 同源 fetch。
 */
window.__ModuleLoader__.load({
  id: 'dsh-user-directive',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useCallback } = React

    const NS = 'user-directive'
    const API = '/user-directive/api'
    const SLOT_ID = 'user-directive'

    const ZH = {
      nav: '用户提示词',
      title: '用户提示词基准',
      lead: '这里写入的文本会作为系统提示词最前面的一节，在每一步模型请求前注入；保存后下一次请求立即生效，不需要重启。',
      loading: '正在读取…',
      retry: '重新载入',
      save: '保存并生效',
      saveHint: 'Ctrl + S',
      saving: '保存中…',
      pause: '暂停注入',
      resume: '恢复注入',
      clear: '清空',
      empty: '还没有写入基准。写一条通用要求，例如「知识点一律输出为 Obsidian 可识别的 .md 文档」。',
      stateActive: '生效中',
      statePaused: '已暂停',
      stateOff: '未启用',
      stateEmpty: '尚未设置',
      chips: '{chars} 字符 · 每步复述{recap}',
      on: '开',
      off: '关',
      saved: '已保存，下一次请求起生效。',
      paused: '已暂停注入（基准内容保留）。',
      resumed: '已恢复注入。',
      cleared: '已清空基准文件。',
      clearedInline: '文件已清空，但行配置里还有 directive，仍在生效。',
      confirmClear: '确定清空基准文件内容？',
      file: '文件',
      inline: '行配置 directive 也在生效，清空文件后它仍会被注入。',
      routeDown: '读不到 Host 接口（/user-directive/api）。若刚修改过插件代码，重启 DSH 后再刷新本页。',
      doc: '规则建议一条一节，用「## 小节」分组；内容会原样注入，不被解析。',
      scopeTitle: '生效范围',
      scopeAll: '全部工作区',
      scopeAllHint: '所有会话都按这份基准回答',
      scopeSelected: '指定工作区',
      scopeSelectedHint: '只在勾选的工作区里生效',
      scopeEmpty: '还没有工作区，先在左侧建一个。',
      scopeCurrent: '当前目录',
      scopeMatch: '命中',
      scopeMismatch: '未命中',
      scopeSaved: '生效范围已保存。',
      scopePathMissing: '未读取到会话目录，指定工作区可能不生效。',
      scopeSave: '保存生效范围',
      scopeUnsaved: '范围未保存',
      reveal: '打开文件夹',
      revealed: '已打开基准文件所在目录。',
      revealFailed: '打开失败',
    }
    const EN = {
      nav: 'User directive',
      title: 'User directive',
      lead: 'The text you write here becomes the first section of the system prompt and is injected before every model step. Saving takes effect on the next request, with no restart.',
      loading: 'Loading…',
      retry: 'Reload',
      save: 'Save and apply',
      saveHint: 'Ctrl + S',
      saving: 'Saving…',
      pause: 'Pause',
      resume: 'Resume',
      clear: 'Clear',
      empty: 'Nothing yet. Write one general rule, for example "always deliver knowledge notes as Obsidian-ready .md files".',
      stateActive: 'Active',
      statePaused: 'Paused',
      stateOff: 'Disabled',
      stateEmpty: 'Not set',
      chips: '{chars} chars · per-step recap {recap}',
      on: 'on',
      off: 'off',
      saved: 'Saved. Applies from the next request.',
      paused: 'Injection paused; the text is kept.',
      resumed: 'Injection resumed.',
      cleared: 'Cleared the directive file.',
      clearedInline: 'File cleared, but the row config still carries a directive.',
      confirmClear: 'Clear the directive file?',
      file: 'File',
      inline: 'The row config also carries a directive, so it stays active after clearing the file.',
      routeDown: 'Cannot reach /user-directive/api. If the plugin code just changed, restart DSH and refresh this page.',
      doc: 'Group rules under "## Section" headings; the text is injected verbatim.',
      scopeTitle: 'Applies to',
      scopeAll: 'All workspaces',
      scopeAllHint: 'Every session follows this directive',
      scopeSelected: 'Selected workspaces',
      scopeSelectedHint: 'Only the checked workspaces follow it',
      scopeEmpty: 'No workspace yet — create one in the sidebar first.',
      scopeCurrent: 'Current directory',
      scopeMatch: 'match',
      scopeMismatch: 'no match',
      scopeSaved: 'Scope saved.',
      scopePathMissing: 'No session directory was resolved; selected workspaces may not apply.',
      scopeSave: 'Save scope',
      scopeUnsaved: 'Scope not saved',
      reveal: 'Open folder',
      revealed: 'Opened the directive folder.',
      revealFailed: 'Open failed',
    }

    function bindTranslate(ctx) {
      try {
        const locale = typeof ctx.get === 'function' ? ctx.get('locale') : ctx.locale
        if (locale && typeof locale.register === 'function') {
          locale.register(NS, 'zh', ZH)
          locale.register(NS, 'en', EN)
          const bound = typeof locale.bind === 'function' ? locale.bind(NS) : undefined
          if (typeof bound === 'function') {
            return (key) => {
              try {
                const value = bound(key)
                return typeof value === 'string' && value !== '' && value !== key ? value : (ZH[key] ?? key)
              } catch {
                return ZH[key] ?? key
              }
            }
          }
        }
      } catch {
        /* 无 locale 服务时用内置中文 */
      }
      return (key) => ZH[key] ?? key
    }

    async function request(op, extra) {
      const init = {
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { 'x-user-directive': '1' },
      }
      if (op !== undefined) {
        init.method = 'POST'
        init.headers['content-type'] = 'application/json'
        init.body = JSON.stringify({ ...(extra && typeof extra === 'object' ? extra : {}), op })
      }
      const response = await fetch(API, init)
      let payload = {}
      try {
        payload = await response.json()
      } catch {
        payload = {}
      }
      if (!response.ok || payload.ok === false) {
        throw new Error(payload.error || `HTTP ${response.status}`)
      }
      return payload
    }

    const CSS = [
      '.udx-root{box-sizing:border-box;display:flex;flex-direction:column;gap:12px;padding:20px 24px 28px;height:100%;overflow:auto;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base)}',
      '.udx-head{display:flex;flex-direction:column;gap:4px;flex:none}',
      '.udx-title{margin:0;font-size:16px;line-height:24px;font-weight:600}',
      '.udx-lead{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}',
      '.udx-chips{display:flex;flex-wrap:wrap;gap:8px;align-items:center;flex:none}',
      '.udx-chip{display:inline-flex;align-items:center;gap:6px;padding:2px 10px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);font-size:12px;line-height:20px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1)}',
      '.udx-chipOn{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary)}',
      '.udx-chipPaused{color:var(--dsw-alias-state-warn-primary);border-color:var(--dsw-alias-state-warn-primary)}',
      '.udx-area{box-sizing:border-box;width:100%;min-height:320px;flex:1 1 auto;padding:12px 14px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13px;line-height:20px;resize:vertical;tab-size:2;outline:none}',
      '.udx-area:focus{border-color:var(--dsw-alias-brand-primary)}',
      '.udx-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;flex:none}',
      '.udx-btn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:28px;padding:3px 14px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);font-size:12px;line-height:20px;cursor:pointer}',
      '.udx-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}',
      '.udx-btn:disabled{opacity:.5;cursor:not-allowed}',
      '.udx-primary{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);color:#fff}',
      '.udx-btn.udx-primary:hover:not(:disabled){background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);color:#fff;filter:brightness(1.12)}',
      '.udx-danger{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-border-l2)}',
      '.udx-note{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}',
      '.udx-ok{color:var(--dsw-alias-state-success-primary)}',
      '.udx-err{color:var(--dsw-alias-state-error-primary)}',
      '.udx-path{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);word-break:break-all}',
      '.udx-box{padding:8px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);font-size:12px;line-height:18px}',
      '.udx-spacer{flex:1 1 auto}',
      '.udx-scope{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}',
      '.udx-scopeTitle{font-size:12px;line-height:18px;font-weight:600;color:var(--dsw-alias-label-primary)}',
      '.udx-radio{display:flex;align-items:flex-start;gap:8px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary);cursor:pointer}',
      '.udx-radio input{margin:2px 0 0}',
      '.udx-hint{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}',
      '.udx-list{display:flex;flex-direction:column;gap:6px;max-height:180px;overflow:auto;padding-left:2px}',
      '.udx-item{display:flex;align-items:flex-start;gap:8px;font-size:12px;line-height:18px;cursor:pointer;color:var(--dsw-alias-label-primary)}',
      '.udx-item input{margin:2px 0 0}',
      '.udx-itemPath{display:block;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);word-break:break-all}',
      '.udx-tag{flex:none;font-size:10px;line-height:16px;padding:0 6px;border-radius:6px;border:1px solid var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary)}',
      '.udx-fileRow{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
    ].join('\n')

function PanelIcon(props) {
      const size = typeof props.size === 'number' && props.size > 0 ? props.size : 20
      const active = props.active === true
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          'aria-hidden': true,
          style: { display: 'block', opacity: active ? 1 : 0.82 },
        },
        h('rect', { x: 3.4, y: 4.2, width: 17.2, height: 12.2, rx: 3, stroke: 'currentColor', strokeWidth: 1.6 }),
        h('rect', { x: 6.2, y: 7.4, width: 1.7, height: 6.4, rx: 0.85, fill: 'currentColor' }),
        h('rect', { x: 9.6, y: 7.6, width: 8, height: 1.7, rx: 0.85, fill: 'currentColor', opacity: 0.85 }),
        h('rect', { x: 9.6, y: 10.9, width: 5.8, height: 1.7, rx: 0.85, fill: 'currentColor', opacity: 0.6 }),
        h('path', { d: 'M7.2 16.2 L7.2 20.8 L11.8 16.2 Z', fill: 'currentColor' }),
      )
    }

    function Editor(props) {
      const t = props.t
      const [loading, setLoading] = useState(true)
      const [data, setData] = useState(null)
      const [draft, setDraft] = useState('')
      const [dirty, setDirty] = useState(false)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [notice, setNotice] = useState('')
      const [scopeDraft, setScopeDraft] = useState({ mode: 'all', workspaces: [] })
      const area = useRef(null)

      const adopt = useCallback((next) => {
        setData(next)
        setDraft(typeof next.text === 'string' ? next.text : '')
        setScopeDraft({
          mode: next.scope && next.scope.mode === 'selected' ? 'selected' : 'all',
          workspaces: next.scope && Array.isArray(next.scope.workspaces) ? next.scope.workspaces.slice() : [],
        })
        setDirty(false)
        setError('')
      }, [])

      const load = useCallback(async () => {
        setLoading(true)
        setError('')
        try {
          adopt(await request())
        } catch (failure) {
          setError(`${t('routeDown')} (${failure instanceof Error ? failure.message : String(failure)})`)
        } finally {
          setLoading(false)
        }
      }, [adopt, t])

      useEffect(() => {
        load()
      }, [load])

      const run = useCallback(
        async (op, extra, done) => {
          setBusy(true)
          setError('')
          setNotice('')
          try {
            const next = await request(op, extra)
            adopt(next)
            setNotice(done)
          } catch (failure) {
            setError(failure instanceof Error ? failure.message : String(failure))
          } finally {
            setBusy(false)
          }
        },
        [adopt],
      )

      const save = useCallback(() => {
        if (busy) return
        run('save', { text: draft }, t('saved'))
      }, [busy, draft, run, t])

      const onKeyDown = useCallback(
        (event) => {
          if ((event.ctrlKey || event.metaKey) && (event.key === 's' || event.key === 'S')) {
            event.preventDefault()
            save()
          }
        },
        [save],
      )

      const scope = data && data.scope ? data.scope : { mode: 'all', workspaces: [] }
      const currentDir = data && Array.isArray(data.agents) && data.agents.length > 0 ? data.agents[0].dir : ''
      const lower = (value) => String(value || '').replace(/[\\/]+$/, '').toLowerCase()
      const resolveOwner = (directory) => {
        const dir = lower(directory)
        let best = ''
        for (const workspace of data && Array.isArray(data.workspaces) ? data.workspaces : []) {
          const base = lower(workspace.path)
          if (base === '') continue
          if (dir === base || dir.startsWith(`${base}\\`) || dir.startsWith(`${base}/`)) {
            if (base.length > best.length) best = base
          }
        }
        return best
      }
      const ownerPath = resolveOwner(currentDir)
      const inSelected = (workspacePath) => ownerPath !== '' && ownerPath === lower(workspacePath)

      const scopeDirty =
        scopeDraft.mode !== scope.mode ||
        scopeDraft.workspaces.length !== scope.workspaces.length ||
        scopeDraft.workspaces.some((entry) => !scope.workspaces.includes(entry))

      const saveScope = useCallback(
        async (mode, workspaces) => {
          setBusy(true)
          setError('')
          setNotice('')
          try {
            const next = await request('scope', { op: 'scope', mode, workspaces })
            adopt(next)
            setNotice(t('scopeSaved'))
          } catch (failure) {
            setError(failure instanceof Error ? failure.message : String(failure))
          } finally {
            setBusy(false)
          }
        },
        [adopt, t],
      )

      const state = !data ? 'empty' : data.enabled === false ? 'off' : data.paused ? 'paused' : data.activeChars > 0 ? 'active' : 'empty'
      const chipClass = state === 'active' ? 'udx-chip udx-chipOn' : state === 'paused' ? 'udx-chip udx-chipPaused' : 'udx-chip'
      const chipText = {
        active: t('stateActive'),
        paused: t('statePaused'),
        off: t('stateOff'),
        empty: t('stateEmpty'),
      }[state]

      return h(
        'div',
        { className: 'udx-root' },
        h('style', null, CSS),
        h(
          'div',
          { className: 'udx-head' },
          h('h1', { className: 'udx-title' }, t('title')),
          h('p', { className: 'udx-lead' }, t('lead')),
        ),
        h(
          'div',
          { className: 'udx-chips' },
          h('span', { className: chipClass }, chipText),
          data ? h('span', { className: 'udx-chip' }, t('chips').replace('{chars}', String(data.activeChars)).replace('{recap}', data.recap ? t('on') : t('off'))) : null,
          h('span', { className: 'udx-spacer' }),
        ),
        loading && !data
          ? h('div', { className: 'udx-note' }, t('loading'))
          : h('textarea', {
              className: 'udx-area',
              ref: area,
              spellCheck: false,
              value: draft,
              placeholder: t('empty'),
              onChange: (event) => {
                setDraft(event.target.value)
                setDirty(true)
                setNotice('')
              },
              onKeyDown,
            }),
        h(
          'div',
          { className: 'udx-row' },
          h(
            'button',
            { className: 'udx-btn udx-primary', type: 'button', onClick: save, disabled: busy || loading },
            busy ? t('saving') : `${t('save')}  ·  ${t('saveHint')}`,
          ),
          h(
            'button',
            {
              className: 'udx-btn',
              type: 'button',
              disabled: busy || !data,
              onClick: () => run(data && data.paused ? 'resume' : 'pause', undefined, data && data.paused ? t('resumed') : t('paused')),
            },
            data && data.paused ? t('resume') : t('pause'),
          ),
          h(
            'button',
            {
              className: 'udx-btn udx-danger',
              type: 'button',
              disabled: busy || !data,
              onClick: () => {
                if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(t('confirmClear'))) return
                run('clear', undefined, t('cleared'))
              },
            },
            t('clear'),
          ),
          dirty ? h('span', { className: 'udx-note udx-chipPaused' }, '●') : null,
        ),
        notice ? h('div', { className: 'udx-note udx-ok' }, notice) : null,
        error ? h('div', { className: 'udx-box udx-err' }, error) : null,
        data && data.inline && data.inline.trim() !== ''
          ? h('div', { className: 'udx-box udx-note' }, t('inline'))
          : null,
        h(
          'div',
          { className: 'udx-scope' },
          h('div', { className: 'udx-scopeTitle' }, t('scopeTitle')),
          h(
            'label',
            { className: 'udx-radio' },
            h('input', {
              type: 'radio',
              name: 'udx-scope-mode',
              checked: scopeDraft.mode === 'all',
              disabled: busy || !data,
              onChange: () => setScopeDraft({ mode: 'all', workspaces: scopeDraft.workspaces }),
            }),
            h('span', null, h('span', null, t('scopeAll')), h('span', { className: 'udx-hint' }, `　${t('scopeAllHint')}`)),
          ),
          h(
            'label',
            { className: 'udx-radio' },
            h('input', {
              type: 'radio',
              name: 'udx-scope-mode',
              checked: scopeDraft.mode === 'selected',
              disabled: busy || !data,
              onChange: () => setScopeDraft({ mode: 'selected', workspaces: scopeDraft.workspaces }),
            }),
            h('span', null, h('span', null, t('scopeSelected')), h('span', { className: 'udx-hint' }, `　${t('scopeSelectedHint')}`)),
          ),
          scopeDraft.mode === 'selected'
            ? h(
                'div',
                { className: 'udx-list' },
                !data || !Array.isArray(data.workspaces) || data.workspaces.length === 0
                  ? h('div', { className: 'udx-hint' }, t('scopeEmpty'))
                  : data.workspaces.map((workspace) => {
                      const key = lower(workspace.path)
                      const checked = scopeDraft.workspaces.some((entry) => lower(entry) === key)
                      return h(
                        'label',
                        { className: 'udx-item', key: workspace.id || workspace.path },
                        h('input', {
                          type: 'checkbox',
                          checked,
                          disabled: busy || !data,
                          onChange: () => {
                            const next = checked
                              ? scopeDraft.workspaces.filter((entry) => lower(entry) !== key)
                              : [...scopeDraft.workspaces, key]
                            setScopeDraft({ mode: 'selected', workspaces: next })
                          },
                        }),
                        h(
                          'span',
                          null,
                          h('span', null, workspace.title || workspace.path),
                          checked && inSelected(workspace.path)
                            ? h('span', { className: 'udx-tag', style: { marginLeft: '6px' } }, t('scopeMatch'))
                            : null,
                          h('span', { className: 'udx-itemPath' }, workspace.path),
                        ),
                      )
                    }),
              )
            : null,
          h(
            'div',
            { className: 'udx-row' },
            h(
              'button',
              {
                className: scopeDirty ? 'udx-btn udx-primary' : 'udx-btn',
                type: 'button',
                disabled: busy || !data || !scopeDirty,
                onClick: () => saveScope(scopeDraft.mode, scopeDraft.workspaces),
              },
              t('scopeSave'),
            ),
            scopeDirty ? h('span', { className: 'udx-note udx-chipPaused' }, t('scopeUnsaved')) : null,
          ),
          currentDir !== ''
            ? h('div', { className: 'udx-hint' }, `${t('scopeCurrent')}: ${currentDir}`)
            : scopeDraft.mode === 'selected'
              ? h('div', { className: 'udx-hint udx-err' }, t('scopePathMissing'))
              : null,
        ),
        h('div', { className: 'udx-note' }, t('doc')),
        h(
          'div',
          { className: 'udx-fileRow' },
          data ? h('span', { className: 'udx-path' }, `${t('file')}: ${data.path}`) : null,
          h(
            'button',
            {
              className: 'udx-btn',
              type: 'button',
              disabled: busy || !data,
              onClick: () => {
                run('reveal', undefined, t('revealed')).catch(() => {})
              },
            },
            t('reveal'),
          ),
        ),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const t = bindTranslate(ctx)
        // 浏览器侧存活探针：Host 的诊断里能看到 at 就等于客户端真的跑起来了。
        try {
          request('hello', { note: 'apply' }).catch(() => {})
        } catch {
          /* 探针失败不影响注册 */
        }
        const register = (name, options, Component) => {
          try {
            ctx.slots.inject(name, () => ctx.slots.register({ name, ...options }, Component))
          } catch (failure) {
            console.warn('[user-directive] 槽位注册失败', name, failure)
          }
        }
        register('sidebar.panellist', { id: SLOT_ID, order: 20, label: () => t('nav'), inject: () => ({ t }) }, PanelIcon)
        register('main', { key: SLOT_ID, inject: () => ({ t }) }, Editor)
      },
    }
  },
})