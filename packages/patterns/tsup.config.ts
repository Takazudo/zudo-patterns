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
    entry: data,
    splitting: false,
    // scripts/build-declarations.mjs writes the declarations of all entries.
    dts: false,
  },
  {
    ...shared,
    // Both entries share one chunk per pattern. A bundler can then spread the
    // patterns over several files, because some hosts limit the size of a file.
    entry: { index: 'src/index.ts', loaders: 'src/loaders.ts' },
    splitting: true,
    dts: false,
    silent: true,
    esbuildOptions(options) {
      options.chunkNames = 'chunks/[name]-[hash]';
    },
  },
]);
