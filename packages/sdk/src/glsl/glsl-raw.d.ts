// Type shim for `?raw` imports of `.glsl` files.
//
// Vite resolves `import s from './foo.glsl?raw'` to the file's text content.
// tsup (sub-task 1.5) handles the same via `loader: { '.glsl': 'text' }`.
// TypeScript itself doesn't know about either — this declaration plugs that
// gap so `lib/index.ts` typechecks without needing build-tool integration.

declare module '*.glsl?raw' {
  const source: string;
  export default source;
}

// Plain `import s from './foo.glsl'` (no `?raw`) is what tsup will see when
// the suffix is stripped at bundle time. Declare it too so the same source
// can typecheck under both tooling paths.
declare module '*.glsl' {
  const source: string;
  export default source;
}

// `.frag` twins of the above. This package's typecheck pulls generators
// SOURCE files into its program when `packages/patterns/dist` is absent
// (CI runs typecheck without building; `customConditions: ["development"]`
// then resolves the workspace import to src). The generators-side shim
// (packages/patterns/src/patterns/frag-raw.d.ts) is not in this project's
// include set, so the declarations must exist here too.
declare module '*.frag?raw' {
  const source: string;
  export default source;
}

declare module '*.frag' {
  const source: string;
  export default source;
}
