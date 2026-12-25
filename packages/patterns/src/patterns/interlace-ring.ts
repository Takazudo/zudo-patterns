import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Ring Size (Granularity)' }),
  {
    key: 'strandWidth',
    label: 'Strand Width',
    type: 'slider',
    min: 0.06,
    max: 0.24,
    step: 0.01,
    defaultValue: 0.14,
  },
  {
    key: 'ringRatio',
    label: 'Ring Radius',
    type: 'slider',
    min: 0.4,
    max: 0.75,
    step: 0.02,
    defaultValue: 0.58,
  },
];

/**
 * Interlace Ring — woven over-under ring chainmail lattice. A staggered grid
 * of overlapping rings is rendered with a bg-gap halo so neighbouring rings
 * appear to pass over and under each other like riveted maille.
 */
// scheme-mode: semantic — bg + woven ring lattice from fg pool
export const interlaceRing: PatternGenerator = {
  name: 'interlace-ring',
  displayName: 'Interlace Ring',
  description: 'Interlocking rings that weave over and under one another like chainmail, forming a continuous metallic-looking mesh',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const strandFactor = getParam(options, paramDefs, 'strandWidth');
    const ringRatio = getParam(options, paramDefs, 'ringRatio');

    const cell = Math.max(8, (Math.max(width, height) / 7) / granularity);
    const radius = cell * ringRatio;
    const strandWidth = Math.max(1, cell * strandFactor);
    const haloWidth = strandWidth + Math.max(2, strandWidth * 0.7);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineCap = 'round';

    // Center the ring lattice so granularity scales symmetrically from the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Pre-pick a per-cell color and a phase so the over-under checker is stable.
    // Two passes: pass 0 = halo (bg gap), pass 1 = colored strand. Within a pass,
    // draw the "under" parity first then "over" parity so overlaps weave correctly.
    for (let pass = 0; pass < 2; pass++) {
      for (let parity = 0; parity < 2; parity++) {
        for (let row = -2; row < rows; row++) {
          for (let col = -2; col < cols; col++) {
            // stagger every other row
            const stagger = (row & 1) ? cell / 2 : 0;
            const cx = col * cell + cell / 2 + stagger + ox;
            const cy = row * cell + cell / 2 + oy;
            // unconditional rand draw on the first (pass,parity) sweep only would
            // desync; instead consume one draw every iteration for stability.
            const colorPick = Math.floor(rand() * fgColors.length);
            if (((row + col) & 1) !== parity) continue;
            if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

            ctx.beginPath();
            ctx.arc(cx, cy, radius, 0, Math.PI * 2);
            if (pass === 0) {
              ctx.strokeStyle = bg;
              ctx.lineWidth = haloWidth;
            } else {
              const color = fgColors[wrapIndex(colorPick, fgColors.length)];
              ctx.strokeStyle = parity === 0 ? color : darken(color, 0.25);
              ctx.lineWidth = strandWidth;
            }
            ctx.stroke();
          }
        }
      }
    }
  },
};
