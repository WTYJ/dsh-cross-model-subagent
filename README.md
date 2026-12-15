# 模型分工

DSH 0.3+ 原生同步控制中心：在一个页面内集中管理 DSH 原生**默认子智能体模型**、**智能体自主选模白名单**、**递归深度与并行上限**，以及 **Agent Teams** 新会话默认开启、已有会话开关与新成员模型确认弹窗。所有设置均直接读写 DSH 官方配置命名空间与官方远程接口，不包装或替换原生委派工具，天然兼容 `standard` / `ptc` / `cordis` 及自定义预设，与 DSH 官方界面双向实时同步。

- 仓库：<https://github.com/WTYJ/dsh-cross-model-subagent>
- 安装包名：`dsh-cross-model-subagent`

## 安装

通过 DSH 插件管理器安装时，将 Git 地址固定到完整的 40 位提交号。也可以在 **Plugins → Add plugin** 中填入同一个 Git 地址。旧包名的安装需要重新安装才能切换，参见[迁移说明](docs/PUBLISHING.md#4-迁移旧包名或本地链接安装)。

## 使用

1. 在侧边栏靠上的「模型分工」入口打开管理页。
2. **子智能体模型**（直连 DSH 原生 `subagent-model-selection-settings`，与 **Plugins → 子智能体** 双向实时同步）：
   - **默认子智能体模型**：设置或关闭全局默认执行模型（`defaultModel`），关闭时沿用父级模型；保存后对所有会话的下一次普通 `subagent` 委派即时生效，`subagent_fork` 保持原生父模型与缓存语义。
   - **智能体自主选模**：开关「允许智能体为子智能体选择模型」（`enabled`）并勾选允许选择的模型白名单（`allowedModels`）；开启时至少勾选一个模型，关闭时保留已勾选列表。
3. **子智能体限制**（直连 DSH 原生 `subagent`，与 **Plugins → 子智能体 → 限制** 双向实时同步）：
   - **最大递归深度**（`maxDepth`，≥ 0）与 **子智能体并行上限**（`maxActiveSubagents`，≥ 1），已覆盖默认值时支持一键恢复默认。
4. **团队协作**：
   - **新会话默认**：控制之后新建根会话自动启用团队协作（幂等调用原生 `agentTeams.setEnabled`）。
   - **已有会话开关**：选择任意根会话查看并直接切换其团队协作状态（直接调用官方 `ctx.remote.agentTeams.setEnabled`，与会话模型／推理菜单实时同步；已有模型请求记录的会话关闭前会二次确认）。
   - **团队协作弹窗**：控制新成员加入时的模型确认弹窗开关。
   - **聊天快捷入口**：默认在根会话输入框右下角（官方模型选择器左侧）显示紧凑的模型分工状态胶囊（展示当前子代理模型与团队开启状态点）；点击展开双标签页快捷浮层：**「快捷设置」**可原地切换默认子智能体模型、开关自主选模、切换本会话团队协作；**「本次分工」**实时查看当前会话的主/子模型分流占比、按模型 Token 分布与各成员耗时用量。可在设置页关闭该快捷入口。
5. **分工观测**：在主面板「分工观测」卡片中选择任意当前或历史根会话，查看总 Token、有效 Token（不含缓存读）、子代理分流占比、按模型分布及所有层级子代理的实际模型与耗时明细（自动排除 `subagent_fork` 继承前缀重复计数）。
6. 页首「刷新」实际请求模型目录（`ctx.remote.models.catalog()`）、会话列表和配置；进入页面自动加载不显示成功提示，手动刷新成功后提示约 3 秒自动消失。拒绝保存和请求失败会明确显示，未保存草稿保留。

## 团队协作模型提示

在启用了 Agent Teams 的会话中，新成员加入时，右上角会出现「团队协作已开始」。弹窗显示主代理和已确认的成员模型。主代理模型会独立加载，成员列表过长时可以滚动查看，模型未确认的成员会在等待结束后隐藏。

- 按住标题栏可拖动浮窗到任意位置（自动记住位置并限制在可视区域内），双击标题栏可恢复默认右上角位置。
- 右上角的刷新图标重新读取主代理和成员模型。刷新期间保留已确认的模型，查询失败时会提示重试。
- 「打开设置」打开模型分工设置页，并定位到触发弹窗的会话。
- 右上角 × 临时关闭，下一位新成员加入时会再次弹出。
- 「不再弹出」关闭后续提示。可在「模型分工 → 团队协作 → 团队协作弹窗」中重新开启。

## 检查更新与升级

设置页底部的「版本与更新」会读取公开仓库的最新提交与该提交里的 `package.json` 版本，并与本地版本比较：

- **有新版本**：显示「安装 vX」。安装走 DSH 插件管理器 `updateBundle`，目标被固定到校验过的那一次提交（`<仓库>#<40 位 commit>`）；失败后会报告原版本恢复结果，需要重启时会明确提示。
- **已是最新 / 本地更新**：只显示状态，不提供安装。
- **本地链接安装**（`link:` 或路径安装）：无法原地升级，页面给出一次性的迁移命令；迁移为 Git 安装后即可使用页内一键更新。
- **检查失败**（无网络、API 限流、仓库为空）：显示可读原因，可以重试。

GitHub Contents API 和备用 CDN 都按检查到的完整提交读取版本号。Host 缓存远端版本与提交 10 分钟；GitHub REST API 限流时自动回退至 Git 拉取默认分支最新提交。

设置页通过 Host 路由 `POST /model-delegation/update` 检查或安装更新。安装请求必须通过当前 DSH 实例的身份校验并具备所有者权限。安装也可以通过 DSH 工具 `cross_model_subagent_update` 触发。

## 实现与范围

Host 不包装或覆盖 `@deepseek-ai/dsh-tool-subagent`，完全复用 DSH 原生配置与执行链路：
- `subagent-model-selection-settings`：`defaultModel`、`enabled`、`allowedModels`
- `subagent`：`maxDepth`、`maxActiveSubagents`
- `agentTeams`：已有会话直连官方 `agentTeams.setEnabled`，新会话默认按需幂等启用

当默认执行模型生效时，Host 在根代理的系统提示上下文中注入分工指导语。已完成成员的模型查询使用 DSH 0.3 `sessionQuery.readSession()`（按 `inheritedEventCount` 仅读取子会话自身事件）。旧版配置字段（如 `routingEnabled`、`sessionDefaults`、`sessionRoutesJson`）在升级后会被安全忽略。

## 工具

- `cross_model_subagent_status`：查看 DSH 原生 `defaultModel`、实时显式模型授权、子智能体递归与并行限制，以及当前根会话（或指定 `sessionId`）的委派状态。
- `cross_model_subagent_configure`：直接编辑并同步 DSH 原生设置，支持默认子智能体模型（`mode: route` / `parent`）、自主选模开关与白名单（`allowModelSelection` / `allowedModels`）及递归/并行限制（`maxDepth` / `maxActiveSubagents`，传 `null` 恢复默认）。所有模型路由均经实时目录校验后通过原生 `settings.mutate` 持久化。
- `cross_model_subagent_update`：`action: check` 读取版本状态；`action: apply` 传入检查得到的 `version` 与 pinned `spec` 安装新版本。
