import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cordSpacing',
    label: 'Cord Spacing',
    min: 8,
    max: 40,
    step: 1,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'strandWidth',
    label: 'Strand Width',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

// scheme-mode: indexed
export const plaitworkBands: PatternGenerator = {
  name: 'plaitwork-bands',
  displayName: 'Plaitwork Bands',
  description: 'Insular manuscript plaitwork — diagonal cords woven into broad horizontal ribbons, every strand passing alternately above and below at each diamond crossing.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cordSpacing = getParam(options, paramDefs, 'cordSpacing') / granularity;
    const strandWidth = getParam(options, paramDefs, 'strandWidth') / granularity;

    const gapW = strandWidth + 3;

    // Diagonal cord families: +45deg and -45deg
    // Period = cordSpacing, cords run diagonally
    const diagLen = Math.sqrt(width * width + height * height);
    // Far enough for the cord through the lower right corner, where x + y is largest.
    const reach = Math.ceil((width + height) / (Math.SQRT2 * cordSpacing)) + 2;

    interface DiagSegment {
      family: number; // 0 = top-left to bottom-right, 1 = top-right to bottom-left
      cordIdx: number;
      x1: number; y1: number; x2: number; y2: number;
      segIdx: number; // segment index along cord
    }

    const segments: DiagSegment[] = [];

    // Generate diagonal segments for both families
    for (let family = 0; family < 2; family++) {
      const sign = family === 0 ? 1 : -1;
      for (let ci = -reach; ci <= reach; ci++) {
        // Offset perpendicular to diagonal direction
        const perpX = -sign * ci * cordSpacing / Math.sqrt(2);
        const perpY = ci * cordSpacing / Math.sqrt(2);

        // Parameterize along the diagonal
        const numSegs = Math.ceil(diagLen / cordSpacing) + 4;
        for (let si = 0; si < numSegs; si++) {
          const t1 = (si / numSegs) * diagLen * 2 - diagLen;
          const t2 = ((si + 1) / numSegs) * diagLen * 2 - diagLen;
          const x1 = perpX + t1 / Math.sqrt(2);
          const y1 = perpY + sign * t1 / Math.sqrt(2);
          const x2 = perpX + t2 / Math.sqrt(2);
          const y2 = perpY + sign * t2 / Math.sqrt(2);
          // Skip if out of canvas
          if ((x1 < -strandWidth && x2 < -strandWidth) || (x1 > width + strandWidth && x2 > width + strandWidth)) continue;
          if ((y1 < -strandWidth && y2 < -strandWidth) || (y1 > height + strandWidth && y2 > height + strandWidth)) continue;
          segments.push({ family, cordIdx: wrapIndex(ci, fgColors.length), x1, y1, x2, y2, segIdx: si });
        }
      }
    }

    // Determine over/under at crossings: family 0 is over when segIdx is even
    const underSegs = segments.filter((s) => (s.family === 0 ? s.segIdx % 2 !== 0 : s.segIdx % 2 === 0));
    const overSegs = segments.filter((s) => (s.family === 0 ? s.segIdx % 2 === 0 : s.segIdx % 2 !== 0));

    function drawSeg(s: DiagSegment, isGap: boolean): void {
      ctx.beginPath();
      ctx.moveTo(s.x1, s.y1);
      ctx.lineTo(s.x2, s.y2);
      if (isGap) {
        ctx.strokeStyle = bg;
        ctx.lineWidth = gapW;
      } else {
        ctx.strokeStyle = fgColors[s.cordIdx];
        ctx.lineWidth = strandWidth;
      }
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    for (const s of underSegs) drawSeg(s, false);
    for (const s of overSegs) drawSeg(s, true);
    for (const s of overSegs) drawSeg(s, false);
  },
};
