/** Host half: native-synced model delegation companion (DSH 0.4.0+).
 *
 * Subagent, Shared Auxiliary, Auto Review model/effort, and Agent Teams default
 * settings are stored directly in DSH's official settings namespaces and
 * enforced natively across every preset (standard, ptc, cordis, and custom
 * presets):
 * - `subagent-model-selection-settings`: `defaultModel`, `enabled`, `allowedModels`
 * - `subagent`: `maxDepth`, `maxActiveSubagents`
 * - `auxiliary-model`: `model`, `reasoningEffort`
 * - `auxiliary-model-auto-review`: `model`, `reasoningEffort`
 * - `agent-team`: `defaultEnabled`
 *
 * Only plugin-exclusive capabilities (`defaultReasoningEffort` for fresh
 * ordinary subagents, `autoReviewFallback` runtime main-model fallback + usage
 * observation on `llm/stream`, `muteTeamNotice`, `showComposerShortcut`) live
 * in this plugin's own namespace, eliminating duplicate/conflicting config.
 *
 * Update checks and installation live in a separate bundle row
 * (see updating-entry.js) so each concern has one owner. */
import { manifestOf, resolveInstalled, schema } from './installed.js'
import {
  snapshotSettings,
  normalizeEffort,
  normalizeNativeAuxiliary,
  normalizeNativeAutoReview,
  resolveNativeDefault,
  checkedRoute,
  checkedRoutes,
  buildDefaultModelOps,
  buildSubagentEffortOps,
  buildAllowlistOps,
  buildLimitsOps,
  buildNativeAuxiliaryOps,
  buildNativeAutoReviewOps,
  buildAutoReviewFallbackOps,
  buildAgentTeamDefaultOps,
  inspectAutoReviewStreamChunks,
} from './routing.js'
import { createAutoReviewTracker, recordedModel, registerStatusRoute, registerTeamModelsRoute, registerUsageRoute } from './status-web.js'

const z = schema()
const SELF = manifestOf(import.meta.url)
const PLUGIN_SETTINGS_NS = SELF?.localPreview === true ? 'cross-model-subagent-preview' : 'cross-model-subagent'

// Re-exported so tests and diagnostics resolve packages exactly as the Host does.
export { resolveInstalled }

export const NATIVE_MODEL_SETTINGS_NS = 'subagent-model-selection-settings'
export const NATIVE_SUBAGENT_NS = 'subagent'
export const NATIVE_AUTO_REVIEW_NS = 'auxiliary-model-auto-review'
export const NATIVE_AUXILIARY_NS = 'auxiliary-model'
export const NATIVE_AGENT_TEAM_NS = 'agent-team'
export const name = 'cross-model-subagent'
export const inject = ['tools', 'agents', 'subagents', 'llm', 'systemPrompt']
export const Config = z.object({
  muteTeamNotice: z.boolean().default(false).volatile(),
  showComposerShortcut: z.boolean().default(true).volatile(),
  defaultReasoningEffort: z.string().default('').volatile(),
  autoReviewFallback: z.boolean().default(true).volatile(),
})

const output = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
}

async function resolveModelReasoningInfo(llm, route) {
  if (!llm || !route?.provider || !route?.model) return { known: false, info: null }
  if (typeof llm.resolveModelInfo === 'function') {
    try {
      const info = await llm.resolveModelInfo(route.provider, route.model)
      return { known: true, info: info && typeof info === 'object' ? info : null }
    } catch {
      return { known: true, info: null }
    }
  }
  if (typeof llm.listModels === 'function') {
    try {
      const models = await llm.listModels(route.provider)
      const hit = Array.isArray(models) ? models.find(item => item?.id === route.model) : null
      if (hit && hit.reasoning !== undefined) return { known: true, info: hit }
    } catch {
      return { known: false, info: null }
    }
  }
  return { known: false, info: null }
}

