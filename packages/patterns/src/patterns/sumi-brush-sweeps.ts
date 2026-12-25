import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, tossLayout } from '@takazudo/zudo-patterns-sdk/illustration';
import type { Point, Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const TAU = Math.PI * 2;
type Noise = (x: number, y: number) => number;

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sweeps', label: 'Sweeps', min: 1, max: 10, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'dryness', label: 'Dryness', min: 0.1, max: 1, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'curvature', label: 'Curvature', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.8 }),
];

/** A stroke that leans one way, or swings back in an S when `swing` is negative. */
function sweepPath(x: number, y: number, reach: number, angle: number, bend: number, swing: number): Point[] {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return Array.from({ length: 97 }, (_, i) => {
    const t = (i / 96) * 2 - 1;
    const arch = 1 - t * t;
    const side = (arch * (swing > 0 ? 1 : t * 1.7) - (swing > 0 ? 0.5 : 0)) * bend * reach;
    return { x: x + cos * t * reach - sin * side, y: y + sin * t * reach + cos * side };
  });
}

interface InkStroke {
  width: number;
  color: string;
  dryness: number;
  strands: number;
  /** Where this stroke reads the shared noise, so no two strokes split alike. */
  offset: number;
}

/**
 * A wide brush loaded with ink. Neighbouring strands read the same noise field,
 * so the hairs part in clumps, and everything is one flat fill.
 */
function inkStroke(ctx: CanvasRenderingContext2D, noise: Noise, spine: readonly Point[], stroke: InkStroke): void {
  const { width, color, dryness, strands, offset } = stroke;
  const last = spine.length - 1;
  const distance = [0];
  for (let i = 1; i <= last; i++) {
    distance.push(distance[i - 1] + Math.hypot(spine[i].x - spine[i - 1].x, spine[i].y - spine[i - 1].y));
  }
  const length = distance[last];
  const normals = spine.map((_, i) => {
    const from = spine[Math.max(0, i - 1)];
    const to = spine[Math.min(last, i + 1)];
    const span = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    return { x: -(to.y - from.y) / span, y: (to.x - from.x) / span };
  });

  ctx.fillStyle = color;
  ctx.beginPath();
  for (let strand = 0; strand < strands; strand++) {
    const side = (strand / (strands - 1)) * 2 - 1;
    const edge = side * side;
    // The brush lands at a slant with a round, soaked heel.
    const heel = width * (0.46 * (1 - Math.sqrt(1 - edge * 0.96)) + 0.16 * (side + 1) + 0.05 * noise(side * 1.6, offset));
    let run: number[] = [];
    for (let i = 0; i <= last + 1; i++) {
      let wet = i <= last && distance[i] >= heel;
      if (wet) {
        const t = distance[i] / length;
        const along = distance[i] / width;
        const hairs = noise(side * 13 + offset, along * 0.55 + offset) * 0.5 + 0.5;
        const clumps = noise(side * 2.6 - offset, along * 0.22) * 0.5 + 0.5;
        const drained = Math.max(0, (t - 0.62 + dryness * 0.62) / (0.42 + dryness * 0.5));
        wet = hairs * 0.5 + clumps * 0.5 - edge * 0.1 * drained > drained * 0.86;
      }
      if (wet) {
        run.push(i);
        continue;
      }
      if (run.length > 1) traceStrand(ctx, spine, normals, run, (side * width) / 2, (width / strands) * 0.8, distance, heel);
      run = [];
    }
  }
  ctx.fill();
}

