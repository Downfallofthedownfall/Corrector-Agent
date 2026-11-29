import { defineConfig } from 'vitest/config'

// Workspace packages expose their TypeScript sources under this condition,
// so tests never depend on a prior build.
const conditions = ['@corrector/source', 'module', 'node', 'development|production']

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions, externalConditions: ['@corrector/source'] } },
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'],
    environment: 'node',
    testTimeout: 20_000,
  },
})
