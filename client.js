// DSH batches browser entries as classic scripts, even in an ESM package.
;(typeof window === 'undefined' ? globalThis : window).__ModuleLoader__.load({
  id: '@3shisan3/dsh-plugin-agent-monitor',
  factory(require) {
    const slot = 'conversation.session.panel.activity.item.actions'
    const key = 'subagents'
    const locales = {
      zh: {
        codebuddy_intl: ['CodeBuddy 国际', 'CodeBuddy 国际版'],
        codebuddy: ['CodeBuddy 国内', 'CodeBuddy 国内版'],
        builtin: ['内置', 'DSH 内置智能体'], missing: '未回传',
        credits: '积分', estimate: 'API 估算', partial: '部分已知',
        details: '执行详情', model: '模型（执行记录）', elapsed: '耗时', status: '状态',
        states: { running: '运行中', done: '已完成', failed: '失败', stopped: '已停止', inactive: '未运行', unknown: '未知' },
      },
      en: {
        codebuddy_intl: ['CodeBuddy Intl', 'CodeBuddy International'],
        codebuddy: ['CodeBuddy CN', 'CodeBuddy China'],
        builtin: ['Built-in', 'DSH built-in agent'], missing: 'Not reported',
        credits: 'Credits', estimate: 'API estimate', partial: 'Partial',
        details: 'Execution details', model: 'Model (execution record)', elapsed: 'Elapsed', status: 'Status',
        states: { running: 'Running', done: 'Done', failed: 'Failed', stopped: 'Stopped', inactive: 'Inactive', unknown: 'Unknown' },
      },
    }

    const treeKey = '@3shisan3/dsh-plugin-agent-monitor:tree'
    const tab = 'sidebar.right.pane.tab'
    const validId = v => typeof v === 'string' && v.length > 0 && v.length <= 256
      && !/[\s/\\]/u.test(v) && !(v in Object.prototype)
    const blocked = (snap, summary) => snap?.state === 'error' || snap?.state === 'migration-required'
      || summary?.formatStatus === 'migration-required'

    // A catalog is the only authority for edges. Walk in pre-order, without
    // searching by name or following external IDs into the session store.
    function walk(state, root, visit, missing) {
      if (!validId(root)) return false
      const seen = new Set()
      const stack = [{ id: root, depth: -1, path: '' }]
      let complete = true
      while (stack.length) {
        const node = stack.pop()
        const { id, depth, path, entry } = node
        if (!validId(id) || seen.has(id)) { complete = false; continue }
        seen.add(id)
        if (entry && visit(node)) break
        if (entry?.mode === 'external') continue
        const snap = state?.projectionsBySession?.[id]
        const summary = state?.byId?.[id]
        if (blocked(snap, summary)) { complete = false; continue }
        const catalog = snap?.values?.subagentCatalog ?? summary?.projectionValues?.subagentCatalog
        if (!snap?.state || snap.state === 'idle' || snap.state === 'loading') missing?.(id, snap?.state)
        if (catalog == null) continue
        if (!Array.isArray(catalog)) { complete = false; continue }
        const data = snap?.values?.subagentExecution ?? summary?.projectionValues?.subagentExecution
        const rows = data?.owner === id ? data.rows : null
        for (let i = catalog.length - 1; i >= 0; i--) {
          const child = catalog[i]
          if (!validId(child?.id) || (child.mode !== undefined && !['continuable', 'one-shot', 'external'].includes(child.mode))) {
            complete = false; continue
          }
          const row = rows && Object.hasOwn(rows, child.id) ? rows[child.id] : undefined
          const name = typeof child.name === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(child.name)
            ? child.name : child.id
          stack.push({ id: child.id, parent: id, depth: depth + 1, entry: child, row,
            path: missing ? (path ? path + '/' : '') + name : '' })
        }
      }
      return complete
    }

    function execution(state, sessionId, itemId) {
      let found
      walk(state, sessionId, node => {
        if (node.id !== itemId) return false
        found = node.row
        return true
      })
      return found
    }


    // Only follow catalog edges. External children report through their immediate
    // parent, whereas a local child owns its independent session total.
    function costFor(state, { id, parent, entry, row }) {
      const external = entry.mode === 'external'
      const key = external ? parent : id
      const snapshot = state.projectionsBySession?.[key]
      const summary = state.byId?.[key]
      if (blocked(snapshot, summary)) return
      const view = snapshot?.values?.turnCost ?? summary?.projectionValues?.turnCost
      const data = external ? view?.children?.[id] : view?.summary
      const billing = data?.platformBilling
      const codebuddy = ['codebuddy', 'codebuddy_intl']
      const decimal = value => typeof value === 'string' && /^(0|[1-9]\d{0,19})(\.\d{1,32})?$/.test(value)
      const parts = []
      if (codebuddy.includes(row?.cli) || codebuddy.includes(billing?.provider)) {
        const compatible = codebuddy.includes(billing?.provider) &&
          (!codebuddy.includes(row?.cli) || row.cli === billing.provider)
        const settled = billing?.creditStatus === 'known' && billing.settled === true
        const partial = billing?.creditStatus === 'partial' && /[1-9]/.test(billing.credits)
        const value = compatible && decimal(billing.credits) && (settled || partial) ? billing.credits : null
        parts.push({ kind: 'credits', value, partial: !!value && !settled })
      }
      if (!external && data?.groups?.length) {
        const amounts = data.currencyTotals?.length ? data.currencyTotals : [data]
        for (const part of amounts) {
          const value = data.partial ? part?.knownCost : part?.totalCost
          if (decimal(value) && ['USD', 'CNY'].includes(part.currency)) {
            parts.push({ kind: 'estimate', value: part.currency + ' ' + value, partial: !!data.partial })
          }
        }
        if (!parts.some(p => p.kind === 'estimate')) parts.push({ kind: 'estimate', value: null })
      }
      return parts.length ? parts : undefined
    }

    function costs(state, sessionId, itemId) {
      let result
      walk(state, sessionId, node => {
        if (node.id !== itemId) return false
        result = costFor(state, node)
        return true
      })
      return result
    }

    function costText(parts, text) {
      return parts?.map(p => [text[p.kind], p.partial && text.partial, p.value ?? text.missing]
        .filter(Boolean).join(' ')).join(' · ')
    }

    function collect(root, state, statuses) {
      const rows = [], needed = []
      let loading = false
      const complete = walk(state, root, ({ id, parent, entry, row, path, depth }) => {
        const local = entry.mode !== 'external'
        const summary = local && state.byId?.[id]
        const snapshot = local && state.projectionsBySession?.[id]
        const available = local && !blocked(snapshot, summary)
        const values = available ? snapshot?.values : undefined
        const timing = available && (values?.subagentTiming ?? summary?.projectionValues?.subagentTiming)
        const live = available ? statuses?.get?.(id)?.running ?? summary?.running : undefined
        // An external activation receipt isn't a heartbeat. Don't restart its clock on replay.
        let status = row?.status ?? 'unknown'
        if (live === true) status = 'running'
        else if (timing?.lastTurnCompleted && !timing.active && timing.lastTurnEndedAt >= (row?.end ?? 0)) status = 'done'
        else if (status === 'running') status = live === false ? 'inactive' : 'unknown'
        const todos = Array.isArray(values?.todos) ? values.todos : []
        rows.push({ id, path, depth, status, costs: costFor(state, { id, parent, entry, row }), cli: row?.cli ?? (local ? 'builtin' : 'unknown'),
          name: row?.name, model: row?.model, start: row?.start ?? entry.createdAt,
          end: status === 'running' ? undefined : row?.end ?? timing?.lastTurnEndedAt,
          total: todos.length, done: todos.filter(item => item?.status === 'completed').length })
      }, (id, phase) => {
        if (phase === 'loading') loading = true
        else needed.push(id)
      })
      return { rows, needed, loading, partial: !complete }
    }

    const dictionaries = {
      zh: {"title":"委派树","guide":"查看当前会话的子智能体、后端和进度","scope":"当前会话","total":"委派","running":"运行中","empty":"当前会话暂无委派任务","loading":"正在读取委派记录…","partial":"部分记录不可用，仅显示已获取的数据。","progress":"工作进度","model":"指定模型","backend":"执行后端","elapsed":"耗时"},
      en: {"title":"Delegation tree","guide":"See subagents, backends and progress for this session","scope":"Current session","total":"Delegations","running":"Running","empty":"No delegations in this session","loading":"Loading delegations…","partial":"Some records are unavailable. Showing available data only.","progress":"Progress","model":"Requested model","backend":"Backend","elapsed":"Elapsed"},
    }

    // Each mounted session owns its queue. A failed read does not block siblings.
    function loadMissing(sessions, ids, onFailure) {
      let disposed = false
      async function load() {
        for (const id of ids) {
          if (disposed) return
          try { await sessions.refreshProjections(id) }
          catch { if (!disposed) onFailure() }
        }
      }
      void load()
      return () => { disposed = true }
    }

    function registerTree(scope, Panel, Title, Icon) {
      const releases = []
      function cleanup() {
        while (releases.length) {
          try { releases.pop()() } catch { /* Continue releasing independent seats. */ }
        }
      }
      try {
        releases.push(scope.locale.register(treeKey, dictionaries))
        const t = scope.locale.bind(treeKey)
        const title = () => t('title')
        const seat = (name, component) => scope.slots.inject(name, () =>
          scope.slots.register({ name, key: treeKey, locale: treeKey }, component))
        releases.push(seat(tab, Panel))
        releases.push(seat(tab + '.title', Title))
        releases.push(scope.sidebarRightTabs.register({
          id: treeKey, kind: treeKey, title, icon: Icon,
          guide: [{ id: treeKey, order: 210, title, description: () => t('guide'), icon: Icon }],
        }))
      } catch {
        cleanup()
        console.warn('Agent Monitor: optional delegation tree unavailable')
      }
      return cleanup
    }

    function elapsed({ start, end, status }, now) {
      const until = end ?? (status === 'running' ? now : undefined)
      if (!Number.isFinite(start) || !Number.isFinite(until) || start < 0 || until < start) return '—'
      const seconds = Math.floor((until - start) / 1000)
      const pair = n => String(n).padStart(2, '0')
      const clock = `${pair(Math.floor(seconds / 60) % 60)}:${pair(seconds % 60)}`
      return seconds < 3600 ? clock : `${Math.floor(seconds / 3600)}:${clock}`
    }

    function describe(row, locale) {
      const text = locale === 'zh' ? locales.zh : locales.en
      const custom = typeof row.name === 'string' && row.name.trim() || text.missing
      const names = new Map([
        ['agy', ['agy', 'Antigravity CLI (agy)']], ['codex', ['Codex CLI', 'OpenAI Codex CLI']],
        ['builtin', text.builtin], ['codebuddy', text.codebuddy], ['codebuddy_intl', text.codebuddy_intl],
      ])
      const [label, full] = names.get(row.cli) ?? [custom, custom]
      const status = Object.hasOwn(text.states, row.status) ? text.states[row.status] : text.states.unknown
      const model = typeof row.model === 'string' && row.model.trim() || text.missing
      return { label, full, model, status, text }
    }

    // This is a keyed slot, not a list. Compose the stock entry with its own
    // bindings. Never take an empty cell or replace a different plugin's controls.
    function decorate(slots, compose) {
      let current, dispose
      function sync() {
        const native = slots.entries(slot).find(entry => entry.options.key === key && entry.component !== current)
        if (native === previous) return
        dispose?.()
        previous = native
        dispose = current = undefined
        if (!native || native.children || native.store || (native.options.priority ?? 0) !== 0) return
        if (native.module && native.module !== '@deepseek-ai/dsh-client-ui-subagent') return
        current = compose(native.component)
        dispose = slots.register({
          name: slot, key, priority: -1, inject: native.inject, locale: native.locale,
        }, current)
      }
      let previous
      sync()
      const off = slots.subscribe(slot, sync)
      return () => { off(); dispose?.() }
    }

    function apply(ctx) {
      const React = require('react')
      const h = React.createElement
      const chip = {
        width: 'auto', maxWidth: '9em', height: 20, margin: 0, padding: '0 5px', borderRadius: 6,
        color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-interactive-bg-hover)',
        fontSize: 11, fontWeight: 500, lineHeight: '18px', whiteSpace: 'nowrap',
      }
      const card = {
        position: 'fixed', inset: 'auto', margin: 0, padding: '10px 12px', borderRadius: 10,
        boxSizing: 'border-box', width: 'min(260px, 100vw - 16px)', overflowWrap: 'anywhere',
        background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)',
        border: '1px solid var(--dsw-alias-border-l2)', fontSize: 13, lineHeight: 1.55,
      }

      function Badge({ sessionId, itemId, useSessions }) {
        const row = useSessions(state => execution(state, sessionId, itemId))
        const id = React.useId()
        const anchor = React.useRef(null)
        const pop = React.useRef(null)
        const [open, setOpen] = React.useState(false)
        const [, tick] = React.useReducer(n => n + 1, 0)
        const live = open && row?.status === 'running' && Number.isFinite(row.start) && row.end == null
        React.useEffect(() => {
          if (!live) return
          const timer = setInterval(tick, 1000)
          return () => clearInterval(timer)
        }, [live])

        // Native top layer avoids clipping by a scrolling panel. Only measure
        // this button and its own popover, keeping the entire row clear.
        React.useLayoutEffect(() => {
          if (!open) return
          const node = pop.current
          const view = node.ownerDocument.defaultView
          function place() {
            const rect = anchor.current.getBoundingClientRect()
            const below = view.innerHeight - rect.bottom
            const above = rect.top > below
            node.style.maxHeight = `${Math.max(0, Math.max(below, rect.top) - 16)}px`
            node.style.top = `${above ? rect.top - node.offsetHeight - 7 : rect.bottom + 7}px`
            node.style.left = `${Math.max(8, Math.min(rect.right, view.innerWidth - 8) - node.offsetWidth)}px`
          }
          place()
          view.addEventListener('resize', place)
          view.addEventListener('scroll', place, true)
          return () => {
            view.removeEventListener('resize', place)
            view.removeEventListener('scroll', place, true)
          }
        }, [open, row])

        const { label, full, model, status, text } = describe(row ?? {}, ctx.locale.getSnapshot().active)
        const cost = useSessions(state => open ? costText(costs(state, sessionId, itemId), text) : undefined)
        function escape(event) {
          if (event.key !== 'Escape' || !open || event.nativeEvent.isComposing) return
          event.preventDefault()
          event.stopPropagation()
          pop.current.hidePopover()
          anchor.current.focus({ preventScroll: true })
        }
        const field = (name, value) => h('span', { style: { display: 'block' } },
          h('span', { style: { color: 'var(--dsw-alias-label-secondary)' } }, name, ' · '), value)
        return h(React.Fragment, null,
          h('button', {
            ref: anchor, type: 'button', style: chip, popoverTarget: id, onKeyDown: escape,
            'aria-label': `${label} · ${text.details} · ${full}`, 'aria-expanded': open,
            'aria-controls': id, 'aria-describedby': open ? id : undefined,
          }, h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' } }, label)),
          h('span', {
            id, ref: pop, popover: 'auto', style: card, role: 'group', 'aria-label': text.details,
            onKeyDown: escape, onToggle: event => setOpen(event.currentTarget.matches(':popover-open')),
          }, h('strong', null, full), field(text.model, model), field(text.status, status),
          field(text.elapsed, elapsed(row ?? {}, Date.now())),
          cost && h('span', { style: { display: 'block' }, 'data-agent-cost': '' }, cost)))
      }

      ctx.slots.inject(slot, () => decorate(ctx.slots, Native => function Actions(props) {
        return h(React.Fragment, null,
          h(Badge, { ...props, key: `${props.sessionId}:${props.itemId}` }), h(Native, props))
      }))

      // The guide is opt-in. Do not open, close, or retain tabs across sessions.
      ctx.inject?.(['sidebarRightTabs', 'sessions', 'uiSession.sessionStatus'], scope => {
        function Icon({ size = 16, className } = {}) {
          return h('svg', { width:size, height:size, className, viewBox:'0 0 20 20', stroke:'currentColor', fill:'none', strokeWidth:1.6, 'aria-hidden':true },
            h('circle', { cx:4, cy:4, r:2.1 }), h('path', { d:'M4 6v7a3 3 0 0 0 3 3h3M4 9h6' }),
            h('rect',{ x:10,y:6.8,width:8,height:4.4,rx:1.5 }), h('rect',{ x:10,y:13.8,width:8,height:4.4,rx:1.5 }))
        }
        function Title({ t }) {
          return h(React.Fragment, null, h(Icon, { size: 15 }), ' ', t('title'))
        }
        const muted = { color: 'var(--dsw-alias-label-secondary)', fontSize: 12 }
        const divider = '1px solid var(--dsw-alias-border-l1)'
        function Branch({ row, now, t }) {
          const info = describe(row, scope.locale.getSnapshot().active)
          const running = row.status === 'running'
          return h('details', { style: { borderBottom: divider, paddingBlock: 10,
            paddingInlineStart: Math.min(row.depth, 6) * 12 } },
            h('summary', { style: { cursor: 'pointer' } },
              h('strong', null, row.path), ' · ', info.status,
              h('div', { style: muted }, info.label, ' · ', t('elapsed'), ' ', elapsed(row, now)),
              (running || row.total > 0) && h('progress', { 'aria-label': t('progress'),
                style: { width: '100%', height: 6, accentColor: 'var(--dsw-alias-brand-primary)' },
                ...(row.total ? { max: row.total, value: row.done } : {}) })),
            h('div', null, t('backend'), ' · ', info.full),
            h('div', null, t('model'), ' · ', info.model),
            row.costs && h('div', { 'data-agent-cost': '' }, costText(row.costs, info.text)),
            row.total > 0 && h('div', null, t('progress'), ' · ', row.done, '/', row.total))
        }
        function Tree({ sessionId, useSessions, useSessionStatus, t }) {
          const projectionsBySession = useSessions(s => s.projectionsBySession)
          const byId = useSessions(s => s.byId)
          const statuses = useSessionStatus(s => s)
          const { rows, needed, loading, partial } = React.useMemo(() =>
            collect(sessionId, { projectionsBySession, byId }, statuses),
          [sessionId, projectionsBySession, byId, statuses])
          const count = rows.filter(row => row.status === 'running').length
          const [now, tick] = React.useState(Date.now)
          const [failed, fail] = React.useState(false)
          const lookup = JSON.stringify(needed)
          React.useEffect(() => loadMissing(scope.sessions, JSON.parse(lookup), () => fail(true)), [lookup])
          React.useEffect(() => {
            if (!count) return
            tick(Date.now())
            const timer = setInterval(() => tick(Date.now()), 1000)
            return () => clearInterval(timer)
          }, [count])
          const note = partial || failed ? 'partial' : loading || needed.length ? 'loading' : !rows.length ? 'empty' : null
          return h('section', { 'aria-label': t('title'), style: { boxSizing: 'border-box', height: '100%',
            overflow: 'auto', overflowWrap: 'anywhere', paddingInline: 14, fontSize: 13, lineHeight: 1.6,
            color: 'var(--dsw-alias-label-primary)' } },
            h('header', { style: { paddingBlock: 10, borderBottom: divider } },
              h('strong', null, t('scope')), ' · ', t('total'), ' ', rows.length, ' · ', t('running'), ' ', count),
            note && h('p', { role: 'status', style: muted }, t(note)),
            rows.map(row => h(Branch, { key: row.id, row, now, t })))
        }
        function Panel(props) { return h(Tree, { ...props, key: props.sessionId }) }
        scope.effect(() => registerTree(scope, Panel, Title, Icon))
      })
    }

    return { inject: ['slots', 'locale'], apply, execution, costs, costText, describe, elapsed, decorate, collect, loadMissing, registerTree }
  },
})
