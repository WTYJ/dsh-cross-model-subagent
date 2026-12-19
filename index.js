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
  resolveNativeDefault,
  resolveAutoReviewRoute,
  checkedRoute,
  checkedRoutes,
  buildDefaultModelOps,
  buildAllowlistOps,
  buildLimitsOps,
  buildAutoReviewOps,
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
  autoReviewMode: z.union([z.const('session'), z.const('subagent'), z.const('custom')]).default('session').volatile(),
  autoReviewProvider: z.string().default('').volatile(),
  autoReviewModel: z.string().default('').volatile(),
})

const output = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
}

export async function validateCatalogRoute(llm, route, signal) {
  const providers = llm.listProviders()
  if (!providers.some(provider => provider.id === route.provider)) throw new Error(`Provider is unavailable: ${route.provider}`)
  const models = await llm.listModels(route.provider)
  if (!models.some(model => model.id === route.model)) throw new Error(`Model is not advertised: ${route.provider}/${route.model}`)
  await llm.resolveCallConfig(route, signal)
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
        complete({ usage: latestUsage, ok: finishKind === 'stop' })
      }
    })()
  }

  // Route experimental Auto Review (`purpose: 'auto-review'`) through the user's
  // configured review model via DSH's official `llm/stream` waterfall without
  // patching `@deepseek-ai/dsh-experimental-auto-review`, while tracking actual
  // review token usage, call count, and duration in memory.
  const rewrittenAutoReview = new WeakSet()
  ctx.on('llm/stream', (options, next) => {
    if (!options || options.purpose !== 'auto-review' || rewrittenAutoReview.has(options)) return next()
    const resolved = resolveAutoReviewRoute(current(), readNativeDefault(ctx).route)
    const target = resolved.route
    let finalRoute = { provider: options.provider, model: options.model }
    let stream
    if (target && (target.provider !== options.provider || target.model !== options.model)) {
      const providers = typeof ctx.llm?.listProviders === 'function' ? ctx.llm.listProviders() : null
      if (Array.isArray(providers) && !providers.some(provider => provider.id === target.provider)) {
        ctx.logger?.warn?.(`Auto review provider "${target.provider}" is unavailable; keeping session model ${options.provider}/${options.model}.`)
        stream = next()
      } else {
        finalRoute = target
        const routed = Object.freeze({ ...options, provider: target.provider, model: target.model })
        rewrittenAutoReview.add(routed)
        stream = ctx.llm.stream(routed)
      }
    } else {
      stream = next()
    }
    return tapAutoReviewStream(stream, options.sessionId, finalRoute)
  }, { prepend: true })

  ctx.on('agent/created', async ({ agent, source, signal }) => {
    if (agent.session.header.origin === 'subagent') return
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
    const autoReview = resolveAutoReviewRoute(settingsSnapshot, native.route)
    return {
      sessionId: id,
      callingAgentSessionId: agent?.id ?? null,
      rootSessionId: root?.id ?? null,
      parentRoute: target?.model.current() ?? null,
      selection,
      nativeDefaultModel: native.route,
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
    const autoReviewOps = buildAutoReviewOps({
      autoReviewMode: request.autoReviewMode,
      autoReviewProvider: request.autoReviewProvider,
      autoReviewModel: request.autoReviewModel,
    })
    if (request.autoReviewMode === 'custom' || request.autoReviewProvider !== undefined || request.autoReviewModel !== undefined) {
      await validateCatalogRoute(ctx.llm, checkedRoute(request.autoReviewProvider, request.autoReviewModel), signal)
    }
    if (modelOps.length === 0 && limitOps.length === 0 && autoReviewOps.length === 0) {
      throw new Error('Specify at least one setting to update (mode, allowModelSelection, allowedModels, maxDepth, maxActiveSubagents, or autoReviewMode).')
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
    if (autoReviewOps.length > 0) {
      await settingsService.mutate(PLUGIN_SETTINGS_NS, autoReviewOps)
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
        autoReviewMode: { type: 'string', enum: ['session', 'subagent', 'custom'] },
        autoReviewProvider: { type: 'string' },
        autoReviewModel: { type: 'string' },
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
