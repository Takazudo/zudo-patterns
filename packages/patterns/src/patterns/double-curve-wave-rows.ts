import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Wave Size (Granularity)' }),
  colorOffsetParam(),
  {
    // Number of S-curve units (each an up-lobe + down-lobe) across the width.
    key: 'unitCount',
    label: 'Wave Units',
    type: 'slider',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 4,
    advanced: true,
  },
  {
    // Band thickness as a fraction of row spacing.
    key: 'bandWeight',
    label: 'Band Weight',
    type: 'slider',
    min: 0.2,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.5,
    advanced: true,
  },
];

const BASE_ROW = 26;

/**
 * Double-Curve Waves — rows of the ogee / double-curve (S-shaped) wave band
 * built from alternating concave/convex bezier lobes, the classic "double
 * curve" water motif. Adjacent rows mirror phase so curves interlock.
 */
// scheme-mode: semantic — bg from palette[0]; ogee bands from fg pool
export const doubleCurveWaveRows: PatternGenerator = {
  name: 'double-curve-wave-rows',
  displayName: 'Double Curve Wave Rows',
  description: 'Rows of ogee S-curve wave bands from alternating bezier lobes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const rowSpacing = Math.max(8, BASE_ROW * granularity);
    const unitCount = Math.max(2, Math.round(getParam(options, paramDefs, 'unitCount')));
    const bandWeight = getParam(options, paramDefs, 'bandWeight') * rowSpacing;
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const { oy } = centeredGridOrigin(width, height, rowSpacing);

    const rows = Math.ceil(height / rowSpacing) + 4;
    const unitW = width / unitCount;
    const halfW = unitW * 0.5;
    const amp = rowSpacing * 0.5;

    // Trace one double-curve centreline across the canvas at vertical offset y0.
    const traceCenterline = (y0: number, dir: number) => {
      ctx.moveTo(-unitW, y0);
      let up = dir > 0;
      for (let u = -1; u <= unitCount + 1; u++) {
        const xa = u * unitW;
        const xMid = xa + halfW;
        const xEnd = xa + unitW;
        const peakY = y0 + (up ? -amp : amp);
        // Each half-unit is a smooth bezier lobe; sign flips to form the S-curve.
        ctx.quadraticCurveTo(xMid, peakY, xEnd, y0);
        up = !up;
      }
    };

    for (let row = -2; row < rows; row++) {
      const baseY = row * rowSpacing + oy;
      const dir = (row & 1) ? -1 : 1;
      // rand() consumed once per row unconditionally.
      const hueJog = Math.floor(rand() * 2);
      ctx.fillStyle = fgColors[wrapIndex(row + colorOffset + hueJog, fgColors.length)];
      ctx.beginPath();
      traceCenterline(baseY, dir);
      // Return along a parallel offset centreline to give the band thickness.
      ctx.lineTo(width + unitW, baseY + bandWeight);
      // Walk back right→left at the lower edge.
      let up = dir > 0;
      // recompute parity to match forward pass end
      for (let u = unitCount + 1; u >= -1; u--) {
        const xa = u * unitW;
        const xMid = xa + halfW;
        const peakY = baseY + bandWeight + (up ? -amp : amp);
        ctx.quadraticCurveTo(xMid, peakY, xa, baseY + bandWeight);
        up = !up;
      }
      ctx.closePath();
      ctx.fill();
    }
  },
};
