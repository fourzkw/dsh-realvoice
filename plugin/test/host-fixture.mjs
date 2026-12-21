import { registerWorkbench } from '../host/index.js'

// Route tests run fake engines and must not depend on the runner's current RAM.
// Keep the actual queue and policy in place, including for pressure scenarios.
export function registerTestWorkbench(ctx, config, reading = {}) {
  return registerWorkbench(ctx, config, async () => ({
    physicalMiB: 16384, commitMiB: 16384, reserveMiB: 4096, ...reading,
  }))
}
