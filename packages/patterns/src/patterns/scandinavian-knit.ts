import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'stitchSize',
    label: 'Stitch Size (Granularity)',
    type: 'slider',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 8,
  },
  {
    key: 'tileStitches',
    label: 'Motif Size',
    type: 'slider',
    min: 8,
    max: 16,
    step: 1,
    defaultValue: 12,
    // N×N stitch count per motif tile — the selburose quadrant map is generated
    // by consuming rand() per cell over N, so each integer re-seeds the whole
    // snowflake motif rather than scaling it. Structural. (pgen#2189)
    modulationProfile: 'structural',
  },
  // Exposed hidden params (pgen#2461): color pair rotation select and motif density/gridline sliders.
  colorOffsetParam(),
  // Motif stitch density: base threshold was hardcoded 0.35 (+ diagBias*0.4).
  // seedRandomize:false keeps the default stitch coverage unchanged.
  { key: 'motifDensity', label: 'Motif Density', type: 'slider', min: 0.1, max: 0.7, step: 0.05, defaultValue: 0.35, advanced: true },
  // Gridline thickness as fraction of stitch size; hidden below stitch < 3 (matches original).
  { key: 'gridlineThickness', label: 'Gridline Thickness', type: 'slider', min: 0, max: 0.2, step: 0.01, defaultValue: 0.08, advanced: true },
];

/**
 * Scandinavian knit — Nordic two-color fair-isle / selbu colorwork. An
 * 8-fold-mirrored selburose star is generated per tile from a seeded
 * quadrant stitch map, plus thin border bands, then rendered as a grid of
 * square knit stitches.
 */
// scheme-mode: semantic — bg ground + two-color stitches (ground + motif) from fg pool
export const scandinavianKnit: PatternGenerator = {
  name: 'scandinavian-knit',
  displayName: 'Scandinavian Knit',
  description:
    'A grid of two-color Nordic knit snowflakes, like the stitched motifs on a Scandinavian wool sweater',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const baseStitch = Math.max(width, height) / getParam(options, paramDefs, 'stitchSize') / 4;
    const stitch = Math.max(2, baseStitch);
    const N = getParam(options, paramDefs, 'tileStitches'); // tile is N x N stitches

    const pick = (i: number): string => fgColors[wrapIndex(i, fgColors.length)];
    // ground and motif derived by index OFFSET from a single base draw so they
    // never collapse onto the same hue (a 2-color scheme has one fg, where the
    // collision is unavoidable; the bg gridlines still separate the cells).
    // colorOffset is seedRandomized and shifts the base index for color variety.
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const baseIdx = (Math.floor(rand() * fgColors.length) + colorOffset) % fgColors.length;
    const groundCol = pick(baseIdx);
    const motifCol = pick(baseIdx + Math.max(1, Math.floor(fgColors.length / 2)));

    const motifDensity = getParam(options, paramDefs, 'motifDensity');

    // Build a seeded quadrant (half-size, rounded up), then mirror it 4-fold
    // for radial symmetry → the snowflake motif. Consume rand() per quadrant cell.
    const half = Math.ceil(N / 2);
    const quad: boolean[][] = [];
    for (let qy = 0; qy < half; qy++) {
      quad[qy] = [];
      for (let qx = 0; qx < half; qx++) {
        // bias toward diagonal arms (selburose-like): higher chance near the diagonal
        const diagBias = 1 - Math.abs(qx - qy) / half;
        const on = rand() < motifDensity + diagBias * 0.4;
        quad[qy][qx] = on;
      }
    }
    // mirror into full tile
    const tile: boolean[][] = [];
    for (let y = 0; y < N; y++) {
      tile[y] = [];
      for (let x = 0; x < N; x++) {
        const sx = x < half ? x : N - 1 - x;
        const sy = y < half ? y : N - 1 - y;
        const cx = Math.min(sx, half - 1);
        const cy = Math.min(sy, half - 1);
        let on = quad[cy][cx];
        // border band: outermost ring is always motif color
        if (x === 0 || y === 0 || x === N - 1 || y === N - 1) on = true;
        tile[y][x] = on;
      }
    }

    const tilePx = N * stitch;
    const tilesX = Math.ceil(width / tilePx) + 3;
    const tilesY = Math.ceil(height / tilePx) + 3;
    const { ox: tileOx, oy: tileOy } = centeredGridOrigin(width, height, tilePx);

    for (let ty = -1; ty < tilesY - 1; ty++) {
      for (let tx = -1; tx < tilesX - 1; tx++) {
        const ox = tx * tilePx + tileOx;
        const oy = ty * tilePx + tileOy;
        for (let y = 0; y < N; y++) {
          for (let x = 0; x < N; x++) {
            ctx.fillStyle = tile[y][x] ? motifCol : groundCol;
            const px = ox + x * stitch;
            const py = oy + y * stitch;
            // draw a stitch as a slightly inset rounded square for knit texture
            ctx.fillRect(px, py, stitch, stitch);
          }
        }
      }
    }

    // thin stitch gridlines (both axes) for the knit-stitch grid texture
    const gridlineThickness = getParam(options, paramDefs, 'gridlineThickness');
    ctx.strokeStyle = bg;
    ctx.lineWidth = Math.max(0.5, stitch * gridlineThickness);
    if (stitch >= 3) {
      for (let gx = 0; gx <= width; gx += stitch) {
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, height);
        ctx.stroke();
      }
      for (let gy = 0; gy <= height; gy += stitch) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(width, gy);
        ctx.stroke();
      }
    }
  },
};
