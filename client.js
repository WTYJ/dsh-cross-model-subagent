window.__ModuleLoader__.load({
  id: 'dsh-cross-model-subagent',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useMemo, useRef, useId } = React
    const NS = 'crossModelSubagent'
    const CONFIG = 'cross-model-subagent'
    const BUNDLE_ID = 'dsh-' + CONFIG
    const NATIVE_MODEL_CONFIG = 'subagent-model-selection-settings'
    const NATIVE_SUBAGENT_CONFIG = 'subagent'
    const NATIVE_AUTO_REVIEW_CONFIG = 'auxiliary-model-auto-review'
    const NATIVE_AUXILIARY_CONFIG = 'auxiliary-model'
    const NATIVE_AGENT_TEAM_CONFIG = 'agent-team'
    // Scoped class prefix: every selector below is nested under this id so nothing leaks to the DSH shell.
    const ROOT = 'cms-panel'

    // Pure data helpers; the dedicated tests evaluate only this block, without React or DOM.
    // BEGIN PURE HELPERS
    const routeKey = (route) => JSON.stringify([route.provider || '', route.model || ''])
    function routeFromKey(key) {
      const [provider, model] = JSON.parse(key)
      return { provider, model }
    }
    function sessionRows(snapshot) {
      if (!snapshot || !snapshot.ids || !snapshot.byId) return []
      const projections = snapshot.projectionsBySession || {}
      return snapshot.ids.map(id => snapshot.byId[id])
        .filter(row => row && row.origin !== 'subagent' && typeof row.id === 'string')
        .map(row => {
          const values = projections[row.id]?.values
          return {
            id: row.id,
            title: row.displayTitle || row.title || row.id,
            current: (row.retainedBy && row.retainedBy.mainView || 0) > 0,
            teamEnabled: typeof values?.agentTeam?.enabled === 'boolean' ? values.agentTeam.enabled : null,
            hasModelRequest: values?.modelSelection ? values.modelSelection.lastUsed !== null : null,
          }
        })
    }
    function defaultValue(value) {
      const route = value?.defaultModel
      const hasRoute = typeof route?.provider === 'string' && route.provider.length > 0
        && typeof route?.model === 'string' && route.model.length > 0
      return hasRoute
        ? { routingEnabled: true, defaultProvider: route.provider, defaultModel: route.model }
        : { routingEnabled: false, defaultProvider: '', defaultModel: '' }
    }
    function allowlistValue(value) {
      const routes = Array.isArray(value?.allowedModels)
        ? value.allowedModels
          .filter(item => typeof item?.provider === 'string' && item.provider && typeof item?.model === 'string' && item.model)
          .map(item => ({ provider: item.provider, model: item.model }))
        : []
      return { enabled: value?.enabled === true, allowedModels: routes }
    }
    function toggleAllowedRoute(routes, route) {
      const target = routeKey(route)
      const list = Array.isArray(routes) ? routes : []
      if (list.some(item => routeKey(item) === target)) {
        return list.filter(item => routeKey(item) !== target)
      }
      return list.concat([{ provider: route.provider, model: route.model }])
    }
    function allowlistOps(before, after) {
      const ops = []
      if (before.enabled !== after.enabled) ops.push({ op: 'set', path: ['enabled'], value: after.enabled })
      if (JSON.stringify(before.allowedModels) !== JSON.stringify(after.allowedModels)) {
        ops.push({
          op: 'set',
          path: ['allowedModels'],
          value: after.allowedModels.map(route => ({ provider: route.provider, model: route.model })),
        })
      }
      return ops
    }
    function limitsValue(value) {
      return {
        maxDepth: value?.maxDepth === undefined ? '1' : String(value.maxDepth),
        maxActiveSubagents: value?.maxActiveSubagents === undefined ? '8' : String(value.maxActiveSubagents),
      }
    }
    function parseLimit(text, min) {
      const trimmed = typeof text === 'string' ? text.trim() : ''
      if (!/^\d+$/.test(trimmed)) return null
      const number = Number(trimmed)
      return Number.isSafeInteger(number) && number >= min ? number : null
    }
    function limitsOps(before, after) {
      const ops = []
      if (before.maxDepth !== after.maxDepth) {
        const parsed = parseLimit(after.maxDepth, 0)
        if (parsed === null) return null
        ops.push({ op: 'set', path: ['maxDepth'], value: parsed })
      }
      if (before.maxActiveSubagents !== after.maxActiveSubagents) {
        const parsed = parseLimit(after.maxActiveSubagents, 1)
        if (parsed === null) return null
        ops.push({ op: 'set', path: ['maxActiveSubagents'], value: parsed })
      }
      return ops
    }
    function beginEdit(previous, value, revision, next) {
      const baseline = previous ? previous.baseline : value
      if (JSON.stringify(next) === JSON.stringify(baseline)) return null
      return { baseline, revision: previous ? previous.revision : revision, value: next }
    }
    const isDirty = (edit) => !!edit && JSON.stringify(edit.value) !== JSON.stringify(edit.baseline)
    function rebaseDraft(edit, current, revision) {
      return beginEdit(null, current, revision, edit.value)
    }
    function draftOverlaps(edit, current) {
      return JSON.stringify(edit.baseline) !== JSON.stringify(current)
        && JSON.stringify(edit.value) !== JSON.stringify(current)
    }
    function globalOps(before, after) {
      if (before.routingEnabled === after.routingEnabled
        && before.defaultProvider === after.defaultProvider
        && before.defaultModel === after.defaultModel) return []
      if (!after.routingEnabled) return before.routingEnabled ? [{ op: 'unset', path: ['defaultModel'] }] : []
      return [{ op: 'set', path: ['defaultModel'], value: { provider: after.defaultProvider, model: after.defaultModel } }]
    }
    function defaultReasoningValue(value) {
      return typeof value?.defaultReasoningEffort === 'string' ? value.defaultReasoningEffort.trim() : ''
    }
    function nativeAutoReviewValue(value) {
      const raw = value?.model
      const effort = typeof value?.reasoningEffort === 'string' ? value.reasoningEffort.trim() : ''
      if (raw && typeof raw === 'object'
        && typeof raw.provider === 'string' && raw.provider.trim()
        && typeof raw.model === 'string' && raw.model.trim()) {
        return { mode: 'custom', provider: raw.provider.trim(), model: raw.model.trim(), reasoningEffort: effort }
      }
      if (raw === 'auxiliary') {
        return { mode: 'auxiliary', provider: '', model: '', reasoningEffort: effort }
      }
      return { mode: 'primary', provider: '', model: '', reasoningEffort: effort }
    }
    function sharedAuxiliaryValue(value) {
      const raw = value?.model
      const effort = typeof value?.reasoningEffort === 'string' ? value.reasoningEffort.trim() : ''
      if (raw && typeof raw === 'object'
        && typeof raw.provider === 'string' && raw.provider.trim()
        && typeof raw.model === 'string' && raw.model.trim()) {
        return { mode: 'custom', route: { provider: raw.provider.trim(), model: raw.model.trim() }, reasoningEffort: effort }
      }
      return { mode: 'automatic', route: null, reasoningEffort: effort }
    }
    function nativeAuxiliaryValue(value) {
      const shared = sharedAuxiliaryValue(value)
      return shared.mode === 'custom' && shared.route
        ? { mode: 'custom', provider: shared.route.provider, model: shared.route.model, reasoningEffort: shared.reasoningEffort }
        : { mode: 'automatic', provider: '', model: '', reasoningEffort: shared.reasoningEffort }
    }
    function nativeAuxiliaryOps(before, after) {
      const ops = []
      const modelChanged = before.mode !== after.mode
        || (after.mode === 'custom' && (before.provider !== after.provider || before.model !== after.model))
      if (modelChanged) {
        const value = after.mode === 'custom'
          ? { provider: after.provider, model: after.model }
          : 'automatic'
        ops.push({ op: 'set', path: ['model'], value })
      }
      const beforeEffort = before.reasoningEffort || ''
      const afterEffort = after.reasoningEffort || ''
      if (beforeEffort !== afterEffort) {
        // DSH's `auxiliary-model` schema requires `reasoningEffort` to have min length 1.
        ops.push(afterEffort
          ? { op: 'set', path: ['reasoningEffort'], value: afterEffort }
          : { op: 'unset', path: ['reasoningEffort'] })
      }
      return ops
    }
    function resolveAuxiliaryPreviewRoute(review, shared, catalog, sessionRoute) {
      if (review?.mode === 'custom') {
        return review.provider && review.model ? { provider: review.provider, model: review.model } : null
      }
      if (review?.mode === 'auxiliary') {
        if (shared?.mode === 'custom' && shared.route) return shared.route
        const auto = catalog?.auxiliaryAutomatic
        if (auto && typeof auto === 'object' && auto.provider && auto.model) return auto
        return sessionRoute || null
      }
      return sessionRoute || null
    }
    function nativeAutoReviewOps(before, after) {
      const ops = []
      const modelChanged = before.mode !== after.mode
        || (after.mode === 'custom' && (before.provider !== after.provider || before.model !== after.model))
      if (modelChanged) {
        const value = after.mode === 'custom'
          ? { provider: after.provider, model: after.model }
          : after.mode
        ops.push({ op: 'set', path: ['model'], value })
      }
      const beforeEffort = before.reasoningEffort || ''
      const afterEffort = after.reasoningEffort || ''
      if (beforeEffort !== afterEffort) {
        // DSH's `auxiliary-model-auto-review` schema requires `reasoningEffort` to have min length 1.
        ops.push(afterEffort
          ? { op: 'set', path: ['reasoningEffort'], value: afterEffort }
          : { op: 'unset', path: ['reasoningEffort'] })
      }
      return ops
    }
    function autoReviewFallbackValue(value) {
      return value?.autoReviewFallback !== false
    }
    function agentTeamDefaultValue(value) {
      return value?.defaultEnabled === true
    }
    const EFFORT_ORDER = ['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
    function catalogModelOf(catalog, route) {
      if (!route?.provider || !route?.model || !Array.isArray(catalog?.groups)) return null
      const group = catalog.groups.find(g => g.id === route.provider)
      if (!group || !Array.isArray(group.models)) return null
      return group.models.find(m => m.id === route.model) || null
    }
    function reasoningChoicesFor(catalog, route) {
      if (route?.provider && route?.model) {
        const model = catalogModelOf(catalog, route)
        if (model) {
          const efforts = Array.isArray(model.reasoning?.efforts) ? model.reasoning.efforts : []
          return {
            knownModel: true,
            supported: efforts.length > 0,
            efforts,
            defaultEffort: typeof model.reasoning?.defaultEffort === 'string' ? model.reasoning.defaultEffort : '',
          }
        }
      }
      const map = new Map()
      for (const group of catalog?.groups || []) {
        for (const model of group.models || []) {
          for (const effort of model.reasoning?.efforts || []) {
            if (effort?.id && !map.has(effort.id)) map.set(effort.id, effort)
          }
        }
      }
      const efforts = [...map.values()].sort((a, b) => {
        const ia = EFFORT_ORDER.indexOf(a.id)
        const ib = EFFORT_ORDER.indexOf(b.id)
        if (ia !== -1 && ib !== -1) return ia - ib
        if (ia !== -1) return -1
        if (ib !== -1) return 1
        return a.id.localeCompare(b.id)
      })
      return { knownModel: false, supported: efforts.length > 0, efforts, defaultEffort: '' }
    }
    function effortOptionLabel(effort) {
      if (!effort) return ''
      return effort.name && effort.name !== effort.id ? effort.name + ' (' + effort.id + ')' : effort.id
    }
    function compatibleEffort(catalog, route, currentEffort) {
      if (!currentEffort) return ''
      const info = reasoningChoicesFor(catalog, route)
      if (!info.knownModel) return currentEffort
      return info.supported && info.efforts.some(item => item.id === currentEffort) ? currentEffort : ''
    }
    function autoReviewSelectValue(review) {
      if (review.mode === 'auxiliary') return '__auxiliary__'
      if (review.mode === 'custom' && review.provider && review.model) {
        return routeKey({ provider: review.provider, model: review.model })
      }
      return ''
    }
    function autoReviewFromSelectValue(raw) {
      if (!raw) return { mode: 'primary', provider: '', model: '' }
      if (raw === '__auxiliary__') return { mode: 'auxiliary', provider: '', model: '' }
      const route = routeFromKey(raw)
      if (!route.provider || !route.model) return null
      return { mode: 'custom', provider: route.provider, model: route.model }
    }
    const acceptedWrite = (result) => result === true
    function routeLabel(route) {
      return route?.provider && route?.model ? route.provider + ' / ' + route.model : ''
    }
    function shortModelName(route) {
      if (!route || typeof route.model !== 'string' || !route.model) return ''
      const parts = route.model.split('/').filter(Boolean)
      return parts.length ? parts[parts.length - 1] : route.model
    }
    function disambiguatedModelLabel(route, allRoutes) {
      const short = shortModelName(route)
      if (!short) return ''
      const sameShort = []
      const seenKeys = new Set()
      for (const item of allRoutes || []) {
        if (!item?.provider || !item?.model) continue
        const key = routeKey(item)
        if (seenKeys.has(key)) continue
        seenKeys.add(key)
        if (shortModelName(item) === short) sameShort.push(item)
      }
      if (sameShort.length <= 1) return short
      const sameModel = sameShort.filter(item => item.model === route.model)
      if (sameModel.length <= 1) return route.model
      return route.provider ? route.provider + '/' + route.model : route.model
    }
    function quickChipSummary(nativeValue, teamEnabled) {
      const def = defaultValue(nativeValue || {})
      const configured = def.routingEnabled
      const route = configured ? { provider: def.defaultProvider, model: def.defaultModel } : null
      return {
        configured,
        shortModel: route ? shortModelName(route) : '',
        fullRoute: route ? route.provider + '/' + route.model : '',
        teamEnabled: teamEnabled === true,
      }
    }
    function shouldAutoEnableTeam(nextKey, teamEnabled, canToggleTeam) {
      return typeof nextKey === 'string' && nextKey.length > 0 && teamEnabled !== true && canToggleTeam === true
    }
    function popoverPosition(rect, viewport, width = 288, height = 340) {
      const margin = 12
      const vw = Math.max(240, viewport?.width || 1024)
      const vh = Math.max(240, viewport?.height || 768)
      const safeWidth = Math.min(width, vw - margin * 2)
      const desiredRight = vw - (rect?.right ?? vw - margin)
      const right = Math.max(margin, Math.min(desiredRight, vw - safeWidth - margin))
      const top = rect?.top ?? vh - 56
      const bottom = Math.max(margin, vh - top + 8)
      const maxHeight = Math.max(180, Math.min(640, top - margin * 2))
      const safeHeight = Math.min(height, maxHeight)
      return { width: safeWidth, height: safeHeight, right, bottom, maxHeight }
    }
    function clampNoticePosition(pos, size, viewport) {
      const margin = 12
      const vw = Math.max(240, viewport?.width || 1024)
      const vh = Math.max(200, viewport?.height || 768)
      const w = Math.min(size?.width || 340, vw - margin * 2)
      const h = Math.min(size?.height || 180, vh - margin * 2)
      const left = Math.max(margin, Math.min(pos.left, vw - w - margin))
      const top = Math.max(margin, Math.min(pos.top, vh - h - margin))
      return { left: Math.round(left), top: Math.round(top) }
    }
    function formatTokensCompact(value) {
      const n = typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
      if (n < 1000) return String(Math.round(n))
      const scale = v => v >= 100 ? String(Math.round(v)) : String(Math.round(v * 10) / 10)
      if (n < 1000000) return scale(n / 1000) + 'k'
      return scale(n / 1000000) + 'M'
    }
    function formatDurationCompact(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 500) return ''
      const totalSeconds = Math.floor(ms / 1000)
      const hours = Math.floor(totalSeconds / 3600)
      const minutes = Math.floor((totalSeconds % 3600) / 60)
      const seconds = totalSeconds % 60
      if (hours > 0) return hours + 'h ' + minutes + 'm'
      if (minutes > 0) return minutes + 'm ' + seconds + 's'
      return seconds + 's'
    }
    function sameRouteIdentity(left, right) {
      return !!(left && right && left.provider === right.provider && left.model === right.model)
    }
    function isOwnBundleSubject(subject, bundleId) {
      return subject?.kind === 'bundle' && subject?.pkg?.name === bundleId
    }
    function teamMemberLookupIds(ids, known, refreshKey, lastRefresh) {
      return ids.filter(id => !known.has(id) || (refreshKey > 0 && lastRefresh.get(id) !== refreshKey))
    }
    function teamMemberBatch(ids, data, known) {
      if (!data?.ok) return { confirmed: [], waiting: [], failed: ids }
      const requested = new Set(ids)
      const confirmed = []
      const failed = []
      for (const member of data.members ?? []) {
        if (!requested.has(member.id)) continue
        if (member.failed) failed.push(member.id)
        else if (routeLabel(member.route)) confirmed.push(member)
        else continue
        requested.delete(member.id)
      }
      return { confirmed, waiting: [...requested].filter(id => !known.has(id)), failed }
    }
    function observeTeam(previous, enabled, catalog, now = Date.now()) {
      if (typeof enabled !== 'boolean' || !Array.isArray(catalog)) return previous
      if (!enabled) return { seen: new Set(catalog.map(row => row.id)), announced: false, members: [] }
      if (!previous) {
        // Ignore old historical members when opening an existing conversation, but still
        // announce brand-new live members spawned right as a fresh conversation mounted.
        const recent = catalog.filter(row => typeof row?.createdAt === 'number' && now - row.createdAt >= 0 && now - row.createdAt <= 15000)
        return { seen: new Set(catalog.map(row => row.id)), announced: recent.length > 0, members: recent }
      }
      const added = catalog.filter(row => !previous.seen.has(row.id))
      if (added.length === 0) return previous
      return { seen: new Set([...previous.seen, ...added.map(row => row.id)]), announced: true,
        members: [...previous.members, ...added] }
    }
    function teamNotifications() {
      const observers = new Map()
      const listeners = new Set()
      let current = null
      function publish(value) {
        current = value
        for (const notify of listeners) notify()
      }
      return {
        getSnapshot: () => current,
        subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
        open(notice) { if (notice) publish(notice) },
        dismiss(id) { if (current && (id === undefined || current.sessionId === id)) publish(null) },
        unobserve(id) { observers.delete(id); this.dismiss(id) },
        observe(sessionId, enabled, catalog, now = Date.now()) {
          const previous = observers.get(sessionId)
          const next = observeTeam(previous, enabled, catalog, now)
          if (!next || next === previous) return
          observers.set(sessionId, next)
          if (!enabled) this.dismiss(sessionId)
          else if (next.announced) {
            publish({ sessionId, members: next.members })
          }
        },
      }
    }
    // END PURE HELPERS

    const dict = {
      zh: {
        panelTitle: '模型分工', panelIcon: '模型分工', backToSession: '返回会话',
        intro: '集中管理 DSH 原生子智能体模型、共享辅助模型与自动审查、递归与并行限制以及团队协作设置；改动与 DSH 官方界面双向实时同步。',
        workerSettings: '子智能体模型',
        globalTitle: '默认子智能体模型', globalHint: '与「插件 → 子智能体」共用配置，对所有会话的下一次普通委派即时生效。',
        enable: '指定全局默认执行模型', off: '关闭时沿用父级模型。', model: '默认执行模型',
        parent: '沿用父级模型', effective: '当前生效：',
        nativeUnavailable: 'Host 未提供原生子智能体模型设置，无法编辑。',
        allowlistTitle: '智能体自主选模', allowlistHint: '开启后，主代理调用 subagent 时可从白名单中指定 provider / model / 推理强度。',
        allowlistToggle: '允许智能体为子智能体选择模型', allowlistOff: '关闭时仅使用默认或父级模型（已勾选白名单会保留）。',
        allowlistLegend: '允许智能体选择的模型', allowlistRequired: '开启自主选模时，请至少勾选一个模型。',
        allowlistUnavailableGroup: '已保存但当前不可用',
        limitsSectionTitle: '子智能体限制', limitsTitle: '递归深度与并行上限',
        limitsHint: '与「插件 → 子智能体 → 限制」共用配置，保存后即时生效。',
        limitsUnavailable: 'Host 未提供原生子智能体限制设置，无法编辑。',
        maxDepthLabel: '最大递归深度', maxDepthHint: '0 禁用子智能体；1 仅主智能体可创建。',
        maxDepthInvalid: '请输入 ≥ 0 的整数。',
        maxActiveLabel: '子智能体并行上限', maxActiveHint: '同一主智能体下所有层级同时活跃的子智能体总数上限。',
        maxActiveInvalid: '请输入 ≥ 1 的整数。',
        resetDefault: '恢复默认',
        teamNoticeMain: '主代理', teamNoticeTitle: '团队协作已开始', teamNoticeSettings: '打开设置', teamNoticeClose: '临时关闭提示', teamNoticeMute: '不再弹出', teamNoticeToggle: '团队协作开始时弹出模型提示',
        teamNoticePreference: '团队协作弹窗', teamNoticePreferenceHint: '关闭后可在这里重新开启，也可随时点击预览成员模型浮窗。', teamNoticeList: '团队成员模型',
        teamNoticePreview: '预览成员浮窗', teamNoticeOpenFloat: '打开成员模型浮窗', teamNoticePreviewTag: '预览', teamNoticePreviewChild: '默认子代理', teamNoticePreviewNoSub: '未指定（沿用主模型）',
        teamNoticeWaiting: '等待模型确认…', teamNoticeUnavailable: '未能读取模型', teamNoticeActions: '可前往模型分工设置。', teamNoticeNavError: '暂时无法打开模型分工设置。',
        teamNoticeRefresh: '刷新模型', teamNoticeRefreshing: '正在刷新模型…', teamNoticeRefreshFailed: '部分模型信息暂时无法读取，请点击刷新重试。',
        teamNoticeDragHint: '按住标题栏拖动调整位置，双击恢复默认位置',
        quickChipPrefix: '子代理：', quickChipTeamPrefix: '团队 · ', quickChipParent: '沿用父模型', quickChipTooltip: '模型分工快捷面板',
        quickChipTeamOn: '团队协作已开启', quickChipTeamOff: '团队协作未开启',
        quickOpenAll: '全部设置', quickRefreshCatalog: '刷新模型列表',
        quickDefaultModel: '默认子智能体模型', quickDefaultParentOption: '沿用父级模型',
        quickAutoReviewModel: '自动审查模型', quickAutoReviewPrimary: '沿用当前会话主模型', quickAutoReviewAuxiliary: '使用共享辅助模型',
        quickReasoningEffort: '思考强度', quickAutoReviewFallback: '审查异常回退主模型',
        reasoningEffortLabel: '默认思考强度',
        reasoningEffortModelDefault: '跟随模型默认',
        reasoningEffortModelDefaultNamed: '跟随模型默认（{effort}）',
        reasoningEffortInheritParent: '沿用父级思考强度（默认）',
        reasoningEffortParentHint: '对新建普通子代理生效；若子代理模型不支持该档位则自动回退默认。',
        reasoningEffortUnsupported: '当前所选模型不支持单独调节思考强度。',
        reasoningEffortIncompatible: '当前模型不支持「{effort}」档位，运行时将自动回退至模型默认。',
        reasoningEffortIncompatibleShort: '不支持（将回退默认）',
        reasoningEffortActive: '思考：{effort}',
        auxiliarySectionTitle: '辅助模型与自动审查',
        auxiliaryCardTitle: '共享辅助模型',
        auxiliaryCardHint: '全局配置，保存后对所有会话即时生效；直接读写 DSH 原生配置（auxiliary-model），与「设置 → 模型 → 辅助模型」双向同步，不影响主对话模型。',
        auxiliaryUsageNote: '全局生效范围：修改一次即同步作用于所有会话的「会话标题生成、消息/思维链翻译、时间线报告」及接入的第三方后台任务，以及下方选择了「共享辅助模型」的自动审查。「自动选择」会优先尝试 DeepSeek 账号或官方 API 的 Flash，不可用时回退主模型；若习惯全部走自定义渠道，可在此固定指定轻量模型。',
        auxiliaryUnavailable: 'Host 未提供原生共享辅助模型配置（auxiliary-model），无法编辑。',
        auxiliaryModeLabel: '共享辅助策略',
        auxiliaryModeAutomatic: '自动选择（官方默认）',
        auxiliaryModeCustom: '指定固定辅助模型',
        auxiliaryCustomModel: '辅助执行模型',
        auxiliaryReasoningLabel: '共享辅助思考强度',
        auxiliaryReasoningHint: '直接保存至 DSH 原生 auxiliary-model；留空时由各后台任务按默认档位执行。',
        auxiliaryAutoPrimary: '当前主模型',
        auxiliaryCustomFallback: '未选择辅助模型（将回退自动选择）',
        autoReviewCardTitle: '自动审查模型',
        autoReviewCardHint: '直接读写 DSH 原生辅助模型配置（auxiliary-model-auto-review），与「设置 → 模型 → 辅助模型」实时同步；同时提供插件级审查异常主模型兜底与用量观测。',
        autoReviewUnavailable: 'Host 未提供原生自动审查辅助模型配置（auxiliary-model-auto-review），无法编辑。',
        autoReviewModeLabel: '审查模型策略',
        autoReviewModePrimary: '当前会话主模型（官方默认）',
        autoReviewModeAuxiliary: '共享辅助模型',
        autoReviewModeCustom: '指定独立审查模型',
        autoReviewCustomModel: '审查执行模型',
        autoReviewReasoningLabel: '审查思考强度',
        autoReviewReasoningHint: '直接保存至 DSH 原生 auxiliary-model-auto-review；留空时跟随模型或共享辅助模型默认档位。',
        autoReviewEffortInheritAuxiliary: '继承共享辅助模型（{effort}）',
        autoReviewFallbackLabel: '审查异常时自动回退主模型',
        autoReviewFallbackHint: '开启后，若原生选定的非主模型审查流出现报错、限流、超时或输出不合规，自动改由当前会话主模型完成审查；关闭则直接报错不回退。',
        autoReviewFallbackOffTag: '不回退主模型',
        autoReviewCustomFallback: '未选择审查模型（将回退至主模型）',
        quickAllowSelection: '允许智能体自主选模', quickAllowNeedModels: '需先在全部设置中勾选可选模型。',
        quickSessionTeam: '本会话团队协作',
        quickSavedWithTeam: '已保存，并已开启本会话团队协作',
        quickLimitsSummary: '最大深度 {depth} · 并行上限 {active}',
        quickPreferenceTitle: '聊天快捷入口', quickPreferenceHint: '在对话输入框右下角显示紧凑的模型分工状态与快捷菜单。',
        quickPreferenceToggle: '在聊天输入框显示模型分工快捷入口',
        quickTabSettings: '快捷设置', quickTabUsage: '会话用量',
        quickGroupModels: '模型路由', quickGroupControls: '协作开关',
        usageSectionTitle: '分工观测', usageCardTitle: '会话模型与用量',
        usageCardHint: '聚合该根会话及所有层级子代理的实际模型、耗时与 Token 分流占比（已排除 fork 继承重复计数）。',
        usageLoading: '正在统计会话分工数据…', usageError: '暂时无法读取该会话的分工统计。',
        usageEmpty: '该会话尚未产生模型请求或子代理委派记录。',
        usageNoChildren: '尚未产生子代理委派，当前消耗均来自主代理。',
        usageMetricTotal: '总 Token', usageMetricEffective: '非缓存 Token', usageMetricEffectiveHint: '输入 + 缓存写 + 输出，不含缓存读',
        usageMetricOffload: '子代理分流', usageMetricChildren: '子代理数',
        usageEffectiveShare: '非缓存分流 {share}%',
        usageByModel: '按模型分布', usageMembers: '成员明细',
        usageRootRole: '主代理', usageSubagentRole: '子代理', usageCrossModel: '跨模型', usageExternal: '外部执行',
        usageReadFailed: '读取失败',
        usageBreakdownTip: '输入 {in} · 缓存读 {read} · 缓存写 {write} · 输出 {out}',
        usageTruncated: '子代理树节点过多，仅统计前 50 个会话。',
        usageAutoReview: '自动审查', usageAutoReviewCalls: '{count} 次', usageAutoReviewFailed: '失败 {count}',
        usageAutoReviewFallback: '回退 {count}',
        usageAutoReviewEffective: '非缓存 {tokens}',
        usageAutoReviewHint: '统计本次运行期间的自动审查调用（DSH 不持久化审查日志），独立于上方主/子代理分流统计。',
        usageColModel: '模型', usageColMember: '成员', usageColCalls: '调用', usageColIssues: '异常',
        usageColDuration: '耗时', usageColUncached: '非缓存', usageColTokens: 'Token', usageColShare: '占比',
        teamsTitle: '团队协作',
        forceTitle: '新会话默认', forceHint: '直接读写 DSH 原生团队默认配置（agent-team.defaultEnabled），与会话模型／推理菜单的团队开关双向同步。', forceLabel: '新建根会话默认启用团队协作',
        teamDefaultUnavailable: 'Host 未提供原生团队协作配置（agent-team），无法编辑新会话默认。',
        sessionTeamTitle: '已有会话开关', sessionTeamHint: '直连 DSH 官方团队协作接口，与会话模型／推理菜单实时同步。',
        target: '目标会话', noSession: '暂无可选会话。请先创建或打开会话，再刷新。', current: '当前会话', sessionLoading: '正在加载会话…',
        sessionTeamState: '当前状态：', sessionTeamOn: '已开启', sessionTeamOff: '未开启', sessionTeamLoading: '正在读取…',
        sessionTeamEnable: '开启团队协作', sessionTeamDisable: '关闭团队协作',
        sessionTeamConfirmDisable: '该会话已有模型请求记录。关闭团队协作会变更团队系统提示词并保留已有共享任务，不会影响自动审查。确认关闭？',
        sessionTeamConfirmAction: '确认关闭',
        sessionTeamUpdated: '已同步该会话的团队协作状态。',
        save: '保存', saving: '保存中…', discard: '撤销', saved: '已保存',
        dirty: '有未保存的修改。',
        refused: 'Host 未接受保存（配置可能已改变或验证失败），草稿已保留。',
        conflict: '配置已在别处更新，可采用最新版本并保留草稿。',
        overlappingConflict: '该设置也在别处被修改，请核对后重新保存或撤销。',
        rebase: '采用最新版本并保留草稿', rebased: '已采用最新版本，请核对后重新保存。',
        refreshAction: '刷新', refresh: '刷新模型、会话和配置', refreshing: '刷新中…', refreshed: '模型、会话和配置已刷新。', refreshFailed: '部分刷新失败，保留上次数据：',
        configLoading: '正在加载配置…', unavailable: 'Host 未提供此插件配置，无法编辑团队协作选项。', readOnly: '当前配置为只读，无法保存。',
        modelsLoading: '正在加载模型目录…', modelsEmpty: '没有可用模型，请检查提供方配置后刷新。',
        stale: '不在当前目录中（已保留）', staleHint: '当前选中的路由不在目录中；请选择可用模型后保存。',
        choose: '请选择一个模型', needModel: '请选择一个当前目录中的模型。', partial: '部分提供方加载失败：',
        error: '操作失败', sessions: '会话', models: '模型', config: '配置',
        copied: '已复制',
        details: '适用范围与说明',
        scopeHint: '本页子智能体模型、共享辅助模型、自动审查模型／思考强度、限制与团队协作默认均直接读写 DSH 0.4 原生配置（subagent-model-selection-settings、subagent、auxiliary-model、auxiliary-model-auto-review、agent-team），会话团队开关直连官方 agentTeams 接口，不包装原生工具，与官方设置双向实时同步。subagent_fork 保持原生父模型与缓存语义。',
        updateTitle: '版本与更新', updateHint: '检查并安装此插件的 GitHub 版本。',
        detailAboutSection: '关于与更新', detailAboutTitle: '关于本插件',
        detailAboutHint: '开源项目信息、包标识与许可证。',
        detailAboutPackage: '包名', detailAboutRepo: '开源仓库', detailAboutLicense: '许可证',
        detailOpenSettings: '打开设置',
        updateCurrentVersion: '当前版本', updateLatestVersion: '最新版本', updateStatus: '状态', updateCheckedAt: '上次检查',
        updateVersionUnknown: '未知', updateVersionPending: '检查中',
        updateCheckingShort: '检查中…', updateCheckFailed: '无法检查更新。',
        updateCheckedNever: '尚未检查',
        updateBadgeReady: '有新版本', updateBadgeUpToDate: '已是最新', updateBadgeAhead: '本地版本更新',
        updateEmptyNote: '仓库尚无提交，推送首个版本后再检查即可。',
        updateBadgeUnknown: '无法比较', updateBadgeEmpty: '尚无提交', updateBadgeError: '检查失败',
        updateNotes: '更新说明：', updateReleaseLink: '更新日志',
        updateAheadNote: '本地版本比 GitHub 发布更新，无需升级。',
        updateUnknownNote: '当前或最新版本不是有效的语义化版本号。',
        updateInstallButton: '安装 v{version}', updateRecheck: '重新检查', updateRetry: '重试',
        updateConfirmQuestion: '确认安装 v{version}？安装后可能需要重启 DSH。',
        updateConfirmInstall: '确认安装', updateCancelConfirm: '取消',
        updateInstalling: '安装中…', updateApplied: '更新已安装并已生效。',
        updateRestartRequired: '更新已安装，需要重启 DSH 加载新版本。',
        updateFailedCancelled: '更新失败或已取消。',
        updateMigrateIntro: '要启用页内更新，请在插件管理器移除旧安装后使用以下命令安装固定提交：',
        updateMigrateAfter: '迁移为 Git 安装后即可在本页一键更新。',
        updateNotInstalled: '未在插件管理器中找到此插件的安装记录，无法页内检查更新。',
        copyCommand: '复制命令', copyFailedManual: '复制失败，请手动复制命令文本。',
        updateNetworkError: '网络错误，无法连接更新接口。', updateHttpError: '更新接口返回错误（HTTP {status}）。',
        updateBadResponse: '更新接口返回了无法解析的响应。',
      },
      en: {
        panelTitle: 'Model delegation', panelIcon: 'Model delegation', backToSession: 'Back to conversation',
        intro: 'Manage DSH’s native Subagent models, shared auxiliary & Auto review models, limits, and Agent Teams settings in one place; every change stays synced with DSH’s built-in UI.',
        workerSettings: 'Subagent models',
        globalTitle: 'Default Subagent model', globalHint: 'Shared with Plugins → Subagent; applies live to the next ordinary delegation in every session.',
        enable: 'Use a global default worker model', off: 'When off, subagents inherit the parent model.', model: 'Default worker model',
        parent: 'Same as parent', effective: 'Active: ',
        nativeUnavailable: 'The Host does not serve native Subagent model settings.',
        allowlistTitle: 'Agent model selection', allowlistHint: 'When enabled, agents can choose an explicit provider, model, and reasoning effort from the models below.',
        allowlistToggle: 'Allow agents to choose models for Subagents', allowlistOff: 'When off, agents use the default or parent model (saved choices are retained).',
        allowlistLegend: 'Models agents may choose', allowlistRequired: 'Select at least one model before saving.',
        allowlistUnavailableGroup: 'Saved but currently unavailable',
        limitsSectionTitle: 'Subagent limits', limitsTitle: 'Depth & parallelism',
        limitsHint: 'Shared with Plugins → Subagent → Limits; applies immediately.',
        limitsUnavailable: 'The Host does not serve native Subagent limit settings.',
        maxDepthLabel: 'Maximum recursion depth', maxDepthHint: '0 disables Subagents; 1 allows only the main agent.',
        maxDepthInvalid: 'Enter a whole number ≥ 0.',
        maxActiveLabel: 'Parallelism limit', maxActiveHint: 'Total live Subagents under one main agent across all recursion levels.',
        maxActiveInvalid: 'Enter a whole number ≥ 1.',
        resetDefault: 'Reset',
        teamNoticeMain: 'Main agent', teamNoticeTitle: 'Agent teamwork started', teamNoticeSettings: 'Open settings', teamNoticeClose: 'Dismiss', teamNoticeMute: 'Don’t show again', teamNoticeToggle: 'Show model notice when teamwork starts',
        teamNoticePreference: 'Team notifications', teamNoticePreferenceHint: 'Re-enable popups here anytime, or open a preview of the member model notice.', teamNoticeList: 'Team member models',
        teamNoticePreview: 'Preview notice', teamNoticeOpenFloat: 'Open member model popup', teamNoticePreviewTag: 'Preview', teamNoticePreviewChild: 'Default subagent', teamNoticePreviewNoSub: 'Unset (inherits main)',
        teamNoticeWaiting: 'Waiting for model…', teamNoticeUnavailable: 'Model unavailable', teamNoticeActions: 'Model delegation settings are available.', teamNoticeNavError: 'Could not open model delegation settings.',
        teamNoticeRefresh: 'Refresh models', teamNoticeRefreshing: 'Refreshing…', teamNoticeRefreshFailed: 'Some model information could not be loaded. Refresh to try again.',
        teamNoticeDragHint: 'Drag header to move, double-click to reset position',
        quickChipPrefix: 'Subagent: ', quickChipTeamPrefix: 'Team · ', quickChipParent: 'Same as parent', quickChipTooltip: 'Model delegation quick menu',
        quickChipTeamOn: 'Agent Teams on', quickChipTeamOff: 'Agent Teams off',
        quickOpenAll: 'All settings', quickRefreshCatalog: 'Refresh model list',
        quickDefaultModel: 'Default Subagent model', quickDefaultParentOption: 'Same as parent',
        quickAutoReviewModel: 'Auto review model', quickAutoReviewPrimary: 'Same as session model', quickAutoReviewAuxiliary: 'Use shared auxiliary model',
        quickReasoningEffort: 'Reasoning', quickAutoReviewFallback: 'Fallback to main on error',
        reasoningEffortLabel: 'Default reasoning effort',
        reasoningEffortModelDefault: 'Model default',
        reasoningEffortModelDefaultNamed: 'Model default ({effort})',
        reasoningEffortInheritParent: 'Inherit parent effort (default)',
        reasoningEffortParentHint: 'Applies to new ordinary subagents; falls back to model default if unsupported.',
        reasoningEffortUnsupported: 'The selected model does not expose configurable reasoning efforts.',
        reasoningEffortIncompatible: 'The selected model does not support “{effort}”; runtime will fall back to the model default.',
        reasoningEffortIncompatibleShort: 'unsupported · falls back',
        reasoningEffortActive: 'Effort: {effort}',
        auxiliarySectionTitle: 'Auxiliary & Auto review',
        auxiliaryCardTitle: 'Shared auxiliary model',
        auxiliaryCardHint: 'Global setting that applies live across all sessions once saved; directly synced with DSH’s native Settings → Models → Auxiliary models (auxiliary-model) without affecting the main conversation model.',
        auxiliaryUsageNote: 'Global scope: one change applies across all sessions to lightweight background tasks (session titles, translation, timeline reports, and plugins declaring auxiliary slots), plus Auto review when set to Shared auxiliary. “Automatic” prefers DeepSeek account/API Flash and falls back to the primary model; pick a fixed model if you prefer routing all background tasks through a custom provider.',
        auxiliaryUnavailable: 'The Host does not serve native shared auxiliary model settings (auxiliary-model).',
        auxiliaryModeLabel: 'Shared auxiliary strategy',
        auxiliaryModeAutomatic: 'Automatic (official default)',
        auxiliaryModeCustom: 'Use a fixed auxiliary model',
        auxiliaryCustomModel: 'Auxiliary model',
        auxiliaryReasoningLabel: 'Shared auxiliary reasoning',
        auxiliaryReasoningHint: 'Saved directly to DSH’s native auxiliary-model; leave default so each task uses its own default effort.',
        auxiliaryAutoPrimary: 'Primary model',
        auxiliaryCustomFallback: 'No auxiliary model chosen (falls back to automatic)',
        autoReviewCardTitle: 'Auto review model',
        autoReviewCardHint: 'Directly reads and writes DSH’s native auxiliary model setting (auxiliary-model-auto-review), synced live with Settings → Models → Auxiliary models, plus plugin-level main-model fallback and usage tracking.',
        autoReviewUnavailable: 'The Host does not serve native Auto review auxiliary settings (auxiliary-model-auto-review).',
        autoReviewModeLabel: 'Review model strategy',
        autoReviewModePrimary: 'Same as session model (official default)',
        autoReviewModeAuxiliary: 'Shared auxiliary model',
        autoReviewModeCustom: 'Use a dedicated review model',
        autoReviewCustomModel: 'Review model',
        autoReviewReasoningLabel: 'Review reasoning effort',
        autoReviewReasoningHint: 'Saved directly to DSH’s native auxiliary-model-auto-review; leave default to inherit the model or shared auxiliary setting.',
        autoReviewEffortInheritAuxiliary: 'Inherit shared auxiliary ({effort})',
        autoReviewFallbackLabel: 'Fall back to main model on review failure',
        autoReviewFallbackHint: 'When on, automatically falls back to the session’s primary model if a non-primary review stream errors, times out, or emits invalid JSON; when off, failures are not retried on the primary model.',
        autoReviewFallbackOffTag: 'No main fallback',
        autoReviewCustomFallback: 'No review model chosen (falls back to primary)',
        quickAllowSelection: 'Allow agent model selection', quickAllowNeedModels: 'Choose allowed models in All settings first.',
        quickSessionTeam: 'Session Agent Teams',
        quickSavedWithTeam: 'Saved and enabled Agent Teams for this session',
        quickLimitsSummary: 'Max depth {depth} · Parallel {active}',
        quickPreferenceTitle: 'Chat shortcut', quickPreferenceHint: 'Show a compact delegation status chip and quick menu in the chat input bar.',
        quickPreferenceToggle: 'Show Model delegation shortcut in chat input',
        quickTabSettings: 'Quick settings', quickTabUsage: 'Session usage',
        quickGroupModels: 'Model routing', quickGroupControls: 'Collaboration',
        usageSectionTitle: 'Observatory', usageCardTitle: 'Session models & usage',
        usageCardHint: 'Aggregates actual models, duration, and token offload share across the root session and all subagent levels (excluding inherited fork prefixes).',
        usageLoading: 'Loading delegation stats…', usageError: 'Could not load delegation stats for this session.',
        usageEmpty: 'No model requests or subagent delegations recorded in this session yet.',
        usageNoChildren: 'No subagent delegations yet; all usage so far is from the main agent.',
        usageMetricTotal: 'Total tokens', usageMetricEffective: 'Uncached tokens', usageMetricEffectiveHint: 'Input + cache write + output, excl. cache read',
        usageMetricOffload: 'Subagent offload', usageMetricChildren: 'Subagents',
        usageEffectiveShare: 'Uncached share {share}%',
        usageByModel: 'By model', usageMembers: 'Members',
        usageRootRole: 'Main agent', usageSubagentRole: 'Subagents', usageCrossModel: 'Cross-model', usageExternal: 'External',
        usageReadFailed: 'Read failed',
        usageBreakdownTip: 'Input {in} · Cache read {read} · Cache write {write} · Output {out}',
        usageTruncated: 'Subagent tree truncated to the first 50 sessions.',
        usageAutoReview: 'Auto review', usageAutoReviewCalls: '{count} calls', usageAutoReviewFailed: '{count} failed',
        usageAutoReviewFallback: '{count} fallback',
        usageAutoReviewEffective: 'Uncached {tokens}',
        usageAutoReviewHint: 'Tracks in-memory Auto review calls during this run (not persisted by DSH), separate from main/subagent offload above.',
        usageColModel: 'Model', usageColMember: 'Member', usageColCalls: 'Calls', usageColIssues: 'Issues',
        usageColDuration: 'Duration', usageColUncached: 'Uncached', usageColTokens: 'Tokens', usageColShare: 'Share',
        teamsTitle: 'Agent Teams',
        forceTitle: 'New sessions', forceHint: 'Directly reads and writes DSH’s native Agent Teams default (agent-team.defaultEnabled), staying synced with the session model menu.', forceLabel: 'Enable teamwork by default for new root sessions',
        teamDefaultUnavailable: 'The Host does not serve native Agent Teams settings (agent-team).',
        sessionTeamTitle: 'Existing sessions', sessionTeamHint: 'Calls DSH’s official Agent Teams API directly, staying in sync with the conversation model menu.',
        target: 'Target session', noSession: 'No sessions available. Create or open a session, then refresh.', current: 'Current', sessionLoading: 'Loading sessions…',
        sessionTeamState: 'Status: ', sessionTeamOn: 'Enabled', sessionTeamOff: 'Disabled', sessionTeamLoading: 'Checking…',
        sessionTeamEnable: 'Enable Agent Teams', sessionTeamDisable: 'Disable Agent Teams',
        sessionTeamConfirmDisable: 'This session already has model requests. Disabling Agent Teams updates team prompt instructions and keeps existing shared tasks, without affecting Auto review. Disable anyway?',
        sessionTeamConfirmAction: 'Confirm disable',
        sessionTeamUpdated: 'Session Agent Teams state synced.',
        save: 'Save', saving: 'Saving…', discard: 'Discard', saved: 'Saved',
        dirty: 'Unsaved changes.',
        refused: 'The Host refused the save (configuration changed or validation failed). Draft retained.',
        conflict: 'Configuration changed elsewhere. Adopt the latest revision to keep your draft.',
        overlappingConflict: 'This setting also changed elsewhere. Review and save again or discard.',
        rebase: 'Adopt latest revision', rebased: 'Latest revision adopted. Review before saving.',
        refreshAction: 'Refresh', refresh: 'Refresh models, sessions and configuration', refreshing: 'Refreshing…', refreshed: 'Models, sessions and configuration refreshed.', refreshFailed: 'Some refreshes failed; last available data retained: ',
        configLoading: 'Loading configuration…', unavailable: 'The Host does not serve this plugin configuration.', readOnly: 'Configuration is read-only; saving is disabled.',
        modelsLoading: 'Loading model catalog…', modelsEmpty: 'No models available. Check provider configuration, then refresh.',
        stale: 'Not in catalog (retained)', staleHint: 'The selected route is absent from the catalog; select an available model to save.',
        choose: 'Choose one model', needModel: 'Choose one model from the current catalog.', partial: 'Some providers failed to load: ',
        error: 'Operation failed', sessions: 'Sessions', models: 'Models', config: 'Configuration',
        copied: 'Copied',
        details: 'Scope & notes',
        scopeHint: 'Subagent models, shared auxiliary model, Auto review model/effort, limits, and Agent Teams defaults directly read and write DSH 0.4’s official namespaces (subagent-model-selection-settings, subagent, auxiliary-model, auxiliary-model-auto-review, and agent-team), staying synced live with DSH’s built-in UI without wrapping native tools. subagent_fork retains native parent-model and cache behavior.',
        updateTitle: 'Version & updates', updateHint: 'Check for and install this plugin’s GitHub releases.',
        detailAboutSection: 'About & updates', detailAboutTitle: 'About this plugin',
        detailAboutHint: 'Open-source repository, package identity, and license.',
        detailAboutPackage: 'Package', detailAboutRepo: 'Repository', detailAboutLicense: 'License',
        detailOpenSettings: 'Open settings',
        updateCurrentVersion: 'Current', updateLatestVersion: 'Latest', updateStatus: 'Status', updateCheckedAt: 'Checked',
        updateVersionUnknown: 'Unknown', updateVersionPending: 'Checking',
        updateCheckingShort: 'Checking…', updateCheckFailed: 'Could not check for updates.',
        updateCheckedNever: 'Not checked',
        updateBadgeReady: 'Update available', updateBadgeUpToDate: 'Up to date', updateBadgeAhead: 'Local is newer',
        updateEmptyNote: 'No commits published yet. Check again after the first release.',
        updateBadgeUnknown: 'Unknown', updateBadgeEmpty: 'No commits', updateBadgeError: 'Failed',
        updateNotes: 'Release notes: ', updateReleaseLink: 'Release notes',
        updateAheadNote: 'The local version is newer than the published release. No update needed.',
        updateUnknownNote: 'Current or latest version is not a valid semantic version.',
        updateInstallButton: 'Install v{version}', updateRecheck: 'Check again', updateRetry: 'Retry',
        updateConfirmQuestion: 'Install v{version}? DSH may need a restart afterward.',
        updateConfirmInstall: 'Confirm install', updateCancelConfirm: 'Cancel',
        updateInstalling: 'Installing…', updateApplied: 'Update installed and active.',
        updateRestartRequired: 'Update installed; restart DSH to load the new version.',
        updateFailedCancelled: 'Update failed or was cancelled.',
        updateMigrateIntro: 'To enable in-page updates, remove the old copy in the plugin manager, then install the pinned commit below:',
        updateMigrateAfter: 'After migrating to a Git install, come back here for one-click updates.',
        updateNotInstalled: 'No plugin-manager installation found for this copy, so updates cannot be checked here.',
        copyCommand: 'Copy command', copyFailedManual: 'Copy failed. Select and copy the command manually.',
        updateNetworkError: 'Network error: could not reach the update endpoint.', updateHttpError: 'Update endpoint error (HTTP {status}).',
        updateBadResponse: 'Unreadable response from the update endpoint.',
      },
    }
    // Verified theme tokens matching DSH 0.3.0-rc.1 official Settings & Primitives CSS.
    const C = {
      text: 'var(--dsw-alias-label-primary)',
      secondary: 'var(--dsw-alias-label-secondary)',
      muted: 'var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary))',
      border: 'var(--dsw-alias-border-l3)',
      borderSoft: 'var(--dsw-alias-border-l2)',
      borderControl: 'var(--dsw-alias-border-l4, var(--dsw-alias-border-l3))',
      surface: 'var(--dsw-alias-bg-layer-1)',
      surfaceAlt: 'var(--dsw-alias-bg-layer-2)',
      controlBg: 'var(--dsw-alias-bg-layer-3, var(--dsw-alias-bg-layer-2))',
      hoverBg: 'var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-4, var(--dsw-alias-bg-layer-2)))',
      rowHover: 'var(--dsw-alias-bg-layer-4, var(--dsw-alias-bg-layer-2))',
      primary: 'var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary))',
      primaryHover: 'var(--dsw-alias-button-primary-hover, var(--dsw-alias-brand-primary))',
      brand: 'var(--dsw-alias-brand-primary)',
      accent: 'var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary))',
      accentSoft: 'var(--dsw-alias-state-business-tertiary, color-mix(in srgb, var(--dsw-alias-state-business-primary) 16%, transparent))',
      violet: 'var(--dsw-alias-state-done-primary, var(--dsw-alias-chart-tools, #8b5cf6))',
      chartBlue: 'var(--dsw-alias-chart-messages, var(--dsw-alias-state-business-primary))',
      onPrimary: 'var(--dsw-alias-label-primary-foreground, var(--dsw-alias-label-primary-inverted))',
      onColor: 'var(--dsw-alias-label-on-color, #fff)',
      switchThumb: 'var(--dsw-alias-switch-thumb, var(--dsw-alias-label-on-color, #fff))',
      error: 'var(--dsw-alias-state-error-primary)',
      ok: 'var(--dsw-alias-state-success-primary)',
      okSoft: 'var(--dsw-alias-state-success-tertiary, color-mix(in srgb, var(--dsw-alias-state-success-primary) 16%, transparent))',
      warn: 'var(--dsw-alias-state-warn-primary)',
      warnSoft: 'var(--dsw-alias-state-warn-tertiary, color-mix(in srgb, var(--dsw-alias-state-warn-primary) 16%, transparent))',
      focus: 'var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)))',
      radiusSm: 'var(--dsw-radius-sm, 6px)',
      radiusMd: 'var(--dsw-radius-md, 8px)',
      radiusLg: 'var(--dsw-radius-lg, 12px)',
    }
    const MODEL_COLORS = [C.accent, C.violet, C.ok, C.warn, C.chartBlue]
    function buildModelColorMap(data) {
      const map = new Map()
      const assign = route => {
        if (!route?.provider || !route?.model) return
        const key = routeKey(route)
        if (!map.has(key)) map.set(key, MODEL_COLORS[map.size % MODEL_COLORS.length])
      }
      for (const item of data?.byModel || []) assign(item)
      assign(data?.root?.route)
      for (const child of data?.children || []) assign(child.route)
      for (const item of data?.autoReview?.byModel || []) assign(item)
      return map
    }
    function modelTagStyle(color) {
      if (!color) return undefined
      return {
        color,
        borderColor: 'color-mix(in srgb, ' + color + ' 45%, transparent)',
        backgroundColor: 'color-mix(in srgb, ' + color + ' 12%, ' + C.surface + ')',
      }
    }
    // Native DSH 0.3 typography scale: 20px title, 13px body/headings, 12px hints, 11px metadata.
    const type = { title: '20px', section: '13px', body: '13px', detail: '12px', meta: '11px' }
    const S = {
      wrap: { flex: '1 1 auto', minHeight: 0, height: '100%', width: '100%', overflowY: 'auto', scrollbarGutter: 'stable',
        overscrollBehavior: 'contain', boxSizing: 'border-box', color: C.text, fontSize: type.body, lineHeight: 1.5 },
      inner: { maxInlineSize: '760px', marginInline: 'auto', padding: '24px clamp(16px, 4vw, 32px) 48px',
        paddingBlockStart: 'calc(24px + var(--dsh-frame-top-clearance, var(--dsh-frame-leading-clearance, 0px)))' },
      header: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px',
        paddingBlockEnd: '14px', borderBlockEnd: '0.5px solid ' + C.borderSoft },
      headerText: { flex: '1 1 240px', minWidth: 0 },
      title: { fontSize: type.title, fontWeight: 600, margin: '0 0 4px', lineHeight: 1.3, letterSpacing: '-0.01em' },
      sub: { color: C.secondary, fontSize: type.detail, margin: 0, lineHeight: 1.5, maxInlineSize: '64ch' },
      groupTitle: { fontSize: type.detail, fontWeight: 600, lineHeight: 1.4, color: C.secondary,
        margin: '0 0 8px', paddingInline: '2px' },
      card: { border: '0.5px solid ' + C.border, borderRadius: C.radiusLg, background: C.surface, boxShadow: '0 1px 2px rgba(0, 0, 0, 0.05)' },
      heading: { fontSize: type.body, fontWeight: 600, lineHeight: 1.4, margin: 0, color: C.text },
      tag: { display: 'inline-flex', alignItems: 'center', fontSize: type.meta, fontWeight: 500,
        padding: '2px 8px', borderRadius: '999px', background: C.surfaceAlt, border: '0.5px solid ' + C.borderSoft },
      hint: { color: C.muted, fontSize: type.detail, margin: 0, lineHeight: 1.5 },
      teamNoticeTitle: { font: 'inherit', fontWeight: 600, fontSize: type.body, color: C.ok, margin: 0 },
      link: { color: C.secondary, fontSize: type.detail, textDecoration: 'underline', textUnderlineOffset: '2px' },
      row: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
      toggleRow: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '16px' },
      toggleCopy: { flex: '1 1 auto', minWidth: 0, display: 'grid', gap: '2px' },
      toggleLabel: { fontSize: type.body, fontWeight: 500, color: C.text, cursor: 'pointer', lineHeight: 1.45 },
      field: { display: 'grid', gap: '6px', minWidth: 0 },
      fieldLabel: { fontSize: type.body, fontWeight: 500, color: C.text, lineHeight: 1.4 },
      fieldHeader: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' },
      select: { width: '100%', minWidth: 0, boxSizing: 'border-box', borderRadius: C.radiusMd,
        border: '0.5px solid ' + C.borderControl, height: '32px', padding: '0 10px',
        color: C.text, background: C.controlBg, font: 'inherit', fontSize: type.body, lineHeight: 1.4 },
      textInput: { width: '100%', minWidth: 0, boxSizing: 'border-box', borderRadius: C.radiusMd,
        border: '0.5px solid ' + C.borderControl, height: '32px', padding: '0 10px',
        color: C.text, background: C.controlBg, font: 'inherit', fontSize: type.body, fontVariantNumeric: 'tabular-nums' },
      button: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '5px',
        borderRadius: C.radiusSm, height: '28px', padding: '0 11px',
        border: '0.5px solid ' + C.border, background: 'transparent', color: C.text,
        font: 'inherit', fontSize: type.detail, fontWeight: 500, cursor: 'pointer', maxWidth: '100%' },
      linkButton: { border: 0, padding: '0 2px', background: 'transparent', color: C.secondary,
        font: 'inherit', fontSize: type.detail, cursor: 'pointer' },
      primary: { background: C.primary, color: C.onPrimary, borderColor: 'transparent' },
      disabled: { opacity: 0.45, cursor: 'not-allowed' },
      note: { display: 'flex', alignItems: 'flex-start', gap: '6px', padding: '7px 10px', fontSize: type.detail,
        lineHeight: 1.45, color: C.secondary, background: C.surfaceAlt, borderRadius: C.radiusMd,
        border: '0.5px solid ' + C.borderSoft },
      noteError: { color: C.error, borderColor: 'color-mix(in srgb, ' + C.error + ' 42%, transparent)',
        background: 'color-mix(in srgb, ' + C.error + ' 9%, ' + C.surfaceAlt + ')' },
      noteOk: { color: C.ok, borderColor: 'color-mix(in srgb, ' + C.ok + ' 42%, transparent)',
        background: 'color-mix(in srgb, ' + C.ok + ' 9%, ' + C.surfaceAlt + ')' },
      fieldset: { border: '0.5px solid ' + C.borderControl, borderRadius: C.radiusLg, padding: '8px 10px', margin: 0, minInlineSize: 0 },
      legend: { fontWeight: 500, fontSize: type.detail, color: C.secondary, padding: '0 4px' },
      providerHeading: { fontSize: type.meta, fontWeight: 500, color: C.muted, padding: '0 6px', margin: 0 },
      details: { color: C.muted, fontSize: type.detail },
      summary: { cursor: 'pointer', inlineSize: 'fit-content', maxInlineSize: '100%', paddingBlock: '2px', color: C.secondary },
      detailsBody: { marginBlockStart: '6px', maxInlineSize: '68ch', lineHeight: 1.55 },
      copyRow: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
      code: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: type.meta, color: C.text,
        background: C.surfaceAlt, border: '0.5px solid ' + C.borderSoft, borderRadius: C.radiusSm, padding: '2px 6px', overflowWrap: 'anywhere' },
      effective: { fontSize: type.detail, color: C.muted, margin: 0 },
      icon: { flex: '0 0 auto' },
      versionBlock: { display: 'grid', gap: '8px 12px', margin: 0 },
      versionLabel: { fontSize: type.meta, color: C.muted },
      versionValue: { minWidth: 0, margin: '2px 0 0', fontSize: type.detail, fontVariantNumeric: 'tabular-nums' },
      updateNotes: { fontSize: type.detail, color: C.muted, margin: 0 },
      confirmBox: { flex: '1 1 220px', border: '0.5px solid ' + C.border, borderRadius: C.radiusMd, padding: '10px 12px', background: C.surfaceAlt },
      confirmQuestion: { margin: '0 0 8px', fontSize: type.detail, color: C.text },
    }

    const PANEL_CSS = `
#${ROOT} {
  container: cms / inline-size;
  min-inline-size: 0;
  overflow-wrap: anywhere;
}
#${ROOT} .cms-inner { display: grid; gap: 20px; box-sizing: border-box; }
#${ROOT} .cms-stack { display: grid; gap: 10px; min-inline-size: 0; }
#${ROOT} .cms-stack-sm { display: grid; gap: 6px; min-inline-size: 0; }
#${ROOT} .cms-stack > .cms-idle,
#${ROOT} .cms-feedback:not(:has(> :not(.cms-idle))) { position: absolute; }
#${ROOT} .cms-hero-row { display: flex; align-items: center; gap: 10px; margin: 0 0 4px; }
#${ROOT} .cms-hero-icon {
  display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto;
  width: 32px; height: 32px; border-radius: 9px;
  color: ${C.accent};
  background: color-mix(in srgb, ${C.accent} 14%, ${C.surfaceAlt});
  border: 0.5px solid color-mix(in srgb, ${C.accent} 32%, transparent);
}
#${ROOT} .cms-card { padding: 16px 18px; }
#${ROOT} .cms-card + .cms-card { border-block-start: 0.5px solid ${C.borderSoft}; }
#${ROOT} .cms-card-header { display: grid; gap: 4px; align-content: start; min-inline-size: 0; }
#${ROOT} .cms-card-title { display: flex; align-items: center; gap: 8px; }
#${ROOT} .cms-card-icon {
  display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto;
  width: 24px; height: 24px; border-radius: 6px;
  color: var(--cms-ic, ${C.muted});
  background: color-mix(in srgb, var(--cms-ic, ${C.muted}) 13%, transparent);
  border: 0.5px solid color-mix(in srgb, var(--cms-ic, ${C.muted}) 28%, transparent);
}
#${ROOT} .cms-card-icon svg { color: inherit; }
#${ROOT} .cms-limits-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(210px, 100%), 1fr)); gap: 14px; }
#${ROOT} .cms-kpi-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
#${ROOT} .cms-kpi { padding: 10px 12px; border-radius: ${C.radiusMd}; background: ${C.surfaceAlt}; border: 0.5px solid ${C.borderSoft}; display: grid; gap: 3px; min-inline-size: 0; }
#${ROOT} .cms-kpi-label { font-size: ${type.meta}; color: ${C.muted}; font-weight: 500; }
#${ROOT} .cms-kpi-val { font-size: 16px; line-height: 1.2; font-weight: 650; color: ${C.text}; font-variant-numeric: tabular-nums; }
#${ROOT} .cms-bar { display: flex; height: 7px; border-radius: 999px; overflow: hidden; background: ${C.surfaceAlt}; border: 0.5px solid ${C.borderSoft}; }
#${ROOT} .cms-bar-root { background: ${C.borderControl}; transition: width 200ms ease; }
#${ROOT} .cms-bar-child { background: ${C.accent}; transition: width 200ms ease; }
#${ROOT} .cms-usage-list { display: grid; gap: 5px; }
#${ROOT} .cms-obs-box { border: 0.5px solid ${C.borderSoft}; border-radius: 9px; background: ${C.surfaceAlt}; overflow: hidden; }
#${ROOT} .cms-obs-review { border-color: color-mix(in srgb, ${C.warn} 32%, ${C.borderSoft}); }
#${ROOT} .cms-obs-head {
  display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 12px;
  padding: 8px 12px; border-bottom: 0.5px solid ${C.borderSoft};
  font-size: ${type.detail}; font-weight: 600; color: ${C.secondary};
}
#${ROOT} .cms-obs-review .cms-obs-head { background: color-mix(in srgb, ${C.warn} 8%, transparent); }
#${ROOT} .cms-obs-title { display: inline-flex; align-items: center; gap: 6px; }
#${ROOT} .cms-obs-summary {
  display: inline-flex; align-items: center; flex-wrap: wrap; gap: 6px;
  font-size: ${type.meta}; font-weight: 400; color: ${C.muted}; font-variant-numeric: tabular-nums;
}
#${ROOT} .cms-obs-sep { opacity: 0.4; }
#${ROOT} .cms-obs-total { color: ${C.text}; font-weight: 600; font-size: ${type.detail}; }
#${ROOT} .cms-obs-err { color: ${C.error}; }
#${ROOT} .cms-obs-warn { color: ${C.warn}; }
#${ROOT} .cms-tbl-head {
  display: grid; align-items: center; gap: 10px;
  padding: 5px 12px; border-bottom: 0.5px solid ${C.borderSoft};
  font-size: 10.5px; font-weight: 500; color: ${C.muted};
  background: color-mix(in srgb, ${C.text} 2%, transparent);
}
#${ROOT} .cms-tbl-row {
  display: grid; align-items: center; gap: 10px;
  padding: 7px 12px; font-size: ${type.detail};
}
#${ROOT} .cms-tbl-row + .cms-tbl-row { border-top: 0.5px solid ${C.borderSoft}; }
#${ROOT} .cms-tbl-row-wrap { display: grid; gap: 5px; padding: 7px 12px; font-size: ${type.detail}; }
#${ROOT} .cms-tbl-row-wrap + .cms-tbl-row-wrap { border-top: 0.5px solid ${C.borderSoft}; }
#${ROOT} .cms-tbl-grid-model { grid-template-columns: minmax(0, 1fr) 68px 68px 52px; }
#${ROOT} .cms-tbl-grid-review { grid-template-columns: minmax(0, 1fr) 64px 66px 64px 52px; }
#${ROOT} .cms-tbl-grid-review-issues { grid-template-columns: minmax(0, 1fr) 60px minmax(62px, auto) 64px 62px 50px; }
#${ROOT} .cms-tbl-grid-member { grid-template-columns: minmax(0, 1fr) 68px 66px 68px; }
#${ROOT} .cms-tbl-num { text-align: right; font-variant-numeric: tabular-nums; color: ${C.secondary}; white-space: nowrap; }
#${ROOT} .cms-tbl-tok { text-align: right; font-variant-numeric: tabular-nums; color: ${C.text}; font-weight: 500; white-space: nowrap; }
#${ROOT} .cms-tbl-issues { display: inline-flex; justify-content: flex-end; gap: 6px; font-size: ${type.meta}; font-variant-numeric: tabular-nums; white-space: nowrap; }
#${ROOT} .cms-obs-foot {
  padding: 6px 12px; border-top: 0.5px solid ${C.borderSoft};
  font-size: ${type.meta}; color: ${C.muted};
}
#${ROOT} .cms-cross-tag {
  font-size: 10px; line-height: 15px; padding: 0 5px; border-radius: 4px; flex: 0 0 auto;
  color: ${C.violet}; background: color-mix(in srgb, ${C.violet} 12%, ${C.surface});
  border: 0.5px solid color-mix(in srgb, ${C.violet} 40%, transparent);
}
@container cms (inline-size < 540px) {
  #${ROOT} .cms-tbl-col-opt { display: none; }
  #${ROOT} .cms-tbl-grid-model { grid-template-columns: minmax(0, 1fr) 64px 48px; }
  #${ROOT} .cms-tbl-grid-review { grid-template-columns: minmax(0, 1fr) 56px 58px; }
  #${ROOT} .cms-tbl-grid-review-issues { grid-template-columns: minmax(0, 1fr) 54px minmax(54px, auto) 58px; }
  #${ROOT} .cms-tbl-grid-member { grid-template-columns: minmax(0, 1fr) 60px 60px; }
}
#${ROOT} .cms-usage-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 10px; border-radius: 7px; background: ${C.surfaceAlt}; border: 0.5px solid ${C.borderSoft}; font-size: ${type.detail}; }
#${ROOT} .cms-usage-row-col { display: grid; gap: 5px; padding: 7px 10px; border-radius: 7px; background: ${C.surfaceAlt}; border: 0.5px solid ${C.borderSoft}; font-size: ${type.detail}; }
#${ROOT} .cms-usage-row-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-inline-size: 0; }
#${ROOT} .cms-sharebar { height: 2.5px; border-radius: 999px; background: ${C.surface}; overflow: hidden; }
#${ROOT} .cms-sharefill { height: 100%; border-radius: 999px; opacity: 0.85; }
#${ROOT} .cms-usage-left { display: flex; align-items: center; gap: 6px; min-inline-size: 0; flex: 1 1 auto; }
#${ROOT} .cms-usage-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: ${C.text}; font-weight: 500; }
#${ROOT} .cms-usage-right { display: flex; align-items: center; gap: 8px; flex: 0 0 auto; font-variant-numeric: tabular-nums; color: ${C.secondary}; }
#${ROOT} .cms-pill { font-size: 10px; padding: 1px 6px; border-radius: 999px; background: ${C.surface}; border: 0.5px solid ${C.border}; color: ${C.secondary}; flex: 0 0 auto; }
#${ROOT} .cms-pill-brand { color: ${C.violet}; border-color: color-mix(in srgb, ${C.violet} 48%, transparent); background: color-mix(in srgb, ${C.violet} 12%, ${C.surface}); }
#${ROOT} .cms-pill-accent { color: ${C.accent}; border-color: color-mix(in srgb, ${C.accent} 48%, transparent); background: color-mix(in srgb, ${C.accent} 12%, ${C.surface}); }
#${ROOT} .cms-pill-ok { color: ${C.ok}; border-color: color-mix(in srgb, ${C.ok} 48%, transparent); background: color-mix(in srgb, ${C.ok} 12%, ${C.surface}); }
#${ROOT} .cms-pill-warn { color: ${C.warn}; border-color: color-mix(in srgb, ${C.warn} 48%, transparent); background: color-mix(in srgb, ${C.warn} 12%, ${C.surface}); }
#${ROOT} .cms-swatch { width: 7px; height: 7px; border-radius: 2px; flex: 0 0 auto; }
#${ROOT} .cms-dot-live { width: 6px; height: 6px; border-radius: 50%; background: ${C.ok}; flex: 0 0 auto; }
#${ROOT} .cms-dot-idle { width: 6px; height: 6px; border-radius: 50%; background: ${C.muted}; opacity: 0.55; flex: 0 0 auto; }
@container cms (inline-size >= 560px) {
  #${ROOT} .cms-kpi-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
}
#${ROOT} .cms-versions { grid-template-columns: repeat(2, minmax(0, 1fr)); }
#${ROOT} .cms-versions > div { min-inline-size: 0; }
#${ROOT} .cms-saved { color: ${C.text}; font-weight: 500; }
#${ROOT} .cms-select { text-overflow: ellipsis; color-scheme: inherit; }
#${ROOT} .cms-select optgroup { background-color: ${C.surface}; color: ${C.secondary}; font-weight: 600; font-style: normal; }
#${ROOT} .cms-select option { background-color: ${C.surface}; color: ${C.text}; }
#${ROOT} .cms-field-error { font-size: ${type.detail}; color: ${C.error}; }
#${ROOT} .cms-allowlist-scroll { max-block-size: 240px; overflow-y: auto; display: grid; gap: 6px; padding-inline-end: 2px; }
#${ROOT} .cms-model-group { display: grid; gap: 2px; }
#${ROOT} .cms-model-group + .cms-model-group { margin-top: 4px; padding-top: 8px; border-top: 0.5px solid ${C.borderSoft}; }
#${ROOT} .cms-model-row { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 8px; min-inline-size: 0; padding: 5px 8px; border-radius: ${C.radiusMd}; border: 0.5px solid transparent; cursor: pointer; transition: background-color 120ms ease, border-color 120ms ease; }
#${ROOT} .cms-model-row[data-checked='true'] { background: color-mix(in srgb, ${C.accent} 8%, transparent); border-color: color-mix(in srgb, ${C.accent} 26%, transparent); }
#${ROOT} .cms-model-checkbox { inline-size: 14px; block-size: 14px; margin: 0; accent-color: ${C.accent}; cursor: pointer; }
#${ROOT} .cms-model-meta { display: grid; gap: 1px; min-inline-size: 0; }
#${ROOT} .cms-model-name { font-size: ${type.body}; color: ${C.text}; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#${ROOT} .cms-model-route { font-size: ${type.meta}; color: ${C.muted}; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#${ROOT} .cms-switch { box-sizing: border-box; position: relative; flex: 0 0 auto; width: 34px; height: 19px; padding: 2px; border: 0; border-radius: 999px; background: ${C.border}; cursor: pointer; transition: background-color 120ms ease; }
#${ROOT} .cms-switch[aria-checked='true'] { background: ${C.accent}; }
#${ROOT} .cms-switch:disabled { cursor: not-allowed; opacity: 0.45; }
#${ROOT} .cms-switch-thumb { display: block; width: 15px; height: 15px; border-radius: 50%; background: ${C.switchThumb}; transition: transform 120ms ease; }
#${ROOT} .cms-switch[aria-checked='true'] .cms-switch-thumb { transform: translateX(15px); background: ${C.onColor}; }
@container cms (inline-size >= 560px) {
  #${ROOT} .cms-card:not(.cms-card-wide) { grid-template-columns: minmax(150px, 1fr) minmax(0, 2.25fr); column-gap: 20px; }
  #${ROOT} .cms-versions { grid-template-columns: repeat(4, minmax(0, 1fr)); }
}
#${ROOT} :is(a, button, select, summary, input):focus-visible { outline: 2px solid ${C.focus}; outline-offset: 2px; }
#${ROOT} :is(select, input[type='number']):focus-visible { outline: none; border-color: ${C.focus}; }
@media (hover: hover) {
  #${ROOT} .cms-btn:enabled:hover { background: ${C.hoverBg}; }
  #${ROOT} .cms-btn-primary:enabled:hover { background: ${C.primaryHover}; }
  #${ROOT} .cms-link-btn:enabled:hover { color: ${C.text}; }
  #${ROOT} .cms-select:enabled:hover { background: ${C.hoverBg}; }
  #${ROOT} .cms-model-row:hover { background: ${C.rowHover}; }
  #${ROOT} summary:hover { color: ${C.text}; }
}
@media (forced-colors: active) {
  #${ROOT} :is(a, button, select, summary, input):focus-visible { outline-color: CanvasText; }
}
@media (pointer: coarse) {
  #${ROOT} :is(select, input[type='number']) { font-size: 16px; min-block-size: 40px; }
  #${ROOT} .cms-btn { min-block-size: 38px; }
}
`
    const QUICK_CSS = `
.cms-q-trigger {
  display: inline-flex; align-items: center; gap: 5px; min-width: 0; max-width: 240px;
  height: 28px; padding: 0 9px; border: 0.5px solid ${C.borderSoft}; border-radius: 7px;
  background: transparent; color: ${C.secondary}; font: inherit; font-size: 13px;
  line-height: 20px; font-weight: 400; cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}
.cms-q-trigger[aria-expanded='true'] { background: ${C.hoverBg}; border-color: ${C.border}; color: ${C.text}; }
.cms-q-trigger[data-team='true'] { border-color: ${C.border}; color: ${C.text}; font-weight: 500; }
.cms-q-trigger[data-team='true'][aria-expanded='true'] { background: ${C.hoverBg}; border-color: ${C.borderControl}; color: ${C.text}; }
.cms-q-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cms-q-dot { flex: 0 0 auto; width: 6px; height: 6px; border-radius: 50%; background: ${C.ok}; }
.cms-q-dot-idle { flex: 0 0 auto; width: 6px; height: 6px; border-radius: 50%; background: ${C.muted}; opacity: 0.45; }
.cms-q-pop {
  position: fixed; inset: auto; margin: 0; box-sizing: border-box; overflow: hidden;
  padding: 0; color: ${C.text}; background: ${C.surface};
  border: 1px solid ${C.border}; border-radius: 12px;
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.28), 0 2px 8px rgba(0, 0, 0, 0.14);
  font-size: 13px; line-height: 1.45; pointer-events: auto;
}
.cms-q-pop .cms-q-shell { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.cms-q-pop .cms-q-top {
  flex: 0 0 auto; display: grid; gap: 8px; padding: 10px 12px 9px;
  background: ${C.surfaceAlt}; border-bottom: 0.5px solid ${C.borderSoft};
}
.cms-q-pop .cms-q-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.cms-q-pop .cms-q-title { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 600; margin: 0; color: ${C.text}; }
.cms-q-pop .cms-q-iconbtn {
  display: inline-flex; align-items: center; justify-content: center;
  width: 24px; height: 24px; padding: 0; border: 0.5px solid transparent; border-radius: ${C.radiusSm};
  background: transparent; color: ${C.secondary}; cursor: pointer;
}
.cms-q-pop .cms-q-body {
  flex: 1 1 auto; min-height: 0; overflow-y: auto;
  padding: 10px 12px; display: flex; flex-direction: column; gap: 10px;
}
.cms-q-pop .cms-q-stack { display: grid; gap: 10px; align-content: start; }
.cms-q-pop .cms-q-foot {
  flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 8px 12px; background: ${C.surfaceAlt}; border-top: 0.5px solid ${C.borderSoft};
}
.cms-q-pop .cms-q-tabs {
  display: grid; grid-template-columns: 1fr 1fr; gap: 3px; padding: 2px;
  border-radius: 8px; background: color-mix(in srgb, ${C.text} 6%, transparent);
  border: 0.5px solid ${C.borderSoft};
}
.cms-q-pop .cms-q-tab {
  border: 0.5px solid transparent; border-radius: 6px; height: 26px; padding: 0 8px;
  background: transparent; color: ${C.muted}; font: inherit; font-size: 12px; font-weight: 500;
  cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  transition: background-color 120ms ease, color 120ms ease;
}
.cms-q-pop .cms-q-tab[aria-selected='true'] {
  background: ${C.surface}; color: ${C.text}; border-color: ${C.border};
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.14);
}
.cms-q-pop .cms-q-badge {
  font-size: 10px; line-height: 15px; padding: 0 5px; border-radius: 999px;
  background: color-mix(in srgb, ${C.accent} 18%, transparent); color: ${C.accent}; font-weight: 600;
}
.cms-q-pop .cms-q-card {
  background: ${C.surfaceAlt}; border: 0.5px solid ${C.borderSoft};
  border-radius: 9px; overflow: hidden;
}
.cms-q-pop .cms-q-card-head {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 6px 10px; border-bottom: 0.5px solid ${C.borderSoft};
  font-size: 11px; font-weight: 600; color: ${C.secondary};
}
.cms-q-pop .cms-q-card-title { display: inline-flex; align-items: center; gap: 5px; min-width: 0; }
.cms-q-pop .cms-q-item { padding: 7px 10px; display: grid; gap: 5px; }
.cms-q-pop .cms-q-item + .cms-q-item { border-top: 0.5px solid ${C.borderSoft}; }
.cms-q-pop .cms-q-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.cms-q-pop .cms-q-field-label {
  display: inline-flex; align-items: center; gap: 5px;
  font-size: 11.5px; font-weight: 500; color: ${C.secondary};
}
.cms-q-pop .cms-q-switch { box-sizing: border-box; position: relative; flex: 0 0 auto; width: 32px; height: 18px; padding: 2px; border: 0; border-radius: 999px; background: ${C.border}; cursor: pointer; transition: background-color 120ms ease; }
.cms-q-pop .cms-q-switch[aria-checked='true'] { background: ${C.accent}; }
.cms-q-pop .cms-q-switch:disabled { cursor: not-allowed; opacity: 0.45; }
.cms-q-pop .cms-q-thumb { display: block; width: 14px; height: 14px; border-radius: 50%; background: ${C.switchThumb}; transition: transform 120ms ease; }
.cms-q-pop .cms-q-switch[aria-checked='true'] .cms-q-thumb { transform: translateX(14px); background: ${C.onColor}; }
.cms-q-pop .cms-q-link {
  border: 0; padding: 3px 6px; border-radius: ${C.radiusSm}; background: transparent;
  color: ${C.secondary}; font: inherit; font-size: 12px; font-weight: 500; cursor: pointer;
}
.cms-q-pop .cms-q-select {
  width: 100%; min-width: 0; box-sizing: border-box; height: 29px; padding: 0 8px;
  border: 0.5px solid ${C.borderControl}; border-radius: 7px; background: ${C.surface};
  color: ${C.text}; font: inherit; font-size: 12px; text-overflow: ellipsis; color-scheme: inherit;
}
.cms-q-pop .cms-q-subrow {
  display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 2px;
}
.cms-q-pop .cms-q-sublabel { font-size: 11px; color: ${C.muted}; flex: 0 0 auto; }
.cms-q-pop .cms-q-select-sm { height: 25px; font-size: 11.5px; padding: 0 6px; width: auto; max-width: 185px; flex: 0 1 185px; }
.cms-q-pop .cms-q-select optgroup { background-color: ${C.surface}; color: ${C.secondary}; font-weight: 600; font-style: normal; }
.cms-q-pop .cms-q-select option { background-color: ${C.surface}; color: ${C.text}; }
.cms-q-pop .cms-q-btn { display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 26px; padding: 0 9px; border: 0.5px solid ${C.border}; border-radius: ${C.radiusSm}; background: ${C.surface}; color: ${C.text}; font: inherit; font-size: 12px; font-weight: 500; cursor: pointer; }
.cms-q-pop .cms-q-btn-primary { background: ${C.primary}; color: ${C.onPrimary}; border-color: transparent; }
.cms-q-pop .cms-q-kpis {
  display: grid; grid-template-columns: 1fr 1fr;
  border-bottom: 0.5px solid ${C.borderSoft};
}
.cms-q-pop .cms-q-kpi { padding: 8px 10px; display: grid; gap: 2px; min-width: 0; }
.cms-q-pop .cms-q-kpi + .cms-q-kpi { border-left: 0.5px solid ${C.borderSoft}; }
.cms-q-pop .cms-q-kpi-label { font-size: 10.5px; color: ${C.muted}; font-weight: 500; }
.cms-q-pop .cms-q-kpi-val { font-size: 17px; line-height: 1.2; font-weight: 650; color: ${C.text}; font-variant-numeric: tabular-nums; }
.cms-q-pop .cms-q-kpi-val-brand { color: ${C.accent}; }
.cms-q-pop .cms-q-kpi-sub { font-size: 10.5px; color: ${C.muted}; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cms-q-pop .cms-q-bar-wrap { padding: 8px 10px; display: grid; gap: 5px; }
.cms-q-pop .cms-q-bar { display: flex; height: 6px; border-radius: 999px; overflow: hidden; background: ${C.surface}; border: 0.5px solid ${C.borderSoft}; }
.cms-q-pop .cms-q-bar-root { background: ${C.borderControl}; }
.cms-q-pop .cms-q-bar-child { background: ${C.accent}; }
.cms-q-pop .cms-q-legend { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 11px; color: ${C.muted}; font-variant-numeric: tabular-nums; }
.cms-q-pop .cms-q-leg-item { display: inline-flex; align-items: center; gap: 4px; }
.cms-q-pop .cms-q-swatch { width: 6px; height: 6px; border-radius: 2px; flex: 0 0 auto; }
.cms-q-pop .cms-q-urow {
  padding: 7px 10px; display: grid; gap: 4px;
}
.cms-q-pop .cms-q-urow + .cms-q-urow { border-top: 0.5px solid ${C.borderSoft}; }
.cms-q-pop .cms-q-urow-main { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; width: 100%; }
.cms-q-pop .cms-q-urow-sub { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding-left: 11px; min-width: 0; font-size: 11px; color: ${C.muted}; font-variant-numeric: tabular-nums; }
.cms-q-pop .cms-q-inline-meta { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 5px; min-width: 0; }
.cms-q-pop .cms-q-meta-sep { opacity: 0.45; }
.cms-q-pop .cms-q-meta-warn { color: ${C.warn}; }
.cms-q-pop .cms-q-meta-err { color: ${C.error}; }
.cms-q-pop .cms-q-uleft { display: flex; align-items: center; gap: 5px; min-width: 0; flex: 1 1 auto; }
.cms-q-pop .cms-q-uname { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; font-weight: 500; color: ${C.text}; }
.cms-q-pop .cms-q-umeta { flex: 0 0 auto; font-size: 11px; color: ${C.muted}; font-variant-numeric: tabular-nums; display: inline-flex; align-items: center; gap: 6px; }
.cms-q-pop .cms-q-utok { color: ${C.text}; font-weight: 500; }
.cms-q-pop .cms-q-tag {
  font-size: 10px; line-height: 15px; padding: 0 5px; border-radius: 4px;
  background: ${C.surface}; border: 0.5px solid ${C.borderSoft}; color: ${C.secondary};
  max-width: 118px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 0 1 auto;
}
.cms-q-pop .cms-q-tag-fixed { max-width: none; flex: 0 0 auto; }
.cms-q-pop .cms-q-tag-brand { color: ${C.violet}; border-color: color-mix(in srgb, ${C.violet} 48%, transparent); background: color-mix(in srgb, ${C.violet} 12%, ${C.surface}); }
.cms-q-pop .cms-q-tag-warn { color: ${C.warn}; border-color: color-mix(in srgb, ${C.warn} 48%, transparent); background: color-mix(in srgb, ${C.warn} 12%, ${C.surface}); }
.cms-q-pop .cms-q-tag-err { color: ${C.error}; border-color: color-mix(in srgb, ${C.error} 48%, transparent); background: color-mix(in srgb, ${C.error} 10%, ${C.surface}); }
.cms-q-pop .cms-q-sharebar { height: 2.5px; border-radius: 999px; background: ${C.surface}; overflow: hidden; }
.cms-q-pop .cms-q-sharefill { height: 100%; border-radius: 999px; opacity: 0.85; }
.cms-q-pop .cms-q-card-review { border-color: color-mix(in srgb, ${C.warn} 30%, ${C.borderSoft}); }
.cms-q-pop .cms-q-card-review .cms-q-card-head {
  background: color-mix(in srgb, ${C.warn} 8%, transparent);
  display: flex; flex-direction: column; align-items: stretch; justify-content: flex-start; gap: 3px;
}
.cms-q-pop .cms-q-empty {
  padding: 18px 12px; text-align: center; font-size: 12px; color: ${C.muted};
  background: ${C.surfaceAlt}; border: 0.5px solid ${C.borderSoft}; border-radius: 9px;
}
.cms-q-pop :is(button, select):focus-visible, .cms-q-trigger:focus-visible { outline: 2px solid ${C.focus}; outline-offset: 2px; }
@media (hover: hover) {
  .cms-q-trigger:hover:not(:disabled) { background: ${C.hoverBg}; border-color: ${C.border}; color: ${C.text}; }
  .cms-q-pop .cms-q-link:hover:not(:disabled),
  .cms-q-pop .cms-q-iconbtn:hover:not(:disabled),
  .cms-q-pop .cms-q-btn:hover:not(:disabled),
  .cms-q-pop .cms-q-select:hover:not(:disabled) { background: ${C.hoverBg}; color: ${C.text}; }
  .cms-q-trigger[data-team='true']:hover:not(:disabled) { background: ${C.hoverBg}; border-color: ${C.borderControl}; color: ${C.text}; }
  .cms-q-pop .cms-q-btn-primary:hover:not(:disabled) { background: ${C.primaryHover}; color: ${C.onPrimary}; }
}
`
    const DETAIL_CSS = `
.cms-detail-scope { container: cms-detail / inline-size; display: grid; gap: 10px; min-inline-size: 0; color: ${C.text}; font-size: ${type.body}; line-height: 1.5; }
.cms-detail-scope .cms-stack { display: grid; gap: 10px; min-inline-size: 0; }
.cms-detail-scope .cms-stack-sm { display: grid; gap: 6px; min-inline-size: 0; }
.cms-detail-scope .cms-stack > .cms-idle { position: absolute; }
.cms-detail-scope .cms-card { padding: 14px 16px; }
.cms-detail-scope .cms-card + .cms-card { border-block-start: 0.5px solid ${C.borderSoft}; }
.cms-detail-scope .cms-card-header { display: grid; gap: 3px; align-content: start; min-inline-size: 0; }
.cms-detail-scope .cms-card-title { display: flex; align-items: center; gap: 8px; }
.cms-detail-scope .cms-card-icon {
  display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto;
  width: 24px; height: 24px; border-radius: 6px;
  color: var(--cms-ic, ${C.muted});
  background: color-mix(in srgb, var(--cms-ic, ${C.muted}) 13%, transparent);
  border: 0.5px solid color-mix(in srgb, var(--cms-ic, ${C.muted}) 28%, transparent);
}
.cms-detail-scope .cms-card-icon svg { color: inherit; }
.cms-detail-scope .cms-versions { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.cms-detail-scope .cms-versions > div { min-inline-size: 0; }
.cms-detail-scope .cms-about-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(170px, 100%), 1fr)); gap: 8px 14px; margin: 0; }
@container cms-detail (inline-size >= 560px) {
  .cms-detail-scope .cms-card { grid-template-columns: minmax(150px, 1fr) minmax(0, 2.25fr); column-gap: 20px; }
  .cms-detail-scope .cms-versions { grid-template-columns: repeat(4, minmax(0, 1fr)); }
}
.cms-detail-scope :is(a, button):focus-visible { outline: 2px solid ${C.focus}; outline-offset: 2px; }
@media (hover: hover) {
  .cms-detail-scope .cms-btn:enabled:hover { background: ${C.hoverBg}; }
  .cms-detail-scope .cms-btn-primary:enabled:hover { background: ${C.primaryHover}; }
}
`
    const NOTICE_CSS = `
.cms-tn-card {
  position: fixed; inset: auto; margin: 0; box-sizing: border-box; z-index: 60;
  inline-size: min(352px, calc(100% - 32px)); max-block-size: calc(100% - 68px);
  display: flex; flex-direction: column; overflow: hidden;
  padding: 0; pointer-events: auto; color: ${C.text}; background: ${C.surface};
  border: 1px solid ${C.border}; border-radius: 12px;
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.28), 0 2px 8px rgba(0, 0, 0, 0.14);
  font-size: ${type.detail}; line-height: 1.45;
}
.cms-tn-head {
  flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 9px 12px; background: ${C.surfaceAlt}; border-bottom: 0.5px solid ${C.borderSoft};
  user-select: none; touch-action: none;
}
.cms-tn-title-wrap { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
.cms-tn-dot { flex: 0 0 auto; width: 6px; height: 6px; border-radius: 50%; background: ${C.ok}; }
.cms-tn-title { margin: 0; font: inherit; font-size: 13px; font-weight: 600; color: ${C.text}; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cms-tn-actions-head { display: flex; flex: 0 0 auto; gap: 4px; }
.cms-tn-iconbtn {
  display: inline-flex; align-items: center; justify-content: center;
  width: 24px; height: 24px; padding: 0; border: 0.5px solid transparent; border-radius: ${C.radiusSm};
  background: transparent; color: ${C.secondary}; cursor: pointer;
}
.cms-tn-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 10px 12px; display: grid; gap: 10px; }
.cms-tn-list {
  margin: 0; border: 0.5px solid ${C.borderSoft}; border-radius: 8px; background: ${C.surfaceAlt};
  max-block-size: min(176px, 32vh); overflow-y: auto; overscroll-behavior: contain;
}
.cms-tn-row {
  display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.35fr); align-items: center; gap: 8px;
  padding: 6px 10px; font-size: ${type.detail};
}
.cms-tn-row + .cms-tn-row { border-top: 0.5px solid ${C.borderSoft}; }
.cms-tn-member { font-weight: 500; color: ${C.text}; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cms-tn-model { margin: 0; text-align: right; color: ${C.secondary}; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cms-tn-model-muted { color: ${C.muted}; }
.cms-tn-model-err { color: ${C.error}; }
.cms-tn-foot { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.cms-tn-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  height: 28px; padding: 0 11px; border-radius: ${C.radiusSm};
  border: 0.5px solid ${C.border}; background: transparent; color: ${C.text};
  font: inherit; font-size: ${type.detail}; font-weight: 500; cursor: pointer;
}
.cms-tn-btn-primary { background: ${C.primary}; color: ${C.onPrimary}; border-color: transparent; }
.cms-tn-btn:disabled, .cms-tn-iconbtn:disabled, .cms-tn-iconbtn[aria-disabled='true'] { opacity: 0.45; cursor: not-allowed; }
.cms-tn-alert {
  display: flex; align-items: flex-start; gap: 6px; padding: 7px 10px; border-radius: 7px;
  font-size: 11.5px; line-height: 1.45; color: ${C.error}; overflow-wrap: anywhere;
  background: color-mix(in srgb, ${C.error} 10%, ${C.surfaceAlt});
  border: 0.5px solid color-mix(in srgb, ${C.error} 42%, transparent);
}
.cms-tn-card :is(button):focus-visible { outline: 2px solid ${C.focus}; outline-offset: 2px; }
@media (hover: hover) {
  .cms-tn-iconbtn:hover:not(:disabled):not([aria-disabled='true']),
  .cms-tn-btn:hover:not(:disabled) { background: ${C.hoverBg}; color: ${C.text}; }
  .cms-tn-btn-primary:hover:not(:disabled) { background: ${C.primaryHover}; color: ${C.onPrimary}; }
}
`
    // One consistent line-icon set: 1.75 stroke, currentColor, round caps/joins, no fills.
    const ICONS = {
      cpu: ['M9 7h6a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z', 'M10 10h4v4h-4z', 'M9 4v3', 'M15 4v3', 'M9 17v3', 'M15 17v3', 'M4 9h3', 'M4 15h3', 'M17 9h3', 'M17 15h3'],
      checklist: ['M4 7.5l1.8 1.8L9 6', 'M12 7.5h8', 'M4 13.5l1.8 1.8L9 12', 'M12 13.5h8', 'M4 19h4', 'M12 19h8'],
      shieldCheck: ['M12 3l7 4v5c0 5-3.5 8-7 9-3.5-1-7-4-7-9V7l7-4z', 'M9 12.2l2 2 4-4'],
      gauge: ['M4.9 17.5a8.5 8.5 0 1 1 14.2 0', 'M12 14l3.8-4.2', 'M12 14h.01', 'M6 19h12'],
      sparkles: ['M12 3l1.8 4.8L18.5 9.5l-4.7 1.7L12 16l-1.8-4.8L5.5 9.5l4.7-1.7L12 3z', 'M19 15l.7 1.9L21.5 17.6l-1.8.7L19 20.2l-.7-1.9-1.8-.7 1.8-.7L19 15z'],
      bell: ['M18 8a6 6 0 0 0-12 0c0 6-2 8-2 8h16s-2-2-2-8', 'M10 19a2 2 0 0 0 4 0'],
      bolt: ['M13 3L5.5 13.5H12L11 21l7.5-10.5H12L13 3z'],
      chart: ['M4 20h16', 'M7 16v-5', 'M12 16V7', 'M17 16v-8'],
      layers: ['M12 3l8 4.5-8 4.5-8-4.5L12 3z', 'M4 12l8 4.5 8-4.5', 'M4 16.5L12 21l8-4.5'],
      eye: ['M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z', 'M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 1 0 0-5z'],
      branch: ['M6 4a2 2 0 1 0 0 4 2 2 0 1 0 0-4z', 'M6 16a2 2 0 1 0 0 4 2 2 0 1 0 0-4z', 'M18 10a2 2 0 1 0 0 4 2 2 0 1 0 0-4z', 'M6 8v8', 'M6 8c0 3 3 4 10 4'],
      session: ['M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H8l-4 4z'],
      sliders: ['M4 21v-7', 'M4 10V3', 'M12 21v-9', 'M12 8V3', 'M20 21v-5', 'M20 12V3', 'M2 14h4', 'M10 8h4', 'M18 16h4'],
      users: ['M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M3 20a5 5 0 0 1 10 0', 'M16 5a3 3 0 0 1 0 6', 'M17.5 14a5 5 0 0 1 3.5 6'],
      save: ['M5 4h11l3 3v13H5z', 'M8 4v5h7V4', 'M8 20v-6h8v6'],
      reset: ['M4 10a8 8 0 1 1 2.3 6', 'M4 5v5h5'],
      check: ['M5 12.5l4.5 4.5L19 7'],
      info: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 11v5', 'M12 8h.01'],
      refresh: ['M20 11a8 8 0 1 0-.7 4.5', 'M20 5v6h-6'],
      close: ['M4 4l16 16M20 4L4 20'],
      back: ['M19 12H5', 'M12 19l-7-7 7-7'],
      grip: ['M9 6h.01', 'M9 12h.01', 'M9 18h.01', 'M15 6h.01', 'M15 12h.01', 'M15 18h.01'],
      download: ['M12 4v10', 'M7 11l5 5 5-5', 'M5 20h14'],
      wand: ['M15 4V2', 'M15 16v-2', 'M8 9h2', 'M20 9h2', 'M17.8 11.8L19 13', 'M17.8 6.2L19 5', 'M12.2 6.2L11 5', 'M3 21l9-9', 'M12.2 11.8L11 13'],
      window: ['M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6z', 'M4 9h16', 'M8 6.5h.01', 'M11 6.5h.01'],
    }
    function Icon({ name, size }) {
      const spec = ICONS[name] || ICONS.info
      const s = typeof size === 'number' ? size : 15
      const children = spec.map((part, index) => h('path', { key: index, d: part }))
      return h('svg', {
        viewBox: '0 0 24 24', width: s, height: s, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, focusable: false, style: S.icon,
      }, children)
    }

    function useSource(source) {
      const subscribe = useCallback(cb => source.subscribe(cb), [source])
      const read = useCallback(() => source.getSnapshot(), [source])
      return React.useSyncExternalStore(subscribe, read, read)
    }
    function Button({ children, icon, primary, disabled, onClick, title }) {
      return h('button', { type: 'button', disabled, onClick, title,
        className: primary ? 'cms-btn-primary' : 'cms-btn',
        style: Object.assign({}, S.button, primary ? S.primary : {}, disabled ? S.disabled : {}) },
        icon ? h(Icon, { name: icon, size: 13 }) : null,
        h('span', null, children))
    }
    function Note({ children, error, ok, icon, announce = false }) {
      if (!children && !announce) return null
      return h('div', { role: announce ? 'status' : undefined, className: children ? undefined : 'cms-idle',
        style: children ? { ...S.note, ...(error ? S.noteError : ok ? S.noteOk : {}) }
          : { margin: 0, padding: 0, blockSize: 0, minBlockSize: 0, overflow: 'hidden' } },
        children && icon ? h('span', { style: { color: error ? C.error : ok ? C.ok : C.muted, display: 'inline-flex', marginTop: '1px' } },
          h(Icon, { name: icon, size: 14 })) : null,
        children ? h('div', { style: { minWidth: 0, flex: '1 1 auto' } }, children) : null)
    }
    function LiveNote({ text, ...props }) {
      return h(Note, { ...props, announce: true }, text)
    }
    function Card({ title, titleId, hint, icon, accent, wide = false, headingLevel = 'h3', children }) {
      return h('section', { className: wide ? 'cms-card cms-card-wide cms-stack' : 'cms-card cms-stack' },
        h('header', { className: 'cms-card-header' },
          h('div', { className: 'cms-card-title' },
            icon ? h('span', { className: 'cms-card-icon', style: accent ? { '--cms-ic': accent } : undefined }, h(Icon, { name: icon, size: 13 })) : null,
            h(headingLevel, { id: titleId, style: S.heading }, title)),
          hint ? h('p', { style: S.hint }, hint) : null),
        h('div', { className: 'cms-stack' }, children))
    }
    function Option({ children, ...props }) {
      return h('option', Object.assign({}, props, { style: { color: C.text, backgroundColor: C.surface } }), children)
    }
    function OptGroup({ children, ...props }) {
      return h('optgroup', Object.assign({}, props, { style: { color: C.secondary, backgroundColor: C.surface, fontWeight: 600, fontStyle: 'normal' } }), children)
    }
    const Select = React.forwardRef(function Select({ label, value, disabled, onChange, children, invalid, describedBy }, selectRef) {
      const id = useId()
      return h('div', { style: S.field },
        h('label', { htmlFor: id, style: S.fieldLabel }, label),
        h('select', { id, ref: selectRef, value, disabled, onChange: e => onChange(e.target.value), className: 'cms-select', style: S.select,
          'aria-invalid': invalid ? 'true' : undefined, 'aria-describedby': describedBy },
          children))
    })
    // Native-style pill Switch (role="switch") aligned with DSH's Switch primitive.
    function Toggle({ label, hint, checked, disabled, onChange }) {
      const id = useId()
      const hintId = useId()
      return h('div', { style: S.toggleRow },
        h('div', { style: S.toggleCopy },
          h('label', { id, style: Object.assign({}, S.toggleLabel, disabled ? S.disabled : {}),
            onClick: () => { if (!disabled) onChange(!checked) } }, label),
          hint ? h('p', { id: hintId, style: S.hint }, hint) : null),
        h('button', {
          type: 'button',
          role: 'switch',
          'aria-checked': checked ? 'true' : 'false',
          'aria-labelledby': id,
          'aria-describedby': hint ? hintId : undefined,
          disabled,
          className: 'cms-switch',
          onClick: () => onChange(!checked),
        }, h('span', { className: 'cms-switch-thumb' })))
    }
    function Details({ summary, children }) {
      return h('details', { style: S.details }, h('summary', { style: S.summary }, summary),
        h('div', { style: S.detailsBody }, children))
    }
    function ModelPicker({ t, catalog, value, disabled, label, onChange, invalid, describedBy, selectRef }) {
      const selected = routeKey(value)
      const known = catalog.groups.some(g => (g.models || []).some(m => routeKey({ provider: g.id, model: m.id }) === selected))
      const hasRoute = !!(value.provider || value.model)
      const stale = hasRoute && catalog.loaded && !known
      return h(React.Fragment, null,
        h(Select, { label, value: hasRoute ? selected : '', disabled, onChange: key => onChange(routeFromKey(key)),
          invalid, describedBy, ref: selectRef },
          h(Option, { value: '', disabled: true }, t('choose')),
          hasRoute && !known ? h(Option, { value: selected }, value.provider + '/' + value.model + (stale ? ' · ' + t('stale') : '')) : null,
          catalog.groups.map(g => h(OptGroup, { key: g.id, label: g.name || g.id }, (g.models || []).map(m =>
            h(Option, { key: routeKey({ provider: g.id, model: m.id }), value: routeKey({ provider: g.id, model: m.id }) },
              m.name + ' · ' + g.id + '/' + m.id)))),
        ),
        stale ? h(Note, { icon: 'info' }, t('staleHint')) : null,
        catalog.loading ? h(Note, { icon: 'info' }, t('modelsLoading')) : null,
        !catalog.loading && catalog.loaded && !catalog.groups.some(g => (g.models || []).length) ? h(Note, { icon: 'info' }, t('modelsEmpty')) : null,
      )
    }
    function containsRoute(catalog, route) {
      return catalog.groups.some(g => g.id === route.provider && (g.models || []).some(m => m.id === route.model))
    }
    // -------------------------------------------------------------------------
    // Version & update block.
    // -------------------------------------------------------------------------
    const UPDATE_ROUTE = '/model-delegation/update'
    const TEAM_MODELS_ROUTE = '/model-delegation/team-models'
    const USAGE_ROUTE = '/model-delegation/usage'
    const REPO_URL = 'https://github.com/WTYJ/dsh-cross-model-subagent'
    const RELEASES_URL = REPO_URL + '/releases'
    const UPDATE_STATUSES = ['ready', 'up-to-date', 'ahead', 'forward', 'unknown-version', 'empty', 'error']

    async function readUpdateResponse(response, t) {
      if (!response || typeof response.status !== 'number') throw new Error(t('updateNetworkError'))
      let data = null
      try { data = await response.json() } catch (_) { data = null }
      if (!response.ok) {
        if (data && typeof data.message === 'string' && data.message) {
          const error = new Error(data.message); error.server = true; throw error
        }
        throw new Error(t('updateHttpError').replace('{status}', String(response.status)))
      }
      if (!data || typeof data !== 'object') throw new Error(t('updateBadResponse'))
      return data
    }

    function updateBadgeText(t, status) {
      switch (status) {
        case 'ready': return t('updateBadgeReady')
        case 'up-to-date': return t('updateBadgeUpToDate')
        case 'ahead':
        case 'forward': return t('updateBadgeAhead')
        case 'unknown-version': return t('updateBadgeUnknown')
        case 'empty': return t('updateBadgeEmpty')
        default: return t('updateBadgeError')
      }
    }
    function updateBadgeColor(status) {
      if (status === 'ready') return C.brand
      if (status === 'up-to-date') return C.ok
      if (status === 'error') return C.error
      if (status === 'ahead' || status === 'forward') return C.warn
      return C.muted
    }
    function truncateNotes(text, max) {
      if (typeof text !== 'string') return ''
      const flat = text.replace(/\s+/g, ' ').trim()
      return flat.length > max ? flat.slice(0, max - 1).trimEnd() + '…' : flat
    }
    const formatCheckedAt = (value) => {
      if (typeof value !== 'string' || !value) return ''
      const date = new Date(value)
      return isNaN(date.getTime()) ? value : date.toLocaleString()
    }
    const isApplySettled = (outcome) => !!outcome && outcome.phase === 'done'

    function releaseNotesUrl(version) {
      return /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version ?? '')
        ? RELEASES_URL + '/tag/v' + encodeURIComponent(version)
        : RELEASES_URL
    }

    function VersionBadge({ t, status }) {
      if (!UPDATE_STATUSES.includes(status)) return null
      return h('span', {
        style: Object.assign({}, S.tag, { color: updateBadgeColor(status) }),
      }, updateBadgeText(t, status))
    }
    function VersionValue({ t, value, placeholder }) {
      const unknown = typeof value !== 'string' || !value
      return unknown
        ? h('span', { style: S.hint }, placeholder || t('updateVersionUnknown'))
        : h('code', { style: S.code }, value)
    }
    function VersionRow({ label, children }) {
      return h('div', null,
        h('dt', { style: S.versionLabel }, label),
        h('dd', { style: S.versionValue }, children))
    }
    function InlineConfirm({ t, question, confirmLabel, busy, onConfirm, onCancel }) {
      const confirmRef = useRef(null)
      const questionId = useId()
      useEffect(() => {
        if (confirmRef.current && typeof confirmRef.current.focus === 'function') confirmRef.current.focus()
      }, [])
      return h('div', { role: 'group', 'aria-labelledby': questionId, style: S.confirmBox,
        onKeyDown: e => { if (e.key === 'Escape') { e.stopPropagation(); onCancel() } } },
        h('p', { id: questionId, style: S.confirmQuestion }, question),
        h('div', { style: S.row },
          h('button', { ref: confirmRef, type: 'button', disabled: busy, className: 'cms-btn-primary',
            onClick: e => { e.stopPropagation(); onConfirm() },
            style: Object.assign({}, S.button, S.primary, busy ? S.disabled : {}) },
            h(Icon, { name: 'check', size: 13 }),
            h('span', null, confirmLabel)),
          h(Button, { disabled: busy, onClick: onCancel, icon: 'reset' }, t('updateCancelConfirm')),
        ),
      )
    }
    function CopyCommand({ t, command }) {
      const [copied, setCopied] = useState(false)
      const [copyError, setCopyError] = useState(false)
      const timer = useRef(null)
      const alive = useRef(false)
      useEffect(() => {
        alive.current = true
        return () => { alive.current = false; clearTimeout(timer.current) }
      }, [])
      const copy = async () => {
        try {
          if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) throw new Error('Clipboard unavailable')
          await navigator.clipboard.writeText(command)
          if (!alive.current) return
          clearTimeout(timer.current)
          setCopied(true); setCopyError(false)
          timer.current = setTimeout(() => { if (alive.current) setCopied(false) }, 1800)
        } catch (_) { if (alive.current) setCopyError(true) }
      }
      return h('div', null,
        h('div', { style: S.copyRow },
          h('code', { style: S.code }, command),
          h('button', { type: 'button', onClick: copy, className: 'cms-btn', style: S.button }, copied ? t('copied') : t('copyCommand'))),
        h(LiveNote, { error: true, icon: 'info', text: copyError ? t('copyFailedManual') : '' }))
    }

    function UpdateSection({ t }) {
      const [state, setState] = useState({ phase: 'loading', data: null, error: '' })
      const [confirming, setConfirming] = useState(false)
      const [installing, setInstalling] = useState(false)
      const [outcome, setOutcome] = useState(null)
      const controller = useRef(null)
      const installButton = useRef(null)
      const restoreInstallFocus = useRef(false)
      useEffect(() => {
        if (!confirming && restoreInstallFocus.current) {
          restoreInstallFocus.current = false
          installButton.current?.focus()
        }
      }, [confirming])

      const runCheck = useCallback(async (force = false) => {
        if (controller.current) return
        const ac = new AbortController()
        controller.current = ac
        setState({ phase: 'loading', data: null, error: '' })
        setConfirming(false)
        try {
          const response = await fetch(UPDATE_ROUTE, {
            method: 'POST', credentials: 'same-origin', cache: 'no-store',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ action: 'check', force }), signal: ac.signal,
          })
          const data = await readUpdateResponse(response, t)
          if (controller.current !== ac) return
          if (data.ok === false) {
            setState({ phase: 'error', data: null, error: (typeof data.message === 'string' && data.message) ? data.message : t('updateCheckFailed') })
          } else {
            setState({ phase: 'ok', data, error: '' })
          }
        } catch (error) {
          if (controller.current !== ac) return
          if (error && error.name === 'AbortError') return
          setState({ phase: 'error', data: null, error: (error && error.message) || t('updateCheckFailed') })
        } finally {
          if (controller.current === ac) controller.current = null
        }
      }, [t])

      const runApply = useCallback(async () => {
        const data = state.data
        if (controller.current || !data?.spec || !data.latestVersion) return
        const ac = new AbortController()
        controller.current = ac
        setConfirming(false)
        setInstalling(true)
        setOutcome(null)
        try {
          const response = await fetch(UPDATE_ROUTE, {
            method: 'POST', credentials: 'same-origin', cache: 'no-store',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ action: 'apply', version: data.latestVersion, spec: data.spec }),
            signal: ac.signal,
          })
          const result = await readUpdateResponse(response, t)
          if (controller.current !== ac) return
          setOutcome({ phase: 'done', application: result.application || (result.ok ? 'applied' : 'failed'), data: result })
          setInstalling(false)
          if (controller.current === ac) controller.current = null
          void runCheck()
          return
        } catch (error) {
          if (controller.current !== ac) return
          if (error && error.name === 'AbortError') return
          setOutcome({ phase: 'done', application: 'failed', data: null, message: (error && error.message) || t('error') })
          setInstalling(false)
        } finally {
          if (controller.current === ac) controller.current = null
        }
      }, [state.data, runCheck, t])

      useEffect(() => {
        void runCheck()
        return () => {
          controller.current?.abort()
          controller.current = null
        }
      }, [])

      const data = state.data || {}
      const status = state.phase === 'ok' ? (UPDATE_STATUSES.includes(data.status) ? data.status : 'error') : null
      const busyCheck = state.phase === 'loading'
      const checkFailed = state.phase === 'error' || status === 'error'
      const checkError = checkFailed ? state.error || data.reason || t('updateCheckFailed') : ''
      const migrate = state.phase === 'ok' && !data.localPreview && typeof data.migrationSpec === 'string'
      const restartPending = isApplySettled(outcome) && outcome.application === 'restart-required'
      const canInstall = !restartPending && state.phase === 'ok' && data.canSelfUpdate === true && data.status === 'ready' && typeof data.spec === 'string' && !!data.latestVersion
      const installDisabled = installing || busyCheck

      const outcomeText = (() => {
        if (!isApplySettled(outcome)) return ''
        const application = outcome.application
        const payload = outcome.data || {}
        const message = payload.message || outcome.message || ''
        if (application === 'applied') return t('updateApplied') + (message ? ' ' + message : '')
        if (application === 'restart-required') return t('updateRestartRequired') + (message ? ' ' + message : '')
        let line = t('updateFailedCancelled')
        if (message) line += ' ' + message
        return line
      })()
      const outcomeError = isApplySettled(outcome) && outcome.application !== 'applied' && outcome.application !== 'restart-required'

      return h(Card, { title: t('updateTitle'), hint: t('updateHint'), icon: 'download', accent: C.chartBlue, headingLevel: 'h3' },
        h('div', { className: 'cms-stack', 'aria-busy': installing ? 'true' : undefined },
          h('dl', { style: S.versionBlock, className: 'cms-versions' },
            h(VersionRow, { label: t('updateCurrentVersion') },
              h(VersionValue, { t, value: busyCheck ? null : data.currentVersion, placeholder: busyCheck ? t('updateVersionPending') : t('updateVersionUnknown') })),
            h(VersionRow, { label: t('updateLatestVersion') },
              h(VersionValue, { t, value: busyCheck ? null : data.latestVersion, placeholder: busyCheck ? t('updateVersionPending') : t('updateVersionUnknown') })),
            h(VersionRow, { label: t('updateStatus') },
              busyCheck ? h('span', { style: S.hint }, t('updateCheckingShort'))
                : status ? h(VersionBadge, { t, status })
                : h('span', { style: S.hint }, t('updateBadgeError'))),
            h(VersionRow, { label: t('updateCheckedAt') },
              h('span', { style: S.hint },
                data.checkedAt ? formatCheckedAt(data.checkedAt) : t('updateCheckedNever')))),

          h(LiveNote, { error: true, icon: 'info', text: checkError }),

          state.phase === 'ok' && data.installed === false
            ? h(Note, { icon: 'info' }, data.message || t('updateNotInstalled')) : null,

          state.phase === 'ok' && status === 'ready' && data.notes
            ? h('p', { style: S.updateNotes, title: data.notes }, t('updateNotes') + truncateNotes(data.notes, 180))
            : null,

          state.phase === 'ok' && (status === 'ahead' || status === 'forward')
            ? h(Note, { icon: 'info' }, t('updateAheadNote')) : null,
          state.phase === 'ok' && status === 'unknown-version'
            ? h(Note, { icon: 'info' }, t('updateUnknownNote')) : null,
          state.phase === 'ok' && status === 'empty'
            ? h(Note, { icon: 'info' }, t('updateEmptyNote')) : null,

          migrate
            ? h('div', { className: 'cms-stack-sm' },
              h(Note, { icon: 'info' }, t('updateMigrateIntro')),
              h(CopyCommand, { t, command: 'dsh plugin add ' + data.migrationSpec }),
              h('p', { style: S.hint }, t('updateMigrateAfter')))
            : null,

          status === 'ready' && !canInstall && !migrate && !data.localPreview && data.reason
            ? h(Note, { icon: 'info' }, data.reason) : null,

          h('div', { style: S.row },
            canInstall
              ? (confirming
                ? h(InlineConfirm, {
                  t,
                  question: t('updateConfirmQuestion').replace('{version}', String(data.latestVersion)),
                  confirmLabel: installing ? t('updateInstalling') : t('updateConfirmInstall'),
                  busy: installDisabled,
                  onConfirm: () => { void runApply() },
                  onCancel: () => { restoreInstallFocus.current = true; setConfirming(false) },
                })
                : h('button', { ref: installButton, type: 'button', disabled: installDisabled, 'aria-busy': installing ? 'true' : undefined,
                  className: 'cms-btn-primary', onClick: () => setConfirming(true),
                  style: Object.assign({}, S.button, S.primary, installDisabled ? S.disabled : {}) },
                  h(Icon, { name: 'download', size: 13 }),
                  h('span', null, t('updateInstallButton').replace('{version}', String(data.latestVersion)))))
              : null,
            h(Button, { disabled: installDisabled, onClick: () => { void runCheck(true) }, icon: 'refresh' },
              installing ? t('updateInstalling') : busyCheck ? t('updateCheckingShort') : (checkFailed ? t('updateRetry') : t('updateRecheck'))),
            h('a', { href: releaseNotesUrl(data.latestVersion || data.currentVersion), target: '_blank', rel: 'noopener noreferrer', style: S.link }, t('updateReleaseLink')),
          ),

          h(LiveNote, { ok: !installing && !outcomeError, error: outcomeError,
            icon: installing || outcomeError ? 'info' : 'check', text: installing ? t('updateInstalling') : outcomeText }),
        ),
      )
    }

    function useEditor(scope, snap, readValue, setBusy, t) {
      const [edit, setEdit] = useState(null)
      const [invalid, setInvalid] = useState(false)
      const [saving, setSaving] = useState(false)
      const [message, setMessage] = useState('')
      const [warning, setWarning] = useState('')
      const [error, setError] = useState('')
      const lock = useRef(false)
      const timer = useRef(null)
      const alive = useRef(true)
      useEffect(() => {
        alive.current = true
        return () => { alive.current = false; clearTimeout(timer.current) }
      }, [])
      const clearTimer = () => { if (timer.current) { clearTimeout(timer.current); timer.current = null } }
      const showSuccess = text => {
        clearTimer()
        setMessage(text)
        timer.current = setTimeout(() => { if (alive.current) setMessage('') }, 3000)
      }
      const current = readValue(snap.value || {})
      const value = edit ? edit.value : current
      const dirty = isDirty(edit)
      const change = next => {
        setEdit(previous => beginEdit(previous, current, snap.revision, next))
        setInvalid(false); setMessage(''); setWarning(''); setError('')
      }
      const discard = useCallback(() => {
        clearTimer(); setEdit(null); setInvalid(false); setMessage(''); setWarning(''); setError('')
      }, [])
      const save = async ops => {
        if (!dirty || lock.current || !edit || edit.revision === undefined || edit.revision !== snap.revision) return
        lock.current = true; setSaving(true); setBusy(true); setInvalid(false); setError(''); setMessage(''); setWarning('')
        try {
          if (!acceptedWrite(await scope.mutate(ops, edit.revision))) { setError(t('refused')); return }
          setEdit(null); showSuccess(t('saved'))
        } catch (error) { setError(error && error.message || t('error')) }
        finally { lock.current = false; setSaving(false); setBusy(false) }
      }
      const directMutate = async ops => {
        if (lock.current || snap.revision === undefined) return
        lock.current = true; setSaving(true); setBusy(true); setInvalid(false); setError(''); setMessage(''); setWarning('')
        try {
          if (!acceptedWrite(await scope.mutate(ops, snap.revision))) { setError(t('refused')); return }
          setEdit(null); showSuccess(t('saved'))
        } catch (error) { setError(error && error.message || t('error')) }
        finally { lock.current = false; setSaving(false); setBusy(false) }
      }
      const conflict = dirty && edit.revision !== snap.revision
      const overlap = conflict && draftOverlaps(edit, current)
      const rebase = () => {
        setEdit(previous => previous && rebaseDraft(previous, current, snap.revision))
        setInvalid(false)
        setError('')
        setWarning(t('rebased'))
      }
      return { value, baseline: edit?.baseline, dirty, invalid, setInvalid, saving, change, discard, save, directMutate, conflict, overlap, rebase, message, warning, error, setError }
    }
    function EditorFooter({ editor, t, disabled }) {
      const showBar = editor.dirty || editor.saving || editor.conflict
      return h(React.Fragment, null,
        editor.conflict ? h(Note, { icon: 'info' }, t(editor.overlap ? 'overlappingConflict' : 'conflict')) : null,
        h(LiveNote, { error: true, icon: 'info', text: editor.error }),
        h(LiveNote, { ok: true, icon: 'check', text: editor.message }),
        h(LiveNote, { icon: 'info', text: editor.warning }),
        showBar ? h('div', { style: S.row },
          h('button', { type: 'submit', disabled: disabled || editor.saving || editor.conflict || !editor.dirty,
            className: 'cms-btn-primary',
            style: Object.assign({}, S.button, S.primary, disabled || editor.saving || editor.conflict || !editor.dirty ? S.disabled : {}) },
            h(Icon, { name: 'save', size: 13 }), h('span', null, t(editor.saving ? 'saving' : 'save'))),
          h(Button, { disabled: editor.saving || !editor.dirty, onClick: editor.discard }, t('discard')),
          editor.conflict ? h(Button, { disabled: disabled || editor.saving, onClick: editor.rebase }, t('rebase')) : null,
          editor.dirty && !editor.conflict ? h('span', { style: S.hint }, t('dirty')) : null,
        ) : null,
      )
    }

    function ReasoningSelect({ t, catalog, route, value, disabled, onChange, label, defaultLabel, hint }) {
      const info = reasoningChoicesFor(catalog, route)
      const defaultEntry = info.defaultEffort ? info.efforts.find(e => e.id === info.defaultEffort) : null
      const baseDefault = defaultLabel || (info.defaultEffort
        ? t('reasoningEffortModelDefaultNamed').replace('{effort}', defaultEntry?.name || info.defaultEffort)
        : t('reasoningEffortModelDefault'))
      const incompatible = !!value && catalog.loaded && info.knownModel && (!info.supported || !info.efforts.some(e => e.id === value))
      const known = !value || info.efforts.some(e => e.id === value)
      if (catalog.loaded && info.knownModel && !info.supported && !value) {
        return h('p', { style: S.hint }, t('reasoningEffortUnsupported'))
      }
      return h('div', { className: 'cms-stack-sm' },
        h(Select, { label, value, disabled, onChange },
          h(Option, { value: '' }, baseDefault),
          value && !known ? h(Option, { value }, value + ' · ' + t(incompatible ? 'reasoningEffortIncompatibleShort' : 'stale')) : null,
          info.efforts.map(effort => h(Option, { key: effort.id, value: effort.id }, effortOptionLabel(effort)))),
        incompatible ? h(Note, { icon: 'info' }, t('reasoningEffortIncompatible').replace('{effort}', value)) : null,
        !incompatible && hint ? h('p', { style: S.hint }, hint) : null)
    }

    function GlobalSection({ scope, snap, pluginScope, pluginSnap, t, catalog, blocked, pluginBlocked, missing, pluginMissing, setBusy }) {
      const editor = useEditor(scope, snap, defaultValue, setBusy, t)
      const effortEditor = useEditor(pluginScope, pluginSnap, defaultReasoningValue, setBusy, t)
      const value = editor.value
      const saved = defaultValue(snap.value || {})
      const savedEffort = defaultReasoningValue(pluginSnap?.value || {})
      const activeBase = saved.routingEnabled ? saved.defaultProvider + '/' + saved.defaultModel : t('parent')
      const activeText = savedEffort ? activeBase + ' · ' + t('reasoningEffortActive').replace('{effort}', savedEffort) : activeBase
      const modelRef = useRef(null)
      const modelHelpId = useId()
      const titleId = useId()
      const currentRoute = value.routingEnabled && value.defaultProvider && value.defaultModel
        ? { provider: value.defaultProvider, model: value.defaultModel } : null
      const combinedDirty = editor.dirty || effortEditor.dirty
      const combinedSaving = editor.saving || effortEditor.saving
      const combinedConflict = editor.conflict || effortEditor.conflict
      const submit = async () => {
        if (blocked && pluginBlocked) return
        if (editor.dirty && value.routingEnabled && !containsRoute(catalog, { provider: value.defaultProvider, model: value.defaultModel })) {
          editor.setInvalid(true)
          if (modelRef.current && typeof modelRef.current.focus === 'function') modelRef.current.focus()
          return
        }
        if (editor.dirty && !blocked) {
          const ops = globalOps(editor.baseline, value)
          if (ops.length) await editor.save(ops)
        }
        if (effortEditor.dirty && !pluginBlocked) {
          await effortEditor.save([{ op: 'set', path: ['defaultReasoningEffort'], value: effortEditor.value }])
        }
      }
      const changeRoute = route => {
        editor.change(Object.assign({}, value, { defaultProvider: route.provider, defaultModel: route.model }))
        const nextEffort = compatibleEffort(catalog, route, effortEditor.value)
        if (nextEffort !== effortEditor.value) effortEditor.change(nextEffort)
      }
      const discardAll = () => { editor.discard(); effortEditor.discard() }
      const rebaseAll = () => { if (editor.conflict) editor.rebase(); if (effortEditor.conflict) effortEditor.rebase() }
      const combinedEditor = {
        dirty: combinedDirty,
        saving: combinedSaving,
        conflict: combinedConflict,
        overlap: editor.overlap || effortEditor.overlap,
        error: editor.error || effortEditor.error,
        message: editor.message || effortEditor.message,
        warning: editor.warning || effortEditor.warning,
        discard: discardAll,
        rebase: rebaseAll,
      }
      return h(Card, { title: t('globalTitle'), titleId, hint: t('globalHint'), icon: 'cpu', accent: C.accent, headingLevel: 'h3' },
        missing ? h(Note, { icon: 'info' }, t('nativeUnavailable')) : null,
        !missing && snap.status === 'ready'
          ? h('p', { style: S.effective }, t('effective'), h('strong', { className: 'cms-saved' }, activeText))
          : null,
        h('form', { className: 'cms-stack', 'aria-labelledby': titleId, onSubmit: e => { e.preventDefault(); void submit() }, noValidate: true },
          h(Toggle, { label: t('enable'), hint: value.routingEnabled ? undefined : t('off'), checked: value.routingEnabled, disabled: blocked,
            onChange: enabled => { editor.change(Object.assign({}, value, { routingEnabled: enabled })) } }),
          value.routingEnabled
            ? h(ModelPicker, { t, catalog, label: t('model'), value: { provider: value.defaultProvider, model: value.defaultModel }, disabled: blocked,
              onChange: changeRoute, invalid: editor.invalid, describedBy: modelHelpId, selectRef: modelRef })
            : null,
          !pluginMissing ? h(ReasoningSelect, {
            t, catalog, route: currentRoute, value: effortEditor.value, disabled: pluginBlocked,
            onChange: effortEditor.change,
            label: t('reasoningEffortLabel'),
            defaultLabel: !value.routingEnabled ? t('reasoningEffortInheritParent') : undefined,
            hint: !value.routingEnabled && effortEditor.value ? t('reasoningEffortParentHint') : undefined,
          }) : null,
          h('span', { id: modelHelpId, role: 'status', className: 'cms-field-error', hidden: !editor.invalid }, editor.invalid ? t('needModel') : ''),
          h(EditorFooter, { editor: combinedEditor, t, disabled: blocked && pluginBlocked }),
        ),
      )
    }

    function AllowlistSection({ scope, snap, t, catalog, blocked, missing, setBusy }) {
      const editor = useEditor(scope, snap, allowlistValue, setBusy, t)
      const value = editor.value
      const titleId = useId()
      const selectedKeys = useMemo(() => new Set(value.allowedModels.map(routeKey)), [value.allowedModels])
      const catalogKeys = useMemo(() => {
        const set = new Set()
        for (const group of catalog.groups) {
          for (const model of group.models || []) set.add(routeKey({ provider: group.id, model: model.id }))
        }
        return set
      }, [catalog.groups])
      const unavailableSaved = useMemo(
        () => value.allowedModels.filter(route => !catalogKeys.has(routeKey(route))),
        [value.allowedModels, catalogKeys],
      )
      const submit = () => {
        if (blocked) return
        if (value.enabled && value.allowedModels.length === 0) {
          editor.setInvalid(true)
          return
        }
        if (editor.dirty) {
          const ops = allowlistOps(editor.baseline, value)
          if (ops.length) void editor.save(ops)
        }
      }
      const toggleRoute = route => {
        editor.change({ ...value, allowedModels: toggleAllowedRoute(value.allowedModels, route) })
      }
      return h(Card, { title: t('allowlistTitle'), titleId, hint: t('allowlistHint'), icon: 'checklist', accent: C.violet, headingLevel: 'h3' },
        missing ? h(Note, { icon: 'info' }, t('nativeUnavailable')) : null,
        h('form', { className: 'cms-stack', 'aria-labelledby': titleId, onSubmit: e => { e.preventDefault(); submit() }, noValidate: true },
          h(Toggle, { label: t('allowlistToggle'), hint: value.enabled ? undefined : t('allowlistOff'), checked: value.enabled, disabled: blocked,
            onChange: enabled => { editor.change({ ...value, enabled }) } }),
          value.enabled ? h(React.Fragment, null,
            catalog.loading ? h(Note, { icon: 'info' }, t('modelsLoading')) : null,
            !catalog.loading && catalog.loaded && !catalog.groups.some(g => (g.models || []).length) && unavailableSaved.length === 0
              ? h(Note, { icon: 'info' }, t('modelsEmpty')) : null,
            (catalog.groups.some(g => (g.models || []).length) || unavailableSaved.length > 0)
              ? h('fieldset', { style: S.fieldset },
                h('legend', { style: S.legend }, t('allowlistLegend')),
                h('div', { className: 'cms-allowlist-scroll' },
                  catalog.groups.filter(g => (g.models || []).length > 0).map(group =>
                    h('div', { key: group.id, className: 'cms-model-group' },
                      h('div', { style: S.providerHeading }, group.name || group.id),
                      (group.models || []).map(model => {
                        const route = { provider: group.id, model: model.id }
                        const key = routeKey(route)
                        const checked = selectedKeys.has(key)
                        return h('label', { key, className: 'cms-model-row', 'data-checked': checked ? 'true' : 'false', style: blocked ? S.disabled : undefined },
                          h('input', { type: 'checkbox', className: 'cms-model-checkbox', checked, disabled: blocked,
                            onChange: () => toggleRoute(route) }),
                          h('span', { className: 'cms-model-meta' },
                            h('span', { className: 'cms-model-name' }, model.name || model.id),
                            h('span', { className: 'cms-model-route' }, group.id + '/' + model.id)))
                      }))),
                  unavailableSaved.length > 0
                    ? h('div', { className: 'cms-model-group' },
                      h('div', { style: S.providerHeading }, t('allowlistUnavailableGroup')),
                      unavailableSaved.map(route => {
                        const key = routeKey(route)
                        return h('label', { key, className: 'cms-model-row', 'data-checked': 'true', style: blocked ? S.disabled : undefined },
                          h('input', { type: 'checkbox', className: 'cms-model-checkbox', checked: true, disabled: blocked,
                            onChange: () => toggleRoute(route) }),
                          h('span', { className: 'cms-model-meta' },
                            h('span', { className: 'cms-model-name' }, route.provider + '/' + route.model),
                            h('span', { className: 'cms-model-route' }, t('stale'))))
                      })) : null))
              : null,
            h('span', { role: 'status', className: 'cms-field-error', hidden: !editor.invalid }, editor.invalid ? t('allowlistRequired') : ''),
          ) : null,
          h(EditorFooter, { editor, t, disabled: blocked }),
        ),
      )
    }

    function LimitsSection({ scope, snap, t, blocked, missing, setBusy }) {
      const editor = useEditor(scope, snap, limitsValue, setBusy, t)
      const value = editor.value
      const titleId = useId()
      const depthId = useId()
      const activeId = useId()
      const depthInvalid = parseLimit(value.maxDepth, 0) === null
      const activeInvalid = parseLimit(value.maxActiveSubagents, 1) === null
      const userOverride = snap.user && typeof snap.user === 'object' ? snap.user : {}
      const submit = () => {
        if (blocked) return
        if (depthInvalid || activeInvalid) { editor.setInvalid(true); return }
        if (editor.dirty) {
          const ops = limitsOps(editor.baseline, value)
          if (ops && ops.length) void editor.save(ops)
        }
      }
      return h(Card, { title: t('limitsTitle'), titleId, hint: t('limitsHint'), icon: 'gauge', accent: C.chartBlue, headingLevel: 'h3' },
        missing ? h(Note, { icon: 'info' }, t('limitsUnavailable')) : null,
        h('form', { className: 'cms-stack', 'aria-labelledby': titleId, onSubmit: e => { e.preventDefault(); submit() }, noValidate: true },
          h('div', { className: 'cms-limits-grid' },
            h('div', { style: S.field },
              h('div', { style: S.fieldHeader },
                h('label', { htmlFor: depthId, style: S.fieldLabel }, t('maxDepthLabel')),
                Object.hasOwn(userOverride, 'maxDepth') && !editor.dirty
                  ? h('button', { type: 'button', className: 'cms-link-btn', disabled: blocked || editor.saving,
                    style: Object.assign({}, S.linkButton, blocked || editor.saving ? S.disabled : {}),
                    onClick: () => { void editor.directMutate([{ op: 'unset', path: ['maxDepth'] }]) } }, t('resetDefault'))
                  : null),
              h('input', { id: depthId, type: 'number', min: 0, step: 1, inputMode: 'numeric',
                value: value.maxDepth, disabled: blocked, style: S.textInput,
                'aria-invalid': depthInvalid ? 'true' : undefined,
                onChange: e => editor.change({ ...value, maxDepth: e.target.value }) }),
              h('p', { style: S.hint }, t('maxDepthHint')),
              depthInvalid ? h('span', { role: 'status', className: 'cms-field-error' }, t('maxDepthInvalid')) : null),
            h('div', { style: S.field },
              h('div', { style: S.fieldHeader },
                h('label', { htmlFor: activeId, style: S.fieldLabel }, t('maxActiveLabel')),
                Object.hasOwn(userOverride, 'maxActiveSubagents') && !editor.dirty
                  ? h('button', { type: 'button', className: 'cms-link-btn', disabled: blocked || editor.saving,
                    style: Object.assign({}, S.linkButton, blocked || editor.saving ? S.disabled : {}),
                    onClick: () => { void editor.directMutate([{ op: 'unset', path: ['maxActiveSubagents'] }]) } }, t('resetDefault'))
                  : null),
              h('input', { id: activeId, type: 'number', min: 1, step: 1, inputMode: 'numeric',
                value: value.maxActiveSubagents, disabled: blocked, style: S.textInput,
                'aria-invalid': activeInvalid ? 'true' : undefined,
                onChange: e => editor.change({ ...value, maxActiveSubagents: e.target.value }) }),
              h('p', { style: S.hint }, t('maxActiveHint')),
              activeInvalid ? h('span', { role: 'status', className: 'cms-field-error' }, t('maxActiveInvalid')) : null)),
          h(EditorFooter, { editor, t, disabled: blocked || depthInvalid || activeInvalid }),
        ),
      )
    }

    function SessionTeamSection({ ctx, t, rows, sessionsLoading, refreshKey, navigation }) {
      const requestedSession = useSource(navigation)
      const [chosen, setChosen] = useState(() => requestedSession?.sessionId ?? '')
      const activeId = chosen || (rows.find(row => row.current) || rows[0] || {}).id || ''
      const selectedRow = rows.find(row => row.id === activeId)
      const [fetched, setFetched] = useState(null)
      const [pending, setPending] = useState(false)
      const [confirmDisable, setConfirmDisable] = useState(false)
      const [message, setMessage] = useState('')
      const [error, setError] = useState('')
      const alive = useRef(true)
      const timer = useRef(null)
      const titleId = useId()
      useEffect(() => {
        alive.current = true
        return () => { alive.current = false; clearTimeout(timer.current) }
      }, [])
      useEffect(() => {
        if (!requestedSession) return
        setChosen(requestedSession.sessionId)
        setConfirmDisable(false)
        navigation.consume(requestedSession)
      }, [requestedSession, navigation])
      useEffect(() => {
        setConfirmDisable(false)
        setMessage('')
        setError('')
        if (!activeId) return
        let cancelled = false
        void ctx.remote.session.projections({ sessionId: activeId }).then(res => {
          if (cancelled || !alive.current) return
          if (res?.ok && res.value?.values) {
            const values = res.value.values
            setFetched({
              sessionId: activeId,
              teamEnabled: values.agentTeam?.enabled === true,
              hasModelRequest: values.modelSelection ? values.modelSelection.lastUsed !== null : false,
            })
          }
        }).catch(() => {})
        return () => { cancelled = true }
      }, [ctx, activeId, refreshKey])

      const agentTeamsRemote = ctx.get('remote:agentTeams') ?? ctx.get('remote.agentTeams')
      if (typeof agentTeamsRemote?.setEnabled !== 'function') return null

      const teamEnabled = selectedRow?.teamEnabled !== null && selectedRow?.teamEnabled !== undefined
        ? selectedRow.teamEnabled
        : (fetched?.sessionId === activeId ? fetched.teamEnabled : null)
      const hasModelRequest = selectedRow?.hasModelRequest !== null && selectedRow?.hasModelRequest !== undefined
        ? selectedRow.hasModelRequest
        : (fetched?.sessionId === activeId ? fetched.hasModelRequest : false)

      const applyToggle = async nextEnabled => {
        if (!activeId || pending) return
        setPending(true); setConfirmDisable(false); setMessage(''); setError('')
        try {
          const res = await agentTeamsRemote.setEnabled(activeId, nextEnabled)
          if (!alive.current) return
          if (!res?.ok) {
            setError(res?.error?.message || t('error'))
          } else {
            setFetched(previous => ({
              sessionId: activeId,
              teamEnabled: nextEnabled,
              hasModelRequest: previous?.sessionId === activeId ? previous.hasModelRequest : hasModelRequest,
            }))
            clearTimeout(timer.current)
            setMessage(t('sessionTeamUpdated'))
            timer.current = setTimeout(() => { if (alive.current) setMessage('') }, 3000)
          }
        } catch (failure) {
          if (alive.current) setError(failure?.message || t('error'))
        } finally {
          if (alive.current) setPending(false)
        }
      }

      const requestToggle = () => {
        if (teamEnabled === null || pending) return
        if (teamEnabled && hasModelRequest) {
          setConfirmDisable(true)
          return
        }
        void applyToggle(!teamEnabled)
      }

      const titleCounts = new Map()
      for (const row of rows) titleCounts.set(row.title, (titleCounts.get(row.title) || 0) + 1)

      return h(Card, { title: t('sessionTeamTitle'), titleId, hint: t('sessionTeamHint'), icon: 'session', accent: C.accent, headingLevel: 'h3' },
        sessionsLoading ? h(Note, { icon: 'info' }, t('sessionLoading')) : null,
        !sessionsLoading && !rows.length ? h(Note, { icon: 'info' }, t('noSession')) : null,
        rows.length ? h('div', { className: 'cms-stack' },
          h(Select, { label: t('target'), value: activeId, disabled: pending, onChange: id => { setChosen(id) } },
            rows.map(row => {
              const shortId = row.id.replace(/^session-/, '').slice(0, 8)
              const title = titleCounts.get(row.title) > 1 ? shortId + ' · ' + row.title : row.title
              return h(Option, { key: row.id, value: row.id }, row.current ? t('current') + ' · ' + title : title)
            })),
          activeId ? h('div', { style: S.row },
            h('span', { style: { ...S.effective, display: 'inline-flex', alignItems: 'center', gap: '6px' } },
              t('sessionTeamState'),
              h('span', { className: teamEnabled === true ? 'cms-pill cms-pill-ok' : 'cms-pill' },
                teamEnabled === null ? t('sessionTeamLoading') : t(teamEnabled ? 'sessionTeamOn' : 'sessionTeamOff'))),
            !confirmDisable
              ? h(Button, { primary: teamEnabled === false, disabled: pending || teamEnabled === null, onClick: requestToggle },
                t(teamEnabled ? 'sessionTeamDisable' : 'sessionTeamEnable'))
              : null) : null,
          confirmDisable
            ? h(InlineConfirm, {
              t,
              question: t('sessionTeamConfirmDisable'),
              confirmLabel: t('sessionTeamConfirmAction'),
              busy: pending,
              onConfirm: () => { void applyToggle(false) },
              onCancel: () => setConfirmDisable(false),
            })
            : null,
          h(LiveNote, { ok: true, icon: 'check', text: message }),
          h(LiveNote, { error: true, icon: 'info', text: error }),
        ) : null,
      )
    }

    async function fetchModelSummary(route, query, signal) {
      const controller = new AbortController()
      const onAbort = () => controller.abort()
      if (signal) {
        if (signal.aborted) return null
        signal.addEventListener('abort', onAbort, { once: true })
      }
      const timer = setTimeout(() => controller.abort(), 6500)
      try {
        const response = await fetch(route + '?' + query, {
          method: 'POST', credentials: 'same-origin', cache: 'no-store',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: '{}',
          signal: controller.signal,
        })
        let data = null
        try { data = await response.json() } catch {}
        if (response.ok && data) return data
        const detail = typeof data?.error === 'string' && data.error ? 'HTTP ' + response.status + ': ' + data.error : 'HTTP ' + response.status
        return { ok: false, status: response.status, error: detail }
      } catch (err) {
        if (signal?.aborted) return null
        return { ok: false, status: 0, error: controller.signal.aborted ? 'timeout' : (err?.message || 'network') }
      } finally {
        clearTimeout(timer)
        if (signal) signal.removeEventListener('abort', onAbort)
      }
    }

    function useDelegationUsage(sessionId, active, refreshKey) {
      const [state, setState] = useState({ phase: 'idle', sessionId: '', data: null, error: '' })
      useEffect(() => {
        if (!active || !sessionId) return
        const controller = new AbortController()
        let timer = null
        let first = true
        async function load() {
          if (first) setState(prev => ({ phase: 'loading', sessionId, data: prev.sessionId === sessionId ? prev.data : null, error: '' }))
          first = false
          const data = await fetchModelSummary(USAGE_ROUTE, new URLSearchParams({ sessionId }), controller.signal)
          if (controller.signal.aborted) return
          if (data?.ok) {
            setState({ phase: 'ready', sessionId, data, error: '' })
            if (data.offload?.runningCount > 0 || data.root?.running || data.autoReview?.runningCount > 0) {
              timer = setTimeout(() => { void load() }, 3500)
            }
          } else {
            setState(prev => ({ phase: 'error', sessionId, data: prev.sessionId === sessionId ? prev.data : null, error: data?.error || '' }))
          }
        }
        void load()
        return () => { controller.abort(); clearTimeout(timer) }
      }, [sessionId, active, refreshKey])
      return state.sessionId === sessionId ? state : { phase: active && sessionId ? 'loading' : 'idle', sessionId, data: null, error: '' }
    }

    function usageBreakdownTitle(t, totals) {
      if (!totals) return ''
      return t('usageBreakdownTip')
        .replace('{in}', formatTokensCompact(totals.uncachedInputTokens))
        .replace('{read}', formatTokensCompact(totals.cacheReadTokens))
        .replace('{write}', formatTokensCompact(totals.cacheWriteTokens))
        .replace('{out}', formatTokensCompact(totals.outputTokens))
    }

    function ObservatorySection({ t, rows, sessionsLoading, refreshKey, navigation }) {
      const requestedSession = useSource(navigation)
      const [chosen, setChosen] = useState(() => requestedSession?.sessionId ?? '')
      const [localRefresh, setLocalRefresh] = useState(0)
      const activeId = chosen || (rows.find(row => row.current) || rows[0] || {}).id || ''
      const titleId = useId()
      useEffect(() => {
        if (!requestedSession) return
        setChosen(requestedSession.sessionId)
      }, [requestedSession])
      const usage = useDelegationUsage(activeId, !!activeId, refreshKey + localRefresh)
      const data = usage.data
      const titleCounts = new Map()
      for (const row of rows) titleCounts.set(row.title, (titleCounts.get(row.title) || 0) + 1)

      const childShare = data?.offload?.totalShare ?? 0
      const rootShare = data?.totals?.all?.totalTokens > 0 ? Math.max(0, 100 - childShare) : 0
      const autoReview = data?.autoReview
      const hasAutoReview = (autoReview?.calls || 0) > 0
      const hasReviewIssues = (autoReview?.failedCount || 0) > 0 || (autoReview?.fallbackCount || 0) > 0
      const hasData = !!data && (data.totals.all.totalTokens > 0 || data.children.length > 0 || hasAutoReview)
      const modelColors = buildModelColorMap(data)
      const allRoutes = data
        ? [...(data.byModel || []), ...(data.autoReview?.byModel || []), data.root?.route, ...(data.children || []).map(c => c.route)].filter(Boolean)
        : []

      return h(Card, { title: t('usageCardTitle'), titleId, hint: t('usageCardHint'), icon: 'chart', accent: C.accent, wide: true, headingLevel: 'h3' },
        sessionsLoading ? h(Note, { icon: 'info' }, t('sessionLoading')) : null,
        !sessionsLoading && !rows.length ? h(Note, { icon: 'info' }, t('noSession')) : null,
        rows.length ? h('div', { className: 'cms-stack' },
          h('div', { style: S.row },
            h('div', { style: { flex: '1 1 240px', minWidth: 0 } },
              h(Select, { label: t('target'), value: activeId, disabled: false, onChange: id => setChosen(id) },
                rows.map(row => {
                  const shortId = row.id.replace(/^session-/, '').slice(0, 8)
                  const title = titleCounts.get(row.title) > 1 ? shortId + ' · ' + row.title : row.title
                  return h(Option, { key: row.id, value: row.id }, row.current ? t('current') + ' · ' + title : title)
                }))),
            h('div', { style: { alignSelf: 'end' } },
              h(Button, { icon: 'refresh', disabled: usage.phase === 'loading', onClick: () => setLocalRefresh(k => k + 1) },
                t(usage.phase === 'loading' ? 'refreshing' : 'refreshAction')))),
          usage.phase === 'loading' && !data ? h(Note, { icon: 'info' }, t('usageLoading')) : null,
          usage.phase === 'error' && !data ? h(Note, { error: true, icon: 'info' }, t('usageError') + (usage.error ? ' (' + usage.error + ')' : '')) : null,
          data && !hasData ? h(Note, { icon: 'info' }, t('usageEmpty')) : null,
          hasData ? h('div', { className: 'cms-stack' },
            h('div', { className: 'cms-kpi-grid' },
              h('div', { className: 'cms-kpi', title: usageBreakdownTitle(t, data.totals.all) },
                h('span', { className: 'cms-kpi-label' }, t('usageMetricTotal')),
                h('span', { className: 'cms-kpi-val' }, formatTokensCompact(data.totals.all.totalTokens))),
              h('div', { className: 'cms-kpi', title: t('usageMetricEffectiveHint') },
                h('span', { className: 'cms-kpi-label' }, t('usageMetricEffective')),
                h('span', { className: 'cms-kpi-val' }, formatTokensCompact(data.totals.all.effectiveTokens))),
              h('div', { className: 'cms-kpi', title: data.offload.effectiveShare !== null ? t('usageEffectiveShare').replace('{share}', String(data.offload.effectiveShare)) : '' },
                h('span', { className: 'cms-kpi-label' }, t('usageMetricOffload')),
                h('span', { className: 'cms-kpi-val', style: data.offload.totalShare !== null ? { color: C.accent } : undefined }, data.offload.totalShare !== null ? data.offload.totalShare + '%' : '—')),
              h('div', { className: 'cms-kpi' },
                h('span', { className: 'cms-kpi-label' }, t('usageMetricChildren')),
                h('span', { className: 'cms-kpi-val', style: data.offload.childCount > 0 ? { color: C.ok } : undefined }, String(data.offload.childCount)))),

            data.totals.all.totalTokens > 0 ? h('div', { className: 'cms-stack-sm' },
              h('div', { className: 'cms-bar', 'aria-hidden': true },
                h('div', { className: 'cms-bar-root', style: { width: rootShare + '%' } }),
                h('div', { className: 'cms-bar-child', style: { width: childShare + '%' } })),
              h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '8px', fontSize: type.meta, color: C.muted } },
                h('span', null, t('usageRootRole') + ' ' + formatTokensCompact(data.totals.root.totalTokens)),
                h('span', null, data.offload.effectiveShare !== null
                  ? t('usageEffectiveShare').replace('{share}', String(data.offload.effectiveShare))
                  : t('usageNoChildren')))) : null,

            data.byModel.length > 0 ? h('div', { className: 'cms-obs-box' },
              h('div', { className: 'cms-obs-head' },
                h('span', { className: 'cms-obs-title' },
                  h('span', { style: { color: C.accent, display: 'inline-flex' } }, h(Icon, { name: 'layers', size: 13 })),
                  h('span', null, t('usageByModel'))),
                h('span', { className: 'cms-obs-summary' }, String(data.byModel.length))),
              h('div', { className: 'cms-tbl-head cms-tbl-grid-model' },
                h('span', null, t('usageColModel')),
                h('span', { className: 'cms-tbl-num cms-tbl-col-opt' }, t('usageColUncached')),
                h('span', { className: 'cms-tbl-num' }, t('usageColTokens')),
                h('span', { className: 'cms-tbl-num' }, t('usageColShare'))),
              data.byModel.map(item => {
                const color = modelColors.get(routeKey(item))
                return h('div', { key: routeKey(item), className: 'cms-tbl-row-wrap', title: usageBreakdownTitle(t, item.totals) },
                  h('div', { className: 'cms-tbl-grid-model', style: { display: 'grid', alignItems: 'center', gap: '10px' } },
                    h('div', { className: 'cms-usage-left' },
                      h('span', { className: 'cms-swatch', style: { background: color } }),
                      h('span', { className: 'cms-usage-name' }, item.provider + '/' + item.model)),
                    h('span', { className: 'cms-tbl-num cms-tbl-col-opt' }, formatTokensCompact(item.totals.effectiveTokens)),
                    h('span', { className: 'cms-tbl-tok' }, formatTokensCompact(item.totals.totalTokens)),
                    h('span', { className: 'cms-tbl-num' }, item.share !== null ? item.share + '%' : '—')),
                  item.share !== null ? h('div', { className: 'cms-sharebar', 'aria-hidden': true },
                    h('div', { className: 'cms-sharefill', style: { width: Math.max(2, item.share) + '%', background: color } })) : null)
              })) : null,

            hasAutoReview ? h('div', { className: 'cms-obs-box cms-obs-review' },
              h('div', { className: 'cms-obs-head', title: usageBreakdownTitle(t, autoReview.totals) },
                h('span', { className: 'cms-obs-title', style: { color: C.warn } },
                  h(Icon, { name: 'eye', size: 13 }),
                  autoReview.runningCount > 0 ? h('span', { className: 'cms-dot-live' }) : null,
                  h('span', null, t('usageAutoReview'))),
                h('span', { className: 'cms-obs-summary' },
                  h('span', null, t('usageAutoReviewCalls').replace('{count}', String(autoReview.calls))),
                  autoReview.fallbackCount > 0 ? h(React.Fragment, null,
                    h('span', { className: 'cms-obs-sep' }, '·'),
                    h('span', { className: 'cms-obs-warn' }, t('usageAutoReviewFallback').replace('{count}', String(autoReview.fallbackCount)))) : null,
                  autoReview.failedCount > 0 ? h(React.Fragment, null,
                    h('span', { className: 'cms-obs-sep' }, '·'),
                    h('span', { className: 'cms-obs-err' }, t('usageAutoReviewFailed').replace('{count}', String(autoReview.failedCount)))) : null,
                  autoReview.totals.effectiveTokens > 0 ? h(React.Fragment, null,
                    h('span', { className: 'cms-obs-sep' }, '·'),
                    h('span', null, t('usageAutoReviewEffective').replace('{tokens}', formatTokensCompact(autoReview.totals.effectiveTokens)))) : null,
                  formatDurationCompact(autoReview.durationMs) ? h(React.Fragment, null,
                    h('span', { className: 'cms-obs-sep' }, '·'),
                    h('span', null, formatDurationCompact(autoReview.durationMs))) : null,
                  h('span', { className: 'cms-obs-sep' }, '·'),
                  h('span', { className: 'cms-obs-total' }, formatTokensCompact(autoReview.totals.totalTokens)))),
              autoReview.byModel.length > 0 ? h(React.Fragment, null,
                h('div', { className: hasReviewIssues ? 'cms-tbl-head cms-tbl-grid-review-issues' : 'cms-tbl-head cms-tbl-grid-review' },
                  h('span', null, t('usageColModel')),
                  h('span', { className: 'cms-tbl-num' }, t('usageColCalls')),
                  hasReviewIssues ? h('span', { className: 'cms-tbl-num' }, t('usageColIssues')) : null,
                  h('span', { className: 'cms-tbl-num cms-tbl-col-opt' }, t('usageColDuration')),
                  h('span', { className: 'cms-tbl-num' }, t('usageColTokens')),
                  h('span', { className: 'cms-tbl-num cms-tbl-col-opt' }, t('usageColShare'))),
                autoReview.byModel.map(item => {
                  const cross = data.root.route && !sameRouteIdentity(item, data.root.route)
                  const hasItemIssue = item.fallbackCount > 0 || item.failedCount > 0
                  return h('div', {
                    key: routeKey(item),
                    className: hasReviewIssues ? 'cms-tbl-row cms-tbl-grid-review-issues' : 'cms-tbl-row cms-tbl-grid-review',
                    title: item.provider + '/' + item.model + ' · ' + usageBreakdownTitle(t, item.totals),
                  },
                    h('div', { className: 'cms-usage-left' },
                      h('span', { className: item.runningCount > 0 ? 'cms-dot-live' : 'cms-dot-idle' }),
                      h('span', { className: 'cms-usage-name' }, item.provider + '/' + item.model),
                      cross ? h('span', { className: 'cms-cross-tag' }, t('usageCrossModel')) : null),
                    h('span', { className: 'cms-tbl-num' }, t('usageAutoReviewCalls').replace('{count}', String(item.calls))),
                    hasReviewIssues ? h('span', { className: 'cms-tbl-issues' },
                      item.fallbackCount > 0 ? h('span', { className: 'cms-obs-warn' }, t('usageAutoReviewFallback').replace('{count}', String(item.fallbackCount))) : null,
                      item.failedCount > 0 ? h('span', { className: 'cms-obs-err' }, t('usageAutoReviewFailed').replace('{count}', String(item.failedCount))) : null,
                      !hasItemIssue ? h('span', { style: { color: C.muted } }, '—') : null) : null,
                    h('span', { className: 'cms-tbl-num cms-tbl-col-opt' }, formatDurationCompact(item.durationMs) || '—'),
                    h('span', { className: 'cms-tbl-tok' }, formatTokensCompact(item.totals.totalTokens)),
                    h('span', { className: 'cms-tbl-num cms-tbl-col-opt' }, item.share !== null ? item.share + '%' : '—'))
                })) : null,
              h('div', { className: 'cms-obs-foot' }, t('usageAutoReviewHint'))) : null,

            h('div', { className: 'cms-obs-box' },
              h('div', { className: 'cms-obs-head' },
                h('span', { className: 'cms-obs-title' },
                  h('span', { style: { color: C.ok, display: 'inline-flex' } }, h(Icon, { name: 'branch', size: 13 })),
                  h('span', null, t('usageMembers'))),
                h('span', { className: 'cms-obs-summary' }, String(1 + data.children.length))),
              h('div', { className: 'cms-tbl-head cms-tbl-grid-member' },
                h('span', null, t('usageColMember')),
                h('span', { className: 'cms-tbl-num cms-tbl-col-opt' }, t('usageColUncached')),
                h('span', { className: 'cms-tbl-num' }, t('usageColDuration')),
                h('span', { className: 'cms-tbl-num' }, t('usageColTokens'))),
              h('div', { className: 'cms-tbl-row cms-tbl-grid-member', title: usageBreakdownTitle(t, data.root.totals) },
                h('div', { className: 'cms-usage-left' },
                  h('span', { className: data.root.running ? 'cms-dot-live' : 'cms-dot-idle' }),
                  h('span', { className: 'cms-usage-name' }, t('usageRootRole')),
                  data.root.route ? h('span', { className: 'cms-pill', style: modelTagStyle(modelColors.get(routeKey(data.root.route))) }, disambiguatedModelLabel(data.root.route, allRoutes)) : null),
                h('span', { className: 'cms-tbl-num cms-tbl-col-opt' }, formatTokensCompact(data.root.totals.effectiveTokens)),
                h('span', { className: 'cms-tbl-num' }, formatDurationCompact(data.root.durationMs) || '—'),
                h('span', { className: 'cms-tbl-tok' }, formatTokensCompact(data.root.totals.totalTokens))),
              data.children.map(child => {
                const cross = child.route && data.root.route && !sameRouteIdentity(child.route, data.root.route)
                const name = child.name || child.label || child.id.replace(/^session-/, '').slice(0, 8)
                const modelColor = child.route ? modelColors.get(routeKey(child.route)) : undefined
                const modelText = child.mode === 'external'
                  ? t('usageExternal')
                  : child.failed
                    ? t('usageReadFailed')
                    : child.route ? disambiguatedModelLabel(child.route, allRoutes) : t('teamNoticeWaiting')
                const unavailable = child.mode === 'external' || child.failed
                return h('div', {
                  key: child.id,
                  className: 'cms-tbl-row cms-tbl-grid-member',
                  title: (child.route ? child.route.provider + '/' + child.route.model + ' · ' : '') + usageBreakdownTitle(t, child.totals),
                },
                  h('div', { className: 'cms-usage-left', style: child.depth > 1 ? { paddingInlineStart: Math.min(3, child.depth - 1) * 14 + 'px' } : undefined },
                    h('span', { className: child.running ? 'cms-dot-live' : 'cms-dot-idle' }),
                    child.depth > 1 ? h('span', { className: 'cms-pill' }, 'L' + child.depth) : null,
                    h('span', { className: 'cms-usage-name' }, name),
                    h('span', { className: 'cms-pill', style: modelTagStyle(modelColor) }, modelText),
                    cross ? h('span', { className: 'cms-cross-tag' }, t('usageCrossModel')) : null),
                  h('span', { className: 'cms-tbl-num cms-tbl-col-opt' }, unavailable ? '—' : formatTokensCompact(child.totals.effectiveTokens)),
                  h('span', { className: 'cms-tbl-num' }, formatDurationCompact(child.durationMs) || '—'),
                  h('span', { className: 'cms-tbl-tok' }, unavailable ? '—' : formatTokensCompact(child.totals.totalTokens)))
              })),
            data.truncated ? h(Note, { icon: 'info' }, t('usageTruncated')) : null,
          ) : null,
        ) : null,
      )
    }

    function ObserveTeam({ ctx, sessionId, useProjection, notifications, noticeScope }) {
      const enabled = useProjection('agentTeam', team => team?.enabled)
      const catalog = useProjection('subagentCatalog')
      const preference = useSource(noticeScope)
      const mirror = useMemo(() => ctx.configForms.describe(), [ctx])
      useEffect(() => {
        void mirror.ensure()
      }, [mirror])
      const muted = preference.status === 'ready' && preference.value?.muteTeamNotice === true
      const preferenceResolved = preference.status === 'ready' || preference.status === 'unavailable'
      useEffect(() => {
        // Wait until preference loads before observing so newly spawned members are never
        // silently swallowed into `seen` while `noticeScope` is still in `loading`.
        if (!preferenceResolved) return
        notifications.observe(sessionId, muted ? false : enabled, catalog)
      }, [notifications, sessionId, preferenceResolved, muted, enabled, catalog])
      return null
    }

    function useTeamParentModel(sessionId, refreshKey, { disabled = false, fallbackModel = '' } = {}) {
      const [result, setResult] = useState(null)
      useEffect(() => {
        if (disabled || !sessionId) return
        const controller = new AbortController()
        fetchModelSummary(TEAM_MODELS_ROUTE, new URLSearchParams({ sessionId }), controller.signal).then(data => {
          if (controller.signal.aborted) return
          const model = data?.ok ? routeLabel(data.parentRoute) : ''
          setResult(previous => ({ refreshKey, model: data?.ok ? (model || fallbackModel) : (previous?.model || fallbackModel), failed: !data?.ok }))
        })
        return () => controller.abort()
      }, [sessionId, refreshKey, disabled, fallbackModel])
      if (disabled) return { model: fallbackModel, pending: false, failed: false }
      const pending = result?.refreshKey !== refreshKey
      return { model: result?.model || fallbackModel, pending: pending && !fallbackModel, failed: !pending && result.failed && !fallbackModel }
    }

    function useTeamMemberModels(sessionId, members, refreshKey, { disabled = false } = {}) {
      const [snapshot, setSnapshot] = useState(() => ({ modelById: new Map(), key: null }))
      const known = useRef(new Map())
      const failures = useRef(new Set())
      const lastRefresh = useRef(new Map())
      const membersRef = useRef(members)
      membersRef.current = members
      const key = JSON.stringify([
        refreshKey,
        members.filter(row => row.mode !== 'external').map(row => row.id),
        members.map(row => row?.fallbackRoute ? routeKey(row.fallbackRoute) : ''),
      ])
      useEffect(() => {
        for (const member of membersRef.current) {
          if (member?.id && member.fallbackRoute && !known.current.has(member.id)) {
            known.current.set(member.id, member.fallbackRoute)
          }
        }
        if (disabled || !sessionId) {
          setSnapshot({ key, waiting: new Set(), failed: new Set(), modelById: new Map(known.current) })
          return
        }
        const controller = new AbortController()
        const [, ids] = JSON.parse(key)
        let timer
        let attempts = 0
        async function poll(requestedIds) {
          const waiting = []
          for (let index = 0; index < requestedIds.length; index += 20) {
            const batch = requestedIds.slice(index, index + 20)
            const query = new URLSearchParams({ sessionId })
            for (const id of batch) query.append('memberId', id)
            const data = await fetchModelSummary(TEAM_MODELS_ROUTE, query, controller.signal)
            if (controller.signal.aborted) return
            if (refreshKey > 0) {
              for (const id of batch) lastRefresh.current.set(id, refreshKey)
            }
            if (data?.ok && data.enabled === false) { failures.current.clear(); waiting.length = 0; break }
            const result = teamMemberBatch(batch, data, known.current)
            for (const id of batch) failures.current.delete(id)
            for (const id of result.failed) failures.current.add(id)
            for (const member of result.confirmed) known.current.set(member.id, member.route)
            waiting.push(...result.waiting)
          }
          const pending = waiting.length > 0 && ++attempts < 8
          if (!pending && waiting.length > 0) {
            // Keep timed-out members visible as unavailable instead of letting them vanish from the list.
            for (const id of waiting) {
              if (!known.current.has(id)) failures.current.add(id)
            }
          }
          const failed = new Set(ids.filter(id => failures.current.has(id) && !known.current.has(id)))
          setSnapshot({ key, waiting: new Set(pending ? waiting : []), failed, modelById: new Map(known.current) })
          if (pending) timer = setTimeout(() => { void poll(waiting) }, 1200)
        }
        void poll(teamMemberLookupIds(ids, known.current, refreshKey, lastRefresh.current))
        return () => { controller.abort(); clearTimeout(timer) }
      }, [sessionId, key, refreshKey, disabled])
      const checked = snapshot.key === key
      return { modelById: snapshot.modelById, checked, waiting: checked ? snapshot.waiting : null, failed: checked ? snapshot.failed : null }
    }
    function useTeamNoticePreference(scope, t) {
      const snapshot = useSource(scope)
      const [saving, setSaving] = useState(false)
      const [error, setError] = useState('')
      const lock = useRef(false)
      const setMuted = async muted => {
        if (lock.current) return false
        const current = scope.getSnapshot()
        if (current.status !== 'ready' || !current.writable) { setError(t('readOnly')); return false }
        if ((current.value?.muteTeamNotice === true) === muted) return true
        lock.current = true
        setSaving(true)
        setError('')
        try {
          if (acceptedWrite(await scope.mutate([{ op: 'set', path: ['muteTeamNotice'], value: muted }], current.revision))) return true
          setError(t('refused'))
        } catch (failure) {
          setError(failure?.message || t('error'))
        } finally {
          lock.current = false
          setSaving(false)
        }
        return false
      }
      return { muted: snapshot.value?.muteTeamNotice === true, writable: snapshot.status === 'ready' && snapshot.writable,
        saving, error, setMuted }
    }

    function TeamNoticePreference({ t, noticeScope, onPreview }) {
      const preference = useTeamNoticePreference(noticeScope, t)
      return h(Card, { title: t('teamNoticePreference'), hint: t('teamNoticePreferenceHint'), icon: 'bell', accent: C.warn },
        h(Toggle, { label: t('teamNoticeToggle'), checked: !preference.muted, disabled: !preference.writable || preference.saving,
          onChange: enabled => { void preference.setMuted(!enabled) } }),
        onPreview ? h('div', { style: S.row },
          h(Button, { icon: 'window', onClick: onPreview }, t('teamNoticePreview'))) : null,
        h(LiveNote, { error: true, text: preference.error }))
    }

    function ShortcutPreference({ t, pluginScope }) {
      const snapshot = useSource(pluginScope)
      const [saving, setSaving] = useState(false)
      const [error, setError] = useState('')
      const lock = useRef(false)
      const enabled = snapshot.value?.showComposerShortcut !== false
      const writable = snapshot.status === 'ready' && snapshot.writable
      const toggle = async next => {
        if (lock.current) return
        const current = pluginScope.getSnapshot()
        if (current.status !== 'ready' || !current.writable) { setError(t('readOnly')); return }
        if ((current.value?.showComposerShortcut !== false) === next) return
        lock.current = true; setSaving(true); setError('')
        try {
          if (!acceptedWrite(await pluginScope.mutate([{ op: 'set', path: ['showComposerShortcut'], value: next }], current.revision))) {
            setError(t('refused'))
          }
        } catch (failure) {
          setError(failure?.message || t('error'))
        } finally {
          lock.current = false; setSaving(false)
        }
      }
      return h(Card, { title: t('quickPreferenceTitle'), hint: t('quickPreferenceHint'), icon: 'bolt', accent: C.violet },
        h(Toggle, { label: t('quickPreferenceToggle'), checked: enabled, disabled: !writable || saving,
          onChange: next => { void toggle(next) } }),
        h(LiveNote, { error: true, text: error }))
    }

    function ComposerQuickEntry({ ctx, t, sessionId, useProjection, useSession, openSettings, notifications }) {
      const isChild = useSession(state => state.subagent !== null)
      const teamEnabled = useProjection('agentTeam', team => team?.enabled === true)
      const catalogCount = useProjection('subagentCatalog', list => Array.isArray(list) ? list.length : 0)
      const hasModelRequest = useProjection('modelSelection', sel => sel ? sel.lastUsed !== null : false)
      const sessionRoute = useProjection('modelSelection', sel => sel?.pending ?? sel?.lastUsed ?? null)
      const nativeScope = useMemo(() => ctx.configForms.get(NATIVE_MODEL_CONFIG), [ctx])
      const limitsScope = useMemo(() => ctx.configForms.get(NATIVE_SUBAGENT_CONFIG), [ctx])
      const reviewScope = useMemo(() => ctx.configForms.get(NATIVE_AUTO_REVIEW_CONFIG), [ctx])
      const auxScope = useMemo(() => ctx.configForms.get(NATIVE_AUXILIARY_CONFIG), [ctx])
      const pluginScope = useMemo(() => ctx.configForms.get(CONFIG), [ctx])
      const mirror = useMemo(() => ctx.configForms.describe(), [ctx])
      const nativeSnap = useSource(nativeScope)
      const limitsSnap = useSource(limitsScope)
      const reviewSnap = useSource(reviewScope)
      const auxSnap = useSource(auxScope)
      const pluginSnap = useSource(pluginScope)
      const [open, setOpen] = useState(false)
      const [tab, setTab] = useState('settings')
      const [usageRefresh, setUsageRefresh] = useState(0)
      const [pos, setPos] = useState(null)
      const [catalog, setCatalog] = useState({ groups: [], default: null, auxiliaryAutomatic: null, loading: false, loaded: false })
      const [saving, setSaving] = useState(false)
      const [confirmDisable, setConfirmDisable] = useState(false)
      const [feedback, setFeedback] = useState({ ok: '', error: '' })
      const triggerRef = useRef(null)
      const popoverRef = useRef(null)
      const alive = useRef(true)
      const feedbackTimer = useRef(null)
      const titleId = useId()
      const selectId = useId()
      const defaultEffortId = useId()
      const reviewSelectId = useId()
      const reviewEffortId = useId()
      const usage = useDelegationUsage(sessionId, open && tab === 'usage', usageRefresh)

      useEffect(() => {
        alive.current = true
        void mirror.ensure()
        return () => { alive.current = false; clearTimeout(feedbackTimer.current) }
      }, [mirror])

      const showOk = useCallback(text => {
        clearTimeout(feedbackTimer.current)
        setFeedback({ ok: text, error: '' })
        feedbackTimer.current = setTimeout(() => { if (alive.current) setFeedback({ ok: '', error: '' }) }, 2200)
      }, [])

      const loadCatalog = useCallback(async () => {
        setCatalog(prev => ({ ...prev, loading: true }))
        try {
          const res = await ctx.remote.models.catalog()
          if (!alive.current) return
          if (res?.ok) setCatalog({
            groups: res.value.groups || [],
            default: res.value.default || null,
            auxiliaryAutomatic: res.value.auxiliaryAutomatic ?? null,
            loading: false,
            loaded: true,
          })
          else {
            setCatalog(prev => ({ ...prev, loading: false }))
            setFeedback({ ok: '', error: res?.error?.message || t('error') })
          }
        } catch (err) {
          if (!alive.current) return
          setCatalog(prev => ({ ...prev, loading: false }))
          setFeedback({ ok: '', error: err?.message || t('error') })
        }
      }, [ctx, t])

      const closePopover = useCallback((restoreFocus = false) => {
        setOpen(false)
        setConfirmDisable(false)
        if (restoreFocus && triggerRef.current?.isConnected) triggerRef.current.focus({ preventScroll: true })
      }, [])

      const measure = useCallback(() => {
        const rect = triggerRef.current?.getBoundingClientRect?.()
        if (!rect) return
        setPos(popoverPosition(rect, { width: window.innerWidth, height: window.innerHeight }, 352, 564))
      }, [])

      useEffect(() => {
        if (!open) return
        measure()
        const element = popoverRef.current
        try { if (typeof element?.showPopover === 'function') element.showPopover() } catch {}
        if (!catalog.loaded && !catalog.loading) void loadCatalog()
        const onPointerDown = event => {
          const target = event.target
          if (element?.contains(target) || triggerRef.current?.contains(target)) return
          closePopover(false)
        }
        const onKeyDown = event => {
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closePopover(true) }
        }
        const onResize = () => measure()
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('keydown', onKeyDown, true)
        window.addEventListener('resize', onResize)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('keydown', onKeyDown, true)
          window.removeEventListener('resize', onResize)
          try { if (element?.matches?.(':popover-open') && typeof element.hidePopover === 'function') element.hidePopover() } catch {}
        }
      }, [open, measure, closePopover, catalog.loaded, catalog.loading, loadCatalog])

      if (isChild) return null
      if (pluginSnap.status === 'ready' && pluginSnap.value?.showComposerShortcut === false) return null

      const summary = quickChipSummary(nativeSnap.value, teamEnabled)
      const allow = allowlistValue(nativeSnap.value || {})
      const limits = limitsValue(limitsSnap.value || {})
      const defaultEffort = defaultReasoningValue(pluginSnap.value || {})
      const review = nativeAutoReviewValue(reviewSnap.value || {})
      const sharedAux = sharedAuxiliaryValue(auxSnap.value || {})
      const reviewFallback = autoReviewFallbackValue(pluginSnap.value || {})
      const nativeWritable = nativeSnap.status === 'ready' && nativeSnap.writable
      const reviewWritable = reviewSnap.status === 'ready' && reviewSnap.writable
      const pluginWritable = pluginSnap.status === 'ready' && pluginSnap.writable
      const agentTeamsRemote = ctx.get('remote:agentTeams') ?? ctx.get('remote.agentTeams')
      const canToggleTeam = typeof agentTeamsRemote?.setEnabled === 'function'

      const mutateNative = async ops => {
        const current = nativeScope.getSnapshot()
        if (saving || current.status !== 'ready' || !current.writable) return
        setSaving(true); setFeedback({ ok: '', error: '' })
        try {
          if (acceptedWrite(await nativeScope.mutate(ops, current.revision))) showOk(t('saved'))
          else setFeedback({ ok: '', error: t('refused') })
        } catch (err) {
          setFeedback({ ok: '', error: err?.message || t('error') })
        } finally {
          if (alive.current) setSaving(false)
        }
      }

      const mutateReview = async ops => {
        const current = reviewScope.getSnapshot()
        if (saving || current.status !== 'ready' || !current.writable || !ops.length) return
        setSaving(true); setFeedback({ ok: '', error: '' })
        try {
          if (acceptedWrite(await reviewScope.mutate(ops, current.revision))) showOk(t('saved'))
          else setFeedback({ ok: '', error: t('refused') })
        } catch (err) {
          setFeedback({ ok: '', error: err?.message || t('error') })
        } finally {
          if (alive.current) setSaving(false)
        }
      }

      const mutatePlugin = async ops => {
        const current = pluginScope.getSnapshot()
        if (saving || current.status !== 'ready' || !current.writable || !ops.length) return
        setSaving(true); setFeedback({ ok: '', error: '' })
        try {
          if (acceptedWrite(await pluginScope.mutate(ops, current.revision))) showOk(t('saved'))
          else setFeedback({ ok: '', error: t('refused') })
        } catch (err) {
          setFeedback({ ok: '', error: err?.message || t('error') })
        } finally {
          if (alive.current) setSaving(false)
        }
      }

      const selectDefaultModel = async key => {
        if (!key) {
          if (summary.configured) await mutateNative([{ op: 'unset', path: ['defaultModel'] }])
          return
        }
        const next = routeFromKey(key)
        if (!next.provider || !next.model) return
        const current = nativeScope.getSnapshot()
        if (saving || current.status !== 'ready' || !current.writable) return
        const autoTeam = shouldAutoEnableTeam(key, teamEnabled, canToggleTeam)
        setSaving(true); setFeedback({ ok: '', error: '' })
        try {
          if (!acceptedWrite(await nativeScope.mutate([{ op: 'set', path: ['defaultModel'], value: next }], current.revision))) {
            if (alive.current) setFeedback({ ok: '', error: t('refused') })
            return
          }
          const pluginCurrent = pluginScope.getSnapshot()
          const prevEffort = defaultReasoningValue(pluginCurrent.value || {})
          const nextEffort = compatibleEffort(catalog, next, prevEffort)
          if (nextEffort !== prevEffort && pluginCurrent.status === 'ready' && pluginCurrent.writable) {
            await pluginScope.mutate([{ op: 'set', path: ['defaultReasoningEffort'], value: nextEffort }], pluginCurrent.revision)
          }
          if (autoTeam) {
            const res = await agentTeamsRemote.setEnabled(sessionId, true)
            if (!alive.current) return
            if (res?.ok) showOk(t('quickSavedWithTeam'))
            else setFeedback({ ok: t('saved'), error: res?.error?.message || t('error') })
          } else if (alive.current) {
            showOk(t('saved'))
          }
        } catch (err) {
          if (alive.current) setFeedback({ ok: '', error: err?.message || t('error') })
        } finally {
          if (alive.current) setSaving(false)
        }
      }

      const selectDefaultEffort = async effort => {
        await mutatePlugin([{ op: 'set', path: ['defaultReasoningEffort'], value: effort }])
      }

      const selectAutoReview = async raw => {
        const parsed = autoReviewFromSelectValue(raw)
        if (!parsed) return
        const current = reviewScope.getSnapshot()
        if (saving || current.status !== 'ready' || !current.writable) return
        const before = nativeAutoReviewValue(current.value || {})
        const nextRoute = resolveAuxiliaryPreviewRoute(parsed, sharedAux, catalog, sessionRoute)
        const nextEffort = compatibleEffort(catalog, nextRoute, before.reasoningEffort)
        const after = {
          mode: parsed.mode,
          provider: parsed.provider,
          model: parsed.model,
          reasoningEffort: nextEffort,
        }
        const ops = nativeAutoReviewOps(before, after)
        await mutateReview(ops)
      }

      const selectAutoReviewEffort = async effort => {
        const op = effort ? { op: 'set', path: ['reasoningEffort'], value: effort } : { op: 'unset', path: ['reasoningEffort'] }
        await mutateReview([op])
      }

      const toggleAutoReviewFallback = async () => {
        await mutatePlugin([{ op: 'set', path: ['autoReviewFallback'], value: !reviewFallback }])
      }

      const toggleAllowSelection = () => {
        if (!allow.enabled && allow.allowedModels.length === 0) return
        void mutateNative([{ op: 'set', path: ['enabled'], value: !allow.enabled }])
      }

      const applyTeamToggle = async nextEnabled => {
        if (!canToggleTeam || saving) return
        setSaving(true); setConfirmDisable(false); setFeedback({ ok: '', error: '' })
        try {
          const res = await agentTeamsRemote.setEnabled(sessionId, nextEnabled)
          if (!alive.current) return
          if (res?.ok) showOk(t('sessionTeamUpdated'))
          else setFeedback({ ok: '', error: res?.error?.message || t('error') })
        } catch (err) {
          if (alive.current) setFeedback({ ok: '', error: err?.message || t('error') })
        } finally {
          if (alive.current) setSaving(false)
        }
      }

      const requestTeamToggle = () => {
        if (saving || !canToggleTeam) return
        if (teamEnabled && hasModelRequest) { setConfirmDisable(true); return }
        void applyTeamToggle(!teamEnabled)
      }

      const selectedRouteKey = summary.configured ? routeKey({ provider: nativeSnap.value.defaultModel.provider, model: nativeSnap.value.defaultModel.model }) : ''
      const knownInCatalog = !selectedRouteKey || catalog.groups.some(g => (g.models || []).some(m => routeKey({ provider: g.id, model: m.id }) === selectedRouteKey))
      const selectedReviewKey = autoReviewSelectValue(review)
      const reviewCustomInCatalog = !selectedReviewKey || selectedReviewKey === '__auxiliary__'
        || catalog.groups.some(g => (g.models || []).some(m => routeKey({ provider: g.id, model: m.id }) === selectedReviewKey))
      const defaultEffortRoute = summary.configured
        ? { provider: nativeSnap.value.defaultModel.provider, model: nativeSnap.value.defaultModel.model }
        : sessionRoute
      const defaultEffortInfo = reasoningChoicesFor(catalog, defaultEffortRoute)
      const defaultEffortDefault = summary.configured
        ? (defaultEffortInfo.defaultEffort
          ? t('reasoningEffortModelDefaultNamed').replace('{effort}', defaultEffortInfo.efforts.find(e => e.id === defaultEffortInfo.defaultEffort)?.name || defaultEffortInfo.defaultEffort)
          : t('reasoningEffortModelDefault'))
        : t('reasoningEffortInheritParent')
      const reviewEffortRoute = resolveAuxiliaryPreviewRoute(review, sharedAux, catalog, sessionRoute)
      const reviewEffortInfo = reasoningChoicesFor(catalog, reviewEffortRoute)
      const inheritedAuxEffort = review.mode === 'auxiliary' && sharedAux.reasoningEffort
        ? (reviewEffortInfo.efforts.find(e => e.id === sharedAux.reasoningEffort)?.name || sharedAux.reasoningEffort)
        : ''
      const reviewEffortDefault = inheritedAuxEffort
        ? t('autoReviewEffortInheritAuxiliary').replace('{effort}', inheritedAuxEffort)
        : (reviewEffortInfo.defaultEffort
          ? t('reasoningEffortModelDefaultNamed').replace('{effort}', reviewEffortInfo.efforts.find(e => e.id === reviewEffortInfo.defaultEffort)?.name || reviewEffortInfo.defaultEffort)
          : t('reasoningEffortModelDefault'))
      const auxPreviewRoute = resolveAuxiliaryPreviewRoute({ mode: 'auxiliary' }, sharedAux, catalog, null)
      const auxAutoPrimary = sharedAux.mode === 'automatic' && catalog?.auxiliaryAutomatic === 'primary'
      const reviewAuxLabel = auxPreviewRoute
        ? t('quickAutoReviewAuxiliary') + ' (' + shortModelName(auxPreviewRoute) + ')'
        : auxAutoPrimary
          ? t('quickAutoReviewAuxiliary') + ' (' + t('auxiliaryAutoPrimary') + ')'
          : t('quickAutoReviewAuxiliary')
      const chipText = t(summary.teamEnabled ? 'quickChipTeamPrefix' : 'quickChipPrefix') + (summary.configured ? summary.shortModel : t('quickChipParent'))
      const usageModelColors = buildModelColorMap(usage.data)
      const usageAllRoutes = usage.data
        ? [...(usage.data.byModel || []), ...(usage.data.autoReview?.byModel || []), usage.data.root?.route, ...(usage.data.children || []).map(c => c.route)].filter(Boolean)
        : []
      const tooltipParts = [
        t('quickChipTooltip'),
        summary.configured ? summary.fullRoute : t('parent'),
        review.mode === 'custom' && review.provider && review.model
          ? t('quickAutoReviewModel') + ': ' + review.provider + '/' + review.model
          : review.mode === 'auxiliary'
            ? t('quickAutoReviewModel') + ': ' + (auxPreviewRoute
              ? auxPreviewRoute.provider + '/' + auxPreviewRoute.model
              : auxAutoPrimary
                ? t('auxiliaryAutoPrimary')
                : t('quickAutoReviewAuxiliary'))
            : '',
        t(summary.teamEnabled ? 'quickChipTeamOn' : 'quickChipTeamOff'),
      ].filter(Boolean)

      return h(React.Fragment, null,
        h('style', null, QUICK_CSS),
        h('button', {
          ref: triggerRef,
          type: 'button',
          className: 'cms-q-trigger',
          'data-team': summary.teamEnabled ? 'true' : 'false',
          title: tooltipParts.join(' · '),
          'aria-label': tooltipParts.join(' · '),
          'aria-haspopup': 'dialog',
          'aria-expanded': open ? 'true' : 'false',
          onClick: () => {
            if (open) closePopover(false)
            else { measure(); setFeedback({ ok: '', error: '' }); setOpen(true) }
          },
        },
          h(PanelIcon, { size: 14 }),
          summary.teamEnabled ? h('span', { className: 'cms-q-dot', 'aria-hidden': true }) : null,
          h('span', { className: 'cms-q-label' }, chipText)),
        open ? h('section', {
          ref: popoverRef,
          popover: 'manual',
          role: 'dialog',
          'aria-labelledby': titleId,
          className: 'cms-q-pop',
          style: pos ? { width: pos.width + 'px', height: pos.height + 'px', right: pos.right + 'px', bottom: pos.bottom + 'px' } : { visibility: 'hidden' },
        },
          h('div', { className: 'cms-q-shell' },
            h('div', { className: 'cms-q-top' },
              h('div', { className: 'cms-q-head' },
                h('h2', { id: titleId, className: 'cms-q-title' },
                  h('span', { style: { color: C.accent, display: 'inline-flex' } }, h(PanelIcon, { size: 15 })),
                  h('span', null, t('panelTitle'))),
                h('button', { type: 'button', className: 'cms-q-iconbtn',
                  disabled: tab === 'settings' ? catalog.loading : usage.phase === 'loading',
                  title: t(tab === 'settings' ? 'quickRefreshCatalog' : 'refreshAction'),
                  'aria-label': t(tab === 'settings' ? 'quickRefreshCatalog' : 'refreshAction'),
                  onClick: () => { if (tab === 'settings') void loadCatalog(); else setUsageRefresh(k => k + 1) } },
                  h(Icon, { name: 'refresh', size: 13 }))),

              h('div', { className: 'cms-q-tabs', role: 'tablist' },
                h('button', { type: 'button', role: 'tab', 'aria-selected': tab === 'settings' ? 'true' : 'false',
                  className: 'cms-q-tab', onClick: () => setTab('settings') }, t('quickTabSettings')),
                h('button', { type: 'button', role: 'tab', 'aria-selected': tab === 'usage' ? 'true' : 'false',
                  className: 'cms-q-tab', onClick: () => setTab('usage') },
                  h('span', null, t('quickTabUsage')),
                  catalogCount > 0 ? h('span', { className: 'cms-q-badge' }, String(catalogCount)) : null))),

            h('div', { className: 'cms-q-body' },
              tab === 'settings' ? h('div', { className: 'cms-q-stack' },
                h('div', { className: 'cms-q-card' },
                  h('div', { className: 'cms-q-card-head' },
                    h('span', { className: 'cms-q-card-title' }, t('quickGroupModels'))),
                  h('div', { className: 'cms-q-item' },
                    h('label', { htmlFor: selectId, className: 'cms-q-field-label' },
                      h('span', { style: { color: C.accent, display: 'inline-flex' } }, h(Icon, { name: 'cpu', size: 12 })),
                      h('span', null, t('quickDefaultModel'))),
                    h('select', {
                      id: selectId,
                      className: 'cms-q-select',
                      value: selectedRouteKey,
                      disabled: !nativeWritable || saving,
                      onChange: e => selectDefaultModel(e.target.value),
                    },
                      h(Option, { value: '' }, t('quickDefaultParentOption')),
                      selectedRouteKey && !knownInCatalog ? h(Option, { value: selectedRouteKey }, summary.fullRoute) : null,
                      catalog.groups.map(g => h(OptGroup, { key: g.id, label: g.name || g.id }, (g.models || []).map(m =>
                        h(Option, { key: routeKey({ provider: g.id, model: m.id }), value: routeKey({ provider: g.id, model: m.id }) },
                          (m.name || m.id) + ' · ' + g.id + '/' + m.id))))),
                    (defaultEffortInfo.supported || defaultEffort) ? h('div', { className: 'cms-q-subrow' },
                      h('label', { htmlFor: defaultEffortId, className: 'cms-q-sublabel' }, t('quickReasoningEffort')),
                      h('select', {
                        id: defaultEffortId,
                        className: 'cms-q-select cms-q-select-sm',
                        value: defaultEffort,
                        disabled: !pluginWritable || saving,
                        onChange: e => { void selectDefaultEffort(e.target.value) },
                      },
                        h(Option, { value: '' }, defaultEffortDefault),
                        defaultEffort && !defaultEffortInfo.efforts.some(e => e.id === defaultEffort)
                          ? h(Option, { value: defaultEffort }, defaultEffort + ' · ' + t('reasoningEffortIncompatibleShort')) : null,
                        defaultEffortInfo.efforts.map(e => h(Option, { key: e.id, value: e.id }, effortOptionLabel(e))))) : null,
                    catalog.loading ? h('span', { style: { fontSize: '11px', color: C.muted } }, t('modelsLoading')) : null),
                  h('div', { className: 'cms-q-item' },
                    h('label', { htmlFor: reviewSelectId, className: 'cms-q-field-label' },
                      h('span', { style: { color: C.warn, display: 'inline-flex' } }, h(Icon, { name: 'shieldCheck', size: 12 })),
                      h('span', null, t('quickAutoReviewModel'))),
                    h('select', {
                      id: reviewSelectId,
                      className: 'cms-q-select',
                      value: selectedReviewKey,
                      disabled: !reviewWritable || saving,
                      onChange: e => { void selectAutoReview(e.target.value) },
                    },
                      h(Option, { value: '' }, t('quickAutoReviewPrimary')),
                      h(Option, { value: '__auxiliary__' }, reviewAuxLabel),
                      selectedReviewKey && selectedReviewKey !== '__auxiliary__' && !reviewCustomInCatalog
                        ? h(Option, { value: selectedReviewKey }, review.provider + '/' + review.model) : null,
                      catalog.groups.map(g => h(OptGroup, { key: g.id, label: g.name || g.id }, (g.models || []).map(m =>
                        h(Option, { key: routeKey({ provider: g.id, model: m.id }), value: routeKey({ provider: g.id, model: m.id }) },
                          (m.name || m.id) + ' · ' + g.id + '/' + m.id))))),
                    (reviewEffortInfo.supported || review.reasoningEffort) ? h('div', { className: 'cms-q-subrow' },
                      h('label', { htmlFor: reviewEffortId, className: 'cms-q-sublabel' }, t('quickReasoningEffort')),
                      h('select', {
                        id: reviewEffortId,
                        className: 'cms-q-select cms-q-select-sm',
                        value: review.reasoningEffort,
                        disabled: !reviewWritable || saving,
                        onChange: e => { void selectAutoReviewEffort(e.target.value) },
                      },
                        h(Option, { value: '' }, reviewEffortDefault),
                        review.reasoningEffort && !reviewEffortInfo.efforts.some(e => e.id === review.reasoningEffort)
                          ? h(Option, { value: review.reasoningEffort }, review.reasoningEffort + ' · ' + t('reasoningEffortIncompatibleShort')) : null,
                        reviewEffortInfo.efforts.map(e => h(Option, { key: e.id, value: e.id }, effortOptionLabel(e))))) : null,
                    h('div', { className: 'cms-q-subrow' },
                      h('span', { className: 'cms-q-sublabel' }, t('quickAutoReviewFallback')),
                      h('button', {
                        type: 'button', role: 'switch',
                        'aria-checked': reviewFallback ? 'true' : 'false',
                        'aria-label': t('quickAutoReviewFallback'),
                        className: 'cms-q-switch',
                        disabled: !pluginWritable || saving,
                        onClick: () => { void toggleAutoReviewFallback() },
                      }, h('span', { className: 'cms-q-thumb' }))))),

                h('div', { className: 'cms-q-card' },
                  h('div', { className: 'cms-q-card-head' },
                    h('span', { className: 'cms-q-card-title' }, t('quickGroupControls'))),
                  h('div', { className: 'cms-q-item' },
                    h('div', { className: 'cms-q-row' },
                      h('span', { className: 'cms-q-field-label', style: { color: C.text, fontSize: '12px' } },
                        h('span', { style: { color: C.violet, display: 'inline-flex' } }, h(Icon, { name: 'checklist', size: 12 })),
                        h('span', null, t('quickAllowSelection'))),
                      h('button', {
                        type: 'button', role: 'switch',
                        'aria-checked': allow.enabled ? 'true' : 'false',
                        'aria-label': t('quickAllowSelection'),
                        className: 'cms-q-switch',
                        disabled: !nativeWritable || saving || (!allow.enabled && allow.allowedModels.length === 0),
                        onClick: toggleAllowSelection,
                      }, h('span', { className: 'cms-q-thumb' }))),
                    !allow.enabled && allow.allowedModels.length === 0
                      ? h('span', { style: { fontSize: '11px', color: C.muted } }, t('quickAllowNeedModels')) : null),
                  canToggleTeam ? h('div', { className: 'cms-q-item' },
                    h('div', { className: 'cms-q-row' },
                      h('span', { className: 'cms-q-field-label', style: { color: C.text, fontSize: '12px' } },
                        h('span', { style: { color: C.ok, display: 'inline-flex' } }, h(Icon, { name: 'users', size: 12 })),
                        h('span', null, t('quickSessionTeam'))),
                      h('button', {
                        type: 'button', role: 'switch',
                        'aria-checked': teamEnabled ? 'true' : 'false',
                        'aria-label': t('quickSessionTeam'),
                        className: 'cms-q-switch',
                        disabled: saving,
                        onClick: requestTeamToggle,
                      }, h('span', { className: 'cms-q-thumb' }))),
                    confirmDisable ? h('div', { style: { border: '0.5px solid ' + C.border, borderRadius: C.radiusMd, padding: '8px', background: C.surface, display: 'grid', gap: '6px' } },
                      h('p', { style: { margin: 0, fontSize: '11px', color: C.text } }, t('sessionTeamConfirmDisable')),
                      h('div', { style: { display: 'flex', gap: '6px' } },
                        h('button', { type: 'button', className: 'cms-q-btn cms-q-btn-primary', disabled: saving,
                          onClick: () => { void applyTeamToggle(false) } }, t('sessionTeamConfirmAction')),
                        h('button', { type: 'button', className: 'cms-q-btn', disabled: saving,
                          onClick: () => setConfirmDisable(false) }, t('updateCancelConfirm')))) : null) : null),

                feedback.error ? h('div', { role: 'status', style: { fontSize: '11.5px', color: C.error, padding: '0 2px' } }, feedback.error) : null,
                feedback.ok ? h('div', { role: 'status', style: { fontSize: '11.5px', color: C.ok, padding: '0 2px' } }, feedback.ok) : null,
              ) : h('div', { className: 'cms-q-stack' },
                usage.phase === 'loading' && !usage.data ? h('div', { className: 'cms-q-empty' }, t('usageLoading')) : null,
                usage.phase === 'error' && !usage.data ? h('div', { className: 'cms-q-empty', style: { color: C.error } }, t('usageError') + (usage.error ? ' (' + usage.error + ')' : '')) : null,
                usage.data && usage.data.totals.all.totalTokens === 0 && usage.data.children.length === 0 && (usage.data.autoReview?.calls || 0) === 0
                  ? h('div', { className: 'cms-q-empty' }, t('usageEmpty')) : null,
                usage.data && (usage.data.totals.all.totalTokens > 0 || usage.data.children.length > 0 || (usage.data.autoReview?.calls || 0) > 0) ? h(React.Fragment, null,
                  (usage.data.totals.all.totalTokens > 0 || usage.data.children.length > 0) ? h('div', { className: 'cms-q-card' },
                    h('div', { className: 'cms-q-kpis' },
                      h('div', { className: 'cms-q-kpi', title: usageBreakdownTitle(t, usage.data.totals.all) },
                        h('span', { className: 'cms-q-kpi-label' }, t('usageMetricTotal')),
                        h('span', { className: 'cms-q-kpi-val' }, formatTokensCompact(usage.data.totals.all.totalTokens)),
                        h('span', { className: 'cms-q-kpi-sub' }, t('usageAutoReviewEffective').replace('{tokens}', formatTokensCompact(usage.data.totals.all.effectiveTokens)))),
                      h('div', { className: 'cms-q-kpi', title: usage.data.offload.effectiveShare !== null ? t('usageEffectiveShare').replace('{share}', String(usage.data.offload.effectiveShare)) : '' },
                        h('span', { className: 'cms-q-kpi-label' }, t('usageMetricOffload')),
                        h('span', { className: usage.data.offload.totalShare !== null ? 'cms-q-kpi-val cms-q-kpi-val-brand' : 'cms-q-kpi-val' },
                          usage.data.offload.totalShare !== null ? usage.data.offload.totalShare + '%' : '—'),
                        h('span', { className: 'cms-q-kpi-sub' },
                          usage.data.offload.effectiveShare !== null
                            ? t('usageEffectiveShare').replace('{share}', String(usage.data.offload.effectiveShare))
                            : t('usageNoChildren')))),
                    usage.data.totals.all.totalTokens > 0 ? h('div', { className: 'cms-q-bar-wrap' },
                      h('div', { className: 'cms-q-bar', 'aria-hidden': true },
                        h('div', { className: 'cms-q-bar-root', style: { width: Math.max(0, 100 - (usage.data.offload.totalShare ?? 0)) + '%' } }),
                        h('div', { className: 'cms-q-bar-child', style: { width: (usage.data.offload.totalShare ?? 0) + '%' } })),
                      h('div', { className: 'cms-q-legend' },
                        h('span', { className: 'cms-q-leg-item' },
                          h('span', { className: 'cms-q-swatch', style: { background: C.borderControl } }),
                          h('span', null, t('usageRootRole') + ' ' + formatTokensCompact(usage.data.totals.root.totalTokens))),
                        h('span', { className: 'cms-q-leg-item' },
                          h('span', { className: 'cms-q-swatch', style: { background: C.accent } }),
                          h('span', null, t('usageSubagentRole') + ' ' + formatTokensCompact(usage.data.totals.children.totalTokens))))) : null) : null,

                  usage.data.byModel.length > 0 ? h('div', { className: 'cms-q-card' },
                    h('div', { className: 'cms-q-card-head' },
                      h('span', { className: 'cms-q-card-title' },
                        h('span', { style: { color: C.accent, display: 'inline-flex' } }, h(Icon, { name: 'layers', size: 12 })),
                        h('span', null, t('usageByModel'))),
                      h('span', { className: 'cms-q-tag cms-q-tag-fixed' }, String(usage.data.byModel.length))),
                    usage.data.byModel.map(item => {
                      const color = usageModelColors.get(routeKey(item))
                      return h('div', { key: routeKey(item), className: 'cms-q-urow', title: item.provider + '/' + item.model + ' · ' + usageBreakdownTitle(t, item.totals) },
                        h('div', { className: 'cms-q-urow-main' },
                          h('span', { className: 'cms-q-uleft' },
                            h('span', { className: 'cms-q-swatch', style: { background: color } }),
                            h('span', { className: 'cms-q-uname' }, disambiguatedModelLabel(item, usageAllRoutes))),
                          h('span', { className: 'cms-q-umeta' },
                            h('span', { className: 'cms-q-utok' }, formatTokensCompact(item.totals.totalTokens)),
                            item.share !== null ? h('span', { className: 'cms-q-tag cms-q-tag-fixed' }, item.share + '%') : null)),
                        item.share !== null ? h('div', { className: 'cms-q-sharebar', 'aria-hidden': true },
                          h('div', { className: 'cms-q-sharefill', style: { width: Math.max(2, item.share) + '%', background: color } })) : null)
                    })) : null,

                  (usage.data.autoReview?.calls || 0) > 0 ? h('div', { className: 'cms-q-card cms-q-card-review' },
                    h('div', { className: 'cms-q-card-head', title: usageBreakdownTitle(t, usage.data.autoReview.totals) },
                      h('div', { className: 'cms-q-urow-main' },
                        h('span', { className: 'cms-q-card-title' },
                          h('span', { style: { color: C.warn, display: 'inline-flex' } }, h(Icon, { name: 'eye', size: 12 })),
                          usage.data.autoReview.runningCount > 0 ? h('span', { className: 'cms-q-dot' }) : null,
                          h('span', { style: { color: C.warn } }, t('usageAutoReview'))),
                        h('span', { className: 'cms-q-utok', style: { fontSize: '12px', fontVariantNumeric: 'tabular-nums' } },
                          formatTokensCompact(usage.data.autoReview.totals.totalTokens))),
                      h('div', { className: 'cms-q-urow-main', style: { fontSize: '11px', fontWeight: 400, color: C.muted, fontVariantNumeric: 'tabular-nums' } },
                        h('span', { className: 'cms-q-inline-meta' },
                          h('span', null, t('usageAutoReviewCalls').replace('{count}', String(usage.data.autoReview.calls))),
                          usage.data.autoReview.fallbackCount > 0 ? h(React.Fragment, null,
                            h('span', { className: 'cms-q-meta-sep' }, '·'),
                            h('span', { className: 'cms-q-meta-warn' }, t('usageAutoReviewFallback').replace('{count}', String(usage.data.autoReview.fallbackCount)))) : null,
                          usage.data.autoReview.failedCount > 0 ? h(React.Fragment, null,
                            h('span', { className: 'cms-q-meta-sep' }, '·'),
                            h('span', { className: 'cms-q-meta-err' }, t('usageAutoReviewFailed').replace('{count}', String(usage.data.autoReview.failedCount)))) : null),
                        formatDurationCompact(usage.data.autoReview.durationMs)
                          ? h('span', { className: 'cms-q-umeta' }, formatDurationCompact(usage.data.autoReview.durationMs)) : null)),
                    usage.data.autoReview.byModel.map(item =>
                      h('div', { key: routeKey(item), className: 'cms-q-urow', title: item.provider + '/' + item.model + ' · ' + usageBreakdownTitle(t, item.totals) },
                        h('div', { className: 'cms-q-urow-main' },
                          h('span', { className: 'cms-q-uleft' },
                            item.runningCount > 0 ? h('span', { className: 'cms-q-dot' }) : h('span', { className: 'cms-q-dot-idle' }),
                            h('span', { className: 'cms-q-uname' }, disambiguatedModelLabel(item, usageAllRoutes))),
                          h('span', { className: 'cms-q-umeta' },
                            h('span', { className: 'cms-q-utok' }, formatTokensCompact(item.totals.totalTokens)))),
                        h('div', { className: 'cms-q-urow-sub' },
                          h('span', { className: 'cms-q-inline-meta' },
                            h('span', null, t('usageAutoReviewCalls').replace('{count}', String(item.calls))),
                            item.fallbackCount > 0 ? h(React.Fragment, null,
                              h('span', { className: 'cms-q-meta-sep' }, '·'),
                              h('span', { className: 'cms-q-meta-warn' }, t('usageAutoReviewFallback').replace('{count}', String(item.fallbackCount)))) : null,
                            item.failedCount > 0 ? h(React.Fragment, null,
                              h('span', { className: 'cms-q-meta-sep' }, '·'),
                              h('span', { className: 'cms-q-meta-err' }, t('usageAutoReviewFailed').replace('{count}', String(item.failedCount)))) : null),
                          formatDurationCompact(item.durationMs)
                            ? h('span', { className: 'cms-q-umeta' }, formatDurationCompact(item.durationMs)) : null)))) : null,

                  (usage.data.totals.all.totalTokens > 0 || usage.data.children.length > 0) ? h('div', { className: 'cms-q-card' },
                    h('div', { className: 'cms-q-card-head' },
                      h('span', { className: 'cms-q-card-title' },
                        h('span', { style: { color: C.ok, display: 'inline-flex' } }, h(Icon, { name: 'branch', size: 12 })),
                        h('span', null, t('usageMembers'))),
                      h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                        notifications && (usage.data.children.length > 0 || teamEnabled) ? h('button', {
                          type: 'button',
                          className: 'cms-q-iconbtn',
                          style: { width: '20px', height: '20px' },
                          title: t('teamNoticeOpenFloat'),
                          'aria-label': t('teamNoticeOpenFloat'),
                          onClick: () => {
                            const members = usage.data.children.map(child => ({
                              id: child.id,
                              name: child.name,
                              label: child.label,
                              mode: child.mode,
                              fallbackRoute: child.route || null,
                            }))
                            closePopover(false)
                            notifications.open({
                              sessionId,
                              members,
                              fallbackParent: routeLabel(usage.data.root.route || sessionRoute),
                              manual: true,
                            })
                          },
                        }, h(Icon, { name: 'window', size: 12 })) : null,
                        h('span', { className: 'cms-q-tag cms-q-tag-fixed' }, String(1 + usage.data.children.length)))),
                    h('div', { className: 'cms-q-urow', title: usageBreakdownTitle(t, usage.data.root.totals) },
                      h('div', { className: 'cms-q-urow-main' },
                        h('span', { className: 'cms-q-uleft' },
                          h('span', { className: usage.data.root.running ? 'cms-q-dot' : 'cms-q-dot-idle' }),
                          h('span', { className: 'cms-q-uname' }, t('usageRootRole')),
                          usage.data.root.route ? h('span', { className: 'cms-q-tag', style: modelTagStyle(usageModelColors.get(routeKey(usage.data.root.route))) }, disambiguatedModelLabel(usage.data.root.route, usageAllRoutes)) : null),
                        h('span', { className: 'cms-q-umeta' },
                          formatDurationCompact(usage.data.root.durationMs) ? h('span', null, formatDurationCompact(usage.data.root.durationMs)) : null,
                          h('span', { className: 'cms-q-utok' }, formatTokensCompact(usage.data.root.totals.totalTokens))))),
                    usage.data.children.map(child => {
                      const label = child.name || child.label || child.id.replace(/^session-/, '').slice(0, 8)
                      const modelColor = child.route ? usageModelColors.get(routeKey(child.route)) : undefined
                      const modelName = child.mode === 'external' ? t('usageExternal')
                        : child.failed ? t('usageReadFailed')
                        : child.route ? disambiguatedModelLabel(child.route, usageAllRoutes) : t('teamNoticeWaiting')
                      return h('div', { key: child.id, className: 'cms-q-urow', title: (child.route ? child.route.provider + '/' + child.route.model + ' · ' : '') + usageBreakdownTitle(t, child.totals) },
                        h('div', { className: 'cms-q-urow-main' },
                          h('span', { className: 'cms-q-uleft' },
                            h('span', { className: child.running ? 'cms-q-dot' : 'cms-q-dot-idle' }),
                            child.depth > 1 ? h('span', { className: 'cms-q-tag' }, 'L' + child.depth) : null,
                            h('span', { className: 'cms-q-uname' }, label),
                            h('span', { className: 'cms-q-tag', style: modelTagStyle(modelColor) }, modelName)),
                          h('span', { className: 'cms-q-umeta' },
                            formatDurationCompact(child.durationMs) ? h('span', null, formatDurationCompact(child.durationMs)) : null,
                            h('span', { className: 'cms-q-utok' }, child.mode === 'external' || child.failed ? '—' : formatTokensCompact(child.totals.totalTokens)))))
                    })) : null,
                ) : null)),

            h('div', { className: 'cms-q-foot' },
              h('span', { style: { fontSize: '11px', color: C.muted } },
                t('quickLimitsSummary').replace('{depth}', limits.maxDepth).replace('{active}', limits.maxActiveSubagents)),
              openSettings ? h('button', { type: 'button', className: 'cms-q-link',
                onClick: () => { closePopover(false); openSettings(sessionId) } }, t('quickOpenAll') + ' →') : null),
          )) : null,
      )
    }

    function TeamNotice({ t, notice, close, openSettings, noticeScope }) {
      const { sessionId, members = [], preview = false, fallbackParent = '' } = notice
      const [refreshKey, setRefreshKey] = useState(0)
      const parent = useTeamParentModel(sessionId, refreshKey, { disabled: preview, fallbackModel: fallbackParent })
      const { modelById, checked, waiting, failed } = useTeamMemberModels(sessionId, members, refreshKey, { disabled: preview })
      const refreshing = !preview && refreshKey > 0 && (parent.pending || !checked)
      const loadFailed = !preview && (parent.failed || failed?.size > 0)

      const id = useId()
      const card = useRef(null)
      const focusBefore = useRef(null)
      const [navigationFailed, setNavigationFailed] = useState(false)
      const preference = useTeamNoticePreference(noticeScope, t)
      const storageKey = CONFIG + ':team-notice-pos'
      const [dragPos, setDragPos] = useState(() => {
        try {
          const raw = window.localStorage?.getItem(storageKey)
          if (!raw) return null
          const parsed = JSON.parse(raw)
          if (typeof parsed?.left === 'number' && typeof parsed?.top === 'number') {
            return clampNoticePosition(parsed, { width: 340, height: 200 }, { width: window.innerWidth, height: window.innerHeight })
          }
        } catch {}
        return null
      })
      const [dragging, setDragging] = useState(false)
      const dragRef = useRef(null)
      const dragCleanupRef = useRef(null)
      useEffect(() => {
        const element = card.current
        focusBefore.current = document.activeElement
        try { if (typeof element?.showPopover === 'function') element.showPopover() } catch {}
        return () => {
          dragCleanupRef.current?.()
          try { if (element?.matches?.(':popover-open') && typeof element.hidePopover === 'function') element.hidePopover() } catch {}
        }
      }, [])
      useEffect(() => {
        if (!dragPos) return
        const onResize = () => {
          const rect = card.current?.getBoundingClientRect?.()
          setDragPos(prev => prev ? clampNoticePosition(prev, rect || { width: 340, height: 200 }, { width: window.innerWidth, height: window.innerHeight }) : null)
        }
        window.addEventListener('resize', onResize)
        return () => window.removeEventListener('resize', onResize)
      }, [!!dragPos])
      const saveDragPos = next => {
        try {
          if (next) window.localStorage?.setItem(storageKey, JSON.stringify(next))
          else window.localStorage?.removeItem(storageKey)
        } catch {}
      }
      const startDrag = event => {
        if (event.button !== 0 || event.target?.closest?.('button')) return
        const rect = card.current?.getBoundingClientRect?.()
        if (!rect) return
        event.preventDefault()
        dragCleanupRef.current?.()
        const origin = { x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, width: rect.width, height: rect.height }
        dragRef.current = { origin, last: { left: Math.round(rect.left), top: Math.round(rect.top) }, moved: false }
        setDragging(true)
        const onMove = moveEvent => {
          const state = dragRef.current
          if (!state) return
          const dx = moveEvent.clientX - state.origin.x
          const dy = moveEvent.clientY - state.origin.y
          if (!state.moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return
          state.moved = true
          const clamped = clampNoticePosition(
            { left: state.origin.left + dx, top: state.origin.top + dy },
            { width: state.origin.width, height: state.origin.height },
            { width: window.innerWidth, height: window.innerHeight },
          )
          state.last = clamped
          setDragPos(clamped)
        }
        const cleanup = () => {
          window.removeEventListener('pointermove', onMove)
          window.removeEventListener('pointerup', onEnd)
          window.removeEventListener('pointercancel', onEnd)
          dragCleanupRef.current = null
        }
        const onEnd = () => {
          cleanup()
          const state = dragRef.current
          dragRef.current = null
          setDragging(false)
          if (state?.moved) saveDragPos(state.last)
        }
        dragCleanupRef.current = cleanup
        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onEnd)
        window.addEventListener('pointercancel', onEnd)
      }
      const resetDragPos = event => {
        if (event.target?.closest?.('button')) return
        setDragPos(null)
        saveDragPos(null)
      }
      const errorText = preference.error || (navigationFailed ? t('teamNoticeNavError') : '') || (loadFailed ? t('teamNoticeRefreshFailed') : '')
      useEffect(() => {
        if (!dragPos) return
        const rect = card.current?.getBoundingClientRect?.()
        if (!rect) return
        setDragPos(prev => {
          if (!prev) return null
          const clamped = clampNoticePosition(prev, rect, { width: window.innerWidth, height: window.innerHeight })
          return clamped.left === prev.left && clamped.top === prev.top ? prev : clamped
        })
      }, [!!dragPos, errorText, members.length])
      const dismiss = () => {
        if (card.current?.contains(document.activeElement) && focusBefore.current?.isConnected) {
          focusBefore.current.focus({ preventScroll: true })
        }
        close(sessionId)
      }
      const mute = async () => { if (await preference.setMuted(true)) dismiss() }
      const position = {
        ...(dragPos
          ? { left: dragPos.left + 'px', top: dragPos.top + 'px', right: 'auto' }
          : { top: 'max(52px, env(safe-area-inset-top))', right: '16px' }),
        userSelect: dragging ? 'none' : undefined,
      }
      const row = (label, model, state, key) => h('div', { key, className: 'cms-tn-row' },
        h('dt', { className: 'cms-tn-member', title: label }, label),
        h('dd', {
          className: state === 'error' ? 'cms-tn-model cms-tn-model-err' : state === 'muted' ? 'cms-tn-model cms-tn-model-muted' : 'cms-tn-model',
          title: model,
        }, model))
      return h(React.Fragment, null,
        h('style', null, NOTICE_CSS),
        h('section', { ref: card, popover: 'manual', className: 'cms-tn-card', style: position, 'aria-labelledby': id,
          onKeyDown: event => { if (event.key === 'Escape' && !preference.saving) { event.preventDefault(); event.stopPropagation(); dismiss() } } },
          h('div', {
            className: 'cms-tn-head',
            title: t('teamNoticeDragHint'),
            onPointerDown: startDrag,
            onDoubleClick: resetDragPos,
            style: { cursor: dragging ? 'grabbing' : 'grab' },
          },
            h('div', { className: 'cms-tn-title-wrap' },
              h('span', { style: { color: C.muted, display: 'inline-flex', opacity: 0.65 } }, h(Icon, { name: 'grip', size: 13 })),
              h('span', { className: 'cms-tn-dot', 'aria-hidden': true }),
              h('h2', { id, className: 'cms-tn-title' }, t('teamNoticeTitle')),
              preview ? h('span', { className: 'cms-pill', style: { marginLeft: '2px', fontSize: '10px', lineHeight: '15px', padding: '0 5px' } }, t('teamNoticePreviewTag')) : null),
            h('div', { className: 'cms-tn-actions-head' },
              !preview ? h('button', { type: 'button', 'aria-label': t('teamNoticeRefresh'), 'aria-disabled': refreshing ? 'true' : undefined,
                title: t(refreshing ? 'teamNoticeRefreshing' : 'teamNoticeRefresh'),
                className: 'cms-tn-iconbtn',
                onClick: () => { if (!refreshing) setRefreshKey(key => key + 1) } }, h(Icon, { name: 'refresh', size: 13 })) : null,
              h('button', { type: 'button', onClick: dismiss, disabled: preference.saving, 'aria-label': t('teamNoticeClose'),
                title: t('teamNoticeClose'), className: 'cms-tn-iconbtn' }, h(Icon, { name: 'close', size: 13 })))),
          h('div', { className: 'cms-tn-body' },
            h('dl', { tabIndex: 0, 'aria-label': t('teamNoticeList'), 'aria-busy': refreshing, className: 'cms-tn-list' },
              row(
                t('teamNoticeMain'),
                parent.model || t(parent.pending ? 'teamNoticeWaiting' : 'teamNoticeUnavailable'),
                parent.model ? 'ok' : parent.pending ? 'muted' : 'error',
                'lead',
              ),
              members.map(member => {
                const model = member.previewText || routeLabel(modelById.get(member.id) || member.fallbackRoute)
                const pending = !preview && member.mode !== 'external' && (!waiting || waiting.has(member.id))
                const unavailable = !preview && failed?.has(member.id)
                if (!model && !pending && !unavailable) return null
                return row(
                  member.name || member.label || member.id.replace(/^session-/, '').slice(0, 8),
                  model || t(unavailable ? 'teamNoticeUnavailable' : 'teamNoticeWaiting'),
                  model ? (member.previewMuted ? 'muted' : 'ok') : unavailable ? 'error' : 'muted',
                  member.id,
                )
              })),
            h('div', { className: 'cms-tn-foot' },
              openSettings && !preview ? h('button', { type: 'button', className: 'cms-tn-btn cms-tn-btn-primary', onClick: () => {
                if (openSettings(sessionId)) close(sessionId)
                else setNavigationFailed(true)
              } }, t('teamNoticeSettings')) : null,
              h('button', { type: 'button', className: 'cms-tn-btn', onClick: mute, disabled: preference.saving || !preference.writable }, t('teamNoticeMute'))),
            errorText ? h('div', { role: 'status', className: 'cms-tn-alert' },
              h('span', { style: { display: 'inline-flex', marginTop: '1px', flex: '0 0 auto' } }, h(Icon, { name: 'info', size: 13 })),
              h('span', { style: { minWidth: 0, flex: '1 1 auto' } }, errorText)) : null)))
    }

    function TeamNoticeOverlay({ t, notifications, openSettings, noticeScope }) {
      const notice = useSource(notifications)
      const message = notice ? [t('teamNoticeTitle'), openSettings ? t('teamNoticeActions') : ''].filter(Boolean).join(' · ') : ''
      const nativeAnnouncement = typeof document.ariaNotify === 'function'
      useEffect(() => {
        if (message && nativeAnnouncement) document.ariaNotify(message)
      }, [message, nativeAnnouncement])
      return h(React.Fragment, null,
        h('span', { role: 'status', style: { position: 'absolute', inlineSize: 1, blockSize: 1, overflow: 'hidden', clipPath: 'inset(50%)' } },
          nativeAnnouncement ? '' : message),
        notice ? h(TeamNotice, { key: (notice.preview ? 'preview:' : 'live:') + notice.sessionId, t, notice, close: notifications.dismiss, openSettings, noticeScope }) : null)
    }

    function ConversationModels({ ctx, sessionId, useProjection, useSession, notifications, noticeScope }) {
      if (useSession(state => state.subagent !== null)) return null
      return h(ObserveTeam, { ctx, sessionId, useProjection, notifications, noticeScope })
    }

    function AuxiliaryModelSection({ scope, snap, t, catalog, blocked, missing, setBusy }) {
      const editor = useEditor(scope, snap, nativeAuxiliaryValue, setBusy, t)
      const value = editor.value
      const saved = nativeAuxiliaryValue(snap.value || {})
      const titleId = useId()
      const modelRef = useRef(null)
      const modelHelpId = useId()
      const autoRoute = catalog?.auxiliaryAutomatic && typeof catalog.auxiliaryAutomatic === 'object'
        ? catalog.auxiliaryAutomatic
        : null
      const autoPreviewLabel = autoRoute
        ? t('auxiliaryModeAutomatic') + ' · ' + autoRoute.provider + '/' + autoRoute.model
        : catalog?.auxiliaryAutomatic === 'primary'
          ? t('auxiliaryModeAutomatic') + ' · ' + t('auxiliaryAutoPrimary')
          : t('auxiliaryModeAutomatic')
      const autoOptionLabel = autoRoute
        ? t('auxiliaryModeAutomatic') + ' (' + shortModelName(autoRoute) + ')'
        : catalog?.auxiliaryAutomatic === 'primary'
          ? t('auxiliaryModeAutomatic') + ' (' + t('auxiliaryAutoPrimary') + ')'
          : t('auxiliaryModeAutomatic')
      const activeBase = saved.mode === 'custom'
        ? (saved.provider && saved.model ? saved.provider + '/' + saved.model : t('auxiliaryCustomFallback'))
        : autoPreviewLabel
      const activeText = saved.reasoningEffort
        ? activeBase + ' · ' + t('reasoningEffortActive').replace('{effort}', saved.reasoningEffort)
        : activeBase
      const targetRoute = value.mode === 'custom'
        ? (value.provider && value.model ? { provider: value.provider, model: value.model } : null)
        : autoRoute
      const submit = async () => {
        if (blocked) return
        if (editor.dirty && value.mode === 'custom'
          && !containsRoute(catalog, { provider: value.provider, model: value.model })) {
          editor.setInvalid(true)
          if (modelRef.current && typeof modelRef.current.focus === 'function') modelRef.current.focus()
          return
        }
        if (editor.dirty) {
          const ops = nativeAuxiliaryOps(editor.baseline, value)
          if (ops.length) await editor.save(ops)
        }
      }
      const changeMode = mode => {
        const nextRoute = mode === 'custom'
          ? (value.provider && value.model ? { provider: value.provider, model: value.model } : null)
          : autoRoute
        const nextEffort = compatibleEffort(catalog, nextRoute, value.reasoningEffort)
        editor.change({ ...value, mode, reasoningEffort: nextEffort })
      }
      const changeRoute = route => {
        const nextEffort = compatibleEffort(catalog, route, value.reasoningEffort)
        editor.change({ ...value, provider: route.provider, model: route.model, reasoningEffort: nextEffort })
      }
      return h(Card, { title: t('auxiliaryCardTitle'), titleId, hint: t('auxiliaryCardHint'), icon: 'wand', accent: C.violet, headingLevel: 'h3' },
        missing ? h(Note, { icon: 'info' }, t('auxiliaryUnavailable')) : null,
        !missing && snap.status === 'ready'
          ? h('p', { style: S.effective }, t('effective'), h('strong', { className: 'cms-saved' }, activeText))
          : null,
        h('form', { className: 'cms-stack', 'aria-labelledby': titleId, onSubmit: e => { e.preventDefault(); void submit() }, noValidate: true },
          h(Select, { label: t('auxiliaryModeLabel'), value: value.mode, disabled: blocked, onChange: changeMode },
            h(Option, { value: 'automatic' }, autoOptionLabel),
            h(Option, { value: 'custom' }, t('auxiliaryModeCustom'))),
          value.mode === 'custom'
            ? h(ModelPicker, { t, catalog, label: t('auxiliaryCustomModel'),
              value: { provider: value.provider, model: value.model },
              disabled: blocked, onChange: changeRoute, invalid: editor.invalid, describedBy: modelHelpId, selectRef: modelRef })
            : null,
          h(ReasoningSelect, {
            t, catalog, route: targetRoute, value: value.reasoningEffort, disabled: blocked,
            onChange: effort => { editor.change({ ...value, reasoningEffort: effort }) },
            label: t('auxiliaryReasoningLabel'),
            hint: t('auxiliaryReasoningHint'),
          }),
          h(Note, { icon: 'info' }, t('auxiliaryUsageNote')),
          h('span', { id: modelHelpId, role: 'status', className: 'cms-field-error', hidden: !editor.invalid }, editor.invalid ? t('needModel') : ''),
          h(EditorFooter, { editor, t, disabled: blocked }),
        ),
      )
    }

    function AutoReviewSection({ scope, snap, auxSnap, pluginScope, pluginSnap, t, catalog, blocked, pluginBlocked, missing, pluginMissing, setBusy }) {
      const editor = useEditor(scope, snap, nativeAutoReviewValue, setBusy, t)
      const fallbackEditor = useEditor(pluginScope, pluginSnap, autoReviewFallbackValue, setBusy, t)
      const value = editor.value
      const saved = nativeAutoReviewValue(snap.value || {})
      const sharedAux = sharedAuxiliaryValue(auxSnap?.value || {})
      const savedFallback = autoReviewFallbackValue(pluginSnap?.value || {})
      const titleId = useId()
      const modelRef = useRef(null)
      const modelHelpId = useId()
      const savedAuxPreview = resolveAuxiliaryPreviewRoute({ mode: 'auxiliary' }, sharedAux, catalog, null)
      const savedAuxAutoPrimary = sharedAux.mode === 'automatic' && catalog?.auxiliaryAutomatic === 'primary'
      const activeBase = saved.mode === 'primary'
        ? t('autoReviewModePrimary')
        : saved.mode === 'auxiliary'
          ? (savedAuxPreview
            ? t('autoReviewModeAuxiliary') + ' · ' + savedAuxPreview.provider + '/' + savedAuxPreview.model
            : savedAuxAutoPrimary
              ? t('autoReviewModeAuxiliary') + ' · ' + t('auxiliaryAutoPrimary')
              : t('autoReviewModeAuxiliary'))
          : (saved.provider && saved.model
            ? saved.provider + '/' + saved.model
            : t('autoReviewCustomFallback'))
      const activeParts = [activeBase]
      if (saved.reasoningEffort) activeParts.push(t('reasoningEffortActive').replace('{effort}', saved.reasoningEffort))
      if (!savedFallback) activeParts.push(t('autoReviewFallbackOffTag'))
      const activeText = activeParts.join(' · ')
      const targetRoute = resolveAuxiliaryPreviewRoute(value, sharedAux, catalog, null)
      const effortInfo = reasoningChoicesFor(catalog, targetRoute)
      const inheritedAuxEffort = value.mode === 'auxiliary' && sharedAux.reasoningEffort
        ? (effortInfo.efforts.find(e => e.id === sharedAux.reasoningEffort)?.name || sharedAux.reasoningEffort)
        : ''
      const combinedDirty = editor.dirty || fallbackEditor.dirty
      const combinedSaving = editor.saving || fallbackEditor.saving
      const combinedConflict = editor.conflict || fallbackEditor.conflict
      const submit = async () => {
        if (blocked && pluginBlocked) return
        if (editor.dirty && value.mode === 'custom'
          && !containsRoute(catalog, { provider: value.provider, model: value.model })) {
          editor.setInvalid(true)
          if (modelRef.current && typeof modelRef.current.focus === 'function') modelRef.current.focus()
          return
        }
        if (editor.dirty && !blocked) {
          const ops = nativeAutoReviewOps(editor.baseline, value)
          if (ops.length) await editor.save(ops)
        }
        if (fallbackEditor.dirty && !pluginBlocked) {
          await fallbackEditor.save([{ op: 'set', path: ['autoReviewFallback'], value: fallbackEditor.value }])
        }
      }
      const changeMode = mode => {
        const draft = { ...value, mode }
        const nextRoute = resolveAuxiliaryPreviewRoute(draft, sharedAux, catalog, null)
        const nextEffort = compatibleEffort(catalog, nextRoute, value.reasoningEffort)
        editor.change({ ...draft, reasoningEffort: nextEffort })
      }
      const changeRoute = route => {
        const nextEffort = compatibleEffort(catalog, route, value.reasoningEffort)
        editor.change({ ...value, provider: route.provider, model: route.model, reasoningEffort: nextEffort })
      }
      const combinedEditor = {
        dirty: combinedDirty,
        saving: combinedSaving,
        conflict: combinedConflict,
        overlap: editor.overlap || fallbackEditor.overlap,
        error: editor.error || fallbackEditor.error,
        message: editor.message || fallbackEditor.message,
        warning: editor.warning || fallbackEditor.warning,
        discard: () => { editor.discard(); fallbackEditor.discard() },
        rebase: () => { if (editor.conflict) editor.rebase(); if (fallbackEditor.conflict) fallbackEditor.rebase() },
      }
      return h(Card, { title: t('autoReviewCardTitle'), titleId, hint: t('autoReviewCardHint'), icon: 'shieldCheck', accent: C.warn, headingLevel: 'h3' },
        missing ? h(Note, { icon: 'info' }, t('autoReviewUnavailable')) : null,
        !missing && snap.status === 'ready'
          ? h('p', { style: S.effective }, t('effective'), h('strong', { className: 'cms-saved' }, activeText))
          : null,
        h('form', { className: 'cms-stack', 'aria-labelledby': titleId, onSubmit: e => { e.preventDefault(); void submit() }, noValidate: true },
          h(Select, { label: t('autoReviewModeLabel'), value: value.mode, disabled: blocked, onChange: changeMode },
            h(Option, { value: 'primary' }, t('autoReviewModePrimary')),
            h(Option, { value: 'auxiliary' }, savedAuxPreview
              ? t('autoReviewModeAuxiliary') + ' (' + shortModelName(savedAuxPreview) + ')'
              : savedAuxAutoPrimary
                ? t('autoReviewModeAuxiliary') + ' (' + t('auxiliaryAutoPrimary') + ')'
                : t('autoReviewModeAuxiliary')),
            h(Option, { value: 'custom' }, t('autoReviewModeCustom'))),
          value.mode === 'custom'
            ? h(ModelPicker, { t, catalog, label: t('autoReviewCustomModel'),
              value: { provider: value.provider, model: value.model },
              disabled: blocked, onChange: changeRoute, invalid: editor.invalid, describedBy: modelHelpId, selectRef: modelRef })
            : null,
          h(ReasoningSelect, {
            t, catalog, route: targetRoute, value: value.reasoningEffort, disabled: blocked,
            onChange: effort => { editor.change({ ...value, reasoningEffort: effort }) },
            label: t('autoReviewReasoningLabel'),
            defaultLabel: inheritedAuxEffort
              ? t('autoReviewEffortInheritAuxiliary').replace('{effort}', inheritedAuxEffort)
              : undefined,
            hint: t('autoReviewReasoningHint'),
          }),
          !pluginMissing ? h(Toggle, {
            label: t('autoReviewFallbackLabel'),
            hint: t('autoReviewFallbackHint'),
            checked: fallbackEditor.value,
            disabled: pluginBlocked,
            onChange: fallbackEditor.change,
          }) : null,
          h('span', { id: modelHelpId, role: 'status', className: 'cms-field-error', hidden: !editor.invalid }, editor.invalid ? t('needModel') : ''),
          h(EditorFooter, { editor: combinedEditor, t, disabled: blocked && pluginBlocked }),
        ),
      )
    }

    function ForceSection({ scope, snap, t, blocked, missing, setBusy }) {
      const titleId = useId()
      const editor = useEditor(scope, snap, agentTeamDefaultValue, setBusy, t)
      return h(Card, { title: t('forceTitle'), titleId, hint: t('forceHint'), icon: 'sparkles', accent: C.ok, headingLevel: 'h3' },
        missing ? h(Note, { icon: 'info' }, t('teamDefaultUnavailable')) : null,
        h('form', { className: 'cms-stack', 'aria-labelledby': titleId, onSubmit: e => { e.preventDefault(); if (blocked) return; void editor.save([{ op: 'set', path: ['defaultEnabled'], value: editor.value }]) } },
          h(Toggle, { label: t('forceLabel'), checked: editor.value, disabled: blocked, onChange: editor.change }),
          h(EditorFooter, { editor, t, disabled: blocked }),
        ),
      )
    }
    function Panel({ ctx, t, useSessions, navigation, noticeScope, notifications, onBack }) {
      const nativeScope = useMemo(() => ctx.configForms.get(NATIVE_MODEL_CONFIG), [ctx])
      const limitsScope = useMemo(() => ctx.configForms.get(NATIVE_SUBAGENT_CONFIG), [ctx])
      const reviewScope = useMemo(() => ctx.configForms.get(NATIVE_AUTO_REVIEW_CONFIG), [ctx])
      const auxScope = useMemo(() => ctx.configForms.get(NATIVE_AUXILIARY_CONFIG), [ctx])
      const teamScope = useMemo(() => ctx.configForms.get(NATIVE_AGENT_TEAM_CONFIG), [ctx])
      const pluginScope = useMemo(() => ctx.configForms.get(CONFIG), [ctx])
      const mirror = useMemo(() => ctx.configForms.describe(), [ctx])
      const nativeSnap = useSource(nativeScope)
      const limitsSnap = useSource(limitsScope)
      const reviewSnap = useSource(reviewScope)
      const auxSnap = useSource(auxScope)
      const teamSnap = useSource(teamScope)
      const pluginSnap = useSource(pluginScope)
      const mirrorSnap = useSource(mirror)
      const sessions = useSessions(state => state)
      const hookRows = sessionRows(sessions)
      const [freshIds, setFreshIds] = useState(null)
      const [catalog, setCatalog] = useState({ groups: [], default: null, auxiliaryAutomatic: null, loading: true, loaded: false })
      const [refreshing, setRefreshing] = useState(false)
      const [refreshKey, setRefreshKey] = useState(0)
      const [refreshMessage, setRefreshMessage] = useState('')
      const [refreshError, setRefreshError] = useState('')
      const [availability, setAvailability] = useState({
        nativePresent: null, limitsPresent: null, auxPresent: null, reviewPresent: null, teamPresent: null, pluginPresent: null, writable: null, mirrorView: null,
      })
      const [busyCount, setBusyCount] = useState(0)
      const busy = useCallback(active => setBusyCount(n => Math.max(0, n + (active ? 1 : -1))), [])
      const refreshLock = useRef(false)
      const alive = useRef(true)
      const refreshTimer = useRef(null)
      const modelsTitleId = useId()
      const limitsTitleId = useId()
      const clearRefreshTimer = () => { if (refreshTimer.current) { clearTimeout(refreshTimer.current); refreshTimer.current = null } }
      const refresh = useCallback(async (announce) => {
        if (refreshLock.current) return
        refreshLock.current = true
        clearRefreshTimer()
        setRefreshing(true); setRefreshMessage(''); setRefreshError('')
        setCatalog(previous => Object.assign({}, previous, { loading: true }))
        const results = await Promise.allSettled([
          ctx.sessions.refresh(), ctx.remote.models.catalog(), ctx.remote.settings.describe(), ctx.remote.session.list({}), mirror.ensure(),
        ])
        if (!alive.current) { refreshLock.current = false; return }
        const errors = []
        const response = (index, label) => {
          const settled = results[index]
          if (settled.status === 'rejected') { errors.push(label + ': ' + (settled.reason && settled.reason.message || String(settled.reason))); return null }
          const result = settled.value
          if (!result || !result.ok) { errors.push(label + ': ' + (result && result.error && result.error.message || t('error'))); return null }
          return result.value
        }
        if (results[0].status === 'rejected') errors.push(t('sessions') + ': ' + String(results[0].reason))
        const models = response(1, t('models'))
        if (models) {
          setCatalog({
            groups: models.groups || [],
            default: models.default || null,
            auxiliaryAutomatic: models.auxiliaryAutomatic ?? null,
            loading: false,
            loaded: true,
          })
          if ((models.failures || []).length) errors.push(t('partial') + models.failures.map(f => f.name + ': ' + f.message).join('; '))
        } else setCatalog(previous => Object.assign({}, previous, { loading: false }))
        const config = response(2, t('config'))
        if (config) {
          const namespaces = config.namespaces || []
          const nativeView = namespaces.find(view => view.ns === NATIVE_MODEL_CONFIG)
          const limitsView = namespaces.find(view => view.ns === NATIVE_SUBAGENT_CONFIG)
          const reviewView = namespaces.find(view => view.ns === NATIVE_AUTO_REVIEW_CONFIG)
          const auxView = namespaces.find(view => view.ns === NATIVE_AUXILIARY_CONFIG)
          const teamView = namespaces.find(view => view.ns === NATIVE_AGENT_TEAM_CONFIG)
          const pluginView = namespaces.find(view => view.ns === CONFIG)
          const accept = (view, scope) => {
            if (!view) return
            const currentRevision = scope.getSnapshot().revision
            if (currentRevision === undefined || view.revision >= currentRevision) mirror.acceptView(view)
          }
          accept(nativeView, nativeScope)
          accept(limitsView, limitsScope)
          accept(reviewView, reviewScope)
          accept(auxView, auxScope)
          accept(teamView, teamScope)
          accept(pluginView, pluginScope)
          if (!nativeView) errors.push(t('nativeUnavailable'))
          if (!limitsView) errors.push(t('limitsUnavailable'))
          if (!pluginView) errors.push(t('unavailable'))
          const heldMirror = mirror.getSnapshot()
          if (!heldMirror.view) errors.push(heldMirror.error || t('configLoading'))
          setAvailability({
            nativePresent: !!nativeView && !!heldMirror.view,
            limitsPresent: !!limitsView && !!heldMirror.view,
            auxPresent: !!auxView && !!heldMirror.view,
            reviewPresent: !!reviewView && !!heldMirror.view,
            teamPresent: !!teamView && !!heldMirror.view,
            pluginPresent: !!pluginView && !!heldMirror.view,
            writable: config.writable === true,
            mirrorView: heldMirror.view,
            mirrorSnapshot: heldMirror,
          })
        }
        const list = response(3, t('sessions'))
        if (list) setFreshIds({ ids: (list.items || []).filter(row => row.origin !== 'subagent').map(row => row.sessionId), baseline: ctx.sessions.list.getSnapshot() })
        setRefreshError(errors.length ? t('refreshFailed') + errors.join(' · ') : '')
        if (!errors.length && announce) {
          setRefreshMessage(t('refreshed'))
          refreshTimer.current = setTimeout(() => { if (alive.current) setRefreshMessage('') }, 3000)
        } else setRefreshMessage('')
        setRefreshKey(key => key + 1); setRefreshing(false); refreshLock.current = false
      }, [ctx, mirror, nativeScope, limitsScope, reviewScope, auxScope, teamScope, pluginScope, t])
      useEffect(() => {
        alive.current = true
        void refresh(false)
        return () => { alive.current = false; clearRefreshTimer() }
      }, [refresh])
      const rows = freshIds === null || sessions !== freshIds.baseline ? hookRows : freshIds.ids
        .map(id => hookRows.find(row => row.id === id) || { id, title: id, current: false, teamEnabled: null, hasModelRequest: null })
      const localFresh = mirrorSnap.view === availability.mirrorView
      const nativeMissing = (localFresh && availability.nativePresent === false) || nativeSnap.status === 'unavailable'
      const limitsMissing = (localFresh && availability.limitsPresent === false) || limitsSnap.status === 'unavailable'
      const auxMissing = (localFresh && availability.auxPresent === false) || auxSnap.status === 'unavailable'
      const reviewMissing = (localFresh && availability.reviewPresent === false) || reviewSnap.status === 'unavailable'
      const teamMissing = (localFresh && availability.teamPresent === false) || teamSnap.status === 'unavailable'
      const pluginMissing = (localFresh && availability.pluginPresent === false) || pluginSnap.status === 'unavailable'
      const writable = localFresh && availability.writable !== null
        ? availability.writable
        : (nativeSnap.status === 'ready' ? nativeSnap.writable : limitsSnap.status === 'ready' ? limitsSnap.writable : pluginSnap.writable)
      const nativeBlocked = refreshing || busyCount > 0 || nativeSnap.status !== 'ready' || nativeMissing || !writable
      const limitsBlocked = refreshing || busyCount > 0 || limitsSnap.status !== 'ready' || limitsMissing || !writable
      const auxBlocked = refreshing || busyCount > 0 || auxSnap.status !== 'ready' || auxMissing || !writable
      const reviewBlocked = refreshing || busyCount > 0 || reviewSnap.status !== 'ready' || reviewMissing || !writable
      const teamBlocked = refreshing || busyCount > 0 || teamSnap.status !== 'ready' || teamMissing || !writable
      const pluginBlocked = refreshing || busyCount > 0 || pluginSnap.status !== 'ready' || pluginMissing || !writable
      const loadingAny = nativeSnap.status === 'loading' || limitsSnap.status === 'loading' || auxSnap.status === 'loading' || reviewSnap.status === 'loading' || teamSnap.status === 'loading' || pluginSnap.status === 'loading'
      const openPreviewNotice = useCallback(() => {
        if (!notifications) return
        const currentRow = rows.find(row => row.current) || rows[0]
        const proj = currentRow ? sessions?.projectionsBySession?.[currentRow.id]?.values : null
        const liveMembers = Array.isArray(proj?.subagentCatalog) ? proj.subagentCatalog : []
        if (currentRow && currentRow.current && proj?.agentTeam?.enabled === true && liveMembers.length > 0) {
          notifications.open({
            sessionId: currentRow.id,
            members: liveMembers,
            fallbackParent: routeLabel(proj?.modelSelection?.lastUsed || proj?.modelSelection?.pending || catalog.default),
            manual: true,
          })
          return
        }
        const def = defaultValue(nativeSnap.value || {})
        const mainRoute = proj?.modelSelection?.lastUsed || proj?.modelSelection?.pending || catalog.default
        notifications.open({
          sessionId: '__preview__',
          preview: true,
          fallbackParent: routeLabel(mainRoute) || t('parent'),
          members: [{
            id: '__preview_sub__',
            name: t('teamNoticePreviewChild'),
            previewText: def.routingEnabled ? (def.defaultProvider + ' / ' + def.defaultModel) : t('teamNoticePreviewNoSub'),
            previewMuted: !def.routingEnabled,
          }],
        })
      }, [notifications, rows, sessions, catalog.default, nativeSnap.value, t])
      return h('div', { id: ROOT, className: ROOT, style: S.wrap, 'aria-busy': refreshing },
        h('style', null, PANEL_CSS),
        h('div', { style: S.inner, className: 'cms-inner' },
          h('div', { style: { display: 'grid', gap: '10px' } },
            onBack ? h('div', { style: { display: 'flex', alignItems: 'center' } },
              h('button', { type: 'button', className: 'cms-btn', onClick: onBack, style: S.button },
                h(Icon, { name: 'back', size: 13 }),
                h('span', null, t('backToSession')))) : null,
            h('header', { style: S.header },
              h('div', { style: S.headerText },
                h('div', { className: 'cms-hero-row' },
                  h('span', { className: 'cms-hero-icon' }, h(PanelIcon, { size: 18 })),
                  h('h1', { style: { ...S.title, margin: 0 } }, t('panelTitle'))),
                h('p', { style: S.sub }, t('intro'))),
              h('button', { type: 'button', title: t('refresh'), 'aria-label': t('refresh'),
                className: 'cms-btn',
                disabled: refreshing || busyCount > 0, onClick: () => { void refresh(true) },
                style: Object.assign({}, S.button, refreshing || busyCount > 0 ? S.disabled : {}) },
                h(Icon, { name: 'refresh', size: 13 }),
                h('span', null, t(refreshing ? 'refreshing' : 'refreshAction'))))),
          h('div', { className: 'cms-stack-sm cms-feedback' },
            h(LiveNote, { ok: true, icon: 'check', text: refreshMessage }),
            h(LiveNote, { error: true, icon: 'info', text: refreshError || (availability.mirrorSnapshot === mirrorSnap ? '' : mirrorSnap.error) }),
            h(Note, { icon: 'info' }, loadingAny ? t('configLoading') : !writable ? t('readOnly') : '')),
          h('section', { 'aria-labelledby': modelsTitleId },
            h('h2', { style: S.groupTitle, id: modelsTitleId }, t('workerSettings')),
            h('div', { style: S.card },
              h(GlobalSection, { scope: nativeScope, snap: nativeSnap, pluginScope, pluginSnap, t, catalog, blocked: nativeBlocked, pluginBlocked, missing: nativeMissing, pluginMissing, setBusy: busy }),
              h(AllowlistSection, { scope: nativeScope, snap: nativeSnap, t, catalog, blocked: nativeBlocked, missing: nativeMissing, setBusy: busy }))),
          h('section', null,
            h('h2', { style: S.groupTitle }, t('auxiliarySectionTitle')),
            h('div', { style: S.card },
              h(AuxiliaryModelSection, { scope: auxScope, snap: auxSnap, t, catalog, blocked: auxBlocked, missing: auxMissing, setBusy: busy }),
              h(AutoReviewSection, { scope: reviewScope, snap: reviewSnap, auxSnap, pluginScope, pluginSnap, t, catalog, blocked: reviewBlocked, pluginBlocked, missing: reviewMissing, pluginMissing, setBusy: busy }))),
          h('section', { 'aria-labelledby': limitsTitleId },
            h('h2', { style: S.groupTitle, id: limitsTitleId }, t('limitsSectionTitle')),
            h('div', { style: S.card },
              h(LimitsSection, { scope: limitsScope, snap: limitsSnap, t, blocked: limitsBlocked, missing: limitsMissing, setBusy: busy }))),
          h('section', null,
            h('h2', { style: S.groupTitle }, t('teamsTitle')),
            h('div', { style: S.card },
              h(ForceSection, { scope: teamScope, snap: teamSnap, t, blocked: teamBlocked, missing: teamMissing, setBusy: busy }),
              h(SessionTeamSection, { ctx, t, rows, sessionsLoading: !sessions || sessions.phase === 'pending', refreshKey, navigation }),
              h(TeamNoticePreference, { t, noticeScope, onPreview: openPreviewNotice }),
              h(ShortcutPreference, { t, pluginScope }))),
          h('section', null,
            h('h2', { style: S.groupTitle }, t('usageSectionTitle')),
            h('div', { style: S.card },
              h(ObservatorySection, { t, rows, sessionsLoading: !sessions || sessions.phase === 'pending', refreshKey, navigation }))),
          h('section', null,
            h('div', { style: S.card }, h(UpdateSection, { t }))),
          h(Details, { summary: t('details') }, t('scopeHint')),
        ))
    }
    function PluginDetailAction({ subject, t, openSettings }) {
      if (!openSettings || !isOwnBundleSubject(subject, BUNDLE_ID)) return null
      return h(Button, { icon: 'sliders', onClick: () => { openSettings() } }, t('detailOpenSettings'))
    }

    function PluginDetailSection({ subject, t }) {
      if (!isOwnBundleSubject(subject, BUNDLE_ID)) return null
      return h('div', { className: 'cms-detail-scope' },
        h('style', null, DETAIL_CSS),
        h('h2', { style: S.groupTitle }, t('detailAboutSection')),
        h('div', { style: S.card },
          h(Card, { title: t('detailAboutTitle'), hint: t('detailAboutHint'), icon: 'info', accent: C.accent, headingLevel: 'h3' },
            h('div', { className: 'cms-stack' },
              h('dl', { className: 'cms-about-grid' },
                h(VersionRow, { label: t('detailAboutPackage') }, h('code', { style: S.code }, BUNDLE_ID)),
                h(VersionRow, { label: t('detailAboutRepo') },
                  h('a', { href: REPO_URL, target: '_blank', rel: 'noopener noreferrer', style: S.link }, 'WTYJ/dsh-cross-model-subagent')),
                h(VersionRow, { label: t('detailAboutLicense') }, h('span', { style: S.hint }, 'MIT'))),
              h('p', { style: S.hint }, t('scopeHint')))),
          h(UpdateSection, { t })))
    }

    function PanelIcon(props) {
      const size = typeof props.size === 'number' ? props.size : 20
      return h('svg', { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false },
        h('rect', { x: 9, y: 3, width: 6, height: 5.5, rx: 1.5 }),
        h('path', { d: 'M12 8.5v3.5' }),
        h('path', { d: 'M6.5 15.5V14a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v1.5' }),
        h('rect', { x: 4, y: 15.5, width: 5, height: 5, rx: 1.5 }),
        h('circle', { cx: 17.5, cy: 18, r: 2.5 }))
    }
    return {
      inject: ['slots', 'layout', 'locale', 'configForms', 'sessions', 'remote', 'remote:models', 'remote:session', 'remote:settings'],
      apply(ctx) {
        const ID = 'cross_model_subagent_settings'
        const t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.locale.register(NS, dict), 'cross-model-subagent: dictionaries')
        const notifications = teamNotifications()
        const noticeScope = ctx.configForms.get(CONFIG)
        const layout = ctx.get('layout')
        let target = null
        const navigationListeners = new Set()
        function setTarget(value) {
          target = value
          for (const notify of navigationListeners) notify()
        }
        const navigation = {
          getSnapshot: () => target,
          subscribe(fn) { navigationListeners.add(fn); return () => navigationListeners.delete(fn) },
          consume(request) { if (target === request) setTarget(null) },
        }
        function openSettings(sessionId) {
          try { layout.selectPanel(ID) } catch { return false }
          if (sessionId) setTarget({ sessionId })
          return true
        }
        function closeSettings() {
          try { layout.selectPanel(null) } catch {}
        }
        function PanelBound(props) { return h(Panel, { ctx, t, useSessions: props.useSessions, navigation, noticeScope, notifications, onBack: layout ? closeSettings : null }) }
        function ConversationModelsBound(props) { return h(ConversationModels, { ctx, sessionId: props.sessionId, useProjection: props.useProjection, useSession: props.useSession, notifications, noticeScope }) }
        function ComposerQuickBound(props) { return h(ComposerQuickEntry, { ctx, t, sessionId: props.sessionId, useProjection: props.useProjection, useSession: props.useSession, openSettings: layout ? openSettings : null, notifications }) }
        function TeamNoticeBound() { return h(TeamNoticeOverlay, { t, notifications, openSettings: layout ? openSettings : null, noticeScope }) }
        function PluginDetailActionBound(props) { return h(PluginDetailAction, { subject: props.subject, t, openSettings: layout ? openSettings : null }) }
        function PluginDetailSectionBound(props) { return h(PluginDetailSection, { subject: props.subject, t }) }
        ctx.effect(() => ctx.slots.inject('plugins.detail.actions', () => ctx.slots.register({
          name: 'plugins.detail.actions', id: 'cross-model-subagent-open-settings', order: 5, locale: NS,
        }, PluginDetailActionBound)), 'cross-model-subagent: plugin detail actions')
        ctx.effect(() => ctx.slots.inject('plugins.detail.section', () => ctx.slots.register({
          name: 'plugins.detail.section', id: 'cross-model-subagent-about-updates', order: 5, locale: NS,
        }, PluginDetailSectionBound)), 'cross-model-subagent: plugin detail section')
        ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay', id: 'cross-model-subagent-team-notice', locale: NS,
        }, TeamNoticeBound)), 'cross-model-subagent: team notice')
        ctx.effect(() => ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
          name: 'conversation.input.right', id: 'cross-model-subagent-quick', order: 5, locale: NS,
        }, ComposerQuickBound)), 'cross-model-subagent: composer quick entry')
        ctx.effect(() => ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock', id: 'cross-model-subagent-summary', order: 5, locale: NS,
        }, ConversationModelsBound)), 'cross-model-subagent: conversation models')
        ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: ID, locale: NS }, PanelBound)), 'cross-model-subagent: main panel')
        ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: ID, order: 5, label: () => t('panelIcon'), locale: NS }, PanelIcon)), 'cross-model-subagent: sidebar entry')
      },
    }
  },
})
