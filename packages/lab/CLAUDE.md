# Pattern Lab

The normal way to draw a pattern: edit one file of the series, see it at once with many seeds, palettes and sizes, check it, then register it. The package is private and never goes to npm. Its viewer is published as a website, see `docs/viewer-site.md`. `README.md` has the commands.

## How it works

- `src/series.ts` holds the folder of the pattern series, `packages/patterns`. Nothing else in the lab may name it. `LAB_SERIES=<folder>` points a run at another series. The tests use the small one in `src/__tests__/fixtures/series`.
- The lab finds the series' data through the `./loaders`, `./families` and `./search-metadata` exports in its `package.json`. It reads the loaders file as text, so that file must keep one `"slug": () => import("./file.js")` per line.
- `src/load-pattern.ts` bundles ONE pattern file with esbuild against the SDK source and imports the result. No registration and no `dist/` build. For the page the SDK stays outside the bundle and comes from `/sdk/`, because the grid opens thousands of patterns.
- `src/render-pattern.ts` renders like an app does: give every control the seed's value with `getEffectiveParams`, then call `generate()` with a fresh random stream.
- `src/checks.ts` holds the checks and their limits, `src/extra-checks.ts` the slower ones behind `--mono`, `--wide`, `--small` and `--fuzz`. A `random-draws` warning means a control changes how many numbers are drawn, so everything drawn after that point jumps when the control moves. Fork a stream instead.
- The `colours` check draws 40 more seeds and fails when the canvas gets anything but hex, `rgb()`, `hsl()` or `transparent` with plain numbers. `undefined` comes from an index outside the palette: use `wrapIndex`. An alpha comes from `withAlpha`.
- `src/answers.ts` makes everything the page loads. `src/server.ts` sends it, `src/build-site.ts` writes it to files for the website. A new address goes into `answer()` and `addresses()`, with an extension, because a static host gets the content type from it.
- The website has no server behind it. `SITE_LABEL` in `workbench/site.ts` tells the page. Mark what needs a checkout with `data-lab-only`, and say no `pnpm` command outside of it.
- `src/server.ts` serves the page and adds the reload and the lab checks. Read-only, bound to this computer, and it refuses other host names. Pattern code never runs in the server or the build itself: `src/describe.ts` reads patterns in a worker thread with a time limit, and lab checks run in a child process.
- `workbench/` is the page: plain TypeScript bundled by esbuild on request, no framework. Pictures are drawn in `render-worker.ts`; `worker-client.ts` stops a picture after 5 seconds, on the website after 30, because that includes the download.
- The start page is `grid.ts`. Only the cells near the screen exist in the document, and `thumbnail-queue.ts` draws only those. Keep both true: there are about 3,000 patterns.
- Patterns draw in absolute pixels, so a thumbnail is drawn at one of the few `DRAWING_SIZES` in `grid-model.ts` and scaled by CSS. The largest equals the default of the pattern page. `kept-pictures.ts` limits finished pictures by memory. A change of the size or the width keeps the pattern at the top of the screen where it is (`Place`).
- `page-settings.ts` holds what the browser remembers about the page itself. `theme.ts` applies it before the first paint.
- The interface is neutral on purpose, so that only the patterns have colour. All colours are in `tokens.css`. Mark what is active with a stronger neutral, a bar and bold text, and keep a contrast of 4.5:1 for text and 3:1 for borders of controls and focus rings, in both themes.
- `gpu-renderer.ts` draws a pattern's shader, `gpu-inputs.ts` builds what the shader gets. The contract is `packages/sdk/src/glsl/UNIFORMS.md`. A `cyclic` pattern gets its colours in the order that `generate()` shuffles them into.

The command-line files run directly on Node's type stripping: relative imports end in `.ts`, no enums or parameter properties, and the SDK is imported as types only.

Checks use default settings, so a control that only acts together with another one fails. Give such a pattern defaults that let every control show.

Passing checks does not mean a pattern looks good. Look at the sheet.
