import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, createNoise2D, getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, tossLayout } from '@takazudo/zudo-patterns-sdk/illustration';
import type { Point, Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const TAU = Math.PI * 2;
type Noise = (x: number, y: number) => number;

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'density', label: 'Density', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'chalkBreakup', label: 'Chalk Breakup', min: 0, max: 1, step: 0.05, defaultValue: 0.45 },
  {
    type: 'select',
    key: 'doodleMix',
    label: 'Doodle Mix',
    options: [
      { value: 0, label: 'Everything' },
      { value: 1, label: 'Stars and sky' },
      { value: 2, label: 'Arrows and marks' },
    ],
    defaultValue: 0,
  },
  granularityParam({ min: 0.8 }),
];

/** A line in a box from -1 to 1. Curved lines are smoothed, straight ones keep their corners. */
interface Line {
  points: Point[];
  smooth: boolean;
}
type Doodle = (rand: Rand) => Line[];

const curve = (points: Point[]): Line => ({ points, smooth: true });
const straight = (...points: [number, number][]): Line => ({ points: points.map(([x, y]) => ({ x, y })), smooth: false });
const polar = (count: number, at: (t: number) => [angle: number, radius: number], cx = 0, cy = 0): Point[] =>
  Array.from({ length: count }, (_, i) => {
    const [angle, radius] = at(i / (count - 1));
    return { x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius };
  });

/** A five-point star drawn without lifting the chalk; the last line runs past the first. */
const star: Doodle = (rand) => {
  const corners: [number, number][] = [];
  for (let i = 0; i <= 5; i++) {
    const angle = -Math.PI / 2 + i * TAU * 0.4;
    const r = 0.98 + (rand() - 0.5) * 0.2;
    corners.push([Math.cos(angle) * r, Math.sin(angle) * r]);
  }
  return [straight(...corners)];
};
const spiral: Doodle = (rand) => {
  const turns = 2.6 + rand() * 0.9;
  return [curve(polar(44, (t) => [t * turns * TAU, 0.06 + t * 0.9]))];
};
const arrow: Doodle = (rand) => {
  const bow = (rand() < 0.5 ? -1 : 1) * (0.35 + rand() * 0.35);
  const loop = rand() < 0.45;
  const shaft: Point[] = [];
  for (let i = 0; i <= 30; i++) {
    const t = i / 30;
    // A looped arrow makes one full turn halfway along.
    const s = Math.max(0, Math.min(1, (t - 0.3) / 0.4));
    const turn = loop ? s * TAU : 0;
    const x = -0.95 + t * 1.85 + (loop ? Math.sin(turn) * 0.34 : 0);
    const y = bow * (4 * t * (1 - t) - 0.5) * (loop ? 0.4 : 1) - (loop ? (1 - Math.cos(turn)) * 0.3 : 0);
    shaft.push({ x, y });
  }
  const tip = shaft[30];
  const before = shaft[28];
  const heading = Math.atan2(tip.y - before.y, tip.x - before.x);
  const barb = (way: number): [number, number] => [
    tip.x - Math.cos(heading + way * 0.6) * 0.45,
    tip.y - Math.sin(heading + way * 0.6) * 0.45,
  ];
  return [curve(shaft), straight(barb(1), [tip.x, tip.y], barb(-1))];
};
const cloud: Doodle = (rand) => {
  const bumps = [
    [-0.58, 0.12, 0.34],
    [-0.12, -0.2, 0.42],
    [0.42, -0.02, 0.36],
  ];
  const points: Point[] = [{ x: -0.62, y: 0.46 }];
  bumps.forEach(([cx, cy, r], i) => {
    const from = i === 0 ? Math.PI * 0.72 : Math.PI * 1.02;
    const to = i === 2 ? Math.PI * 2.3 : Math.PI * 1.88;
    const size = r * (0.92 + rand() * 0.16);
    points.push(...polar(9, (t) => [from + (to - from) * t, size], cx, cy));
  });
  points.push({ x: 0.5, y: 0.46 }, { x: 0, y: 0.44 }, { x: -0.7, y: 0.47 });
  return [curve(points)];
};
const underline: Doodle = (rand) => {
  const dip = 0.05 + rand() * 0.08;
  return [
    curve([{ x: -1, y: -0.12 }, { x: 0, y: -0.12 - dip }, { x: 0.98, y: -0.16 }, { x: 0.9, y: -0.06 }, { x: 0, y: 0.05 }, { x: -0.72, y: 0.14 }, { x: -0.6, y: 0.2 }, { x: 0, y: 0.2 + dip }, { x: 0.6, y: 0.25 }]),
  ];
};
const wave: Doodle = () => [curve(Array.from({ length: 41 }, (_, i) => ({ x: -1 + i / 20, y: Math.sin((i / 40) * TAU * 3) * 0.24 })))];
const zigzag: Doodle = () => [straight([-1, 0.25], [-0.7, -0.28], [-0.36, 0.26], [-0.02, -0.28], [0.32, 0.25], [0.66, -0.28], [1, 0.22])];
const sun: Doodle = (rand) => {
  const lines = [curve(polar(22, (t) => [t * (TAU + 0.35), 0.44 + t * 0.03]))];
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * TAU + (rand() - 0.5) * 0.16;
    const far = 0.88 + rand() * 0.14;
    lines.push(straight([Math.cos(a) * 0.63, Math.sin(a) * 0.63], [Math.cos(a) * far, Math.sin(a) * far]));
  }
  return lines;
};
const moon: Doodle = () => [
  curve([...polar(20, (t) => [0.75 + t * 4.2, 0.9]), ...polar(14, (t) => [4.55 - t * 3.45, 0.68], 0.32, -0.06), { x: 0.66, y: 0.61 }]),
];
const heart: Doodle = (rand) => {
  const lean = (rand() - 0.5) * 0.16;
  return [
    curve(
      Array.from({ length: 34 }, (_, i) => {
        const a = Math.PI + (i / 32) * TAU;
        const y = -(13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a)) / 17;
        return { x: (16 * Math.sin(a) ** 3) / 17 + lean * y, y };
      }),
    ),
  ];
};
const flower: Doodle = () => [
  curve(polar(61, (t) => [t * TAU, 0.6 + 0.34 * Math.cos(5 * t * TAU)])),
  curve(polar(14, (t) => [t * (TAU + 0.4), 0.17])),
];
const bolt: Doodle = () => [straight([0.22, -1], [-0.42, 0.08], [0.02, 0.06], [-0.24, 1], [0.48, -0.2], [0.04, -0.18], [0.3, -1.02])];
const bang: Doodle = (rand) => [
  straight([-0.02, -0.95], [0.02 + (rand() - 0.5) * 0.1, 0.4]),
  curve(polar(9, (t) => [t * (TAU + 0.6), 0.09], 0.02, 0.82)),
];
const crown: Doodle = () => [
  straight([-0.8, 0.6], [-0.95, -0.42], [-0.42, 0.08], [0, -0.68], [0.42, 0.08], [0.95, -0.42], [0.8, 0.6], [-0.84, 0.62]),
];
const cross: Doodle = () => [straight([-0.7, -0.7], [0.7, 0.7]), straight([0.68, -0.72], [-0.7, 0.68])];
const plus: Doodle = () => [straight([0, -0.8], [0.02, 0.8]), straight([-0.8, 0.02], [0.8, -0.02])];
const ring: Doodle = () => [curve(polar(20, (t) => [t * (TAU + 0.5), 0.62 + t * 0.05]))];
const dashes: Doodle = () => [straight([-0.55, -0.5], [-0.25, 0.6]), straight([0, -0.65], [0.02, 0.45]), straight([0.55, -0.5], [0.3, 0.6])];

