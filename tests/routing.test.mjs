import test from 'node:test'
import assert from 'node:assert/strict'
import {
  snapshotSettings,
  normalizeEffort,
  checkedRoute,
  checkedRoutes,
  resolveNativeDefault,
  resolveAutoReviewRoute,
  buildDefaultModelOps,
  buildSubagentEffortOps,
  buildAllowlistOps,
  buildLimitsOps,
  buildAutoReviewOps,
  isValidAutoReviewDecisionText,
  inspectAutoReviewStreamChunks,
} from '../routing.js'

test('snapshotSettings reads volatile plugin preferences and ignores legacy fields', () => {
  let force = false
  let mute = true
  let shortcut = true
  const config = {
    forceAgentTeams: { get: () => force },
    muteTeamNotice: { get: () => mute },
    showComposerShortcut: { get: () => shortcut },
    routingEnabled: true,
    defaultProvider: 'legacy',
    defaultModel: 'legacy',
    sessionDefaults: [{ sessionId: 's1', mode: 'route', provider: 'p', model: 'm' }],
    sessionRoutesJson: '{"s1":[{"provider":"p","model":"m"}]}',
  }
  assert.deepEqual(snapshotSettings(config), {
    forceAgentTeams: false,
    muteTeamNotice: true,
    showComposerShortcut: true,
    defaultReasoningEffort: '',
    autoReviewMode: 'session',
    autoReviewProvider: '',
    autoReviewModel: '',
    autoReviewReasoningEffort: '',
    autoReviewFallback: true,
  })
  force = true
  mute = false
  shortcut = false
  assert.deepEqual(snapshotSettings(config), {
    forceAgentTeams: true,
    muteTeamNotice: false,
    showComposerShortcut: false,
    defaultReasoningEffort: '',
    autoReviewMode: 'session',
    autoReviewProvider: '',
    autoReviewModel: '',
    autoReviewReasoningEffort: '',
    autoReviewFallback: true,
  })
  assert.equal(snapshotSettings({}).showComposerShortcut, true, 'shortcut defaults to enabled when omitted')
  assert.equal(snapshotSettings({}).autoReviewFallback, true, 'autoReviewFallback defaults to true when omitted')
  assert.deepEqual(snapshotSettings({
    defaultReasoningEffort: ' low ',
    autoReviewMode: 'custom',
    autoReviewProvider: ' ds ',
    autoReviewModel: ' flash ',
    autoReviewReasoningEffort: ' off ',
    autoReviewFallback: false,
  }), {
    forceAgentTeams: false,
    muteTeamNotice: false,
    showComposerShortcut: true,
    defaultReasoningEffort: 'low',
    autoReviewMode: 'custom',
    autoReviewProvider: 'ds',
    autoReviewModel: 'flash',
    autoReviewReasoningEffort: 'off',
    autoReviewFallback: false,
  })
})

test('checkedRoute and checkedRoutes validate exact non-duplicate routes', () => {
  assert.deepEqual(checkedRoute('  ds  ', ' deepseek-chat '), { provider: 'ds', model: 'deepseek-chat' })
  assert.throws(() => checkedRoute('', 'm'), /requires both/)
  assert.throws(() => checkedRoute('p', '   '), /requires both/)
  assert.deepEqual(checkedRoutes([{ provider: 'ds', model: 'A' }, { provider: 'ds', model: 'B' }]), [
    { provider: 'ds', model: 'A' }, { provider: 'ds', model: 'B' },
  ])
  assert.throws(() => checkedRoutes([{ provider: 'ds', model: 'A' }, { provider: 'ds', model: 'A' }]), /Duplicate/)
  assert.throws(() => checkedRoutes('not-array'), /must be an array/)
})

test('resolveNativeDefault maps native defaultModel or parent inheritance', () => {
  assert.deepEqual(resolveNativeDefault(undefined), { source: 'parent', route: null })
  assert.deepEqual(resolveNativeDefault(null), { source: 'parent', route: null })
  assert.deepEqual(resolveNativeDefault({ provider: 'ds', model: 'worker' }), {
    source: 'global', route: { provider: 'ds', model: 'worker' },
  })
  assert.throws(() => resolveNativeDefault({ provider: 'ds', model: '' }), /requires both/)
})

