# zudo-patterns artwork

Use the tracked files in `dist/` directly. The website needs no renderer or font.
Inline `mark.svg` to inherit the viewer's text color. The two lockups are for
light and dark backgrounds respectively. The SVG favicon follows the system
theme, and the PNG fallbacks have a white background.

## Edit and render

Edit the paths in `source/`. Each quarter turn of the 16-unit mark has an
outer radius of 7 and an inner radius of 3. The edge drawing is rotated half
a turn for the opposite side of the card. `render.cjs` places the artwork
and rasterizes at triple resolution before reducing to the final size.

Run from the repository root with Node.js and npm (tested on Linux x64,
Node.js 24.22.3). Install the two renderer dependencies in a fresh directory
outside the workspace.

```sh
tools=$(mktemp -d)
npm install --prefix "$tools" --no-save --package-lock=false --workspaces=false @resvg/resvg-js@2.6.2 sharp@0.34.5
NODE_PATH="$tools/node_modules" node brand/render.cjs
git diff --exit-code -- brand/dist
```

The last command checks the tracked outputs. When intentionally changing
the design, review the differences and commit the updated exports.

The lowercase outlines in `source/wordmark.svg` were drawn from Jost
SemiBold 3.710 (weight 600) with opentype.js 1.3.4 using
`font.getPath('zudo-patterns', 0, 0, 62.336).toPathData(3)`.
See [the font copyright and SIL Open Font License](source/OFL.txt).
