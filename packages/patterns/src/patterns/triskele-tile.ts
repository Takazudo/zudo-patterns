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
    min: 3,
    max: 18,
    step: 1,
    defaultValue: 7,
  },
  {
    key: 'armTurns',
    label: 'Arm Turns',
    type: 'slider',
    min: 0.6,
    max: 2.4,
    step: 0.05,
    defaultValue: 1.2,
  },
  {
    // Number of spiral arms — 3 is the classic triskele; allow variants.
    key: 'armCount',
    label: 'Arm Count',
    type: 'slider',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
    advanced: true,
  },
  {
    // Arm stroke width as fraction of cell.
    key: 'armWidth',
    label: 'Arm Width',
    type: 'slider',
    min: 0.03,
    max: 0.18,
    step: 0.01,
    defaultValue: 0.08,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Triskele tile — a grid of three-armed Celtic triskeles (triple spirals), the
 * insular/La Tène motif of three interlocked logarithmic spirals radiating from
 * a common hub. Alternating cells reverse chirality so the spiral arms appear to
 * flow continuously across the panel.
 */
// scheme-mode: semantic — bg + spiral-arm colors from fg pool
export const triskeleTile: PatternGenerator = {
  name: 'triskele-tile',
  displayName: 'Triskele Tile',
  description: 'Grid of three-armed Celtic triple-spiral triskeles',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(width, height) / cellDivisions / granularity;
    const armTurns = getParam(options, paramDefs, 'armTurns');
    const armCount = Math.max(2, Math.round(getParam(options, paramDefs, 'armCount')));
    const armWidthFactor = getParam(options, paramDefs, 'armWidth');

    // Unconditional rand: global chirality seed.
    const chiralitySeed = rand() > 0.5 ? 1 : 0;

    const armWidth = cell * armWidthFactor;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const totalAngle = armTurns * Math.PI * 2;
    const segs = Math.max(10, Math.ceil(armTurns * 18));
    const maxR = cell * 0.44;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const chir = (((row + col + chiralitySeed) & 1) === 0) ? 1 : -1;
        const color = fgColors[Math.abs(row * 2 + col) % fgColors.length];

        for (let a = 0; a < armCount; a++) {
          const phase = (a / armCount) * Math.PI * 2;
          // Build the spiral arm points once, draw shadow then color.
          const pts: [number, number][] = [];
          for (let i = 0; i <= segs; i++) {
            const t = i / segs;
            const ang = phase + chir * t * totalAngle;
            const rad = maxR * t;
            pts.push([cx + Math.cos(ang) * rad, cy + Math.sin(ang) * rad]);
          }

          ctx.strokeStyle = withAlpha(darken(color, 0.45), 0.5);
          ctx.lineWidth = armWidth + 2;
          ctx.beginPath();
          pts.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
          ctx.stroke();

          ctx.strokeStyle = color;
          ctx.lineWidth = armWidth;
          ctx.beginPath();
          pts.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
          ctx.stroke();
        }

        // Central hub disc.
        ctx.fillStyle = fgColors[Math.abs(row + col + 1) % fgColors.length];
        ctx.beginPath();
        ctx.arc(cx, cy, armWidth * 1.1, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
