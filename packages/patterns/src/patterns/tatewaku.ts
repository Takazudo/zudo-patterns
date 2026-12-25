import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 1,
    max: 6,
    step: 0.5,
    defaultValue: 2.5,
  },
  {
    // Bulge amplitude of the rising-steam undulation relative to column width.
    key: 'bulge',
    label: 'Steam Bulge',
    type: 'slider',
    min: 0.1,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.45,
    advanced: true,
  },
  // rng-choice: per-render color cycling offset into the fg pool.
  colorOffsetParam(),
];

/**
 * Tatewaku (rising steam) — vertical pairs of undulating wavy lines that bulge
 * out and pinch in, forming columns of rising-steam bands. Mirrored sine curves
 * define each column's left and right edges. Stroke-only undulating columns.
 */
// scheme-mode: semantic — bg fill + undulating steam-column strokes cycled from fg pool
export const tatewaku: PatternGenerator = {
  name: 'tatewaku',
  displayName: 'Tatewaku',
  description: 'Vertical columns of wavy lines that bulge out and pinch in, like rising steam',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bulge = getParam(options, paramDefs, 'bulge');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const colW = (Math.max(width, height) / 7) / granularity;
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.5, colW * 0.02);

    ctx.lineWidth = lw;
    ctx.lineCap = 'round';

    // Vertical wavelength of the undulation.
    const wave = colW * 2.4;
    const amp = colW * bulge;
    const cols = Math.ceil(width / colW) + 4;

    // Anchor column grid about the canvas center — see pattern-spec §"Granularity Root Point".
    const { ox } = centeredGridOrigin(width, height, colW);

    // Sample the wavy curve top-to-bottom with a fixed small step.
    const stepY = Math.max(2, height / 80);

    let idx = 0;
    for (let col = -2; col < cols; col++) {
      const baseX = col * colW + ox;

      if (baseX + colW + amp < 0 || baseX - amp > width) {
        idx++;
        continue;
      }

      // Each column edge is a vertical sine; the right edge of one column and
      // the left edge of the next are mirror-phased so columns pinch together.
      ctx.strokeStyle = fgColors[wrapIndex(idx + colorOffset, fgColors.length)];
      ctx.beginPath();
      let first = true;
      for (let y = -stepY; y <= height + stepY; y += stepY) {
        const x = baseX + Math.sin((y / wave) * Math.PI * 2) * amp;
        if (first) {
          ctx.moveTo(x, y);
          first = false;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();

      idx++;
    }
  },
};
