/** Host half: native-synced model delegation companion.
 *
 * Subagent execution settings are stored directly in DSH's official settings
 * namespaces and enforced natively by `@deepseek-ai/dsh-tool-subagent` and
 * `@deepseek-ai/dsh-subagent` across every preset (standard, ptc, cordis, and
 * custom presets):
 * - `subagent-model-selection-settings`: `defaultModel`, `enabled`, `allowedModels`
 * - `subagent`: `maxDepth`, `maxActiveSubagents`
 *
 * This plugin never wraps or replaces native delegation tools. Edits performed
 * through this plugin's UI or tools mutate DSH's official settings directly so
 * both surfaces stay 100% in sync.
 *
 * Update checks and installation live in a separate bundle row
 * (see updating-entry.js) so each concern has one owner. */
import { manifestOf, resolveInstalled, schema } from './installed.js'
import {
  snapshotSettings,
  normalizeEffort,
  resolveNativeDefault,
  resolveAutoReviewRoute,
  checkedRoute,
  checkedRoutes,
  buildDefaultModelOps,
  buildSubagentEffortOps,
  buildAllowlistOps,
  buildLimitsOps,
  buildAutoReviewOps,
  inspectAutoReviewStreamChunks,
} from './routing.js'
import { createAutoReviewTracker, registerStatusRoute, registerTeamModelsRoute, registerUsageRoute } from './status-web.js'

const z = schema()
const SELF = manifestOf(import.meta.url)
const PLUGIN_SETTINGS_NS = SELF?.localPreview === true ? 'cross-model-subagent-preview' : 'cross-model-subagent'

// Re-exported so tests and diagnostics resolve packages exactly as the Host does.
export { resolveInstalled }