/** Doodles by mix: one for the middle of the board, then for large and for small places. */
const SETS: { hero: Doodle[]; big: Doodle[]; small: Doodle[] }[] = [
  {
    hero: [star, spiral, flower, sun],
    big: [star, cloud, spiral, arrow, sun, underline, flower, heart, crown, bolt, moon, wave],
    small: [star, cross, plus, ring, dashes, heart],
  },
  { hero: [star, spiral, sun], big: [star, cloud, sun, moon, star, cloud, bolt, spiral], small: [star, plus, star, ring] },
  { hero: [arrow, wave, zigzag], big: [arrow, underline, zigzag, wave, bang, crown, arrow, bolt], small: [cross, plus, dashes, ring, bang] },
];

/** Trace a path with a stick of chalk: strands that skip over the board, and loose dust beside them. */
function chalk(ctx: CanvasRenderingContext2D, noise: Noise, rand: Rand, line: Line, place: (p: Point) => Point, width: number, breakup: number, grain: number): void {
  const path = line.points.map(place);
  const strands = 6;
  const step = Math.max(1.2, width * 0.13);
  const samples: { x: number; y: number; nx: number; ny: number }[] = [];
  for (let i = 0; i < path.length - 1; i++) {
    const p0 = line.smooth ? path[Math.max(0, i - 1)] : path[i];
    const p1 = path[i];
    const p2 = path[i + 1];
    const p3 = line.smooth ? path[Math.min(path.length - 1, i + 2)] : path[i + 1];
    const length = Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1;
    const steps = Math.max(2, Math.ceil(length / step));
    const spline = (a: number, b: number, c: number, d: number, t: number) =>
      line.smooth
        ? 0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3)
        : b + (c - b) * t;
    for (let s = 0; s < steps; s++) {
      const x = spline(p0.x, p1.x, p2.x, p3.x, s / steps);
      const y = spline(p0.y, p1.y, p2.y, p3.y, s / steps);
      samples.push({
        x: x + noise(x / (width * 6), y / (width * 6)) * width * 0.35,
        y: y + noise(y / (width * 6) + 30, x / (width * 6)) * width * 0.35,
        nx: -(p2.y - p1.y) / length,
        ny: (p2.x - p1.x) / length,
      });
    }
  }
  ctx.lineWidth = (width / strands) * 1.25;
  ctx.beginPath();
  for (let k = 0; k < strands; k++) {
    const side = ((k + 0.5) / strands) * 2 - 1;
    let down = false;
    for (const p of samples) {
      const x = p.x + p.nx * side * width * 0.5;
      const y = p.y + p.ny * side * width * 0.5;
      const tooth = noise(x / grain, y / grain) * 0.55 + noise(x / grain / 4, y / grain / 4) * 0.45;
      const wet = tooth + side * side * (0.1 + breakup * 0.35) < 0.72 - breakup * 0.68;
      if (wet) {
        if (down) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      }
      down = wet;
    }
  }
  ctx.stroke();

  ctx.beginPath();
  for (let i = 0; i < 60; i++) {
    const p = samples[Math.floor(rand() * samples.length)];
    const away = (rand() - 0.5) * width * (1.5 + rand() * 1.6);
    const size = width * (0.025 + rand() * 0.05);
    if (i > samples.length * 0.35 * (0.25 + breakup)) continue;
    ctx.rect(p.x + p.nx * away, p.y + p.ny * away, size, size);
  }
  ctx.fill();
}

