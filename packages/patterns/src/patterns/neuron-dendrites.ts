import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'somaCount',
    label: 'Soma Count',
    type: 'slider',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 5,
  },
  {
    key: 'dendriteLayers',
    label: 'Dendrite Layers',
    type: 'slider',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

// scheme-mode: minimal-2
export const neuronDendrites: PatternGenerator = {
  name: 'neuron-dendrites',
  displayName: 'Neuron Dendrite Field',
  description: 'Golgi-stained neurons spreading dendritic arbors, dark cell bodies trailing fine branching processes that interweave into a tangled cortical thicket.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const somaCount = Math.max(1, Math.round(getParam(options, paramDefs, 'somaCount') / granularity));
    const maxDepth = Math.max(2, Math.round(getParam(options, paramDefs, 'dendriteLayers')));

    const dendColor = fgColors[0];
    const somaColor = darken(dendColor, 0.3);

    // Bound total processes
    const maxBranches = Math.max(30, Math.floor((width * height) / 60));
    let branchCount = 0;

    const drawDendrite = (
      x: number,
      y: number,
      angle: number,
      length: number,
      lineW: number,
      depth: number,
    ): void => {
      if (depth <= 0 || branchCount >= maxBranches || length < 0.8) return;
      branchCount++;

      const endX = x + Math.cos(angle) * length;
      const endY = y + Math.sin(angle) * length;

      ctx.lineWidth = Math.max(0.2, lineW);
      ctx.strokeStyle = dendColor;
      ctx.globalAlpha = 0.7 + 0.3 * (depth / maxDepth);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(endX, endY);
      ctx.stroke();

      // Two daughter branches with angular jitter
      const spreadAngle = Math.PI * 0.4;
      const j1 = rand() * spreadAngle - spreadAngle / 2;
      const j2 = rand() * spreadAngle - spreadAngle / 2;
      const childLength = length * (0.55 + rand() * 0.2);
      const childLineW = lineW * 0.6;

      drawDendrite(endX, endY, angle + spreadAngle * 0.6 + j1, childLength, childLineW, depth - 1);
      drawDendrite(endX, endY, angle - spreadAngle * 0.6 + j2, childLength, childLineW, depth - 1);
    };

    ctx.globalAlpha = 1;
    ctx.lineCap = 'round';

    const somaR = Math.max(2, Math.min(width, height) * 0.03 / granularity);
    const baseLength = Math.min(width, height) * 0.22 / granularity;
    const baseLineW = Math.max(1, somaR * 0.5);

    for (let i = 0; i < somaCount; i++) {
      const sx = rand() * width;
      const sy = rand() * height;
      const dendCount = Math.round(3 + rand() * 4); // 3-7 primary dendrites

      // Draw dendrites from soma
      for (let d = 0; d < dendCount; d++) {
        const angle = rand() * Math.PI * 2;
        drawDendrite(sx, sy, angle, baseLength, baseLineW, maxDepth);
      }

      // Draw soma (cell body) on top
      ctx.globalAlpha = 1;
      ctx.fillStyle = somaColor;
      ctx.beginPath();
      ctx.arc(sx, sy, somaR, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.globalAlpha = 1;
  },
};
