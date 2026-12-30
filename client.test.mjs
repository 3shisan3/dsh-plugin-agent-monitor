import assert from 'node:assert/strict'
import test from 'node:test'

// Only capture the module registration. No browser, renderer, or DOM required.
let registration
globalThis.__ModuleLoader__ = { load(entry) { registration = entry } }
try {
  await import('./client.js')
} finally {
  delete globalThis.__ModuleLoader__
}
assert.equal(registration.id, '@3shisan3/dsh-plugin-agent-monitor')
const { describe, elapsed, execution, decorate } = registration.factory()

test('short labels distinguish both CodeBuddy editions without opening details', () => {
  for (const [cli, label, full] of [
    ['agy', 'agy', 'Antigravity CLI (agy)'],
    ['codebuddy_intl', 'CodeBuddy 国际', 'CodeBuddy 国际版'],
    ['codebuddy', 'CodeBuddy 国内', 'CodeBuddy 国内版'],
    ['codex', 'Codex CLI', 'OpenAI Codex CLI'],
    ['builtin', '内置', 'DSH 内置智能体'],
  ]) {
    const info = describe({ cli, name: 'ignored' }, 'zh')
    assert.equal(info.label, label)
    assert.equal(info.full, full)
  }
  assert.equal(describe({ cli: 'codebuddy_intl' }, 'en').label, 'CodeBuddy Intl')
  assert.equal(describe({ cli: 'codebuddy' }, 'en').label, 'CodeBuddy CN')
})

test('custom tools, runtimes and generic ACP keep their reported name', () => {
  for (const name of ['ACP', 'Bright Agent', 'acp.example', 'oar-runner', '星河']) {
    const info = describe({ cli: 'unknown', name, model: 'suite/model', status: 'failed' }, 'en')
    assert.equal(info.label, name)
    assert.equal(info.full, name)
    assert.equal(info.model, 'suite/model')
    assert.equal(info.status, 'Failed')
  }
  assert.equal(describe({ cli: 'unknown', name: '  ' }, 'zh').label, '未回传')
  assert.equal(describe({ cli: 'agy' }, 'en').model, 'Not reported')
})

test('lookup follows only reachable catalogs, checks direct owner and supports summary values', () => {
  const row = { cli: 'codex', status: 'running' }
  const record = { owner: 'branch', rows: { child: row } }
  const values = { subagentCatalog: [{ id: 'root' }, { id: 'child', mode: 'external' }] }
  const branch = { id: 'branch' }
  const state = {
    projectionsBySession: {
      root: { values: { subagentCatalog: [branch] } }, branch: { values },
      unrelated: { get values() { assert.fail('unrelated projection read') } },
    },
    byId: { branch: { projectionValues: { subagentExecution: record } } },
  }
  assert.equal(execution(state, 'root', 'child'), row)
  values.subagentExecution = { ...record, owner: 'wrong' }
  assert.equal(execution(state, 'root', 'child'), undefined)
  values.subagentExecution = record
  assert.equal(execution(state, 'branch', 'child'), row)
  assert.equal(execution(state, 'root', 'missing'), undefined)
  branch.mode = 'external'
  assert.equal(execution(state, 'root', 'child'), undefined)
})

test('elapsed time runs only for live rows and never invents a missing end', () => {
  assert.equal(elapsed({ start: 0, status: 'running' }, 61001), '01:01')
  assert.equal(elapsed({ start: 100, end: 3602100, status: 'done' }, 9999999), '1:00:02')
  assert.equal(elapsed({ start: 1, status: 'stopped' }, 2000), '—')
  assert.equal(elapsed({ start: 2, end: 1 }, 5000), '—')
})

test('stock actions keep their bindings across load, reload and disposal', () => {
  const native = {
    component: Symbol('native actions'), options: { key: 'subagents' },
    module: '@deepseek-ai/dsh-client-ui-subagent', inject: () => ({}), locale: 'subagent',
  }
  let update, registered
  const entries = []
  const slots = {
    entries: () => entries,
    subscribe(_, callback) { update = callback; return () => { update = undefined } },
    register(options, component) {
      registered = { options, component }
      entries.unshift(registered)
      return () => { entries.shift() }
    },
  }
  const stop = decorate(slots, original => ({ original }))
  assert.equal(entries.length, 0)
  entries.push(native)
  update()
  update()
  assert.equal(entries.length, 2)
  assert.equal(registered.component.original, native.component)
  assert.equal(registered.options.inject, native.inject)
  assert.equal(registered.options.locale, native.locale)
  assert.equal(registered.options.key, native.options.key)
  entries.pop()
  update()
  assert.equal(entries.length, 0)
  entries.push(native)
  update()
  stop()
  assert.deepEqual(entries, [native])
  assert.equal(update, undefined)
})
