import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'hexSize',
    label: 'Hex Size Divisions',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.04,
    max: 0.35,
    step: 0.01,
    defaultValue: 0.14,
  },
  granularityParam(),
];

/**
 * Hexagonal Truchet arcs — arcs connect midpoints of alternating hex edges in
 * one of two rotations per cell, producing curved continuous paths on a hex grid.
 */
// scheme-mode: semantic — bg + arc colors from fg pool
export const truchetHexArc: PatternGenerator = {
  name: 'truchet-hex-arc',
  displayName: 'Truchet Hex Arc',
  description: 'Hexagonal Truchet tiles with arcs connecting edge midpoints',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const hexDiv = getParam(options, paramDefs, 'hexSize');
    const lineWidthFrac = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const r = Math.max(width, height) / hexDiv / granularity / 2;
    const hexW = Math.sqrt(3) * r;
    const hexH = 2 * r;
    const vStep = hexH * 0.75;

    ctx.lineWidth = Math.max(1, r * lineWidthFrac);
    ctx.lineCap = 'round';

    const cols = Math.ceil(width / hexW) + 4;
    const rows = Math.ceil(height / vStep) + 4;

    // Edge midpoints of a pointy-top hexagon, 6 edges.
    const edgeMid = (i: number): [number, number] => {
      const a0 = Math.PI / 6 + (i * Math.PI) / 3;
      const a1 = Math.PI / 6 + ((i + 1) * Math.PI) / 3;
      const v0x = r * Math.cos(a0);
      const v0y = r * Math.sin(a0);
      const v1x = r * Math.cos(a1);
      const v1y = r * Math.sin(a1);
      return [(v0x + v1x) / 2, (v0y + v1y) / 2];
    };

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * hexW + (row % 2 !== 0 ? hexW / 2 : 0);
        const cy = row * vStep;
        const rot = rand() < 0.5 ? 0 : 1;
        const color = fgColors[((row * 5 + col) % fgColors.length + fgColors.length) % fgColors.length];
        if (cx < -hexW || cx > width + hexW || cy < -hexH || cy > height + hexH) continue;

        ctx.strokeStyle = color;
        // Connect three pairs of opposite-ish edge midpoints with arcs.
        for (let p = 0; p < 3; p++) {
          const m0 = edgeMid((p * 2 + rot) % 6);
          const m1 = edgeMid((p * 2 + 1 + rot) % 6);
          ctx.beginPath();
          ctx.moveTo(cx + m0[0], cy + m0[1]);
          ctx.quadraticCurveTo(cx, cy, cx + m1[0], cy + m1[1]);
          ctx.stroke();
        }
      }
    }
  },
};
