import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'petalCount',
    label: 'Petal Count',
    min: 5,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'bloomSize',
    label: 'Bloom Size',
    min: 0.3,
    max: 0.95,
    step: 0.05,
    defaultValue: 0.7,
  },
  {
    type: 'slider',
    key: 'padScatter',
    label: 'Lily Pad Scatter',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.25,
  },
  granularityParam(),
];

/**
 * Pichwai Lotus Pond — Nathdwara devotional cloth motif: a still pond of
 * lotus blooms on a grid, each a radial ring of pointed petals with a round
 * pericarp, accompanied by scattered round lily pads behind them.
 */
// scheme-mode: semantic — lotus / pad colors from fg pool
export const pichwaiLotusPond: PatternGenerator = {
  name: 'pichwai-lotus-pond',
  displayName: 'Pichwai Lotus Pond',
  description: 'Grid of radial lotus blooms over scattered round lily pads',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const petalCount = getParam(options, paramDefs, 'petalCount');
    const bloomSize = getParam(options, paramDefs, 'bloomSize');
    const padScatter = getParam(options, paramDefs, 'padScatter');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const R = cell * 0.5 * bloomSize;
    const petals = Math.max(5, Math.round(petalCount));

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        const sx = (rand() - 0.5) * cell * padScatter;
        const sy = (rand() - 0.5) * cell * padScatter;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const padColor = fgColors[((row + col) % fgColors.length + fgColors.length) % fgColors.length];
        const petalColor = fgColors[((row + col + 1) % fgColors.length + fgColors.length) % fgColors.length];
        const coreColor = fgColors[((row + col + 2) % fgColors.length + fgColors.length) % fgColors.length];

        // Lily pad behind the bloom
        ctx.fillStyle = withAlpha(padColor, 0.4);
        ctx.beginPath();
        ctx.arc(cx + sx, cy + sy, R * 1.25, 0.3, Math.PI * 2);
        ctx.lineTo(cx + sx, cy + sy);
        ctx.fill();

        // Radial petals
        ctx.fillStyle = withAlpha(petalColor, 0.9);
        ctx.strokeStyle = coreColor;
        ctx.lineWidth = Math.max(0.5, R * 0.04);
        for (let p = 0; p < petals; p++) {
          const a = (p / petals) * Math.PI * 2;
          const px = cx + Math.cos(a) * R;
          const py = cy + Math.sin(a) * R;
          const mx = cx + Math.cos(a) * R * 0.5;
          const my = cy + Math.sin(a) * R * 0.5;
          const perp = a + Math.PI / 2;
          const w = R * 0.32;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.quadraticCurveTo(mx + Math.cos(perp) * w, my + Math.sin(perp) * w, px, py);
          ctx.quadraticCurveTo(mx - Math.cos(perp) * w, my - Math.sin(perp) * w, cx, cy);
          ctx.fill();
          ctx.stroke();
        }

        // Pericarp core
        ctx.fillStyle = coreColor;
        ctx.beginPath();
        ctx.arc(cx, cy, R * 0.26, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
