// Pure descriptors shared by discovery, selection, memory admission and tools.
// These are incremental MiB estimates, not weight sizes or minimum RAM specs.
export const extensions = Object.freeze({
  zipformer: { name: 'Zipformer Small · 中文', kind: 'asr', framework: 'sherpa-onnx', ram: 384,
    description: '低内存中文听写，按停顿分段。', languages: ['auto', 'zh'] },
  'qwen3-asr': { name: 'Qwen3-ASR', kind: 'asr', framework: 'sherpa-onnx', ram: 2560,
    description: '多语言及中文方言，自动识别语种。', languages: ['auto'] },
  piper: { name: 'Piper', kind: 'tts', framework: 'sherpa-onnx', ram: 512,
    description: '轻量离线朗读，按已安装音色合成。' },
  indextts: { name: 'IndexTTS 2.5', kind: 'tts', framework: 'PyTorch', ram: 8192, cuda: 6144,
    description: '在音色库试听并启用已有的参考音色，用于单人或多角色配音。' },
  midasheng: { name: 'MiDashengLM 0.6B', kind: 'understanding', framework: 'MiDasheng llama.cpp', ram: 1536,
    description: '轻量原声描述，需要专用服务器和投影文件。' },
  lfm3: { name: 'LFM3-Audio-2B', kind: 'understanding', framework: 'llama.cpp', ram: 3072,
    summaryOnly: true, description: '本机原声问答，返回片段摘要，不自动复听。' },
})

export const extensionIds = Object.keys(extensions)
export const idsFor = kind => extensionIds.filter(id => extensions[id].kind === kind)
export const managedAudio = ['gemma', ...idsFor('understanding')]
export const managedIds = ['gemma', 'v5turbo', 'paraformer', 'nano', ...extensionIds]
export const sherpaAsr = idsFor('asr')
export const localSynthesis = idsFor('tts')

// Named instances share the worker protocol, not a reference-voice grant or
// a user selection. Microphone input still requires an explicit choice.
export const customModelPattern = /^user-[a-z0-9][a-z0-9_-]{0,47}$/
export const customModelId = id => typeof id === 'string' && customModelPattern.test(id)
export const namedRuntimes = [...sherpaAsr, 'piper']
