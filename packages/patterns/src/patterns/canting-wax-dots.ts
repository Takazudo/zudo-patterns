import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Rosette Density',
    min: 4,
    max: 14,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'ringCount',
    label: 'Concentric Rings',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'dotsPerRing',
    label: 'Dots per Ring',
    min: 5,
    max: 14,
    step: 1,
    defaultValue: 8,
  },
  {
    // Random wax-bleed jitter of each dot — cecek dots are never perfectly placed.
    type: 'slider',
    key: 'waxJitter',
    label: 'Wax Bleed',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.14,
    advanced: true,
  },
];

/**
 * Canting Wax Dots — Indonesian batik tulis cecek (fine dotwork) drawn with the
 * canting wax-pen: rosettes of tiny resist dots arranged in concentric rings
 * around a center dot, each rosette offset to a diamond-packed grid. The
 * domain-specific touch is the per-dot "wax bleed" jitter and the soft halo that
 * mimics molten wax spreading on cotton before the dye bath.
 */
// scheme-mode: semantic — bg + cecek dot colors from fg pool
export const cantingWaxDots: PatternGenerator = {
  name: 'canting-wax-dots',
  displayName: 'Canting Wax Dots',
  description:
    'Indonesian batik tulis cecek dotwork: concentric rosettes of canting wax-pen resist dots with soft wax-bleed halos on a diamond-packed grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const ringCount = Math.round(getParam(options, paramDefs, 'ringCount'));
    const dotsPerRing = Math.round(getParam(options, paramDefs, 'dotsPerRing'));
    const waxJitter = getParam(options, paramDefs, 'waxJitter');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const dotRadius = Math.max(0.6, cell * 0.05);
    const ringGap = cell * 0.42 / ringCount;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Diamond packing: shift every other row by half a cell.
        const stagger = (row & 1) === 0 ? 0 : cell * 0.5;
        const cx = col * cell + ox + stagger;
        const cy = row * cell + oy;

        // Per-rosette color and rotation — consume rand() unconditionally.
        const colorPick = Math.floor(rand() * fgColors.length);
        const rosetteRot = rand() * Math.PI * 2;
        const jx = (rand() * 2 - 1) * waxJitter * cell;
        const jy = (rand() * 2 - 1) * waxJitter * cell;

        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const color = fgColors[colorPick % fgColors.length];

        // Center dot with wax-bleed halo.
        ctx.fillStyle = withAlpha(color, 0.18);
        ctx.beginPath();
        ctx.arc(cx + jx, cy + jy, dotRadius * 2.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(cx + jx, cy + jy, dotRadius * 1.3, 0, Math.PI * 2);
        ctx.fill();

        // Concentric rings of cecek dots.
        for (let ring = 1; ring <= ringCount; ring++) {
          const radius = ring * ringGap;
          const ringColor = fgColors[(colorPick + ring) % fgColors.length];
          ctx.fillStyle = ringColor;
          for (let d = 0; d < dotsPerRing; d++) {
            const a = rosetteRot + (d / dotsPerRing) * Math.PI * 2;
            const bx = (rand() * 2 - 1) * waxJitter * dotRadius;
            const by = (rand() * 2 - 1) * waxJitter * dotRadius;
            const dx = cx + jx + Math.cos(a) * radius + bx;
            const dy = cy + jy + Math.sin(a) * radius + by;
            ctx.beginPath();
            ctx.arc(dx, dy, dotRadius, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
    }
  },
};
