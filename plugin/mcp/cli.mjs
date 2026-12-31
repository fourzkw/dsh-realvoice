#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { resolveHome, version, connection } from './home.js'
import { client, runWorker } from './runtime.js'
import { serve } from './server.js'
import { validate } from './catalog.js'

function openBrowser(link) {
  const url = new URL(link)
  if (url.origin !== 'http://127.0.0.1:' + url.port || url.username || url.password || !/^#[\w-]{43}$/.test(url.hash)) throw Error('Invalid link')
  const [bin, ...args] = process.platform === 'win32' ? ['rundll32.exe', 'url.dll,FileProtocolHandler']
    : [process.platform === 'darwin' ? 'open' : 'xdg-open']
  return new Promise((resolve, reject) => {
    const child = spawn(bin, [...args, url.href], { detached: true, stdio: 'ignore', windowsHide: true })
    child.once('error', reject)
    child.once('spawn', () => { child.unref(); resolve() })
  })
}

function help() {
  console.log('RealVoice ' + version + '\n' +
    '  realvoice start | status | stop | restart\n' +
    '  realvoice studio [studio|recordings|tts|voices|singing|models|settings] [--print-url]\n' +
    '  realvoice setup [all|codex|claude|dsh] [--home DIRECTORY] [--profile desktop] [--dry-run]\n' +
    '  realvoice migrate-voices [--apply]\n' +
    '  realvoice home\n  realvoice mcp\n  realvoice config [codex|claude|dsh]\n  realvoice config dsh --patch\n  realvoice doctor\n  realvoice --version')
}

function config(home, target, patch = false) {
  const spec = connection(home)
  const { command, args, env } = spec
  if (!target || target === 'claude') {
    console.log(JSON.stringify({ mcpServers: { realvoice: { type: 'stdio', command, args, env } } }, null, 2))
  } else if (target === 'codex') {
    console.log('[mcp_servers.realvoice]\ncommand = ' + JSON.stringify(command) + '\nargs = ' + JSON.stringify(args) +
      '\n\n[mcp_servers.realvoice.env]\nREALVOICE_HOME = ' + JSON.stringify(home))
  } else if (target === 'dsh') {
    // JSON is also valid YAML. Headless DSH only needs the built-in MCP
    // client, with no Web bundle, native hooks or changes to its profile.
    const row = { id: 'realvoice-mcp', name: '@deepseek-ai/dsh-mcp-client', config: { serverName: 'realvoice', ...spec } }
    console.log(JSON.stringify(patch ? [{ insert: [row] }] : spec, null, 2))
  }
  else { help(); process.exitCode = 2 }
}

async function main(command, ...args) {
  if (!command || ['--help', '-h'].includes(command)) return help()
  if (['--version', '-v'].includes(command)) return console.log(version)
  if (command === 'setup') return (await import('./setup.js')).setup(args)
  const home = resolveHome()
  if (command === 'home' && !args.length) return console.log(home)
  if (command === 'migrate-voices') {
    if (args.length && (args.length !== 1 || args[0] !== '--apply')) {
      help()
      process.exitCode = 2
      return
    }
    const apply = args.length === 1
    const { migrateVoices } = await import('./migrate-voices.js')
    const result = await migrateVoices(home, { apply })
    console.log('RealVoice · ' + home)
    console.log((apply ? '已迁入 ' + result.migrated : '可迁入 ' + result.eligible) +
      '，未启用 ' + result.disabled + '，冲突 ' + result.conflicts + '，校验或读写失败 ' + result.failed)
    if (!apply && result.eligible) console.log('确认所有连接此库的客户端均可使用这些音色后，运行 realvoice migrate-voices --apply。')
    if (result.failed || result.conflicts) process.exitCode = 1
    return
  }
  const call = client(home, version)
  if (['start', 'status', 'stop', 'restart'].includes(command) && !args.length) {
    let state = await call.service(command === 'restart' ? 'stop' : command)
    if (command === 'restart' && !state.error) state = await call.service('start')
    if (state.error) { console.error(state.error.message); process.exitCode = 1; return }
    console.log(JSON.stringify(state, null, 2))
    return
  }
  if (command === 'mcp' && (!args.length || args.length === 1 && args[0] === '--sidebar')) {
    return serve(version, call, { sidebar: args[0] === '--sidebar' })
  }
  if (command === '--worker') return runWorker(home, version)
  if (command === 'config' && args.length === 2 && args[0] === 'dsh' && args[1] === '--patch') return config(home, 'dsh', true)
  if (command === 'config' && args.length <= 1) return config(home, args[0])
  if (command === 'studio') {
    const [page = 'studio', ...extra] = args.filter(option => option !== '--print-url')
    if (extra.length) { help(); process.exitCode = 2; return }
    validate('realvoice_open_workbench', { page })
    const link = await call('realvoice_open_workbench', { page }, AbortSignal.timeout(20_000))
    if (link.error) { console.error(link.error.message); process.exitCode = 1; return }
    if (args.includes('--print-url')) console.log(link.url)
    else await openBrowser(link.url)
  } else if (command === 'doctor') {
    const signal = AbortSignal.timeout(30_000)
    const status = await call('realvoice_status', {}, signal)
    const models = status.error ? undefined : await call('realvoice_models', {}, signal)
    console.log(JSON.stringify({ status, models }, null, 2))
    if (!status.sqlite || !status.ffmpeg || !status.ffprobe || models?.error) process.exitCode = 1
  } else {
    help()
    process.exitCode = 2
  }
}

const [command, ...args] = process.argv.slice(2)
try { await main(command, ...args) }
catch (error) {
  const bad = error.code === 'invalid-arguments' || error.code?.startsWith('ERR_PARSE_ARGS') || /Invalid target/.test(error.message)
  console.error(bad ? '参数无效，请运行 realvoice --help 查看用法。' :
    error.message === 'DSH private home' ? '请选择独立的共享资料库，避免将 DSH 私有数据交给其他客户端。' :
    'RealVoice 启动失败，请检查 Node.js 版本和 REALVOICE_HOME 目录。')
  process.exitCode = bad ? 2 : 1
}
