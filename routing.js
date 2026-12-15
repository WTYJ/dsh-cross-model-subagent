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

export function snapshotSettings(config) {
  return {
    forceAgentTeams: readField(config?.forceAgentTeams) === true,
    muteTeamNotice: readField(config?.muteTeamNotice) === true,
    showComposerShortcut: readField(config?.showComposerShortcut) !== false,
  }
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
