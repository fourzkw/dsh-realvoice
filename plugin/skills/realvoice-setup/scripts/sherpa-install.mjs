import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'

export function createSherpaVenv(root, { platform = process.platform, env = process.env, spawn = spawnSync } = {}) {
  const create = (...flags) => spawn('uv', ['venv', '--python', '3.10', ...flags, 'sherpa'],
    { cwd: root, env, windowsHide: true, encoding: 'utf8' })
  let result = create()
  if (result.status === 0) return
  if (result.error?.code === 'ENOENT') throw new Error('找不到 uv，请先安装并检查 PATH。')

  // A broken WindowsApps alias or shim can stop uv before it tries managed Python.
  const brokenPython = /failed to (?:inspect|query) Python interpreter/i.test(result.stderr)
  const preference = env.UV_PYTHON_PREFERENCE || env.UV_MANAGED_PYTHON || env.UV_NO_MANAGED_PYTHON
  if (platform === 'win32' && brokenPython && !preference) {
    console.warn('uv 无法检查本机 Python，正在改用 uv 托管的 Python 3.10。')
    result = create('--managed-python')
  }
  if (result.status !== 0) {
    throw new Error(brokenPython
      ? '创建环境失败。请检查 PATH 中的 Python 和 uv 托管的 Python 3.10，可设置 UV_PYTHON_PREFERENCE=only-managed 后重试。'
      : 'uv 未能创建 Python 3.10 环境，请检查依赖、目录权限与网络。')
  }
}

export async function extractSherpaArchive(root, file, sha256, spawn = spawnSync) {
  const archive = await open(file, 'r')
  try {
    // Positional reads leave the same file descriptor at byte zero for tar's stdin.
    const hash = createHash('sha256')
    for await (const chunk of archive.createReadStream({ start: 0, autoClose: false })) hash.update(chunk)
    if (hash.digest('hex') !== sha256) throw new Error('发布包校验失败，未解压。请重新获取官方完整文件。')
    // GNU tar interprets the drive letter in -f E:/... as a remote host.
    const result = spawn('tar', ['-xjf', '-'], { cwd: root, windowsHide: true, stdio: [archive.fd, 'inherit', 'inherit'] })
    if (result.status !== 0) throw new Error('解压失败，请确认 tar 支持 bzip2 且模型目录可写。')
  } finally {
    await archive.close()
  }
}
