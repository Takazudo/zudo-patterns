import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandHeight',
    label: 'Band Height',
    min: 24,
    max: 120,
    step: 2,
    defaultValue: 56,
  },
  {
    type: 'slider',
    key: 'strandWidth',
    label: 'Strand Width',
    min: 4,
    max: 22,
    step: 1,
    defaultValue: 10,
  },
  granularityParam(),
];

/**
 * Three-strand plait — horizontal braided bands where three strands cross
 * over and under in the classic hair-braid weave. Each band draws all three
 * strands, then redraws the crossing segments on top to fake the over-under.
 */
// scheme-mode: semantic — bg + strand colors from fg pool
export const plaitThreeStrand: PatternGenerator = {
  name: 'plait-three-strand',
  displayName: 'Three-Strand Plait',
  description: 'Horizontal three-strand braided bands with over-under weave',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandHeight = getParam(options, paramDefs, 'bandHeight') / granularity;
    const strandWidth = getParam(options, paramDefs, 'strandWidth') / granularity;

    const cellW = bandHeight * 0.8;
    const cols = Math.ceil(width / cellW) + 4;
    const rows = Math.ceil(height / bandHeight) + 4;

    ctx.lineCap = 'round';
    ctx.lineWidth = strandWidth;

    for (let row = -2; row < rows; row++) {
      const cy = row * bandHeight + bandHeight / 2;
      if (cy < -bandHeight || cy > height + bandHeight) {
        // still consume rand unconditionally for stability
        rand();
        continue;
      }
      const colorBase = Math.floor(rand() * fgColors.length);
      const amp = bandHeight * 0.28;

      // Three strands, each phase-shifted by 1/3 of the wave.
      for (let s = 0; s < 3; s++) {
        ctx.strokeStyle = fgColors[(colorBase + s) % fgColors.length];
        ctx.beginPath();
        for (let col = -2; col <= cols; col++) {
          const x = col * cellW;
          const phase = (col + s / 3) * Math.PI;
          const y = cy + Math.sin(phase) * amp;
          if (col === -2) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }

      // Redraw crossing segments on top to fake over-under weave.
      for (let col = -2; col <= cols; col++) {
        const overStrand = ((col % 3) + 3) % 3;
        ctx.strokeStyle = fgColors[(colorBase + overStrand) % fgColors.length];
        ctx.beginPath();
        const x0 = (col - 0.5) * cellW;
        const x1 = (col + 0.5) * cellW;
        const p0 = (col - 0.5 + overStrand / 3) * Math.PI;
        const p1 = (col + 0.5 + overStrand / 3) * Math.PI;
        ctx.moveTo(x0, cy + Math.sin(p0) * amp);
        ctx.lineTo(x1, cy + Math.sin(p1) * amp);
        ctx.stroke();
      }
    }
  },
};
