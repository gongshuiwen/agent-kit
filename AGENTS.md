# AGENTS.md

- 本仓库维护跨项目通用规则 [rules/AGENTS.md](rules/AGENTS.md)、技能 [skills/](skills) 与 [plugin.json](plugin.json)，CLI 与校验脚本（[cli.mjs](scripts/cli.mjs)、[check.mjs](scripts/check.mjs)）使用 Node.js 内置 ESM，零第三方 npm 依赖。
- 全仓使用统一版本号：`package.json`、`plugin.json`、各技能 `SKILL.md` 的 `metadata.version` 以及安装生成的 `AGENTS.md` 受控区块版本保持一致；通用规则保持单文件且 ≤ 24 KB，避免写入特定业务项目的路径或脚本名。
- 仓库根目录布局本身即符合 Antigravity Plugin 结构（`plugin.json`、`rules/AGENTS.md`、`skills/`）；修改规则、技能或脚本后执行 `npm run check` 与 `npm test` 验证；`.agent-tmp/` 已由 `.gitignore` 排除。
- 通用协作、命令执行与安全规范以本仓库 [rules/AGENTS.md](rules/AGENTS.md) 为准，使用方式见 [README.md](README.md)。
