import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { access, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { MAX_RULE_BYTES, runCheck } from '../scripts/check.mjs'
import {
  installGlobal,
  installProject,
  REPO_ROOT,
  uninstallGlobal,
  uninstallProject,
} from '../scripts/cli.mjs'

const execFileAsync = promisify(execFile)
const exists = (p) =>
  access(p)
    .then(() => true)
    .catch(() => false)

async function makeTempDir(t, prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  t.after(async () => {
    assert.equal(dirname(resolve(dir)), resolve(tmpdir()))
    await rm(dir, { recursive: true, force: true })
  })
  return dir
}

test('runCheck validates unified version across package.json, plugin.json, skills, and rules', async (t) => {
  const okResult = await runCheck(REPO_ROOT)
  assert.equal(okResult.ok, true)
  assert.equal(okResult.version, '1.0.0')
  assert.ok(okResult.rulesBytes > 0 && okResult.rulesBytes <= MAX_RULE_BYTES)

  const badRepo = await makeTempDir(t, 'agent-kit-check-')
  for (const item of ['package.json', 'plugin.json', 'rules', 'skills', 'scripts']) {
    await cp(join(REPO_ROOT, item), join(badRepo, item), { recursive: true })
  }
  await writeFile(
    join(badRepo, 'rules', 'AGENTS.md'),
    `# AGENTS.md\n\n[broken](#missing)\n\n${'x'.repeat(MAX_RULE_BYTES + 10)}\n`,
    'utf8',
  )
  await writeFile(
    join(badRepo, 'plugin.json'),
    JSON.stringify({ name: 'agent-kit', description: 'ok', version: '9.9.9', extra: 1 }) + '\n',
    'utf8',
  )
  await writeFile(
    join(badRepo, 'skills', 'test-baseline-maintenance', 'SKILL.md'),
    '---\nname: wrong-name\ndescription: ""\nmetadata:\n  version: "0.0.1"\n---\n',
    'utf8',
  )
  await writeFile(join(badRepo, 'scripts', 'cli.mjs'), 'console.log("no shebang")\r\n', 'utf8')

  const fail = await runCheck(badRepo)
  assert.equal(fail.ok, false)
  assert.ok(fail.errors.some((e) => e.includes('exceeds 24000 bytes')))
  assert.ok(fail.errors.some((e) => e.includes('Broken anchor')))
  assert.ok(fail.errors.some((e) => e.includes('Unsupported top-level key "extra"')))
  assert.ok(fail.errors.some((e) => e.includes('plugin.json version (9.9.9) differs')))
  assert.ok(fail.errors.some((e) => e.includes('frontmatter name must match directory')))
  assert.ok(fail.errors.some((e) => e.includes('metadata.version (0.0.1) differs')))
  assert.ok(fail.errors.some((e) => e.includes('scripts/cli.mjs must start with')))
})

test('global install and uninstall manage ~/.agents/skills and Antigravity plugin without touching third-party skills', async (t) => {
  const fakeHome = await makeTempDir(t, 'agent-kit-home-')
  const thirdParty = join(fakeHome, '.agents', 'skills', 'frontend-design', 'SKILL.md')
  await mkdir(dirname(thirdParty), { recursive: true })
  await writeFile(thirdParty, 'keep\n', 'utf8')

  // Dry-run must not write
  const dry = await installGlobal({ scope: 'all', homeDir: fakeHome, dryRun: true })
  assert.ok(dry.actions.length >= 6)
  assert.equal(
    await exists(join(fakeHome, '.agents', 'skills', 'test-baseline-maintenance', 'SKILL.md')),
    false,
  )

  // Real install + verify versioned skill metadata & plugin
  await installGlobal({ scope: 'all', homeDir: fakeHome })
  const installedSkill = await readFile(
    join(fakeHome, '.agents', 'skills', 'test-baseline-maintenance', 'SKILL.md'),
    'utf8',
  )
  assert.match(installedSkill, /metadata:\n {2}version: "1\.0\.0"/)
  assert.equal(await exists(join(fakeHome, '.agents', 'AGENTS.md')), false)
  assert.equal(
    await exists(join(fakeHome, '.gemini', 'config', 'plugins', 'agent-kit', 'rules', 'AGENTS.md')),
    true,
  )
  assert.equal((await installGlobal({ scope: 'all', homeDir: fakeHome, check: true })).inSync, true)

  // Stale file inside managed skill dir is cleaned on re-install
  const stale = join(fakeHome, '.agents', 'skills', 'test-baseline-maintenance', 'stale.txt')
  await writeFile(stale, 'old\n', 'utf8')
  await installGlobal({ scope: 'skills', homeDir: fakeHome })
  assert.equal(await exists(stale), false)

  // Uninstall dry-run preserves files; real uninstall cleans managed targets but preserves third-party skill
  const dryUninstall = await uninstallGlobal({ scope: 'all', homeDir: fakeHome, dryRun: true })
  assert.equal(dryUninstall.actions.length, 3)
  assert.equal(await exists(join(fakeHome, '.gemini', 'config', 'plugins', 'agent-kit')), true)

  await uninstallGlobal({ scope: 'all', homeDir: fakeHome })
  assert.equal(await exists(join(fakeHome, '.gemini', 'config', 'plugins', 'agent-kit')), false)
  assert.equal(
    await exists(join(fakeHome, '.agents', 'skills', 'test-baseline-maintenance')),
    false,
  )
  assert.equal(await readFile(thirdParty, 'utf8'), 'keep\n')

  // Second uninstall is a no-op
  assert.equal((await uninstallGlobal({ scope: 'all', homeDir: fakeHome })).actions.length, 0)
})

test('project install and uninstall preserve custom AGENTS.md sections, .gitignore, and third-party skills', async (t) => {
  const project = await makeTempDir(t, 'agent-kit-project-')
  await writeFile(
    join(project, 'AGENTS.md'),
    '# AGENTS.md\n\n## 项目规则\n\n- 保留。\n\n<!-- BEGIN SHARED RULES (old) -->\nold\n<!-- END SHARED RULES -->\n\n## 尾注\n',
    'utf8',
  )
  await writeFile(join(project, '.gitignore'), 'node_modules/\n', 'utf8')
  const thirdParty = join(project, '.agents', 'skills', 'custom', 'SKILL.md')
  await mkdir(dirname(thirdParty), { recursive: true })
  await writeFile(thirdParty, 'third-party\n', 'utf8')

  await installProject({ targetDir: project })
  const agents = await readFile(join(project, 'AGENTS.md'), 'utf8')
  assert.match(agents, /source: agent-kit@v1\.0\.0/)
  assert.match(agents, /## 项目规则\n\n- 保留。/)
  assert.match(agents, /## 交流/)
  assert.match(agents, /## 尾注/)
  assert.doesNotMatch(agents, /\nold\n/)
  assert.match(await readFile(join(project, '.gitignore'), 'utf8'), /^\/\.agent-tmp\/$/m)
  assert.equal((await installProject({ targetDir: project, check: true })).inSync, true)

  // Uninstall removes only managed block and managed skills, keeping custom sections, .gitignore, and third-party skill
  await uninstallProject({ targetDir: project })
  const afterUninstall = await readFile(join(project, 'AGENTS.md'), 'utf8')
  assert.equal(afterUninstall, '# AGENTS.md\n\n## 项目规则\n\n- 保留。\n\n## 尾注\n')
  assert.match(await readFile(join(project, '.gitignore'), 'utf8'), /^\/\.agent-tmp\/$/m)
  assert.equal(await readFile(thirdParty, 'utf8'), 'third-party\n')
  assert.equal(await exists(join(project, '.agents', 'skills', 'test-baseline-maintenance')), false)

  // Fresh project where AGENTS.md only had managed block removes AGENTS.md and empty .agents/ on uninstall
  const freshProject = await makeTempDir(t, 'agent-kit-fresh-')
  await installProject({ targetDir: freshProject })
  assert.equal(await exists(join(freshProject, 'AGENTS.md')), true)
  await uninstallProject({ targetDir: freshProject })
  assert.equal(await exists(join(freshProject, 'AGENTS.md')), false)
  assert.equal(await exists(join(freshProject, '.agents')), false)

  // Unmatched marker fails without corrupting file
  const broken = '# AGENTS.md\n\n<!-- BEGIN SHARED RULES -->\nunclosed\n'
  await writeFile(join(project, 'AGENTS.md'), broken, 'utf8')
  await assert.rejects(installProject({ targetDir: project }), /Unmatched/)
  assert.equal(await readFile(join(project, 'AGENTS.md'), 'utf8'), broken)
})

test('CLI install/uninstall handle cwd default, -g, --help, unknown commands, and clean error messages', async (t) => {
  const project = await makeTempDir(t, 'agent-kit-cli-')
  const cli = join(REPO_ROOT, 'scripts', 'cli.mjs')

  assert.equal((await execFileAsync(process.execPath, [cli, '--version'])).stdout.trim(), '1.0.0')
  assert.match(
    (await execFileAsync(process.execPath, [cli, 'install', '--help'])).stdout,
    /agent-kit install -g/,
  )
  assert.match(
    (await execFileAsync(process.execPath, [cli, 'uninstall', '--help'])).stdout,
    /agent-kit uninstall -g/,
  )

  await assert.rejects(
    execFileAsync(process.execPath, [cli, 'unknown-cmd', '--bad-flag']),
    (err) => err.code === 1 && /Unknown command/.test(err.stderr),
  )

  await assert.rejects(
    execFileAsync(process.execPath, [cli, 'install', join(project, 'missing')]),
    (err) =>
      err.code === 1 &&
      /Target directory does not exist/.test(err.stderr) &&
      !/at installProject/.test(err.stderr),
  )

  // Install into cwd with --check failing before install and passing after
  await assert.rejects(
    execFileAsync(process.execPath, [cli, 'install', '--check'], { cwd: project }),
    (err) => err.code === 1 && /out of sync/.test(err.stderr),
  )
  await execFileAsync(process.execPath, [cli, 'install'], { cwd: project })
  assert.match(
    (await execFileAsync(process.execPath, [cli, 'install', '--check'], { cwd: project })).stdout,
    /is up to date/,
  )

  // Uninstall from cwd cleans up completely
  await execFileAsync(process.execPath, [cli, 'uninstall'], { cwd: project })
  assert.equal(await exists(join(project, 'AGENTS.md')), false)
  assert.equal(await exists(join(project, '.agents')), false)
})
