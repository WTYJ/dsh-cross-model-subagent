import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readTeamModels, recordedModel, recordedModelFromEvents, registerStatusRoute, summarizeSessionEvents, readDelegationUsage, createAutoReviewTracker } from '../status-web.js'

const model = (provider, id) => ({ provider, model: id })
const request = config => ({ type: 'request/header', data: { header: { config } } })
const member = (childId, mode = 'continuable') => ({ type: 'subagent/catalog', data: { childId, mode } })
const session = (events, origin) => ({ header: { origin }, ownEvents: () => events })

test('team models come from own requests, not seeded requests or configured defaults', () => {
  const inherited = request(model('parent', 'planner'))
  const actual = request({ ...model('worker', 'specialist'), apiKey: 'must not be exposed' })
  const child = { ...session([], 'subagent'), snapshotEvents: () => [inherited] }
  assert.equal(recordedModel(child), null)
  assert.deepEqual(recordedModel(session([actual])), model('worker', 'specialist'))
  assert.equal(recordedModelFromEvents([inherited].slice(1)), null)
})

test('team lookup reads live children and completed children via DSH 0.3 readSession', async () => {
  const rootSession = session([member('live'), member('live-fresh'), member('cold'), member('forked-cold'), member('external', 'external')])
  const live = { session: session([request(model('first', 'explicit'))], 'subagent'), model: { current: () => model('other', 'unused') } }
  const liveFresh = { session: session([], 'subagent'), model: { current: () => model('ds', 'flash-live') } }
  const root = { session: rootSession, model: { current: () => model('root', 'current') } }
  const readIds = []
  let enabled = true
  const services = {
    agentTeams: { isEnabled: agent => agent === root && enabled },
    sessionQuery: {
      async readSession(id) {
        readIds.push(id)
        if (id === 'cold') {
          return { inheritedEventCount: 0, events: [request(model('second', 'completed'))] }
        }
        // Forked child has inherited parent request at index 0 and no own request yet.
        return { inheritedEventCount: 1, events: [request(model('root', 'inherited-only'))] }
      },
    },
  }
  const agents = new Map([['root', root], ['live', live], ['live-fresh', liveFresh]])
  const ctx = { agents, get: name => services[name] }
  const signal = new AbortController().signal
  const result = await readTeamModels(ctx, 'root', ['live', 'live-fresh', 'external', 'unrelated', 'cold', 'forked-cold', 'live'], signal)
  assert.deepEqual(result, {
    enabled: true,
    parentRoute: model('root', 'current'),
    members: [
      { id: 'live', route: model('first', 'explicit') },
      { id: 'live-fresh', route: model('ds', 'flash-live') },
      { id: 'cold', route: model('second', 'completed') },
      { id: 'forked-cold', route: null },
      { id: 'external', route: null },
    ],
  })
  assert.deepEqual(readIds, ['cold', 'forked-cold'])
  assert.equal((await readTeamModels(ctx, 'live', [], signal)).enabled, false)
  enabled = false
  assert.equal((await readTeamModels(ctx, 'root', ['live'], signal)).enabled, false)
  assert.equal(await readTeamModels(ctx, 'root', Array(21).fill('live'), signal), null)
})

test('team summary keeps the last requested parent model and distinguishes member read errors', async () => {
  const last = model('root', 'last-request')
  const root = {
    session: session([member('failed'), member('pending'), request(last)]),
    model: { current: () => model('root', 'selected-next') },
  }
  const services = {
    agentTeams: { isEnabled: () => true },
    sessionQuery: {
      async readSession(id) {
        if (id === 'failed') throw new Error('Storage read failed')
        return { inheritedEventCount: 0, events: [] }
      },
    },
  }
  const ctx = { agents: new Map([['root', root]]), get: name => services[name] }
  const signal = new AbortController().signal
  assert.deepEqual(await readTeamModels(ctx, 'root', [], signal), {
    enabled: true, parentRoute: last, members: [],
  })
  assert.deepEqual((await readTeamModels(ctx, 'root', ['failed', 'pending'], signal)).members, [
    { id: 'failed', route: null, failed: true }, { id: 'pending', route: null },
  ])
})

