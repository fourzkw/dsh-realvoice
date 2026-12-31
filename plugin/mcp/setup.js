// Only explicit setup mutates client configuration. Use each client's public
// CLI to edit its own file. Do not overwrite an unrelated 'realvoice' server.
import { spawnSync } from 'node:child_process'
import { accessSync, constants, existsSync, readFileSync } from 'node:fs'
import { access, mkdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { connection, entry, homeFile, resolveHome, version } from './home.js'

const targets = ['codex', 'claude', 'dsh']
const win = process.platform === 'win32'
const root = path.dirname(path.dirname(entry))
const profileName = /^[a-zA-Z0-9_-]{1,80}$/
const same = (a, b) => typeof a === 'string' && path.isAbsolute(a) && path.relative(a, b) === ''
function program(name) {
  const custom = process.env['REALVOICE_' + name.toUpperCase() + '_BIN']
  if (custom) return path.isAbsolute(custom) && existsSync(custom) ? custom : null
  for (const folder of (process.env.PATH || '').split(path.delimiter)) {
    if (!path.isAbsolute(folder)) continue
    for (const ext of win ? ['.exe', '.cmd'] : ['']) {
      const file = path.join(folder, name + ext)
      try { accessSync(file, constants.X_OK); return file } catch {}
    }
  }
}
function invoke(file, args) {
  const options = { windowsHide: true, timeout: 90_000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  if (win && /\.cmd$/i.test(file)) {
    // Only local CLI shims need cmd.exe. Refuse characters interpreted by
    // cmd even inside a quoted argument, including environment expansion.
    const parts = [file, ...args]
    if (parts.some(part => /[%"!\r\n\0]/.test(part))) throw Error('Unsafe path')
    const command = '"' + parts.map(part => '"' + part + '"').join(' ') + '"'
    return spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/v:off', '/c', command],
      { ...options, windowsVerbatimArguments: true })
  }
  return spawnSync(file, args, options)
}

function config(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')) }
  catch (error) {
    if (error.code !== 'ENOENT') throw error
    return {}
  }
}

function existing(agent, profile, bin, home) {
  if (agent === 'dsh') {
    const base = process.env.DSH_HOME || path.join(homedir(), '.dsh')
    const dir = path.join(base, 'profiles', profile)
    if (profile === 'desktop' && !existsSync(dir)) return 'desktop-init'
    const { dependencies, dsh } = config(path.join(dir, 'package.json'))
    const installedKeys = ['dsh-realvoice', 'dsh-audio-workbench'].filter(name => dependencies?.[name])
    if (!installedKeys.length) return
    // DSH keeps installed packages when their bundle is disabled.
    const bundles = dsh?.profile?.bundles
    const active = Array.isArray(bundles) ? installedKeys.filter(key => bundles.includes(key)) : installedKeys
    if (!active.length) return 'disabled'
    if (active.length !== 1) return 'conflict'
    const [key] = active
    const installed = config(path.join(dir, 'node_modules', key, 'package.json'))
    return installed.name === 'dsh-realvoice' && installed.version === version ? 'ready' : 'conflict'
  }
  let server
  if (agent === 'codex') {
    const result = invoke(bin, ['mcp', 'get', 'realvoice', '--json'])
    if (result.status !== 0) {
      if (/no mcp server|not found/i.test(result.stderr)) return
      throw Error('Cannot inspect Codex configuration')
    }
    const current = JSON.parse(result.stdout)
    if (current.enabled === false) return 'conflict'
    server = current.transport
  } else {
    const file = path.join(process.env.CLAUDE_CONFIG_DIR || homedir(), '.claude.json')
    server = config(file).mcpServers?.realvoice
  }
  if (!server) return
  return same(server.command, process.execPath) && same(server.args?.[0], entry) && server.args[1] === 'mcp' &&
    server.args.length === 2 && same(server.env?.REALVOICE_HOME, home) ? 'ready' : 'conflict'
}

export function installArgs(agent, home, profile = 'desktop') {
  const { command, args } = connection(home)
  const tail = ['--env', 'REALVOICE_HOME=' + home, '--', command, ...args]
  if (agent === 'codex') return ['mcp', 'add', 'realvoice', ...tail]
  if (agent === 'claude') return ['mcp', 'add', '--scope', 'user', '--transport', 'stdio', 'realvoice', ...tail]
  if (agent === 'dsh' && profileName.test(profile)) {
    return ['plugin', '--profile', profile, 'add', '--offline', '--ignore-scripts', root]
  }
  throw Error('Unknown client or profile')
}

export async function setup(args) {
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: {
    'dry-run': { type: 'boolean' }, home: { type: 'string' }, profile: { type: 'string', default: 'desktop' },
  } })
  const [target = 'all'] = positionals
  if (positionals.length > 1 || !['all', ...targets].includes(target) ||
      !profileName.test(values.profile) || values.home === '') throw Error('Invalid target or directory')
  const home = resolveHome(values.home)
  const dry = values['dry-run']
  const plan = (target === 'all' ? targets : [target]).map(agent => {
    const bin = program(agent)
    if (!bin && agent === 'codex') return { agent, state: 'missing' }
    try {
      const current = existing(agent, values.profile, bin, home)
      if (!bin && (!current || current === 'desktop-init')) return { agent, state: 'missing' }
      const argv = installArgs(agent, home, values.profile)
      return { agent, bin, argv, state: current || 'planned' }
    } catch { return { agent, state: 'failed' } }
  })
  const active = plan.some(row => ['planned', 'ready'].includes(row.state))
  if (!dry && active) {
    // Check the destination before any CLI changes the user's configuration.
    await mkdir(home, { recursive: true, mode: 0o700 })
    resolveHome(await realpath(home))
    await access(home, constants.W_OK)
    if (values.home) {
      await mkdir(path.dirname(homeFile), { recursive: true, mode: 0o700 })
      await access(path.dirname(homeFile), constants.W_OK)
    }
    for (const row of plan) {
      if (row.state !== 'planned') continue
      try {
        const result = invoke(row.bin, row.argv)
        if (result.status === 0) {
          row.state = existing(row.agent, values.profile, row.bin, home) === 'ready' ? 'installed' : 'failed'
        } else if (row.agent === 'dsh' && values.profile === 'desktop') {
          row.state = /initialize its profile/i.test(result.stderr) ? 'desktop-init'
            : /quit|running|locked|in use/i.test(result.stderr) ? 'desktop-open' : 'failed'
        } else row.state = 'failed'
      } catch { row.state = 'failed' }
    }
    if (values.home && plan.some(row => ['installed', 'ready'].includes(row.state)) &&
        !plan.some(row => ['failed', 'conflict'].includes(row.state))) {
      const { writeJsonAtomic } = await import('../host/storage.js')
      await writeJsonAtomic(homeFile, { home }, { mode: 0o600 })
    }
  }
  const results = plan.map(({ agent, state }) => ({ agent, state }))
  const notes = { missing: '未找到命令', ready: '配置已就绪', planned: '待接入', installed: '已接入',
    disabled: 'DSH 插件已安装但未启用。可在该配置的插件页启用 RealVoice',
    'desktop-init': '请首次启动 DSH Desktop 并完全退出，再运行 realvoice setup dsh',
    'desktop-open': '请完全退出 DSH Desktop 后运行 realvoice setup dsh',
    conflict: '已有其他配置，未更改。请核对同名 MCP 或插件版本', failed: '接入失败，请检查客户端命令和配置权限' }
  console.log('RealVoice ' + version + (dry ? ' · 预览' : '') + '\n' + home)
  for (const { agent, state, bin } of plan) {
    const suffix = state === 'ready' && !bin ? '（配置文件已核对，未找到命令）' : ''
    console.log(agent + ' · ' + notes[state] + suffix)
  }
  const blocked = results.some(row => ['failed', 'conflict'].includes(row.state))
  if (!active || blocked || results.some(row => row.state.startsWith('desktop-'))) {
    if (values.home && !dry && (blocked || !results.some(row => ['installed', 'ready'].includes(row.state)))) {
      console.log('共享资料库的默认目录未更改。')
    }
    process.exitCode = 1
  }
  return results
}
