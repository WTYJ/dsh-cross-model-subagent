import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readTeamModels, recordedModel, recordedModelFromEvents, registerStatusRoute } from '../status-web.js'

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
  const rootSession = session([member('live'), member('cold'), member('forked-cold'), member('external', 'external')])
  const live = { session: session([request(model('first', 'explicit'))], 'subagent') }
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
  const agents = new Map([['root', root], ['live', live]])
  const ctx = { agents, get: name => services[name] }
  const signal = new AbortController().signal
  const result = await readTeamModels(ctx, 'root', ['live', 'external', 'unrelated', 'cold', 'forked-cold', 'live'], signal)
  assert.deepEqual(result, {
    enabled: true,
    parentRoute: model('root', 'current'),
    members: [
      { id: 'live', route: model('first', 'explicit') },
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