test('buildDefaultModelOps builds native subagent-model-selection-settings mutations', () => {
  assert.deepEqual(buildDefaultModelOps({ mode: 'route', provider: 'ds', model: 'flash' }), [
    { op: 'set', path: ['defaultModel'], value: { provider: 'ds', model: 'flash' } },
  ])
  assert.deepEqual(buildDefaultModelOps({ scope: 'global', mode: 'parent' }), [
    { op: 'unset', path: ['defaultModel'] },
  ])
  assert.throws(() => buildDefaultModelOps({ scope: 'session', mode: 'route', provider: 'ds', model: 'flash' }), /Per-session/)
  assert.throws(() => buildDefaultModelOps({ mode: 'inherit' }), /Mode must be route or parent/)
  assert.throws(() => buildDefaultModelOps({ mode: 'route', provider: 'ds', model: '' }), /requires both/)
})

test('buildAllowlistOps builds native enabled and allowedModels mutations', () => {
  assert.deepEqual(buildAllowlistOps({ enabled: true, allowedModels: [{ provider: 'ds', model: 'A' }] }), [
    { op: 'set', path: ['allowedModels'], value: [{ provider: 'ds', model: 'A' }] },
    { op: 'set', path: ['enabled'], value: true },
  ])
  assert.deepEqual(buildAllowlistOps({ enabled: false }, [{ provider: 'ds', model: 'A' }]), [
    { op: 'set', path: ['enabled'], value: false },
  ])
  assert.throws(() => buildAllowlistOps({ enabled: true }, []), /at least one allowed model/)
  assert.throws(() => buildAllowlistOps({ enabled: true, allowedModels: [] }, [{ provider: 'ds', model: 'A' }]), /at least one allowed model/)
})

test('buildLimitsOps validates maxDepth >= 0, maxActiveSubagents >= 1, and null resets', () => {
  assert.deepEqual(buildLimitsOps({ maxDepth: 2, maxActiveSubagents: 6 }), [
    { op: 'set', path: ['maxDepth'], value: 2 },
    { op: 'set', path: ['maxActiveSubagents'], value: 6 },
  ])
  assert.deepEqual(buildLimitsOps({ maxDepth: 0, maxActiveSubagents: null }), [
    { op: 'set', path: ['maxDepth'], value: 0 },
    { op: 'unset', path: ['maxActiveSubagents'] },
  ])
  assert.throws(() => buildLimitsOps({ maxDepth: -1 }), /maxDepth/)
  assert.throws(() => buildLimitsOps({ maxActiveSubagents: 0 }), /maxActiveSubagents/)
  assert.throws(() => buildLimitsOps({ maxDepth: 1.5 }), /maxDepth/)
})

