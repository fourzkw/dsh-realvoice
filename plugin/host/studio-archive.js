// A stored ZIP of immutable WAVs. Both passes are sequential and bounded:
// calculate the CRC while checking each digest, then stream the original bytes.
// Fixed filenames avoid exposing source titles, IDs or paths in the archive.
import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import { crc32 } from 'node:zlib'
import { asset, fail, transaction, verifyFile } from './studio-assets.js'
import { checkVoice } from './studio-voices.js'

const names = { mix: '混音', vocal: '转换人声', bed: '对齐伴奏', instrumental: '原伴奏',
  harmony: '和声', others: '其余人声', clean: '去混响', lead: '主唱', singer: '指定歌手', original: '原人声' }

function headers(name, size, crc, offset) {
  const path = Buffer.from(name + '.wav')
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50)
  local.writeUInt16LE(20, 4)
  local.writeUInt16LE(0x800, 6) // UTF-8
  local.writeUInt16LE(0x21, 12) // 1980-01-01
  local.writeUInt32LE(crc, 14)
  local.writeUInt32LE(size, 18)
  local.writeUInt32LE(size, 22)
  local.writeUInt16LE(path.length, 26)
  const directory = Buffer.alloc(46)
  directory.writeUInt32LE(0x02014b50)
  directory.writeUInt16LE(20, 4)
  local.copy(directory, 6, 4)
  directory.writeUInt32LE(offset, 42)
  return { prefix: Buffer.concat([local, path]), entry: Buffer.concat([directory, path]) }
}

export async function archive(scope, job, signal, head) {
  if (job.status !== 'done' || !job.outputs) fail('job', '请等待制作完成后再下载分轨。', 409)
  const records = transaction(scope.root, false, db => {
    const ids = new Set(Object.keys(names).map(k => job.outputs[k]).filter(Boolean))
    return Array.from(ids, id => asset(db, scope, id))
  })
  if (!records.length || records.some(r => !Object.hasOwn(names, r.kind) || r.mime !== 'audio/wav')) {
    fail('archive', '没有可打包的分轨。', 409)
  }
  if (records.reduce((n, r) => n + r.bytes + 256, 22) >= 0xffffffff) {
    fail('large', '分轨总计超过 4 GiB，请逐轨下载。', 413)
  }
  function check() {
    for (const row of records) if (row.voiceId) checkVoice(scope, row.voiceId)
  }
  check()
  const files = [], entries = []
  let offset = 0
  for (const row of records) {
    let crc = 0
    const file = await verifyFile(scope, row, signal, data => { crc = crc32(data, crc) })
    const { prefix, entry } = headers(String(files.length + 1).padStart(2, '0') + '-' + names[row.kind], row.bytes, crc, offset)
    files.push({ file, prefix })
    entries.push(entry)
    offset += prefix.length + row.bytes
  }
  await scope.verify(signal)
  check()
  const central = Buffer.concat(entries)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(central.length, 12)
  end.writeUInt32LE(offset, 16)
  async function* stream() {
    for (const { file, prefix } of files) {
      await scope.verify(signal)
      check()
      yield prefix
      yield* createReadStream(file, { signal })
    }
    yield central
    yield end
  }
  return { bytes: offset + central.length + end.length, name: job.project.title + '-v' + job.project.revision + '-分轨.zip',
    body: head ? null : Readable.toWeb(Readable.from(stream())) }
}
