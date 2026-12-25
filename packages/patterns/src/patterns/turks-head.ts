import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { darken, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bightCount',
    label: 'Bight Count',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'strandWidth',
    label: 'Strand Width',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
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

// scheme-mode: minimal-2
export const turksHead: PatternGenerator = {
  name: 'turks-head',
  displayName: "Turk's Head Bands",
  description: "Cylindrical sailor's turk's-head knots opened flat into repeating bands, a single cord weaving a closed lattice of diamond over-under interlacing.",
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bights = Math.round(getParam(options, paramDefs, 'bightCount'));
    const strandWidth = getParam(options, paramDefs, 'strandWidth') / granularity;

    const cordColor = fgColors[0 % fgColors.length];

    // Band height scales with granularity
    const bandHeight = Math.max(20, 80 / granularity);
    const numBands = Math.ceil(height / bandHeight) + 2;

    for (let b = -1; b < numBands; b++) {
      const bandY = b * bandHeight;
      const centerY = bandY + bandHeight / 2;
      const amp = bandHeight * 0.35;

      // Turk's head flattened: a single cord crossing bights times per lead
      // Leads = bights+1 typically; simplified: draw bights crossings per band width
      const period = width / bights;
      const numCrossings = bights * (Math.ceil(width / width) + 3);

      // Collect all strand passes (two interleaved sine waves forming the knot)
      interface Pass {
        x1: number; y1: number; x2: number; y2: number; isOver: boolean;
      }
      const passes: Pass[] = [];

      const totalWidth = width + period * 2;
      const steps = bights * 4 + 4;

      // Two interleaved passes making the knot
      for (let pass = 0; pass < 2; pass++) {
        const phaseOffset = (pass / 2) * Math.PI;
        for (let i = 0; i < steps; i++) {
          const t1 = i / steps;
          const t2 = (i + 1) / steps;
          const x1 = -period + t1 * totalWidth;
          const x2 = -period + t2 * totalWidth;
          const y1 = centerY + amp * Math.sin(t1 * Math.PI * 2 * bights + phaseOffset);
          const y2 = centerY + amp * Math.sin(t2 * Math.PI * 2 * bights + phaseOffset);
          // Alternate over/under per segment
          const isOver = (i + pass) % 2 === 0;
          passes.push({ x1, y1, x2, y2, isOver });
        }
      }

      // Draw under passes first
      for (const p of passes) {
        if (p.isOver) continue;
        ctx.beginPath();
        ctx.moveTo(p.x1, p.y1);
        ctx.lineTo(p.x2, p.y2);
        ctx.strokeStyle = cordColor;
        ctx.lineWidth = strandWidth;
        ctx.lineCap = 'round';
        ctx.stroke();
      }
      // Over passes with gap
      for (const p of passes) {
        if (!p.isOver) continue;
        ctx.beginPath();
        ctx.moveTo(p.x1, p.y1);
        ctx.lineTo(p.x2, p.y2);
        ctx.strokeStyle = bg;
        ctx.lineWidth = strandWidth + 4;
        ctx.lineCap = 'round';
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(p.x1, p.y1);
        ctx.lineTo(p.x2, p.y2);
        ctx.strokeStyle = cordColor;
        ctx.lineWidth = strandWidth;
        ctx.lineCap = 'round';
        ctx.stroke();
      }
    }
  },
};
