import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { promises as fs, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createSherpaVenv, extractSherpaArchive } from '../skills/realvoice-setup/scripts/sherpa-install.mjs'

const root = 'E:/Model root'
const badAlias = { status: 1, stderr: 'error: Failed to inspect Python interpreter from search path at WindowsApps/python3.exe' }

test('Windows retries interpreter discovery with managed Python only after a broken alias', () => {
  const calls = []
  const env = {}
  const spawn = (program, args, options) => {
    assert.equal(program, 'uv')
    assert.equal(options.cwd, root)
    assert.equal(options.windowsHide, true)
    calls.push(args)
    return calls.length === 1 ? badAlias : { status: 0 }
  }
  createSherpaVenv(root, { platform: 'win32', env, spawn })
  assert.deepEqual(calls, [
    ['venv', '--python', '3.10', 'sherpa'],
    ['venv', '--python', '3.10', '--managed-python', 'sherpa'],
  ])
  assert.deepEqual(env, {})
  createSherpaVenv(root, { platform: 'win32', env, spawn })
  assert.equal(calls.length, 3)
  assert.deepEqual(calls[2], calls[0])
})

test('uv preferences, other platforms and unrelated errors do not trigger a managed download', () => {
  for (const [platform, env, result, pattern] of [
    ['win32', { UV_PYTHON_PREFERENCE: 'only-system' }, badAlias, /UV_PYTHON_PREFERENCE/],
    ['win32', { UV_NO_MANAGED_PYTHON: '1' }, badAlias, /UV_PYTHON_PREFERENCE/],
    ['win32', { UV_MANAGED_PYTHON: '1' }, badAlias, /UV_PYTHON_PREFERENCE/],
    ['linux', {}, badAlias, /PATH/],
    ['win32', {}, { status: 1, stderr: 'Permission denied' }, /目录权限/],
    ['win32', {}, { status: null, error: { code: 'ENOENT' } }, /找不到 uv/],
  ]) {
    let calls = 0
    const spawn = () => { calls++; return result }
    assert.throws(() => createSherpaVenv(root, { platform, env, spawn }), pattern)
    assert.equal(calls, 1)
  }
})

test('tar reads the entire verified archive from stdin regardless of its path and fails closed', async t => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'rv-archive-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'external archive.tar.bz2')
  const bytes = Buffer.alloc(160000, 42)
  bytes.write('BZh')
  const hash = createHash('sha256').update(bytes).digest('hex')
  await fs.writeFile(file, bytes)
  let calls = 0
  const spawn = (program, args, options) => {
    calls++
    assert.equal(program, 'tar')
    assert.deepEqual(args, ['-xjf', '-'])
    assert.equal(options.cwd, root)
    assert.ok(readFileSync(options.stdio[0]).equals(bytes))
    return { status: calls === 1 ? 0 : 1 }
  }
  await assert.rejects(extractSherpaArchive(root, file, '0'.repeat(64), spawn), /校验失败/)
  assert.equal(calls, 0)
  await extractSherpaArchive(root, file, hash, spawn)
  await assert.rejects(extractSherpaArchive(root, file, hash, spawn), /解压失败/)
  assert.equal(calls, 2)
})
