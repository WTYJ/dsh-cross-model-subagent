# Model Delegation

A native-synced model delegation control center and observatory for DSH 0.4+: let the main agent plan, decompose, and review while routing ordinary `subagent` tasks and experimental Auto Review checks to your chosen models, with live visibility into models, duration, and token offload share.

## Quick Tour

- **Chat Composer Quick Entry**: In any root conversation, click **`Subagent: …`** (or highlighted **`Team · …`** when Agent Teams is enabled) next to the model selector to open a fixed-size dual-tab popover:
  - **Quick settings**: Switch the default Subagent model and reasoning effort (auto-enabling Agent Teams when a concrete model is chosen), switch the Auto Review model, review reasoning effort, and fallback-to-main toggle, plus toggle agent model selection and session Agent Teams in place.
  - **Session usage**: Inspect the full session’s main-vs-subagent token offload bar, total & uncached (excl. cache read) offload share, per-model breakdown, Auto Review call count & token usage, and per-member status, duration, and 4-bucket token tooltips.
- **Full Control Center**: Open **Model delegation** in the sidebar (or click **Open settings** at the top right of this page) with a one-click **← Back to conversation** button:
  - **Subagent models**: Directly edits DSH’s native `subagent-model-selection-settings` (`defaultModel`, `enabled`, `allowedModels`), staying 100% synced with **Plugins → Subagent**.
  - **Shared auxiliary & Auto review**: Directly edits DSH 0.4’s native `auxiliary-model` (global shared auxiliary model for titles, translation, timeline, and auxiliary review) and `auxiliary-model-auto-review` (Primary, Shared auxiliary, or a dedicated review model and reasoning effort), synced live with **Settings → Models → Auxiliary models**, layered with a plugin-level main-model fallback toggle on failure.
  - **Subagent limits**: Directly edits DSH’s native `subagent` recursion depth and parallelism limits with one-click reset.
  - **Agent Teams**: Directly edits DSH 0.4’s native `agent-team.defaultEnabled` for new root sessions, toggles existing sessions via DSH’s official `agentTeams` API, and manages the draggable **Agent teamwork started** model notice (drag header to reposition, double-click to reset).
  - **Observatory**: Inspect any active or historical root session across multi-level subagent trees (`L2` indentation & `Cross-model` badges), deduplicated identically to DSH’s native token meter and excluding inherited `subagent_fork` prefixes.

## Compatibility & Safety

- **Zero-invasive**: Never wraps or replaces `@deepseek-ai/dsh-tool-subagent` or `@deepseek-ai/dsh-experimental-auto-review`; compatible with `standard`, `ptc`, `cordis`, and custom presets. Disabling or removing this plugin immediately restores native DSH behavior.
- **Clear semantics**: Ordinary `subagent` calls omitting `provider`/`model` use the native default worker model; `subagent_fork` retains native parent-model & cache inheritance; explicit model arguments remain governed by the native allowlist; Auto Review model selection is handled natively by `auxiliary-model-auto-review` while this plugin observes usage and provides optional main-model fallback on cross-model failure without weakening safety checks.
- **Agent tools**: Exposes `cross_model_subagent_status`, `cross_model_subagent_configure`, and `cross_model_subagent_update`.
