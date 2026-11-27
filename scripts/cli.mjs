#!/usr/bin/env node
import { realpathSync } from 'node:fs'
import { access, mkdir, readdir, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const GLOBAL_SCOPES = new Set(['all', 'skills', 'antigravity'])
const BEGIN_REGEX = /<!--\s*BEGIN SHARED RULES\b[^>]*-->/
const END_MARKER = '<!-- END SHARED RULES -->'
const IGNORE_LINE_REGEX = /^\s*\/?\.agent-tmp\/?\s*$/

const HELP_TEXT = {
  root: `Usage:
  agent-kit install [dir]                         Install or update in project (default: current dir)
  agent-kit install -g [all|skills|antigravity]   Install or update globally (default: all)
  agent-kit uninstall [dir]                       Uninstall from project (default: current dir)
  agent-kit uninstall -g [all|skills|antigravity] Uninstall globally (default: all)

Options:
  -g, --global        Operate on user global dirs (~/.agents/skills & Antigravity plugin)
  --no-rules          Skip AGENTS.md / plugin rules (skills only)
  --skills <list>     all | none | comma-separated skill names (default: all)
  --no-gitignore      Do not touch target project .gitignore (install only)
  --home <dir>        Override home directory (with -g)
  --dry-run           Preview planned changes without writing
  --check             Check drift without writing (install only, exits 1 on drift)
  -h, --help          Show help
  -v, --version       Print version`,
  install: `Usage:
  agent-kit install [dir] [--no-rules] [--skills all|none|a,b] [--no-gitignore] [--dry-run] [--check]
  agent-kit install -g [all|skills|antigravity] [--no-rules] [--skills all|none|a,b] [--home <dir>] [--dry-run] [--check]`,
  uninstall: `Usage:
  agent-kit uninstall [dir] [--no-rules] [--skills all|none|a,b] [--dry-run]
  agent-kit uninstall -g [all|skills|antigravity] [--skills all|none|a,b] [--home <dir>] [--dry-run]`,
}

const toPosix = (p) => p.split(sep).join('/')
const normalizeLf = (s) => {
  const t = s.replace(/\r\n?/g, '\n')
  return t.length === 0 || t.endsWith('\n') ? t : `${t}\n`
}

async function pathExists(p) {
  try {
    await access(p)
    return true
  } catch {
    return false
  }
}

async function collectFiles(rootDir) {
  const files = []
  async function walk(dir) {
    for (const e of (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const full = join(dir, e.name)
      if (e.isDirectory()) await walk(full)
      else if (e.isFile()) files.push(toPosix(relative(rootDir, full)))
    }
  }
  if (await pathExists(rootDir)) await walk(rootDir)
  return files
}

async function selectSkills(repoRoot, selector = 'all') {
  const skillsRoot = join(repoRoot, 'skills')
  const names = (await pathExists(skillsRoot))
    ? (await readdir(skillsRoot, { withFileTypes: true }))
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort()
    : []
  const raw = selector.trim()
  const pickedNames =
    raw === 'none'
      ? []
      : raw === '' || raw === 'all'
        ? names
        : [...new Set(raw.split(',').map((s) => s.trim()).filter(Boolean))]

  const skills = []
  for (const name of pickedNames) {
    if (!names.includes(name)) {
      throw new Error(`Unknown skill "${name}". Available: ${names.join(', ') || '(none)'}`)
    }
    const dir = join(skillsRoot, name)
    skills.push({ name, dir, files: await collectFiles(dir) })
  }
  return skills
}

async function addSkillFiles(desired, skill, destDir) {
  for (const rel of skill.files) {
    desired.set(resolve(destDir, rel), await readFile(join(skill.dir, rel)))
  }
}

async function applyFileSync({ desired, managedDirs = [], dryRun = false, check = false }) {
  const targetMap = new Map(
    [...desired].map(([p, content]) => [
      resolve(p),
      Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8'),
    ]),
  )
  const actions = []
  let unchanged = 0

  for (const [filePath, buf] of targetMap) {
    if (!(await pathExists(filePath))) {
      actions.push({ type: 'create', path: filePath, content: buf })
    } else if ((await readFile(filePath)).equals(buf)) {
      unchanged += 1
    } else {
      actions.push({ type: 'update', path: filePath, content: buf })
    }
  }
  for (const dir of managedDirs) {
    const root = resolve(dir)
    for (const rel of await collectFiles(root)) {
      const full = resolve(root, rel)
      if (!targetMap.has(full)) actions.push({ type: 'delete', path: full })
    }
  }

  actions.sort((a, b) => a.path.localeCompare(b.path))
  if (!dryRun && !check) {
    for (const a of actions) {
      if (a.type === 'delete') {
        await rm(a.path, { force: true })
      } else {
        await mkdir(dirname(a.path), { recursive: true })
        await writeFile(a.path, a.content)
      }
    }
  }
  return { actions, unchanged, inSync: actions.length === 0 }
}

function locateManagedBlock(text) {
  const begin = BEGIN_REGEX.exec(text)
  const endIndex = text.indexOf(END_MARKER)
  if (Boolean(begin) !== (endIndex !== -1)) {
    throw new Error('Unmatched BEGIN/END SHARED RULES markers in AGENTS.md.')
  }
  if (begin && endIndex < begin.index) {
    throw new Error('END SHARED RULES marker appears before BEGIN SHARED RULES marker.')
  }
  return begin ? { start: begin.index, end: endIndex + END_MARKER.length } : null
}

export function updateManagedBlock(existingContent, block) {
  const text = normalizeLf(existingContent)
  const span = locateManagedBlock(text)
  if (span) {
    return normalizeLf(`${text.slice(0, span.start)}${block}${text.slice(span.end)}`)
  }
  const trimmed = text.trimEnd()
  return normalizeLf(trimmed ? `${trimmed}\n\n${block}` : `# AGENTS.md\n\n${block}`)
}

export function removeManagedBlock(existingContent) {
  const text = normalizeLf(existingContent)
  const span = locateManagedBlock(text)
  if (!span) return { changed: false, content: text, removeFile: false }

  const before = text.slice(0, span.start).trimEnd()
  const after = text.slice(span.end).replace(/^\n+/, '').trimEnd()
  const merged = before && after ? `${before}\n\n${after}` : before || after
  const onlyDefaultHeader = merged === '' || merged === '# AGENTS.md'
  return {
    changed: true,
    content: onlyDefaultHeader ? '' : normalizeLf(merged),
    removeFile: onlyDefaultHeader,
  }
}

async function removeDirIfEmpty(dir) {
  if (!(await pathExists(dir))) return
  if ((await readdir(dir)).length === 0) await rmdir(dir)
}

async function assertExistingDir(dirPath) {
  const target = resolve(dirPath)
  if (!(await stat(target).catch(() => null))?.isDirectory()) {
    throw new Error(`Target directory does not exist: ${target}`)
  }
  return target
}

export async function installProject({
  repoRoot = REPO_ROOT,
  targetDir,
  includeRules = true,
  skills = 'all',
  updateGitignore = true,
  dryRun = false,
  check = false,
} = {}) {
  if (!targetDir) throw new Error('Target project directory is required.')
  const target = await assertExistingDir(targetDir)
  const pkg = JSON.parse(await readFile(join(repoRoot, 'package.json'), 'utf8'))
  const selected = await selectSkills(repoRoot, skills)
  const desired = new Map()
  const managedDirs = []

  if (includeRules) {
    const rulesBody = normalizeLf(await readFile(join(repoRoot, 'rules', 'AGENTS.md'), 'utf8'))
      .replace(/^# [^\n]+\n+/, '')
      .trim()
    const agentsMd = join(target, 'AGENTS.md')
    const block = `<!-- BEGIN SHARED RULES (source: ${pkg.name}@v${pkg.version}; do not edit manually) -->\n\n${rulesBody}\n\n${END_MARKER}`
    const existing = (await pathExists(agentsMd)) ? await readFile(agentsMd, 'utf8') : ''
    desired.set(agentsMd, updateManagedBlock(existing, block))
  }

  for (const skill of selected) {
    const dest = join(target, '.agents', 'skills', skill.name)
    managedDirs.push(dest)
    await addSkillFiles(desired, skill, dest)
  }

  if (updateGitignore) {
    const gitignore = join(target, '.gitignore')
    const text = normalizeLf((await pathExists(gitignore)) ? await readFile(gitignore, 'utf8') : '')
    const hasIgnore = text.split('\n').some((line) => IGNORE_LINE_REGEX.test(line))
    const snippet = '# Agent temporary artifacts\n/.agent-tmp/'
    desired.set(
      gitignore,
      hasIgnore ? text : normalizeLf(text.trimEnd() ? `${text.trimEnd()}\n\n${snippet}` : snippet),
    )
  }

  return { targetDir: target, ...(await applyFileSync({ desired, managedDirs, dryRun, check })) }
}

export async function installGlobal({
  repoRoot = REPO_ROOT,
  scope = 'all',
  skills = 'all',
  includeRules = true,
  homeDir = homedir(),
  dryRun = false,
  check = false,
} = {}) {
  if (!GLOBAL_SCOPES.has(scope)) {
    throw new Error(`Invalid global scope "${scope}". Expected: all, skills, antigravity`)
  }
  const selected = await selectSkills(repoRoot, skills)
  const desired = new Map()
  const managedDirs = []

  if (scope === 'skills' || scope === 'all') {
    for (const skill of selected) {
      const dest = join(homeDir, '.agents', 'skills', skill.name)
      managedDirs.push(dest)
      await addSkillFiles(desired, skill, dest)
    }
  }

  if (scope === 'antigravity' || scope === 'all') {
    const rawPlugin = normalizeLf(await readFile(join(repoRoot, 'plugin.json'), 'utf8'))
    const pluginDir = join(homeDir, '.gemini', 'config', 'plugins', JSON.parse(rawPlugin).name)
    managedDirs.push(pluginDir)
    desired.set(join(pluginDir, 'plugin.json'), rawPlugin)
    if (includeRules) {
      const rules = normalizeLf(await readFile(join(repoRoot, 'rules', 'AGENTS.md'), 'utf8'))
      desired.set(join(pluginDir, 'rules', 'AGENTS.md'), rules)
    }
    for (const skill of selected) {
      await addSkillFiles(desired, skill, join(pluginDir, 'skills', skill.name))
    }
  }

  return { scope, ...(await applyFileSync({ desired, managedDirs, dryRun, check })) }
}

export async function uninstallProject({
  repoRoot = REPO_ROOT,
  targetDir,
  includeRules = true,
  skills = 'all',
  dryRun = false,
} = {}) {
  if (!targetDir) throw new Error('Target project directory is required.')
  const target = await assertExistingDir(targetDir)
  const selected = await selectSkills(repoRoot, skills)
  const actions = []

  if (includeRules) {
    const agentsMd = join(target, 'AGENTS.md')
    if (await pathExists(agentsMd)) {
      const removed = removeManagedBlock(await readFile(agentsMd, 'utf8'))
      if (removed.changed) {
        if (removed.removeFile) {
          actions.push({ type: 'delete', path: agentsMd })
          if (!dryRun) await rm(agentsMd, { force: true })
        } else {
          actions.push({ type: 'update', path: agentsMd })
          if (!dryRun) await writeFile(agentsMd, removed.content, 'utf8')
        }
      }
    }
  }

  for (const skill of selected) {
    const dest = join(target, '.agents', 'skills', skill.name)
    if (await pathExists(dest)) {
      actions.push({ type: 'delete', path: dest })
      if (!dryRun) await rm(dest, { recursive: true, force: true })
    }
  }

  if (!dryRun) {
    await removeDirIfEmpty(join(target, '.agents', 'skills'))
    await removeDirIfEmpty(join(target, '.agents'))
  }

  return { targetDir: target, actions }
}

export async function uninstallGlobal({
  repoRoot = REPO_ROOT,
  scope = 'all',
  skills = 'all',
  homeDir = homedir(),
  dryRun = false,
} = {}) {
  if (!GLOBAL_SCOPES.has(scope)) {
    throw new Error(`Invalid global scope "${scope}". Expected: all, skills, antigravity`)
  }
  const selected = await selectSkills(repoRoot, skills)
  const actions = []

  if (scope === 'skills' || scope === 'all') {
    for (const skill of selected) {
      const dest = join(homeDir, '.agents', 'skills', skill.name)
      if (await pathExists(dest)) {
        actions.push({ type: 'delete', path: dest })
        if (!dryRun) await rm(dest, { recursive: true, force: true })
      }
    }
    if (!dryRun) await removeDirIfEmpty(join(homeDir, '.agents', 'skills'))
  }

  if (scope === 'antigravity' || scope === 'all') {
    const pluginName = JSON.parse(await readFile(join(repoRoot, 'plugin.json'), 'utf8')).name
    const pluginDir = join(homeDir, '.gemini', 'config', 'plugins', pluginName)
    if (await pathExists(pluginDir)) {
      actions.push({ type: 'delete', path: pluginDir })
      if (!dryRun) await rm(pluginDir, { recursive: true, force: true })
    }
  }

  return { scope, actions }
}

function reportActions(actions, { verb, label, baseDir, unchanged, check }) {
  const lines = actions.map(
    (a) => `  [${a.type}] ${toPosix(baseDir ? relative(baseDir, a.path) : a.path)}`,
  )
  if (check) {
    if (actions.length > 0) {
      console.error(`${label} is out of sync:`)
      for (const line of lines) console.error(line)
      process.exitCode = 1
    } else {
      console.log(`${label} is up to date (${unchanged} file(s)).`)
    }
    return
  }
  if (actions.length === 0) {
    console.log(
      unchanged != null
        ? `${label} is already up to date (${unchanged} unchanged).`
        : `Nothing to uninstall for ${label}.`,
    )
    return
  }
  console.log(
    `${verb} ${actions.length} item(s) for ${label}${unchanged != null ? ` (${unchanged} unchanged)` : ''}.`,
  )
  for (const line of lines) console.log(line)
}

function resolveProjectTarget(positionalArg) {
  if (positionalArg) return positionalArg
  const cwd = resolve(process.cwd())
  if (cwd === REPO_ROOT) {
    throw new Error(
      'Refusing to operate on the agent-kit repository itself; pass a target project directory explicitly.',
    )
  }
  return cwd
}

async function main() {
  const [command, ...rest] = process.argv.slice(2)
  if (!command || command === '-h' || command === '--help' || command === 'help') {
    console.log(HELP_TEXT.root)
    return
  }
  if (command === '-v' || command === '--version') {
    console.log(JSON.parse(await readFile(join(REPO_ROOT, 'package.json'), 'utf8')).version)
    return
  }

  if (command === 'install') {
    const { values, positionals } = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        global: { type: 'boolean', short: 'g', default: false },
        skills: { type: 'string', default: 'all' },
        'no-rules': { type: 'boolean', default: false },
        'no-gitignore': { type: 'boolean', default: false },
        home: { type: 'string' },
        'dry-run': { type: 'boolean', default: false },
        check: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    })
    if (values.help) {
      console.log(HELP_TEXT.install)
      return
    }
    if (positionals.length > 1) {
      throw new Error(`Unexpected extra arguments: ${positionals.slice(1).join(' ')}`)
    }

    if (values.global) {
      const scope = positionals[0] ?? 'all'
      const res = await installGlobal({
        scope,
        skills: values.skills,
        includeRules: !values['no-rules'],
        homeDir: values.home ? resolve(values.home) : homedir(),
        dryRun: values['dry-run'],
        check: values.check,
      })
      reportActions(res.actions, {
        verb: values['dry-run'] ? 'Would change' : 'Installed',
        label: `global (${scope})`,
        unchanged: res.unchanged,
        check: values.check,
      })
      return
    }

    const res = await installProject({
      targetDir: resolveProjectTarget(positionals[0]),
      includeRules: !values['no-rules'],
      skills: values.skills,
      updateGitignore: !values['no-gitignore'],
      dryRun: values['dry-run'],
      check: values.check,
    })
    reportActions(res.actions, {
      verb: values['dry-run'] ? 'Would change' : 'Installed',
      label: `project "${res.targetDir}"`,
      baseDir: res.targetDir,
      unchanged: res.unchanged,
      check: values.check,
    })
    return
  }

  if (command === 'uninstall') {
    const { values, positionals } = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        global: { type: 'boolean', short: 'g', default: false },
        skills: { type: 'string', default: 'all' },
        'no-rules': { type: 'boolean', default: false },
        home: { type: 'string' },
        'dry-run': { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    })
    if (values.help) {
      console.log(HELP_TEXT.uninstall)
      return
    }
    if (positionals.length > 1) {
      throw new Error(`Unexpected extra arguments: ${positionals.slice(1).join(' ')}`)
    }

    if (values.global) {
      const scope = positionals[0] ?? 'all'
      const res = await uninstallGlobal({
        scope,
        skills: values.skills,
        homeDir: values.home ? resolve(values.home) : homedir(),
        dryRun: values['dry-run'],
      })
      reportActions(res.actions, {
        verb: values['dry-run'] ? 'Would remove' : 'Uninstalled',
        label: `global (${scope})`,
      })
      return
    }

    const res = await uninstallProject({
      targetDir: resolveProjectTarget(positionals[0]),
      includeRules: !values['no-rules'],
      skills: values.skills,
      dryRun: values['dry-run'],
    })
    reportActions(res.actions, {
      verb: values['dry-run'] ? 'Would remove' : 'Uninstalled',
      label: `project "${res.targetDir}"`,
      baseDir: res.targetDir,
    })
    return
  }

  console.error(`Unknown command "${command}". Run "agent-kit --help" for usage.`)
  process.exitCode = 1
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
  try {
    await main()
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exitCode = 1
  }
}
