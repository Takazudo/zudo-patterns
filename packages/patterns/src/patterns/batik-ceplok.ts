import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'divisions',
    label: 'Divisions',
    type: 'slider',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    key: 'petals',
    label: 'Rosette Petals',
    type: 'slider',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 8,
  },
  granularityParam(),
  colorOffsetParam(),
];

/**
 * Batik ceplok — Javanese batik rosette grid. A regular grid of ceplok
 * rosettes: a ring of petals around a central disc, set inside a framing
 * circle, with small connector dots filling the lattice gaps.
 */
// scheme-mode: semantic — bg + rosette ring/petal/center colors from fg pool
export const batikCeplok: PatternGenerator = {
  name: 'batik-ceplok',
  displayName: 'Batik Ceplok',
  description: 'A tidy grid of symmetrical rosette medallions, each a small flower-like burst of dots and petals, in the style of Javanese ceplok batik cloth.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const divisions = Math.max(2, Math.round(getParam(options, paramDefs, 'divisions')));
    const petals = Math.max(3, Math.round(getParam(options, paramDefs, 'petals')));
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = Math.max(width, height) / divisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const base = Math.floor(rand() * fgColors.length);
    const ring = fgColors[(base + colorOffset) % fgColors.length];
    const petalCol = fgColors[(base + colorOffset + 2) % fgColors.length];
    const center = fgColors[(base + colorOffset + 4) % fgColors.length];
    const connector = fgColors[(base + colorOffset + 5) % fgColors.length];

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const R = cell * 0.46;

        // framing ring
        ctx.fillStyle = withAlpha(ring, 0.9);
        ctx.beginPath();
        ctx.arc(cx, cy, R, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = fgColors[(base + colorOffset + 1) % fgColors.length];
        ctx.beginPath();
        ctx.arc(cx, cy, R * 0.82, 0, Math.PI * 2);
        ctx.fill();

        // petal ring
        ctx.fillStyle = petalCol;
        const petalR = R * 0.26;
        const ringDist = R * 0.5;
        for (let p = 0; p < petals; p++) {
          const a = (Math.PI * 2 * p) / petals;
          const px = cx + Math.cos(a) * ringDist;
          const py = cy + Math.sin(a) * ringDist;
          ctx.beginPath();
          ctx.ellipse(px, py, petalR, petalR * 0.6, a, 0, Math.PI * 2);
          ctx.fill();
        }

        // center disc
        ctx.fillStyle = center;
        ctx.beginPath();
        ctx.arc(cx, cy, R * 0.2, 0, Math.PI * 2);
        ctx.fill();

        // connector dot in the lattice gap (cell corner)
        ctx.fillStyle = connector;
        ctx.beginPath();
        ctx.arc(col * cell + ox, row * cell + oy, cell * 0.06, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
