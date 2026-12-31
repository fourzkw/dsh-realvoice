import { fail, uid, validId } from '../host/studio-assets.js'
import { coverChoices } from '../host/studio-voices.js'
import { isProfileId } from '../host/reference-voice.js'

export { studioTools } from './catalog.js'

function result({ id, project, mode, startMs, endMs, status, phase, progress, outputs, reused, error, revoked }) {
  return { id, projectId: project.id, revision: project.revision, mode, startMs, endMs,
    status, phase, progress, outputs, reused, error, revoked }
}

export function createMcpStudio(store, studio) {
  const call = { dataRoot: store.bootstrap, sessionId: '', agent: true }
  return {
    importAudio: ({ name, body }, signal) => studio.upload(call, { name, body }, signal),
    importSynthesis: (synthesis, signal) => studio.upload(call, { synthesis }, signal),
    audio: (id, signal, format) => studio.audio(call, id, signal, format),
    tracks: (id, signal) => studio.tracks(call, id, signal),
    align: (args, signal) => studio.align(call, args, signal),
    async checkProject(id, signal) {
      if (!validId(id) || !(await studio.state(call, signal)).projects.some(p => p.id === id)) {
        fail('project', '请指定本库已有的歌曲工程。', 404)
      }
    },
    async list(kind, signal) {
      const items = (await studio.state(call, signal))[kind]
      return kind === 'jobs' ? items.map(result) : items
    },
    async voices(signal) {
      signal?.throwIfAborted()
      return coverChoices(await studio.library())
    },
    async start({ mode, requestId = uid(), startMs, endMs, projectId, revision, ...draft }, signal) {
      if (mode !== 'preview' && (startMs !== undefined || endMs !== undefined)) fail('range', '仅试听支持指定起止时间。')
      const request = { mode, requestId, startMs, endMs }
      if (projectId !== undefined) {
        if (!validId(projectId) || !Number.isSafeInteger(revision) || revision < 1 || Object.keys(draft).length) {
          fail('project', '请提供工程 ID 和最新修订号，不能同时覆盖已保存的素材和制作参数。')
        }
        Object.assign(request, { projectId, revision })
      } else {
        if (revision !== undefined) fail('project', '仅已有工程支持指定修订号。')
        if (mode !== 'separate' && !validId(draft.voiceId) && !isProfileId(draft.voiceId)) fail('version', '请指定本库的翻唱音色。')
        request.draft = { ...draft, id: undefined, expectedRevision: 0 }
      }
      // Voice and revision checks run in the same transaction as Web.
      return result(await studio.start(call, request, signal))
    },
    async task(id, cancel, signal) {
      return result(await studio.task(call, id, cancel, signal))
    },
  }
}
