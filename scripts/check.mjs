import { realpathSync } from 'node:fs'
import { access, readdir, readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const MAX_RULE_BYTES = 24000

const KEBAB_CASE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const ALLOWED_PLUGIN_KEYS = new Set([
  'name',
  'displayName',
  'description',
  'version',
  'author',
  'homepage',
  'repository',
  'logo',
  'suggestedPrompts',
  'disabled',
])

async function exists(p) {
  try {
    await access(p)
    return true
  } catch {
    return false
  }
}

function extractHeadings(markdown) {
  const slugs = new Set()
  let inFence = false
  for (const line of markdown.split('\n')) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const m = /^#{1,6}\s+(.+?)\s*$/.exec(line)
    if (m) {
      slugs.add(
        m[1]
          .trim()
          .toLowerCase()
          .replace(/[^\p{L}\p{N}\s-]/gu, '')
          .replace(/\s+/g, '-'),
      )
    }
  }
  return slugs
}

function parseSkillMeta(markdown) {
  const text = markdown.replace(/\r\n?/g, '\n')
  if (!text.startsWith('---\n')) return null
  const end = text.indexOf('\n---\n', 4)
  if (end === -1) return null
  const block = text.slice(4, end)
  const name = /^name:\s*(.+)$/m.exec(block)?.[1]?.trim().replace(/^['"]|['"]$/g, '') ?? ''
  const descMatch = /^description:\s*(.*)$/m.exec(block)
  let description = descMatch?.[1]?.trim().replace(/^['"]|['"]$/g, '') ?? ''
  if (/^[>|]-?$/.test(description) && descMatch) {
    const rest = block.slice(descMatch.index + descMatch[0].length + 1).split('\n')
    const indented = []
    for (const line of rest) {
      if (/^\s+/.test(line) || line.trim() === '') indented.push(line.trim())
      else break
    }
    description = indented.join(' ').trim()
  }

  let metadataVersion = ''
  const metaMatch = /^metadata:\s*$/m.exec(block)
  if (metaMatch) {
    const rest = block.slice(metaMatch.index + metaMatch[0].length + 1).split('\n')
    for (const line of rest) {
      if (!/^\s+/.test(line) && line.trim() !== '') break
      const verMatch = /^\s+version:\s*(.+)$/.exec(line)
      if (verMatch) {
        metadataVersion = verMatch[1].trim().replace(/^['"]|['"]$/g, '')
        break
      }
    }
  }
  return { name, description, version: metadataVersion }
}

export async function runCheck(repoRoot = REPO_ROOT) {
  const errors = []
  const pkg = JSON.parse(await readFile(join(repoRoot, 'package.json'), 'utf8'))

  // 1. rules/AGENTS.md
  const rulesPath = join(repoRoot, 'rules', 'AGENTS.md')
  let rulesBytes = 0
  if (!(await exists(rulesPath))) {
    errors.push('Missing rules/AGENTS.md.')
  } else {
    const raw = await readFile(rulesPath, 'utf8')
    rulesBytes = Buffer.byteLength(raw, 'utf8')
    if (!raw.trim()) errors.push('rules/AGENTS.md is empty.')
    if (raw.includes('\r')) errors.push('rules/AGENTS.md must use LF line endings.')
    if (rulesBytes > MAX_RULE_BYTES) {
      errors.push(`rules/AGENTS.md exceeds ${MAX_RULE_BYTES} bytes (${rulesBytes} bytes).`)
    }
    const headings = extractHeadings(raw)
    for (const m of raw.matchAll(/\[[^\]]+\]\(#([^)]+)\)/g)) {
      if (!headings.has(decodeURIComponent(m[1]).toLowerCase())) {
        errors.push(`Broken anchor in rules/AGENTS.md: #${m[1]}`)
      }
    }
  }

  // 2. skills/*/SKILL.md
  const skillsRoot = join(repoRoot, 'skills')
  const skillNames = (await exists(skillsRoot))
    ? (await readdir(skillsRoot, { withFileTypes: true }))
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort()
    : []
  if (skillNames.length === 0) errors.push('No skills found under skills/.')
  for (const name of skillNames) {
    const file = join(skillsRoot, name, 'SKILL.md')
    if (!(await exists(file))) {
      errors.push(`skills/${name} is missing SKILL.md.`)
      continue
    }
    const raw = await readFile(file, 'utf8')
    if (raw.includes('\r')) errors.push(`skills/${name}/SKILL.md must use LF line endings.`)
    const meta = parseSkillMeta(raw)
    if (!meta) {
      errors.push(`skills/${name}/SKILL.md is missing valid YAML frontmatter.`)
      continue
    }
    if (!KEBAB_CASE.test(meta.name) || meta.name !== name) {
      errors.push(`skills/${name}/SKILL.md frontmatter name must match directory "${name}".`)
    }
    if (!meta.description) {
      errors.push(`skills/${name}/SKILL.md frontmatter requires non-empty description.`)
    }
    if (!meta.version) {
      errors.push(`skills/${name}/SKILL.md frontmatter requires metadata.version.`)
    } else if (meta.version !== pkg.version) {
      errors.push(
        `skills/${name}/SKILL.md metadata.version (${meta.version}) differs from package.json (${pkg.version}).`,
      )
    }
  }

  // 3. plugin.json
  const pluginPath = join(repoRoot, 'plugin.json')
  if (!(await exists(pluginPath))) {
    errors.push('Missing plugin.json.')
  } else {
    const raw = await readFile(pluginPath, 'utf8')
    if (raw.includes('\r')) errors.push('plugin.json must use LF line endings.')
    const manifest = JSON.parse(raw)
    for (const key of Object.keys(manifest)) {
      if (!ALLOWED_PLUGIN_KEYS.has(key)) {
        errors.push(`Unsupported top-level key "${key}" in plugin.json.`)
      }
    }
    if (!manifest.name || !KEBAB_CASE.test(manifest.name)) {
      errors.push('plugin.json requires a lowercase kebab-case "name".')
    }
    if (!manifest.description?.trim()) {
      errors.push('plugin.json requires a non-empty "description".')
    }
    if (manifest.version !== pkg.version) {
      errors.push(
        `plugin.json version (${manifest.version ?? 'missing'}) differs from package.json (${pkg.version}).`,
      )
    }
  }

  // 4. scripts/cli.mjs shebang & LF
  const cliPath = join(repoRoot, 'scripts', 'cli.mjs')
  if (!(await exists(cliPath))) {
    errors.push('Missing scripts/cli.mjs.')
  } else {
    const raw = await readFile(cliPath, 'utf8')
    if (raw.includes('\r')) errors.push('scripts/cli.mjs must use LF line endings.')
    if (!raw.startsWith('#!/usr/bin/env node\n')) {
      errors.push('scripts/cli.mjs must start with "#!/usr/bin/env node" (LF).')
    }
  }

  return { ok: errors.length === 0, errors, version: pkg.version, rulesBytes, skills: skillNames }
}

let isMain = false
try {
  isMain =
    Boolean(process.argv[1]) &&
    realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
} catch {
  isMain = false
}

if (isMain) {
  const res = await runCheck()
  if (!res.ok) {
    console.error('Checks failed:')
    for (const err of res.errors) console.error(`  - ${err}`)
    process.exitCode = 1
  } else {
    console.log(
      `Checks passed (v${res.version}): rules/AGENTS.md (${res.rulesBytes} bytes), ${res.skills.length} skill(s) [${res.skills.join(', ')}], plugin.json ok.`,
    )
  }
}
