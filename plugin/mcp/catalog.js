import { customModelPattern } from '../host/model-catalog.js'
import { VoiceError } from '../host/voice-profile.js'

const asset = { assetId: { type: 'string', minLength: 1, maxLength: 100, description: '本库导入、合成或任务 outputs 返回的素材 ID。' } }
const tool = (name, description, properties = {}, required = []) => ({
  name: 'realvoice_' + name, description,
  inputSchema: { type: 'object', properties, required, additionalProperties: false },
})

export const engines = ['zipformer', 'qwen3-asr']
export const recordingEngines = [...engines, 'paraformer', 'nano', 'local-asr']
export const providers = ['piper', 'system', 'v5turbo', 'indextts']
// A static schema keeps discovery cheap, including before a library exists.
// The worker resolves each user ID against the current shared registry.
const model = (ids, description) => ({
  type: 'string', pattern: '^(?:' + ids.join('|') + ')$|' + customModelPattern.source,
  description: description + ids.join('、') + '，或 realvoice_models 中对应类型且 mcp=true 的 user- 模型 ID。',
})
const provider = model(providers, '本机语音合成。可选 ')
const id = { type: 'string', minLength: 1, maxLength: 100 }
const page = { offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 40 } }
const script = { type: 'string', minLength: 1, maxLength: 1200 }
const line = {
  type: 'object', additionalProperties: false, required: ['role', 'voiceId', 'text'],
  properties: { role: { type: 'string', minLength: 1, maxLength: 40 }, voiceId: id, text: script },
}
const speechTools = [
  tool('transcribe', '本机识别。传 assetId 快速识别最多 60 秒，按停顿估算时间戳。save=true 或传 recordingId 时提交整段转写，返回录音 ID 和任务状态，供工作台校对。默认 Zipformer。', {
    ...asset, recordingId: id, save: { type: 'boolean' },
    engine: model(recordingEngines, '快速识别使用 Zipformer 或 Qwen3-ASR。完整转写可选 '),
    startMs: { type: 'integer', minimum: 0 }, endMs: { type: 'integer', minimum: 1 },
  }),
  tool('transcript', '分页读取已保存的转写和版本号。仅按用户要求校对，使用 correct 并提供 segmentId、expectedRevision 和 text，原文保留。', {
    recordingId: id, ...page, action: { type: 'string', enum: ['read', 'correct'] },
    segmentId: id, expectedRevision: { type: 'integer', minimum: 1 }, text: { type: 'string', maxLength: 8000 },
  }, ['recordingId']),
  tool('synthesize', '本机合成，默认 Piper。传 text 或多角色 lines，台词共 1–1200 字。V5 Turbo 和 IndexTTS 需指定可用音色。background=true 后台合成，用 task 查询。', {
    text: script, lines: { type: 'array', minItems: 2, maxItems: 40, items: line },
    gapMs: { type: 'integer', minimum: 0, maximum: 3000, description: '多角色台词间隔，默认 360 毫秒。' },
    speed: { type: 'number', minimum: 0.5, maximum: 2 },
    provider, voiceId: id, background: { type: 'boolean' },
  }),
]

