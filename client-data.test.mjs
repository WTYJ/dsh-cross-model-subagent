import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

// Evaluate only the pure data block. No module loader, React, browser, or DOM is simulated.
const source = readFileSync(new URL('./client.js', import.meta.url), 'utf8')
const pure = source.split('// BEGIN PURE HELPERS')[1].split('// END PURE HELPERS')[0]
const helpers = vm.runInNewContext(`(() => { ${pure}; return { routeKey, routeFromKey, sessionRows, defaultValue, allowlistValue, toggleAllowedRoute, allowlistOps, limitsValue, parseLimit, limitsOps, beginEdit, isDirty, rebaseDraft, draftOverlaps, globalOps, acceptedWrite, observeTeam, teamNotifications, teamMemberLookupIds, teamMemberBatch } })()`)
const plain = value => JSON.parse(JSON.stringify(value))

test('client session rows use id, keep titles/current status, projections, and filter subagents', () => {
  const rows = helpers.sessionRows({
    ids: ['a', 'b', 'child'],
    byId: {
      a: { id: 'a', sessionId: 'wrong-wire-field', displayTitle: 'Conversation', retainedBy: { mainView: 1 } },
      b: { id: 'b', title: 'Other' },
      child: { id: 'child', origin: 'subagent' },
    },
    projectionsBySession: {
      a: { values: { agentTeam: { enabled: true }, modelSelection: { lastUsed: { provider: 'ds', model: 'A' } } } },
      b: { values: { agentTeam: { enabled: false }, modelSelection: { lastUsed: null } } },
    },
  })
  assert.deepEqual(plain(rows), [
    { id: 'a', title: 'Conversation', current: true, teamEnabled: true, hasModelRequest: true },
    { id: 'b', title: 'Other', current: false, teamEnabled: false, hasModelRequest: false },
  ])
  assert.deepEqual(plain(helpers.sessionRows(undefined)), [])
})

test('team notices ignore the loaded catalog and collect only newly started members', () => {
  const old = { id: 'old' }, a = { id: 'a' }, b = { id: 'b' }
  const baseline = helpers.observeTeam(null, true, [old])
  assert.equal(baseline.announced, false)
  assert.equal(helpers.observeTeam(baseline, true, [old]), baseline)
  const first = helpers.observeTeam(baseline, true, [old, a])
  assert.equal(first.announced, true)
  assert.deepEqual(plain(first.members), [a])
  const expanded = helpers.observeTeam(first, true, [old, a, b])
  assert.deepEqual(plain(expanded.members), [a, b])
  const disabled = helpers.observeTeam(expanded, false, [old, a, b])
  assert.equal(disabled.announced, false)
  assert.equal(helpers.observeTeam(disabled, true, [old, a, b]), disabled)
  assert.equal(helpers.observeTeam(expanded, undefined, undefined), expanded)
})

test('temporary dismissal waits for a new member while muting baselines unseen members', () => {
  const notice = helpers.teamNotifications()
  const a = { id: 'a' }, b = { id: 'b' }, c = { id: 'c' }, d = { id: 'd' }
  notice.observe('root', true, [])
  notice.observe('root', true, [a])
  notice.dismiss('root')
  notice.observe('root', true, [a])
  assert.equal(notice.getSnapshot(), null)
  notice.observe('root', true, [a, b])
  assert.deepEqual(plain(notice.getSnapshot().members), [a, b])
  notice.observe('root', false, [a, b, c])
  assert.equal(notice.getSnapshot(), null)
  notice.observe('root', true, [a, b, c])
  assert.equal(notice.getSnapshot(), null)
  notice.observe('root', true, [a, b, c, d])
  assert.deepEqual(plain(notice.getSnapshot().members), [d])
})

test('new members reuse confirmed models while each manual refresh checks all members once', () => {
  const route = { provider: 'p', model: 'm' }
  const ids = ['confirmed', 'pending', 'new']
  const known = new Map([['confirmed', route]])
  const lastRefresh = new Map()
  const lookup = refreshKey => plain(helpers.teamMemberLookupIds(ids, known, refreshKey, lastRefresh))

  assert.deepEqual(lookup(0), ['pending', 'new'])
  assert.deepEqual(lookup(1), ids)
  lastRefresh.set('confirmed', 1)
  lastRefresh.set('pending', 1)
  assert.deepEqual(lookup(1), ['pending', 'new'])
  known.set('new', route)
  assert.deepEqual(lookup(1), ['pending', 'new'], 'an unfinished refresh still checks a cached model')
  lastRefresh.set('new', 1)
  assert.deepEqual(lookup(1), ['pending'])
  assert.deepEqual(lookup(2), ids)
})

