import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'noiseScale', label: 'Noise Scale (Granularity)', type: 'slider', min: 0.003, max: 0.02, step: 0.001, defaultValue: 0.008 },
  { key: 'hachureGrid', label: 'Hachure Spacing', type: 'slider', min: 4, max: 18, step: 1, defaultValue: 8 },
  { key: 'strokeLength', label: 'Stroke Length', type: 'slider', min: 3, max: 16, step: 1, defaultValue: 8 },
  { key: 'octaves', label: 'Octaves', type: 'slider', min: 2, max: 6, step: 1, defaultValue: 4 },
];

/**
 * Relief Hachure Shade — classic cartographic hachuring: short downhill strokes
 * whose length and darkness scale with slope steepness, so steep terrain reads
 * as dense dark hatching and flats stay open.
 */
// scheme-mode: semantic — bg = paper, hachure strokes from fg pool
export const reliefHachureShade: PatternGenerator = {
  name: 'relief-hachure-shade',
  displayName: 'Relief Hachure Shade',
  description: 'Slope-driven downhill hachure strokes shading terrain relief',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const noise = createNoise2D(rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const noiseScale = getParam(options, paramDefs, 'noiseScale');
    const grid = Math.max(3, Math.round(getParam(options, paramDefs, 'hachureGrid')));
    const strokeLength = getParam(options, paramDefs, 'strokeLength');
    const octaves = getParam(options, paramDefs, 'octaves');

    const offsetX = rand() * 1000;
    const offsetY = rand() * 1000;
    const colorBase = Math.floor(rand() * fgColors.length);

    const h = (x: number, y: number) => fbm(noise, (x + offsetX) * noiseScale, (y + offsetY) * noiseScale, octaves);

    ctx.lineCap = 'round';
    const cols = Math.ceil(width / grid) + 4;
    const rows = Math.ceil(height / grid) + 4;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * grid;
        const y = row * grid;
        if (x < -grid || x > width + grid || y < -grid || y > height + grid) continue;
        const dx = h(x + 1, y) - h(x - 1, y);
        const dy = h(x, y + 1) - h(x, y - 1);
        const slope = Math.sqrt(dx * dx + dy * dy);
        if (slope < 1e-4) continue;
        // Downhill direction = negative gradient.
        const ang = Math.atan2(-dy, -dx);
        const len = strokeLength * Math.min(1, slope * 18);
        const intensity = Math.min(1, slope * 16);
        ctx.strokeStyle = withAlpha(fgColors[colorBase % fgColors.length], 0.25 + intensity * 0.7);
        ctx.lineWidth = 0.6 + intensity * 1.4;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
        ctx.stroke();
      }
    }
  },
};
