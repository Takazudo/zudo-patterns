import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bandDivisions', label: 'Band Divisions', min: 3, max: 12, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'leafDensity', label: 'Leaf Density', min: 0.5, max: 2.2, step: 0.05, defaultValue: 1.1 },
  { type: 'slider', key: 'leafLength', label: 'Leaf Length', min: 0.4, max: 1.2, step: 0.05, defaultValue: 0.8 },
  { type: 'toggle', key: 'berries', label: 'Berries', defaultValue: 1, advanced: true },
  granularityParam(),
];

/**
 * Laurel wreath band — the victor's laurel garland of Roman triumph rendered
 * as a continuous horizontal band: paired olive/laurel leaves springing
 * alternately from a central stem, with optional clustered berries.
 */
// scheme-mode: semantic — bg + laurel garland from fg pool
export const laurelWreathBand: PatternGenerator = {
  name: 'laurel-wreath-band',
  displayName: 'Laurel Wreath Band',
  description: 'Continuous laurel garland of paired leaves on a stem with berry clusters',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandDivisions = getParam(options, paramDefs, 'bandDivisions');
    const leafDensity = getParam(options, paramDefs, 'leafDensity');
    const leafLength = getParam(options, paramDefs, 'leafLength');
    const berries = getParam(options, paramDefs, 'berries');

    const bandHeight = (Math.max(width, height) / bandDivisions) / granularity;
    const leafStep = (bandHeight * 0.5) / leafDensity;
    const rows = Math.ceil(height / bandHeight) + 4;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let row = -2; row < rows; row++) {
      const cy = row * bandHeight + bandHeight / 2;
      const sway = rand(); // unconditional
      if (cy < -bandHeight || cy > height + bandHeight) continue;

      const stemColor = fgColors[((row % fgColors.length) + fgColors.length) % fgColors.length];
      const leafColor = fgColors[((row + 2) % fgColors.length + fgColors.length) % fgColors.length];
      const berryColor = fgColors[((row + 4) % fgColors.length + fgColors.length) % fgColors.length];

      // central stem
      ctx.strokeStyle = withAlpha(stemColor, 0.85);
      ctx.lineWidth = Math.max(1, bandHeight * 0.04 / granularity);
      ctx.beginPath();
      ctx.moveTo(0, cy);
      ctx.lineTo(width, cy);
      ctx.stroke();

      const leafLen = bandHeight * 0.42 * leafLength;
      ctx.strokeStyle = leafColor;
      let x = -leafStep * 2;
      let up = sway < 0.5;
      let idx = 0;
      while (x < width + leafStep * 2) {
        const side = up ? -1 : 1;
        const angle = side * (Math.PI * 0.32);
        const tipX = x + Math.cos(angle) * leafLen * 1.4;
        const tipY = cy + Math.sin(angle) * leafLen;
        // leaf as a thin lens (two quad curves)
        ctx.beginPath();
        ctx.moveTo(x, cy);
        ctx.quadraticCurveTo(x + (tipX - x) * 0.5 - side * leafLen * 0.18, cy + side * leafLen * 0.18, tipX, tipY);
        ctx.quadraticCurveTo(x + (tipX - x) * 0.5 + side * leafLen * 0.18, cy + side * leafLen * 0.6, x, cy);
        ctx.stroke();

        if (berries === 1 && idx % 3 === 0) {
          ctx.fillStyle = berryColor;
          ctx.beginPath();
          ctx.arc(x, cy, Math.max(1, leafLen * 0.12), 0, Math.PI * 2);
          ctx.fill();
        }
        x += leafStep;
        up = !up;
        idx++;
      }
    }
  },
};
