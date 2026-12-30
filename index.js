// Parent-session projection. No process inspection, transcript reads or live-only state.
export const inject = ['sessionProjections']

const record = x => x !== null && typeof x === 'object' && !Array.isArray(x)
const id = x => typeof x === 'string' && x.length > 0 && x.length <= 256 && !/[\s/\\]/u.test(x) && !(x in Object.prototype)
const integer = x => Number.isSafeInteger(x) && x >= 0
const identifier = x => typeof x === 'string' && /^[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,95}$/u.test(x)
  && !/^(?:sk-|gh[oprsu]_|github_pat_|Bearer|AKIA)|\.(?:exe|cmd|ps1|bat|sh)$/i.test(x)
const sibling = x => typeof x === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(x)
const known = new Map([
  ['antigravity', 'agy'], ['agy', 'agy'], ['codex', 'codex'], ['subagent_codex', 'codex'],
  ['codebuddy', 'codebuddy'], ['codebuddy_intl', 'codebuddy_intl'],
])

// Keep only routing metadata, never the input, description, prompt or result text.
function route(tool, args) {
  if (typeof args === 'string') {
    try { args = JSON.parse(args) } catch { args = null }
  }
  const backend = args?.runtime ?? (tool === 'subagent_oar' ? null : tool)
  const cli = known.get(backend) ?? 'unknown'
  const legacyAck = known.has(tool) || ['subagent', 'subagent_fork', 'subagent_oar'].includes(tool)
  const route = { cli, legacyAck }
  if (cli === 'unknown' && identifier(backend) && !['subagent', 'subagent_fork'].includes(backend)) {
    route.name = backend
  }
  // Requested model, not an assertion about the serving model.
  if (identifier(args?.model)) route.model = args.model
  return route
}

function put(state, child, row) {
  const { owner, rows } = state.view
  return { ...state, view: { owner, rows: { ...rows, [child]: row } } }
}

function catalog(state, data, time) {
  const child = data.childId
  if (!id(child) || child === state.view.owner || Object.hasOwn(state.view.rows, child)) return state
  const local = data.mode === 'continuable' || data.mode === 'one-shot'
  const start = integer(data.childCreatedAt) ? data.childCreatedAt : time
  const row = { cli: local ? 'builtin' : 'unknown', status: 'unknown' }
  if (integer(start)) row.start = start
  // DSH v3 reserves sibling names before creating a child. Never join by label or order.
  if (sibling(data.name)) {
    const unique = !Object.hasOwn(state.children, data.name)
    state = { ...state, children: { ...state.children, [data.name]: unique ? child : null } }
  }
  return put(state, child, row)
}

function activate(state, info, meta, content) {
  // Some bridges only render the standard acknowledgement. Never search prose.
  const name = meta?.kind === 'activation' ? meta.name
    : meta == null && info.legacyAck && Array.isArray(content) && content.length === 1
      && content[0]?.type === 'text' && typeof content[0].text === 'string'
      ? /^started subagent ([a-z][a-z0-9-]{0,31})$/.exec(content[0].text)?.[1] : null
  if (!sibling(name) || !Object.hasOwn(state.children, name)) return state
  const child = state.children[name]
  if (!child) return state
  const row = state.view.rows[child]
  const next = { ...row }
  if (row.cli === 'unknown') {
    next.cli = info.cli
    if (info.name) next.name = info.name
  }
  if (info.model) next.model = info.model
  // The child may have settled before a parallel batch committed this receipt.
  if (!state.settled[child]) next.status = 'running'
  return put(state, child, next)
}

function nativeResult(state, event) {
  const { message, error, meta } = event.data
  const callId = message?.toolCallId ?? message?.source?.callId
  const sources = event.sourceEventSeqs
  const matches = state.calls.filter(call => sources?.length
    ? sources.length === 1 && call.seq === sources[0] : call.callId && call.callId === callId)
  if (matches.length !== 1) return state
  const [call] = matches
  const rest = { ...state, calls: state.calls.filter(c => c !== call) }
  if (error || message?.isError || (call.callId && callId && call.callId !== callId)) return rest
  return activate(rest, call.route, meta, message?.content)
}

