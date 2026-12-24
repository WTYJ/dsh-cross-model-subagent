import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { pathToFileURL } from 'node:url'
import * as host from '../index.js'
import { candidateNames, mountUpdater } from '../updating-entry.js'
import { buildGitSpec } from '../updating.js'

const installed = async name => import(pathToFileURL(host.resolveInstalled(name)).href)
const { Context } = await installed('@deepseek-ai/cordis')
const { ToolsService } = await installed('@deepseek-ai/dsh-tools')
const nativeRegistry = await installed('@deepseek-ai/dsh-tool-registry-native')
const { createScope, bindScopeParent } = await installed('@deepseek-ai/dsh-scope')
const nativeSubagent = await installed('@deepseek-ai/dsh-tool-subagent')

// Real Cordis, ToolsService, native tool registry, scope hierarchy, and official
// DSH 0.3 `dsh-tool-subagent`. Verifies zero tool wrapping + native defaultModel.
async function fixture({ teamsAvailable = true, teamFailure, teamAlreadyEnabled = false, withWebServer = false } = {}) {
  const rootCtx = new Context()
  let ctx = rootCtx
  const live = []
  const activations = []
  const preflights = []
  const teamChanges = []
  const promptContexts = []
  const roots = new Map()
  const bindings = new Map()
  const providers = new Map([['spawn', {
    name: 'spawn',
    capabilities: { agentOptions: true, agentPreset: true, outputSchema: true, depthLimit: true },
    inheritsParentContext: false,
    continuable: true,
  }]])
  const nativeState = {
    enabled: false,
    allowedModels: [],
    defaultModel: { provider: 'ds', model: 'A' },
  }
  const limitsState = {
    maxDepth: 2,
    maxActiveSubagents: 4,
  }

  ctx.provide('systemPrompt', {
    tools() {},
    section() {},
    context(entry) { promptContexts.push(entry); return () => {} },
    getSectionOrder: () => 1,
    getContextOrder: () => 120,
  })
  const llmStreams = []
  const routes = new Map()
  let nextStreamFactory = null
  const llmService = {
    listProviders: () => [{ id: 'gpt', name: 'GPT' }, { id: 'ds', name: 'DS' }],
    listModels: async provider => provider === 'ds'
      ? [
        { id: 'A', reasoning: { efforts: [{ id: 'off' }, { id: 'low' }, { id: 'high' }], defaultEffort: 'high' } },
        { id: 'B', reasoning: { efforts: [{ id: 'low' }, { id: 'medium' }], defaultEffort: 'medium' } },
      ]
      : [{ id: 'parent', reasoning: { efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'high' } }],
    resolveModelInfo: async (provider, model) => {
      if (provider === 'ds' && model === 'A') return { id: 'A', reasoning: { efforts: [{ id: 'off' }, { id: 'low' }, { id: 'high' }], defaultEffort: 'high' } }
      if (provider === 'ds' && model === 'B') return { id: 'B', reasoning: { efforts: [{ id: 'low' }, { id: 'medium' }], defaultEffort: 'medium' } }
      if (provider === 'gpt' && model === 'parent') return { id: 'parent', reasoning: { efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'high' } }
      return null
    },
    resolveCallConfig: async (route, signal) => { signal?.throwIfAborted(); preflights.push({ ...route }); return route },
    stream(options) {
      return rootCtx.waterfall(llmService, 'llm/stream', options, () => {
        llmStreams.push(options)
        if (nextStreamFactory) return nextStreamFactory(options)
        return (async function* () {
          yield { type: 'text-delta', index: 0, text: '{"risk":"low","decision":"allow"}' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      })
    },
  }
  ctx.provide('llm', llmService)
  if (withWebServer) {
    ctx.provide('webServer', {
      getOrigin: () => 'http://127.0.0.1:4242',
      register(entry) {
        routes.set(entry.path, entry)
        return () => routes.delete(entry.path)
      },
    })
  }
  ctx.provide('agents', { list: () => [...live], get: id => live.find(agent => agent.id === id) })
  if (teamsAvailable) {
    ctx.provide('agentTeams', {
      isEnabled: () => teamAlreadyEnabled,
      setEnabled: async (...args) => {
        if (teamFailure) throw teamFailure
        teamChanges.push(args)
      },
    })
  }
  ctx.provide('subagents', {
    get maxActiveSubagents() { return limitsState.maxActiveSubagents },
    getProvider: name => providers.get(name),
    resolveMaxDepth: configured => configured === 'provider-managed' ? undefined : configured ?? limitsState.maxDepth,
    rootOf: agent => roots.get(agent) ?? agent,
    startActivation: async spec => { activations.push(spec); return { name: spec.name ?? 'child', childId: 'child-id' } },
  })
  ctx.provide('subagentModelSelection', {
    defaultRoute: () => nativeState.defaultModel ? { ...nativeState.defaultModel } : undefined,
    allowedRoutes: () => {
      if (!nativeState.enabled) return undefined
      if (nativeState.allowedModels.length === 0) throw new Error('enabled subagent model selection requires at least one allowed model')
      return nativeState.allowedModels.map(route => ({ ...route }))
    },
  })
  ctx.provide('settings', {
    describe() {
      return [
        { ns: host.NATIVE_MODEL_SETTINGS_NS, value: { ...nativeState, allowedModels: [...nativeState.allowedModels] } },
        { ns: host.NATIVE_SUBAGENT_NS, value: { ...limitsState } },
      ]
    },
    async mutate(ns, ops) {
      if (ns === host.NATIVE_MODEL_SETTINGS_NS) {
        for (const op of ops) {
          if (op.op === 'set' && op.path[0] === 'defaultModel') nativeState.defaultModel = { ...op.value }
          else if (op.op === 'unset' && op.path[0] === 'defaultModel') nativeState.defaultModel = undefined
          else if (op.op === 'set' && op.path[0] === 'enabled') nativeState.enabled = op.value
          else if (op.op === 'set' && op.path[0] === 'allowedModels') nativeState.allowedModels = op.value.map(r => ({ ...r }))
        }
        return
      }
      if (ns === host.NATIVE_SUBAGENT_NS) {
        for (const op of ops) {
          if (op.op === 'set' && op.path[0] === 'maxDepth') limitsState.maxDepth = op.value
          else if (op.op === 'unset' && op.path[0] === 'maxDepth') limitsState.maxDepth = 1
          else if (op.op === 'set' && op.path[0] === 'maxActiveSubagents') limitsState.maxActiveSubagents = op.value
          else if (op.op === 'unset' && op.path[0] === 'maxActiveSubagents') limitsState.maxActiveSubagents = 8
        }
        return
      }
      if (ns === 'cross-model-subagent' || ns === 'cross-model-subagent-preview') {
        for (const op of ops) {
          if (op.op === 'set') config[op.path[0]] = op.value
        }
        return
      }
      throw new Error(`Unexpected namespace: ${ns}`)
    },
  })

  await ctx.plugin(ToolsService)
  await ctx.plugin(nativeRegistry)
  const harness = ctx.plugin({
    inject: teamsAvailable
      ? [...host.inject, 'agentTeams', 'subagentModelSelection', 'settings']
      : [...host.inject, 'subagentModelSelection', 'settings'],
    apply() {},
  })
  await harness
  ctx = harness.ctx

  const presetKey = {}
  const preset = createScope(ctx, presetKey)
  await preset.ctx.plugin(nativeSubagent, { provider: 'spawn', modelSelection: true, modelDiscovery: true, toolName: 'subagent' })
  const fork = {
    name: 'subagent_fork',
    description: 'unchanged fork',
    parameters: { type: 'object' },
    output: { schema: { type: 'object' }, render: () => [] },
    execute: async () => ({ original: true }),
  }
  preset.ctx.tools.register(fork)

  function agent(id, { origin, presetId = 'standard', scopeParent = presetKey } = {}) {
    const value = {
      id,
      options: { provider: 'gpt', model: 'parent', reasoningEffort: 'high' },
      session: {
        header: { id, agentPreset: presetId, ...(origin ? { origin } : {}) },
        firstLiveSeq: 0,
        snapshotEvents: () => [],
        ownEvents: () => [],
      },
      model: { current: () => ({ provider: 'gpt', model: 'parent' }) },
    }
    const scope = createScope(ctx, value)
    if (scopeParent) bindings.set(value, bindScopeParent(value, scopeParent))
    value.ctx = scope.ctx
    live.push(value)
    return value
  }

  const config = { forceAgentTeams: true, muteTeamNotice: false }
  const existing = agent('existing')
  const original = ctx.tools.get('subagent', existing)
  const owner = ctx.plugin({ inject: host.inject, apply: inner => host.apply(inner, config) })
  await owner

  async function run(target, args = {}, definition = ctx.tools.get('subagent', target)) {
    return definition.execute({ description: 'test worker', prompt: 'work', ...args }, { agent: target, signal: new AbortController().signal })
  }

  return { rootCtx, ctx, config, nativeState, limitsState, existing, original, owner, fork, agent, roots, activations, preflights, teamChanges, promptContexts, llmStreams, routes, setStreamFactory: fn => { nextStreamFactory = fn }, run }
}

test('companion never wraps native subagent and delegates defaultModel directly to DSH native settings', async t => {
  const f = await fixture()
  t.after(() => f.rootCtx.fiber.dispose())
  const { ctx, existing, nativeState, owner } = f

  // Native subagent tool is NOT wrapped or shadowed.
  const definition = ctx.tools.get('subagent', existing)
  assert.equal(definition, f.original, 'plugin must not replace or wrap native subagent tool')
  assert.equal(ctx.tools.get('subagent_fork', existing), f.fork)
  assert.equal(f.teamChanges.length, 0, 'loading plugin does not alter existing session teams')

  // Native tool reads native defaultModel live.
  await f.run(existing, {}, definition)
  assert.deepEqual(f.activations.at(-1).agentOptions, { provider: 'ds', model: 'A', reasoningEffort: undefined })

  // Configure via plugin tool mutates native subagent-model-selection-settings directly.
  const configure = ctx.tools.get('cross_model_subagent_configure', existing)
  const statusTool = ctx.tools.get('cross_model_subagent_status', existing)
  const exec = { agent: existing, signal: new AbortController().signal }

  const updated = await configure.execute({ mode: 'route', provider: 'ds', model: 'B' }, exec)
  assert.equal(updated.ok, true)
  assert.deepEqual(nativeState.defaultModel, { provider: 'ds', model: 'B' })
  await f.run(existing, {}, definition)
  assert.deepEqual(f.activations.at(-1).agentOptions, { provider: 'ds', model: 'B', reasoningEffort: undefined })

  // Explicit model selection remains governed by live native allowlist and editable via plugin tool.
  await assert.rejects(f.run(existing, { provider: 'ds', model: 'A' }), /not allowed by the current subagent model selection setting/)
  const allowResult = await configure.execute({ allowModelSelection: true, allowedModels: [{ provider: 'ds', model: 'A' }] }, exec)
  assert.equal(allowResult.ok, true)
  assert.equal(nativeState.enabled, true)
  assert.deepEqual(nativeState.allowedModels, [{ provider: 'ds', model: 'A' }])
  await f.run(existing, { provider: 'ds', model: 'A' })
  assert.deepEqual(f.activations.at(-1).agentOptions, { provider: 'ds', model: 'A', reasoningEffort: undefined })

  // Subagent recursion depth & parallelism limits are editable and synced with native subagent settings.
  const limitResult = await configure.execute({ maxDepth: 3, maxActiveSubagents: 6 }, exec)
  assert.equal(limitResult.ok, true)
  assert.deepEqual(f.limitsState, { maxDepth: 3, maxActiveSubagents: 6 })
  assert.deepEqual(limitResult.limits, { maxDepth: 3, maxActiveSubagents: 6 })
  await configure.execute({ maxDepth: null, maxActiveSubagents: null }, exec)
  assert.deepEqual(f.limitsState, { maxDepth: 1, maxActiveSubagents: 8 })

  // Status reflects live native defaultModel and live explicitModelPolicy.
  const st = await statusTool.execute({ sessionId: '   ' }, exec)
  assert.equal(st.sessionId, 'existing')
  assert.equal(st.nativeSettingsAvailable, true)
  assert.equal(st.application, 'next-subagent-call')
  assert.deepEqual(st.nativeDefaultModel, { provider: 'ds', model: 'B' })
  assert.deepEqual(st.explicitModelPolicy, [{ provider: 'ds', model: 'A' }])

  // Clearing to parent unsets native defaultModel cleanly.
  const cleared = await configure.execute({ scope: 'global', mode: 'parent' }, exec)
  assert.equal(cleared.ok, true)
  assert.equal(nativeState.defaultModel, undefined)
  await f.run(existing, {}, definition)
  assert.equal(f.activations.at(-1).agentOptions, undefined)

  // Validation and error handling.
  assert.match((await configure.execute({ mode: 'route', provider: 'missing', model: 'A' }, exec)).error, /unavailable/)
  assert.match((await configure.execute({ mode: 'route', provider: 'ds', model: 'missing' }, exec)).error, /not advertised/)
  assert.match((await configure.execute({ scope: 'session', mode: 'route', provider: 'ds', model: 'A' }, exec)).error, /Per-session/)

  // Broken native allowlist (enabled with 0 routes) never crashes status.
  nativeState.allowedModels = []
  const brokenPolicyStatus = await statusTool.execute({}, exec)
  assert.equal(brokenPolicyStatus.explicitModelPolicy, null)
  assert.match(brokenPolicyStatus.explicitModelPolicyError, /at least one allowed model/)

  // Unload cleans up plugin tools while leaving native tools untouched.
  await owner.dispose()
  assert.equal(ctx.tools.get('subagent', existing), f.original)
  assert.equal(ctx.tools.get('cross_model_subagent_configure', existing), undefined)
})

test('system prompt guidance supports standard, cordis, and ptc roots and skips children and chat presets', async t => {
  const f = await fixture()
  t.after(() => f.rootCtx.fiber.dispose())
  const prompt = f.promptContexts.find(entry => entry.name === 'cross-model-worker-default')
  assert.ok(prompt)

  assert.match(prompt.text({ agent: f.existing }), /ds\/A/)

  const ptc = f.agent('ptc-root', { presetId: 'ptc', scopeParent: null })
  assert.match(prompt.text({ agent: ptc }), /ds\/A/, 'ptc root receives delegation guidance even when tools.get("subagent") is absent')

  const chat = f.agent('chat-root', { presetId: 'chat', scopeParent: null })
  assert.equal(prompt.text({ agent: chat }), '', 'chat preset without subagent tool receives no delegation guidance')

  const child = f.agent('child', { origin: 'subagent' })
  assert.equal(prompt.text({ agent: child }), '', 'subagent children receive no root delegation guidance')

  f.nativeState.defaultModel = undefined
  assert.equal(prompt.text({ agent: f.existing }), '', 'clearing native defaultModel clears delegation guidance immediately')
})

test('forceAgentTeams enables only new startup root sessions and stays idempotent', async t => {
  const f = await fixture()
  t.after(() => f.rootCtx.fiber.dispose())

  const fresh = f.agent('fresh')
  await f.ctx.serial('agent/created', { agent: fresh, source: 'startup' })
  assert.equal(f.teamChanges.length, 1)

  const resumed = f.agent('resumed')
  await f.ctx.serial('agent/created', { agent: resumed, source: 'resume' })
  assert.equal(f.teamChanges.length, 1, 'resume never forces teams')

  const child = f.agent('child', { origin: 'subagent' })
  await f.ctx.serial('agent/created', { agent: child, source: 'startup' })
  assert.equal(f.teamChanges.length, 1, 'subagent children never force teams')

  const fAlready = await fixture({ teamAlreadyEnabled: true })
  t.after(() => fAlready.rootCtx.fiber.dispose())
  const fresh2 = fAlready.agent('fresh2')
  await fAlready.ctx.serial('agent/created', { agent: fresh2, source: 'startup' })
  assert.equal(fAlready.teamChanges.length, 0, 'already-enabled teams (e.g. native defaultEnabled) are not toggled twice')
})

for (const options of [{ teamsAvailable: false }, { teamFailure: new Error('team service offline') }]) {
  test(`team startup failure leaves the root session usable (${options.teamFailure ? 'rejected' : 'missing'})`, async t => {
    const f = await fixture(options)
    t.after(() => f.rootCtx.fiber.dispose())
    const fresh = f.agent('fresh')
    await f.ctx.serial('agent/created', { agent: fresh, source: 'startup' })
    await f.run(fresh)
    assert.deepEqual(f.activations.at(-1).agentOptions, { provider: 'ds', model: 'A', reasoningEffort: undefined })
  })
}

test('model summary routes follow the Web service lifecycle after host startup', async t => {
  const f = await fixture()
  t.after(() => f.rootCtx.fiber.dispose())
  const routes = new Set()
  const web = f.rootCtx.plugin({ apply(ctx) {
    ctx.provide('webServer', { register(route) {
      routes.add(route.path)
      return () => { routes.delete(route.path) }
    } })
  } })
  await web
  assert.deepEqual([...routes].sort(), ['/model-delegation/status', '/model-delegation/team-models', '/model-delegation/usage'])
  await web.dispose()
  assert.equal(routes.size, 0)
})

// Exercise the updater route without invoking an actual plugin installation.
const PINNED = buildGitSpec('a'.repeat(40))
const HOST = '127.0.0.1:12345'

function mountUpdate({ connection = { admit: req => req.admission } } = {}) {
  let handler
  const installs = []
  const bundles = []
  const fetchImpl = async url => new Response(JSON.stringify(url.includes('/commits/')
    ? { sha: 'a'.repeat(40) }
    : { type: 'file', content: Buffer.from(JSON.stringify({ version: '0.0.2', dsh: { bundle: {} } })).toString('base64') }))
  const pluginManager = {
    async listBundles() { return bundles },
    async updateBundle(name, version, options) {
      installs.push({ name, version, options })
      return { result: { application: 'applied' } }
    },
  }
  const services = { connection, pluginManager }
  mountUpdater({
    webServer: { register(route) { handler = route.handler } },
    get: key => services[key],
    effect: mount => mount(),
  }, {}, { registerTool: false, fetchImpl })

  async function call({ headers = {}, admission, body, peer }) {
    const req = Readable.from([Buffer.from(JSON.stringify(body))])
    Object.assign(req, { method: 'POST', headers: { host: HOST, ...headers }, admission })
    const result = {}
    await handler(req, {
      writeHead(status) { result.status = status },
      end(value) { result.body = JSON.parse(value) },
    }, peer)
    return result
  }
  async function checkInstalled() {
    if (!bundles.length) bundles.push({ name: 'dsh-cross-model-subagent', version: '0.0.1', source: buildGitSpec('b'.repeat(40)), update: 'git' })
    const result = await call({ body: { action: 'check' } })
    assert.equal(result.body.canSelfUpdate, true)
    assert.equal(result.body.spec, PINNED)
  }
  return { call, installs, bundles, checkInstalled }
}

test('check stays available with no credentials while apply is gated', async () => {
  const u = mountUpdate()
  const check = await u.call({ body: { action: 'check' }, admission: { rejection: 401 } })
  assert.equal(check.status, 200)
  assert.equal(check.body.action, 'check')
  assert.equal(check.body.installed, false)
  assert.equal(u.installs.length, 0, 'check never installs')
})

test('apply rejects an unauthenticated request with 401 and never installs', async () => {
  const u = mountUpdate()
  const r = await u.call({ body: { action: 'apply', version: '0.0.2', spec: PINNED }, admission: { rejection: 401 } })
  assert.equal(r.status, 401)
  assert.equal(u.installs.length, 0, 'an unauthenticated apply must not reach updateBundle')
})

test('apply rejects an authenticated non-owner with 403 and never installs', async () => {
  const u = mountUpdate()
  const r = await u.call({ body: { action: 'apply', version: '0.0.2', spec: PINNED }, admission: { peer: { principal: { kind: 'remote' } } } })
  assert.equal(r.status, 403)
  assert.equal(u.installs.length, 0, 'a non-owner peer must not reach updateBundle')
})

test('apply rejects a cross-origin request with 403 and never installs', async () => {
  const u = mountUpdate()
  const r = await u.call({
    headers: { origin: 'https://example.com' },
    body: { action: 'apply', version: '0.0.2', spec: PINNED },
    admission: { peer: { principal: { kind: 'owner' } } },
  })
  assert.equal(r.status, 403)
  assert.equal(u.installs.length, 0)
})

test('apply refuses with 503 when the Connection service is missing', async () => {
  const u = mountUpdate({ connection: null })
  const r = await u.call({ body: { action: 'apply', version: '0.0.2', spec: PINNED } })
  assert.equal(r.status, 503)
  assert.equal(u.installs.length, 0, 'without a Connection guard the install never proceeds')
})

test('the updater looks up the new package name before either historical name', () => {
  assert.deepEqual(candidateNames(), [
    'dsh-cross-model-subagent', '@wtyj/dsh-cross-model-subagent', '@local/dsh-cross-model-subagent',
  ])
})

test('an owner browser on the same origin reaches the simulated updateBundle', async () => {
  const u = mountUpdate()
  await u.checkInstalled()
  const r = await u.call({
    headers: { origin: `http://${HOST}` },
    admission: { peer: { principal: { kind: 'owner' } } },
    body: { action: 'apply', version: '0.0.2', spec: PINNED },
  })
  assert.equal(r.status, 200)
  assert.equal(u.installs.length, 1, 'the owner install is delegated to the plugin manager')
  assert.equal(u.installs[0].name, 'dsh-cross-model-subagent')
  assert.equal(u.installs[0].version, '0.0.2')
  assert.equal(u.installs[0].options.spec, PINNED)
})

test('an Electron owner request with no Origin reaches the simulated updateBundle', async () => {
  const u = mountUpdate()
  await u.checkInstalled()
  const r = await u.call({
    headers: {},
    admission: { peer: { principal: { kind: 'owner' } } },
    body: { action: 'apply', version: '0.0.2', spec: PINNED },
  })
  assert.equal(r.status, 200)
  assert.equal(u.installs.length, 1)
  assert.equal(u.installs[0].options.spec, PINNED)
})

test('an owner install with an unpinned spec fails before the manager is called', async () => {
  const u = mountUpdate()
  const r = await u.call({
    body: { action: 'apply', version: '0.0.2', spec: 'https://github.com/WTYJ/dsh-cross-model-subagent.git' },
    admission: { peer: { principal: { kind: 'owner' } } },
  })
  assert.equal(u.installs.length, 0, 'an unpinned spec never reaches updateBundle')
  assert.equal(r.body.ok, false)
  assert.equal(r.status, 502)
})

test('apply requires a checked version and commit that remain eligible', async () => {
  const u = mountUpdate()
  const admission = { peer: { principal: { kind: 'owner' } } }
  const apply = (version, spec) => u.call({ admission, body: { action: 'apply', version, spec } })
  assert.equal((await apply('0.0.2', PINNED)).body.ok, false)
  await u.checkInstalled()
  assert.equal((await apply('0.0.3', PINNED)).body.ok, false)
  assert.equal((await apply('0.0.2', buildGitSpec('c'.repeat(40)))).body.ok, false)
  u.bundles[0].source = 'github:example/other#' + 'd'.repeat(40)
  assert.equal((await apply('0.0.2', PINNED)).body.ok, false)
  assert.equal(u.installs.length, 0)
})

test('oversized update request body returns HTTP 400 JSON without crashing', async () => {
  const u = mountUpdate()
  const r = await u.call({ body: { action: 'check', padding: 'x'.repeat(9000) } })
  assert.equal(r.status, 400)
  assert.equal(r.body.ok, false)
  assert.match(r.body.message, /too large/)
})

test('apply trusts DSH 0.3 WebServer-resolved owner peer without re-calling connection.admit', async () => {
  const explodingConnection = {
    admit() { throw new Error('cannot get property "connection.authentication" without inject') },
  }
  const u = mountUpdate({ connection: explodingConnection })
  await u.checkInstalled()

  const denied = await u.call({
    peer: { principal: { kind: 'remote' } },
    body: { action: 'apply', version: '0.0.2', spec: PINNED },
  })
  assert.equal(denied.status, 403)
  assert.equal(u.installs.length, 0)

  const ok = await u.call({
    peer: { principal: { kind: 'owner' } },
    body: { action: 'apply', version: '0.0.2', spec: PINNED },
  })
  assert.equal(ok.status, 200)
  assert.equal(u.installs.length, 1)
  assert.equal(u.installs[0].options.spec, PINNED)
})

test('llm/stream routes purpose=auto-review according to autoReviewMode without affecting normal turns', async t => {
  const f = await fixture()
  t.after(() => f.rootCtx.fiber.dispose())
  const drain = async iter => { for await (const _ of iter) {} }

  // 1. Default session mode leaves auto-review on the session model.
  await drain(f.ctx.llm.stream(Object.freeze({ provider: 'gpt', model: 'parent', purpose: 'auto-review', messages: [] })))
  assert.equal(f.llmStreams.at(-1).provider, 'gpt')
  assert.equal(f.llmStreams.at(-1).model, 'parent')

  // 2. Follow default Subagent model (`ds/A`).
  const configure = f.ctx.tools.get('cross_model_subagent_configure', f.existing)
  const exec = { agent: f.existing, signal: new AbortController().signal }
  const subRes = await configure.execute({ autoReviewMode: 'subagent' }, exec)
  assert.equal(subRes.ok, true)
  assert.deepEqual(subRes.autoReview, {
    mode: 'subagent', route: { provider: 'ds', model: 'A' }, fallback: false, reasoningEffort: null, fallbackToSession: true,
  })
  await drain(f.ctx.llm.stream(Object.freeze({ provider: 'gpt', model: 'parent', purpose: 'auto-review', messages: [] })))
  assert.equal(f.llmStreams.at(-1).provider, 'ds')
  assert.equal(f.llmStreams.at(-1).model, 'A')

  // 3. Ordinary main turns (no purpose) are never rewritten.
  await drain(f.ctx.llm.stream(Object.freeze({ provider: 'gpt', model: 'parent', messages: [] })))
  assert.equal(f.llmStreams.at(-1).provider, 'gpt')
  assert.equal(f.llmStreams.at(-1).model, 'parent')

  // 4. Custom dedicated review model (`ds/B`) + reasoningEffort (`low`).
  const customRes = await configure.execute({ autoReviewMode: 'custom', autoReviewProvider: 'ds', autoReviewModel: 'B', autoReviewReasoningEffort: 'low' }, exec)
  assert.equal(customRes.ok, true)
  assert.deepEqual(customRes.autoReview, {
    mode: 'custom', route: { provider: 'ds', model: 'B' }, fallback: false, reasoningEffort: 'low', fallbackToSession: true,
  })
  await drain(f.ctx.llm.stream(Object.freeze({ provider: 'gpt', model: 'parent', purpose: 'auto-review', messages: [] })))
  assert.equal(f.llmStreams.at(-1).provider, 'ds')
  assert.equal(f.llmStreams.at(-1).model, 'B')
  assert.equal(f.llmStreams.at(-1).reasoningEffort, 'low')

  // 4b. Unsupported review effort (`off` on `ds/B`, which only supports `low`/`medium`) is omitted safely.
  f.config.autoReviewReasoningEffort = 'off'
  await drain(f.ctx.llm.stream(Object.freeze({ provider: 'gpt', model: 'parent', purpose: 'auto-review', messages: [] })))
  assert.equal(f.llmStreams.at(-1).provider, 'ds')
  assert.equal(f.llmStreams.at(-1).model, 'B')
  assert.equal(f.llmStreams.at(-1).reasoningEffort, undefined)

  // 5. Missing/unavailable provider safely falls back to the session model when autoReviewFallback is enabled.
  f.config.autoReviewProvider = 'offline-provider'
  f.config.autoReviewModel = 'ghost'
  await drain(f.ctx.llm.stream(Object.freeze({ provider: 'gpt', model: 'parent', purpose: 'auto-review', messages: [] })))
  assert.equal(f.llmStreams.at(-1).provider, 'gpt')
  assert.equal(f.llmStreams.at(-1).model, 'parent')
})

test('llm/stream taps auto-review usage once per call across session and routed modes and exposes it on /usage', async t => {
  const f = await fixture({ withWebServer: true })
  t.after(() => f.rootCtx.fiber.dispose())
  const drain = async iter => { for await (const _ of iter) {} }

  f.setStreamFactory(options => (async function* () {
    if (options.model === 'B') {
      yield { type: 'usage', usage: { inputTokens: 300, cacheReadTokens: 100, outputTokens: 40 } }
      throw new Error('review transport failure')
    }
    yield { type: 'text-delta', index: 0, text: '{"risk":"low","decision":"allow"}' }
    yield { type: 'usage', usage: { inputTokens: 500, cacheReadTokens: 200, cacheWriteTokens: 50, outputTokens: 60 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })())

  // 1. Session-mode auto-review (no rewrite) is tracked once.
  await drain(f.ctx.llm.stream(Object.freeze({ provider: 'gpt', model: 'parent', purpose: 'auto-review', sessionId: 'existing', messages: [] })))

  // 2. Rewritten subagent-mode auto-review (`ds/A`) is tracked ONCE (not double-counted on re-entry).
  f.config.autoReviewMode = 'subagent'
  await drain(f.ctx.llm.stream(Object.freeze({ provider: 'gpt', model: 'parent', purpose: 'auto-review', sessionId: 'existing', messages: [] })))

  // 3. With autoReviewFallback=false, a throwing custom review model (`ds/B`) fails strictly without calling the session model.
  f.config.autoReviewMode = 'custom'
  f.config.autoReviewProvider = 'ds'
  f.config.autoReviewModel = 'B'
  f.config.autoReviewFallback = false
  await assert.rejects(
    drain(f.ctx.llm.stream(Object.freeze({ provider: 'gpt', model: 'parent', purpose: 'auto-review', sessionId: 'existing', messages: [] }))),
    /review transport failure/,
  )

  // 4. Ordinary main turn (no purpose) is ignored by the auto-review tracker.
  await drain(f.ctx.llm.stream(Object.freeze({ provider: 'gpt', model: 'parent', sessionId: 'existing', messages: [] })))

  // 5. An auto-review stream returned but never iterated must not leak a stuck runningCount entry.
  f.ctx.llm.stream(Object.freeze({ provider: 'gpt', model: 'parent', purpose: 'auto-review', sessionId: 'existing', messages: [] }))

  const usageRoute = f.routes.get('/model-delegation/usage')
  assert.ok(usageRoute, 'usage route should be registered')
  let status = 0
  let body = null
  const req = new EventEmitter()
  Object.assign(req, { method: 'GET', url: '/model-delegation/usage?sessionId=existing', headers: { host: '127.0.0.1:4242' } })
  const res = new EventEmitter()
  Object.assign(res, {
    writeHead(code) { status = code },
    end(text) { body = JSON.parse(text) },
  })
  await usageRoute.handler(req, res, { principal: { kind: 'owner' } })

  assert.equal(status, 200)
  assert.equal(body.ok, true)
  assert.equal(body.autoReview.calls, 3)
  assert.equal(body.autoReview.runningCount, 0)
  assert.equal(body.autoReview.failedCount, 1)
  assert.equal(body.autoReview.fallbackCount, 0)
  // Two successful calls (500+200+50+60 = 810 each) + one failed call (300+100+40 = 440) = 2060 total.
  assert.equal(body.autoReview.totals.totalTokens, 2060)
  assert.equal(body.autoReview.totals.effectiveTokens, 1560)
  assert.equal(body.autoReview.byModel.length, 3)
  const byKey = new Map(body.autoReview.byModel.map(row => [`${row.provider}/${row.model}`, row]))
  assert.equal(byKey.get('gpt/parent').calls, 1)
  assert.equal(byKey.get('gpt/parent').totals.totalTokens, 810)
  assert.equal(byKey.get('ds/A').calls, 1)
  assert.equal(byKey.get('ds/A').totals.totalTokens, 810)
  assert.equal(byKey.get('ds/B').calls, 1)
  assert.equal(byKey.get('ds/B').failedCount, 1)
  assert.equal(byKey.get('ds/B').totals.totalTokens, 440)
})

test('autoReviewFallback=true recovers from runtime errors and invalid JSON via session model, and respects user abort', async t => {
  const f = await fixture({ withWebServer: true })
  t.after(() => f.rootCtx.fiber.dispose())
  const collect = async iter => { const out = []; for await (const ch of iter) out.push(ch); return out }

  f.config.autoReviewMode = 'custom'
  f.config.autoReviewProvider = 'ds'
  f.config.autoReviewModel = 'B'
  f.config.autoReviewFallback = true

  // 1. Routed model throws at runtime -> falls back to session model (`gpt/parent`).
  f.setStreamFactory(options => (async function* () {
    if (options.model === 'B') {
      yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 10 } }
      throw new Error('429 rate limited')
    }
    yield { type: 'text-delta', index: 0, text: '{"risk":"low","decision":"allow"}' }
    yield { type: 'usage', usage: { inputTokens: 400, outputTokens: 20 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })())
  const chunks1 = await collect(f.ctx.llm.stream(Object.freeze({ provider: 'gpt', model: 'parent', purpose: 'auto-review', sessionId: 'existing', messages: [] })))
  assert.equal(chunks1.some(c => c.type === 'text-delta' && c.text.includes('"allow"')), true)
  assert.equal(f.llmStreams.at(-1).provider, 'gpt')
  assert.equal(f.llmStreams.at(-1).model, 'parent')

  // 2. Routed model emits malformed non-JSON text -> falls back to session model.
  f.setStreamFactory(options => (async function* () {
    if (options.model === 'B') {
      yield { type: 'text-delta', index: 0, text: 'Looks completely fine to me!' }
      yield { type: 'usage', usage: { inputTokens: 150, outputTokens: 15 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    yield { type: 'text-delta', index: 0, text: '{"risk":"high","decision":"deny","reason":"unsafe"}' }
    yield { type: 'usage', usage: { inputTokens: 450, outputTokens: 25 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })())
  const chunks2 = await collect(f.ctx.llm.stream(Object.freeze({ provider: 'gpt', model: 'parent', purpose: 'auto-review', sessionId: 'existing', messages: [] })))
  assert.equal(chunks2.some(c => c.type === 'text-delta' && c.text.includes('"deny"')), true)
  assert.equal(f.llmStreams.at(-1).model, 'parent')

  // 3. User-aborted request never falls back to the main model.
  const abortController = new AbortController()
  const countBeforeAbort = f.llmStreams.length
  f.setStreamFactory(options => (async function* () {
    abortController.abort(new Error('user stopped'))
    throw new Error('aborted by caller')
  })())
  await assert.rejects(
    collect(f.ctx.llm.stream(Object.freeze({ provider: 'gpt', model: 'parent', purpose: 'auto-review', sessionId: 'existing', signal: abortController.signal, messages: [] }))),
    /aborted by caller/,
  )
  assert.equal(f.llmStreams.length, countBeforeAbort + 1, 'aborted call must not invoke fallback')

  // Verify /usage reflects fallbackCount=2 and failedCount=3 (2 fallbacks + 1 abort).
  const usageRoute = f.routes.get('/model-delegation/usage')
  let body = null
  const req = Object.assign(new EventEmitter(), { method: 'GET', url: '/model-delegation/usage?sessionId=existing', headers: { host: '127.0.0.1:4242' } })
  const res = Object.assign(new EventEmitter(), { writeHead() {}, end(t) { body = JSON.parse(t) } })
  await usageRoute.handler(req, res, { principal: { kind: 'owner' } })
  assert.equal(body.autoReview.fallbackCount, 2)
  assert.equal(body.autoReview.failedCount, 3)
  assert.equal(body.autoReview.calls, 5)
})

test('agent/created applies defaultReasoningEffort only to ordinary fresh non-fork subagents', async t => {
  const f = await fixture()
  t.after(() => f.rootCtx.fiber.dispose())

  f.config.defaultReasoningEffort = 'low'

  const makeChild = ({ id, route = { provider: 'ds', model: 'A' }, isSeeded = false, explicitEffort = undefined, parentSession = 'existing' }) => {
    const selections = []
    return {
      id,
      options: { provider: route.provider, model: route.model, ...(explicitEffort !== undefined ? { reasoningEffort: explicitEffort } : {}) },
      session: {
        header: { id, origin: 'subagent', parentSession, ...(isSeeded ? { isSeeded: true } : {}) },
        firstLiveSeq: 0,
        snapshotEvents: () => [],
        ownEvents: () => [],
      },
      model: {
        current: () => ({ ...route }),
        select: sel => selections.push(sel),
      },
      selections,
    }
  }

  // 1. Fresh ordinary subagent using native default (`ds/A`) receives `low` effort.
  const normalChild = makeChild({ id: 'child-1' })
  await f.rootCtx.serial('agent/created', { agent: normalChild, source: 'create' })
  assert.deepEqual(normalChild.selections, [{ provider: 'ds', model: 'A', reasoningEffort: 'low' }])

  // 2. Seeded `subagent_fork` child is NEVER modified.
  const forkChild = makeChild({ id: 'child-fork', isSeeded: true })
  await f.rootCtx.serial('agent/created', { agent: forkChild, source: 'create' })
  assert.deepEqual(forkChild.selections, [])

  // 3. Explicit agent-chosen `reasoningEffort` is NEVER overwritten.
  const explicitChild = makeChild({ id: 'child-explicit', explicitEffort: 'high' })
  await f.rootCtx.serial('agent/created', { agent: explicitChild, source: 'create' })
  assert.deepEqual(explicitChild.selections, [])

  // 4. Child explicitly delegated to a different model (`ds/B`) than native default (`ds/A`) is NOT overwritten.
  const otherModelChild = makeChild({ id: 'child-other', route: { provider: 'ds', model: 'B' } })
  await f.rootCtx.serial('agent/created', { agent: otherModelChild, source: 'create' })
  assert.deepEqual(otherModelChild.selections, [])

  // 5. Unsupported effort for the target model is safely skipped.
  f.config.defaultReasoningEffort = 'ultra-nonexistent'
  const unsupportedChild = makeChild({ id: 'child-unsupported' })
  await f.rootCtx.serial('agent/created', { agent: unsupportedChild, source: 'create' })
  assert.deepEqual(unsupportedChild.selections, [])

  // 6. Resumed subagent (`source: 'resume'`) is untouched.
  f.config.defaultReasoningEffort = 'low'
  const resumedChild = makeChild({ id: 'child-resume' })
  await f.rootCtx.serial('agent/created', { agent: resumedChild, source: 'resume' })
  assert.deepEqual(resumedChild.selections, [])
})