test('refresh distinguishes a failed member batch from models still awaiting confirmation', () => {
  const previousRoute = { provider: 'p', model: 'previous' }
  const newRoute = { provider: 'p', model: 'new' }
  const known = new Map([['cached', previousRoute]])
  const ids = ['cached', 'pending', 'confirmed', 'failed']
  assert.deepEqual(plain(helpers.teamMemberBatch(ids, null, known)), {
    failed: ids, waiting: [], confirmed: [],
  })
  assert.deepEqual(plain(helpers.teamMemberBatch(ids, { ok: true, members: [
    { id: 'cached', route: null, failed: true }, { id: 'confirmed', route: newRoute },
    { id: 'failed', route: null, failed: true }, { id: 'unrequested', route: newRoute },
  ] }, known)), {
    failed: ['cached', 'failed'], waiting: ['pending'], confirmed: [{ id: 'confirmed', route: newRoute }],
  })
  assert.deepEqual(plain(helpers.teamMemberBatch(ids, { ok: true, members: [{ id: 'cached', route: newRoute }] }, known).confirmed),
    [{ id: 'cached', route: newRoute }])
  assert.deepEqual(known.get('cached'), previousRoute)
})

test('route keys round-trip slash and delimiter-containing exact model ids', () => {
  const route = { provider: 'provider/name', model: 'workbuddy/model\u0000id' }
  assert.deepEqual(plain(helpers.routeFromKey(helpers.routeKey(route))), route)
  assert.notEqual(helpers.routeKey({ provider: 'a/b', model: 'c' }), helpers.routeKey({ provider: 'a', model: 'b/c' }))
})

test('defaultValue and globalOps operate only on native defaultModel', () => {
  assert.deepEqual(plain(helpers.defaultValue({ enabled: true, allowedModels: [{ provider: 'p', model: 'm' }] })),
    { routingEnabled: false, defaultProvider: '', defaultModel: '' })
  assert.deepEqual(plain(helpers.defaultValue({ defaultModel: { provider: 'ds', model: 'flash' } })),
    { routingEnabled: true, defaultProvider: 'ds', defaultModel: 'flash' })
  const off = { routingEnabled: false, defaultProvider: '', defaultModel: '' }
  const routeA = { routingEnabled: true, defaultProvider: 'ds', defaultModel: 'A' }
  assert.deepEqual(plain(helpers.globalOps(off, routeA)), [
    { op: 'set', path: ['defaultModel'], value: { provider: 'ds', model: 'A' } },
  ])
  assert.deepEqual(plain(helpers.globalOps(routeA, { ...routeA, routingEnabled: false })), [
    { op: 'unset', path: ['defaultModel'] },
  ])
})

test('allowlistValue, toggleAllowedRoute, and allowlistOps operate only on enabled and allowedModels', () => {
  const initial = helpers.allowlistValue({ enabled: false, allowedModels: [{ provider: 'ds', model: 'A' }], defaultModel: { provider: 'ds', model: 'B' } })
  assert.deepEqual(plain(initial), { enabled: false, allowedModels: [{ provider: 'ds', model: 'A' }] })
  const added = helpers.toggleAllowedRoute(initial.allowedModels, { provider: 'ds', model: 'B' })
  assert.deepEqual(plain(added), [{ provider: 'ds', model: 'A' }, { provider: 'ds', model: 'B' }])
  const removed = helpers.toggleAllowedRoute(added, { provider: 'ds', model: 'A' })
  assert.deepEqual(plain(removed), [{ provider: 'ds', model: 'B' }])
  assert.deepEqual(plain(helpers.allowlistOps(initial, { enabled: true, allowedModels: removed })), [
    { op: 'set', path: ['enabled'], value: true },
    { op: 'set', path: ['allowedModels'], value: [{ provider: 'ds', model: 'B' }] },
  ])
})

test('limitsValue, parseLimit, and limitsOps validate and emit native subagent limit mutations', () => {
  assert.deepEqual(plain(helpers.limitsValue({})), { maxDepth: '1', maxActiveSubagents: '8' })
  assert.equal(helpers.parseLimit('0', 0), 0)
  assert.equal(helpers.parseLimit('0', 1), null)
  assert.equal(helpers.parseLimit('-1', 0), null)
  assert.equal(helpers.parseLimit('2.5', 0), null)
  assert.deepEqual(plain(helpers.limitsOps({ maxDepth: '1', maxActiveSubagents: '8' }, { maxDepth: '2', maxActiveSubagents: '8' })), [
    { op: 'set', path: ['maxDepth'], value: 2 },
  ])
  assert.equal(helpers.limitsOps({ maxDepth: '1', maxActiveSubagents: '8' }, { maxDepth: '1', maxActiveSubagents: '0' }), null)
})

test('editing keeps initial revision and rebasing preserves draft on latest revision', () => {
  const first = helpers.beginEdit(null, { model: 'old' }, 7, { model: 'draft' })
  const next = helpers.beginEdit(first, { model: 'external' }, 8, { model: 'updated draft' })
  assert.equal(next.revision, 7)
  assert.deepEqual(plain(next.baseline), { model: 'old' })
  assert.equal(helpers.isDirty(next), true)
  assert.equal(helpers.draftOverlaps(first, { model: 'external' }), true)
  const rebased = helpers.rebaseDraft(first, { model: 'external' }, 8)
  assert.equal(rebased.revision, 8)
  assert.deepEqual(plain(rebased.value), { model: 'draft' })
  assert.equal(helpers.rebaseDraft(first, { model: 'draft' }, 8), null)
  for (const result of [false, undefined, null, {}, 1]) assert.equal(helpers.acceptedWrite(result), false)
  assert.equal(helpers.acceptedWrite(true), true)
})