async function modelSupportsEffort(llm, route, effort) {
  if (!effort) return true
  const { known, info } = await resolveModelReasoningInfo(llm, route)
  if (!known) return true
  if (!info || !info.reasoning || !Array.isArray(info.reasoning.efforts)) return false
  return info.reasoning.efforts.some(item => item?.id === effort)
}

export async function validateCatalogRoute(llm, route, signal, effort = '') {
  const providers = llm.listProviders()
  if (!providers.some(provider => provider.id === route.provider)) throw new Error(`Provider is unavailable: ${route.provider}`)
  const models = await llm.listModels(route.provider)
  if (!models.some(model => model.id === route.model)) throw new Error(`Model is not advertised: ${route.provider}/${route.model}`)
  const normalizedEffort = normalizeEffort(effort)
  if (normalizedEffort) {
    const supported = await modelSupportsEffort(llm, route, normalizedEffort)
    if (!supported) throw new Error(`Reasoning effort "${normalizedEffort}" is not supported by ${route.provider}/${route.model}.`)
  }
  await llm.resolveCallConfig(normalizedEffort ? { ...route, reasoningEffort: normalizedEffort } : route, signal)
}

function presetIdOf(ctx, agent) {
  if (!agent) return null
  return ctx.get('agentPresets')?.composedPreset(agent.ctx) ?? agent.session.header.agentPreset ?? null
}

function hasNativeDelegation(ctx, agent) {
  if (!agent || agent.session.header.origin === 'subagent') return false
  if (!ctx.subagents.getProvider('spawn')) return false
  const tools = agent.ctx?.tools ?? ctx.tools
  try {
    if (tools?.get?.('subagent', agent)) return true
  } catch {
    // Compositions using a non-native tool root (e.g. PTC) or without a tool root
    // do not expose `subagent` directly via `tools.get`.
  }
  return presetIdOf(ctx, agent) === 'ptc'
}

function readNativeDefault(ctx) {
  const service = ctx.get('subagentModelSelection')
  if (!service || typeof service.defaultRoute !== 'function') return { available: false, route: null }
  return { available: true, route: service.defaultRoute() ?? null }
}

function readNativePolicy(ctx) {
  const service = ctx.get('subagentModelSelection')
  if (!service || typeof service.allowedRoutes !== 'function') return { policy: null, error: null }
  try {
    return { policy: service.allowedRoutes() ?? null, error: null }
  } catch (error) {
    return { policy: null, error: error?.message ?? String(error) }
  }
}

function readNativeLimits(ctx) {
  const maxDepth = typeof ctx.subagents?.resolveMaxDepth === 'function'
    ? ctx.subagents.resolveMaxDepth(undefined) ?? null
    : null
  const maxActiveSubagents = typeof ctx.subagents?.maxActiveSubagents === 'number'
    ? ctx.subagents.maxActiveSubagents
    : null
  return { maxDepth, maxActiveSubagents }
}

function readSettingsNamespace(ctx, ns) {
  const settingsService = ctx.get('settings')
  if (typeof settingsService?.describe !== 'function') return { available: false, value: null }
  const list = settingsService.describe()
  const entry = Array.isArray(list) ? list.find(item => item?.ns === ns) : null
  return entry ? { available: true, value: entry.value ?? {} } : { available: false, value: null }
}

function resolveSessionPrimaryRoute(ctx, sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) return null
  const agent = ctx.agents?.get?.(sessionId)
  const live = agent?.model?.current?.()
  if (typeof live?.provider === 'string' && live.provider && typeof live?.model === 'string' && live.model) {
    return {
      provider: live.provider,
      model: live.model,
      ...(typeof live.reasoningEffort === 'string' && live.reasoningEffort ? { reasoningEffort: live.reasoningEffort } : {}),
    }
  }
  const session = agent?.session ?? ctx.get('sessions')?.get?.(sessionId)
  return session ? recordedModel(session) : null
}

