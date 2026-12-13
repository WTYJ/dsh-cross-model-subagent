window.__ModuleLoader__.load({
  id: 'dsh-cross-model-subagent',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useMemo, useRef, useId } = React
    const NS = 'crossModelSubagent'
    const CONFIG = 'cross-model-subagent'
    const NATIVE_MODEL_CONFIG = 'subagent-model-selection-settings'
    const NATIVE_SUBAGENT_CONFIG = 'subagent'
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
    const acceptedWrite = (result) => result === true
    function routeLabel(route) {
      return route?.provider && route?.model ? route.provider + ' / ' + route.model : ''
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
    function observeTeam(previous, enabled, catalog) {
      if (typeof enabled !== 'boolean' || !Array.isArray(catalog)) return previous
      if (!previous || !enabled) return { seen: new Set(catalog.map(row => row.id)), announced: false, members: [] }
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
        dismiss(id) { if (current?.sessionId === id) publish(null) },
        unobserve(id) { observers.delete(id); this.dismiss(id) },
        observe(sessionId, enabled, catalog) {
          const previous = observers.get(sessionId)
          const next = observeTeam(previous, enabled, catalog)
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
        panelTitle: '模型分工', panelIcon: '模型分工',
        intro: '集中管理 DSH 原生子智能体模型、自主选模白名单、递归与并行限制，以及团队协作设置；改动与 DSH 官方界面双向实时同步。',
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
        teamNoticePreference: '团队协作弹窗', teamNoticePreferenceHint: '关闭后可在这里重新开启。', teamNoticeList: '团队成员模型',
        teamNoticeWaiting: '等待模型确认…', teamNoticeUnavailable: '未能读取模型', teamNoticeActions: '可前往模型分工设置。', teamNoticeNavError: '暂时无法打开模型分工设置。',
        teamNoticeRefresh: '刷新模型', teamNoticeRefreshing: '正在刷新模型…', teamNoticeRefreshFailed: '部分模型信息暂时无法读取，请点击刷新重试。',
        teamsTitle: '团队协作',
        forceTitle: '新会话默认', forceHint: '应用于之后新建的根会话。', forceLabel: '新建根会话自动启用团队协作',
        sessionTeamTitle: '已有会话开关', sessionTeamHint: '直连 DSH 官方团队协作接口，与会话模型／推理菜单实时同步。',
        target: '目标会话', noSession: '暂无可选会话。请先创建或打开会话，再刷新。', current: '当前会话', sessionLoading: '正在加载会话…',
        sessionTeamState: '当前状态：', sessionTeamOn: '已开启', sessionTeamOff: '未开启', sessionTeamLoading: '正在读取…',
        sessionTeamEnable: '开启团队协作', sessionTeamDisable: '关闭团队协作',
        sessionTeamConfirmDisable: '该会话已有模型请求记录，关闭团队协作不会删除共享任务。确认关闭？',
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
        scopeHint: '本页所有子智能体设置直接读写 DSH 原生配置（subagent-model-selection-settings 与 subagent），会话团队开关直连官方 agentTeams 接口，不包装或替换原生委派工具，天然兼容 standard / ptc / cordis 及自定义预设。subagent_fork 保持原生父模型与缓存语义。',
        updateTitle: '版本与更新', updateHint: '检查并安装此插件的 GitHub 版本。',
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
        panelTitle: 'Model delegation', panelIcon: 'Model delegation',
        intro: 'Manage DSH’s native Subagent models, allowlist, limits, and Agent Teams settings in one place; every change stays synced with DSH’s built-in UI.',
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
        teamNoticePreference: 'Team notifications', teamNoticePreferenceHint: 'You can turn them back on here at any time.', teamNoticeList: 'Team member models',
        teamNoticeWaiting: 'Waiting for model…', teamNoticeUnavailable: 'Model unavailable', teamNoticeActions: 'Model delegation settings are available.', teamNoticeNavError: 'Could not open model delegation settings.',
        teamNoticeRefresh: 'Refresh models', teamNoticeRefreshing: 'Refreshing…', teamNoticeRefreshFailed: 'Some model information could not be loaded. Refresh to try again.',
        teamsTitle: 'Agent Teams',
        forceTitle: 'New sessions', forceHint: 'Applies to newly created root sessions.', forceLabel: 'Enable teamwork automatically for new root sessions',
        sessionTeamTitle: 'Existing sessions', sessionTeamHint: 'Calls DSH’s official Agent Teams API directly, staying in sync with the conversation model menu.',
        target: 'Target session', noSession: 'No sessions available. Create or open a session, then refresh.', current: 'Current', sessionLoading: 'Loading sessions…',
        sessionTeamState: 'Status: ', sessionTeamOn: 'Enabled', sessionTeamOff: 'Disabled', sessionTeamLoading: 'Checking…',
        sessionTeamEnable: 'Enable Agent Teams', sessionTeamDisable: 'Disable Agent Teams',
        sessionTeamConfirmDisable: 'This session already has model requests. Disabling Agent Teams keeps existing shared tasks. Disable anyway?',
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
        scopeHint: 'All Subagent settings directly read and write DSH’s official namespaces (subagent-model-selection-settings and subagent), and session teamwork toggles call DSH’s official agentTeams API without wrapping native delegation tools—compatible with standard, ptc, cordis, and custom presets. subagent_fork retains native parent-model and cache behavior.',
        updateTitle: 'Version & updates', updateHint: 'Check for and install this plugin’s GitHub releases.',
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
      onPrimary: 'var(--dsw-alias-label-primary-foreground, var(--dsw-alias-label-primary-inverted))',
      switchThumb: 'var(--dsw-alias-switch-thumb, var(--dsw-alias-label-primary-foreground, #fff))',
      error: 'var(--dsw-alias-state-error-primary)',
      ok: 'var(--dsw-alias-state-success-primary)',
      warn: 'var(--dsw-alias-state-warn-primary)',
      focus: 'var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)))',
      radiusSm: 'var(--dsw-radius-sm, 6px)',
      radiusMd: 'var(--dsw-radius-md, 8px)',
      radiusLg: 'var(--dsw-radius-lg, 12px)',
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
      card: { border: '0.5px solid ' + C.borderSoft, borderRadius: C.radiusLg, background: C.surface },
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
      note: { display: 'flex', alignItems: 'flex-start', gap: '6px', padding: '6px 10px', fontSize: type.detail,
        lineHeight: 1.45, color: C.secondary, background: C.surfaceAlt, borderRadius: C.radiusMd },
      noteError: { color: C.error, borderInlineStart: '2px solid ' + C.error },
      noteOk: { color: C.ok, borderInlineStart: '2px solid ' + C.ok },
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
#${ROOT} .cms-card { padding: 14px 16px; }
#${ROOT} .cms-card + .cms-card { border-block-start: 0.5px solid ${C.borderSoft}; }
#${ROOT} .cms-card-header { display: grid; gap: 3px; align-content: start; min-inline-size: 0; }
#${ROOT} .cms-card-title { display: flex; align-items: center; gap: 6px; }
#${ROOT} .cms-card-title svg { color: ${C.muted}; }
#${ROOT} .cms-limits-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(210px, 100%), 1fr)); gap: 14px; }
#${ROOT} .cms-versions { grid-template-columns: repeat(2, minmax(0, 1fr)); }
#${ROOT} .cms-versions > div { min-inline-size: 0; }
#${ROOT} .cms-saved { color: ${C.text}; font-weight: 500; }
#${ROOT} .cms-select { text-overflow: ellipsis; }
#${ROOT} .cms-field-error { font-size: ${type.detail}; color: ${C.error}; }
#${ROOT} .cms-allowlist-scroll { max-block-size: 240px; overflow-y: auto; display: grid; gap: 6px; padding-inline-end: 2px; }
#${ROOT} .cms-model-group { display: grid; gap: 2px; }
#${ROOT} .cms-model-group + .cms-model-group { margin-top: 4px; padding-top: 8px; border-top: 0.5px solid ${C.borderSoft}; }
#${ROOT} .cms-model-row { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 8px; min-inline-size: 0; padding: 5px 6px; border-radius: ${C.radiusMd}; cursor: pointer; }
#${ROOT} .cms-model-checkbox { inline-size: 14px; block-size: 14px; margin: 0; accent-color: ${C.brand}; cursor: pointer; }
#${ROOT} .cms-model-meta { display: grid; gap: 1px; min-inline-size: 0; }
#${ROOT} .cms-model-name { font-size: ${type.body}; color: ${C.text}; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#${ROOT} .cms-model-route { font-size: ${type.meta}; color: ${C.muted}; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#${ROOT} .cms-switch { box-sizing: border-box; position: relative; flex: 0 0 auto; width: 34px; height: 19px; padding: 2px; border: 0; border-radius: 999px; background: ${C.border}; cursor: pointer; transition: background-color 120ms ease; }
#${ROOT} .cms-switch[aria-checked='true'] { background: ${C.brand}; }
#${ROOT} .cms-switch:disabled { cursor: not-allowed; opacity: 0.45; }
#${ROOT} .cms-switch-thumb { display: block; width: 15px; height: 15px; border-radius: 50%; background: ${C.switchThumb}; transition: transform 120ms ease; }
#${ROOT} .cms-switch[aria-checked='true'] .cms-switch-thumb { transform: translateX(15px); background: ${C.onPrimary}; }
@container cms (inline-size >= 560px) {
  #${ROOT} .cms-card { grid-template-columns: minmax(150px, 1fr) minmax(0, 2.25fr); column-gap: 20px; }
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
    // One consistent line-icon set: 1.75 stroke, currentColor, round caps/joins, no fills.
    const ICONS = {
      model: ['M12 3l7 4v10l-7 4-7-4V7z', 'M12 12l7-4', 'M12 12v9', 'M12 12L5 8'],
      session: ['M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H8l-4 4z'],
      sliders: ['M4 21v-7', 'M4 10V3', 'M12 21v-9', 'M12 8V3', 'M20 21v-5', 'M20 12V3', 'M2 14h4', 'M10 8h4', 'M18 16h4'],
      shield: ['M12 3l7 4v5c0 5-3.5 8-7 9-3.5-1-7-4-7-9V7l7-4z'],
      users: ['M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M3 20a5 5 0 0 1 10 0', 'M16 5a3 3 0 0 1 0 6', 'M17.5 14a5 5 0 0 1 3.5 6'],
      save: ['M5 4h11l3 3v13H5z', 'M8 4v5h7V4', 'M8 20v-6h8v6'],
      reset: ['M4 10a8 8 0 1 1 2.3 6', 'M4 5v5h5'],
      check: ['M5 12.5l4.5 4.5L19 7'],
      info: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 11v5', 'M12 8h.01'],
      refresh: ['M20 11a8 8 0 1 0-.7 4.5', 'M20 5v6h-6'],
      close: ['M4 4l16 16M20 4L4 20'],
      download: ['M12 4v10', 'M7 11l5 5 5-5', 'M5 20h14'],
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
    function Card({ title, titleId, hint, icon, headingLevel = 'h3', children }) {
      return h('section', { className: 'cms-card cms-stack' },
        h('header', { className: 'cms-card-header' },
          h('div', { className: 'cms-card-title' },
            icon ? h(Icon, { name: icon, size: 15 }) : null,
            h(headingLevel, { id: titleId, style: S.heading }, title)),
          hint ? h('p', { style: S.hint }, hint) : null),
        h('div', { className: 'cms-stack' }, children))
    }
    function Option({ children, ...props }) {
      return h('option', Object.assign({}, props, { style: { color: C.text, background: C.surface } }), children)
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
          catalog.groups.map(g => h('optgroup', { key: g.id, label: g.name || g.id }, (g.models || []).map(m =>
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
    const RELEASES_URL = 'https://github.com/WTYJ/dsh-cross-model-subagent/releases'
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

      return h(Card, { title: t('updateTitle'), hint: t('updateHint'), icon: 'download', headingLevel: 'h3' },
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

    function GlobalSection({ scope, snap, t, catalog, blocked, missing, setBusy }) {
      const editor = useEditor(scope, snap, defaultValue, setBusy, t)
      const value = editor.value
      const saved = defaultValue(snap.value || {})
      const activeText = saved.routingEnabled ? saved.defaultProvider + '/' + saved.defaultModel : t('parent')
      const modelRef = useRef(null)
      const modelHelpId = useId()
      const titleId = useId()
      const submit = () => {
        if (blocked) return
        if (value.routingEnabled && !containsRoute(catalog, { provider: value.defaultProvider, model: value.defaultModel })) {
          editor.setInvalid(true)
          if (modelRef.current && typeof modelRef.current.focus === 'function') modelRef.current.focus()
          return
        }
        if (editor.dirty) {
          const ops = globalOps(editor.baseline, value)
          if (ops.length) void editor.save(ops)
        }
      }
      const changeRoute = route => { editor.change(Object.assign({}, value, { defaultProvider: route.provider, defaultModel: route.model })) }
      return h(Card, { title: t('globalTitle'), titleId, hint: t('globalHint'), icon: 'model', headingLevel: 'h3' },
        missing ? h(Note, { icon: 'info' }, t('nativeUnavailable')) : null,
        !missing && snap.status === 'ready'
          ? h('p', { style: S.effective }, t('effective'), h('strong', { className: 'cms-saved' }, activeText))
          : null,
        h('form', { className: 'cms-stack', 'aria-labelledby': titleId, onSubmit: e => { e.preventDefault(); submit() }, noValidate: true },
          h(Toggle, { label: t('enable'), hint: value.routingEnabled ? undefined : t('off'), checked: value.routingEnabled, disabled: blocked,
            onChange: enabled => { editor.change(Object.assign({}, value, { routingEnabled: enabled })) } }),
          value.routingEnabled
            ? h(ModelPicker, { t, catalog, label: t('model'), value: { provider: value.defaultProvider, model: value.defaultModel }, disabled: blocked,
              onChange: changeRoute, invalid: editor.invalid, describedBy: modelHelpId, selectRef: modelRef })
            : null,
          h('span', { id: modelHelpId, role: 'status', className: 'cms-field-error', hidden: !editor.invalid }, editor.invalid ? t('needModel') : ''),
          h(EditorFooter, { editor, t, disabled: blocked }),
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
      return h(Card, { title: t('allowlistTitle'), titleId, hint: t('allowlistHint'), icon: 'shield', headingLevel: 'h3' },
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
                        return h('label', { key, className: 'cms-model-row', style: blocked ? S.disabled : undefined },
                          h('input', { type: 'checkbox', className: 'cms-model-checkbox', checked: selectedKeys.has(key), disabled: blocked,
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
                        return h('label', { key, className: 'cms-model-row', style: blocked ? S.disabled : undefined },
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
      return h(Card, { title: t('limitsTitle'), titleId, hint: t('limitsHint'), icon: 'sliders', headingLevel: 'h3' },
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

      const agentTeamsRemote = ctx.get('remote.agentTeams')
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

      return h(Card, { title: t('sessionTeamTitle'), titleId, hint: t('sessionTeamHint'), icon: 'session', headingLevel: 'h3' },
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
            h('span', { style: S.effective },
              t('sessionTeamState'),
              h('strong', { className: 'cms-saved' },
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
      try {
        const response = await fetch(route + '?' + query, {
          method: 'POST', credentials: 'same-origin',
          signal: AbortSignal.any([signal, AbortSignal.timeout(6500)]),
        })
        return response.ok ? await response.json() : null
      } catch {
        return null
      }
    }

    function ObserveTeam({ sessionId, useProjection, notifications, noticeScope }) {
      const enabled = useProjection('agentTeam', team => team?.enabled)
      const catalog = useProjection('subagentCatalog')
      const preference = useSource(noticeScope)
      const canNotify = preference.status === 'ready' && preference.value?.muteTeamNotice !== true
      useEffect(() => {
        notifications.observe(sessionId, canNotify ? enabled : false, catalog)
      }, [notifications, sessionId, canNotify, enabled, catalog])
      useEffect(() => () => notifications.unobserve(sessionId), [notifications, sessionId])
      return null
    }

    function useTeamParentModel(sessionId, refreshKey) {
      const [result, setResult] = useState(null)
      useEffect(() => {
        const controller = new AbortController()
        fetchModelSummary(TEAM_MODELS_ROUTE, new URLSearchParams({ sessionId }), controller.signal).then(data => {
          if (controller.signal.aborted) return
          const model = data?.ok ? routeLabel(data.parentRoute) : ''
          setResult(previous => ({ refreshKey, model: data?.ok ? model : previous?.model || '', failed: !data?.ok }))
        })
        return () => controller.abort()
      }, [sessionId, refreshKey])
      const pending = result?.refreshKey !== refreshKey
      return { model: result?.model, pending, failed: !pending && result.failed }
    }

    function useTeamMemberModels(sessionId, members, refreshKey) {
      const [snapshot, setSnapshot] = useState(() => ({ modelById: new Map(), key: null }))
      const known = useRef(new Map())
      const failures = useRef(new Set())
      const lastRefresh = useRef(new Map())
      const key = JSON.stringify([refreshKey, members.filter(row => row.mode !== 'external').map(row => row.id)])
      useEffect(() => {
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
          const failed = new Set(ids.filter(id => failures.current.has(id)))
          setSnapshot({ key, waiting: new Set(pending ? waiting : []), failed, modelById: new Map(known.current) })
          if (pending) timer = setTimeout(() => { void poll(waiting) }, 1200)
        }
        void poll(teamMemberLookupIds(ids, known.current, refreshKey, lastRefresh.current))
        return () => { controller.abort(); clearTimeout(timer) }
      }, [sessionId, key, refreshKey])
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

    function TeamNoticePreference({ t, noticeScope }) {
      const preference = useTeamNoticePreference(noticeScope, t)
      return h(Card, { title: t('teamNoticePreference'), hint: t('teamNoticePreferenceHint'), icon: 'info' },
        h(Toggle, { label: t('teamNoticeToggle'), checked: !preference.muted, disabled: !preference.writable || preference.saving,
          onChange: enabled => { void preference.setMuted(!enabled) } }),
        h(LiveNote, { error: true, text: preference.error }))
    }

    function TeamNotice({ t, notice, close, openSettings, noticeScope }) {
      const { sessionId, members } = notice
      const [refreshKey, setRefreshKey] = useState(0)
      const parent = useTeamParentModel(sessionId, refreshKey)
      const { modelById, checked, waiting, failed } = useTeamMemberModels(sessionId, members, refreshKey)
      const refreshing = refreshKey > 0 && (parent.pending || !checked)
      const loadFailed = parent.failed || failed?.size > 0

      const id = useId()
      const card = useRef(null)
      const focusBefore = useRef(null)
      const [navigationFailed, setNavigationFailed] = useState(false)
      const preference = useTeamNoticePreference(noticeScope, t)
      useEffect(() => {
        const element = card.current
        focusBefore.current = document.activeElement
        try { if (typeof element?.showPopover === 'function') element.showPopover() } catch {}
        return () => {
          try { if (element?.matches?.(':popover-open') && typeof element.hidePopover === 'function') element.hidePopover() } catch {}
        }
      }, [])
      const dismiss = () => {
        if (card.current?.contains(document.activeElement) && focusBefore.current?.isConnected) {
          focusBefore.current.focus({ preventScroll: true })
        }
        close(sessionId)
      }
      const mute = async () => { if (await preference.setMuted(true)) dismiss() }
      const position = { position: 'fixed', inset: 'auto', top: 'max(52px, env(safe-area-inset-top))', right: '16px',
        margin: 0, inlineSize: 'min(340px, calc(100% - 32px))', maxBlockSize: 'calc(100% - 68px)', overflow: 'auto',
        boxSizing: 'border-box', padding: '12px 14px', pointerEvents: 'auto', overflowWrap: 'anywhere',
        color: C.text, background: C.surface, border: '0.5px solid ' + C.border, borderRadius: C.radiusLg,
        boxShadow: 'var(--dsw-elevation-soft)', fontSize: type.detail, lineHeight: 1.45, scrollbarGutter: 'stable' }
      const row = (label, model, key) => h('div', { key, style: { display: 'grid', gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 3fr)', gap: '8px' } },
        h('dt', { style: { fontWeight: 500, minWidth: 0, color: C.text } }, label),
        h('dd', { style: { margin: 0, minWidth: 0, color: C.muted } }, model))
      const headerButton = { ...S.button, height: '26px', minInlineSize: '26px', padding: '0 6px' }
      return h('section', { ref: card, popover: 'manual', style: position, 'aria-labelledby': id,
        onKeyDown: event => { if (event.key === 'Escape' && !preference.saving) { event.preventDefault(); event.stopPropagation(); dismiss() } } },
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' } },
          h('h2', { id, style: S.teamNoticeTitle }, t('teamNoticeTitle')),
          h('div', { style: { display: 'flex', flex: '0 0 auto', gap: '4px' } },
            h('button', { type: 'button', 'aria-label': t('teamNoticeRefresh'), 'aria-disabled': refreshing,
              title: t(refreshing ? 'teamNoticeRefreshing' : 'teamNoticeRefresh'),
              className: 'cms-btn',
              style: { ...headerButton, ...(refreshing ? S.disabled : {}) },
              onClick: () => { if (!refreshing) setRefreshKey(key => key + 1) } }, h(Icon, { name: 'refresh', size: 14 })),
            h('button', { type: 'button', onClick: dismiss, disabled: preference.saving, 'aria-label': t('teamNoticeClose'),
              title: t('teamNoticeClose'), className: 'cms-btn', style: headerButton }, h(Icon, { name: 'close', size: 14 })))),
        h('dl', { tabIndex: 0, 'aria-label': t('teamNoticeList'), 'aria-busy': refreshing,
          style: { display: 'grid', gap: '5px', margin: '10px 0',
            maxBlockSize: 'min(148px, 28vh)', overflowY: 'auto', overscrollBehavior: 'contain', paddingInlineEnd: '2px' } },
          row(t('teamNoticeMain'), parent.model || t(parent.pending ? 'teamNoticeWaiting' : 'teamNoticeUnavailable'), 'lead'),
          members.map(member => {
            const model = routeLabel(modelById.get(member.id))
            const pending = member.mode !== 'external' && (!waiting || waiting.has(member.id))
            const unavailable = failed?.has(member.id)
            if (!model && !pending && !unavailable) return null
            return row(member.name || member.label || member.id.replace(/^session-/, '').slice(0, 8),
              model || t(unavailable ? 'teamNoticeUnavailable' : 'teamNoticeWaiting'), member.id)
          })),
        h('div', { style: S.row },
          openSettings ? h(Button, { primary: true, onClick: () => {
            if (openSettings(sessionId)) close(sessionId)
            else setNavigationFailed(true)
          } }, t('teamNoticeSettings')) : null,
          h(Button, { onClick: mute, disabled: preference.saving || !preference.writable }, t('teamNoticeMute'))),
        h(LiveNote, { error: true,
          text: preference.error || (navigationFailed ? t('teamNoticeNavError') : '') || (loadFailed ? t('teamNoticeRefreshFailed') : '') }))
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
        notice ? h(TeamNotice, { key: notice.sessionId, t, notice, close: notifications.dismiss, openSettings, noticeScope }) : null)
    }

    function ConversationModels({ sessionId, useProjection, useSession, notifications, noticeScope }) {
      if (useSession(state => state.subagent !== null)) return null
      return h(ObserveTeam, { sessionId, useProjection, notifications, noticeScope })
    }

    function ForceSection({ scope, snap, t, blocked, setBusy }) {
      const titleId = useId()
      const editor = useEditor(scope, snap, value => value.forceAgentTeams === true, setBusy, t)
      return h(Card, { title: t('forceTitle'), titleId, hint: t('forceHint'), icon: 'users', headingLevel: 'h3' },
        h('form', { className: 'cms-stack', 'aria-labelledby': titleId, onSubmit: e => { e.preventDefault(); if (blocked) return; void editor.save([{ op: 'set', path: ['forceAgentTeams'], value: editor.value }]) } },
          h(Toggle, { label: t('forceLabel'), checked: editor.value, disabled: blocked, onChange: editor.change }),
          h(EditorFooter, { editor, t, disabled: blocked }),
        ),
      )
    }
    function Panel({ ctx, t, useSessions, navigation, noticeScope }) {
      const nativeScope = useMemo(() => ctx.configForms.get(NATIVE_MODEL_CONFIG), [ctx])
      const limitsScope = useMemo(() => ctx.configForms.get(NATIVE_SUBAGENT_CONFIG), [ctx])
      const pluginScope = useMemo(() => ctx.configForms.get(CONFIG), [ctx])
      const mirror = useMemo(() => ctx.configForms.describe(), [ctx])
      const nativeSnap = useSource(nativeScope)
      const limitsSnap = useSource(limitsScope)
      const pluginSnap = useSource(pluginScope)
      const mirrorSnap = useSource(mirror)
      const sessions = useSessions(state => state)
      const hookRows = sessionRows(sessions)
      const [freshIds, setFreshIds] = useState(null)
      const [catalog, setCatalog] = useState({ groups: [], loading: true, loaded: false })
      const [refreshing, setRefreshing] = useState(false)
      const [refreshKey, setRefreshKey] = useState(0)
      const [refreshMessage, setRefreshMessage] = useState('')
      const [refreshError, setRefreshError] = useState('')
      const [availability, setAvailability] = useState({ nativePresent: null, limitsPresent: null, pluginPresent: null, writable: null, mirrorView: null })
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
          setCatalog({ groups: models.groups || [], loading: false, loaded: true })
          if ((models.failures || []).length) errors.push(t('partial') + models.failures.map(f => f.name + ': ' + f.message).join('; '))
        } else setCatalog(previous => Object.assign({}, previous, { loading: false }))
        const config = response(2, t('config'))
        if (config) {
          const namespaces = config.namespaces || []
          const nativeView = namespaces.find(view => view.ns === NATIVE_MODEL_CONFIG)
          const limitsView = namespaces.find(view => view.ns === NATIVE_SUBAGENT_CONFIG)
          const pluginView = namespaces.find(view => view.ns === CONFIG)
          const accept = (view, scope) => {
            if (!view) return
            const currentRevision = scope.getSnapshot().revision
            if (currentRevision === undefined || view.revision >= currentRevision) mirror.acceptView(view)
          }
          accept(nativeView, nativeScope)
          accept(limitsView, limitsScope)
          accept(pluginView, pluginScope)
          if (!nativeView) errors.push(t('nativeUnavailable'))
          if (!limitsView) errors.push(t('limitsUnavailable'))
          if (!pluginView) errors.push(t('unavailable'))
          const heldMirror = mirror.getSnapshot()
          if (!heldMirror.view) errors.push(heldMirror.error || t('configLoading'))
          setAvailability({
            nativePresent: !!nativeView && !!heldMirror.view,
            limitsPresent: !!limitsView && !!heldMirror.view,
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
      }, [ctx, mirror, nativeScope, limitsScope, pluginScope, t])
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
      const pluginMissing = (localFresh && availability.pluginPresent === false) || pluginSnap.status === 'unavailable'
      const writable = localFresh && availability.writable !== null
        ? availability.writable
        : (nativeSnap.status === 'ready' ? nativeSnap.writable : limitsSnap.status === 'ready' ? limitsSnap.writable : pluginSnap.writable)
      const nativeBlocked = refreshing || busyCount > 0 || nativeSnap.status !== 'ready' || nativeMissing || !writable
      const limitsBlocked = refreshing || busyCount > 0 || limitsSnap.status !== 'ready' || limitsMissing || !writable
      const pluginBlocked = refreshing || busyCount > 0 || pluginSnap.status !== 'ready' || pluginMissing || !writable
      const loadingAny = nativeSnap.status === 'loading' || limitsSnap.status === 'loading' || pluginSnap.status === 'loading'
      return h('div', { id: ROOT, className: ROOT, style: S.wrap, 'aria-busy': refreshing },
        h('style', null, PANEL_CSS),
        h('div', { style: S.inner, className: 'cms-inner' },
          h('header', { style: S.header },
            h('div', { style: S.headerText },
              h('h1', { style: S.title }, t('panelTitle')),
              h('p', { style: S.sub }, t('intro'))),
            h('button', { type: 'button', title: t('refresh'), 'aria-label': t('refresh'),
              className: 'cms-btn',
              disabled: refreshing || busyCount > 0, onClick: () => { void refresh(true) },
              style: Object.assign({}, S.button, refreshing || busyCount > 0 ? S.disabled : {}) },
              h(Icon, { name: 'refresh', size: 13 }),
              h('span', null, t(refreshing ? 'refreshing' : 'refreshAction')))),
          h('div', { className: 'cms-stack-sm cms-feedback' },
            h(LiveNote, { ok: true, icon: 'check', text: refreshMessage }),
            h(LiveNote, { error: true, icon: 'info', text: refreshError || (availability.mirrorSnapshot === mirrorSnap ? '' : mirrorSnap.error) }),
            h(Note, { icon: 'info' }, loadingAny ? t('configLoading') : !writable ? t('readOnly') : '')),
          h('section', { 'aria-labelledby': modelsTitleId },
            h('h2', { style: S.groupTitle, id: modelsTitleId }, t('workerSettings')),
            h('div', { style: S.card },
              h(GlobalSection, { scope: nativeScope, snap: nativeSnap, t, catalog, blocked: nativeBlocked, missing: nativeMissing, setBusy: busy }),
              h(AllowlistSection, { scope: nativeScope, snap: nativeSnap, t, catalog, blocked: nativeBlocked, missing: nativeMissing, setBusy: busy }))),
          h('section', { 'aria-labelledby': limitsTitleId },
            h('h2', { style: S.groupTitle, id: limitsTitleId }, t('limitsSectionTitle')),
            h('div', { style: S.card },
              h(LimitsSection, { scope: limitsScope, snap: limitsSnap, t, blocked: limitsBlocked, missing: limitsMissing, setBusy: busy }))),
          h('section', null,
            h('h2', { style: S.groupTitle }, t('teamsTitle')),
            h('div', { style: S.card },
              pluginMissing ? h(Note, { icon: 'info' }, t('unavailable')) : null,
              h(ForceSection, { scope: pluginScope, snap: pluginSnap, t, blocked: pluginBlocked, setBusy: busy }),
              h(SessionTeamSection, { ctx, t, rows, sessionsLoading: !sessions || sessions.phase === 'pending', refreshKey, navigation }),
              h(TeamNoticePreference, { t, noticeScope }))),
          h('section', null,
            h('div', { style: S.card }, h(UpdateSection, { t }))),
          h(Details, { summary: t('details') }, t('scopeHint')),
        ))
    }
    function PanelIcon(props) {
      const size = typeof props.size === 'number' ? props.size : 20
      return h('svg', { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false },
        h('path', { d: 'M4 6h6a4 4 0 0 1 4 4v4' }),
        h('path', { d: 'M17 12l-3 3 3 3' }),
        h('circle', { cx: 3.5, cy: 6, r: 1.2, fill: 'currentColor', stroke: 'none' }))
    }
    return {
      inject: ['slots', 'layout', 'locale', 'configForms', 'sessions', 'remote', 'remote.models', 'remote.session', 'remote.settings'],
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
        function PanelBound(props) { return h(Panel, { ctx, t, useSessions: props.useSessions, navigation, noticeScope }) }
        function ConversationModelsBound(props) { return h(ConversationModels, { sessionId: props.sessionId, useProjection: props.useProjection, useSession: props.useSession, notifications, noticeScope }) }
        function TeamNoticeBound() { return h(TeamNoticeOverlay, { t, notifications, openSettings: layout ? openSettings : null, noticeScope }) }
        ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay', id: 'cross-model-subagent-team-notice', locale: NS,
        }, TeamNoticeBound)), 'cross-model-subagent: team notice')
        ctx.effect(() => ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock', id: 'cross-model-subagent-summary', order: 5, locale: NS,
        }, ConversationModelsBound)), 'cross-model-subagent: conversation models')
        ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: ID, locale: NS }, PanelBound)), 'cross-model-subagent: main panel')
        ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: ID, order: 5, label: () => t('panelIcon'), locale: NS }, PanelIcon)), 'cross-model-subagent: sidebar entry')
      },
    }
  },
})
