import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions (Granularity)',
    min: 6,
    max: 26,
    step: 1,
    defaultValue: 14,
  },
  {
    // Number of echo dabs laid down along each streak (taper resolution).
    key: 'echoCount',
    label: 'Streak Echoes',
    type: 'slider',
    min: 2,
    max: 14,
    step: 1,
    defaultValue: 7,
  },
  {
    // Longest streak as a multiple of cell size; per-point depth scales it down,
    // so the spread of streak lengths reads as a depth field (parallax).
    key: 'maxStreak',
    label: 'Max Streak Length',
    type: 'slider',
    min: 0.5,
    max: 5,
    step: 0.1,
    defaultValue: 2.5,
  },
  {
    // Per-echo fade toward the background along the streak.
    key: 'fadeRate',
    label: 'Streak Fade Rate',
    type: 'slider',
    min: 0.3,
    max: 0.95,
    step: 0.05,
    defaultValue: 0.7,
  },
];

/**
 * Speed Streak Grid — a regular lattice of points, each pulled into a directional
 * speed streak (a row of fading dabs). Faster/nearer points (higher seeded depth)
 * leave longer streaks; slower/farther ones stay near-stationary dots. The whole
 * grid shares a dominant motion bias so it reads as one parallax sweep, with the
 * differential streak length as the depth cue. Faint tails first, bright head last.
 */
// scheme-mode: semantic — bg + streak colors from fg pool
export const speedStreakGrid: PatternGenerator = {
  name: 'speed-streak-grid',
  displayName: 'Speed Streak Grid',
  description: 'A grid of points smeared into directional speed streaks of differing length — a frozen parallax sweep',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const echoCount = Math.max(2, Math.round(getParam(options, paramDefs, 'echoCount')));
    const maxStreak = getParam(options, paramDefs, 'maxStreak');
    const fadeRate = getParam(options, paramDefs, 'fadeRate');

    const cell = Math.max(width, height) / gridDivisions;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const dotR = Math.max(1, cell * 0.16);

    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Dominant motion bias shared by the whole grid (one parallax sweep direction).
    const biasAngle = rand() * Math.PI * 2;
    const biasX = Math.cos(biasAngle);
    const biasY = Math.sin(biasAngle);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;

        // Consume rand() UNCONDITIONALLY — depth, wobble, color.
        const depth = rand(); // streak speed/length
        const wobble = (rand() - 0.5) * 0.6; // small per-point angle deviation
        const colorIdx = Math.floor(rand() * fgColors.length);

        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const color = fgColors[colorIdx % fgColors.length];
        const dx = biasX * Math.cos(wobble) - biasY * Math.sin(wobble);
        const dy = biasX * Math.sin(wobble) + biasY * Math.cos(wobble);
        const streakLen = cell * maxStreak * depth;

        // Draw the tail dabs first (faint), the head dot last (crisp).
        for (let e = echoCount; e >= 1; e--) {
          const frac = e / echoCount;
          const ex = cx - dx * streakLen * frac;
          const ey = cy - dy * streakLen * frac;
          const alpha = Math.pow(fadeRate, e);
          const r = dotR * (1 - 0.5 * frac);
          ctx.fillStyle = withAlpha(color, alpha);
          ctx.beginPath();
          ctx.arc(ex, ey, r, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(cx, cy, dotR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