test('summary accepts Desktop forwarding with an authenticated owner and optional sessionId', async () => {
  const origin = 'http://127.0.0.1:12345'
  const host = new URL(origin).host
  const server = { getOrigin: () => origin, register(route) { handler = route.handler } }
  const connection = { admit: req => req.admission }
  let handler
  const ctx = {
    get: key => ({ connection })[key],
    inject: (_services, mount) => mount({ webServer: server, effect: activate => activate() }),
  }
  registerStatusRoute(ctx, async id => ({
    parentRoute: id ? model('root', id) : null,
    nativeDefaultModel: model('ds', 'flash'),
    nativeSettingsAvailable: true,
    selection: { source: 'global', route: model('ds', 'flash') },
  }))

  async function send(url, headers, admission = { rejection: 401 }, remoteAddress = '127.0.0.1') {
    const res = new EventEmitter()
    res.writeHead = status => { res.status = status }
    res.end = body => { res.body = JSON.parse(body) }
    await handler({ method: 'POST', url, socket: { remoteAddress }, headers: { host, ...headers }, admission }, res)
    return { status: res.status, body: res.body }
  }

  const owner = { peer: { principal: { kind: 'owner' } } }
  assert.deepEqual((await send('/model-delegation/status?sessionId=root', {}, owner)).body.parentRoute, model('root', 'root'))
  const bare = await send('/model-delegation/status', { origin }, owner)
  assert.equal(bare.status, 200)
  assert.deepEqual(bare.body.nativeDefaultModel, model('ds', 'flash'))
  assert.equal((await send('/model-delegation/status?sessionId=root', {})).status, 401)
  assert.equal((await send('/model-delegation/status?sessionId=root', {}, { peer: { principal: { kind: 'remote' } } })).status, 403)
  assert.equal((await send('/model-delegation/status?sessionId=root', { origin: 'null' }, owner)).status, 403)
  assert.equal((await send('/model-delegation/status?sessionId=root', { origin: 'https://example.com' }, owner)).status, 403)
  assert.equal((await send('/model-delegation/status?sessionId=root', { host: 'localhost:12345' }, owner)).status, 403)
  assert.equal((await send('/model-delegation/status?sessionId=root', {}, owner, '192.0.2.20')).status, 403)
})

test('summarizeSessionEvents mirrors DSH tokenUsage deduplication, retries, stream usage, and timing', () => {
  const events = [
    { type: 'turn/start', time: 1000, data: {} },
    { type: 'request/header', time: 1010, data: { header: { config: model('ds', 'r1') } } },
    { type: 'assistant/attempt', time: 1500, data: { turn: 1, step: 1, stream: [{ type: 'usage', usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 500 } }] } },
    // Same (turn, step) without retry replaces prior usage sample.
    { type: 'assistant/message', time: 2000, data: { turn: 1, step: 1, message: { source: { kind: 'model', provider: 'ds', model: 'r1' } }, usage: { inputTokens: 120, outputTokens: 80, cacheReadTokens: 500, cacheWriteTokens: 50 } } },
    // Retry closes replacement slot so the next sample adds to total.
    { type: 'llm/retry-started', time: 2100, data: { turn: 1, step: 1 } },
    { type: 'assistant/attempt', time: 2500, data: { turn: 1, step: 1, stream: [{ type: 'usage', usage: { inputTokens: 30, outputTokens: 10 } }] } },
    { type: 'turn/end', time: 3000, data: {} },
  ]
  const summary = summarizeSessionEvents(events, { now: 5000, isLive: false })
  assert.deepEqual(summary.lastRoute, model('ds', 'r1'))
  assert.equal(summary.durationMs, 2000)
  assert.equal(summary.running, false)
  assert.deepEqual(summary.totals, {
    uncachedInputTokens: 150,
    outputTokens: 90,
    cacheReadTokens: 500,
    cacheWriteTokens: 50,
    totalTokens: 790,
    effectiveTokens: 290,
  })
  assert.equal(summary.byModel.length, 1)
  assert.equal(summary.byModel[0].totals.totalTokens, 790)
})

