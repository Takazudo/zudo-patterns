import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellDivisions',
    label: 'Cell Divisions',
    type: 'slider',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 7,
  },
  {
    // How many curling tendril shoots sprout from each cell node.
    key: 'tendrilCount',
    label: 'Tendril Count',
    type: 'slider',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  {
    key: 'curl',
    label: 'Curl Amount',
    type: 'slider',
    min: 0.2,
    max: 1.8,
    step: 0.05,
    defaultValue: 0.9,
    advanced: true,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 1,
    max: 7,
    step: 0.5,
    defaultValue: 2.5,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Ringerike tendril — the Ringerike-style foliate vine of long, curling plant
 * shoots that taper to whip-like tips. From each grid node a fan of tendrils
 * sprouts and curls, each a tapering quadratic curve with a budded tip, tiling
 * into a dense interlaced vine-scroll field.
 */
// scheme-mode: semantic — bg + curling tendrils from fg pool
export const ringerikeTendril: PatternGenerator = {
  name: 'ringerike-tendril',
  displayName: 'Ringerike Tendril',
  description: 'Curling foliate vine-shoots fanning from grid nodes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(width, height) / cellDivisions / granularity;
    const tendrilCount = Math.max(2, Math.round(getParam(options, paramDefs, 'tendrilCount')));
    const curl = getParam(options, paramDefs, 'curl');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineCap = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox + cell / 2;
        const y = row * cell + oy + cell / 2;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        // Unconditional rand: node base color + rotation jitter.
        const r = rand();
        const colorIdx = (Math.abs(row * 2 + col) + Math.floor(r * fgColors.length)) % fgColors.length;
        const color = fgColors[colorIdx];
        const baseAngle = r * Math.PI * 2;

        for (let t = 0; t < tendrilCount; t++) {
          const ang = baseAngle + (t / tendrilCount) * Math.PI * 2;
          const len = cell * 0.55;
          const ex = x + Math.cos(ang) * len;
          const ey = y + Math.sin(ang) * len;
          // Control point pushed perpendicular for the curl.
          const perp = ang + Math.PI / 2;
          const cxp = (x + ex) / 2 + Math.cos(perp) * len * curl * 0.6;
          const cyp = (y + ey) / 2 + Math.sin(perp) * len * curl * 0.6;

          ctx.strokeStyle = color;
          ctx.lineWidth = lineWidth;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.quadraticCurveTo(cxp, cyp, ex, ey);
          ctx.stroke();

          // Budded tip.
          ctx.fillStyle = withAlpha(lighten(color, 0.3), 0.85);
          ctx.beginPath();
          ctx.arc(ex, ey, lineWidth * 0.9, 0, Math.PI * 2);
          ctx.fill();
        }

        // Central node knob.
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x, y, lineWidth * 1.1, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
