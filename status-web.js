const STATUS_ROUTE = '/model-delegation/status'
const TEAM_MODELS_ROUTE = '/model-delegation/team-models'
const USAGE_ROUTE = '/model-delegation/usage'

const loopback = /^(?:::1|(?:::ffff:)?127(?:\.\d{1,3}){3})$/i
const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 160
const MAX_TREE_NODES = 50

function registerSummaryRoute(ctx, path, read, { requireSessionId = true } = {}) {
  ctx.inject(['webServer'], webCtx => {
    const server = webCtx.webServer
    webCtx.effect(() => server.register({
      kind: 'exact',
      auth: 'required',
      path,
      async handler(req, res, peer) {
        const respond = (status, body) => {
          if (res.destroyed || res.writableEnded) return
          res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify(body))
        }
        if (req.method !== 'POST' && req.method !== 'GET') return respond(405, { ok: false, error: 'method-not-allowed' })
        if (peer !== undefined) {
          // DSH 0.3 WebServer already ran connection/origin authorization and resolved the peer.
          if (peer?.principal?.kind !== 'owner') return respond(403, { ok: false, error: 'owner-required' })
        } else {
          const origin = server.getOrigin()
          if (!loopback.test(req.socket.remoteAddress ?? '') || req.headers.host !== new URL(origin).host) {
            return respond(403, { ok: false, error: 'untrusted-host' })
          }
          if (req.headers.origin !== origin) {
            if (req.headers.origin !== undefined) return respond(403, { ok: false, error: 'cross-origin' })
            // Electron removes Origin when forwarding requests and supplies its Host-issued cookie.
            const admission = ctx.get('connection')?.admit?.(req)
            if (admission?.peer?.principal.kind !== 'owner') return respond(admission?.rejection ?? 403, { ok: false, error: 'unauthorized' })
          }
        }
        const query = new URL(req.url ?? '/', 'http://localhost').searchParams
        const id = query.get('sessionId')
        if (requireSessionId ? !validId(id) : (id !== null && !validId(id))) return respond(400, { ok: false, error: 'invalid-session-id' })
        const aborted = new AbortController()
        const close = () => aborted.abort()
        res.once('close', close)
        try {
          const signal = AbortSignal.any([aborted.signal, AbortSignal.timeout(5000)])
          const result = await read(id, query, signal)
          return result ? respond(200, { ok: true, ...result }) : respond(400, { ok: false, error: 'session-unavailable' })
        } catch (err) {
          ctx.logger?.warn?.(`model delegation route ${path} failed: ${err?.message ?? err}`)
          return respond(503, { ok: false, error: err?.message || 'internal' })
        } finally {
          res.off('close', close)
        }
      },
    }), `model delegation: ${path}`)
  })
}

/** Expose only the panel summary on the local Web listener. */
export function registerStatusRoute(ctx, readStatus) {
  registerSummaryRoute(ctx, STATUS_ROUTE, async id => {
    const status = await readStatus(id)
    return {
      application: status.application,
      parentRoute: status.parentRoute,
      selection: status.selection,
      nativeDefaultModel: status.nativeDefaultModel ?? null,
      defaultReasoningEffort: status.defaultReasoningEffort ?? null,
      nativeSettingsAvailable: status.nativeSettingsAvailable === true,
      auxiliaryModel: status.auxiliaryModel ?? null,
      autoReview: status.autoReview ?? null,
      agentTeamsDefault: status.agentTeamsDefault ?? null,
      nativeToolPresent: status.nativeToolPresent,
      presetId: status.presetId,
      configurationInvalid: !!status.configurationError,
    }
  }, { requireSessionId: false })
}

function modelIdentity(route) {
  return typeof route?.provider === 'string' && route.provider && typeof route.model === 'string' && route.model
    ? { provider: route.provider, model: route.model } : null
}

/** Scan a list of a session's own events from newest to oldest for its confirmed model. */
export function recordedModelFromEvents(events) {
  if (!Array.isArray(events)) return null
  for (let index = events.length - 1; index >= 0; index--) {
    const { type, data } = events[index] ?? {}
    const route = type === 'request/header' ? data?.header?.config
      : type === 'request/context' ? data
        : type === 'assistant/message' && data?.message?.source?.kind === 'model' ? data.message.source : null
    const model = modelIdentity(route)
    if (model) return model
  }
  return null
}

