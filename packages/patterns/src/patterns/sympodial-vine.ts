import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'nodeCount',
    label: 'Node Count',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'zigzagWidth',
    label: 'Zigzag Width',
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

// scheme-mode: minimal-2
export const sympodialVine: PatternGenerator = {
  name: 'sympodial-vine',
  displayName: 'Sympodial Vine',
  description: 'A climbing vine that grows by its main shoot stepping aside at each node while a side bud takes over, zigzagging upward with pendant leaf pairs.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const nodeCount = Math.round(getParam(options, paramDefs, 'nodeCount'));
    const zigzagWidth = getParam(options, paramDefs, 'zigzagWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const fg1 = fgColors[0 % fgColors.length];
    const fg2 = fgColors[1 % fgColors.length];

    // Space between nodes (vertical)
    const nodeSpacing = Math.max(6, (height / nodeCount) / granularity);
    // Horizontal zigzag amplitude
    const xAmplitude = Math.max(4, zigzagWidth / granularity);

    // Number of vine columns
    const colSpacing = Math.max(20, xAmplitude * 4);
    const numCols = Math.ceil(width / colSpacing) + 2;

    ctx.lineCap = 'round';

    for (let col = -1; col < numCols; col++) {
      const baseX = col * colSpacing + colSpacing * 0.5;

      // Consume rand unconditionally for PRNG stability
      const phaseOffset = rand() * nodeSpacing;

      // Draw the sympodial vine from top to bottom
      const totalNodes = Math.ceil(height / nodeSpacing) + nodeCount + 2;
      let prevX = baseX;
      let prevY = -phaseOffset;

      for (let n = 0; n < totalNodes; n++) {
        const curY = prevY + nodeSpacing;
        // Sympodial: alternating left/right zigzag
        const curX = baseX + (n % 2 === 0 ? xAmplitude : -xAmplitude);

        // Draw stem segment
        ctx.strokeStyle = fg1;
        ctx.lineWidth = Math.max(0.8, nodeSpacing * 0.07);
        ctx.beginPath();
        ctx.moveTo(prevX, prevY);
        ctx.lineTo(curX, curY);
        ctx.stroke();

        // Draw leaf pair at node
        if (curY > -nodeSpacing && curY < height + nodeSpacing) {
          const leafLen = Math.max(3, nodeSpacing * 0.4);
          const leafAngle = n % 2 === 0 ? 40 : -40;
          ctx.strokeStyle = fg2;
          ctx.lineWidth = Math.max(0.5, nodeSpacing * 0.04);
          // Left leaf
          ctx.beginPath();
          ctx.moveTo(curX, curY);
          ctx.lineTo(
            curX + Math.cos(((leafAngle - 90) * Math.PI) / 180) * leafLen,
            curY + Math.sin(((leafAngle - 90) * Math.PI) / 180) * leafLen,
          );
          ctx.stroke();
          // Right leaf
          ctx.beginPath();
          ctx.moveTo(curX, curY);
          ctx.lineTo(
            curX + Math.cos(((-leafAngle - 90) * Math.PI) / 180) * leafLen,
            curY + Math.sin(((-leafAngle - 90) * Math.PI) / 180) * leafLen,
          );
          ctx.stroke();
        }

        prevX = curX;
        prevY = curY;
      }
    }
  },
};
