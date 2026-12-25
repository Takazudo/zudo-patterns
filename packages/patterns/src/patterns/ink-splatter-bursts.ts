import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, tossLayout, traceClosedPath } from '@takazudo/zudo-patterns-sdk/illustration';
import type { Point, Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const TAU = Math.PI * 2;

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'blots', label: 'Blots', min: 1, max: 10, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'reach', label: 'Finger Reach', min: 0.2, max: 1.4, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'spray', label: 'Spray', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.8 }),
];

/** A drop that is still moving: round in front, drawn out to a point behind. */
function traceDrop(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, angle: number, tail: number): void {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const at = (along: number, aside: number) => [x + cos * along - sin * aside, y + sin * along + cos * aside] as const;
  ctx.moveTo(...at(-size * (1 + tail), 0));
  // Same winding as the blot's outline, so a bead on a finger adds to it.
  ctx.bezierCurveTo(...at(-size * tail * 0.4, -size * 0.25), ...at(-size * 0.7, -size), ...at(0, -size));
  ctx.bezierCurveTo(...at(size * 1.3, -size), ...at(size * 1.3, size), ...at(0, size));
  ctx.bezierCurveTo(...at(-size * 0.7, size), ...at(-size * tail * 0.4, size * 0.25), ...at(-size * (1 + tail), 0));
  ctx.closePath();
}

/**
 * A blot dropped from above: an uneven pool, fingers that shot out of it with a
 * bead at the tip, and drops that broke loose further along the same lines.
 */
function drawBlot(ctx: CanvasRenderingContext2D, rand: Rand, x: number, y: number, r: number, reach: number, spray: number): void {
  const core = r * 0.5;
  const fingers = 17 + Math.floor(rand() * 8);
  const turn = rand() * TAU;
  // Ink thrown at a slant reaches further on one side.
  const throwAngle = rand() * TAU;
  const slant = 0.2 + rand() * 0.6;
  const lobes = [rand() * TAU, rand() * TAU];
  const pool = (a: number) => core * (0.86 + 0.13 * Math.cos(2 * a + lobes[0]) + 0.08 * Math.cos(3 * a + lobes[1]));
  const outline: Point[] = [];
  const beads: { x: number; y: number; size: number; angle: number }[] = [];
  const gap = Math.PI / fingers;
  for (let i = 0; i < fingers; i++) {
    const angle = turn + ((i + (rand() - 0.5) * 0.7) / fingers) * TAU;
    const toward = 1 + slant * Math.cos(angle - throwAngle);
    const strength = rand();
    const base = pool(angle);
    const long = base + core * reach * (0.08 + strength ** 3 * 1.25) * toward;
    const half = core * (0.025 + rand() * 0.035);
    const tip = rand();
    const put = (d: number, side: number) =>
      outline.push({ x: x + Math.cos(angle) * d - Math.sin(angle) * side, y: y + Math.sin(angle) * d + Math.cos(angle) * side });
    // Wide where the finger leaves the pool, then a thin neck: that is how a splash stretches.
    const foot = base * gap * 0.62;
    put(base * 0.97, -foot);
    if (long - base > core * 0.2) {
      put(base + (long - base) * 0.3, -half * 1.5);
      put(long, -half * 0.8);
      put(long, half * 0.8);
      put(base + (long - base) * 0.3, half * 1.5);
      beads.push({ x: x + Math.cos(angle) * long, y: y + Math.sin(angle) * long, size: half * (1 + tip * 0.9), angle });
    } else {
      put(long, 0);
    }
    put(base * 0.97, foot);
    const loose = [rand(), rand(), rand(), rand(), rand(), rand(), rand(), rand()];
    for (let k = 0; k < 2; k++) {
      if (loose[k * 4] > spray * 0.85) continue;
      const away = long + core * (0.2 + loose[k * 4 + 1] * (0.35 + 0.4 * k)) * toward;
      const a = angle + (loose[k * 4 + 2] - 0.5) * gap * 0.6;
      beads.push({
        x: x + Math.cos(a) * away,
        y: y + Math.sin(a) * away,
        size: core * (0.02 + loose[k * 4 + 3] ** 3 * 0.12),
        angle: a,
      });
    }
  }
  traceClosedPath(ctx, outline);
  for (const bead of beads) traceDrop(ctx, bead.x, bead.y, bead.size, bead.angle, 0.9);
}

/** Ink flicked off a loaded brush: a fan of drops that get smaller and longer. */
function drawFlick(ctx: CanvasRenderingContext2D, rand: Rand, x: number, y: number, r: number, angle: number, spray: number): void {
  for (let i = 0; i < 22; i++) {
    const t = rand();
    const jitter = rand() - 0.5;
    const scale = rand();
    if (i > 5 + spray * 17) continue;
    // Heavy drops land first and close together, light ones fly on and fan out.
    const along = (t * 2 - 1) * r * 1.1;
    const aside = jitter * r * (0.18 + t * 0.75);
    const heading = angle + jitter * 0.6 * t;
    traceDrop(
      ctx,
      x + Math.cos(angle) * along - Math.sin(angle) * aside,
      y + Math.sin(angle) * along + Math.cos(angle) * aside,
      r * (0.022 + 0.1 * (1 - t) * scale),
      heading,
      0.5 + t * 2.6,
    );
  }
}

// scheme-mode: semantic — bg + all fgColors from palette
export const inkSplatterBursts: PatternGenerator = {
  name: 'ink-splatter-bursts',
  displayName: 'Ink Splatter Bursts',
  description:
    'Dropped ink blots that burst on the page: uneven pools with thin fingers and beaded tips, loose satellite drops, and a few directional flicks of a wet pen or brush.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const blots = getParam(options, paramDefs, 'blots');
    const reach = getParam(options, paramDefs, 'reach');
    const spray = getParam(options, paramDefs, 'spray');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ink = contrastingColor(bg, fgColors, 7);

    // One big blot always covers the middle, so no zoom level shows bare paper.
    const unit = Math.min(width, height) / granularity;
    const first = forkRand(rand);
    const firstR = unit * 0.42;
    const firstX = width / 2 + (first() - 0.5) * firstR * 0.6;
    const firstY = height / 2 + (first() - 0.5) * firstR * 0.5;
    const flickAngle = first() * TAU;

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0,
      accept: (x, y, r) => Math.hypot(x - firstX, y - firstY) > r + firstR * 0.9,
      tiers: [
        { radius: 0.33, jitter: 0.2, fill: blots * 0.11 },
        { radius: 0.15, jitter: 0.25, fill: blots * 0.1 },
        { radius: 0.06, jitter: 0.4, fill: blots * 0.065 },
      ],
    });
    items.unshift({ x: firstX, y: firstY, r: firstR, rotation: 0, tier: 0, rand: first });
    for (const { x, y, r, tier, rotation, rand: own } of items) {
      ctx.fillStyle = own() < (r === firstR ? 1 : 0.25) ? ink : fgColors[Math.floor(own() * fgColors.length)];
      ctx.beginPath();
      if (tier === 1 && own() < 0.45) drawFlick(ctx, own, x, y, r * 1.15, flickAngle + (rotation / TAU - 0.5) * 1.4, spray);
      else drawBlot(ctx, own, x, y, r, reach, spray);
      ctx.fill();
    }
  },
};
