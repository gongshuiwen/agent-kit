# Agent Kit

跨项目通用的 Agent 协作规则、技能与安装/卸载 CLI（零第三方依赖，Node.js >= 22）。仓库根目录本身即符合标准插件与资产布局，全仓统一版本号。

## 包含内容

- **通用规则**（[rules/AGENTS.md](rules/AGENTS.md)）：交流准则、通用开发与重构原则、单步命令执行、临时脚本、`.agent-tmp/` 临时产物管理与安全凭据边界。
- **跨项目技能**（`skills/`，遵循 `agentskills.io` 规范，通过 `metadata.version` 标注版本）：
  - [documentation-baseline-maintenance](skills/documentation-baseline-maintenance/SKILL.md)：创建、审查、重构和维护项目文档基线。
  - [test-baseline-maintenance](skills/test-baseline-maintenance/SKILL.md)：按有效契约与回归风险审查和维护测试基线。
- **Antigravity 插件清单**（[plugin.json](plugin.json)）：与 `rules/AGENTS.md`、`skills/` 组成可直接安装的全局插件包。

## 快速使用

通过 `npx` 直接执行（`install` 幂等，重复执行即更新；建议附带 `#v1.0.0` 标签锁定版本）：

### 项目级安装与更新

```sh
npx -y github:gongshuiwen/agent-kit#v1.0.0 install --dry-run   # 预览变更
npx -y github:gongshuiwen/agent-kit#v1.0.0 install             # 安装/更新到当前目录
npx -y github:gongshuiwen/agent-kit#v1.0.0 install ../my-app   # 安装/更新到指定目录
npx -y github:gongshuiwen/agent-kit#v1.0.0 install --no-rules  # 跳过 AGENTS.md，仅装技能与 .gitignore
npx -y github:gongshuiwen/agent-kit#v1.0.0 install --check     # 只读检查漂移（不同步时退出码 1）
```

### 全局安装与更新（`-g`）

```sh
npx -y github:gongshuiwen/agent-kit#v1.0.0 install -g              # 同步全部全局目标（默认 all）
npx -y github:gongshuiwen/agent-kit#v1.0.0 install -g skills       # 仅同步 ~/.agents/skills/
npx -y github:gongshuiwen/agent-kit#v1.0.0 install -g antigravity  # 仅同步 Antigravity 全局插件
npx -y github:gongshuiwen/agent-kit#v1.0.0 install -g --check      # 只读检查全局漂移
```

### 卸载

```sh
npx -y github:gongshuiwen/agent-kit#v1.0.0 uninstall --dry-run         # 预览待清理项
npx -y github:gongshuiwen/agent-kit#v1.0.0 uninstall                   # 从当前项目卸载
npx -y github:gongshuiwen/agent-kit#v1.0.0 uninstall -g                # 卸载全部全局目标
npx -y github:gongshuiwen/agent-kit#v1.0.0 uninstall -g antigravity    # 仅卸载 Antigravity 插件
```

> 常用选项：`--skills all|none|name1,name2`、`--no-rules`、`--no-gitignore`（仅 `install`）、`--home <dir>`（配合 `-g`）、`--dry-run`、`--check`（仅 `install`）。本地克隆调试可将包地址替换为 `file:<path-to-agent-kit>`。

## 写入路径与安全边界

| 模式 | `install` 写入/更新 | `uninstall` 清理 | 保护边界（不改动） |
| --- | --- | --- | --- |
| **项目级** | `AGENTS.md`（`BEGIN/END SHARED RULES` 受控区块）<br>`.agents/skills/<name>/`<br>`.gitignore`（确保含 `/.agent-tmp/`） | 仅移除受控区块（无其他内容时删除 `AGENTS.md`）<br>仅删除本仓技能目录（空 `.agents/` 顺带清理） | 保留区块外项目自定义规则；不删除第三方技能；卸载时不删 `.gitignore` |
| **全局（`skills`）** | `~/.agents/skills/<name>/` | 仅删除本仓技能目录 | 不删除 `~/.agents/skills/` 中的第三方技能 |
| **全局（`antigravity`）** | `~/.gemini/config/plugins/agent-kit/` | 删除该插件目录 | 不改写 `~/.gemini/config/config.json` 中的启停偏好 |

## 使用建议

- **规则只在一层生效**：避免同时启用全局插件规则与项目 `AGENTS.md` 共享区块（同版本会多占上下文，跨版本可能导致新旧规则冲突）。偏个人多仓时可全局 `install -g`，项目内按需仅用 `install --no-rules`；偏项目自包含时可在 Antigravity 插件页关闭全局插件。
- **显式锁定版本标签**：通过 `npx` 执行时带上 `#vX.Y.Z`，避免 npm `_npx` 缓存滞留旧版 `main`。
- **单源管理技能**：同一技能不要同时交给 `agent-kit` 和旧的 `skills-lock.json` 管理，避免互相覆盖。
- **Antigravity 免复制挂载（可选）**：若从固定本地克隆目录只加载技能（不含全局规则），可在 `~/.gemini/config/skills.json` 中添加 `{ "entries": [{ "path": "<path-to-agent-kit>/skills" }] }`。

## 开发、校验与发版

```sh
npm run check   # 校验规则体积(<=24KB)/锚点/LF、技能 frontmatter 与统一版本号、plugin.json、shebang
npm test        # 在系统临时目录中运行隔离测试
```

发版升级版本号时，同步更新 `package.json`、`plugin.json` 与各技能 `SKILL.md` 的 `metadata.version`，通过 `npm run check` 与 `npm test` 后再打 `vX.Y.Z` Tag。

## 目录结构

```text
plugin.json          Antigravity 插件清单
rules/AGENTS.md      跨项目通用规则单一源
skills/              跨项目通用技能（标准 SKILL.md 目录）
scripts/cli.mjs      install / uninstall CLI 实现
scripts/check.mjs    规则、技能、版本与 CLI 校验脚本
test/                基于 node:test 的隔离测试
```

## 许可证

基于 [MIT License](LICENSE) 开源。
