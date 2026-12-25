import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, darken, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'diamondRatio',
    label: 'Diamond Height Ratio',
    min: 0.8,
    max: 2.2,
    step: 0.1,
    defaultValue: 1.4,
  },
  {
    type: 'slider',
    key: 'groutWidth',
    label: 'Grout Width',
    min: 0,
    max: 6,
    step: 0.5,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'tintVariation',
    label: 'Tile Tint Variation',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.18,
  },
];

/**
 * Harlequin diamond tile floor — the diagonal lozenge tiling of classic
 * checkerboard ballroom floors. Diamonds alternate between two tile colours in
 * a two-tone harlequin lay; each diamond carries a small per-tile tint so the
 * glaze reads as hand-laid rather than flat, and grout shows through as the
 * background colour separating every lozenge.
 */
// scheme-mode: semantic — bg = grout, fgColors = diamond tile glazes
export const diamondHarlequinTile: PatternGenerator = {
  name: 'diamond-harlequin-tile',
  displayName: 'Harlequin Diamond Tile',
  description: 'Diagonal two-tone harlequin lozenge floor with grout lines and per-tile glaze tint',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const diamondRatio = getParam(options, paramDefs, 'diamondRatio');
    const groutWidth = getParam(options, paramDefs, 'groutWidth');
    const tintVariation = getParam(options, paramDefs, 'tintVariation');

    const halfW = Math.max(8, width / 8 / granularity);
    const halfH = halfW * diamondRatio;

    // Two harlequin tones — pick two distinct glazes from the shuffled pool.
    const toneA = fgColors[0];
    const toneB = fgColors[1 % fgColors.length];

    const cx = width / 2;
    const cy = height / 2;
    const cols = Math.ceil(width / halfW) + 4;
    const rows = Math.ceil(height / halfH) + 4;

    const inset = groutWidth / 2;

    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        // Diamond centres sit on a staggered diagonal lattice.
        if (((row + col) & 1) !== 0) continue;
        const dx = cx + col * halfW;
        const dy = cy + row * halfH;
        // unconditional rand() — per-tile glaze tint, keeps PRNG stable
        const tint = rand();
        if (
          dx < -halfW || dx > width + halfW ||
          dy < -halfH || dy > height + halfH
        ) {
          continue;
        }

        // Harlequin two-tone: alternate by the even/odd column index.
        const base = (col & 1) === 0 ? toneA : toneB;
        ctx.fillStyle = darken(base, (tint - 0.5) * tintVariation);

        ctx.beginPath();
        ctx.moveTo(dx, dy - halfH + inset);
        ctx.lineTo(dx + halfW - inset, dy);
        ctx.lineTo(dx, dy + halfH - inset);
        ctx.lineTo(dx - halfW + inset, dy);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
