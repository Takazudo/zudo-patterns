import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha, darken } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellDivisions',
    label: 'Cell Divisions',
    type: 'slider',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 4,
  },
  {
    key: 'turns',
    label: 'Spiral Turns',
    type: 'slider',
    min: 1.5,
    max: 6,
    step: 0.5,
    defaultValue: 3,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 1,
    max: 9,
    step: 0.5,
    defaultValue: 3,
    advanced: true,
  },
  {
    // Connector arc thickness joining the two spiral hubs (0 = no connector).
    key: 'linkStrength',
    label: 'Link Strength',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Newgrange double spiral — the paired counter-rotating spirals of Neolithic
 * megalithic art (the kerbstone at Newgrange). Each cell hosts two interlocked
 * Archimedean spirals winding in opposite directions, joined by a connecting
 * arc, repeated to tile the panel like carved passage-tomb stone.
 */
// scheme-mode: semantic — bg + paired spiral arms from fg pool
export const doubleSpiralNewgrange: PatternGenerator = {
  name: 'double-spiral-newgrange',
  displayName: 'Newgrange Double Spiral',
  description: 'Paired counter-rotating Neolithic spirals joined by arcs',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(width, height) / cellDivisions / granularity;
    const turns = getParam(options, paramDefs, 'turns');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const linkStrength = getParam(options, paramDefs, 'linkStrength');

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineCap = 'round';

    const maxR = cell * 0.22;
    const steps = Math.max(24, Math.floor(turns * 40));

    function spiral(cx: number, cy: number, dir: number, color: string): void {
      ctx.strokeStyle = withAlpha(darken(color, 0.35), 0.45);
      ctx.lineWidth = lineWidth + 2;
      drawArm(cx, cy, dir);
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      drawArm(cx, cy, dir);
    }

    function drawArm(cx: number, cy: number, dir: number): void {
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const angle = dir * t * turns * Math.PI * 2;
        const r = t * maxR;
        const px = cx + Math.cos(angle) * r;
        const py = cy + Math.sin(angle) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        // Unconditional rand: pick spiral pair color.
        const colorIdx = (Math.abs(row + col) + Math.floor(rand() * fgColors.length)) % fgColors.length;
        const color = fgColors[colorIdx];
        const color2 = fgColors[(colorIdx + 1) % fgColors.length];

        const cx = x + cell / 2;
        const cy = y + cell / 2;
        const sx = cx - cell * 0.22;
        const tx = cx + cell * 0.22;

        // Connecting S-arc between the two hubs.
        if (linkStrength > 0) {
          ctx.strokeStyle = withAlpha(color, 0.7);
          ctx.lineWidth = lineWidth * linkStrength;
          ctx.beginPath();
          ctx.moveTo(sx, cy);
          ctx.quadraticCurveTo(cx, cy - cell * 0.25, tx, cy);
          ctx.stroke();
        }

        spiral(sx, cy, 1, color);
        spiral(tx, cy, -1, color2);
      }
    }
  },
};
