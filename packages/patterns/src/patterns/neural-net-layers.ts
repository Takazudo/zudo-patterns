import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { shuffleArray } from '@takazudo/zudo-patterns-sdk';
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
    key: 'nodesPerLayer',
    label: 'Nodes Per Layer',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'layerCount',
    label: 'Layer Count',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
];

// scheme-mode: semantic
export const neuralNetLayers: PatternGenerator = {
  name: 'neural-net-layers',
  displayName: 'Neural Net Layers',
  description: 'A feed-forward neural network drawn as columns of node circles fully wired to the next layer, the dense fan of connections of a machine-learning diagram.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const nodesPerLayer = Math.round(getParam(options, paramDefs, 'nodesPerLayer'));
    const layerCount = Math.round(getParam(options, paramDefs, 'layerCount'));

    const shuffled = shuffleArray(fgColors, rand);

    const nodeR = Math.max(3, (Math.min(width, height) / (nodesPerLayer * 2.5)) * granularity);
    const layerSpacingX = width / (layerCount + 1);
    const nodeSpacingY = height / (nodesPerLayer + 1);

    // Build node positions
    const layers: { x: number; y: number; color: string }[][] = [];
    for (let l = 0; l < layerCount; l++) {
      const layer: { x: number; y: number; color: string }[] = [];
      const x = layerSpacingX * (l + 1);
      const color = shuffled[l % shuffled.length];
      for (let n = 0; n < nodesPerLayer; n++) {
        layer.push({ x, y: nodeSpacingY * (n + 1), color });
      }
      layers.push(layer);
    }

    // Draw connections (edges) between adjacent layers
    ctx.strokeStyle = fgColors[0];
    ctx.lineWidth = Math.max(0.3, nodeR * 0.08);
    ctx.globalAlpha = 0.3;
    for (let l = 0; l < layers.length - 1; l++) {
      const layerA = layers[l];
      const layerB = layers[l + 1];
      for (const na of layerA) {
        for (const nb of layerB) {
          ctx.beginPath();
          ctx.moveTo(na.x, na.y);
          ctx.lineTo(nb.x, nb.y);
          ctx.stroke();
        }
      }
    }
    ctx.globalAlpha = 1;

    // Draw nodes
    for (const layer of layers) {
      for (const node of layer) {
        ctx.fillStyle = node.color;
        ctx.beginPath();
        ctx.arc(node.x, node.y, nodeR, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = bg;
        ctx.lineWidth = Math.max(0.5, nodeR * 0.15);
        ctx.stroke();
      }
    }
  },
};
