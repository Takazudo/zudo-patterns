import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    // Number of nested concentric arcs per scale fan.
    key: 'arcRings',
    label: 'Arc Rings',
    type: 'slider',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 3,
    step: 0.25,
    defaultValue: 1,
  },
  // rng-choice: per-render color cycling offset into the fg pool.
  colorOffsetParam(),
];

/**
 * Seigaiha (blue ocean wave) — rows of overlapping fish-scale fans, each fan a
 * stack of nested concentric semicircular arcs. Adjacent fans overlap by half a
 * width and successive rows interlock at half spacing, producing the classic
 * wave-scale tessellation. Stroke-only arcs.
 */
// scheme-mode: semantic — bg fill + concentric wave arcs cycled from fg pool
export const seigaiha: PatternGenerator = {
  name: 'seigaiha',
  displayName: 'Seigaiha',
  description: 'Blue-ocean-wave rows of overlapping concentric semicircular arc fans',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const arcRings = Math.round(getParam(options, paramDefs, 'arcRings'));
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const baseR = (Math.max(width, height) / 14) / granularity;
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.6, baseR * 0.04);

    ctx.lineWidth = lw;
    ctx.lineCap = 'round';

    // Horizontal spacing equals the fan radius (fans overlap by half).
    const stepX = baseR;
    // Vertical spacing: rows interlock so each row sits a fraction below.
    const stepY = baseR * 0.6;

    const cols = Math.ceil(width / stepX) + 4;
    const rows = Math.ceil(height / stepY) + 4;

    // Anchor base grid about the canvas center so granularity scales symmetrically.
    // stepX and stepY differ, so compute each axis offset independently.
    // Per-row half-step offset is added on top of the centered base ox.
    const { ox } = centeredGridOrigin(width, height, stepX);
    const { oy } = centeredGridOrigin(width, height, stepY);

    let idx = 0;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Offset every other row by half a step for the brick-like interlock.
        const cx = col * stepX + (row % 2 === 0 ? 0 : stepX / 2) + ox;
        const cy = row * stepY + oy;

        // Skip fully offscreen fans.
        if (cx < -baseR - stepX || cx > width + baseR + stepX ||
            cy < -baseR - stepY || cy > height + baseR + stepY) {
          idx++;
          continue;
        }

        // Draw the nested arcs from outer to inner; each ring a cycled color.
        for (let k = 0; k < arcRings; k++) {
          const r = baseR * (1 - k / arcRings);
          if (r < lw) break;
          ctx.strokeStyle = fgColors[wrapIndex(idx + k + colorOffset, fgColors.length)];
          ctx.beginPath();
          ctx.arc(cx, cy, r, Math.PI, Math.PI * 2);
          ctx.stroke();
        }
        idx++;
      }
    }
  },
};
