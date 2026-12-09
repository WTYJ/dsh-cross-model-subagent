/** Host half: session worker defaults.
 *
 * Worker defaults reuse DSH's public native delegation tool in an agent scope,
 * with live agentOptions. Update checks and installation live in a separate
 * bundle row (see updating-entry.js) so each concern has one owner. */
import { pathToFileURL } from 'node:url'
import { resolveInstalled, schema } from './installed.js'
import { snapshotSettings, resolveDefault, checkedRoute, updateSettings } from './routing.js'
import { registerStatusRoute, registerTeamModelsRoute } from './status-web.js'

const z = schema()
const { scopeOf, scopeParentOf } = await import(pathToFileURL(resolveInstalled('@deepseek-ai/dsh-scope')).href)
const nativeTool = await import(pathToFileURL(resolveInstalled('@deepseek-ai/dsh-tool-subagent')).href)

// Re-exported so tests and diagnostics resolve packages exactly as the Host does.
export { resolveInstalled }

export const name = 'cross-model-subagent'
export const inject = ['tools', 'agents', 'subagents', 'llm', 'systemPrompt', 'sessionProjections']
export const Config = z.object({
  routingEnabled: z.boolean().default(false).volatile(),
  defaultProvider: z.string().default('').volatile(),
  defaultModel: z.string().default('').volatile(),
  sessionDefaults: z.array(z.object({
    sessionId: z.string().min(1).required(),
    mode: z.union(['route', 'parent']).required(),
    provider: z.string().default(''),
    model: z.string().default(''),
  })).default([]).volatile(),
  forceAgentTeams: z.boolean().default(false).volatile(),
  muteTeamNotice: z.boolean().default(false).volatile(),
  // Preserve v1 configuration without converting a multi-route allowlist into
  // an arbitrary default. The UI explicitly identifies this as legacy data.
  sessionRoutesJson: z.string().default('{}').volatile(),
})

const output = { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }] }

export async function validateCatalogRoute(llm, route, signal) {
  const providers = llm.listProviders()
  if (!providers.some(provider => provider.id === route.provider)) throw new Error(`Provider is unavailable: ${route.provider}`)
  const models = await llm.listModels(route.provider)
  if (!models.some(model => model.id === route.model)) throw new Error(`Model is not advertised: ${route.provider}/${route.model}`)
  await llm.resolveCallConfig(route, signal)
}

// Check the effective native row in the exact preset revision joined by this agent.
// The model-facing tool schema does not expose agentOptions, maxDepth or a fixed agentPreset.
function nativeDefaultTool(ctx, agent) {
  const preset = ctx.get('agentPresets')?.composedPreset(agent.ctx) ?? agent.session.header.agentPreset
  if (!['standard', 'ptc', 'cordis'].includes(preset)) return
  const scope = scopeParentOf(scopeOf(agent.ctx))
  if (!scope) return
  for (const fiber of ctx.registry.get(nativeTool.apply)?.fibers ?? []) {
    if (fiber.state !== 2 || scopeOf(fiber.ctx) !== scope) continue
    const config = fiber.effectiveConfig
    if (config?.toolName !== 'subagent' || config.provider !== 'spawn' || config.modelSelection !== true
        || config.modelDiscovery !== true || config.agentOptions !== undefined || config.agentPreset !== undefined
        || config.allowedAgentPresets !== undefined || config.maxDepth !== undefined) continue
    const original = agent.ctx.tools.get('subagent', scope)
    if (original !== agent.ctx.tools.get('subagent', scopeParentOf(scope))) return original
  }
}

