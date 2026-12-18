// DSH's public services expose async snapshot streams. Some implementations
// also provide a callback subscription. Both must release on plugin unload.
export function observeSpeech(service, invalidate) {
  if (typeof service?.subscribe === 'function') return service.subscribe(invalidate)
  if (typeof service?.follow !== 'function') return () => {}
  const controller = new AbortController()
  const { signal } = controller
  void (async () => {
    try {
      for await (const state of service.follow(signal)) {
        if (signal.aborted) break
        invalidate(state)
      }
    } catch {
      // A remounted provider closes its stream. Cordis attaches the new
      // instance and its initial snapshot in a fresh effect.
    }
  })()
  return () => controller.abort()
}
