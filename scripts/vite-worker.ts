// Keep lazy recovery and activation chunks from importing the worker entry point
// WebKit can re-run its setup on import, replacing the handler and losing the active profile
export const worker = {
  format: 'es',
  rolldownOptions: { experimental: { chunkOptimization: { avoidRedundantChunkLoads: false } } },
} as const