/** One wet run of one strand: a sliver that thins out where the ink ends. */
function traceStrand(
  ctx: CanvasRenderingContext2D,
  spine: readonly Point[],
  normals: readonly Point[],
  run: readonly number[],
  offset: number,
  half: number,
  distance: readonly number[],
  heel: number,
): void {
  const count = run.length;
  const point = (k: number, way: number) => {
    const i = run[k];
    const soaked = distance[run[0]] - heel < distance[1];
    const thin = Math.min(1, soaked ? 1 : (k + 0.6) / 3, (count - k - 0.8) / Math.min(9, count * 0.6));
    // Hairs spread as the brush is pressed down, then stay parallel.
    const spread = 0.9 + 0.1 * Math.min(1, (distance[i] - heel) / (Math.abs(offset) + 1));
    const side = offset * spread + way * half * thin;
    // Start exactly at the heel, not at the next spine point, to keep its outline smooth.
    const back = k === 0 && soaked && i > 0 ? (distance[i] - heel) / (distance[i] - distance[i - 1]) : 0;
    const before = spine[Math.max(0, i - 1)];
    return [
      spine[i].x + (before.x - spine[i].x) * back + normals[i].x * side,
      spine[i].y + (before.y - spine[i].y) * back + normals[i].y * side,
    ] as const;
  };
  for (let k = 0; k < count; k++) {
    const [x, y] = point(k, -1);
    if (k === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  for (let k = count - 1; k >= 0; k--) ctx.lineTo(...point(k, 1));
  ctx.closePath();
}

/** Ink that fell off the brush: one round drop with a couple of specks thrown ahead of it. */
function drops(ctx: CanvasRenderingContext2D, rand: Rand, x: number, y: number, r: number, angle: number, color: string): void {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < 4; i++) {
    const size = i === 0 ? r * 0.52 : r * (0.1 + rand() * 0.13);
    const turn = angle + (rand() - 0.5) * 1.5;
    const away = i === 0 ? 0 : r * (0.75 + rand() * 0.75);
    const cx = x + Math.cos(turn) * away;
    const cy = y + Math.sin(turn) * away;
    ctx.moveTo(cx + Math.cos(turn) * size * 1.15, cy + Math.sin(turn) * size * 1.15);
    ctx.ellipse(cx, cy, size * 1.15, size * 0.95, turn, 0, TAU);
  }
  ctx.fill();
}

// scheme-mode: semantic — bg, the strongest fg as ink, all other fg colours as accents
export const sumiBrushSweeps: PatternGenerator = {
  name: 'sumi-brush-sweeps',
  displayName: 'Sumi Brush Sweeps',
  description:
    'Bold sumi ink sweeps from a wide brush: a loaded wet start, streaks where the bristles split, and a dry, broken tail, with short accent strokes and a few ink drops between them.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const sweeps = getParam(options, paramDefs, 'sweeps');
    const dryness = getParam(options, paramDefs, 'dryness');
    const curvature = getParam(options, paramDefs, 'curvature');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ink = contrastingColor(bg, fgColors, 9);
    const accents = fgColors.filter((color) => color !== ink);
    if (accents.length === 0) accents.push(ink);

    const noise = createNoise2D(forkRand(rand));
    const unit = Math.min(width, height) / granularity;
    const lean = forkRand(rand)() * TAU;

    // One big sweep always runs through the middle, so no zoom level shows bare paper.
    const first = forkRand(rand);
    const reach = unit * 0.36;
    const start = { x: (first() - 0.5) * reach, y: (first() - 0.5) * reach * 0.5 };
    const heroX = width / 2 + start.x + Math.cos(lean) * reach * 0.35;
    const heroY = height / 2 + start.y + Math.sin(lean) * reach * 0.35;

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.005,
      accept: (x, y, r) => Math.hypot(x - heroX, y - heroY) > r + reach,
      tiers: [
        { radius: 0.36, jitter: 0.12, fill: sweeps * 0.12 },
        { radius: 0.14, jitter: 0.25, fill: sweeps * 0.1 },
        { radius: 0.035, jitter: 0.5, fill: 0.13 },
      ],
    });
    items.unshift({ x: heroX, y: heroY, r: reach, rotation: Math.PI, tier: 0, rand: first });
    for (const { x, y, r, tier, rotation, rand: own } of items) {
      const color = own() < (r === reach ? 1 : tier === 0 ? 0.7 : 0.2) ? ink : accents[Math.floor(own() * accents.length)];
      if (tier === 2) {
        drops(ctx, own, x, y, r, lean + (rotation / TAU - 0.5) * 1.2, color);
        continue;
      }
      // Strokes share a loose direction, like one hand working across the sheet.
      const angle = lean + (rotation / TAU - 0.5) * 2.2 + (own() < 0.25 ? Math.PI : 0);
      const bend = (0.12 + curvature * 1.1) * (own() < 0.5 ? -1 : 1) * (0.7 + own() * 0.5);
      const strokeWidth = r * (tier === 0 ? 0.62 : 0.5) * (0.85 + own() * 0.3);
      inkStroke(ctx, noise, sweepPath(x, y, r * 1.12, angle, bend, own() - 0.28), {
        width: strokeWidth,
        color,
        dryness: Math.min(1, dryness * (0.85 + own() * 0.3)),
        strands: Math.round(Math.max(14, Math.min(tier === 0 ? 96 : 48, strokeWidth / 1.1))),
        offset: own() * 200,
      });
    }
  },
};
