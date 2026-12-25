import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandHeight',
    label: 'Band Height',
    min: 20,
    max: 120,
    step: 2,
    defaultValue: 60,
  },
  {
    type: 'slider',
    key: 'strandWidth',
    label: 'Strand Width',
    min: 4,
    max: 30,
    step: 1,
    defaultValue: 12,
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
export const threeStrandPlait: PatternGenerator = {
  name: 'three-strand-plait',
  displayName: 'Three-Strand Plait',
  description: 'A continuous three-ribbon braid running in bands across the canvas, the strands crossing over and under in the steady rhythm of a plaited hair or leather cord.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandHeight = getParam(options, paramDefs, 'bandHeight') / granularity;
    const strandWidth = getParam(options, paramDefs, 'strandWidth') / granularity;

    // Three strand colors
    const c0 = fgColors[0 % fgColors.length];
    const c1 = fgColors[1 % fgColors.length];
    const c2 = fgColors[2 % fgColors.length];
    const strandColors = [c0, c1, c2];

    const pitch = bandHeight; // one complete weave cycle per band height
    const numBands = Math.ceil(height / bandHeight) + 2;

    // Draw each horizontal band
    for (let b = -1; b < numBands; b++) {
      const bandY = b * bandHeight;
      const centerY = bandY + bandHeight / 2;

      // Number of crossing cycles across the width
      const numCycles = Math.ceil(width / pitch) + 2;

      // For a 3-strand plait: strands interleave with period = pitch/3 per crossing
      // We draw back-to-front: under strands first, then over strands

      interface Segment {
        strandIdx: number;
        x1: number;
        y1: number;
        x2: number;
        y2: number;
        isOver: boolean;
      }
      const segments: Segment[] = [];

      for (let cyc = -2; cyc < numCycles; cyc++) {
        const cycleX = cyc * pitch;
        // Each cycle has 3 crossings at pitch/3 intervals
        for (let crossing = 0; crossing < 3; crossing++) {
          const crossX = cycleX + (crossing / 3) * pitch;

          // Three strands follow sine waves offset by 120deg
          for (let s = 0; s < 3; s++) {
            const phase = (s / 3) * Math.PI * 2;
            // Strand oscillates vertically within band
            const amp = bandHeight * 0.3;
            const x1 = crossX;
            const x2 = crossX + pitch / 3;
            const y1 = centerY + amp * Math.sin((x1 / pitch) * Math.PI * 2 + phase);
            const y2 = centerY + amp * Math.sin((x2 / pitch) * Math.PI * 2 + phase);
            // Over/under determined by crossing order: strand with highest y is under
            const yMid = centerY + amp * Math.sin(((x1 + x2) / 2 / pitch) * Math.PI * 2 + phase);
            const isOver = (crossing + s) % 2 === 0;
            segments.push({ strandIdx: s, x1, y1, x2, y2, isOver });
          }
        }
      }

      // Draw under strands
      const underSegs = segments.filter((seg) => !seg.isOver);
      const overSegs = segments.filter((seg) => seg.isOver);

      for (const seg of underSegs) {
        const col = strandColors[seg.strandIdx];
        ctx.beginPath();
        ctx.moveTo(seg.x1, seg.y1);
        ctx.lineTo(seg.x2, seg.y2);
        ctx.strokeStyle = col;
        ctx.lineWidth = strandWidth;
        ctx.lineCap = 'round';
        ctx.stroke();
      }
      // Draw over strands with gap first
      for (const seg of overSegs) {
        // gap
        ctx.beginPath();
        ctx.moveTo(seg.x1, seg.y1);
        ctx.lineTo(seg.x2, seg.y2);
        ctx.strokeStyle = fgColors[fgColors.length - 1]; // use bg-ish color for gap
        ctx.lineWidth = strandWidth + 4;
        ctx.lineCap = 'round';
        ctx.stroke();
      }
      for (const seg of overSegs) {
        const col = strandColors[seg.strandIdx];
        ctx.beginPath();
        ctx.moveTo(seg.x1, seg.y1);
        ctx.lineTo(seg.x2, seg.y2);
        ctx.strokeStyle = col;
        ctx.lineWidth = strandWidth;
        ctx.lineCap = 'round';
        ctx.stroke();
      }
    }
  },
};