test('readDelegationUsage aggregates nested trees, excludes fork inherited prefixes, and computes offload shares', async () => {
  const assistant = (turn, step, route, usage, time = 2000) => ({
    type: 'assistant/message', time,
    data: { turn, step, message: { source: { kind: 'model', ...route } }, usage },
  })
  const rootEvents = [
    { type: 'turn/start', time: 1000, data: {} },
    request(model('ds', 'r1')),
    assistant(1, 1, model('ds', 'r1'), { inputTokens: 200, outputTokens: 100, cacheReadTokens: 700 }),
    { type: 'subagent/catalog', data: { childId: 'worker-1', mode: 'continuable', name: 'coder', label: 'Implement feature' } },
    { type: 'subagent/catalog', data: { childId: 'fork-1', mode: 'continuable', name: 'reviewer', label: 'Review diff' } },
    { type: 'subagent/catalog', data: { childId: 'ext-1', mode: 'external', name: 'acp', label: 'External run' } },
    { type: 'turn/end', time: 4000, data: {} },
  ]
  const worker1Events = [
    { type: 'turn/start', time: 2000, data: {} },
    request(model('ds', 'flash')),
    assistant(1, 1, model('ds', 'flash'), { inputTokens: 500, outputTokens: 200, cacheReadTokens: 300 }),
    { type: 'subagent/catalog', data: { childId: 'worker-2', mode: 'continuable', name: 'tester', label: 'Run tests' } },
    { type: 'turn/end', time: 5000, data: {} },
  ]
  const worker2Events = [
    request(model('ds', 'flash')),
    assistant(1, 1, model('ds', 'flash'), { inputTokens: 100, outputTokens: 100 }),
  ]
  // Forked child has inherited parent events at indices 0..1; only index 2 is its own.
  const fork1FullEvents = [
    request(model('ds', 'r1')),
    assistant(1, 1, model('ds', 'r1'), { inputTokens: 9999, outputTokens: 9999 }),
    assistant(2, 1, model('ds', 'r1'), { inputTokens: 50, outputTokens: 50 }),
  ]

  const root = { session: session(rootEvents), model: { current: () => model('ds', 'r1') } }
  const worker1 = { session: session(worker1Events, 'subagent'), model: { current: () => model('ds', 'flash') } }
  const coldSessions = {
    'worker-2': { session: { origin: 'subagent' }, inheritedEventCount: 0, events: worker2Events },
    'fork-1': { session: { origin: 'subagent' }, inheritedEventCount: 2, events: fork1FullEvents },
  }
  const services = {
    subagentModelSelection: { defaultRoute: () => model('ds', 'flash') },
    sessionQuery: { async readSession(id) { return coldSessions[id] } },
  }
  const ctx = {
    agents: new Map([['root', root], ['worker-1', worker1]]),
    get: name => services[name],
  }
  const result = await readDelegationUsage(ctx, 'root', new AbortController().signal, { now: 6000 })
  assert.equal(result.sessionId, 'root')
  assert.deepEqual(result.root.route, model('ds', 'r1'))
  assert.equal(result.totals.root.totalTokens, 1000)
  assert.equal(result.totals.root.effectiveTokens, 300)
  // worker-1 (1000 total, 700 eff) + worker-2 (200 total, 200 eff) + fork-1 own only (100 total, 100 eff) = 1300 total, 1000 eff
  assert.equal(result.totals.children.totalTokens, 1300)
  assert.equal(result.totals.children.effectiveTokens, 1000)
  assert.equal(result.totals.all.totalTokens, 2300)
  assert.equal(result.totals.all.effectiveTokens, 1300)
  assert.equal(result.offload.childCount, 4)
  assert.equal(result.offload.totalShare, 56.5)
  assert.equal(result.offload.effectiveShare, 76.9)
  assert.equal(result.children.find(c => c.id === 'worker-2').depth, 2)
  assert.equal(result.children.find(c => c.id === 'fork-1').totals.totalTokens, 100, 'fork inherited events must not be counted')
  assert.equal(result.children.find(c => c.id === 'ext-1').mode, 'external')
  assert.equal(result.byModel[0].model, 'flash')
  assert.equal(result.byModel[0].totals.totalTokens, 1200)
  assert.equal(result.byModel[1].model, 'r1')
  assert.equal(result.byModel[1].totals.totalTokens, 1100)
})

test('summary trusts DSH 0.3 WebServer-resolved owner peer regardless of host/origin proxy shape', async () => {
  let registered
  const server = { getOrigin: () => 'http://127.0.0.1:12345', register(route) { registered = route } }
  const ctx = {
    get: () => undefined,
    inject: (_services, mount) => mount({ webServer: server, effect: activate => activate() }),
  }
  registerStatusRoute(ctx, async () => ({
    parentRoute: null,
    nativeDefaultModel: model('ds', 'flash'),
    nativeSettingsAvailable: true,
    selection: { source: 'global', route: model('ds', 'flash') },
  }))
  assert.equal(registered.auth, 'required')

  async function call(method, peer) {
    const res = new EventEmitter()
    res.writeHead = status => { res.status = status }
    res.end = body => { res.body = JSON.parse(body) }
    await registered.handler({ method, url: '/model-delegation/status', headers: { host: 'localhost:12345' }, socket: {} }, res, peer)
    return { status: res.status, body: res.body }
  }

  const okPost = await call('POST', { principal: { kind: 'owner' } })
  assert.equal(okPost.status, 200)
  assert.equal(okPost.body.ok, true)

  const okGet = await call('GET', { principal: { kind: 'owner' } })
  assert.equal(okGet.status, 200)

  const denied = await call('POST', { principal: { kind: 'remote' } })
  assert.equal(denied.status, 403)
  assert.equal(denied.body.error, 'owner-required')
})

