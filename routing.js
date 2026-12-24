/** Pure plugin preference helpers and native settings mutation builders.
 *
 * All subagent execution settings live in DSH's official namespaces:
 * - `subagent-model-selection-settings`: `defaultModel`, `enabled`, `allowedModels`
 * - `subagent`: `maxDepth`, `maxActiveSubagents`
 *
 * This module validates inputs and constructs atomic `settings.mutate` ops so
 * edits from this plugin stay 100% identical to and synced with DSH's built-in
 * settings UI. */
function readField(value) {
  return value && typeof value.get === 'function' ? value.get() : value
}

export const AUTO_REVIEW_MODES = ['session', 'subagent', 'custom']

export function normalizeEffort(value) {
  if (value === undefined || value === null || value === '') return ''
  if (typeof value !== 'string') throw new Error('Reasoning effort must be a string (or empty to reset to default).')
  return value.trim()
}

export function snapshotSettings(config) {
  const rawMode = readField(config?.autoReviewMode)
  const autoReviewMode = AUTO_REVIEW_MODES.includes(rawMode) ? rawMode : 'session'
  const rawProvider = readField(config?.autoReviewProvider)
  const rawModel = readField(config?.autoReviewModel)
  const rawDefaultEffort = readField(config?.defaultReasoningEffort)
  const rawReviewEffort = readField(config?.autoReviewReasoningEffort)
  return {
    forceAgentTeams: readField(config?.forceAgentTeams) === true,
    muteTeamNotice: readField(config?.muteTeamNotice) === true,
    showComposerShortcut: readField(config?.showComposerShortcut) !== false,
    defaultReasoningEffort: typeof rawDefaultEffort === 'string' ? rawDefaultEffort.trim() : '',
    autoReviewMode,
    autoReviewProvider: typeof rawProvider === 'string' ? rawProvider.trim() : '',
    autoReviewModel: typeof rawModel === 'string' ? rawModel.trim() : '',
    autoReviewReasoningEffort: typeof rawReviewEffort === 'string' ? rawReviewEffort.trim() : '',
    autoReviewFallback: readField(config?.autoReviewFallback) !== false,
  }
}

export function resolveAutoReviewRoute(settings, nativeDefaultRoute) {
  const mode = AUTO_REVIEW_MODES.includes(settings?.autoReviewMode) ? settings.autoReviewMode : 'session'
  if (mode === 'session') return { mode: 'session', route: null, fallback: false }
  if (mode === 'subagent') {
    if (nativeDefaultRoute && typeof nativeDefaultRoute.provider === 'string' && nativeDefaultRoute.provider.trim()
      && typeof nativeDefaultRoute.model === 'string' && nativeDefaultRoute.model.trim()) {
      return { mode: 'subagent', route: checkedRoute(nativeDefaultRoute.provider, nativeDefaultRoute.model), fallback: false }
    }
    return { mode: 'subagent', route: null, fallback: true }
  }
  if (typeof settings?.autoReviewProvider === 'string' && settings.autoReviewProvider.trim()
    && typeof settings?.autoReviewModel === 'string' && settings.autoReviewModel.trim()) {
    return { mode: 'custom', route: checkedRoute(settings.autoReviewProvider, settings.autoReviewModel), fallback: false }
  }
  return { mode: 'custom', route: null, fallback: true }
}

export function buildSubagentEffortOps(defaultReasoningEffort) {
  if (defaultReasoningEffort === undefined) return []
  return [{ op: 'set', path: ['defaultReasoningEffort'], value: normalizeEffort(defaultReasoningEffort) }]
}

