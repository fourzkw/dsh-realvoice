import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { localEnv } from './local-runtime.js'

const run = promisify(execFile)

// Only use an unambiguous device. Never guess the CUDA order across cards,
// or accept commands, selectors or memory readings from a media request.
export async function freeVram(root, signal) {
  const smi = process.platform === 'win32'
    ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'nvidia-smi.exe')
    : '/usr/bin/nvidia-smi'
  try {
    const { stdout } = await run(smi, ['--query-gpu=memory.free', '--format=csv,noheader,nounits'], {
      windowsHide: true, env: localEnv(root), signal, timeout: 2500, maxBuffer: 1024,
    })
    const value = stdout.trim()
    if (/^\d{1,7}$/.test(value)) return Number(value)
  } catch { signal.throwIfAborted() }
  return null
}

// On WDDM the CUDA process budget reported to llama.cpp can be much
// larger than physical free VRAM. Measure both in their own units.
export async function serverVram(files, signal) {
  try {
    const { stdout, stderr } = await run(files.server, ['--list-devices'], {
      cwd: files.root, windowsHide: true, env: localEnv(files.root), signal, timeout: 8000, maxBuffer: 16384,
    })
    const match = (stdout + '\n' + stderr).match(/^\s*CUDA0:.*\(\d+ MiB, (\d{1,7}) MiB free\)\s*$/m)
    if (match) return Number(match[1])
  } catch { signal.throwIfAborted() }
  return null
}

export function memoryPlan({ gemmaVramMiB: budget, gemmaReserveMiB: reserve }, free, cudaFree) {
  const cpu = reason => ({ mode: 'cpu', reason, free, target: 0 })
  if (!budget) return cpu('disabled')
  if (!Number.isSafeInteger(free) || free < 0) return cpu('unknown')
  if (free - reserve < 1024) return cpu('low')
  if (!Number.isSafeInteger(cudaFree) || cudaFree < 0) return cpu('unknown')
  const target = Math.min(budget, free - reserve, cudaFree - reserve)
  if (target < 1024) return cpu('low')
  // llama.cpp --fit-target specifies free memory left AFTER fitting the
  // language model. Leave room for CUDA allocations outside the fitter.
  return { mode: 'auto', free, target, margin: cudaFree - target + 384 }
}

export function memoryArgs(plan) {
  // The audio projector is allocated separately from the text model.
  const common = ['--no-mmproj-offload']
  return plan.mode === 'auto'
    ? [...common, '--device', 'CUDA0', '--fit', 'on', '--fit-target', String(plan.margin)]
    : [...common, '--device', 'none', '-ngl', '0', '--no-op-offload']
}