export async function apply(ctx, config) {
  const current = () => snapshotSettings(config)
  const autoReviewTracker = createAutoReviewTracker()
  ctx.effect(() => () => autoReviewTracker.clear(), 'cross-model-subagent: auto-review usage')

  function tapAutoReviewStream(stream, sessionId, route) {
    if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') return stream
    return (async function* () {
      const complete = autoReviewTracker.begin(sessionId, route)
      let latestUsage = null
      let finishKind = null
      try {
        for await (const chunk of stream) {
          if (chunk?.type === 'usage' && chunk.usage) latestUsage = chunk.usage
          else if (chunk?.type === 'finish') finishKind = chunk.reason?.kind ?? null
          yield chunk
        }
      } finally {
        complete({ usage: latestUsage, ok: finishKind === 'stop', fallback: false })
      }
    })()
  }

  // Observe DSH's native `auxiliary-model-auto-review` calls (`purpose: 'auto-review'`)
  // via the official `llm/stream` waterfall without overriding native routing.
  // Tracks actual usage in memory and—when DSH routed the review to a model
  // different from the session's primary model and `autoReviewFallback` is on—
  // buffers and validates the decision stream so runtime/protocol failures fall
  // back seamlessly to the session's primary model.
  const fallbackAutoReview = new WeakSet()
  ctx.on('llm/stream', (options, next) => {
    if (!options || options.purpose !== 'auto-review' || fallbackAutoReview.has(options)) return next()
    const reviewRoute = { provider: options.provider, model: options.model }
    const primaryRoute = resolveSessionPrimaryRoute(ctx, options.sessionId)
    const isCrossModel = !!(primaryRoute
      && (primaryRoute.provider !== reviewRoute.provider || primaryRoute.model !== reviewRoute.model))
    const allowFallback = current().autoReviewFallback !== false

    if (!isCrossModel || !allowFallback) {
      return tapAutoReviewStream(next(), options.sessionId, reviewRoute)
    }

    return (async function* () {
      const complete = autoReviewTracker.begin(options.sessionId, reviewRoute)
      const chunks = []
      let latestUsage = null
      let caughtError = null
      let completed = false
      let fallbackNeeded = false
      try {
        try {
          const routedStream = next()
          for await (const chunk of routedStream) {
            if (chunk?.type === 'usage' && chunk.usage) latestUsage = chunk.usage
            chunks.push(chunk)
          }
        } catch (err) {
          caughtError = err
        }

        if (options.signal?.aborted) {
          completed = true
          complete({ usage: latestUsage, ok: false, fallback: false })
          if (caughtError) throw caughtError
          for (const chunk of chunks) yield chunk
          return
        }

        const inspection = caughtError ? { ok: false, reason: caughtError?.message || 'stream-error' } : inspectAutoReviewStreamChunks(chunks)
        if (inspection.ok) {
          completed = true
          complete({ usage: latestUsage, ok: true, fallback: false })
          for (const chunk of chunks) yield chunk
          return
        }

        completed = true
        complete({ usage: latestUsage, ok: false, fallback: true })
        ctx.logger?.warn?.(`Auto review model ${reviewRoute.provider}/${reviewRoute.model} failed (${inspection.reason}); falling back to session primary model ${primaryRoute.provider}/${primaryRoute.model}.`)
        fallbackNeeded = true
      } finally {
        if (!completed) {
          completed = true
          complete({ usage: latestUsage, ok: false, fallback: false })
        }
      }

      if (fallbackNeeded) {
        let fallbackControls = { provider: primaryRoute.provider, model: primaryRoute.model, temperature: 0 }
        if (primaryRoute.reasoningEffort !== undefined) fallbackControls.reasoningEffort = primaryRoute.reasoningEffort
        if (typeof ctx.llm?.resolveCallConfig === 'function') {
          try {
            const resolved = await ctx.llm.resolveCallConfig(fallbackControls, options.signal)
            if (resolved && typeof resolved === 'object') fallbackControls = resolved
          } catch (err) {
            if (options.signal?.aborted) throw err
            fallbackControls = { provider: primaryRoute.provider, model: primaryRoute.model, temperature: 0 }
          }
        }
        options.signal?.throwIfAborted()
        const fallbackDraft = { ...options, ...fallbackControls }
        if (fallbackControls.reasoningEffort === undefined) delete fallbackDraft.reasoningEffort
        if (fallbackControls.maxTokens === undefined) delete fallbackDraft.maxTokens
        const fallbackReq = Object.freeze(fallbackDraft)
        fallbackAutoReview.add(fallbackReq)
        yield* tapAutoReviewStream(ctx.llm.stream(fallbackReq), options.sessionId, {
          provider: primaryRoute.provider,
          model: primaryRoute.model,
        })
      }
    })()
  }, { prepend: true })

  // Apply plugin-level `defaultReasoningEffort` to fresh ordinary non-fork
  // subagents. New root session Agent Teams default is handled natively by
  // DSH 0.4.0's `agent-team` (`defaultEnabled`), so we never duplicate it here.
  ctx.on('agent/created', async ({ agent, source, signal }) => {
    if (agent.session.header.origin !== 'subagent') return
    if (source !== 'create' || agent.session.header.isSeeded === true) return
    const desiredEffort = current().defaultReasoningEffort
    if (!desiredEffort || typeof agent.model?.select !== 'function' || typeof agent.model?.current !== 'function') return
    const activeRoute = agent.model.current()
    if (!activeRoute?.provider || !activeRoute?.model) return
    if (agent.options?.reasoningEffort !== undefined) return
    const nativeDefault = readNativeDefault(ctx).route
    if (nativeDefault) {
      // Apply only when the child used the configured default model without an explicit agent-chosen effort.
      if (activeRoute.provider !== nativeDefault.provider || activeRoute.model !== nativeDefault.model) return
    } else {
      // Parent-inherit mode: skip if the parent explicitly delegated a different model via allowedModels.
      const parentId = agent.session.header.parentSession
      const parent = parentId ? ctx.agents?.get?.(parentId) : null
      const parentRoute = parent?.model?.current?.()
      if (parentRoute && (parentRoute.provider !== activeRoute.provider || parentRoute.model !== activeRoute.model)) return
    }
    try {
      signal?.throwIfAborted()
      const supported = await modelSupportsEffort(ctx.llm, activeRoute, desiredEffort)
      signal?.throwIfAborted()
      if (!supported) {
        ctx.logger?.warn?.(`Default subagent reasoning effort "${desiredEffort}" is not supported by ${activeRoute.provider}/${activeRoute.model}; keeping native default.`)
        return
      }
      agent.model.select({ provider: activeRoute.provider, model: activeRoute.model, reasoningEffort: desiredEffort })
    } catch (error) {
      signal?.throwIfAborted()
      ctx.logger?.warn?.(`Could not apply default subagent reasoning effort for ${agent.id}: ${error?.message ?? error}`)
    }
  })

  ctx.systemPrompt.context({
    name: 'cross-model-worker-default',
    order: ctx.systemPrompt.getContextOrder('SUBAGENT_DELEGATION'),
    text: context => {
      const agent = context.agent
      if (!agent || !hasNativeDelegation(ctx, agent)) return ''
      const native = readNativeDefault(ctx)
      if (!native.available || !native.route) return ''
      let selection
      try { selection = resolveNativeDefault(native.route) } catch { return '' }
      if (!selection.route) return ''
      return `Default subagent worker model configured by the user: ${selection.route.provider}/${selection.route.model}. `
        + 'Use subagent without provider/model arguments for well-scoped implementation, simple coding and verification tasks; DSH natively selects this default worker model at execution time. '
        + 'Keep planning, task decomposition, integration and final review in the parent agent. Check worker changes and test evidence before accepting them. '
        + 'For review needing the parent model and conversation, subagent_fork retains the native parent-model behavior. '
        + 'Explicit provider/model arguments on subagent remain subject to the live native subagent model selection policy. '
        + 'Do not delegate trivial one-step work solely because a worker default exists.'
    },
  })

  function rootOf(agent) { return agent ? ctx.subagents.rootOf(agent) : null }
  function resolveSessionId(agent, suppliedId) {
    const trimmed = typeof suppliedId === 'string' ? suppliedId.trim() : ''
    return trimmed || rootOf(agent)?.id || null
  }

  function status(agent, targetId) {
    const root = rootOf(agent)
    const id = resolveSessionId(agent, targetId)
    const target = id ? ctx.agents.get(id) : null
    const native = readNativeDefault(ctx)
    let selection = null
    let configurationError = null
    try { selection = resolveNativeDefault(native.route) } catch (error) { configurationError = error.message }
    const { policy, error: policyError } = readNativePolicy(ctx)
    const delegationReady = target ? hasNativeDelegation(ctx, target) : false
    const settingsSnapshot = current()
    const nativeAuxEntry = readSettingsNamespace(ctx, NATIVE_AUXILIARY_NS)
    const nativeReviewEntry = readSettingsNamespace(ctx, NATIVE_AUTO_REVIEW_NS)
    const nativeTeamEntry = readSettingsNamespace(ctx, NATIVE_AGENT_TEAM_NS)
    const auxiliaryModel = {
      ...normalizeNativeAuxiliary(nativeAuxEntry.value),
      nativeAvailable: nativeAuxEntry.available,
    }
    const autoReview = {
      ...normalizeNativeAutoReview(nativeReviewEntry.value),
      nativeAvailable: nativeReviewEntry.available,
      fallbackToSession: settingsSnapshot.autoReviewFallback,
    }
    const agentTeamsDefault = nativeTeamEntry.available
      ? nativeTeamEntry.value?.defaultEnabled === true
      : null
    return {
      sessionId: id,
      callingAgentSessionId: agent?.id ?? null,
      rootSessionId: root?.id ?? null,
      parentRoute: target?.model.current() ?? null,
      selection,
      nativeDefaultModel: native.route,
      defaultReasoningEffort: settingsSnapshot.defaultReasoningEffort || null,
      nativeSettingsAvailable: native.available,
      auxiliaryModel,
      autoReview,
      agentTeamsDefault,
      limits: readNativeLimits(ctx),
      settings: settingsSnapshot,
      configurationError,
      presetId: presetIdOf(ctx, target),
      nativeToolPresent: delegationReady,
      application: !native.available
        ? 'native-settings-unavailable'
        : !target
          ? 'next-open'
          : delegationReady
            ? 'next-subagent-call'
            : 'unavailable-for-this-preset',
      explicitModelPolicy: policy,
      explicitModelPolicyEnabled: policy !== null,
      explicitModelPolicyError: policyError,
      forkBehavior: 'native-parent-model',
      note: 'Subagent, Shared Auxiliary, Auto Review model/effort, and Agent Teams default settings are stored in DSH native namespaces (subagent-model-selection-settings, subagent, auxiliary-model, auxiliary-model-auto-review, and agent-team) and stay synced live with DSH’s built-in settings UI. Already running children keep their model.',
    }
  }

  async function configure(agent, request, signal) {
    if (!request || typeof request !== 'object') throw new Error('A configuration request object is required.')
    if (request.scope !== undefined && request.scope !== 'global') {
      throw new Error('Per-session worker overrides are no longer used; configure the native global subagent default model instead.')
    }
    const modelOps = []
    if (request.mode !== undefined) {
      modelOps.push(...buildDefaultModelOps(request))
      if (request.mode === 'route') {
        await validateCatalogRoute(ctx.llm, checkedRoute(request.provider, request.model), signal)
      }
    }
    if (request.allowModelSelection !== undefined || request.allowedModels !== undefined) {
      let currentAllowed = []
      const settingsService = ctx.get('settings')
      if (typeof settingsService?.describe === 'function') {
        const entry = settingsService.describe().find(item => item.ns === NATIVE_MODEL_SETTINGS_NS)
        if (Array.isArray(entry?.value?.allowedModels)) currentAllowed = entry.value.allowedModels
      } else {
        currentAllowed = readNativePolicy(ctx).policy ?? []
      }
      if (request.allowedModels !== undefined) {
        for (const route of checkedRoutes(request.allowedModels)) {
          await validateCatalogRoute(ctx.llm, route, signal)
        }
      }
      modelOps.push(...buildAllowlistOps({
        enabled: request.allowModelSelection,
        allowedModels: request.allowedModels,
      }, currentAllowed))
    }
    const limitOps = buildLimitsOps({
      maxDepth: request.maxDepth,
      maxActiveSubagents: request.maxActiveSubagents,
    })
    const auxiliaryOps = buildNativeAuxiliaryOps({
      auxiliaryMode: request.auxiliaryMode,
      auxiliaryProvider: request.auxiliaryProvider,
      auxiliaryModel: request.auxiliaryModel,
      auxiliaryReasoningEffort: request.auxiliaryReasoningEffort,
    })
    const autoReviewOps = buildNativeAutoReviewOps({
      autoReviewMode: request.autoReviewMode,
      autoReviewProvider: request.autoReviewProvider,
      autoReviewModel: request.autoReviewModel,
      autoReviewReasoningEffort: request.autoReviewReasoningEffort,
    })
    const teamDefaultOps = buildAgentTeamDefaultOps(request.agentTeamsDefault)
    const pluginOps = [
      ...buildSubagentEffortOps(request.defaultReasoningEffort),
      ...buildAutoReviewFallbackOps(request.autoReviewFallback),
    ]
    if (request.defaultReasoningEffort) {
      const effectiveDefault = request.mode === 'route'
        ? checkedRoute(request.provider, request.model)
        : request.mode === 'parent'
          ? null
          : readNativeDefault(ctx).route
      if (effectiveDefault) {
        const supported = await modelSupportsEffort(ctx.llm, effectiveDefault, normalizeEffort(request.defaultReasoningEffort))
        if (!supported) {
          throw new Error(`Reasoning effort "${request.defaultReasoningEffort}" is not supported by ${effectiveDefault.provider}/${effectiveDefault.model}.`)
        }
      }
    }
    const currentAux = normalizeNativeAuxiliary(readSettingsNamespace(ctx, NATIVE_AUXILIARY_NS).value)
    let effectiveAuxRoute = currentAux.mode === 'custom' ? currentAux.route : null
    if (request.auxiliaryMode === 'custom'
      || (request.auxiliaryMode === undefined && (request.auxiliaryProvider !== undefined || request.auxiliaryModel !== undefined))) {
      const targetAuxRoute = checkedRoute(request.auxiliaryProvider, request.auxiliaryModel)
      effectiveAuxRoute = targetAuxRoute
      await validateCatalogRoute(
        ctx.llm,
        targetAuxRoute,
        signal,
        request.auxiliaryReasoningEffort ?? '',
      )
      if (request.auxiliaryReasoningEffort === undefined && currentAux.reasoningEffort) {
        const stillSupported = await modelSupportsEffort(ctx.llm, targetAuxRoute, currentAux.reasoningEffort)
        if (!stillSupported) auxiliaryOps.push({ op: 'unset', path: ['reasoningEffort'] })
      }
    } else {
      if (request.auxiliaryMode === 'automatic') effectiveAuxRoute = null
      if (request.auxiliaryReasoningEffort && effectiveAuxRoute) {
        const supported = await modelSupportsEffort(ctx.llm, effectiveAuxRoute, normalizeEffort(request.auxiliaryReasoningEffort))
        if (!supported) {
          throw new Error(`Reasoning effort "${request.auxiliaryReasoningEffort}" is not supported by ${effectiveAuxRoute.provider}/${effectiveAuxRoute.model}.`)
        }
      }
    }
    const currentReview = normalizeNativeAutoReview(readSettingsNamespace(ctx, NATIVE_AUTO_REVIEW_NS).value)
    if (request.autoReviewMode === 'custom'
      || (request.autoReviewMode === undefined && (request.autoReviewProvider !== undefined || request.autoReviewModel !== undefined))) {
      const targetReviewRoute = checkedRoute(request.autoReviewProvider, request.autoReviewModel)
      await validateCatalogRoute(
        ctx.llm,
        targetReviewRoute,
        signal,
        request.autoReviewReasoningEffort ?? '',
      )
      if (request.autoReviewReasoningEffort === undefined && currentReview.reasoningEffort) {
        const stillSupported = await modelSupportsEffort(ctx.llm, targetReviewRoute, currentReview.reasoningEffort)
        if (!stillSupported) autoReviewOps.push({ op: 'unset', path: ['reasoningEffort'] })
      }
    } else {
      const effectiveMode = request.autoReviewMode === 'session' ? 'primary' : (request.autoReviewMode ?? currentReview.mode)
      const effectiveReviewRoute = effectiveMode === 'custom'
        ? currentReview.route
        : effectiveMode === 'auxiliary'
          ? effectiveAuxRoute
          : null
      if (request.autoReviewReasoningEffort && effectiveReviewRoute) {
        const supported = await modelSupportsEffort(ctx.llm, effectiveReviewRoute, normalizeEffort(request.autoReviewReasoningEffort))
        if (!supported) {
          throw new Error(`Reasoning effort "${request.autoReviewReasoningEffort}" is not supported by ${effectiveReviewRoute.provider}/${effectiveReviewRoute.model}.`)
        }
      } else if (request.autoReviewReasoningEffort === undefined && request.autoReviewMode !== undefined
        && effectiveReviewRoute && currentReview.reasoningEffort) {
        const stillSupported = await modelSupportsEffort(ctx.llm, effectiveReviewRoute, currentReview.reasoningEffort)
        if (!stillSupported) autoReviewOps.push({ op: 'unset', path: ['reasoningEffort'] })
      }
    }
    if (modelOps.length === 0 && limitOps.length === 0 && auxiliaryOps.length === 0 && autoReviewOps.length === 0
      && teamDefaultOps.length === 0 && pluginOps.length === 0) {
      throw new Error('Specify at least one setting to update (mode, defaultReasoningEffort, allowModelSelection, allowedModels, maxDepth, maxActiveSubagents, auxiliaryMode, auxiliaryReasoningEffort, autoReviewMode, autoReviewReasoningEffort, autoReviewFallback, or agentTeamsDefault).')
    }
    signal?.throwIfAborted()
    const settingsService = ctx.get('settings')
    if (!settingsService || typeof settingsService.mutate !== 'function') {
      throw new Error('Configuration is not editable in this profile.')
    }
    const canInspectNamespaces = typeof settingsService.describe === 'function'
    const ensureNativeNamespace = ns => {
      if (canInspectNamespaces && !readSettingsNamespace(ctx, ns).available) {
        throw new Error(`DSH native settings namespace "${ns}" is unavailable in this profile.`)
      }
    }
    if (modelOps.length > 0 && !ctx.get('subagentModelSelection')) {
      throw new Error('DSH native subagent model selection settings are unavailable in this profile.')
    }
    if (limitOps.length > 0) ensureNativeNamespace(NATIVE_SUBAGENT_NS)
    if (auxiliaryOps.length > 0) ensureNativeNamespace(NATIVE_AUXILIARY_NS)
    if (autoReviewOps.length > 0) ensureNativeNamespace(NATIVE_AUTO_REVIEW_NS)
    if (teamDefaultOps.length > 0) ensureNativeNamespace(NATIVE_AGENT_TEAM_NS)

    if (modelOps.length > 0) await settingsService.mutate(NATIVE_MODEL_SETTINGS_NS, modelOps)
    if (limitOps.length > 0) await settingsService.mutate(NATIVE_SUBAGENT_NS, limitOps)
    if (auxiliaryOps.length > 0) await settingsService.mutate(NATIVE_AUXILIARY_NS, auxiliaryOps)
    if (autoReviewOps.length > 0) await settingsService.mutate(NATIVE_AUTO_REVIEW_NS, autoReviewOps)
    if (teamDefaultOps.length > 0) await settingsService.mutate(NATIVE_AGENT_TEAM_NS, teamDefaultOps)
    if (pluginOps.length > 0) await settingsService.mutate(PLUGIN_SETTINGS_NS, pluginOps)
    return { ok: true, ...status(agent, null) }
  }

  registerStatusRoute(ctx, id => status(null, id))
  registerTeamModelsRoute(ctx)
  registerUsageRoute(ctx, autoReviewTracker)

  ctx.tools.register({
    name: 'cross_model_subagent_status',
    description: 'Read DSH’s native default worker model, live explicit-model authorization, subagent recursion/parallelism limits, native shared auxiliary model (auxiliary-model), native Auto Review model/effort, Agent Teams default, and delegation status for the current root session (or a supplied sessionId). Does not change configuration.',
    parameters: { type: 'object', properties: { sessionId: { type: 'string' } }, additionalProperties: false },
    output,
    isConcurrencySafe: () => true,
    async execute(args, exec) { return status(exec.agent, args.sessionId) },
  })

  ctx.tools.register({
    name: 'cross_model_subagent_configure',
    description: 'Edit DSH’s native settings directly (synced with DSH’s built-in settings UI): default worker model (mode=route with provider/model, or mode=parent to clear), explicit model authorization (allowModelSelection + allowedModels), delegation limits (maxDepth >= 0, maxActiveSubagents >= 1, or null to reset), native global shared auxiliary model (auxiliary-model: automatic/custom + reasoningEffort), native Auto Review model/effort (auxiliary-model-auto-review: primary/auxiliary/custom), native Agent Teams new-session default (agent-team.defaultEnabled), plus plugin-level defaultReasoningEffort and autoReviewFallback.',
    parameters: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['global'] },
        mode: { type: 'string', enum: ['route', 'parent'] },
        provider: { type: 'string' },
        model: { type: 'string' },
        allowModelSelection: { type: 'boolean' },
        allowedModels: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              provider: { type: 'string' },
              model: { type: 'string' },
            },
            required: ['provider', 'model'],
            additionalProperties: false,
          },
        },
        maxDepth: { type: ['integer', 'null'], minimum: 0 },
        maxActiveSubagents: { type: ['integer', 'null'], minimum: 1 },
        defaultReasoningEffort: { type: 'string' },
        auxiliaryMode: { type: 'string', enum: ['automatic', 'custom'] },
        auxiliaryProvider: { type: 'string' },
        auxiliaryModel: { type: 'string' },
        auxiliaryReasoningEffort: { type: 'string' },
        autoReviewMode: { type: 'string', enum: ['primary', 'auxiliary', 'custom', 'session'] },
        autoReviewProvider: { type: 'string' },
        autoReviewModel: { type: 'string' },
        autoReviewReasoningEffort: { type: 'string' },
        autoReviewFallback: { type: 'boolean' },
        agentTeamsDefault: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    output,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      try { return await configure(exec.agent, args, exec.signal) }
      catch (error) { return { ok: false, error: error.message ?? String(error) } }
    },
  })
}
