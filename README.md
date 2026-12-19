# 模型分工（Model Delegation）

**DSH 0.3+ 原生同步控制中心 & 分工观测插件**：在聊天输入框原地切换默认子代理模型、实时观测主/子代理 Token 分流占比与耗时，并在统一面板中管理 DSH 原生子智能体模型、自主选模白名单、递归与并行上限，以及 Agent Teams 协作设置。

- **零侵入原生同步**：不包装或替换 `@deepseek-ai/dsh-tool-subagent` 或 `@deepseek-ai/dsh-experimental-auto-review`，所有设置直连 DSH 官方命名空间、远程接口与 `llm/stream` 路由钩子，与官方界面双向实时同步，天然兼容 `standard` / `ptc` / `cordis` 及自定义预设。
- **仓库**：<https://github.com/WTYJ/dsh-cross-model-subagent>
- **包名**：`dsh-cross-model-subagent`（当前版本 `v1.3.0`）

---

## 安装与更新

### 首次安装（固定提交地址）

在终端执行（或在 DSH **Plugins → Add plugin** 中填入同一地址）：

```sh
dsh plugin add https://github.com/WTYJ/dsh-cross-model-subagent.git#2688f2adc16d86b9d9c8c1c072804cf67654b045
```

> 固定到完整的 40 位提交号是 DSH 启用 Git 页内自更新的前提。旧包名（`@wtyj/dsh-cross-model-subagent` / `@local/dsh-cross-model-subagent`）或本地 `link:` 安装的迁移方法见 [docs/PUBLISHING.md](docs/PUBLISHING.md#3-迁移旧包名或本地链接安装)。

### 页内一键更新

打开侧栏 **「模型分工」** 底部 **「版本与更新」** 卡片：
- 自动校验仓库最新提交与该提交下的 `package.json` 版本（Host 缓存 10 分钟；GitHub REST API 限流时自动回退至 Git 浅拉取）。
- 有新版本时点击 **「安装 vX」**，由 DSH `pluginManager.updateBundle` 执行安装与失败自动回滚，并在需要重启时明确提示。

---

## 核心功能

### 1. 聊天输入框快捷入口（双标签浮层）
在根会话底部输入框右下角（官方模型选择器左侧）显示紧凑状态胶囊：
- 团队协作未开启时显示 `子代理：模型名`（或 `子代理：沿用父模型`）；
- 团队协作已开启时以绿点 + 主题色高亮显示 **`团队 · 模型名`**。

点击展开固定尺寸（`344×416`）双标签浮层：
- **快捷设置**：
  - 原地切换 **默认子智能体模型**（手动选定具体模型时，如本会话团队协作尚未开启会自动打开）。
  - 原地切换 **自动审查模型**（沿用当前会话模型 / 跟随默认子智能体模型 / 指定独立审查模型）。
  - 快捷开关 **允许智能体自主选模** 与 **本会话团队协作**（已有模型请求的会话关闭前会二次确认）。
  - 底部显示当前最大深度/并行上限摘要，以及 **「全部设置 →」** 跳转入口。
- **会话用量**（带子代理数量角标）：
  - 实时展示整个会话的总 Token / 非缓存 Token、主代理 vs 子代理 **Token 分流进度条** 与分流占比。
  - 按实际使用模型聚合消耗与占比；单独展示当前运行期间的 **自动审查** 调用次数、耗时、模型与 Token 明细；列出主代理及各子代理的运行状态点、模型标签、耗时与 Token（悬停查看未缓存输入 / 缓存读 / 缓存写 / 输出 4 桶明细）。
  - 仅在打开该标签时按需请求，有成员或自动审查运行中时每 3.5 秒轻量刷新，关闭即取消。

可在主设置页 **「团队协作 → 聊天快捷入口」** 关闭或重新开启。

### 2. 分工观测面板（跨会话 & 历史会话）
在侧栏 **「模型分工」** 主面板的 **「分工观测 / 会话模型与用量」** 卡片中：
- 下拉切换任意**当前或历史根会话**，随时回顾分工效果。
- 展示 4 项核心 KPI（总 Token / 非缓存 Token / 子代理分流 / 子代理数）、分流对比条、按模型分布与完整成员明细。
- 支持多级嵌套子代理树（`L2` 缩进层级）与 **`跨模型`** 标签；与 DSH 原生 `tokenUsage` 同口径去重，并按 `inheritedEventCount` 自动剔除 `subagent_fork` 的父会话继承前缀，避免重复计数。

### 3. 全量原生控制中心
侧栏 **「模型分工」** 主面板顶部左上角提供 **「← 返回会话」** 按钮（一键回到原对话），页内集中管理以下原生配置：
- **子智能体模型**（直连 `subagent-model-selection-settings`，与 **Plugins → 子智能体** 双向同步）：
  - **默认子智能体模型**（`defaultModel`）：对所有会话的下一次普通 `subagent` 委派即时生效，`subagent_fork` 保持原生父模型与缓存语义。
  - **智能体自主选模**（`enabled` / `allowedModels`）：开启时至少勾选一个白名单模型，关闭时保留已勾选列表。
- **自动审查模型**（零侵入 `llm/stream` 路由）：当会话开启 DSH 实验性「自动审查」权限模式时，可将工具调用前的 `purpose: "auto-review"` 审查请求路由至默认子智能体模型或独立审查模型，不削弱原生安全拦截策略。
- **子智能体限制**（直连 `subagent`，与 **Plugins → 子智能体 → 限制** 双向同步）：
  - **最大递归深度**（`maxDepth ≥ 0`）与 **并行上限**（`maxActiveSubagents ≥ 1`），支持一键恢复默认。
- **团队协作**：
  - **新会话默认**：为之后新建的根会话自动开启 Agent Teams。
  - **已有会话开关**：选择任意根会话直连官方 `remote.agentTeams.setEnabled` 切换状态，与对话模型菜单实时同步。

### 4. 可拖动「团队协作已开始」浮窗
启用 Agent Teams 的会话有新成员加入时，右上角弹出成员模型确认浮窗：
- **自由拖动与复位**：按住标题栏即可拖动到窗口任意位置（自动限制在可视区域内并记住位置），双击标题栏恢复默认右上角位置。
- 支持手动刷新成员模型、点击 **「打开设置」** 定位到该会话、点 `×` 临时关闭，或点 **「不再弹出」**（可随时在设置页重新开启）。

### 5. 插件详情页集成
- 在 DSH **插件 → 模型分工** 详情页中，通过 `meta.detail` 渲染面向已安装用户的中英文功能介绍（隐藏首次安装命令），并在右上角提供 **「打开设置」** 按钮，正文下方挂载 **「关于与更新」**（仓库/包信息 + 页内检查更新与一键安装）。

---

## 实现架构与范围

- **配置同步**：直接读写 DSH 官方 `subagent-model-selection-settings` 与 `subagent` 命名空间，不维护私有的委派工具包装层；旧版遗留配置字段升级后会被安全忽略。
- **系统提示上下文**：默认执行模型生效时，在根代理的系统提示上下文中注入简洁分工提示语。
- **Host 路由**：通过 DSH 0.3 `webServer`（`auth: 'required'` + `owner` Peer 鉴权）提供：
  - `POST /model-delegation/update`：页内版本检查与升级。
  - `POST|GET /model-delegation/status`：当前路由与配置状态摘要。
  - `POST|GET /model-delegation/team-models`：实时团队成员模型确认。
  - `POST|GET /model-delegation/usage`：根会话与多级子代理树的 Token/耗时聚合。

---

## 智能体工具

| 工具名 | 说明 |
| --- | --- |
| `cross_model_subagent_status` | 查看 DSH 原生默认子代理模型、显式选模白名单、递归/并行限制及当前（或指定）根会话的委派状态。 |
| `cross_model_subagent_configure` | 直接编辑并同步 DSH 原生设置（默认模型、自主选模开关与白名单、递归/并行上限），路由经实时目录校验后持久化。 |
| `cross_model_subagent_update` | `action: check` 检查远端版本状态；`action: apply` 按校验过的版本与固定提交号触发安装。 |

更多详情与发布维护说明见 [docs/DETAIL.md](docs/DETAIL.md) 和 [docs/PUBLISHING.md](docs/PUBLISHING.md)。
