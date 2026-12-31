import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { entry, connection, version } from '../mcp/home.js'
import { installArgs } from '../mcp/setup.js'

async function fixture(t) {
  const base = await fs.mkdtemp(path.join(tmpdir(), 'rv-setup-'))
  t.after(() => fs.rm(base, { recursive: true, force: true, maxRetries: 3 }))
  const config = path.join(base, '.claude.json')
  const pointer = path.join(base, '.realvoice', 'home.json')
  const home = path.join(base, '本地 资料 (测试)')
  const env = { ...process.env, HOME: base, USERPROFILE: base, REALVOICE_HOME: '', CLAUDE_CONFIG_DIR: base,
    REALVOICE_DSH_BIN: path.join(base, 'missing'), REALVOICE_CODEX_BIN: path.join(base, 'missing'),
    REALVOICE_CLAUDE_BIN: process.execPath }
  const run = (...args) => spawnSync(process.execPath, [entry, ...args], {
    cwd: base, timeout: 12_000, encoding: 'utf8', windowsHide: true, env,
  })
  return { base, config, pointer, home, run, env }
}

test('client registration uses one installed binary and argument boundaries', async t => {
  const { home, run } = await fixture(t)
  const tail = ['--env', 'REALVOICE_HOME=' + home, '--', process.execPath, entry, 'mcp']
  assert.deepEqual(installArgs('codex', home), ['mcp', 'add', 'realvoice', ...tail])
  assert.deepEqual(installArgs('claude', home), ['mcp', 'add', '--scope', 'user', '--transport', 'stdio', 'realvoice', ...tail])
  assert.deepEqual(installArgs('dsh', home, 'web'), ['plugin', '--profile', 'web', 'add', '--offline', '--ignore-scripts', path.dirname(path.dirname(entry))])
  assert.throws(() => installArgs('dsh', home, '../other'))
  assert.equal(run('--version').stdout.trim(), version)
  assert.equal(run('setup', '--profile', '../other').status, 2)
  assert.equal(run('setup', 'unknown').status, 2)
  assert.equal(run('studio', 'invalid').status, 2)
  assert.equal(run('config', 'codex').stdout.split('\n')[0], '[mcp_servers.realvoice]')
  assert.equal(JSON.parse(run('config', 'claude').stdout).mcpServers.realvoice.type, 'stdio')
  const dsh = JSON.parse(run('config', 'dsh').stdout)
  assert.equal(dsh.transport, 'stdio')
  const [patch] = JSON.parse(run('config', 'dsh', '--patch').stdout)
  assert.deepEqual(patch.insert[0].config, { serverName: 'realvoice', ...dsh })
  assert.equal(patch.insert[0].name, '@deepseek-ai/dsh-mcp-client')
  assert.equal(run('config', 'codex', '--patch').status, 2)
})

test('dry run is read only, conflicts do not reset shared home, matching registrations are reusable', async t => {
  const { base, home, config, pointer, run } = await fixture(t)
  const args = ['setup', 'claude', '--home', home]
  const dry = run(...args, '--dry-run')
  assert.equal(dry.status, 0)
  assert.match(dry.stdout, /待接入/)
  assert.deepEqual(await fs.readdir(base), [])
  const other = JSON.stringify({ mcpServers: { realvoice: { command: 'another-command' } } })
  await fs.writeFile(config, other)
  assert.equal(run(...args).status, 1)
  assert.equal(await fs.readFile(config, 'utf8'), other)
  await assert.rejects(fs.stat(pointer), { code: 'ENOENT' })
  const spec = connection(home)
  await fs.writeFile(config, JSON.stringify({ mcpServers: { realvoice: spec } }))
  for (const argv of [args, ['setup', 'claude']]) {
    const result = run(...argv)
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /已就绪/)
  }
  assert.equal(JSON.parse(await fs.readFile(pointer, 'utf8')).home, home)
  assert.equal(JSON.parse(run('config').stdout).mcpServers.realvoice.env.REALVOICE_HOME, home)
  assert.equal((await fs.readdir(home)).length, 0, 'setup must not load models')
  assert.equal(run('setup', 'dsh').status, 1)
  await fs.writeFile(pointer, 'broken')
  assert.equal(run('--version').stdout.trim(), version)
  assert.equal(run('config').status, 1)
  assert.equal(run(...args).status, 0)
})

