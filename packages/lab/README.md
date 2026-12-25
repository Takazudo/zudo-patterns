# Pattern Lab

See, compare and check patterns from their source files. They do not have to be registered. Private to this repository.

| Command | What it does |
|---|---|
| `pnpm new <slug>` | Creates the source file of a new pattern. |
| `pnpm lab [<slug>...] [--port <n>]` | Opens the viewer on http://localhost:14370. |
| `pnpm sheet [<slug>...] [--compare <slug>] [--out <dir>]` | Writes `<slug>.png` with seeds, palettes, sizes, granularity steps and thumbnails. Default folder: `.pattern-lab/sheets/`. |
| `pnpm check [<slug>...] [options]` | Runs the checks. Exits with 1 when one fails. |

Without a slug, `sheet` and `check` take the patterns changed since the branch left `origin/main`, uncommitted files included.

## The viewer

The start page shows every registered pattern, drawn live, with search, filters for family, kind and "changed on this branch", and one seed and palette for the whole grid. A click opens the workbench with that pattern: seed, size, palette and control inputs, pins that survive a new seed, saved fixtures, A/B compare, source and checks. **CPU / GPU** shows the shader of an animated pattern next to `generate()`, or the compile error. The page reloads when a file changes.

## Extra checks

| Option | Finds |
|---|---|
| `--mono` | Colours that do not come from the palette. Also writes a picture to `.pattern-lab/mono/<slug>.png`. |
| `--wide` | Banners and tall frames that take longer than 1.5 seconds. |
| `--fuzz` | Crashes, slow pictures and changing pixels at odd sizes and slider ends. |
| `--calm` | Too little calm space for a title. |
| `--limit <ms>` | Changes the time limit of the normal speed check. |
| `--json` | Prints the results as JSON. |
