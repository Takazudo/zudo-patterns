import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    setup: 'src/setup.ts',
    illustration: 'src/illustration.ts',
    'seed-grid': 'src/seed-grid.ts',
    'gpu-parity': 'src/gpu-parity.ts',
    glsl: 'src/glsl/index.ts',
  },
  format: ['esm'],
  target: 'es2022',
  dts: true,
  splitting: true,
  sourcemap: false,
  clean: true,
  loader: { '.glsl': 'text' },
});