/** A fork can carry its parent's request history. Only inspect the child's own events. */
export function recordedModel(session) {
  return recordedModelFromEvents(session.ownEvents())
}

function emptyBuckets() {
  return { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
}

function nonNegativeInt(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0
}

function bucketsFromUsage(usage) {
  if (!usage || typeof usage !== 'object') return null
  return {
    uncachedInputTokens: nonNegativeInt(usage.inputTokens),
    outputTokens: nonNegativeInt(usage.outputTokens),
    cacheReadTokens: nonNegativeInt(usage.cacheReadTokens),
    cacheWriteTokens: nonNegativeInt(usage.cacheWriteTokens),
  }
}

function usageFromEvent(event) {
  if (event.type === 'assistant/message' && event.data?.usage) return bucketsFromUsage(event.data.usage)
  if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') return null
  const stream = event.data?.stream
  if (!Array.isArray(stream)) return null
  for (let i = stream.length - 1; i >= 0; i--) {
    const chunk = stream[i]
    if (chunk?.type === 'usage' && chunk.usage) return bucketsFromUsage(chunk.usage)
  }
  return null
}

function addBuckets(target, delta, sign = 1) {
  target.uncachedInputTokens = Math.max(0, target.uncachedInputTokens + sign * delta.uncachedInputTokens)
  target.outputTokens = Math.max(0, target.outputTokens + sign * delta.outputTokens)
  target.cacheReadTokens = Math.max(0, target.cacheReadTokens + sign * delta.cacheReadTokens)
  target.cacheWriteTokens = Math.max(0, target.cacheWriteTokens + sign * delta.cacheWriteTokens)
}

function finalizeBuckets(buckets) {
  const totalTokens = buckets.uncachedInputTokens + buckets.outputTokens + buckets.cacheReadTokens + buckets.cacheWriteTokens
  const effectiveTokens = buckets.uncachedInputTokens + buckets.outputTokens + buckets.cacheWriteTokens
  return { ...buckets, totalTokens, effectiveTokens }
}

function routeKeyOf(route) {
  return route ? `${route.provider}\0${route.model}` : ''
}

/**
 * In-memory aggregator for experimental Auto Review (`purpose: 'auto-review'`)
 * calls observed on `llm/stream`. DSH intentionally does not persist review
 * requests in session logs, so tracking them in memory lets the observatory
 * surface review token usage, call counts, and duration per session tree.
 */
export function createAutoReviewTracker({ maxSessions = 200 } = {}) {
  const sessions = new Map()

  function ensure(sessionId) {
    let entry = sessions.get(sessionId)
    if (entry) {
      // Refresh LRU order.
      sessions.delete(sessionId)
      sessions.set(sessionId, entry)
      return entry
    }
    entry = {
      calls: 0,
      failedCalls: 0,
      fallbackCalls: 0,
      durationMs: 0,
      buckets: emptyBuckets(),
      byModel: new Map(),
      active: new Set(),
    }
    sessions.set(sessionId, entry)
    if (sessions.size > maxSessions) {
      const oldest = sessions.keys().next().value
      if (oldest !== undefined) sessions.delete(oldest)
    }
    return entry
  }

  function begin(sessionId, route, now = Date.now()) {
    if (!validId(sessionId)) return () => {}
    const entry = ensure(sessionId)
    const token = {
      provider: typeof route?.provider === 'string' ? route.provider : '',
      model: typeof route?.model === 'string' ? route.model : '',
      startedAt: typeof now === 'number' && Number.isFinite(now) ? now : Date.now(),
    }
    entry.active.add(token)
    let done = false
    return ({ usage = null, ok = true, fallback = false, now: endNow = Date.now() } = {}) => {
      if (done) return
      done = true
      entry.active.delete(token)
      const elapsed = Math.max(0, (typeof endNow === 'number' && Number.isFinite(endNow) ? endNow : Date.now()) - token.startedAt)
      entry.calls += 1
      if (!ok) entry.failedCalls += 1
      if (fallback) entry.fallbackCalls += 1
      entry.durationMs += elapsed
      const sample = bucketsFromUsage(usage)
      if (sample) addBuckets(entry.buckets, sample, 1)
      if (token.provider && token.model) {
        const key = routeKeyOf(token)
        let row = entry.byModel.get(key)
        if (!row) {
          row = { provider: token.provider, model: token.model, calls: 0, failedCalls: 0, fallbackCalls: 0, durationMs: 0, buckets: emptyBuckets() }
          entry.byModel.set(key, row)
        }
        row.calls += 1
        if (!ok) row.failedCalls += 1
        if (fallback) row.fallbackCalls += 1
        row.durationMs += elapsed
        if (sample) addBuckets(row.buckets, sample, 1)
      }
    }
  }

  function summarize(sessionIds, { now = Date.now() } = {}) {
    let calls = 0
    let runningCount = 0
    let failedCount = 0
    let fallbackCount = 0
    let durationMs = 0
    const totalBuckets = emptyBuckets()
    const modelMap = new Map()
    const seen = new Set()

    for (const id of sessionIds || []) {
      if (!validId(id) || seen.has(id)) continue
      seen.add(id)
      const entry = sessions.get(id)
      if (!entry) continue
      calls += entry.calls
      failedCount += entry.failedCalls
      fallbackCount += entry.fallbackCalls
      durationMs += entry.durationMs
      addBuckets(totalBuckets, entry.buckets, 1)
      for (const item of entry.byModel.values()) {
        const key = routeKeyOf(item)
        let row = modelMap.get(key)
        if (!row) {
          row = { provider: item.provider, model: item.model, calls: 0, runningCount: 0, failedCount: 0, fallbackCount: 0, durationMs: 0, buckets: emptyBuckets() }
          modelMap.set(key, row)
        }
        row.calls += item.calls
        row.failedCount += item.failedCalls
        row.fallbackCount += item.fallbackCalls
        row.durationMs += item.durationMs
        addBuckets(row.buckets, item.buckets, 1)
      }
      for (const active of entry.active) {
        const elapsed = Math.max(0, now - active.startedAt)
        calls += 1
        runningCount += 1
        durationMs += elapsed
        if (active.provider && active.model) {
          const key = routeKeyOf(active)
          let row = modelMap.get(key)
          if (!row) {
            row = { provider: active.provider, model: active.model, calls: 0, runningCount: 0, failedCount: 0, fallbackCount: 0, durationMs: 0, buckets: emptyBuckets() }
            modelMap.set(key, row)
          }
          row.calls += 1
          row.runningCount += 1
          row.durationMs += elapsed
        }
      }
    }

    const totals = finalizeBuckets(totalBuckets)
    const byModel = [...modelMap.values()]
      .map(row => {
        const rowTotals = finalizeBuckets(row.buckets)
        return {
          provider: row.provider,
          model: row.model,
          calls: row.calls,
          runningCount: row.runningCount,
          failedCount: row.failedCount,
          fallbackCount: row.fallbackCount,
          durationMs: row.durationMs,
          totals: rowTotals,
          share: sharePercent(rowTotals.totalTokens, totals.totalTokens),
        }
      })
      .sort((a, b) => (b.totals.totalTokens - a.totals.totalTokens) || (b.calls - a.calls))

    return { calls, runningCount, failedCount, fallbackCount, durationMs, totals, byModel }
  }

  return {
    begin,
    summarize,
    clear: () => sessions.clear(),
  }
}

/**
 * Fold one session's own events into model usage buckets, timing, and direct
 * child catalog entries. Mirrors DSH's `tokenUsage` projection deduplication
 * rules (`(turn, step)` replacement + `llm/retry-started`) so totals agree
 * with DSH's native meter while attributing every request to its actual model.
 */
export function summarizeSessionEvents(events, { now = Date.now(), isLive = false } = {}) {
  const totals = emptyBuckets()
  const byModel = new Map()
  const children = new Map()
  let currentRoute = null
  let lastRoute = null
  let lastSample = null
  let settledMs = 0
  let activeSince = null
  let lastActiveThrough = null

  if (Array.isArray(events)) {
    for (const event of events) {
      if (!event || typeof event !== 'object') continue
      const { type, data, time } = event
      const ts = typeof time === 'number' && Number.isFinite(time) ? time : null
      if (activeSince !== null && ts !== null) lastActiveThrough = ts

      if (type === 'request/header') {
        const route = modelIdentity(data?.header?.config)
        if (route) { currentRoute = route; lastRoute = route }
      } else if (type === 'request/context') {
        const route = modelIdentity(data)
        if (route) { currentRoute = route; lastRoute = route }
      } else if (type === 'subagent/catalog' && validId(data?.childId)) {
        children.set(data.childId, {
          id: data.childId,
          mode: typeof data.mode === 'string' ? data.mode : 'unknown',
          name: typeof data.name === 'string' && data.name ? data.name : null,
          label: typeof data.label === 'string' && data.label ? data.label : null,
          createdAt: typeof data.childCreatedAt === 'number' ? data.childCreatedAt : null,
        })
      } else if (type === 'turn/start' && ts !== null) {
        if (activeSince === null) { activeSince = ts; lastActiveThrough = ts }
      } else if (type === 'turn/end' && ts !== null) {
        if (activeSince !== null) {
          settledMs += Math.max(0, ts - activeSince)
          activeSince = null
          lastActiveThrough = null
        }
      } else if (type === 'llm/retry-started') {
        if (lastSample && lastSample.turn === data?.turn && lastSample.step === data?.step) {
          lastSample = null
        }
      } else if (type === 'assistant/message' || type === 'assistant/attempt') {
        const explicit = type === 'assistant/message' && data?.message?.source?.kind === 'model'
          ? modelIdentity(data.message.source) : null
        const route = explicit ?? currentRoute
        if (route) lastRoute = route
        const sample = usageFromEvent(event)
        if (sample) {
          const turn = data?.turn
          const step = data?.step
          const sameSlot = lastSample !== null && lastSample.turn === turn && lastSample.step === step
          if (sameSlot) {
            addBuckets(totals, lastSample.buckets, -1)
            if (lastSample.key) {
              const prevEntry = byModel.get(lastSample.key)
              if (prevEntry) addBuckets(prevEntry.buckets, lastSample.buckets, -1)
            }
          }
          addBuckets(totals, sample, 1)
          const key = routeKeyOf(route)
          if (route && key) {
            let entry = byModel.get(key)
            if (!entry) {
              entry = { provider: route.provider, model: route.model, buckets: emptyBuckets() }
              byModel.set(key, entry)
            }
            addBuckets(entry.buckets, sample, 1)
          }
          lastSample = { turn, step, buckets: sample, key }
        }
      }
    }
  }

  const running = isLive && activeSince !== null
  const activeMs = activeSince !== null
    ? Math.max(0, (running ? now : (lastActiveThrough ?? activeSince)) - activeSince)
    : 0
  return {
    lastRoute,
    running,
    durationMs: settledMs + activeMs,
    totals: finalizeBuckets(totals),
    byModel: [...byModel.values()].map(entry => ({
      provider: entry.provider,
      model: entry.model,
      totals: finalizeBuckets(entry.buckets),
    })),
    children: [...children.values()],
  }
}

async function readSessionOwnEvents(ctx, id, signal) {
  const live = ctx.agents?.get?.(id)
  if (live?.session) {
    return {
      isLive: true,
      origin: live.session.header?.origin ?? null,
      fallbackRoute: modelIdentity(live.model?.current?.()),
      events: typeof live.session.ownEvents === 'function' ? live.session.ownEvents() : [],
    }
  }
  const liveSession = ctx.get('sessions')?.get?.(id)
  if (liveSession) {
    return {
      isLive: true,
      origin: liveSession.header?.origin ?? null,
      fallbackRoute: null,
      events: typeof liveSession.ownEvents === 'function' ? liveSession.ownEvents() : [],
    }
  }
  const query = ctx.get('sessionQuery')
  if (typeof query?.readSession === 'function') {
    const snapshot = await query.readSession(id)
    signal?.throwIfAborted()
    const events = Array.isArray(snapshot?.events) ? snapshot.events : []
    const start = Number.isInteger(snapshot?.inheritedEventCount) && snapshot.inheritedEventCount > 0
      ? snapshot.inheritedEventCount : 0
    return {
      isLive: false,
      origin: snapshot?.session?.origin ?? null,
      fallbackRoute: null,
      events: events.slice(start),
    }
  }
  if (typeof query?.inspectSession === 'function') {
    const inspected = await query.inspectSession(id, session => ({
      origin: session.header?.origin ?? null,
      events: session.ownEvents(),
    }), signal)
    if (inspected) return { isLive: false, origin: inspected.origin, fallbackRoute: null, events: inspected.events }
  }
  return null
}

function sharePercent(part, whole) {
  if (!whole || whole <= 0) return null
  return Math.round((part / whole) * 1000) / 10
}

export async function readDelegationUsage(ctx, sessionId, signal, { now = Date.now(), autoReviewTracker = null } = {}) {
  if (!validId(sessionId)) return null
  let rootData
  try {
    rootData = await readSessionOwnEvents(ctx, sessionId, signal)
  } catch {
    signal?.throwIfAborted()
    return null
  }
  if (!rootData || rootData.origin === 'subagent') return null

  const rootSummary = summarizeSessionEvents(rootData.events, { now, isLive: rootData.isLive })
  const rootRoute = rootSummary.lastRoute ?? rootData.fallbackRoute
  const defaultRoute = modelIdentity(ctx.get('subagentModelSelection')?.defaultRoute?.())

  const modelMap = new Map()
  const mergeModelBuckets = (list, role) => {
    for (const item of list) {
      const key = routeKeyOf(item)
      let row = modelMap.get(key)
      if (!row) {
        row = { provider: item.provider, model: item.model, buckets: emptyBuckets(), rootTokens: 0, childTokens: 0 }
        modelMap.set(key, row)
      }
      addBuckets(row.buckets, item.totals, 1)
      if (role === 'root') row.rootTokens += item.totals.totalTokens
      else row.childTokens += item.totals.totalTokens
    }
  }
  mergeModelBuckets(rootSummary.byModel, 'root')

  const childTotalsBuckets = emptyBuckets()
  const children = []
  const visited = new Set([sessionId])
  const queue = rootSummary.children.map(entry => ({ ...entry, parentId: sessionId, depth: 1 }))
  let truncated = false

  while (queue.length > 0) {
    const item = queue.shift()
    if (visited.has(item.id)) continue
    if (visited.size >= MAX_TREE_NODES) { truncated = true; break }
    visited.add(item.id)

    if (item.mode === 'external') {
      children.push({
        id: item.id, parentId: item.parentId, depth: item.depth,
        name: item.name, label: item.label, mode: item.mode,
        route: null, running: false, durationMs: 0,
        totals: finalizeBuckets(emptyBuckets()), failed: false,
      })
      continue
    }

    try {
      const childData = await readSessionOwnEvents(ctx, item.id, signal)
      if (!childData) {
        children.push({
          id: item.id, parentId: item.parentId, depth: item.depth,
          name: item.name, label: item.label, mode: item.mode,
          route: null, running: false, durationMs: 0,
          totals: finalizeBuckets(emptyBuckets()), failed: true,
        })
        continue
      }
      const summary = summarizeSessionEvents(childData.events, { now, isLive: childData.isLive })
      addBuckets(childTotalsBuckets, summary.totals, 1)
      mergeModelBuckets(summary.byModel, 'child')
      children.push({
        id: item.id, parentId: item.parentId, depth: item.depth,
        name: item.name, label: item.label, mode: item.mode,
        route: summary.lastRoute ?? childData.fallbackRoute,
        running: summary.running,
        durationMs: summary.durationMs,
        totals: summary.totals,
        failed: false,
      })
      for (const grand of summary.children) {
        if (!visited.has(grand.id)) queue.push({ ...grand, parentId: item.id, depth: item.depth + 1 })
      }
    } catch {
      signal?.throwIfAborted()
      children.push({
        id: item.id, parentId: item.parentId, depth: item.depth,
        name: item.name, label: item.label, mode: item.mode,
        route: null, running: false, durationMs: 0,
        totals: finalizeBuckets(emptyBuckets()), failed: true,
      })
    }
  }

  const childTotals = finalizeBuckets(childTotalsBuckets)
  const allBuckets = emptyBuckets()
  addBuckets(allBuckets, rootSummary.totals, 1)
  addBuckets(allBuckets, childTotalsBuckets, 1)
  const allTotals = finalizeBuckets(allBuckets)

  const byModel = [...modelMap.values()]
    .map(entry => {
      const totals = finalizeBuckets(entry.buckets)
      return {
        provider: entry.provider,
        model: entry.model,
        totals,
        rootTokens: entry.rootTokens,
        childTokens: entry.childTokens,
        share: sharePercent(totals.totalTokens, allTotals.totalTokens),
        effectiveShare: sharePercent(totals.effectiveTokens, allTotals.effectiveTokens),
      }
    })
    .sort((a, b) => b.totals.totalTokens - a.totals.totalTokens)

  const autoReview = autoReviewTracker
    ? autoReviewTracker.summarize(visited, { now })
    : { calls: 0, runningCount: 0, failedCount: 0, fallbackCount: 0, durationMs: 0, totals: finalizeBuckets(emptyBuckets()), byModel: [] }

  return {
    sessionId,
    defaultModel: defaultRoute,
    root: {
      id: sessionId,
      route: rootRoute,
      running: rootSummary.running,
      durationMs: rootSummary.durationMs,
      totals: rootSummary.totals,
    },
    children,
    byModel,
    totals: { root: rootSummary.totals, children: childTotals, all: allTotals },
    offload: {
      childCount: children.length,
      runningCount: children.filter(c => c.running).length,
      totalShare: sharePercent(childTotals.totalTokens, allTotals.totalTokens),
      effectiveShare: sharePercent(childTotals.effectiveTokens, allTotals.effectiveTokens),
    },
    autoReview,
    truncated,
  }
}

export async function readTeamModels(ctx, id, requestedIds, signal) {
  if (requestedIds.length > 20 || !requestedIds.every(validId)) return null
  const root = ctx.agents?.get?.(id)
  if (!root || root.session?.header?.origin === 'subagent' || !ctx.get('agentTeams')?.isEnabled(root)) {
    return { enabled: false, parentRoute: null, members: [] }
  }
  const requested = new Set(requestedIds)
  const children = new Map()
  for (const event of root.session.ownEvents()) {
    if (event.type === 'subagent/catalog' && requested.has(event.data?.childId)) {
      children.set(event.data.childId, event.data.mode)
    }
  }
  const query = ctx.get('sessionQuery')
  const sessions = ctx.get('sessions')
  const members = await Promise.all([...children].map(async ([childId, mode]) => {
    if (mode === 'external') return { id: childId, route: null }
    try {
      const child = ctx.agents?.get?.(childId)
      if (child?.session) return { id: childId, route: recordedModel(child.session) ?? modelIdentity(child.model?.current?.()) }
      const liveSession = sessions?.get?.(childId)
      if (liveSession) return { id: childId, route: recordedModel(liveSession) }
      if (typeof query?.readSession === 'function') {
        const snapshot = await query.readSession(childId)
        signal.throwIfAborted()
        const events = Array.isArray(snapshot?.events) ? snapshot.events : []
        const start = Number.isInteger(snapshot?.inheritedEventCount) && snapshot.inheritedEventCount > 0
          ? snapshot.inheritedEventCount : 0
        return { id: childId, route: recordedModelFromEvents(events.slice(start)) }
      }
      if (typeof query?.inspectSession === 'function') {
        return { id: childId, route: (await query.inspectSession(childId, recordedModel, signal)) ?? null }
      }
    } catch {
      signal.throwIfAborted()
    }
    return { id: childId, route: null, failed: true }
  }))
  return { enabled: true, parentRoute: recordedModel(root.session) ?? modelIdentity(root.model?.current?.()), members }
}

export function registerTeamModelsRoute(ctx) {
  registerSummaryRoute(ctx, TEAM_MODELS_ROUTE, (id, query, signal) => readTeamModels(ctx, id, query.getAll('memberId'), signal))
}

export function registerUsageRoute(ctx, autoReviewTracker = null) {
  registerSummaryRoute(ctx, USAGE_ROUTE, (id, _query, signal) => readDelegationUsage(ctx, id, signal, { autoReviewTracker }))
}
