import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

// Evaluate only the pure data block. No module loader, React, browser, or DOM is simulated.
const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const pure = source.split('// BEGIN PURE HELPERS')[1].split('// END PURE HELPERS')[0]
const helpers = vm.runInNewContext(`(() => { ${pure}; return { routeKey, routeFromKey, sessionRows, defaultValue, defaultReasoningValue, allowlistValue, toggleAllowedRoute, allowlistOps, limitsValue, parseLimit, limitsOps, beginEdit, isDirty, rebaseDraft, draftOverlaps, globalOps, nativeAutoReviewValue, sharedAuxiliaryValue, nativeAuxiliaryValue, nativeAuxiliaryOps, resolveAuxiliaryPreviewRoute, nativeAutoReviewOps, autoReviewFallbackValue, agentTeamDefaultValue, autoReviewSelectValue, autoReviewFromSelectValue, catalogModelOf, reasoningChoicesFor, effortOptionLabel, compatibleEffort, acceptedWrite, shortModelName, disambiguatedModelLabel, quickChipSummary, shouldAutoEnableTeam, popoverPosition, clampNoticePosition, formatTokensCompact, formatDurationCompact, sameRouteIdentity, isOwnBundleSubject, observeTeam, teamNotifications, teamMemberLookupIds, teamMemberBatch } })()`)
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

  // Fresh conversation mount: old historical member is baselined, while a brand-new live
  // member created seconds ago (e.g. during hero->composer transition) IS announced immediately.
  const now = 1_800_000_000_000
  const historical = { id: 'hist', createdAt: now - 120_000 }
  const freshSpawn = { id: 'live-1', createdAt: now - 2_000 }
  const mixed = helpers.observeTeam(null, true, [historical, freshSpawn], now)
  assert.equal(mixed.announced, true)
  assert.deepEqual(plain(mixed.members), [freshSpawn])
  const onlyHist = helpers.observeTeam(null, true, [historical], now)
  assert.equal(onlyHist.announced, false)
  assert.deepEqual(plain(onlyHist.members), [])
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
  // Manual open / preview works on demand and dismisses cleanly.
  notice.open({ sessionId: '__preview__', preview: true, members: [] })
  assert.equal(notice.getSnapshot().preview, true)
  notice.dismiss('__preview__')
  assert.equal(notice.getSnapshot(), null)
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

