import { defineConfig, type Options } from 'tsup';

const data = {
  names: 'src/names.ts',
  families: 'src/families.ts',
  catalog: 'src/catalog.ts',
  'search-metadata': 'src/search-metadata.ts',
  oversample: 'src/oversample.ts',
  dates: 'src/dates.ts',
  'viewport-safety': 'src/viewport-safety.ts',
};

const shared: Options = {
  format: ['esm'],
  target: 'es2022',
  sourcemap: false,
  // Both builds write to dist, so the build script empties it once.
  clean: false,
  loader: { '.frag': 'text' },
};

export default defineConfig([
  {
    ...shared,
    entry: { index: 'src/index.ts', ...data },
    splitting: false,
    // One declaration pass for all entries, because it reads every pattern.
    // `pnpm typecheck` checks the types. Checking them here again takes several gigabytes.
    dts: { entry: { index: 'src/index.ts', loaders: 'src/loaders.ts', ...data }, compilerOptions: { noCheck: true } },
  },
  {
    ...shared,
    entry: { loaders: 'src/loaders.ts' },
    splitting: true,
    dts: false,
    silent: true,
    esbuildOptions(options) {
      options.chunkNames = 'chunks/[name]-[hash]';
    },
  },
]);
