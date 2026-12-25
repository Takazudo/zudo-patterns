// Type shim for `?raw` imports of `.frag` (and `.glsl`) files.
//
// Vite resolves `import s from './foo.frag?raw'` to the file's text content.
// tsup handles the same via `loader: { '.frag': 'text', '.glsl': 'text' }`
// in this package's tsup.config.ts. TypeScript itself doesn't know about
// either — this declaration plugs that gap so generators source files
// typecheck without needing build-tool integration.
//
// Mirrors packages/sdk/src/glsl/glsl-raw.d.ts (same purpose,
// duplicated here so each package owns its own type surface).

declare module '*.frag?raw' {
  const source: string;
  export default source;
}

declare module '*.frag' {
  const source: string;
  export default source;
}

declare module '*.glsl?raw' {
  const source: string;
  export default source;
}

declare module '*.glsl' {
  const source: string;
  export default source;
}