export function buildAutoReviewOps({ autoReviewMode, autoReviewProvider, autoReviewModel, autoReviewReasoningEffort, autoReviewFallback }) {
  const ops = []
  if (autoReviewMode === undefined && autoReviewProvider === undefined && autoReviewModel === undefined
    && autoReviewReasoningEffort === undefined && autoReviewFallback === undefined) return ops
  if (autoReviewMode !== undefined && !AUTO_REVIEW_MODES.includes(autoReviewMode)) {
    throw new Error('autoReviewMode must be session, subagent, or custom.')
  }
  if (autoReviewMode === 'custom') {
    const route = checkedRoute(autoReviewProvider, autoReviewModel)
    ops.push(
      { op: 'set', path: ['autoReviewMode'], value: 'custom' },
      { op: 'set', path: ['autoReviewProvider'], value: route.provider },
      { op: 'set', path: ['autoReviewModel'], value: route.model },
    )
  } else {
    if (autoReviewMode !== undefined) {
      ops.push({ op: 'set', path: ['autoReviewMode'], value: autoReviewMode })
    }
    if (autoReviewProvider !== undefined || autoReviewModel !== undefined) {
      const route = checkedRoute(autoReviewProvider, autoReviewModel)
      ops.push(
        { op: 'set', path: ['autoReviewProvider'], value: route.provider },
        { op: 'set', path: ['autoReviewModel'], value: route.model },
      )
    }
  }
  if (autoReviewReasoningEffort !== undefined) {
    ops.push({ op: 'set', path: ['autoReviewReasoningEffort'], value: normalizeEffort(autoReviewReasoningEffort) })
  }
  if (autoReviewFallback !== undefined) {
    if (typeof autoReviewFallback !== 'boolean') throw new Error('autoReviewFallback must be a boolean.')
    ops.push({ op: 'set', path: ['autoReviewFallback'], value: autoReviewFallback })
  }
  return ops
}

function topLevelJsonMemberCount(text) {
  const stripped = text.replace(/"(?:\\.|[^"\\])*"/gs, '')
  let depth = 0
  let count = 0
  for (const ch of stripped) {
    if (ch === '{' || ch === '[') depth += 1
    else if (ch === '}' || ch === ']') depth -= 1
    else if (ch === ':' && depth === 1) count += 1
  }
  return count
}

/** Match DSH `@deepseek-ai/dsh-experimental-auto-review`'s closed JSON protocol. */
export function isValidAutoReviewDecisionText(text) {
  if (typeof text !== 'string' || !text.trim()) return false
  let value
  try { value = JSON.parse(text) } catch { return false }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const keys = Object.keys(value)
  if (topLevelJsonMemberCount(text) !== keys.length) return false
  const { risk, decision } = value
  if (keys.length === 2 && decision === 'allow' && (risk === 'low' || risk === 'medium')) return true
  if (keys.length === 2 && decision === 'deny' && (risk === 'medium' || risk === 'high')) return true
  if (keys.length === 3 && decision === 'deny' && (risk === 'medium' || risk === 'high')
    && Object.hasOwn(value, 'reason') && typeof value.reason === 'string') return true
  return false
}

/**
 * Validate buffered chunks emitted by an `auto-review` stream against DSH's
 * `readDecision()` contract so a broken/misbehaving routed model can cleanly
 * fall back to the session's main model when fallback is enabled.
 */
export function inspectAutoReviewStreamChunks(chunks) {
  let finished = false
  let finishKind = null
  let trailingAfterFinish = false
  const partials = new Map()
  const order = []
  const ensure = (index, blockType) => {
    const key = index ?? 0
    let p = partials.get(key)
    if (!p) {
      p = { blockType, text: '', block: null }
      partials.set(key, p)
      order.push(key)
    }
    return p
  }
  for (const chunk of chunks) {
    if (!chunk || typeof chunk !== 'object') continue
    if (finished) { trailingAfterFinish = true; break }
    if (chunk.type === 'block-start') ensure(chunk.index, chunk.blockType)
    else if (chunk.type === 'text-delta') {
      const p = ensure(chunk.index, 'text')
      if (!p.block && typeof chunk.text === 'string') p.text += chunk.text
    } else if (chunk.type === 'reasoning-delta') {
      const p = ensure(chunk.index, 'reasoning')
      if (!p.block && typeof chunk.text === 'string') p.text += chunk.text
    } else if (chunk.type === 'tool-call-delta') {
      ensure(chunk.index, 'tool-call')
    } else if (chunk.type === 'block-end' && chunk.block) {
      const p = ensure(chunk.index, chunk.block.type)
      if (!p.block) p.block = chunk.block
    } else if (chunk.type === 'finish') {
      finished = true
      finishKind = chunk.reason?.kind ?? null
    }
  }
  if (!finished) return { ok: false, reason: 'missing-finish' }
  if (trailingAfterFinish) return { ok: false, reason: 'trailing-after-finish' }
  if (finishKind !== 'stop') return { ok: false, reason: `finish-${finishKind || 'unknown'}` }
  const blocks = order.map(key => {
    const p = partials.get(key)
    return p.block ?? { type: p.blockType, text: p.text }
  })
  const final = blocks.at(-1)
  if (!final || final.type !== 'text') return { ok: false, reason: 'missing-text-decision' }
  if (blocks.slice(0, -1).some(b => b.type !== 'reasoning')) return { ok: false, reason: 'unexpected-block-type' }
  if (!isValidAutoReviewDecisionText(final.text)) return { ok: false, reason: 'invalid-decision-json' }
  return { ok: true, reason: null }
}

