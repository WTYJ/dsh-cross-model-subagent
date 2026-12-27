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
const nativeLlm = await installed('@deepseek-ai/dsh-llm')
const nativeAux = await installed('@deepseek-ai/dsh-auxiliary-model')
const nativeAuxSlot = await installed('@deepseek-ai/dsh-auxiliary-model/slot')

// Real Cordis, ToolsService, native tool registry, scope hierarchy, and official
// DSH 0.4 `dsh-tool-subagent`, `dsh-auxiliary-model`, and `dsh-llm`.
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
  const nativeAuxState = {}
  const nativeReviewState = {}
  const nativeTeamState = {
    defaultEnabled: false,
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
        { ns: host.NATIVE_AUXILIARY_NS, value: { ...nativeAuxState } },
        { ns: host.NATIVE_AUTO_REVIEW_NS, value: { ...nativeReviewState } },
        { ns: host.NATIVE_AGENT_TEAM_NS, value: { ...nativeTeamState } },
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
      if (ns === host.NATIVE_AUXILIARY_NS) {
        const draft = { ...nativeAuxState }
        for (const op of ops) {
          if (op.op === 'set') draft[op.path[0]] = op.value
          else if (op.op === 'unset') delete draft[op.path[0]]
        }
        // Validate against DSH 0.4's REAL `@deepseek-ai/dsh-auxiliary-model` Config!
        nativeAux.AuxiliaryModel.Config(draft)
        for (const k of Object.keys(nativeAuxState)) delete nativeAuxState[k]
        Object.assign(nativeAuxState, draft)
        return
      }
      if (ns === host.NATIVE_AUTO_REVIEW_NS) {
        const draft = { ...nativeReviewState }
        for (const op of ops) {
          if (op.op === 'set') draft[op.path[0]] = op.value
          else if (op.op === 'unset') delete draft[op.path[0]]
        }
        // Validate against DSH 0.4's REAL `@deepseek-ai/dsh-auxiliary-model/slot` Schemastery Config!
        nativeAuxSlot.Config(draft)
        for (const k of Object.keys(nativeReviewState)) delete nativeReviewState[k]
        Object.assign(nativeReviewState, draft)
        return
      }
      if (ns === host.NATIVE_AGENT_TEAM_NS) {
        for (const op of ops) {
          if (op.op === 'set' && op.path[0] === 'defaultEnabled') nativeTeamState.defaultEnabled = op.value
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

  const config = { muteTeamNotice: false, autoReviewFallback: true }
  const existing = agent('existing')
  const original = ctx.tools.get('subagent', existing)
  const owner = ctx.plugin({ inject: host.inject, apply: inner => host.apply(inner, config) })
  await owner

  async function run(target, args = {}, definition = ctx.tools.get('subagent', target)) {
    return definition.execute({ description: 'test worker', prompt: 'work', ...args }, { agent: target, signal: new AbortController().signal })
  }

  return { rootCtx, ctx, config, nativeState, limitsState, nativeAuxState, nativeReviewState, nativeTeamState, existing, original, owner, fork, agent, roots, activations, preflights, teamChanges, promptContexts, llmStreams, routes, setStreamFactory: fn => { nextStreamFactory = fn }, run }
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

test('agent/created delegates new-session Agent Teams default to DSH 0.4 native agent-team without duplicate hooks', async t => {
  const f = await fixture()
  t.after(() => f.rootCtx.fiber.dispose())

  // Host no longer duplicates TeamService's startup hook; native `agent-team.defaultEnabled` owns it.
  const fresh = f.agent('fresh')
  await f.ctx.serial('agent/created', { agent: fresh, source: 'startup' })
  assert.equal(f.teamChanges.length, 0)

  // Plugin configure tool edits native `agent-team.defaultEnabled` directly.
  const configure = f.ctx.tools.get('cross_model_subagent_configure', f.existing)
  const exec = { agent: f.existing, signal: new AbortController().signal }
  const enabledRes = await configure.execute({ agentTeamsDefault: true }, exec)
  assert.equal(enabledRes.ok, true)
  assert.equal(f.nativeTeamState.defaultEnabled, true)
  assert.equal(enabledRes.agentTeamsDefault, true)

  const disabledRes = await configure.execute({ agentTeamsDefault: false }, exec)
  assert.equal(disabledRes.ok, true)
  assert.equal(f.nativeTeamState.defaultEnabled, false)
  assert.equal(disabledRes.agentTeamsDefault, false)
})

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

test('configure mutates DSH 0.4 native auxiliary-model-auto-review and llm/stream preserves native routing', async t => {
  const f = await fixture()
  t.after(() => f.rootCtx.fiber.dispose())
  const drain = async iter => { for await (const _ of iter) {} }

  const configure = f.ctx.tools.get('cross_model_subagent_configure', f.existing)
  const exec = { agent: f.existing, signal: new AbortController().signal }

  // 1. Switch native auxiliary-model-auto-review to shared auxiliary model.
  const auxRes = await configure.execute({ autoReviewMode: 'auxiliary' }, exec)
  assert.equal(auxRes.ok, true)
  assert.equal(f.nativeReviewState.model, 'auxiliary')
  assert.deepEqual(auxRes.autoReview, {
    mode: 'auxiliary', route: null, reasoningEffort: null, nativeAvailable: true, fallbackToSession: true,
  })

  // 2. Switch to custom model (`ds/B`) + effort (`low`), validated against REAL `dsh-auxiliary-model/slot` Config.
  const customRes = await configure.execute({ autoReviewMode: 'custom', autoReviewProvider: 'ds', autoReviewModel: 'B', autoReviewReasoningEffort: 'low' }, exec)
  assert.equal(customRes.ok, true)
  assert.deepEqual(f.nativeReviewState, { model: { provider: 'ds', model: 'B' }, reasoningEffort: 'low' })
  assert.deepEqual(customRes.autoReview, {
    mode: 'custom', route: { provider: 'ds', model: 'B' }, reasoningEffort: 'low', nativeAvailable: true, fallbackToSession: true,
  })

  // 3. Clearing effort MUST unset `reasoningEffort` (DSH 0.4 schema requires min length 1).
  const clearEffortRes = await configure.execute({ autoReviewReasoningEffort: '' }, exec)
  assert.equal(clearEffortRes.ok, true)
  assert.equal('reasoningEffort' in f.nativeReviewState, false)
  assert.equal(clearEffortRes.autoReview.reasoningEffort, null)

  // 4. Unsupported effort on the selected review model is rejected before writing.
  const badEffortRes = await configure.execute({ autoReviewReasoningEffort: 'off' }, exec)
  assert.equal(badEffortRes.ok, false)
  assert.match(badEffortRes.error, /not supported/)

  // 5. Switch back to primary.
  const primaryRes = await configure.execute({ autoReviewMode: 'primary' }, exec)
  assert.equal(primaryRes.ok, true)
  assert.equal(f.nativeReviewState.model, 'primary')

  // 5b. Configure DSH 0.4 native shared `auxiliary-model` directly (validated against real AuxiliaryModel.Config).
  const setAuxRes = await configure.execute({ auxiliaryMode: 'custom', auxiliaryProvider: 'ds', auxiliaryModel: 'A', auxiliaryReasoningEffort: 'off' }, exec)
  assert.equal(setAuxRes.ok, true)
  assert.deepEqual(f.nativeAuxState, { model: { provider: 'ds', model: 'A' }, reasoningEffort: 'off' })
  assert.deepEqual(setAuxRes.auxiliaryModel, {
    mode: 'custom', route: { provider: 'ds', model: 'A' }, reasoningEffort: 'off', nativeAvailable: true,
  })
  // Switching auxiliary model to `ds/B` (which does NOT support `off`) without passing effort
  // automatically unsets the stale incompatible `reasoningEffort`.
  const switchAuxRes = await configure.execute({ auxiliaryMode: 'custom', auxiliaryProvider: 'ds', auxiliaryModel: 'B' }, exec)
  assert.equal(switchAuxRes.ok, true)
  assert.deepEqual(f.nativeAuxState, { model: { provider: 'ds', model: 'B' } })
  assert.equal('reasoningEffort' in f.nativeAuxState, false)

  // Same automatic stale-effort cleanup when switching autoReviewModel from `ds/A` (`off`) -> `ds/B` (`low`/`medium` only).
  await configure.execute({ autoReviewMode: 'custom', autoReviewProvider: 'ds', autoReviewModel: 'A', autoReviewReasoningEffort: 'off' }, exec)
  assert.deepEqual(f.nativeReviewState, { model: { provider: 'ds', model: 'A' }, reasoningEffort: 'off' })
  const switchReviewRes = await configure.execute({ autoReviewMode: 'custom', autoReviewProvider: 'ds', autoReviewModel: 'B' }, exec)
  assert.equal(switchReviewRes.ok, true)
  assert.deepEqual(f.nativeReviewState, { model: { provider: 'ds', model: 'B' } })
  assert.equal('reasoningEffort' in f.nativeReviewState, false)

  // Setting autoReviewMode to `auxiliary` also unsets stale effort incompatible with the fixed shared auxiliary model (`ds/B`).
  await configure.execute({ autoReviewMode: 'custom', autoReviewProvider: 'ds', autoReviewModel: 'A', autoReviewReasoningEffort: 'off' }, exec)
  const switchToAuxReview = await configure.execute({ autoReviewMode: 'auxiliary' }, exec)
  assert.equal(switchToAuxReview.ok, true)
  assert.deepEqual(f.nativeReviewState, { model: 'auxiliary' })
  assert.equal('reasoningEffort' in f.nativeReviewState, false)

  const clearAuxEffortRes = await configure.execute({ auxiliaryReasoningEffort: '' }, exec)
  assert.equal(clearAuxEffortRes.ok, true)
  assert.equal('reasoningEffort' in f.nativeAuxState, false)
  const resetAuxRes = await configure.execute({ auxiliaryMode: 'automatic' }, exec)
  assert.equal(resetAuxRes.ok, true)
  assert.equal(f.nativeAuxState.model, 'automatic')

  // 5c. Unavailable native namespace fails atomically before mutating any other namespace.
  const origDescribe = f.ctx.settings.describe
  f.ctx.settings.describe = () => origDescribe().filter(entry => entry.ns !== host.NATIVE_AUXILIARY_NS)
  const prevDefault = { ...f.nativeState.defaultModel }
  const missingNsRes = await configure.execute({
    mode: 'route', provider: 'ds', model: 'B',
    auxiliaryMode: 'automatic',
  }, exec)
  f.ctx.settings.describe = origDescribe
  assert.equal(missingNsRes.ok, false)
  assert.match(missingNsRes.error, /auxiliary-model.*unavailable/)
  assert.deepEqual(f.nativeState.defaultModel, prevDefault, 'missing second namespace must not partially mutate defaultModel')

  // 6. llm/stream never rewrites native routing or ordinary turns.
  await drain(f.ctx.llm.stream(Object.freeze({ provider: 'ds', model: 'B', reasoningEffort: 'low', purpose: 'auto-review', sessionId: 'existing', messages: [] })))
  assert.equal(f.llmStreams.at(-1).provider, 'ds')
  assert.equal(f.llmStreams.at(-1).model, 'B')
  assert.equal(f.llmStreams.at(-1).reasoningEffort, 'low')

  await drain(f.ctx.llm.stream(Object.freeze({ provider: 'gpt', model: 'parent', messages: [] })))
  assert.equal(f.llmStreams.at(-1).provider, 'gpt')
  assert.equal(f.llmStreams.at(-1).model, 'parent')
})

test('llm/stream taps auto-review usage once per call across primary and native cross-model calls and exposes it on /usage', async t => {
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

  // 1. Primary-model auto-review is tracked once.
  await drain(f.ctx.llm.stream(Object.freeze({ provider: 'gpt', model: 'parent', purpose: 'auto-review', sessionId: 'existing', messages: [] })))

  // 2. Native cross-model auto-review (`ds/A`) is tracked ONCE.
  await drain(f.ctx.llm.stream(Object.freeze({ provider: 'ds', model: 'A', purpose: 'auto-review', sessionId: 'existing', messages: [] })))

  // 3. With autoReviewFallback=false, a throwing cross-model review (`ds/B`) fails strictly without calling primary.
  f.config.autoReviewFallback = false
  await assert.rejects(
    drain(f.ctx.llm.stream(Object.freeze({ provider: 'ds', model: 'B', purpose: 'auto-review', sessionId: 'existing', messages: [] }))),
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

test('autoReviewFallback=true recovers natively routed cross-model failures via session primary model and respects abort', async t => {
  const f = await fixture({ withWebServer: true })
  t.after(() => f.rootCtx.fiber.dispose())
  const collect = async iter => { const out = []; for await (const ch of iter) out.push(ch); return out }

  f.config.autoReviewFallback = true

  // 1. Natively routed review model (`ds/B`) throws at runtime -> falls back to session primary (`gpt/parent`).
  f.setStreamFactory(options => (async function* () {
    if (options.model === 'B') {
      yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 10 } }
      throw new Error('429 rate limited')
    }
    yield { type: 'text-delta', index: 0, text: '{"risk":"low","decision":"allow"}' }
    yield { type: 'usage', usage: { inputTokens: 400, outputTokens: 20 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })())
  const chunks1 = await collect(f.ctx.llm.stream(Object.freeze({ provider: 'ds', model: 'B', maxTokens: 99999, purpose: 'auto-review', sessionId: 'existing', messages: [] })))
  assert.equal(chunks1.some(c => c.type === 'text-delta' && c.text.includes('"allow"')), true)
  assert.equal(f.llmStreams.at(-1).provider, 'gpt')
  assert.equal(f.llmStreams.at(-1).model, 'parent')
  assert.equal(f.llmStreams.at(-1).maxTokens, undefined, 'review model maxTokens must not leak onto primary fallback')

  // 2. Natively routed review model emits malformed non-JSON text -> falls back to session primary.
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
  const chunks2 = await collect(f.ctx.llm.stream(Object.freeze({ provider: 'ds', model: 'B', purpose: 'auto-review', sessionId: 'existing', messages: [] })))
  assert.equal(chunks2.some(c => c.type === 'text-delta' && c.text.includes('"deny"')), true)
  assert.equal(f.llmStreams.at(-1).model, 'parent')

  // 3. User-aborted request never falls back to the primary model.
  const abortController = new AbortController()
  const countBeforeAbort = f.llmStreams.length
  f.setStreamFactory(options => (async function* () {
    abortController.abort(new Error('user stopped'))
    throw new Error('aborted by caller')
  })())
  await assert.rejects(
    collect(f.ctx.llm.stream(Object.freeze({ provider: 'ds', model: 'B', purpose: 'auto-review', sessionId: 'existing', signal: abortController.signal, messages: [] }))),
    /aborted by caller/,
  )
  assert.equal(f.llmStreams.length, countBeforeAbort + 1, 'aborted call must not invoke fallback')

  // 3b. Abort occurring during fallback resolveCallConfig must NOT invoke a fallback stream.
  const abortDuringResolve = new AbortController()
  const countBeforeResolveAbort = f.llmStreams.length
  const origResolve = f.ctx.llm.resolveCallConfig
  f.ctx.llm.resolveCallConfig = async (route, sig) => {
    abortDuringResolve.abort(new Error('stopped during resolve'))
    sig?.throwIfAborted()
    return origResolve(route, sig)
  }
  f.setStreamFactory(() => (async function* () {
    yield { type: 'text-delta', index: 0, text: 'malformed output' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })())
  await assert.rejects(
    collect(f.ctx.llm.stream(Object.freeze({ provider: 'ds', model: 'B', purpose: 'auto-review', sessionId: 'existing', signal: abortDuringResolve.signal, messages: [] }))),
    /stopped during resolve/,
  )
  f.ctx.llm.resolveCallConfig = origResolve
  assert.equal(f.llmStreams.length, countBeforeResolveAbort + 1, 'abort during fallback resolveCallConfig must not start fallback stream')

  // Verify /usage reflects fallbackCount=3 and failedCount=4 (2 recovered fallbacks + 1 stream abort + 1 resolve abort).
  const usageRoute = f.routes.get('/model-delegation/usage')
  let body = null
  const req = Object.assign(new EventEmitter(), { method: 'GET', url: '/model-delegation/usage?sessionId=existing', headers: { host: '127.0.0.1:4242' } })
  const res = Object.assign(new EventEmitter(), { writeHead() {}, end(t) { body = JSON.parse(t) } })
  await usageRoute.handler(req, res, { principal: { kind: 'owner' } })
  assert.equal(body.autoReview.fallbackCount, 3)
  assert.equal(body.autoReview.failedCount, 4)
  assert.equal(body.autoReview.calls, 6)
})

test('real DSH 0.4 LlmRuntime.prepareCall + AuxiliaryModel works end-to-end with auto-review observation and fallback', async t => {
  const rootCtx = new Context()
  t.after(() => rootCtx.fiber.dispose())

  await rootCtx.plugin(nativeLlm.LlmRuntime)
  await rootCtx.plugin(nativeAux.AuxiliaryModel, {})

  const observedCalls = []
  let failReviewModel = false
  class FakeAdapter extends nativeLlm.LlmAdapter {
    describeProvider(provider) { return { id: provider, name: provider } }
    async listModels(provider) {
      return provider === 'ds'
        ? [{ id: 'review-fast', name: 'Review Fast', reasoning: { efforts: [{ id: 'off', name: 'Off' }, { id: 'low', name: 'Low' }], defaultEffort: 'low' } }]
        : [{ id: 'main-pro', name: 'Main Pro', reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'high' } }]
    }
    async resolveModel(provider, model) {
      const list = await this.listModels(provider)
      const found = list.find(m => m.id === model)
      return found ? { provider, ...found } : { provider, id: model, name: model }
    }
    async *stream(options) {
      observedCalls.push({ provider: options.provider, model: options.model, reasoningEffort: options.reasoningEffort, purpose: options.purpose })
      if (options.model === 'review-fast' && failReviewModel) {
        yield { type: 'text-delta', index: 0, text: 'invalid non-json response' }
        yield { type: 'usage', usage: { inputTokens: 120, outputTokens: 12 } }
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }
      yield { type: 'text-delta', index: 0, text: '{"risk":"low","decision":"allow"}' }
      yield { type: 'usage', usage: { inputTokens: 250, outputTokens: 25 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  const adapter = new FakeAdapter()
  const disposeAdapter = rootCtx.llm.registerAdapter(['gpt', 'ds'], adapter)
  t.after(disposeAdapter)

  // Register real auxiliary-model preference for `auto-review` -> ds/review-fast (effort: off).
  const disposePref = rootCtx.auxiliaryModel.registerPreference('auto-review', () => ({
    model: { provider: 'ds', model: 'review-fast' },
    reasoningEffort: 'off',
  }))
  t.after(disposePref)

  const liveAgent = {
    id: 'root-e2e',
    session: { header: { id: 'root-e2e' }, ownEvents: () => [] },
    model: { current: () => ({ provider: 'gpt', model: 'main-pro', reasoningEffort: 'high' }) },
  }
  rootCtx.provide('tools', { register: () => () => {}, get: () => null })
  rootCtx.provide('agents', { list: () => [liveAgent], get: id => id === 'root-e2e' ? liveAgent : undefined })
  rootCtx.provide('subagents', { getProvider: () => null, rootOf: a => a })
  rootCtx.provide('systemPrompt', { context: () => () => {}, getContextOrder: () => 120 })

  const routes = new Map()
  rootCtx.provide('webServer', {
    getOrigin: () => 'http://127.0.0.1:4242',
    register(entry) { routes.set(entry.path, entry); return () => routes.delete(entry.path) },
  })

  await rootCtx.plugin({ inject: host.inject, apply: inner => host.apply(inner, { autoReviewFallback: true }) })

  // Invoke Auto Review the EXACT way DSH 0.4 `@deepseek-ai/dsh-experimental-auto-review` does:
  // AuxiliaryModel.bindSlot -> slot.resolve -> llm.prepareCall -> prepared.stream(options).
  const slot = nativeAux.AuxiliaryModel.bindSlot(rootCtx, {
    id: 'auto-review', defaultModel: 'primary', defaultEffort: 'inherit', label: { en: 'Auto review' },
  })
  const runReview = async () => {
    const { route, configure } = await slot.resolve({ provider: 'gpt', model: 'main-pro' })
    const prepared = await rootCtx.llm.prepareCall({ ...route, temperature: 0 }, undefined, configure)
    const options = Object.freeze({
      ...prepared.config,
      system: 'REVIEW_POLICY',
      messages: [],
      sessionId: 'root-e2e',
      purpose: 'auto-review',
    })
    const out = []
    for await (const chunk of prepared.stream(options)) out.push(chunk)
    return out
  }

  // 1. Healthy natively-routed review runs on ds/review-fast with effort=off.
  const okChunks = await runReview()
  assert.equal(okChunks.some(c => c.type === 'text-delta' && c.text.includes('"allow"')), true)
  assert.deepEqual(observedCalls.at(-1), { provider: 'ds', model: 'review-fast', reasoningEffort: 'off', purpose: 'auto-review' })

  // 2. Broken review output from ds/review-fast seamlessly falls back to gpt/main-pro (effort=high).
  failReviewModel = true
  const fbChunks = await runReview()
  assert.equal(fbChunks.some(c => c.type === 'text-delta' && c.text.includes('"allow"')), true)
  assert.deepEqual(observedCalls.at(-2), { provider: 'ds', model: 'review-fast', reasoningEffort: 'off', purpose: 'auto-review' })
  assert.deepEqual(observedCalls.at(-1), { provider: 'gpt', model: 'main-pro', reasoningEffort: 'high', purpose: 'auto-review' })

  // 3. Usage endpoint reports 3 total calls (1 ok + 1 failed/fallback + 1 fallback ok) and fallbackCount=1.
  let body = null
  const req = Object.assign(new EventEmitter(), { method: 'GET', url: '/model-delegation/usage?sessionId=root-e2e', headers: { host: '127.0.0.1:4242' } })
  const res = Object.assign(new EventEmitter(), { writeHead() {}, end(text) { body = JSON.parse(text) } })
  await routes.get('/model-delegation/usage').handler(req, res, { principal: { kind: 'owner' } })
  assert.equal(body.autoReview.calls, 3)
  assert.equal(body.autoReview.failedCount, 1)
  assert.equal(body.autoReview.fallbackCount, 1)
  assert.equal(body.autoReview.runningCount, 0)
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

  // 7. Parent-inherit mode (`defaultModel` unset) also respects explicit `agent.options.reasoningEffort`.
  f.nativeState.defaultModel = undefined
  const inheritExplicit = makeChild({ id: 'child-inherit-explicit', route: { provider: 'gpt', model: 'parent' }, explicitEffort: 'high' })
  await f.rootCtx.serial('agent/created', { agent: inheritExplicit, source: 'create' })
  assert.deepEqual(inheritExplicit.selections, [])
  const inheritNormal = makeChild({ id: 'child-inherit-normal', route: { provider: 'gpt', model: 'parent' } })
  await f.rootCtx.serial('agent/created', { agent: inheritNormal, source: 'create' })
  assert.deepEqual(inheritNormal.selections, [{ provider: 'gpt', model: 'parent', reasoningEffort: 'low' }])
})
