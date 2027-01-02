import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate as flushed } from 'node:timers/promises'
import { apply } from './index.js'
const dir = new URL('./', import.meta.url)
const text = name => readFileSync(new URL(name, dir), 'utf8')
const json = file => JSON.parse(text(file))
let mod, projection
globalThis.__ModuleLoader__ = { load(value) { mod = value } }
try { await import(new URL('client.js', dir)) } finally { delete globalThis.__ModuleLoader__ }
const api = mod.factory(() => assert.fail('eager import'))
await apply({ sessionProjections: { register(p) { projection = p } } })
const ready = (subagentCatalog, extra = {}) => ({state: 'ready', values: {subagentCatalog, ...extra}})
const child = (id, mode = 'continuable', name = id) => ({id, mode, name, createdAt: 500})

test('one private package, original patch, engine and loader, no old namespace', () => {
  const pkg = json('package.json')
  assert.equal(pkg.name, '@3shisan3/dsh-plugin-agent-monitor')
  assert.equal(pkg.engines.dsh, '^0.3.0-rc.4 || ^0.4.1-alpha.2')
  assert.equal(pkg.dependencies, undefined)
  assert.equal(mod.id, pkg.name)
  assert.equal(projection.key, 'subagentExecution')
  assert.deepEqual(json('cordis.patch.yml'), [{insert: [{id: mod.id + ':monitor', name: mod.id, config: {}}]}])
  assert.doesNotMatch(text('client.js') + text('index.js'), /d204c31d|openTab|closeIn|fetch\(|localStorage|innerHTML|require\(['"]@/)
})

test('native and PTC activations: settlement wins, no text leaks', () => {
  let s = projection.init({id:'root'})
  let seq = 0
  function run(type, data) { s = projection.apply(s, {seq: ++seq, time: seq * 1000, type, data}) }
  run('tool/call', {name:'subagent_oar', callId:'c', arguments: {runtime:'antigravity', prompt:'SENTINEL', model:'sample'}})
  run('subagent/catalog', {childId:'a', name:'first', mode:'external'})
  run('user/message', {source:{kind:'subagent-settled', senderSessionId:'a', stopReason:'completed'}})
  run('tool/result', {message:{toolCallId:'c'}, meta:{kind:'activation', name:'first'}})
  run('subagent/catalog', {childId:'b', name:'second', mode:'external'})
  run('tool/ptc-dispatch', {name:'codebuddy_intl', meta:{kind:'activation',name:'second'}})
  const view = projection.wire.view(projection.stateSchema.parse(s))
  assert.equal(view.rows.a.status, 'done')
  assert.equal(view.rows.a.model, 'sample')
  assert.equal(view.rows.a.cli, 'agy')
  assert.equal(view.rows.b.cli, 'codebuddy_intl')
  assert.doesNotMatch(JSON.stringify(s), /SENTINEL/)
  assert.throws(() => projection.wire.viewSchema.parse({...view, rows:{a:{...view.rows.a, prompt:'x'}}}))
})

test('inline composition keeps native controls and releases both bindings', () => {
  const events = []
  const native = {options:{key:'subagents'}, component: 42, locale:'native'}
  const slots = { entries: () => [native], subscribe: () => () => events.push('off'),
    register(o,c) { events.push(o.locale, o.priority, c); return () => events.push('gone') } }
  api.decorate(slots, c => c)()
  assert.deepEqual(events, ['native',-1,42,'off','gone'])
  native.module = 'third-party'
  api.decorate(slots, () => assert.fail())()
})

test('inline bilingual labels and elapsed fallback', () => {
  assert.equal(api.describe({cli:'codebuddy_intl'},'zh').label,'CodeBuddy 国际')
  assert.equal(api.describe({cli:'builtin'},'en').label,'Built-in')
  assert.equal(api.elapsed({start:0,status:'running'},3661000),'1:01:01')
  assert.equal(api.elapsed({start:2,end:1},100),'—')
})

test('preorder, direct owner, current session only, external leaf, counts not content', () => {
  const row = {cli:'codex',status:'running'}
  const snapshots = {
    root: ready([child('a'),child('b','one-shot')]),
    a: ready([child('e','external','named')],{todos:[{status:'completed',content:'SENTINEL'}],
      subagentExecution:{owner:'a',rows:{e:row}}}),
    b: ready([]),
    get e() { throw Error('external read') }, get unrelated() { throw Error('unrelated read') },
  }
  const state = {projectionsBySession:snapshots}
  const result = api.collect('root',state,new Map([['a',{running:true}]]))
  assert.deepEqual(result.rows.map(r => [r.path,r.depth,r.status]), [['a',0,'running'],['a/named',1,'unknown'],['b',0,'unknown']])
  assert.equal(result.rows[0].done,1)
  assert.doesNotMatch(JSON.stringify(result),/SENTINEL/)
  assert.equal(api.execution(state,'root','e'),row)
  snapshots.a.values.subagentExecution.owner = 'other'
  assert.equal(api.execution(state,'root','e'),undefined)
  assert.deepEqual(api.collect('b',state).rows,[])
})

test('cycles, invalid entries, duplicates and migration never escape the catalog', () => {
  const result = api.collect('root',{projectionsBySession:{
    root:ready([null, child('constructor'),child('x'),child('x'),child('y'),child('m'),child('z')]),
    x: ready([child('root')]), y:{state:'error'}, m:{state:'migration-required'}, z:ready({}),
  }})
  assert.equal(result.partial,true)
  assert.equal(result.rows.length,4)
  assert.deepEqual(result.needed,[])
})

test('lazy reads skip loading, external and already loaded sessions', () => {
  const result = api.collect('r',{projectionsBySession:{r:ready([child('a'),child('b'),child('e','external')]), b:{state:'loading'}}})
  assert.deepEqual(result.needed,['a'])
  assert.equal(result.loading,true)
})

test('queue cancels stale reads after unmount and handles sibling failure', async () => {
  const seen = []
  const sessions = {async refreshProjections(id) {seen.push(id); if (id === 'x') throw Error('synthetic')}}
  const load = () => api.loadMissing(sessions,['x','y'],() => seen.push('failed'))
  load()()
  await flushed()
  assert.deepEqual(seen,['x'])
  const stop = load()
  await flushed()
  stop()
  assert.deepEqual(seen,['x','x','failed','y'])
})

function registry(fail) {
  const seen = [], gone = []
  let dictionaries, definition
  const track = name => {seen.push(name); return () => {gone.push(name); if(name === 'tabs') throw Error('dispose')}}
  const dispose = api.registerTree({
    locale:{register(ns,d) {dictionaries=d; return track(ns)}, bind: () => key => dictionaries.en[key]},
    slots:{inject: (name, cb) => cb(), register: opts => track(opts.name)},
    sidebarRightTabs:{register(d) {if (fail) throw Error('conflict'); definition=d; return track('tabs')}},
  })
  return {seen,gone,dispose,dictionaries,definition}
}
test('guide and two seats are namespaced; translations match; cleanup survives release error', () => {
  const {seen,gone,dispose,dictionaries,definition} = registry(false)
  assert.equal(definition.kind,mod.id + ':tree')
  assert.equal(definition.guide[0].title(),'Delegation tree')
  assert.deepEqual(seen,[definition.kind,'sidebar.right.pane.tab','sidebar.right.pane.tab.title','tabs'])
  for(const lang of ['zh','en']) assert.deepEqual(dictionaries[lang],json('locale/'+lang+'.json').ui)
  assert.deepEqual(Object.keys(dictionaries.zh), Object.keys(dictionaries.en))
  dispose(); dispose()
  assert.deepEqual(gone,seen.reverse())
})
test('tab registration conflict releases all partial effects', () => {
  const {seen,gone,dispose} = registry(true)
  dispose()
  assert.equal(seen.length,3)
  assert.deepEqual(gone,seen.reverse())
})
test('inline owner conflicts and missing sidebar services are optional', () => {
  const noSidebar = mod.factory(() => ({}))
  const seats = []
  noSidebar.apply({slots:{inject(name) { seats.push(name) }}})
  assert.deepEqual(seats,['conversation.session.panel.activity.item.actions'])
})
test('summary fallback, inactive timing and local terminal status', () => {
  const state = {byId:{r:{projectionValues:{subagentCatalog:[child('a')] }},
    a:{running:false,projectionValues:{subagentTiming:{lastTurnCompleted:true,lastTurnEndedAt:1500}}}}}
  const {rows} = api.collect('r',state)
  assert.equal(rows[0].status,'done')
  assert.equal(api.elapsed(rows[0],9000),'00:01')
})

test('local estimates never use the parent total and suppress stale or blocked child data', () => {
  const total = value => ({ summary: { groups: [{}], currency: 'USD', totalCost: value } })
  const state = { projectionsBySession: {
    root: ready([child('a')], {turnCost:total('900')}),
    a: ready([], {turnCost:total('0.00000001')}),
  }}
  const read = () => api.costs(state,'root','a')
  assert.deepEqual(read(), [{kind:'estimate',value:'USD 0.00000001',partial:false}])
  assert.deepEqual(api.collect('root',state).rows[0].costs, read())
  const v = state.projectionsBySession.a.values.turnCost.summary
  Object.assign(v,{partial:true,currencyTotals:[{currency:'CNY',knownCost:'2'},{currency:'USD',knownCost:'1'}]})
  assert.equal(api.costText(read(),api.describe({},'en').text),'API estimate Partial CNY 2 · API estimate Partial USD 1')
  state.projectionsBySession.a.state = 'error'
  assert.equal(read(), undefined)
  delete state.projectionsBySession.a
  assert.equal(read(), undefined)
})
test('external credits must match the catalog parent, provider and settlement state', () => {
  const platformBilling = {provider:'codebuddy_intl',creditStatus:'partial',credits:'0',settled:false}
  const state = {projectionsBySession:{
    root: ready([child('a')],{turnCost:{children:{b:{platformBilling:{...platformBilling,credits:'900'}}}}}),
    a: ready([child('b','external')],{subagentExecution:{owner:'a',rows:{b:{cli:'codebuddy_intl'}}}}),
  }}
  const read = () => api.costText(api.costs(state,'root','b'),api.describe({},'zh').text)
  assert.equal(read(),'积分 未回传')
  state.projectionsBySession.a.values.turnCost = {children:{b:{platformBilling}}}
  assert.equal(read(),'积分 未回传')
  platformBilling.credits = '1.23'
  assert.equal(read(),'积分 部分已知 1.23')
  Object.assign(platformBilling,{credits:'0',creditStatus:'known',settled:true})
  assert.equal(read(),'积分 0')
  platformBilling.provider = 'codebuddy'
  assert.equal(read(),'积分 未回传')
})
