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
        details: '执行详情', model: '模型（执行记录）', elapsed: '耗时', status: '状态',
        states: { running: '运行中', done: '已完成', failed: '失败', stopped: '已停止', unknown: '未知' },
      },
      en: {
        codebuddy_intl: ['CodeBuddy Intl', 'CodeBuddy International'],
        codebuddy: ['CodeBuddy CN', 'CodeBuddy China'],
        builtin: ['Built-in', 'DSH built-in agent'], missing: 'Not reported',
        details: 'Execution details', model: 'Model (execution record)', elapsed: 'Elapsed', status: 'Status',
        states: { running: 'Running', done: 'Done', failed: 'Failed', stopped: 'Stopped', unknown: 'Unknown' },
      },
    }

    // Follow the same descendant tree as the panel. A row belongs to its direct
    // parent, not necessarily to the open session. Do not scan unrelated sessions.
    function execution(state, sessionId, itemId) {
      const visited = new Set([sessionId])
      function visit(owner) {
        const values = state.projectionsBySession[owner]?.values
        for (const child of values?.subagentCatalog ?? []) {
          if (visited.has(child.id)) continue
          visited.add(child.id)
          if (child.id === itemId) {
            const data = values.subagentExecution ?? state.byId[owner]?.projectionValues?.subagentExecution
            if (data?.owner !== owner || !data.rows || !Object.hasOwn(data.rows, itemId)) return
            return data.rows[itemId]
          }
          if (child.mode !== 'external' && state.byId[child.id]?.formatStatus !== 'migration-required') {
            const row = visit(child.id)
            if (row) return row
          }
        }
      }
      return visit(sessionId)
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
          field(text.elapsed, elapsed(row ?? {}, Date.now()))))
      }

      ctx.slots.inject(slot, () => decorate(ctx.slots, Native => function Actions(props) {
        return h(React.Fragment, null,
          h(Badge, { ...props, key: `${props.sessionId}:${props.itemId}` }), h(Native, props))
      }))
    }

    return { inject: ['slots', 'locale'], apply, execution, describe, elapsed, decorate }
  },
})
