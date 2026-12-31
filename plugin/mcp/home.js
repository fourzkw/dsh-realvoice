import { readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const entry = fileURLToPath(new URL('cli.mjs', import.meta.url))
export const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
export const homeFile = path.join(homedir(), '.realvoice', 'home.json')

function canonical(folder) {
  try { return realpathSync.native(folder) }
  catch { return path.resolve(folder) }
}

export function resolveHome(explicit, hostRoot) {
  let home = explicit || process.env.REALVOICE_HOME
  if (!home) {
    try {
      home = JSON.parse(readFileSync(homeFile, 'utf8')).home
      if (!home) throw Error('Invalid RealVoice home')
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      home = process.platform === 'win32' && process.env.LOCALAPPDATA
        ? path.join(process.env.LOCALAPPDATA, 'RealVoice', 'mcp')
        : path.join(homedir(), '.realvoice', 'mcp')
    }
  }
  if (typeof home !== 'string' || !path.isAbsolute(home) || /[\0\r\n]/.test(home) ||
      path.resolve(home) === path.parse(home).root) throw Error('Invalid RealVoice home')
  const result = path.resolve(home)
  const folders = [path.join(homedir(), '.dsh', 'audio-workbench'), hostRoot]
  if (process.env.DSH_HOME) folders.push(path.join(process.env.DSH_HOME, 'audio-workbench'))
  const resolved = canonical(result)
  if (folders.some(dir => dir && path.relative(canonical(dir), resolved) === '')) throw Error('DSH private home')
  return result
}

// DSH Desktop can itself run inside Electron. Never try to launch a second
// desktop application as the Node worker.
export function connection(home, node) {
  const native = /^node(?:\.exe)?$/i.test(path.basename(process.execPath))
  const command = node || (native ? process.execPath : process.platform === 'win32' ? 'node.exe' : 'node')
  return { transport: 'stdio', command, args: [entry, 'mcp'], env: { REALVOICE_HOME: home } }
}
