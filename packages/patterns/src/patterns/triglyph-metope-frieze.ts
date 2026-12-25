import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha, darken } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'courseDivisions', label: 'Course Divisions', min: 2, max: 9, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'metopeWidth', label: 'Metope Width', min: 1, max: 3, step: 0.1, defaultValue: 1.6 },
  { type: 'slider', key: 'gluttae', label: 'Guttae per Triglyph', min: 0, max: 6, step: 1, defaultValue: 6 },
  { type: 'toggle', key: 'shaded', label: 'Channel Shading', defaultValue: 1, advanced: true },
  granularityParam(),
];

/**
 * Triglyph-and-metope — the Doric entablature frieze: vertical triglyph blocks
 * grooved with two full channels plus two half-channels, alternating with flat
 * metope panels, with guttae (peg drops) below each triglyph. Stacked courses.
 */
// scheme-mode: semantic — bg + triglyph/metope blocks from fg pool
export const triglyphMetopeFrieze: PatternGenerator = {
  name: 'triglyph-metope-frieze',
  displayName: 'Triglyph and Metope Frieze',
  description: 'Doric frieze of grooved triglyph blocks alternating with metope panels',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const courseDivisions = getParam(options, paramDefs, 'courseDivisions');
    const metopeWidth = getParam(options, paramDefs, 'metopeWidth');
    const guttae = Math.max(0, Math.round(getParam(options, paramDefs, 'gluttae')));
    const shaded = getParam(options, paramDefs, 'shaded');

    const courseH = (Math.max(width, height) / courseDivisions) / granularity;
    const triW = courseH * 0.6;
    const metopeW = triW * metopeWidth;
    const pitch = triW + metopeW;
    const { ox, oy } = centeredGridOrigin(width, height, pitch);
    const rows = Math.ceil(height / courseH) + 4;
    const cols = Math.ceil(width / pitch) + 4;

    for (let row = -2; row < rows; row++) {
      const yTop = row * courseH + oy;
      const swap = rand() < 0.5; // unconditional draw
      if (yTop < -courseH || yTop > height + courseH) continue;

      const triColor = fgColors[((row % fgColors.length) + fgColors.length) % fgColors.length];
      const metopeColor = fgColors[((row + 2) % fgColors.length + fgColors.length) % fgColors.length];
      const bandTop = yTop + courseH * 0.1;
      const bandH = courseH * 0.7;
      const startBead = swap ? pitch * 0.5 : 0;

      for (let col = -2; col < cols; col++) {
        const triX = col * pitch + ox + startBead;
        if (triX < -pitch * 2 || triX > width + pitch) continue;

        // metope panel to the left of this triglyph
        const metopeX = triX - metopeW;
        ctx.fillStyle = withAlpha(metopeColor, 0.4);
        ctx.fillRect(metopeX, bandTop, metopeW, bandH);

        // triglyph block
        ctx.fillStyle = triColor;
        ctx.fillRect(triX, bandTop, triW, bandH);

        // grooved channels — two full + two half-edge
        ctx.strokeStyle = withAlpha(darken(triColor, 0.55), shaded === 1 ? 0.75 : 0.4);
        ctx.lineWidth = Math.max(0.6, triW * 0.06);
        for (let g = 1; g <= 3; g++) {
          const gx = triX + (triW * g) / 4;
          ctx.beginPath();
          ctx.moveTo(gx, bandTop);
          ctx.lineTo(gx, bandTop + bandH);
          ctx.stroke();
        }

        // guttae drops below the triglyph
        if (guttae > 0) {
          ctx.fillStyle = withAlpha(triColor, 0.8);
          const gr = triW / (guttae * 2 + 1);
          for (let d = 0; d < guttae; d++) {
            const gx = triX + gr + d * gr * 2 + gr;
            ctx.beginPath();
            ctx.arc(gx, bandTop + bandH + gr, gr * 0.7, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
    }
  },
};