const source = {
  projectId: { ...id, description: '按保存的工程制作时传 projectId 和 revision，沿用工程的全部设置。' },
  revision: { type: 'integer', minimum: 1, description: '来自 library(kind=projects) 的最新修订号。' },
  sourceId: { type: 'string', description: '本库已导入的音频 ID。' },
  input: { type: 'string', enum: ['song', 'vocal'], description: '默认 song。已有独立人声用 vocal 跳过伴奏分离。' },
  requestId: { type: 'string', description: '可选 UUID。重发同一请求时复用此编号。' },
  separator: { type: 'string', enum: ['htdemucs', 'roformer'], description: '歌曲分离引擎。默认优先使用已配置的 RoFormer。' },
  splitHarmony: { type: 'boolean', description: '分离主唱与和声。完整歌曲在模型可用时默认开启，与按歌手提取互斥。' },
  singerId: { type: 'string', description: '按歌手提取时填原歌手独唱素材 ID，或含独唱段的源歌曲 ID。' },
  singerStartMs: { type: 'integer', description: '原歌手独唱段起点毫秒，至少留出 3 秒。' },
  duet: { type: 'boolean', description: '按歌手提取时启用双人叠唱增强。' },
  dereverb: { type: 'boolean', description: '去除演唱轨的原混响，保留处理前后的分轨。' },
}
const cover = {
  ...source,
  voiceId: { type: 'string', description: '传 singing 的 profileId 优先使用歌唱样本，没有时复用朗读样本。首次使用按需绑定引擎。传版本 ID 可固定版本。' },
  mode: { type: 'string', enum: ['preview', 'full'], description: '试听最多 30 秒，full 制作全曲。' },
  startMs: { type: 'integer', description: '仅试听，起点毫秒。' },
  endMs: { type: 'integer', description: '仅试听，终点毫秒。' },
  pitch: { type: 'integer', enum: [-12, 0, 12], description: '升降半音数，默认原调。' },
  natural: { type: 'boolean', description: '让转换后的人声跟随原演唱力度，默认开启。' },
  reverb: { type: 'integer', description: '演唱轨短混响强度 0–30，默认关闭。' },
  bedId: { type: 'string', description: '可选的独立伴奏素材 ID。' },
  offsetMs: { type: 'integer', description: '独立伴奏偏移毫秒，正值延后，范围 ±60000。' },
  vocalDb: { type: 'integer', description: '演唱轨增益 -36 至 12 dB。' },
  bedDb: { type: 'integer', description: '伴奏增益 -36 至 12 dB。' },
  harmonyDb: { type: 'integer', description: '和声增益 -36 至 12 dB。' },
  othersDb: { type: 'integer', description: '其余歌手增益 -36 至 12 dB。' },
  muteBed: { type: 'boolean', description: '混音时静音伴奏。' },
  muteHarmony: { type: 'boolean', description: '混音时静音已分离的和声。' },
  muteOthers: { type: 'boolean', description: '混音时静音其余歌手。' },
}

export const studioTools = [
  tool('separate', '分离伴奏、主唱与和声，可按歌手提取或去混响。提供 sourceId 及设置，或仅传工程 projectId 和 revision。返回异步任务 ID。', source),
  tool('cover', '按用户要求试听或制作翻唱。提供 sourceId、可用的 voiceId 及设置，或使用 projectId 和 revision 沿用已保存的工程。返回异步任务 ID。', cover, ['mode']),
]

