# 发布、安装与更新说明

本目录即完整的 DSH 插件包（仓库根目录 = 包根目录），对应公开仓库 <https://github.com/WTYJ/dsh-cross-model-subagent>。安装时包管理器仅打包 `package.json` 的 `files` 列表，测试与开发脚本不会进入最终用户安装。

## 1. 发布新版本

版本号必须与提交和标签同步推进，否则已安装副本无法识别新版本，页内更新也无法固定到对应提交。

```sh
# 仅校验清单、语法与全部测试（不修改版本号）
node scripts/release.mjs --check

# 发布新版本（支持 patch / minor / major / 指定语义化版本号）
node scripts/release.mjs 1.4.0 --push
```

在未安装全局 Node 的桌面端环境中，可通过 DSH 自带的 Electron Node 模式运行：

```sh
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" scripts/release.mjs --check
```

本地开发调试使用相邻生成的预览包 `dsh-cross-model-subagent-preview`，每次改动后执行：

```sh
node scripts/prepare-preview.mjs
```

并在插件管理器中保持正式版关闭、预览版启用；涉及 Host 侧文件（`index.js`、`status-web.js`、`updating-*.js`）改动时需重启 DSH 以刷新已缓存的 ESM 模块。

## 2. 用户安装与更新

**首次安装**使用固定到完整 40 位发布提交的 Git 地址（以 `v1.4.0` 为例，安装其他版本时替换为对应提交号）：

```sh
dsh plugin add https://github.com/WTYJ/dsh-cross-model-subagent.git#3ed3339b1a6341d9951c8bfb3130144eee04b91d
```

或在 DSH **Plugins → Add plugin** 中填入同一个地址。

**后续更新**：打开侧栏「模型分工」设置页底部（或插件详情页底部「关于与更新」）的「版本与更新」，页面自动读取仓库最新提交与版本号；检测到新版本后点击「安装 vX」。安装、回滚与重启提示全部由 DSH `pluginManager.updateBundle` 负责，目标自动固定到校验过的 40 位提交号。

## 3. 迁移旧包名或本地链接安装

正式包名为 `dsh-cross-model-subagent`。从旧包名（`@wtyj/dsh-cross-model-subagent`、`@local/dsh-cross-model-subagent`）或本地 `link:`/路径安装切换到可自更新的 Git 安装时：

1. 先记下「模型分工」中的原生子智能体模型设置与团队协作偏好，然后在 **Plugins** 中移除旧包。
2. 使用上方的固定提交 Git 地址重新安装 `dsh-cross-model-subagent`。
3. 核对默认子智能体模型、自主选模白名单、深度/并行上限及团队协作默认设置（插件继续沿用 `cross-model-subagent` 与 `cross-model-subagent-updates` 配置行 ID）。

迁移完成后，后续版本可直接在「版本与更新」中一键升级。

## 4. Host 路由与安全边界

- **更新路由** `POST /model-delegation/update`：通过 DSH 0.3 `webServer` 注册为 `auth: 'required'`，仅接受 `check` 与 `apply` 两种动作，请求体上限 8 KiB，拒绝跨源请求。
  - `check` 读取远端最新提交及该提交下的 `package.json`（10 分钟 Host 缓存；GitHub REST API 限流时自动回退至浅克隆 Git 检查）。
  - `apply` 优先校验 DSH 0.3 WebServer 解析的 `peer.principal.kind === 'owner'`（兼容旧环境时回退至 `connection.admit`），仅接受校验过的版本号与本仓库 40 位固定提交号，交由 `pluginManager.updateBundle` 执行，不直接改写 Profile 文件。
- **状态与观测路由** `/model-delegation/status`、`/model-delegation/team-models`、`/model-delegation/usage`：通过 DSH 0.3 `webServer` 注册为 `auth: 'required'`，仅允许已通过鉴权的 `owner` Peer 访问，并在单次请求中设 5 秒超时与连接断开自动取消；其中 `/usage` 同时聚合当前运行期间内存记录的自动审查调用统计（`autoReview`）。
