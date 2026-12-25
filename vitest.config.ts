import { defineConfig } from 'vitest/config';

const conditions = ['zudo-patterns-source', 'module', 'node', 'development|production'];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    include: ['packages/**/__tests__/**/*.test.ts', 'scripts/**/__tests__/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    clearMocks: false,
    testTimeout: 15000,
    hookTimeout: 15000,
  },
});
