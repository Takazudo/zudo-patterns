import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, hexToRgb, rgbToHex } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of metaball charges. More balls = more merge complexity.
  {
    type: 'slider',
    key: 'ballCount',
    label: 'Ball Count',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 7,
  },
  // Iso-surface threshold — higher pinches the blobs tighter.
  {
    type: 'slider',
    key: 'threshold',
    label: 'Threshold',
    min: 0.6,
    max: 2.5,
    step: 0.05,
    defaultValue: 1,
  },
  // Field sampling cell size in px (before granularity).
  {
    type: 'slider',
    key: 'cell',
    label: 'Cell Size',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 4,
  },
  // B-type granularity — folds into ball radius (bigger blobs at higher).
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

/**
 * Metaball Blob Merge (static) — classic iso-surface metaballs.
 *
 * A scalar field is the sum of inverse-square charges from N moving ball
 * centers; cells where the field exceeds the threshold are filled, with field
 * strength mapped through the fg ramp so merging blobs glow brighter at their
 * cores. Sampled on a coarse cell grid (cells * ballCount bounded by canvas
 * area). Granularity scales ball radius.
 */
// scheme-mode: cyclic — blob fill from fg ramp over dark bg
export const metaballBlobMerge: PatternGenerator = {
  name: 'metaball-blob-merge',
  schemeMode: 'cyclic',
  displayName: 'Metaball Blob Merge',
  description: 'Gooey iso-surface metaballs merging into glowing organic blobs',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const ballCount = getParam(options, paramDefs, 'ballCount');
    const threshold = getParam(options, paramDefs, 'threshold');
    const cell = getParam(options, paramDefs, 'cell');
    const granularity = getParam(options, paramDefs, 'granularity');

    const minDim = Math.min(width, height);
    const baseR = minDim * 0.18 * granularity;

    // Place balls — unconditional rand() draws for x, y, radius.
    const balls: { x: number; y: number; r2: number }[] = [];
    for (let i = 0; i < ballCount; i++) {
      const x = rand() * width;
      const y = rand() * height;
      const r = baseR * (0.5 + rand() * 0.8);
      balls.push({ x, y, r2: r * r });
    }

    const ramp = fgColors.map((c) => hexToRgb(c));
    const rampLen = ramp.length;

    const cols = Math.ceil(width / cell) + 1;
    const rows = Math.ceil(height / cell) + 1;

    for (let row = 0; row < rows; row++) {
      const py = row * cell + cell * 0.5;
      for (let col = 0; col < cols; col++) {
        const px = col * cell + cell * 0.5;
        let field = 0;
        for (let b = 0; b < balls.length; b++) {
          const dx = px - balls[b].x;
          const dy = py - balls[b].y;
          const d2 = dx * dx + dy * dy + 1;
          field += balls[b].r2 / d2;
        }
        if (field < threshold) continue;
        // Map excess field strength to ramp index (cores brightest).
        const t = Math.min(1, (field - threshold) / (threshold * 2));
        const ft = t * (rampLen - 1);
        const i0 = Math.floor(ft);
        const i1 = Math.min(rampLen - 1, i0 + 1);
        const f = ft - i0;
        const a = ramp[i0];
        const b = ramp[i1];
        ctx.fillStyle = rgbToHex(
          a[0] + (b[0] - a[0]) * f,
          a[1] + (b[1] - a[1]) * f,
          a[2] + (b[2] - a[2]) * f,
        );
        ctx.fillRect(col * cell, row * cell, cell + 1, cell + 1);
      }
    }
  },
};
