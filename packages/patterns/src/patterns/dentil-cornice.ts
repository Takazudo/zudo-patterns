import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'courseDivisions', label: 'Course Divisions', min: 3, max: 12, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'toothGap', label: 'Tooth Gap', min: 0.2, max: 0.8, step: 0.05, defaultValue: 0.45 },
  { type: 'slider', key: 'toothHeight', label: 'Tooth Height', min: 0.3, max: 0.9, step: 0.05, defaultValue: 0.6 },
  { type: 'toggle', key: 'bevel', label: 'Beveled Faces', defaultValue: 1, advanced: true },
  granularityParam(),
];

/**
 * Dentil cornice — the row of small rectangular blocks (dentils, "little
 * teeth") projecting beneath a classical cornice. Stacked courses of evenly
 * spaced toothed blocks with bevel shading to read as relief.
 */
// scheme-mode: semantic — bg + dentil blocks from fg pool
export const dentilCornice: PatternGenerator = {
  name: 'dentil-cornice',
  displayName: 'Dentil Cornice',
  description: 'Rows of projecting rectangular dentil blocks under a classical cornice',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const courseDivisions = getParam(options, paramDefs, 'courseDivisions');
    const toothGap = getParam(options, paramDefs, 'toothGap');
    const toothHeight = getParam(options, paramDefs, 'toothHeight');
    const bevel = getParam(options, paramDefs, 'bevel');

    const courseH = (Math.max(width, height) / courseDivisions) / granularity;
    const toothW = courseH * (1 - toothGap * 0.5);
    const pitch = toothW * (1 + toothGap);
    const { ox, oy } = centeredGridOrigin(width, height, pitch);
    const rows = Math.ceil(height / courseH) + 4;
    const cols = Math.ceil(width / pitch) + 4;

    for (let row = -2; row < rows; row++) {
      const cyTop = row * courseH + oy;
      const phase = rand(); // unconditional
      if (cyTop < -courseH || cyTop > height + courseH) continue;

      const faceColor = fgColors[((row % fgColors.length) + fgColors.length) % fgColors.length];
      const railColor = fgColors[((row + 1) % fgColors.length + fgColors.length) % fgColors.length];

      // cornice rail line above the dentils
      ctx.fillStyle = withAlpha(railColor, 0.55);
      ctx.fillRect(0, cyTop, width, courseH * 0.12);

      const th = courseH * toothHeight;
      const blockTop = cyTop + courseH * 0.18;
      const offset = (phase - 0.5) * 0; // keep grid centered, phase reserved
      for (let col = -2; col < cols; col++) {
        const x = col * pitch + ox + offset;
        if (x < -pitch || x > width + pitch) continue;
        ctx.fillStyle = faceColor;
        ctx.fillRect(x, blockTop, toothW, th);
        if (bevel === 1) {
          ctx.fillStyle = withAlpha(lighten(faceColor, 0.35), 0.6);
          ctx.fillRect(x, blockTop, toothW, th * 0.18);
          ctx.fillStyle = withAlpha(darken(faceColor, 0.45), 0.55);
          ctx.fillRect(x + toothW * 0.82, blockTop, toothW * 0.18, th);
        }
      }
    }
  },
};