test('resolveAutoReviewRoute and buildAutoReviewOps handle session, subagent, and custom modes', () => {
  assert.deepEqual(resolveAutoReviewRoute({ autoReviewMode: 'session' }, { provider: 'ds', model: 'flash' }), {
    mode: 'session', route: null, fallback: false,
  })
  assert.deepEqual(resolveAutoReviewRoute({ autoReviewMode: 'subagent' }, { provider: 'ds', model: 'flash' }), {
    mode: 'subagent', route: { provider: 'ds', model: 'flash' }, fallback: false,
  })
  assert.deepEqual(resolveAutoReviewRoute({ autoReviewMode: 'subagent' }, null), {
    mode: 'subagent', route: null, fallback: true,
  })
  assert.deepEqual(resolveAutoReviewRoute({ autoReviewMode: 'custom', autoReviewProvider: 'ds', autoReviewModel: 'review' }, null), {
    mode: 'custom', route: { provider: 'ds', model: 'review' }, fallback: false,
  })
  assert.deepEqual(resolveAutoReviewRoute({ autoReviewMode: 'custom', autoReviewProvider: '', autoReviewModel: '' }, null), {
    mode: 'custom', route: null, fallback: true,
  })

  assert.deepEqual(buildAutoReviewOps({ autoReviewMode: 'subagent' }), [
    { op: 'set', path: ['autoReviewMode'], value: 'subagent' },
  ])
  assert.deepEqual(buildAutoReviewOps({ autoReviewMode: 'custom', autoReviewProvider: 'ds', autoReviewModel: 'review' }), [
    { op: 'set', path: ['autoReviewMode'], value: 'custom' },
    { op: 'set', path: ['autoReviewProvider'], value: 'ds' },
    { op: 'set', path: ['autoReviewModel'], value: 'review' },
  ])
  assert.throws(() => buildAutoReviewOps({ autoReviewMode: 'bogus' }), /autoReviewMode/)
  assert.throws(() => buildAutoReviewOps({ autoReviewMode: 'custom', autoReviewProvider: 'ds', autoReviewModel: '' }), /requires both/)
  assert.deepEqual(buildAutoReviewOps({ autoReviewReasoningEffort: ' low ', autoReviewFallback: false }), [
    { op: 'set', path: ['autoReviewReasoningEffort'], value: 'low' },
    { op: 'set', path: ['autoReviewFallback'], value: false },
  ])
  assert.deepEqual(buildSubagentEffortOps(' medium '), [{ op: 'set', path: ['defaultReasoningEffort'], value: 'medium' }])
  assert.deepEqual(buildSubagentEffortOps(''), [{ op: 'set', path: ['defaultReasoningEffort'], value: '' }])
  assert.equal(normalizeEffort(null), '')
  assert.throws(() => normalizeEffort(42), /must be a string/)
  assert.throws(() => buildAutoReviewOps({ autoReviewFallback: 'yes' }), /boolean/)
})

test('isValidAutoReviewDecisionText and inspectAutoReviewStreamChunks match DSH auto-review protocol', () => {
  assert.equal(isValidAutoReviewDecisionText('{"risk":"low","decision":"allow"}'), true)
  assert.equal(isValidAutoReviewDecisionText('{"risk":"medium","decision":"allow"}'), true)
  assert.equal(isValidAutoReviewDecisionText('{"risk":"medium","decision":"deny"}'), true)
  assert.equal(isValidAutoReviewDecisionText('{"risk":"high","decision":"deny","reason":"destructive"}'), true)
  assert.equal(isValidAutoReviewDecisionText('{"risk":"high","decision":"allow"}'), false)
  assert.equal(isValidAutoReviewDecisionText('{"risk":"low","decision":"deny"}'), false)
  assert.equal(isValidAutoReviewDecisionText('{"risk":"low","risk":"low","decision":"allow"}'), false)
  assert.equal(isValidAutoReviewDecisionText('Sure, looks safe!'), false)

  assert.equal(inspectAutoReviewStreamChunks([
    { type: 'reasoning-delta', index: 0, text: 'checking...' },
    { type: 'text-delta', index: 1, text: '{"risk":"low","decision":"allow"}' },
    { type: 'finish', reason: { kind: 'stop' } },
  ]).ok, true)

  assert.equal(inspectAutoReviewStreamChunks([
    { type: 'text-delta', index: 0, text: '{"risk":"low","decision":"allow"}' },
    { type: 'finish', reason: { kind: 'error', failure: { code: '500', message: 'boom' } } },
  ]).ok, false)

  assert.equal(inspectAutoReviewStreamChunks([
    { type: 'text-delta', index: 0, text: 'not json' },
    { type: 'finish', reason: { kind: 'stop' } },
  ]).reason, 'invalid-decision-json')

  assert.equal(inspectAutoReviewStreamChunks([
    { type: 'tool-call-delta', index: 0, name: 'bash', argumentsDelta: '{}' },
    { type: 'finish', reason: { kind: 'stop' } },
  ]).reason, 'missing-text-decision')

  assert.equal(inspectAutoReviewStreamChunks([
    { type: 'finish', reason: { kind: 'stop' } },
  ]).reason, 'missing-text-decision')
})
