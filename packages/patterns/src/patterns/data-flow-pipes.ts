import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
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
  {
    type: 'slider',
    key: 'pipePitch',
    label: 'Pipe Pitch',
    min: 20,
    max: 80,
    step: 4,
    defaultValue: 40,
  },
  {
    type: 'slider',
    key: 'pipeCount',
    label: 'Pipe Count',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
];

// scheme-mode: minimal-2
export const dataFlowPipes: PatternGenerator = {
  name: 'data-flow-pipes',
  displayName: 'Data Flow Pipes',
  description: 'A schematic of data conduits, thick directed pipes carrying chevron flow markers between buffer blocks in the swim-lane diagram of a streaming architecture.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const pitch = getParam(options, paramDefs, 'pipePitch') * granularity;
    const pipeCount = Math.round(getParam(options, paramDefs, 'pipeCount'));
    const pipeColor = fgColors[0];
    const blockColor = fgColors[1 % fgColors.length];

    const pipeH = pitch * 0.4;
    const blockW = pitch * 0.8;
    const blockH = pipeH * 1.8;
    const chevronSpacing = pitch * 1.5;
    const chevronSize = pipeH * 0.4;

    for (let p = 0; p < pipeCount; p++) {
      // Consume rand unconditionally
      const yJitter = rand() * pitch * 0.1;
      const numBlocks = Math.round(rand() * 3) + 2;

      const laneY = (height / (pipeCount + 1)) * (p + 1) + yJitter;

      // Draw horizontal pipe
      ctx.strokeStyle = pipeColor;
      ctx.lineWidth = pipeH;
      ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.moveTo(0, laneY);
      ctx.lineTo(width, laneY);
      ctx.stroke();

      // Draw buffer blocks at evenly spaced intervals
      const blockSpacing = width / (numBlocks + 1);
      ctx.fillStyle = blockColor;
      ctx.strokeStyle = bg;
      ctx.lineWidth = Math.max(1, pipeH * 0.1);
      for (let b = 0; b < numBlocks; b++) {
        const bx = blockSpacing * (b + 1);
        const by = laneY - blockH / 2;
        const bw = blockW;
        const bh = blockH;
        const r = Math.max(2, bw * 0.1);
        ctx.beginPath();
        ctx.moveTo(bx - bw / 2 + r, by);
        ctx.lineTo(bx + bw / 2 - r, by);
        ctx.arcTo(bx + bw / 2, by, bx + bw / 2, by + r, r);
        ctx.lineTo(bx + bw / 2, by + bh - r);
        ctx.arcTo(bx + bw / 2, by + bh, bx + bw / 2 - r, by + bh, r);
        ctx.lineTo(bx - bw / 2 + r, by + bh);
        ctx.arcTo(bx - bw / 2, by + bh, bx - bw / 2, by + bh - r, r);
        ctx.lineTo(bx - bw / 2, by + r);
        ctx.arcTo(bx - bw / 2, by, bx - bw / 2 + r, by, r);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }

      // Draw chevron flow markers along pipe
      ctx.strokeStyle = bg;
      ctx.lineWidth = Math.max(1, chevronSize * 0.5);
      ctx.lineCap = 'round';
      for (let cx = chevronSpacing / 2; cx < width; cx += chevronSpacing) {
        ctx.beginPath();
        ctx.moveTo(cx - chevronSize, laneY - chevronSize * 0.7);
        ctx.lineTo(cx, laneY);
        ctx.lineTo(cx - chevronSize, laneY + chevronSize * 0.7);
        ctx.stroke();
      }
    }
  },
};
