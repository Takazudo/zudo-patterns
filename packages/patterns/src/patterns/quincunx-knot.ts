import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Tile Size (Granularity)' }),
  {
    key: 'strandWidth',
    label: 'Strand Width',
    type: 'slider',
    min: 0.06,
    max: 0.22,
    step: 0.01,
    defaultValue: 0.12,
  },
  {
    key: 'nodeRatio',
    label: 'Corner Node Size',
    type: 'slider',
    min: 0.15,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.26,
  },
];

/**
 * Quincunx Knot — small four-cornered-plus-center knot tiles. Each tile links
 * four corner ring-nodes to a central node with woven over-under strands, the
 * classic quincunx (five-spot) knot arrangement.
 */
// scheme-mode: semantic — bg + quincunx knot strands/nodes from fg pool
export const quincunxKnot: PatternGenerator = {
  name: 'quincunx-knot',
  displayName: 'Quincunx Knot',
  description: 'Small four-cornered-plus-center woven knot tiles',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const strandFactor = getParam(options, paramDefs, 'strandWidth');
    const nodeRatio = getParam(options, paramDefs, 'nodeRatio');

    const tile = Math.max(10, (Math.max(width, height) / 7) / granularity);
    const strandWidth = Math.max(1, tile * strandFactor);
    const haloWidth = strandWidth + Math.max(2, strandWidth * 0.8);
    const nodeR = tile * nodeRatio * 0.5;

    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, tile);

    ctx.lineCap = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x0 = col * tile + ox;
        const y0 = row * tile + oy;
        const cx = x0 + tile / 2;
        const cy = y0 + tile / 2;
        const colorIdx = Math.floor(rand() * fgColors.length);
        if (cx < -tile || cx > width + tile || cy < -tile || cy > height + tile) continue;

        const color = fgColors[wrapIndex(colorIdx, fgColors.length)];
        const accent = darken(color, 0.3);

        // four corners (shared with neighbours) + centre
        const corners: [number, number][] = [
          [x0, y0],
          [x0 + tile, y0],
          [x0 + tile, y0 + tile],
          [x0, y0 + tile],
        ];

        // diagonal strands from each corner to centre — pass 0 halo, pass 1 color
        for (let pass = 0; pass < 2; pass++) {
          for (let i = 0; i < 4; i++) {
            ctx.beginPath();
            ctx.moveTo(corners[i][0], corners[i][1]);
            ctx.lineTo(cx, cy);
            if (pass === 0) {
              ctx.strokeStyle = bg;
              ctx.lineWidth = haloWidth;
            } else {
              ctx.strokeStyle = i % 2 === 0 ? color : accent;
              ctx.lineWidth = strandWidth;
            }
            ctx.stroke();
          }
        }

        // corner ring-nodes (rings so adjacent strands appear to thread through)
        for (let i = 0; i < 4; i++) {
          ctx.beginPath();
          ctx.arc(corners[i][0], corners[i][1], nodeR, 0, Math.PI * 2);
          ctx.fillStyle = bg;
          ctx.fill();
          ctx.lineWidth = strandWidth * 0.8;
          ctx.strokeStyle = color;
          ctx.stroke();
        }

        // centre node
        ctx.beginPath();
        ctx.arc(cx, cy, nodeR * 1.1, 0, Math.PI * 2);
        ctx.fillStyle = accent;
        ctx.fill();
      }
    }
  },
};