export function checkedRoute(provider, model) {
  if (typeof provider !== 'string' || typeof model !== 'string' || !provider.trim() || !model.trim()) {
    throw new Error('A model route requires both an exact provider and model id.')
  }
  return { provider: provider.trim(), model: model.trim() }
}

export function checkedRoutes(routes) {
  if (!Array.isArray(routes)) throw new Error('allowedModels must be an array of { provider, model } objects.')
  const seen = new Set()
  const normalized = []
  for (const item of routes) {
    const route = checkedRoute(item?.provider, item?.model)
    const key = `${route.provider}\0${route.model}`
    if (seen.has(key)) throw new Error(`Duplicate allowed model route: ${route.provider}/${route.model}`)
    seen.add(key)
    normalized.push(route)
  }
  return normalized
}

export function resolveNativeDefault(nativeRoute) {
  if (nativeRoute === undefined || nativeRoute === null) return { source: 'parent', route: null }
  return { source: 'global', route: checkedRoute(nativeRoute.provider, nativeRoute.model) }
}

export function buildDefaultModelOps(request) {
  if (!request || typeof request !== 'object') throw new Error('A configuration request object is required.')
  if (request.scope !== undefined && request.scope !== 'global') {
    throw new Error('Per-session worker overrides are no longer used; configure the native global subagent default model instead.')
  }
  if (request.mode === 'route') {
    return [{ op: 'set', path: ['defaultModel'], value: checkedRoute(request.provider, request.model) }]
  }
  if (request.mode === 'parent') {
    return [{ op: 'unset', path: ['defaultModel'] }]
  }
  throw new Error('Mode must be route or parent.')
}

export function buildAllowlistOps({ enabled, allowedModels }, currentAllowed = []) {
  const ops = []
  let nextRoutes = currentAllowed
  if (allowedModels !== undefined) {
    nextRoutes = checkedRoutes(allowedModels)
    ops.push({ op: 'set', path: ['allowedModels'], value: nextRoutes })
  }
  if (enabled !== undefined) {
    if (typeof enabled !== 'boolean') throw new Error('allowModelSelection must be a boolean.')
    if (enabled && nextRoutes.length === 0) {
      throw new Error('Enabling subagent model selection requires at least one allowed model.')
    }
    ops.push({ op: 'set', path: ['enabled'], value: enabled })
  }
  return ops
}

export function buildLimitsOps({ maxDepth, maxActiveSubagents }) {
  const ops = []
  if (maxDepth !== undefined) {
    if (maxDepth === null) ops.push({ op: 'unset', path: ['maxDepth'] })
    else if (Number.isSafeInteger(maxDepth) && maxDepth >= 0) ops.push({ op: 'set', path: ['maxDepth'], value: maxDepth })
    else throw new Error('maxDepth must be a whole number of 0 or more (or null to reset).')
  }
  if (maxActiveSubagents !== undefined) {
    if (maxActiveSubagents === null) ops.push({ op: 'unset', path: ['maxActiveSubagents'] })
    else if (Number.isSafeInteger(maxActiveSubagents) && maxActiveSubagents >= 1) {
      ops.push({ op: 'set', path: ['maxActiveSubagents'], value: maxActiveSubagents })
    } else throw new Error('maxActiveSubagents must be a whole number of 1 or more (or null to reset).')
  }
  return ops
}
