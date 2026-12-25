import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'rowSize',
    label: 'Ship Size (Granularity)',
    type: 'slider',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 7,
  },
  {
    key: 'hullCurve',
    label: 'Hull Curve',
    type: 'slider',
    min: 0.2,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.4,
  },
  colorOffsetParam(),
];

/**
 * Tampan ship-cloth — the Lampung (Sumatra) ceremonial weaving whose central
 * image is the ship of the dead carrying souls and ancestors. Horizontal bands
 * each hold a row of crescent hulls bristling with mast-pennants and rooftop
 * passenger pavilions, alternating direction band to band.
 */
// scheme-mode: semantic — bg fill + crescent-hull ship rows cycled from fg pool
export const tampanShip: PatternGenerator = {
  name: 'tampan-ship',
  displayName: 'Tampan Ship',
  description: 'Lampung tampan ship-cloth weaving — horizontal bands of crescent hulls bristling with mast-pennants and passenger pavilions, the ancestral ship of the dead.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const unit = Math.max(width, height) / getParam(options, paramDefs, 'rowSize');
    const curve = getParam(options, paramDefs, 'hullCurve');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => palette[wrapIndex(i + colorOffset, palette.length)];

    ctx.lineWidth = Math.max(0.8, unit * 0.05);
    ctx.lineCap = 'round';

    const rowH = unit * 1.15;
    const cols = Math.ceil(width / unit) + 2;
    const rows = Math.ceil(height / rowH) + 2;

    let idx = 0;
    for (let row = -1; row < rows; row++) {
      const flip = row % 2 === 1 ? -1 : 1; // alternate sailing direction
      const yBase = row * rowH + rowH * 0.7;
      for (let col = -1; col < cols; col++) {
        const x0 = col * unit;
        const x1 = x0 + unit;
        const xm = x0 + unit / 2;

        // Crescent hull.
        ctx.strokeStyle = pick(idx);
        ctx.fillStyle = pick(idx);
        ctx.beginPath();
        ctx.moveTo(x0, yBase);
        ctx.quadraticCurveTo(xm, yBase + unit * curve, x1, yBase);
        // upturned prow/stern tips
        ctx.lineTo(x1 + flip * unit * 0.08, yBase - unit * 0.12);
        ctx.lineTo(x1, yBase - unit * 0.04);
        ctx.lineTo(x0, yBase - unit * 0.04);
        ctx.lineTo(x0 - flip * unit * 0.08, yBase - unit * 0.12);
        ctx.closePath();
        ctx.fill();

        // Mast-pennants rising from the deck.
        ctx.strokeStyle = pick(idx + 1);
        for (let m = 0; m < 3; m++) {
          const mx = x0 + unit * (0.3 + m * 0.2);
          ctx.beginPath();
          ctx.moveTo(mx, yBase - unit * 0.04);
          ctx.lineTo(mx, yBase - unit * 0.45);
          ctx.stroke();
          // flag
          ctx.fillStyle = pick(idx + 2 + m);
          ctx.beginPath();
          ctx.moveTo(mx, yBase - unit * 0.45);
          ctx.lineTo(mx + flip * unit * 0.12, yBase - unit * 0.4);
          ctx.lineTo(mx, yBase - unit * 0.34);
          ctx.closePath();
          ctx.fill();
        }

        idx++;
      }
    }
  },
};
