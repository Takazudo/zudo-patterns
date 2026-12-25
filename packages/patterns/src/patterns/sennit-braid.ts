import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'twistPitch',
    label: 'Twist Pitch',
    min: 10,
    max: 60,
    step: 2,
    defaultValue: 28,
  },
  {
    type: 'slider',
    key: 'strandWidth',
    label: 'Strand Width',
    min: 3,
    max: 20,
    step: 1,
    defaultValue: 8,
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
export const sennitBraid: PatternGenerator = {
  name: 'sennit-braid',
  displayName: 'Sennit Square Braid',
  description: 'A four-strand square sennit braid running in columns, paired cords folding over the core in a crisp herringbone twist down the length of each plait.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const twistPitch = getParam(options, paramDefs, 'twistPitch') / granularity;
    const strandWidth = getParam(options, paramDefs, 'strandWidth') / granularity;

    const gapW = strandWidth + 3;

    // Four strands in a column, each column occupies 4 * strandWidth wide
    const colWidth = strandWidth * 5;
    const numCols = Math.ceil(width / colWidth) + 4;

    const { ox } = centeredGridOrigin(width, height, colWidth);

    for (let ci = -2; ci < numCols; ci++) {
      const colX = ci * colWidth + colWidth / 2 + ox;
      if (colX < -colWidth || colX > width + colWidth) continue;

      // Four strands: left-outer (0), left-inner (1), right-inner (2), right-outer (3)
      // Colors from palette
      const colColors = [
        fgColors[wrapIndex(ci * 4 + 0, fgColors.length)],
        fgColors[wrapIndex(ci * 4 + 1, fgColors.length)],
        fgColors[wrapIndex(ci * 4 + 2, fgColors.length)],
        fgColors[wrapIndex(ci * 4 + 3, fgColors.length)],
      ];

      // Square sennit: each half-pitch, the outer left crosses over to the right side
      // and the outer right crosses over to the left side
      // Simplified: 4 sinusoidal strands with appropriate phase offsets
      // Strand positions oscillate between left and right side of column

      const numSteps = Math.ceil(height / (twistPitch / 8)) + 4;

      interface Strand {
        idx: number;
        x: number;
        y: number;
        over: boolean;
      }

      // Draw segments for each strand
      for (let strandIdx = 0; strandIdx < 4; strandIdx++) {
        const phase = (strandIdx / 4) * Math.PI * 2;
        const amp = strandWidth * 1.8;

        interface Seg { x1: number; y1: number; x2: number; y2: number; over: boolean }
        const under: Seg[] = [];
        const over: Seg[] = [];

        for (let si = 0; si < numSteps; si++) {
          const t1 = (si / numSteps) * (height + twistPitch) - twistPitch / 2;
          const t2 = ((si + 1) / numSteps) * (height + twistPitch) - twistPitch / 2;
          const x1 = colX + amp * Math.cos((t1 / twistPitch) * Math.PI * 2 + phase);
          const x2 = colX + amp * Math.cos((t2 / twistPitch) * Math.PI * 2 + phase);
          const y1 = t1;
          const y2 = t2;
          // Over when the strand is in the front half of its oscillation cycle
          const tMid = (t1 + t2) / 2;
          const cosVal = Math.cos((tMid / twistPitch) * Math.PI * 2 + phase + strandIdx * Math.PI / 2);
          const isOver = cosVal > 0;
          const seg = { x1, y1, x2, y2, over: isOver };
          if (isOver) over.push(seg);
          else under.push(seg);
        }

        ctx.lineCap = 'round';
        const color = colColors[strandIdx];

        for (const s of under) {
          ctx.beginPath();
          ctx.moveTo(s.x1, s.y1);
          ctx.lineTo(s.x2, s.y2);
          ctx.strokeStyle = color;
          ctx.lineWidth = strandWidth;
          ctx.stroke();
        }
        for (const s of over) {
          ctx.beginPath();
          ctx.moveTo(s.x1, s.y1);
          ctx.lineTo(s.x2, s.y2);
          ctx.strokeStyle = bg;
          ctx.lineWidth = gapW;
          ctx.stroke();
        }
        for (const s of over) {
          ctx.beginPath();
          ctx.moveTo(s.x1, s.y1);
          ctx.lineTo(s.x2, s.y2);
          ctx.strokeStyle = color;
          ctx.lineWidth = strandWidth;
          ctx.stroke();
        }
      }
    }
  },
};