test('can verify an existing Claude registration without a CLI, but never creates one', async t => {
  const { base, home, config, pointer, env, run } = await fixture(t)
  env.REALVOICE_CLAUDE_BIN = path.join(base, 'missing')
  const args = ['setup', 'claude', '--home', home, '--dry-run']
  assert.equal(run(...args).status, 1)
  assert.deepEqual(await fs.readdir(base), [])
  await fs.writeFile(config, JSON.stringify({ mcpServers: { realvoice: connection(home) } }))
  const result = run(...args)
  assert.equal(result.status, 0)
  assert.match(result.stdout, /配置文件已核对，未找到命令/)
  await assert.rejects(fs.stat(pointer), { code: 'ENOENT' })
})

test('setup helpers use the same library as the agents and ignore private fallback models', async t => {
  const { env, home, pointer, run, base } = await fixture(t)
  await fs.mkdir(path.dirname(pointer), { recursive: true })
  await fs.writeFile(pointer, JSON.stringify({ home }))
  await fs.writeFile(path.join(base, '.realvoice', 'runtime.json'), JSON.stringify({ version: 1, root: base }))
  assert.equal(run('home').stdout.trim(), home)
  await assert.rejects(fs.stat(home), { code: 'ENOENT' })
  const script = (file, ...args) => spawnSync(process.execPath, [
    path.join(path.dirname(entry), '..', 'skills', 'realvoice-setup', 'scripts', file + '.mjs'), ...args,
  ], { cwd: base, env, timeout: 12000, encoding: 'utf8', windowsHide: true })
  const check = (...args) => JSON.parse(script('check', 'nano', ...args, 'sample.wav').stderr)
  assert.match(check().message, /No effective RealVoice/)
  await fs.mkdir(home)
  await fs.writeFile(path.join(home, 'realvoice.json'), JSON.stringify({ version: 1, root: base, models: {} }))
  assert.match(check().message, /asr.nano/)
  assert.match(check(home).message, /asr.nano/)
  const result = script('models', 'piper', '--root', base, '--commit')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /realvoice\.json/)
  await assert.rejects(fs.stat(path.join(home, 'models-v1.json')), { code: 'ENOENT' })
  env.REALVOICE_HOME = path.join(base, 'other')
  assert.equal(run('home').stdout.trim(), env.REALVOICE_HOME)
  assert.match(check().message, /No effective RealVoice/)
})

test('setup validates the path before registering any client', async t => {
  const { home, pointer, run } = await fixture(t)
  await fs.writeFile(home, 'existing file')
  assert.equal(run('setup', 'claude', '--home', home).status, 1)
  assert.equal(await fs.readFile(home, 'utf8'), 'existing file')
  await assert.rejects(fs.stat(pointer), { code: 'ENOENT' })
})

test('a missing DSH Desktop profile is diagnosed without modifying it', async t => {
  const { base, run, env } = await fixture(t)
  env.DSH_HOME = path.join(base, 'not-initialized')
  env.REALVOICE_DSH_BIN = process.execPath
  for (const args of [['--dry-run'], []]) {
    const result = run('setup', 'dsh', ...args)
    assert.equal(result.status, 1)
    assert.match(result.stdout, /首次启动 DSH Desktop.*realvoice setup dsh/)
    assert.deepEqual(await fs.readdir(base), [])
  }
})

test('DSH reports the enabled bundle, including the old package alias, without re-enabling plugins', async t => {
  const { base, run, env } = await fixture(t)
  env.DSH_HOME = path.join(base, 'dsh')
  env.REALVOICE_DSH_BIN = process.execPath
  const dir = path.join(env.DSH_HOME, 'profiles', 'web')
  const alias = 'dsh-audio-workbench'
  const old = path.join(dir, 'node_modules', alias)
  await fs.mkdir(old, { recursive: true })
  await fs.writeFile(path.join(old, 'package.json'), JSON.stringify({ name: 'dsh-realvoice', version }))
  const file = path.join(dir, 'package.json')
  const write = bundles => fs.writeFile(file, JSON.stringify({
    dependencies: { [alias]: 'link:previous' }, dsh: { profile: { bundles } },
  }))
  const inspect = () => run('setup', 'dsh', '--profile', 'web')
  await write([])
  const disabled = inspect()
  assert.equal(disabled.status, 1)
  assert.match(disabled.stdout, /已安装但未启用/)
  assert.deepEqual(JSON.parse(await fs.readFile(file)).dsh.profile.bundles, [])
  await write([alias])
  const active = inspect()
  assert.equal(active.status, 0)
  assert.match(active.stdout, /配置已就绪/)
})