function outcome(reason) {
  switch (reason) {
    case 'completed': return 'done'
    case 'aborted': return 'stopped'
    case 'refusal': case 'max-tokens': case 'error': return 'failed'
    default: return 'unknown'
  }
}

function settle(state, source, time) {
  if (source?.kind !== 'subagent-settled') return state
  const child = source.senderSessionId
  if (!id(child) || !Object.hasOwn(state.view.rows, child) || state.settled[child]) return state
  const row = { ...state.view.rows[child], status: outcome(source.stopReason) }
  if (integer(time)) row.end = time
  const provider = source.platformBilling?.provider
  if (row.cli !== 'builtin' && (provider === 'codebuddy' || provider === 'codebuddy_intl')) {
    row.cli = provider
    delete row.name
  }
  return put({ ...state, settled: { ...state.settled, [child]: true } }, child, row)
}

function fold(state, event) {
  const { type, seq, data, time } = event
  if (!integer(seq) || seq < state.skip || !record(data)) return state
  switch (type) {
    case 'subagent/catalog': return catalog(state, data, time)
    case 'tool/call': {
      if (!identifier(data.name) || data.name === 'run_code') return state
      const call = { seq, callId: id(data.callId) ? data.callId : null, route: route(data.name, data.arguments) }
      return { ...state, calls: [...state.calls, call] }
    }
    case 'tool/result': return nativeResult(state, event)
    case 'turn/end': return state.calls.length ? { ...state, calls: [] } : state
    // Each PTC outcome repeats its own normalized arguments; neither dispatch order
    // nor the shared rootCallId identifies a child. Start alone proves no activation.
    case 'tool/ptc-dispatch':
      if (data.isError || data.error || !identifier(data.name)) return state
      return activate(state, route(data.name, data.arguments), data.meta, data.content)
    case 'agent/inbox/spliced':
      if (!Array.isArray(data.inserted)) return state
      return data.inserted.reduce((s, m) => settle(s, m?.source, time), state)
    case 'user/message': return event.sourceEventSeqs?.length ? state : settle(state, data.source, time)
    default: return state
  }
}

const validRoute = r => record(r) && ['unknown', 'builtin', 'agy', 'codex', 'codebuddy', 'codebuddy_intl'].includes(r.cli)
  && (r.name === undefined || identifier(r.name)) && (r.model === undefined || identifier(r.model))
const viewSchema = { parse(view) {
  if (!record(view) || !id(view.owner) || !record(view.rows) || Object.keys(view).length !== 2
    || !Object.entries(view.rows).every(([key, r]) => id(key) && validRoute(r)
      && ['unknown', 'running', 'failed', 'done', 'stopped'].includes(r.status)
      && (r.start === undefined || integer(r.start)) && (r.end === undefined || integer(r.end))
      && Object.keys(r).every(k => ['cli', 'name', 'model', 'status', 'start', 'end'].includes(k)))) {
    throw new Error('Invalid subagent execution view')
  }
  return view
} }
const stateSchema = { parse(state) {
  if (!integer(state?.skip) || !record(state.children) || !record(state.settled) || !Array.isArray(state.calls)
    || !state.calls.every(c => integer(c?.seq) && validRoute(c.route) && (c.callId === null || id(c.callId)))) {
    throw new Error('Invalid subagent execution checkpoint')
  }
  viewSchema.parse(state.view)
  if (!Object.entries(state.children).every(([name, child]) => sibling(name)
    && (child === null || (id(child) && Object.hasOwn(state.view.rows, child))))) throw new Error('Invalid catalog')
  return state
} }

export async function apply(ctx) {
  await ctx.sessionProjections.register({
    key: 'subagentExecution', stateVersion: 1, stateSchema,
    init: (header, skip = 0) => ({
      skip, view: { owner: header.id, rows: {} }, children: {}, settled: {}, calls: [],
    }),
    apply: fold,
    wire: { summary: true, viewSchema, view: state => state.view },
  })
}
