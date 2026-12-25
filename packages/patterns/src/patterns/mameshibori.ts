import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Dot Density',
    min: 5,
    max: 22,
    step: 1,
    defaultValue: 11,
  },
  {
    // Radius of each bean dot relative to the cell.
    key: 'dotScale',
    label: 'Dot Size',
    type: 'slider',
    min: 0.2,
    max: 0.46,
    step: 0.01,
    defaultValue: 0.34,
  },
  {
    // Width of the soft dye halo ringing each dot — the bleed of hand-dyeing
    // that softens mameshibori dots versus a crisp printed polka.
    key: 'haloWidth',
    label: 'Dye Halo',
    type: 'slider',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.16,
  },
  {
    // Per-seed wobble of each dot off its lattice point — the irregular
    // hand-pinched placement of tie-dyed bean dots.
    key: 'jitter',
    label: 'Hand Jitter',
    type: 'slider',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.14,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Mameshibori ("bean dot" shibori) — the classic tenugui motif of small
 * round dots laid on a half-drop staggered grid, each dot softened by a
 * faint dye halo and nudged off its lattice point so the field reads as
 * hand tie-dyed rather than mechanically printed.
 */
// scheme-mode: semantic — bg + bean dots and halos from fg pool
export const mameshibori: PatternGenerator = {
  name: 'mameshibori',
  displayName: 'Mameshibori Bean Dots',
  description:
    'Half-drop staggered field of soft bean-shaped shibori dots haloed by faint dye bleed and hand-jittered off the lattice, evoking dyed tenugui cloth',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const dotScale = getParam(options, paramDefs, 'dotScale');
    const haloWidth = getParam(options, paramDefs, 'haloWidth');
    const jitter = getParam(options, paramDefs, 'jitter');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const radius = cell * dotScale;
    const haloR = radius * (1 + haloWidth);

    for (let row = -2; row < rows; row++) {
      // Half-drop stagger: every other row shifts by half a cell.
      const stagger = (row & 1) === 0 ? 0 : cell / 2;
      for (let col = -2; col < cols; col++) {
        const baseX = col * cell + ox + cell / 2 + stagger;
        const baseY = row * cell + oy + cell / 2;

        // Consume rand draws unconditionally for PRNG stability.
        const jx = (rand() * 2 - 1) * jitter * cell;
        const jy = (rand() * 2 - 1) * jitter * cell;
        const colorRoll = rand();

        const cx = baseX + jx;
        const cy = baseY + jy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const color = fgColors[Math.floor(colorRoll * fgColors.length) % fgColors.length];

        // Soft dye halo first (under the solid dot), then the bean core.
        if (haloWidth > 0) {
          ctx.fillStyle = withAlpha(color, 0.3);
          ctx.beginPath();
          ctx.arc(cx, cy, haloR, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