test('createAutoReviewTracker tracks live, completed, failed calls and aggregates across a session tree', async () => {
  const tracker = createAutoReviewTracker({ maxSessions: 2 })
  const finish1 = tracker.begin('root', model('ds', 'review-fast'), 1000)
  const mid = tracker.summarize(['root'], { now: 2500 })
  assert.equal(mid.calls, 1)
  assert.equal(mid.runningCount, 1)
  assert.equal(mid.durationMs, 1500)
  assert.equal(mid.byModel[0].model, 'review-fast')

  finish1({ usage: { inputTokens: 800, cacheReadTokens: 200, cacheWriteTokens: 100, outputTokens: 50 }, ok: true, now: 3000 })
  // Second finish call is idempotent and must not double-count.
  finish1({ usage: { inputTokens: 9999, outputTokens: 9999 }, ok: false, now: 9999 })

  const finish2 = tracker.begin('child-1', model('ds', 'review-fast'), 4000)
  finish2({ usage: { inputTokens: 400, outputTokens: 40 }, ok: true, now: 5000 })

  const finish3 = tracker.begin('child-1', model('gpt', 'fallback'), 6000)
  finish3({ usage: null, ok: false, fallback: true, now: 6500 })

  const rootEvents = [
    request(model('gpt', 'main')),
    { type: 'assistant/message', data: { turn: 1, step: 1, usage: { inputTokens: 1000, outputTokens: 500 } } },
    member('child-1', 'continuable'),
  ]
  const childEvents = [
    request(model('ds', 'worker')),
    { type: 'assistant/message', data: { turn: 1, step: 1, usage: { inputTokens: 500, outputTokens: 500 } } },
  ]
  const agents = new Map([
    ['root', { session: session(rootEvents), model: { current: () => model('gpt', 'main') } }],
    ['child-1', { session: session(childEvents, 'subagent') }],
  ])
  const ctx = { agents, get: () => undefined }
  const usage = await readDelegationUsage(ctx, 'root', new AbortController().signal, { now: 7000, autoReviewTracker: tracker })

  // Main + subagent offload totals stay untouched by autoReview.
  assert.equal(usage.totals.all.totalTokens, 2500)
  assert.equal(usage.offload.totalShare, 40)

  // Auto review aggregates root + child-1 across models.
  assert.equal(usage.autoReview.calls, 3)
  assert.equal(usage.autoReview.runningCount, 0)
  assert.equal(usage.autoReview.failedCount, 1)
  assert.equal(usage.autoReview.fallbackCount, 1)
  assert.equal(usage.autoReview.durationMs, 3500)
  assert.equal(usage.autoReview.totals.totalTokens, 1590)
  assert.equal(usage.autoReview.totals.effectiveTokens, 1390)
  assert.equal(usage.autoReview.byModel.length, 2)
  assert.equal(usage.autoReview.byModel[0].model, 'review-fast')
  assert.equal(usage.autoReview.byModel[0].calls, 2)
  assert.equal(usage.autoReview.byModel[0].totals.totalTokens, 1590)
  assert.equal(usage.autoReview.byModel[1].model, 'fallback')
  assert.equal(usage.autoReview.byModel[1].failedCount, 1)
  assert.equal(usage.autoReview.byModel[1].fallbackCount, 1)

  // LRU eviction caps stored sessions at maxSessions=2.
  tracker.begin('third', model('ds', 'review-fast'), 8000)({ usage: { inputTokens: 10, outputTokens: 5 }, ok: true, now: 8100 })
  assert.equal(tracker.summarize(['root']).calls, 0)
  assert.equal(tracker.summarize(['third']).calls, 1)

  tracker.clear()
  assert.equal(tracker.summarize(['child-1', 'third']).calls, 0)
})