// scheme-mode: semantic — bg as the board, all visible fgColors as sticks of chalk
export const chalkboardDoodles: PatternGenerator = {
  name: 'chalkboard-doodles',
  displayName: 'Chalkboard Doodles',
  description:
    'Loose chalk doodles as on a school blackboard: stars, spirals, looping arrows, clouds, suns, hearts and quick underlines in thick, dusty, broken chalk lines.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const density = getParam(options, paramDefs, 'density');
    const chalkBreakup = getParam(options, paramDefs, 'chalkBreakup');
    const doodleMix = getParam(options, paramDefs, 'doodleMix');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const noise = createNoise2D(forkRand(rand));
    const visible = fgColors.filter((color) => contrastRatio(bg, color) >= 2);
    const colors = visible.length > 0 ? visible : [contrastingColor(bg, fgColors)];
    const main = contrastingColor(bg, fgColors, 8);
    const set = SETS[Math.round(doodleMix)] ?? SETS[0];

    // One big, simple doodle always sits in the middle, so no zoom level shows a bare board.
    const unit = Math.min(width, height) / granularity;
    const first = forkRand(rand);
    const firstR = unit * 0.26;
    const hero = first();
    const middle = { x: width / 2, y: height / 2, r: firstR, rotation: first() * TAU, tier: 0, rand: first };
    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.012,
      accept: (x, y, r) => Math.hypot(x - middle.x, y - middle.y) > r + firstR,
      tiers: [
        { radius: 0.2, jitter: 0.18, fill: density },
        { radius: 0.105, jitter: 0.2, fill: density },
        { radius: 0.04, jitter: 0.3, fill: density * 0.75 },
      ],
    });
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const item of [middle, ...items]) {
      const { x, y, r, tier, rotation, rand: own } = item;
      const color = own() < 0.3 ? main : colors[Math.floor(own() * colors.length)];
      const pool = tier === 2 ? set.small : set.big;
      const pick = Math.floor(own() * pool.length);
      const doodle = item === middle ? set.hero[Math.floor(hero * set.hero.length)] : pool[pick];
      const angle = (rotation / TAU - 0.5) * 0.9;
      const cos = Math.cos(angle) * r * 0.92;
      const sin = Math.sin(angle) * r * 0.92;
      const place = (p: Point): Point => ({
        x: x - width / 2 + p.x * cos - p.y * sin,
        y: y - height / 2 + p.x * sin + p.y * cos,
      });
      const thick = unit * (tier === 0 ? 0.021 : tier === 1 ? 0.016 : 0.0125) * (0.9 + own() * 0.25);
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      for (const line of doodle(own)) chalk(ctx, noise, own, line, place, thick, chalkBreakup, unit * 0.0045);
    }
    ctx.restore();
  },
};
