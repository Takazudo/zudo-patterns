import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
  // Spacing between the long parallel base lines in px (before granularity fold).
  { type: 'slider', key: 'spacing', label: 'Line Spacing', min: 16, max: 64, step: 2, defaultValue: 34 },
  // Tilt angle of the cross-hatches in radians — the Zöllner illusion driver.
  { type: 'slider', key: 'hatchTilt', label: 'Hatch Tilt', min: 0.1, max: 1.2, step: 0.05, defaultValue: 0.6 },
  // Length of each cross-hatch tick in px.
  { type: 'slider', key: 'hatchLen', label: 'Hatch Length', min: 6, max: 28, step: 1, defaultValue: 14 },
];

/**
 * Zöllner hatch tilt — long parallel lines crossed by short oblique hatches
 * whose direction alternates between adjacent lines. The parallel lines appear
 * to converge and diverge (the Zöllner illusion).
 */
// scheme-mode: minimal-2
export const zollnerHatchTilt: PatternGenerator = {
  name: 'zollner-hatch-tilt',
  displayName: 'Zöllner Hatch Tilt',
  description: 'Parallel lines with alternating oblique hatches that fake convergence',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = getParam(options, paramDefs, 'spacing') / granularity;
    const hatchTilt = getParam(options, paramDefs, 'hatchTilt');
    const hatchLen = getParam(options, paramDefs, 'hatchLen');

    const lineIdx = Math.floor(rand() * fgColors.length);
    const hatchIdx = (lineIdx + 1 + Math.floor(rand() * (fgColors.length - 1))) % fgColors.length;
    const lineCol = fgColors[lineIdx];
    const hatchCol = fgColors[hatchIdx];

    const rows = Math.ceil(height / spacing) + 4;
    const { oy } = centeredGridOrigin(width, height, spacing);

    const hatchStep = hatchLen * 1.6;
    let lineNo = 0;
    for (let row = -2; row < rows; row++) {
      const y = row * spacing + oy;
      if (y < -spacing || y > height + spacing) continue;
      // Long base line.
      ctx.strokeStyle = lineCol;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();

      // Cross hatches, tilt direction alternates per line.
      const dir = (lineNo & 1) === 0 ? 1 : -1;
      const dx = Math.cos(hatchTilt) * hatchLen * dir;
      const dy = Math.sin(hatchTilt) * hatchLen;
      ctx.strokeStyle = hatchCol;
      ctx.lineWidth = 1.5;
      for (let x = 0; x < width + hatchStep; x += hatchStep) {
        ctx.beginPath();
        ctx.moveTo(x - dx / 2, y - dy / 2);
        ctx.lineTo(x + dx / 2, y + dy / 2);
        ctx.stroke();
      }
      lineNo++;
    }
  },
};