export async function apply(ctx, config) {
  const roots = new Set(ctx.agents.list().filter(agent => agent.session.header.origin !== 'subagent'))
  const mounts = new Map()
  const current = () => snapshotSettings(config)

  async function mount(agent) {
    if (!roots.has(agent) || ctx.fiber.uid === null) return
    const original = nativeDefaultTool(ctx, agent)
    const mounted = mounts.get(agent)
    if (mounted) {
      if (mounted.original === original) return
      mounts.delete(agent)
      mounted.release?.()
    }
    if (!original || original !== agent.ctx.tools.get('subagent', agent)) return
    const state = { original, fiber: null, ready: false, error: null, release: null }
    mounts.set(agent, state)
    const defaults = {
      provider: 'spawn', toolName: 'subagent', modelSelection: true, modelDiscovery: false,
      get agentOptions() {
        const selection = resolveDefault(current(), agent.id)
        return selection.route ? { ...selection.route } : undefined
      },
    }
    // This wrapper has NO Config schema: do not materialize the live getter.
    // Public native apply preserves preflight, depth, explicit-selection policy,
    // activation ownership, workdir, cancellation and delivery semantics.
    const fiber = agent.ctx.plugin({
      name: 'cross-model-worker-default',
      inject: nativeTool.inject,
      apply: inner => nativeTool.apply(inner, defaults),
    })
    state.fiber = fiber
    // Both owners matter: closing the Agent OR disabling this plugin removes
    // the scoped native tool. Keep the exact Fiber disposer for ordered unwind.
    state.release = ctx.effect(() => fiber.dispose, `worker-default:${agent.id}`)
    try {
      await fiber
      if (mounts.get(agent) !== state) {
        state.release?.()
        await fiber.dispose()
        return
      }
      state.ready = true
    } catch (error) {
      state.error = error.message ?? String(error)
      state.release?.()
      state.release = null
      await fiber.dispose()
    }
  }

  ctx.on('agent/created', async ({ agent, source, signal }) => {
    if (agent.session.header.origin === 'subagent') return
    roots.add(agent)
    await mount(agent)
    if (current().forceAgentTeams && source === 'startup' && agent.session.firstLiveSeq === 0) {
      const teams = ctx.get('agentTeams')
      try {
        if (!teams) throw new Error('Agent Teams is unavailable')
        await teams.setEnabled(agent, true, signal)
      } catch (error) {
        signal?.throwIfAborted()
        ctx.logger.warn(`Could not enable Agent Teams for ${agent.id}: ${error.message ?? error}`)
      }
    }
  })
  ctx.on('agent/disposed', ({ agent }) => {
    roots.delete(agent)
    const state = mounts.get(agent)
    mounts.delete(agent)
    state?.release?.()
  })
  let pending = false
  let active = true
  ctx.effect(() => () => { active = false })
  ctx.on('tools/change', () => {
    if (pending) return
    pending = true
    queueMicrotask(async () => {
      pending = false
      try {
        for (const agent of roots) {
          if (!active) return
          await mount(agent)
        }
      } catch (error) {
        if (active) ctx.logger.warn(`Could not refresh worker defaults: ${error.message ?? error}`)
      }
    })
  })
  for (const agent of roots) await mount(agent)

  ctx.systemPrompt.context({
    name: 'cross-model-worker-default',
    order: ctx.systemPrompt.getContextOrder('SUBAGENT_DELEGATION'),
    text: context => {
      const agent = context.agent
      if (!agent || agent.session.header.origin === 'subagent' || !mounts.get(agent)?.ready) return ''
      let selection
      try { selection = resolveDefault(current(), agent.id) } catch (error) { return `Worker default configuration is invalid: ${error.message}. Report the failure; do not claim delegated work used the configured model.` }
      if (!selection.route) return ''
      return `Worker model configured by the user for this session: ${selection.route.provider}/${selection.route.model}. `
        + 'Use subagent without provider/model arguments for well-scoped implementation, simple coding and verification tasks; its native tool defaults select this worker model at execution time. '
        + 'Keep planning, task decomposition, integration and final review in the parent agent. Check worker changes and test evidence before accepting them. '
        + 'For review needing the parent model and conversation, subagent_fork retains the native parent-model behavior. '
        + 'Explicit provider/model arguments on subagent remain subject to the native session allowlist; this plugin does not expand that allowlist. '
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
    const settings = current()
    let selection = null, configurationError = null
    try { selection = resolveDefault(settings, id) } catch (error) { configurationError = error.message }
    let policy = null
    if (target) {
      const events = target.session.snapshotEvents()
      policy = events.find(event => event.type === 'subagent/model-selection-policy')?.data.allowedModels ?? null
    }
    const installation = target ? mounts.get(target) : undefined
    return {
      sessionId: id,
      callingAgentSessionId: agent?.id ?? null,
      rootSessionId: root?.id ?? null,
      parentRoute: target?.model.current() ?? null,
      selection,
      settings,
      configurationError,
      presetId: target ? (ctx.get('agentPresets')?.composedPreset(target.ctx) ?? target.session.header.agentPreset ?? null) : null,
      nativeToolPresent: target ? !!target.ctx.tools.get('subagent', target) : false,
      nativeSubagentOverride: installation?.ready === true,
      installationError: installation?.error ?? null,
      application: !target ? 'next-open' : installation?.ready ? 'next-subagent-call' : 'unavailable-for-this-preset',
      explicitModelPolicy: policy,
      forkBehavior: 'native-parent-model',
      note: 'Defaults are read at each subagent call. Already running children keep their model. Explicit model overrides use native authorization.',
    }
  }

  async function configure(agent, request, signal) {
    const id = resolveSessionId(agent, request.sessionId)
    if (request.scope === 'session' && id && ctx.agents.get(id)?.session.header.origin === 'subagent') {
      throw new Error('Session worker defaults apply only to root sessions, not subagents.')
    }
    if (request.mode === 'route') await validateCatalogRoute(ctx.llm, checkedRoute(request.provider, request.model), signal)
    updateSettings(current(), request, id)
    signal?.throwIfAborted()
    const editor = ctx.get('configEditor')
    const entry = ctx.fiber.entry
    if (!editor || !entry) throw new Error('Configuration is not editable in this profile.')
    // The editor serializes edits and preserves all fields we do not own.
    await editor.edit(entry, raw => {
      const resolved = snapshotSettings({ ...current(), ...raw })
      const next = updateSettings(resolved, request, id)
      if (request.scope === 'session') return { ...raw, sessionDefaults: next.sessionDefaults }
      if (request.mode === 'parent') return { ...raw, routingEnabled: false }
      return { ...raw, routingEnabled: true, defaultProvider: next.defaultProvider, defaultModel: next.defaultModel }
    })
    return { ok: true, ...status(agent, id) }
  }

  registerStatusRoute(ctx, id => status(null, id))
  registerTeamModelsRoute(ctx)
  ctx.tools.register({
    name: 'cross_model_subagent_status',
    description: 'Read the configured default worker model and actual native subagent override for the current root session (or a supplied sessionId). Distinguishes default routing from explicit-model authorization. Does not change configuration.',
    parameters: { type: 'object', properties: { sessionId: { type: 'string' } }, additionalProperties: false },
    output, isConcurrencySafe: () => true,
    async execute(args, exec) { return status(exec.agent, args.sessionId) },
  })
  ctx.tools.register({
    name: 'cross_model_subagent_configure',
    description: 'Set a global or per-session default worker model. scope=session targets the current root session unless sessionId is supplied. mode=route sets provider/model; parent uses the parent model; inherit removes a session override. Applies to the next native subagent call, including existing sessions. Does not modify the native allowlist or running children. Validate the exact advertised route before saving.',
    parameters: { type: 'object', properties: {
      scope: { type: 'string', enum: ['global', 'session'] },
      mode: { type: 'string', enum: ['route', 'parent', 'inherit'] },
      sessionId: { type: 'string' }, provider: { type: 'string' }, model: { type: 'string' },
    }, required: ['scope', 'mode'], additionalProperties: false },
    output, isConcurrencySafe: () => false,
    async execute(args, exec) {
      try { return await configure(exec.agent, args, exec.signal) }
      catch (error) { return { ok: false, error: error.message ?? String(error) } }
    },
  })
}