export const NATIVE_MODEL_SETTINGS_NS = 'subagent-model-selection-settings'
export const NATIVE_SUBAGENT_NS = 'subagent'
export const name = 'cross-model-subagent'
export const inject = ['tools', 'agents', 'subagents', 'llm', 'systemPrompt']
export const Config = z.object({
  forceAgentTeams: z.boolean().default(false).volatile(),
  muteTeamNotice: z.boolean().default(false).volatile(),
  showComposerShortcut: z.boolean().default(true).volatile(),
  defaultReasoningEffort: z.string().default('').volatile(),
  autoReviewMode: z.union([z.const('session'), z.const('subagent'), z.const('custom')]).default('session').volatile(),
  autoReviewProvider: z.string().default('').volatile(),
  autoReviewModel: z.string().default('').volatile(),
  autoReviewReasoningEffort: z.string().default('').volatile(),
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

  // Route experimental Auto Review (`purpose: 'auto-review'`) through the user's
  // configured review model & reasoning effort via DSH's official `llm/stream`
  // waterfall without patching `@deepseek-ai/dsh-experimental-auto-review`,
  // tracking actual usage in memory and optionally falling back to the session's
  // main model on runtime or protocol failure.
  const rewrittenAutoReview = new WeakSet()
  ctx.on('llm/stream', (options, next) => {
    if (!options || options.purpose !== 'auto-review' || rewrittenAutoReview.has(options)) return next()
    const cfg = current()
    const resolved = resolveAutoReviewRoute(cfg, readNativeDefault(ctx).route)
    const sessionRoute = { provider: options.provider, model: options.model }
    const targetRoute = resolved.route ?? sessionRoute
    const routeChanged = targetRoute.provider !== sessionRoute.provider || targetRoute.model !== sessionRoute.model
    const desiredEffort = cfg.autoReviewReasoningEffort
    const allowFallback = cfg.autoReviewFallback !== false

    return (async function* () {
      if (routeChanged) {
        const providers = typeof ctx.llm?.listProviders === 'function' ? ctx.llm.listProviders() : null
        if (Array.isArray(providers) && !providers.some(provider => provider.id === targetRoute.provider)) {
          if (allowFallback) {
            ctx.logger?.warn?.(`Auto review provider "${targetRoute.provider}" is unavailable; falling back to session model ${sessionRoute.provider}/${sessionRoute.model}.`)
            autoReviewTracker.begin(options.sessionId, targetRoute)({ ok: false, fallback: true })
            yield* tapAutoReviewStream(next(), options.sessionId, sessionRoute)
            return
          }
          ctx.logger?.warn?.(`Auto review provider "${targetRoute.provider}" is unavailable and fallback to session model is disabled.`)
        }
      }

      let appliedEffort
      if (desiredEffort) {
        const supported = await modelSupportsEffort(ctx.llm, targetRoute, desiredEffort)
        if (supported) appliedEffort = desiredEffort
        else ctx.logger?.warn?.(`Auto review effort "${desiredEffort}" is not supported by ${targetRoute.provider}/${targetRoute.model}; using model default.`)
      }

      const effortChanged = appliedEffort !== undefined && appliedEffort !== options.reasoningEffort
      if (!routeChanged && !effortChanged) {
        yield* tapAutoReviewStream(next(), options.sessionId, sessionRoute)
        return
      }

      const draft = { ...options, provider: targetRoute.provider, model: targetRoute.model }
      if (appliedEffort !== undefined) draft.reasoningEffort = appliedEffort
      else delete draft.reasoningEffort
      const routed = Object.freeze(draft)
      rewrittenAutoReview.add(routed)

      if (!allowFallback) {
        yield* tapAutoReviewStream(ctx.llm.stream(routed), options.sessionId, targetRoute)
        return
      }

      const complete = autoReviewTracker.begin(options.sessionId, targetRoute)
      const chunks = []
      let latestUsage = null
      let caughtError = null
      let completed = false
      let fallbackNeeded = false
      try {
        try {
          const routedStream = ctx.llm.stream(routed)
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
        ctx.logger?.warn?.(`Auto review model ${targetRoute.provider}/${targetRoute.model} failed (${inspection.reason}); falling back to session model ${sessionRoute.provider}/${sessionRoute.model}.`)
        fallbackNeeded = true
      } finally {
        if (!completed) {
          completed = true
          complete({ usage: latestUsage, ok: false, fallback: false })
        }
      }

      if (fallbackNeeded) {
        yield* tapAutoReviewStream(next(), options.sessionId, sessionRoute)
      }
    })()
  }, { prepend: true })

  ctx.on('agent/created', async ({ agent, source, signal }) => {
    if (agent.session.header.origin === 'subagent') {
      if (source !== 'create' || agent.session.header.isSeeded === true) return
      const desiredEffort = current().defaultReasoningEffort
      if (!desiredEffort || typeof agent.model?.select !== 'function' || typeof agent.model?.current !== 'function') return
      const activeRoute = agent.model.current()
      if (!activeRoute?.provider || !activeRoute?.model) return
      const nativeDefault = readNativeDefault(ctx).route
      if (nativeDefault) {
        // Apply only when the child used the configured default model without an explicit agent-chosen effort.
        if (activeRoute.provider !== nativeDefault.provider || activeRoute.model !== nativeDefault.model) return
        if (agent.options?.reasoningEffort !== undefined) return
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
      return
    }
    if (current().forceAgentTeams && source === 'startup' && agent.session.firstLiveSeq === 0) {
      const teams = ctx.get('agentTeams')
      try {
        if (!teams) throw new Error('Agent Teams is unavailable')
        if (typeof teams.isEnabled !== 'function' || !teams.isEnabled(agent)) {
          await teams.setEnabled(agent, true, signal)
        }
      } catch (error) {
        signal?.throwIfAborted()
        ctx.logger.warn(`Could not enable Agent Teams for ${agent.id}: ${error.message ?? error}`)
      }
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
    const autoReview = {
      ...resolveAutoReviewRoute(settingsSnapshot, native.route),
      reasoningEffort: settingsSnapshot.autoReviewReasoningEffort || null,
      fallbackToSession: settingsSnapshot.autoReviewFallback,
    }
    return {
      sessionId: id,
      callingAgentSessionId: agent?.id ?? null,
      rootSessionId: root?.id ?? null,
      parentRoute: target?.model.current() ?? null,
      selection,
      nativeDefaultModel: native.route,
      defaultReasoningEffort: settingsSnapshot.defaultReasoningEffort || null,
      nativeSettingsAvailable: native.available,
      autoReview,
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
      note: 'All subagent settings are stored in DSH native namespaces (subagent-model-selection-settings and subagent) and read live at each delegation. Already running children keep their model.',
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
    const pluginOps = [
      ...buildSubagentEffortOps(request.defaultReasoningEffort),
      ...buildAutoReviewOps({
        autoReviewMode: request.autoReviewMode,
        autoReviewProvider: request.autoReviewProvider,
        autoReviewModel: request.autoReviewModel,
        autoReviewReasoningEffort: request.autoReviewReasoningEffort,
        autoReviewFallback: request.autoReviewFallback,
      }),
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
    if (request.autoReviewMode === 'custom' || request.autoReviewProvider !== undefined || request.autoReviewModel !== undefined) {
      await validateCatalogRoute(
        ctx.llm,
        checkedRoute(request.autoReviewProvider, request.autoReviewModel),
        signal,
        request.autoReviewReasoningEffort ?? '',
      )
    } else if (request.autoReviewReasoningEffort) {
      const nextSettings = {
        ...current(),
        ...(request.autoReviewMode !== undefined ? { autoReviewMode: request.autoReviewMode } : {}),
      }
      const nextNativeDefault = request.mode === 'route'
        ? checkedRoute(request.provider, request.model)
        : request.mode === 'parent'
          ? null
          : readNativeDefault(ctx).route
      const resolvedReview = resolveAutoReviewRoute(nextSettings, nextNativeDefault)
      if (resolvedReview.route) {
        const supported = await modelSupportsEffort(ctx.llm, resolvedReview.route, normalizeEffort(request.autoReviewReasoningEffort))
        if (!supported) {
          throw new Error(`Reasoning effort "${request.autoReviewReasoningEffort}" is not supported by ${resolvedReview.route.provider}/${resolvedReview.route.model}.`)
        }
      }
    }
    if (modelOps.length === 0 && limitOps.length === 0 && pluginOps.length === 0) {
      throw new Error('Specify at least one setting to update (mode, defaultReasoningEffort, allowModelSelection, allowedModels, maxDepth, maxActiveSubagents, autoReviewMode, autoReviewReasoningEffort, or autoReviewFallback).')
    }
    signal?.throwIfAborted()
    const settingsService = ctx.get('settings')
    if (!settingsService || typeof settingsService.mutate !== 'function') {
      throw new Error('Configuration is not editable in this profile.')
    }
    if (modelOps.length > 0) {
      if (!ctx.get('subagentModelSelection')) {
        throw new Error('DSH native subagent model selection settings are unavailable in this profile.')
      }
      await settingsService.mutate(NATIVE_MODEL_SETTINGS_NS, modelOps)
    }
    if (limitOps.length > 0) {
      await settingsService.mutate(NATIVE_SUBAGENT_NS, limitOps)
    }
    if (pluginOps.length > 0) {
      await settingsService.mutate(PLUGIN_SETTINGS_NS, pluginOps)
    }
    return { ok: true, ...status(agent, null) }
  }

  registerStatusRoute(ctx, id => status(null, id))
  registerTeamModelsRoute(ctx)
  registerUsageRoute(ctx, autoReviewTracker)

  ctx.tools.register({
    name: 'cross_model_subagent_status',
    description: 'Read DSH’s native default worker model, live explicit-model authorization, subagent recursion/parallelism limits, and delegation status for the current root session (or a supplied sessionId). Does not change configuration.',
    parameters: { type: 'object', properties: { sessionId: { type: 'string' } }, additionalProperties: false },
    output,
    isConcurrencySafe: () => true,
    async execute(args, exec) { return status(exec.agent, args.sessionId) },
  })

  ctx.tools.register({
    name: 'cross_model_subagent_configure',
    description: 'Edit DSH’s native subagent settings directly (synced with DSH’s built-in Plugins → Subagent page): default worker model (mode=route with provider/model, or mode=parent to clear), explicit model authorization (allowModelSelection + allowedModels), and delegation limits (maxDepth >= 0, maxActiveSubagents >= 1, or null to reset). All routes are validated against the live catalog before saving.',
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
        autoReviewMode: { type: 'string', enum: ['session', 'subagent', 'custom'] },
        autoReviewProvider: { type: 'string' },
        autoReviewModel: { type: 'string' },
        autoReviewReasoningEffort: { type: 'string' },
        autoReviewFallback: { type: 'boolean' },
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
