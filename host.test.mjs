import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, inject } from './index.js'

let unit
await apply({ sessionProjections: { async register(def) { unit = def } } })
const init = (id = 'parent', skip = 0) => unit.init({ id }, skip)
const view = state => unit.wire.viewSchema.parse(unit.wire.view(state))
const event = (type, data, seq, extra = {}) => ({ type, data, seq, time: 100 + seq, ...extra })
const catalog = (seq, childId, name, mode = 'external') => event('subagent/catalog', {
  childId, childCreatedAt: 100, name, version: 3, mode, label: 'PRIVATE',
}, seq)
const receipt = name => ({ kind: 'activation', name })
const ptc = (seq, sub, tool, name, args = {}) => event('tool/ptc-dispatch', {
  rootCallId: 'root', parentCallId: 'root', subCallId: `root:ptc:${sub}`, name: tool,
  arguments: { prompt: 'PRIVATE', description: 'PRIVATE', ...args },
  content: [], isError: false, meta: receipt(name),
}, seq)
const settled = (senderSessionId, stopReason) => ({
  source: { kind: 'subagent-settled', senderSessionId, stopReason, form: 'notice', summary: 'PRIVATE' },
})
const fold = (s, ...events) => events.reduce(unit.apply, s)

test('registers only the native summary; pending calls are not published', () => {
  assert.deepEqual(inject, ['sessionProjections'])
  assert.equal(unit.key, 'subagentExecution')
  assert.equal(unit.wire.summary, true)
  const s = init()
  assert.deepEqual(view(s), { owner: 'parent', rows: {} })
  const pending = fold(s, event('tool/call', { name: 'custom', callId: 'call', arguments: '{' }, 1))
  assert.equal(view(s), view(pending))
  assert.deepEqual(fold(pending, event('turn/end', {}, 2)), s)
})

test('parallel PTC: reverse catalog order, auto names, one root, early settlement', () => {
  const inputs = [ptc(10, 1, 'subagent_oar', 'one', { runtime: 'antigravity' }),
    ptc(8, 2, 'codebuddy_intl', 'two'), ptc(11, 3, 'codebuddy', 'three'), ptc(9, 4, 'subagent_codex', 'four')]
  const s = fold(init(), ...inputs.map(({ data }, i) => event('tool/ptc-dispatch-start', {
    name: data.name, subCallId: data.subCallId, arguments: data.arguments, rootCallId: 'root', parentCallId: 'root',
  }, i)), catalog(4, 'd', 'four'), catalog(5, 'c', 'three'), catalog(6, 'b', 'two'), catalog(7, 'a', 'one'))
  const early = fold(s, inputs[1], inputs[3], event('agent/inbox/spliced', { inserted: [settled('a', 'completed')] }, 10))
  const final = fold(early, { ...inputs[0], seq: 11 }, { ...inputs[2], seq: 12 },
    event('agent/inbox/spliced', { inserted: [settled('c', 'aborted'), settled('d', 'error')] }, 13))
  assert.deepEqual(view(final).rows, {
    a: { cli: 'agy', start: 100, status: 'done', end: 110 },
    b: { cli: 'codebuddy_intl', start: 100, status: 'running' },
    c: { cli: 'codebuddy', start: 100, status: 'stopped', end: 113 },
    d: { cli: 'codex', start: 100, status: 'failed', end: 113 },
  })
  assert.doesNotMatch(JSON.stringify(final), /PRIVATE/)
  assert.equal(fold(final, event('user/message', settled('a', 'completed'), 14, { sourceEventSeqs: [10] })), final)
})