test('quick-entry helpers format short model names, chip summaries, and clamped popover coordinates', () => {
  assert.equal(helpers.shortModelName({ provider: 'magpie', model: 'workbuddy/deepseek-v4.1-flash' }), 'deepseek-v4.1-flash')
  assert.equal(helpers.shortModelName({ provider: 'ds', model: 'deepseek-chat' }), 'deepseek-chat')
  assert.equal(helpers.shortModelName(null), '')
  const colliding = [
    { provider: 'magpie', model: 'orgA/kimi-k3.2-flash' },
    { provider: 'magpie', model: 'orgB/kimi-k3.2-flash' },
    { provider: 'chanA', model: 'shared-model' },
    { provider: 'chanB', model: 'shared-model' },
    { provider: 'ds', model: 'deepseek-v4.1-flash' },
  ]
  assert.equal(helpers.disambiguatedModelLabel(colliding[0], colliding), 'orgA/kimi-k3.2-flash')
  assert.equal(helpers.disambiguatedModelLabel(colliding[1], colliding), 'orgB/kimi-k3.2-flash')
  assert.equal(helpers.disambiguatedModelLabel(colliding[2], colliding), 'chanA/shared-model')
  assert.equal(helpers.disambiguatedModelLabel(colliding[3], colliding), 'chanB/shared-model')
  assert.equal(helpers.disambiguatedModelLabel(colliding[4], colliding), 'deepseek-v4.1-flash')

  assert.deepEqual(plain(helpers.quickChipSummary({ defaultModel: { provider: 'ds', model: 'org/flash' } }, true)), {
    configured: true, shortModel: 'flash', fullRoute: 'ds/org/flash', teamEnabled: true,
  })
  assert.deepEqual(plain(helpers.quickChipSummary({}, false)), {
    configured: false, shortModel: '', fullRoute: '', teamEnabled: false,
  })

  const normal = helpers.popoverPosition({ top: 700, right: 900 }, { width: 1200, height: 800 }, 292, 340)
  assert.equal(normal.width, 292)
  assert.equal(normal.height, 340)
  assert.equal(normal.right, 300)
  assert.equal(normal.bottom, 108)
  assert.equal(normal.maxHeight, 640)

  const narrow = helpers.popoverPosition({ top: 220, right: 50 }, { width: 280, height: 300 }, 292, 340)
  assert.equal(narrow.width, 256)
  assert.equal(narrow.height, narrow.maxHeight)
  assert.equal(narrow.right, 12)
  assert.ok(narrow.bottom >= 12)
  assert.ok(narrow.maxHeight >= 180)

  assert.equal(helpers.formatTokensCompact(0), '0')
  assert.equal(helpers.formatTokensCompact(842), '842')
  assert.equal(helpers.formatTokensCompact(12430), '12.4k')
  assert.equal(helpers.formatTokensCompact(128400), '128k')
  assert.equal(helpers.formatTokensCompact(1520000), '1.5M')
  assert.equal(helpers.formatDurationCompact(200), '')
  assert.equal(helpers.formatDurationCompact(14000), '14s')
  assert.equal(helpers.formatDurationCompact(135000), '2m 15s')
  assert.equal(helpers.formatDurationCompact(3840000), '1h 4m')
  assert.equal(helpers.sameRouteIdentity({ provider: 'ds', model: 'a' }, { provider: 'ds', model: 'a' }), true)
  assert.equal(helpers.sameRouteIdentity({ provider: 'ds', model: 'a' }, { provider: 'ds', model: 'b' }), false)
  assert.equal(helpers.shouldAutoEnableTeam('["ds","a"]', false, true), true)
  assert.equal(helpers.shouldAutoEnableTeam('["ds","a"]', true, true), false)
  assert.equal(helpers.shouldAutoEnableTeam('', false, true), false)
  assert.equal(helpers.shouldAutoEnableTeam('["ds","a"]', false, false), false)

  assert.deepEqual(plain(helpers.clampNoticePosition({ left: -20, top: -10 }, { width: 340, height: 180 }, { width: 1200, height: 800 })), { left: 12, top: 12 })
  assert.deepEqual(plain(helpers.clampNoticePosition({ left: 1100, top: 750 }, { width: 340, height: 180 }, { width: 1200, height: 800 })), { left: 848, top: 608 })
  assert.deepEqual(plain(helpers.clampNoticePosition({ left: 300.6, top: 220.4 }, { width: 340, height: 180 }, { width: 1200, height: 800 })), { left: 301, top: 220 })

  const reviewDef = helpers.nativeAutoReviewValue({})
  assert.deepEqual(plain(reviewDef), {
    mode: 'primary', provider: '', model: '', reasoningEffort: '',
  })
  assert.equal(helpers.autoReviewSelectValue(reviewDef), '')
  const reviewAux = helpers.nativeAutoReviewValue({ model: 'auxiliary', reasoningEffort: 'low' })
  assert.equal(helpers.autoReviewSelectValue(reviewAux), '__auxiliary__')
  const reviewCustom = helpers.nativeAutoReviewValue({
    model: { provider: 'ds', model: 'org/flash' },
    reasoningEffort: 'low',
  })
  const key = helpers.autoReviewSelectValue(reviewCustom)
  assert.deepEqual(plain(helpers.autoReviewFromSelectValue(key)), { mode: 'custom', provider: 'ds', model: 'org/flash' })
  assert.deepEqual(plain(helpers.autoReviewFromSelectValue('__auxiliary__')), { mode: 'auxiliary', provider: '', model: '' })
  assert.deepEqual(plain(helpers.autoReviewFromSelectValue('')), { mode: 'primary', provider: '', model: '' })
  assert.deepEqual(plain(helpers.nativeAutoReviewOps(reviewDef, reviewCustom)), [
    { op: 'set', path: ['model'], value: { provider: 'ds', model: 'org/flash' } },
    { op: 'set', path: ['reasoningEffort'], value: 'low' },
  ])
  assert.deepEqual(plain(helpers.nativeAutoReviewOps(reviewCustom, { ...reviewCustom, reasoningEffort: '' })), [
    { op: 'unset', path: ['reasoningEffort'] },
  ])
  assert.deepEqual(plain(helpers.nativeAutoReviewOps(reviewCustom, { mode: 'auxiliary', provider: '', model: '', reasoningEffort: '' })), [
    { op: 'set', path: ['model'], value: 'auxiliary' },
    { op: 'unset', path: ['reasoningEffort'] },
  ])
  assert.equal(helpers.autoReviewFallbackValue({}), true)
  assert.equal(helpers.autoReviewFallbackValue({ autoReviewFallback: false }), false)
  assert.equal(helpers.agentTeamDefaultValue({}), false)
  assert.equal(helpers.agentTeamDefaultValue({ defaultEnabled: true }), true)

  const sharedAuto = helpers.sharedAuxiliaryValue({ model: 'automatic', reasoningEffort: 'low' })
  const sharedFixed = helpers.sharedAuxiliaryValue({ model: { provider: 'ds', model: 'A' }, reasoningEffort: 'off' })
  const auxDef = helpers.nativeAuxiliaryValue({})
  assert.deepEqual(plain(auxDef), { mode: 'automatic', provider: '', model: '', reasoningEffort: '' })
  const auxCustom = helpers.nativeAuxiliaryValue({ model: { provider: 'ds', model: 'A' }, reasoningEffort: 'low' })
  assert.deepEqual(plain(helpers.nativeAuxiliaryOps(auxDef, auxCustom)), [
    { op: 'set', path: ['model'], value: { provider: 'ds', model: 'A' } },
    { op: 'set', path: ['reasoningEffort'], value: 'low' },
  ])
  assert.deepEqual(plain(helpers.nativeAuxiliaryOps(auxCustom, { mode: 'automatic', provider: '', model: '', reasoningEffort: '' })), [
    { op: 'set', path: ['model'], value: 'automatic' },
    { op: 'unset', path: ['reasoningEffort'] },
  ])
  assert.deepEqual(plain(helpers.resolveAuxiliaryPreviewRoute(
    { mode: 'auxiliary' }, sharedAuto,
    { auxiliaryAutomatic: { provider: 'ds', model: 'flash' }, default: { provider: 'gpt', model: 'main' } },
    null,
  )), { provider: 'ds', model: 'flash' })
  assert.deepEqual(plain(helpers.resolveAuxiliaryPreviewRoute(
    { mode: 'auxiliary' }, sharedFixed,
    { auxiliaryAutomatic: 'primary', default: { provider: 'gpt', model: 'main' } },
    null,
  )), { provider: 'ds', model: 'A' })
  assert.equal(helpers.resolveAuxiliaryPreviewRoute(
    { mode: 'auxiliary' }, sharedAuto,
    { auxiliaryAutomatic: 'primary', default: { provider: 'gpt', model: 'main' } },
    null,
  ), null, 'automatic->primary without a session route must not fall back to catalog.default')
  assert.equal(helpers.resolveAuxiliaryPreviewRoute(
    { mode: 'primary' }, sharedAuto,
    { default: { provider: 'gpt', model: 'main' } },
    null,
  ), null, 'global primary mode must not lock reasoning choices to catalog.default')
  assert.equal(helpers.resolveAuxiliaryPreviewRoute(
    { mode: 'custom', provider: '', model: '' }, sharedAuto,
    { default: { provider: 'gpt', model: 'main' } },
    { provider: 'magpie', model: 'kimi' },
  ), null, 'unset custom route must return null rather than falling back to session or default')
  assert.deepEqual(plain(helpers.resolveAuxiliaryPreviewRoute(
    { mode: 'primary' }, sharedAuto,
    { default: { provider: 'gpt', model: 'main' } },
    { provider: 'magpie', model: 'kimi' },
  )), { provider: 'magpie', model: 'kimi' })

  const cat = {
    groups: [{
      id: 'ds',
      models: [
        { id: 'A', reasoning: { efforts: [{ id: 'off', name: 'Off' }, { id: 'high', name: 'High' }], defaultEffort: 'high' } },
        { id: 'plain' },
      ],
    }],
  }
  assert.equal(helpers.defaultReasoningValue({ defaultReasoningEffort: ' high ' }), 'high')
  const infoA = plain(helpers.reasoningChoicesFor(cat, { provider: 'ds', model: 'A' }))
  assert.equal(infoA.knownModel, true)
  assert.equal(infoA.supported, true)
  assert.equal(infoA.defaultEffort, 'high')
  assert.equal(infoA.efforts.length, 2)
  assert.equal(helpers.reasoningChoicesFor(cat, { provider: 'ds', model: 'plain' }).supported, false)
  assert.equal(helpers.compatibleEffort(cat, { provider: 'ds', model: 'A' }, 'high'), 'high')
  assert.equal(helpers.compatibleEffort(cat, { provider: 'ds', model: 'A' }, 'medium'), '')
  assert.equal(helpers.compatibleEffort(cat, { provider: 'ds', model: 'plain' }, 'high'), '')
  assert.equal(helpers.effortOptionLabel({ id: 'high', name: 'High' }), 'High (high)')
  assert.equal(helpers.effortOptionLabel({ id: 'low', name: 'low' }), 'low')

  assert.equal(helpers.isOwnBundleSubject({ kind: 'bundle', pkg: { name: 'dsh-cross-model-subagent' } }, 'dsh-cross-model-subagent'), true)
  assert.equal(helpers.isOwnBundleSubject({ kind: 'bundle', pkg: { name: 'dsh-cross-model-subagent-preview' } }, 'dsh-cross-model-subagent-preview'), true)
  assert.equal(helpers.isOwnBundleSubject({ kind: 'bundle', pkg: { name: 'other-plugin' } }, 'dsh-cross-model-subagent'), false)
  assert.equal(helpers.isOwnBundleSubject({ kind: 'row', pkg: { name: 'dsh-cross-model-subagent' } }, 'dsh-cross-model-subagent'), false)
})
