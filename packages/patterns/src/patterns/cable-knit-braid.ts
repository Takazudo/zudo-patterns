import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cableColumns',
    label: 'Cable Columns',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  {
    // Vertical pitch of one cable cross-over, as a fraction of column width.
    type: 'slider',
    key: 'twistPitch',
    label: 'Twist Pitch',
    min: 1,
    max: 5,
    step: 0.5,
    defaultValue: 2.5,
  },
  {
    type: 'slider',
    key: 'strandWidth',
    label: 'Strand Width',
    min: 0.15,
    max: 0.45,
    step: 0.02,
    defaultValue: 0.3,
  },
  granularityParam(),
];

/**
 * Cable knit — vertical columns of two interlocking strands that cross over one
 * another at a regular pitch, the signature aran-sweater cable. Each strand is a
 * smooth sine column; the crossing strand is drawn on top at the twist points.
 */
// scheme-mode: semantic — bg + two-strand cable columns from fg pool
export const cableKnitBraid: PatternGenerator = {
  name: 'cable-knit-braid',
  displayName: 'Cable Knit Braid',
  description: 'Interlocking two-strand vertical knit cables with regular twists',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cableColumns = Math.max(1, Math.round(getParam(options, paramDefs, 'cableColumns')));
    const twistPitch = getParam(options, paramDefs, 'twistPitch');
    const strandWidth = getParam(options, paramDefs, 'strandWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const colW = (width / cableColumns) / granularity;
    const pitch = colW * twistPitch;
    const sw = colW * strandWidth;

    const colorA = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const colorB = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    const cols = Math.ceil(width / colW) + 4;
    const stepY = Math.max(2, colW / 8);

    for (let c = -2; c < cols; c++) {
      const cx = c * colW + colW / 2;
      if (cx < -colW || cx > width + colW) continue;

      // Two strands swing left/right in opposite phase along the column.
      const amp = colW * 0.28;
      const drawStrand = (color: string, phase: number, front: boolean) => {
        ctx.fillStyle = color;
        for (let y = -pitch; y < height + pitch; y += stepY) {
          const t = (y / pitch) * Math.PI * 2 + phase;
          const sx = cx + Math.sin(t) * amp;
          // Front strand at the up-swing, drawn last so it reads "over".
          const isFront = Math.sin(t) > 0;
          if (isFront === front) {
            ctx.fillRect(sx - sw / 2, y, sw, stepY + 1);
          }
        }
      };

      drawStrand(colorA, 0, false);
      drawStrand(colorB, Math.PI, false);
      drawStrand(colorA, 0, true);
      drawStrand(colorB, Math.PI, true);
    }
  },
};
