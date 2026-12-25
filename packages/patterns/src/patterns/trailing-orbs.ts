import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions (Granularity)',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 7,
  },
  {
    // Number of fading trailing copies drawn behind each orb head.
    key: 'trailCount',
    label: 'Trail Count',
    type: 'slider',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    // Longest trail as a multiple of cell size; per-orb depth scales it, so larger
    // near orbs trail farther than small far ones — the parallax depth cue.
    key: 'maxTrail',
    label: 'Max Trail Length',
    type: 'slider',
    min: 0.5,
    max: 5,
    step: 0.1,
    defaultValue: 2.4,
  },
  {
    // Per-copy fade toward the background along the trail.
    key: 'fadeRate',
    label: 'Trail Fade Rate',
    type: 'slider',
    min: 0.3,
    max: 0.95,
    step: 0.05,
    defaultValue: 0.68,
  },
];

/**
 * Trailing Orbs — soft round orbs scattered on a jittered grid, each leaving a
 * line of fading, shrinking trailing copies. A seeded depth couples orb size and
 * trail length: big near orbs trail long, small far orbs barely move — the
 * differential trail length frozen as a parallax depth field. The faintest, most-
 * offset copies are drawn first; the solid orb head last.
 */
// scheme-mode: semantic — bg + orb/trail colors from fg pool
export const trailingOrbs: PatternGenerator = {
  name: 'trailing-orbs',
  displayName: 'Trailing Orbs',
  description: 'Round orbs with fading trailing copies of differing length — a frozen parallax depth field',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const trailCount = Math.max(2, Math.round(getParam(options, paramDefs, 'trailCount')));
    const maxTrail = getParam(options, paramDefs, 'maxTrail');
    const fadeRate = getParam(options, paramDefs, 'fadeRate');

    const cell = Math.max(width, height) / gridDivisions;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Consume rand() UNCONDITIONALLY — jittered position, depth, direction, color.
        const px = (col + rand()) * cell;
        const py = (row + rand()) * cell;
        const depth = rand(); // 0 = far/small/short, 1 = near/big/long
        const angle = rand() * Math.PI * 2;
        const colorIdx = Math.floor(rand() * fgColors.length);

        if (px < -cell || px > width + cell || py < -cell || py > height + cell) continue;

        const color = fgColors[colorIdx % fgColors.length];
        const orbR = Math.max(1, cell * (0.12 + 0.26 * depth));
        const trailLen = cell * maxTrail * depth;
        const dx = Math.cos(angle);
        const dy = Math.sin(angle);

        // Faint, far copies first; solid head last (back-to-front).
        for (let t = trailCount; t >= 1; t--) {
          const frac = t / trailCount;
          const tx = px - dx * trailLen * frac;
          const ty = py - dy * trailLen * frac;
          const alpha = Math.pow(fadeRate, t);
          const r = orbR * (1 - 0.55 * frac);
          if (r <= 0) continue;
          ctx.fillStyle = withAlpha(color, alpha);
          ctx.beginPath();
          ctx.arc(tx, ty, r, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(px, py, orbR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
