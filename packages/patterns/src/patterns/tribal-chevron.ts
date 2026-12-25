import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'bandHeight',
    label: 'Band Height',
    type: 'slider',
    min: 6,
    max: 28,
    step: 1,
    defaultValue: 14,
  },
  {
    key: 'apexCount',
    label: 'Apex Count',
    type: 'slider',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  {
    // Notch depth on the chevron edges as a fraction of band height.
    key: 'notchDepth',
    label: 'Notch Depth',
    type: 'slider',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.18,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Tribal chevron — bold horizontal chevron bands with notched (saw-tooth)
 * edges. Each band is a filled zigzag in a seeded palette color, with a thin
 * notched accent line riding the apex line for a carved, tribal feel.
 */
// scheme-mode: semantic — ground from bg, chevron bands from fg pool
export const tribalChevron: PatternGenerator = {
  name: 'tribal-chevron',
  displayName: 'Tribal Chevron',
  description: 'Bold tribal chevron bands with notched edges',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const band = Math.max(6, (Math.max(width, height) / getParam(options, paramDefs, 'bandHeight')) / granularity);
    const apexCount = Math.max(2, Math.round(getParam(options, paramDefs, 'apexCount')));
    const notchDepth = getParam(options, paramDefs, 'notchDepth');

    const pick = (i: number): string => fgColors[wrapIndex(i, fgColors.length)];

    const rows = Math.ceil(height / band) + 4;
    const segW = width / apexCount;
    const amp = band * 0.6;

    // Anchor row grid about the canvas center — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, band);

    for (let r = -2; r < rows; r++) {
      const y = r * band + oy;
      const colSel = Math.floor(rand() * fgColors.length);
      ctx.fillStyle = pick(colSel);

      // filled chevron band: top zigzag, bottom zigzag (shifted by band height)
      ctx.beginPath();
      ctx.moveTo(0, y + amp);
      for (let a = 0; a < apexCount; a++) {
        ctx.lineTo((a + 0.5) * segW, y);
        ctx.lineTo((a + 1) * segW, y + amp);
      }
      for (let a = apexCount - 1; a >= 0; a--) {
        ctx.lineTo((a + 1) * segW, y + amp + band);
        ctx.lineTo((a + 0.5) * segW, y + band);
        ctx.lineTo(a * segW, y + amp + band);
      }
      ctx.closePath();
      ctx.fill();

      // notched accent ticks along the apex line
      if (notchDepth > 0) {
        ctx.fillStyle = pick(colSel + 3);
        const nd = band * notchDepth;
        for (let a = 0; a < apexCount; a++) {
          const ax = (a + 0.5) * segW;
          ctx.beginPath();
          ctx.moveTo(ax - segW * 0.12, y + amp * 0.4);
          ctx.lineTo(ax, y + amp * 0.4 - nd);
          ctx.lineTo(ax + segW * 0.12, y + amp * 0.4);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};