export const tools = [
  tool('status', '查看版本、音频交换目录 workspace、依赖及制作任务占用情况。首次使用先调用。'),
  tool('open_workbench', '打开共享的本地 RealVoice 工作台。内嵌面板会给出侧栏按钮。若返回短时一次性 url，请直接交给本机浏览器，勿转发或写入项目。无内嵌浏览器可运行 realvoice studio。', {
    page: { type: 'string', enum: ['recordings', 'tts', 'studio', 'voices', 'singing', 'models', 'settings'] },
    projectId: { ...id, description: '定位到本库已有的歌曲工程。' },
    recordingId: { ...id, description: '定位到本库录音的回听与校对页。' },
  }),
  tool('library', '分页查看素材、歌曲工程、近期制作任务、录音和合成记录，不含会话附件、旧库和原始路径。', {
    kind: { type: 'string', enum: ['assets', 'projects', 'jobs', 'recordings', 'syntheses'] },
    ...page,
  }),
  tool('align', '为已导入的歌曲和独立伴奏估计时间差（毫秒），不修改作品。', {
    sourceId: { type: 'string' }, bedId: { type: 'string' },
  }, ['sourceId', 'bedId']),
  tool('models', '查看转写、合成、音频分析和翻唱模型与资源余量。idleMinutes 为 0 表示加载后常驻。查询不会加载模型。'),
  tool('model_retention', '仅按用户明确要求更改本库某个托管模型的空闲释放策略，三端共用。不会立即加载模型。', {
    model: { ...id, description: 'realvoice_models 中提供 idleMinutes 的模型 ID。' },
    idleMinutes: { type: 'integer', minimum: 0, maximum: 1440, description: '0 表示加载后常驻，1 到 1440 为释放前的空闲分钟数，默认 10。' },
  }, ['model', 'idleMinutes']),
  tool('voices', '列出朗读和可用的翻唱音色。profileId 关联同一音色，singing 的 preferred 标出首选版本。朗读默认查 Piper，可指定 provider。', {
    provider,
  }),
  tool('import', '传 workspace 文件名、录音 recordingId 或配音 synthesisId 导入制作素材。传原始素材 assetId 则创建或复用 16 kHz 校对副本，返回 recordingId，原件保持不变。只传一个来源。', {
    name: { type: 'string', minLength: 1, maxLength: 200 }, recordingId: id, synthesisId: id, ...asset,
  }),
  tool('analyze', '传 assetId 测电平及停顿。传 recordingId 分析录音，默认测量，scene 对齐对白和背景声，speakers 标注说话人，listen 按 query 提问本机已配置的原声模型。每次最多 60 秒。search 用 query 检索已保存的转写与分析。', {
    ...asset, recordingId: id, mode: { type: 'string', enum: ['levels', 'scene', 'speakers', 'listen', 'search'] },
    startMs: { type: 'integer', minimum: 0 }, endMs: { type: 'integer', minimum: 1 },
    query: { type: 'string', minLength: 1, maxLength: 500 },
    method: { type: 'string', enum: ['keyword', 'semantic', 'sound', 'clap', 'events'] },
    cursor: { type: 'integer', minimum: 0 },
  }),
  ...speechTools, ...studioTools,
  tool('task', '查询任务或按用户要求取消。默认 studio，转写用 kind=transcribe 和录音 ID，合成用 kind=synthesis 和配音 ID。取消转写还需提供原 requestId。', {
    id, kind: { type: 'string', enum: ['studio', 'transcribe', 'synthesis'] }, cancel: { type: 'boolean' }, requestId: id,
  }, ['id']),
  tool('export', '导出到 workspace，选择一个来源。assetId 可导 WAV 或混音 MP3，taskId 打包分轨 ZIP，recordingId 支持 WAV 和字幕 SRT/TXT/MD，synthesisId 导出配音 WAV。不覆盖原文件。', {
    ...asset, taskId: id, recordingId: id, synthesisId: id, format: { type: 'string', enum: ['wav', 'mp3', 'zip', 'srt', 'txt', 'md'] },
  }),
].map(spec => ({ ...spec, annotations: {
  readOnlyHint: /^realvoice_(status|models|voices|library|align|analyze)$/.test(spec.name),
  destructiveHint: ['realvoice_task', 'realvoice_transcribe', 'realvoice_transcript'].includes(spec.name), openWorldHint: false,
} }))

// Keep the advertised schema and runtime checks together. Only the dialogue
// array nests objects. Reject unknown fields at every level.
function valid(def, value) {
  if (def.type === 'array') return Array.isArray(value) && value.length >= def.minItems && value.length <= def.maxItems &&
    value.every(item => valid(def.items, item))
  if (def.type === 'object') return !!value && typeof value === 'object' && !Array.isArray(value) &&
    def.required.every(key => Object.hasOwn(value, key)) && Object.entries(value).every(([k, v]) =>
      Object.hasOwn(def.properties, k) && valid(def.properties[k], v))
  return (def.type === 'integer' ? Number.isSafeInteger(value)
    : def.type === 'number' ? Number.isFinite(value) : typeof value === def.type) &&
    (typeof value !== 'string' || value.length >= (def.minLength || 0) && value.length <= (def.maxLength || 4096)) &&
    (def.minimum == null || value >= def.minimum) && (def.maximum == null || value <= def.maximum) &&
    (!def.pattern || new RegExp(def.pattern).test(value)) && (!def.enum || def.enum.includes(value))
}

export function validate(name, args) {
  const schema = tools.find(t => t.name === name)?.inputSchema
  const alternatives = {
    realvoice_synthesize: ['text', 'lines'],
    realvoice_separate: ['sourceId', 'projectId'], realvoice_cover: ['sourceId', 'projectId'],
    realvoice_transcribe: ['assetId', 'recordingId'], realvoice_analyze: ['assetId', 'recordingId'],
    realvoice_import: ['name', 'recordingId', 'synthesisId', 'assetId'],
    realvoice_export: ['assetId', 'recordingId', 'synthesisId', 'taskId'],
  }
  if (!schema || !valid(schema, args) ||
      (name === 'realvoice_open_workbench' && args.recordingId && args.projectId) ||
      (alternatives[name] && alternatives[name].filter(key => Object.hasOwn(args, key)).length !== 1)) {
    throw new VoiceError('invalid-arguments', '工具或参数无效，请核对必填项、类型和取值范围。')
  }
}
