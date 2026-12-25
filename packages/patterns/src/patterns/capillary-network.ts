import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'rootCount',
    label: 'Root Count',
    type: 'slider',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 3,
  },
  {
    key: 'branchDepth',
    label: 'Branch Depth',
    type: 'slider',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

// scheme-mode: minimal-2
export const capillaryNetwork: PatternGenerator = {
  name: 'capillary-network',
  displayName: 'Capillary Network',
  description: 'A branching web of fine blood capillaries, vessels splitting and rejoining into a dense perfusion mesh threading pale tissue under the microscope.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const rootCount = Math.max(1, Math.round(getParam(options, paramDefs, 'rootCount')));
    const maxDepth = Math.max(2, Math.round(getParam(options, paramDefs, 'branchDepth') * granularity));

    const vesselColor = fgColors[0];
    ctx.strokeStyle = vesselColor;
    ctx.lineCap = 'round';

    // Bound total branches to canvas area
    const maxBranches = Math.max(20, Math.floor((width * height) / 80));
    let branchCount = 0;

    const drawBranch = (
      x: number,
      y: number,
      angle: number,
      length: number,
      lineW: number,
      depth: number,
    ): void => {
      if (depth <= 0 || branchCount >= maxBranches || length < 1) return;

      branchCount++;

      const endX = x + Math.cos(angle) * length;
      const endY = y + Math.sin(angle) * length;

      ctx.lineWidth = Math.max(0.3, lineW);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(endX, endY);
      ctx.stroke();

      // Branch angle spread
      const spread = Math.PI * 0.35;
      const jitter1 = rand() * spread - spread / 2;
      const jitter2 = rand() * spread - spread / 2;

      const newLength = length * (0.6 + rand() * 0.2);
      const newLineW = lineW * 0.65;

      // Two branches
      drawBranch(endX, endY, angle + spread * 0.5 + jitter1, newLength, newLineW, depth - 1);
      drawBranch(endX, endY, angle - spread * 0.5 + jitter2, newLength, newLineW, depth - 1);

      // Occasionally add an anastomosis (reconnecting) branch
      if (rand() > 0.7 && depth > 2) {
        const jitter3 = rand() * spread * 0.3 - spread * 0.15;
        drawBranch(endX, endY, angle + jitter3, newLength * 0.7, newLineW * 0.8, depth - 2);
      }
    };

    const baseLength = Math.min(width, height) * 0.35 / granularity;
    const baseLineW = Math.max(1.5, Math.min(width, height) * 0.025 / granularity);

    for (let i = 0; i < rootCount; i++) {
      // Unconditionally consume rand for position
      const rx = rand() * width;
      const ry = rand() * height;
      const angle = rand() * Math.PI * 2;
      drawBranch(rx, ry, angle, baseLength, baseLineW, maxDepth);
    }
  },
};