test('native calls use source seq across duplicate call IDs and JSON checkpoints', () => {
  const call = (seq, name, args) => event('tool/call', { name, callId: 'same', arguments: JSON.stringify(args) }, seq)
  const result = (seq, source, name) => event('tool/result', { message: { toolCallId: 'same' }, meta: receipt(name) },
    seq, { sourceEventSeqs: [source] })
  const s = fold(init(), call(0, 'subagent', { model: 'test-1.2', prompt: 'PRIVATE' }),
    call(1, 'subagent_oar', { runtime: 'codex' }), catalog(2, 'a', 'one'), catalog(3, 'b', 'two', 'continuable'))
  assert.doesNotMatch(JSON.stringify(s), /PRIVATE/)
  const restored = unit.stateSchema.parse(JSON.parse(JSON.stringify(s)))
  const rows = view(fold(restored, result(4, 1, 'one'), result(5, 0, 'two'))).rows
  assert.equal(rows.a.cli, 'codex')
  assert.deepEqual(rows.b, { cli: 'builtin', model: 'test-1.2', start: 100, status: 'running' })
})

test('no cross-parent or inherited associations, even for identical names', () => {
  const a = fold(init('first'), catalog(0, 'a', 'one'), ptc(1, 1, 'codebuddy', 'one'))
  const b = fold(init('second', 2), catalog(0, 'a', 'one'), ptc(1, 1, 'codebuddy', 'one'),
    catalog(2, 'b', 'one'), ptc(3, 1, 'codebuddy_intl', 'one'), event('user/message', settled('a', 'completed'), 4))
  assert.deepEqual(view(b), { owner: 'second', rows: { b: { cli: 'codebuddy_intl', status: 'running', start: 100 } } })
  assert.equal(view(a).rows.a.cli, 'codebuddy')
})

test('custom tools and runtimes are identifiers, not guesses based on prompt or provider', () => {
  for (const [tool, args, name] of [['alpha_acp', {}, 'alpha_acp'], ['acp', {}, 'acp'],
    ['subagent_oar', { runtime: 'other.2' }, 'other.2'], ['subagent_oar', {}, undefined],
    ['subagent_oar', { runtime: '../PRIVATE', model: 'PRIVATE --flag' }, undefined]]) {
    const s = fold(init(), catalog(1, 'a', 'one'), ptc(2, 1, tool, 'one', args))
    const row = view(s).rows.a
    assert.equal(row.name, name)
    assert.equal(row.cli, 'unknown')
    assert.equal(row.model, undefined)
    assert.doesNotMatch(JSON.stringify(s), /PRIVATE/)
  }
})

test('missing or mismatched receipts, failures and historical notices stay unknown', () => {
  const s = fold(init(), event('subagent/catalog', {}, 0), catalog(1, 'a', 'one'),
    ptc(2, 1, 'codebuddy', 'other', { name: 'one' }), event('tool/ptc-dispatch', {
      name: 'codebuddy', meta: receipt('one'), isError: true,
    }, 3), event('agent/inbox/spliced', { inserted: [null, {}, settled('a')] }, 4))
  assert.deepEqual(view(s).rows, { a: { cli: 'unknown', status: 'unknown', start: 100, end: 104 } })
  assert.throws(() => unit.wire.viewSchema.parse({ owner: 'a', rows: { b: { cli: 'agy', status: 'done', prompt: 'x' } } }))
})

test('only delegation tools may use the exact legacy rendered receipt', () => {
  const result = name => event('tool/ptc-dispatch', { name, arguments: { runtime: 'antigravity' },
    content: [{ type: 'text', text: 'started subagent one' }], isError: false }, 1)
  const s = fold(init(), catalog(0, 'a', 'one'))
  assert.equal(fold(s, result('read')), s)
  assert.equal(view(fold(s, result('subagent_oar'))).rows.a.cli, 'agy')
})

test('structured billing distinguishes ACP variants without disclosing usage', () => {
  const notice = settled('a', 'refusal')
  notice.source.platformBilling = { provider: 'codebuddy_intl', credits: 12 }
  const s = fold(init(), catalog(0, 'a', 'one'), ptc(1, 1, 'acp', 'one'), event('user/message', notice, 2))
  assert.deepEqual(view(s).rows.a, { cli: 'codebuddy_intl', status: 'failed', start: 100, end: 102 })
})
