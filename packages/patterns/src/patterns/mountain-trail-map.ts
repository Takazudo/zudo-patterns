import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import {
  blobPoints,
  contrastingColor,
  forkPlaces,
  forkRand,
  hasWarmth,
  nearestHue,
  tossLayout,
  traceClosedPath,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'reliefScale', label: 'Relief', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'trails', label: 'Trails', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'details', label: 'Signs and Animals', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** How much the ground is foreshortened, because the map leans toward the viewer. */
const TILT = 0.62;
const RIVER_STEP = 1.62;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

function trace(ctx: Ctx, points: readonly Dot[]) {
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
}

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx, points);
  ctx.closePath();
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[], cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  trace(ctx, points);
  ctx.stroke();
}

function oval(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

interface Paints {
  pale: string;
  ink: string;
  shade: string;
  ground: string;
  meadow: string;
  leaf: string;
  leafLight: string;
  leafDark: string;
  rock: readonly [dark: string, light: string];
  slope: readonly [dark: string, light: string];
  snow: readonly [dark: string, light: string];
  water: string;
  foam: string;
  wood: string;
  roofs: readonly string[];
  coats: readonly string[];
  skins: readonly string[];
  trails: readonly string[];
}

// ── Mountains ───────────────────────────────────────────────────────────────

interface Mountain {
  x: number;
  y: number;
  r: number;
  height: number;
  rand: Rand;
  main: boolean;
  cable: number;
  /** Side on which the cable line leaves, -1 or 1. */
  side: number;
  climbed: boolean;
}

/** A point on the front of a mountain: `t` runs from the summit (0) to the foot (1). */
const onFace = (m: Mountain, a: number, t: number): Dot => [
  m.x + Math.cos(a) * m.r * t,
  m.y + Math.sin(a) * m.r * TILT * t - m.height * Math.max(0, 1 - t) ** 1.55,
];

const STEPS = 5;

function drawMountain(ctx: Ctx, m: Mountain, paints: Paints, px: number, contrast: number) {
  const { x, y, r, height, rand } = m;
  const count = r / px > 60 ? 9 : r / px > 22 ? 7 : 5;
  const jitters = rolls(rand, 9 * 8);
  const roll = (i: number) => jitters[i % jitters.length];
  // Ridges and gullies take turns around the summit.
  const spines = Array.from({ length: count * 2 }, (_, i) => {
    const gully = i % 2 === 1;
    const a = ((i + (roll(i) - 0.5) * 0.7) / (count * 2)) * TAU + 0.35;
    const reach = gully ? mix(0.8, 0.92, roll(i + 9)) : mix(0.98, 1.16, roll(i + 9));
    const points = Array.from({ length: STEPS + 1 }, (__, s): Dot => {
      const t = s / STEPS;
      const wobble = s === 0 || s === STEPS ? 0 : (roll(i * 5 + s * 3) - 0.5) * 0.16;
      const lift = height * (1 - t) ** (gully ? 1.85 : 1.32) * (1 + (s === 0 || s === STEPS ? 0 : (roll(i * 3 + s * 7) - 0.5) * (gully ? 0.1 : 0.2)));
      const far = r * reach * t;
      return [x + Math.cos(a + wobble) * far, y + Math.sin(a + wobble) * far * TILT - lift];
    });
    return { a, gully, points, snow: gully ? mix(1.7, 2.5, roll(i + 23)) : mix(0.9, 1.9, roll(i + 23)), wood: gully ? mix(2.6, 3.4, roll(i + 31)) : mix(3.3, 4.2, roll(i + 31)) };
  });
  const at = (points: readonly Dot[], s: number): Dot => {
    const i = Math.min(STEPS - 1, Math.floor(s));
    return [mix(points[i][0], points[i + 1][0], s - i), mix(points[i][1], points[i + 1][1], s - i)];
  };
  const part = (points: readonly Dot[], from: number, to: number) => [at(points, from), ...points.slice(Math.floor(from) + 1, Math.ceil(to)), at(points, to)];

  const faces = spines
    .map((spine, i) => ({ one: spine, two: spines[(i + 1) % spines.length] }))
    .sort((p, q) => Math.sin(p.one.a) + Math.sin(p.two.a) - Math.sin(q.one.a) - Math.sin(q.two.a));
  // Long shadow on the ground, away from the light.
  poly(ctx, withAlpha(paints.shade, 0.2), [[x - r * 0.5, y + r * 0.3], [x + r * 0.1, y - r * 0.6], [x + r * 1.42, y + r * 0.14], [x + r * 1.1, y + r * 0.44], [x + r * 0.3, y + r * 0.74]]);
  for (const { one, two } of faces) {
    const ridge = one.gully ? two : one;
    const gully = one.gully ? one : two;
    // The face looks from its ridge toward its gully.
    const turn = one.gully ? -1 : 1;
    const facing = (ridge.a + gully.a) / 2 + turn * 0.62 + (Math.abs(ridge.a - gully.a) > Math.PI ? Math.PI : 0);
    const lit = 0.5 + 0.5 * Math.cos(facing - Math.PI * 1.14);
    const tone = Math.max(0, Math.min(1, 0.5 + (lit - 0.5) * contrast));
    const cut = (from: number, a: number, b: number) => [...part(ridge.points, from, a), ...part(gully.points, from, b).reverse()];
    poly(ctx, lerpColor(...paints.slope, tone), cut(0, STEPS, STEPS));
    poly(ctx, lerpColor(...paints.rock, tone), cut(0, ridge.wood, gully.wood));
    if (r / px > 26) {
      // Strokes run down the rock like brush marks.
      ctx.strokeStyle = withAlpha(tone > 0.5 ? paints.rock[0] : paints.shade, tone > 0.5 ? 0.3 : 0.34);
      ctx.lineWidth = Math.max(px, r * 0.012);
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let k = 0; k < 3; k++) {
        const s = 1.6 + k * 0.75 + roll(k + 40) * 0.3;
        if (s > ridge.wood - 0.2) continue;
        const [ax, ay] = at(ridge.points, s);
        const [bx, by] = at(gully.points, Math.min(STEPS, s + 0.55));
        ctx.moveTo(mix(ax, bx, 0.12), mix(ay, by, 0.12));
        ctx.lineTo(mix(ax, bx, 0.62), mix(ay, by, 0.62) + r * 0.03);
      }
      ctx.stroke();
    }
    poly(ctx, lerpColor(...paints.snow, tone), cut(0, ridge.snow, gully.snow));
  }
  // Crest lines on the lit side.
  if (r / px > 20) {
    ctx.strokeStyle = withAlpha(paints.snow[1], 0.75);
    ctx.lineWidth = Math.max(px, r * 0.012);
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const { a, gully, points } of spines) if (!gully && Math.sin(a) > -0.3) trace(ctx, points.slice(0, 5));
    ctx.stroke();
  }
}

/** The way to the summit goes up the front in bends. */
const climb = (m: Mountain): Dot[] => {
  const bends = 7;
  return Array.from({ length: bends * 4 + 1 }, (_, i) => {
    const t = 1.12 - (i / (bends * 4)) * 1.07;
    const wave = Math.asin(Math.sin((i / 4) * Math.PI)) / (Math.PI / 2);
    return onFace(m, Math.PI / 2 + wave * 0.42 * (0.35 + 0.65 * t), t);
  });
};

const station = (m: Mountain): Dot => [m.x + m.side * m.r * 1.3, m.y + m.r * 0.52];

function drawCable(ctx: Ctx, m: Mountain, paints: Paints, px: number) {
  const [x0, y0] = station(m);
  const [x1, y1] = onFace(m, m.side < 0 ? Math.PI : 0, 0.13);
  const s = Math.max(0.03, m.r * 0.12);
  const posts = [0.36, 0.7].map((t): Dot => {
    const [gx, gy] = [mix(x0, x1, t), mix(y0, y1, t)];
    return [gx, gy];
  });
  const top = (p: Dot, h: number): Dot => [p[0], p[1] - h];
  const stops: Dot[] = [top([x0, y0], s * 0.95), ...posts.map((p) => top(p, s * 0.55)), top([x1, y1], s * 0.6)];
  for (const [gx, gy] of posts) {
    line(ctx, paints.ink, Math.max(px, s * 0.1), [[gx - s * 0.18, gy + s * 0.9], [gx, gy - s * 0.6], [gx + s * 0.18, gy + s * 0.9]]);
    line(ctx, paints.ink, Math.max(px, s * 0.1), [[gx - s * 0.25, gy - s * 0.55], [gx + s * 0.25, gy - s * 0.55]]);
  }
  ctx.strokeStyle = paints.ink;
  ctx.lineWidth = Math.max(px, s * 0.055);
  ctx.beginPath();
  for (let i = 0; i < stops.length - 1; i++) {
    const [ax, ay] = stops[i];
    const [bx, by] = stops[i + 1];
    ctx.moveTo(ax, ay);
    ctx.quadraticCurveTo((ax + bx) / 2, (ay + by) / 2 + s * 0.28, bx, by);
  }
  ctx.stroke();
  const cabin = contrastingColor(paints.rock[1], [paints.trails[0], paints.ink], 2);
  for (let i = 0; i < stops.length - 1; i++) {
    const t = [0.55, 0.42, 0.6][i];
    const [ax, ay] = stops[i];
    const [bx, by] = stops[i + 1];
    const cx = mix(ax, bx, t);
    const cy = mix(ay, by, t) + s * 0.28 * 2 * t * (1 - t);
    line(ctx, paints.ink, Math.max(px, s * 0.06), [[cx, cy], [cx, cy + s * 0.22]]);
    ctx.fillStyle = cabin;
    ctx.beginPath();
    ctx.roundRect(cx - s * 0.32, cy + s * 0.2, s * 0.64, s * 0.52, s * 0.13);
    ctx.fill();
    ctx.fillStyle = paints.pale;
    ctx.fillRect(cx - s * 0.24, cy + s * 0.28, s * 0.2, s * 0.2);
    ctx.fillRect(cx + s * 0.04, cy + s * 0.28, s * 0.2, s * 0.2);
  }
  // Stations at both ends.
  for (const [ex, ey, k] of [[x0, y0, 1], [x1, y1, 0.7]]) {
    poly(ctx, paints.pale, [[ex - s * 0.55 * k, ey + s * 0.4 * k], [ex - s * 0.55 * k, ey - s * 0.4 * k], [ex + s * 0.55 * k, ey - s * 0.4 * k], [ex + s * 0.55 * k, ey + s * 0.4 * k]]);
    ctx.fillStyle = paints.ink;
    ctx.fillRect(ex - s * 0.4 * k, ey - s * 0.18 * k, s * 0.8 * k, s * 0.3 * k);
    poly(ctx, cabin, [[ex - s * 0.72 * k, ey - s * 0.36 * k], [ex - s * 0.5 * k, ey - s * 0.72 * k], [ex + s * 0.72 * k, ey - s * 0.6 * k], [ex + s * 0.66 * k, ey - s * 0.32 * k]]);
  }
}

function drawCross(ctx: Ctx, x: number, y: number, s: number, paints: Paints, px: number) {
  const w = Math.max(1.6 * px, s * 0.15);
  for (const [color, grow] of [[paints.pale, 2.2 * px], [paints.ink, 0]] as const) {
    line(ctx, color, w + grow, [[x, y + s * 0.1], [x, y - s]], 'butt');
    line(ctx, color, w + grow, [[x - s * 0.36, y - s * 0.66], [x + s * 0.36, y - s * 0.66]], 'butt');
  }
}

// ── Things on the map ───────────────────────────────────────────────────────

function drawHut(ctx: Ctx, x: number, y: number, s: number, roof: string, paints: Paints, kind: 'hut' | 'chapel') {
  oval(ctx, withAlpha(paints.shade, 0.22), x + s * 0.25, y + s * 0.04, s * 0.95, s * 0.24);
  const wall = kind === 'chapel' ? paints.pale : lerpColor(paints.wood, paints.pale, 0.3);
  const side = lerpColor(wall, paints.shade, 0.3);
  if (kind === 'chapel') {
    poly(ctx, wall, [[x - s * 0.62, y], [x - s * 0.62, y - s * 1.2], [x - s * 0.24, y - s * 1.2], [x - s * 0.24, y]]);
    poly(ctx, roof, [[x - s * 0.7, y - s * 1.16], [x - s * 0.43, y - s * 1.95], [x - s * 0.16, y - s * 1.16]]);
    poly(ctx, paints.ink, [[x - s * 0.5, y - s * 0.75], [x - s * 0.5, y - s * 1], [x - s * 0.36, y - s * 1], [x - s * 0.36, y - s * 0.75]]);
    poly(ctx, side, [[x - s * 0.24, y], [x - s * 0.24, y - s * 0.6], [x + s * 0.75, y - s * 0.6], [x + s * 0.75, y]]);
    poly(ctx, roof, [[x - s * 0.24, y - s * 0.56], [x - s * 0.1, y - s * 1], [x + s * 0.64, y - s * 1], [x + s * 0.84, y - s * 0.56]]);
    poly(ctx, paints.ink, [[x + s * 0.1, y - s * 0.12], [x + s * 0.1, y - s * 0.42], [x + s * 0.24, y - s * 0.42], [x + s * 0.24, y - s * 0.12]]);
    return;
  }
  poly(ctx, side, [[x + s * 0.1, y], [x + s * 0.1, y - s * 0.58], [x + s * 0.88, y - s * 0.64], [x + s * 0.88, y - s * 0.08]]);
  poly(ctx, wall, [[x - s * 0.7, y - s * 0.04], [x - s * 0.7, y - s * 0.55], [x - s * 0.3, y - s * 1.05], [x + s * 0.1, y - s * 0.58], [x + s * 0.1, y]]);
  line(ctx, side, s * 0.05, [[x - s * 0.7, y - s * 0.4], [x + s * 0.1, y - s * 0.4]], 'butt');
  poly(ctx, paints.ink, [[x - s * 0.42, y - s * 0.02], [x - s * 0.42, y - s * 0.36], [x - s * 0.18, y - s * 0.36], [x - s * 0.18, y]]);
  poly(ctx, lerpColor(roof, paints.shade, 0.25), [[x - s * 0.34, y - s * 1.16], [x - s * 0.84, y - s * 0.5], [x - s * 0.74, y - s * 0.44], [x - s * 0.3, y - s]]);
  poly(ctx, roof, [[x - s * 0.34, y - s * 1.16], [x + s * 0.6, y - s * 1.2], [x + s * 1.02, y - s * 0.56], [x + s * 0.18, y - s * 0.5]]);
  poly(ctx, paints.pale, [[x + s * 0.3, y - s * 0.18], [x + s * 0.3, y - s * 0.42], [x + s * 0.52, y - s * 0.44], [x + s * 0.52, y - s * 0.2]]);
  poly(ctx, wall, [[x + s * 0.3, y - s * 1.05], [x + s * 0.3, y - s * 1.45], [x + s * 0.47, y - s * 1.45], [x + s * 0.47, y - s * 1.05]]);
}

function drawFlag(ctx: Ctx, x: number, y: number, s: number, color: string, paints: Paints, px: number) {
  line(ctx, paints.ink, Math.max(px, s * 0.07), [[x, y], [x, y - s * 1.5]]);
  poly(ctx, color, [[x, y - s * 1.5], [x + s * 0.75, y - s * 1.38], [x + s * 0.55, y - s * 1.2], [x + s * 0.75, y - s * 0.98], [x, y - s]]);
}

function drawTent(ctx: Ctx, x: number, y: number, s: number, color: string, paints: Paints) {
  oval(ctx, withAlpha(paints.shade, 0.22), x + s * 0.2, y + s * 0.03, s * 0.95, s * 0.2);
  poly(ctx, lerpColor(color, paints.shade, 0.3), [[x - s * 0.2, y - s * 0.8], [x + s * 0.62, y - s * 0.72], [x + s * 0.98, y - s * 0.1], [x + s * 0.24, y]]);
  poly(ctx, color, [[x - s * 0.76, y], [x - s * 0.2, y - s * 0.8], [x + s * 0.24, y]]);
  poly(ctx, paints.ink, [[x - s * 0.36, y], [x - s * 0.2, y - s * 0.6], [x - s * 0.02, y]]);
}

/** A post with two arrows, as at a fork. The arrows carry stripes in place of words. */
function drawSign(ctx: Ctx, x: number, y: number, s: number, paints: Paints, px: number) {
  const board = contrastingColor(paints.ground, [paints.trails[1], paints.pale, paints.ink], 1.6);
  oval(ctx, withAlpha(paints.shade, 0.22), x + s * 0.12, y, s * 0.3, s * 0.09);
  line(ctx, paints.ink, Math.max(px, s * 0.13), [[x, y], [x, y - s * 1.4]], 'butt');
  for (const [dy, way] of [[-1.3, 1], [-0.86, -1]]) {
    const top = y + dy * s;
    poly(ctx, board, [[x - way * s * 0.35, top], [x + way * s * 0.5, top], [x + way * s * 0.76, top + s * 0.17], [x + way * s * 0.5, top + s * 0.34], [x - way * s * 0.35, top + s * 0.34]]);
    line(ctx, paints.ink, Math.max(0.8 * px, s * 0.06), [[x - way * s * 0.2, top + s * 0.17], [x + way * s * 0.4, top + s * 0.17]], 'butt');
  }
}

function drawCow(ctx: Ctx, x: number, y: number, s: number, way: number, paints: Paints, brown: boolean) {
  const coat = brown ? lerpColor(paints.wood, paints.ink, 0.2) : paints.pale;
  const spot = brown ? paints.pale : paints.ink;
  oval(ctx, withAlpha(paints.shade, 0.22), x, y, s * 0.62, s * 0.13);
  for (const lx of [-0.36, -0.24, 0.26, 0.38]) line(ctx, lerpColor(coat, paints.shade, 0.2), s * 0.12, [[x + lx * s, y - s * 0.3], [x + lx * s, y - s * 0.02]], 'butt');
  ctx.fillStyle = coat;
  ctx.beginPath();
  ctx.roundRect(x - s * 0.5, y - s * 0.72, s, s * 0.48, s * 0.17);
  ctx.fill();
  oval(ctx, spot, x - way * s * 0.12, y - s * 0.55, s * 0.17, s * 0.13);
  oval(ctx, spot, x + way * s * 0.24, y - s * 0.42, s * 0.1, s * 0.09);
  oval(ctx, coat, x + way * s * 0.66, y - s * 0.62, s * 0.2, s * 0.15, way * 0.5);
  oval(ctx, spot, x + way * s * 0.79, y - s * 0.55, s * 0.08, s * 0.08);
  line(ctx, paints.ink, s * 0.05, [[x + way * s * 0.54, y - s * 0.73], [x + way * s * 0.56, y - s * 0.88]]);
  line(ctx, coat, s * 0.05, [[x - way * s * 0.5, y - s * 0.62], [x - way * s * 0.6, y - s * 0.3]]);
}

function drawGoat(ctx: Ctx, x: number, y: number, s: number, way: number, paints: Paints) {
  const coat = lerpColor(paints.pale, paints.wood, 0.12);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(way, 1);
  const shape = () => {
    ctx.beginPath();
    trace(ctx, [[-0.5, -0.62], [-0.36, -0.76], [0.26, -0.72], [0.44, -1.02], [0.74, -0.96], [0.8, -0.82], [0.58, -0.78], [0.46, -0.4], [0.42, 0], [0.32, 0], [0.28, -0.34], [0.18, 0], [0.09, 0], [0.12, -0.36], [-0.22, -0.36], [-0.26, 0], [-0.36, 0], [-0.36, -0.32], [-0.48, 0], [-0.58, 0], [-0.48, -0.4]].map(([a, b]): Dot => [a * s, b * s]));
    ctx.closePath();
  };
  ctx.lineJoin = 'round';
  ctx.strokeStyle = paints.ink;
  ctx.lineWidth = s * 0.14;
  shape();
  ctx.stroke();
  ctx.fillStyle = coat;
  ctx.fill();
  ctx.lineWidth = s * 0.09;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(s * 0.5, -s * 1);
  ctx.quadraticCurveTo(s * 0.44, -s * 1.42, s * 0.12, -s * 1.36);
  ctx.moveTo(s * 0.72, -s * 0.8);
  ctx.lineTo(s * 0.7, -s * 0.62);
  ctx.stroke();
  ctx.restore();
}

function drawWalker(ctx: Ctx, x: number, y: number, h: number, way: number, looks: readonly number[], paints: Paints, cheer = false) {
  const coat = contrastingColor(paints.ground, [pick(paints.coats, looks[0]), paints.pale, paints.ink], 1.35);
  const pack = contrastingColor(coat, [pick(paints.coats, looks[1]), paints.ink, paints.pale], 1.4);
  const skin = contrastingColor(coat, [pick(paints.skins, looks[2]), ...paints.skins], 1.6);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(way * h, h);
  oval(ctx, withAlpha(paints.shade, 0.25), 0.1, 0, 0.3, 0.07);
  line(ctx, paints.ink, 0.1, [[0, -0.42], [0.13, -0.22], [0.16, -0.02], [0.24, -0.02]]);
  line(ctx, paints.ink, 0.1, [[-0.02, -0.42], [-0.08, -0.2], [-0.19, -0.02], [-0.12, -0.01]]);
  line(ctx, pack, 0.22, [[-0.17, -0.7], [-0.16, -0.5]]);
  line(ctx, coat, 0.21, [[0.02, -0.7], [0, -0.45]]);
  if (cheer) {
    line(ctx, coat, 0.075, [[0.02, -0.72], [0.22, -0.86], [0.27, -1.08]]);
    line(ctx, coat, 0.075, [[0, -0.72], [-0.2, -0.88], [-0.25, -1.08]]);
  } else {
    line(ctx, paints.ink, 0.035, [[0.3, -0.62], [0.42, 0]]);
    line(ctx, coat, 0.075, [[0.03, -0.7], [0.15, -0.56], [0.3, -0.6]]);
  }
  oval(ctx, skin, 0.05, -0.9, 0.115);
  const hat = pick(withoutColor(paints.coats, coat), looks[3]);
  ctx.fillStyle = hat;
  ctx.beginPath();
  ctx.arc(0.04, -0.93, 0.125, Math.PI, TAU);
  ctx.fill();
  line(ctx, hat, 0.045, [[-0.1, -0.93], [0.22, -0.92]]);
  ctx.restore();
}

function drawBridge(ctx: Ctx, x: number, y: number, dx: number, dy: number, s: number, paints: Paints, px: number) {
  const d = Math.hypot(dx, dy) || 1;
  // Bridges are drawn from left to right, so that the rail lies on the near side.
  const [ux, uy] = dx < 0 ? [-dx / d, -dy / d] : [dx / d, dy / d];
  const p = (t: number, lift: number): Dot => [x + ux * t * s, y + uy * t * s - (lift + 0.42 * (1 - t * t)) * s];
  const arc = (lift: number, from = -1, to = 1) => Array.from({ length: 9 }, (_, i) => p(mix(from, to, i / 8), lift));
  const deck = lerpColor(paints.wood, paints.pale, 0.4);
  poly(ctx, withAlpha(paints.shade, 0.3), [...arc(-0.42).map(([a, b]): Dot => [a, b + s * 0.16]), ...arc(-0.62).reverse().map(([a, b]): Dot => [a, y + (b - y) * 0.4 + s * 0.3])]);
  poly(ctx, deck, [...arc(0.2), ...arc(-0.22).reverse()]);
  ctx.strokeStyle = lerpColor(paints.wood, paints.ink, 0.45);
  ctx.lineWidth = Math.max(0.8 * px, s * 0.05);
  ctx.lineCap = 'butt';
  ctx.beginPath();
  for (let i = -4; i <= 4; i++) trace(ctx, [p(i / 4.5, 0.2), p(i / 4.5, -0.22)]);
  ctx.stroke();
  for (const side of [0.2, -0.22]) {
    for (const t of [-0.95, -0.32, 0.32, 0.95]) line(ctx, paints.ink, Math.max(px, s * 0.08), [p(t, side), p(t, side + 0.4)], 'butt');
    line(ctx, paints.ink, Math.max(px, s * 0.09), arc(side + 0.38, -0.98, 0.98));
  }
}

function drawEagle(ctx: Ctx, x: number, y: number, s: number, turn: number, paints: Paints) {
  const feather = contrastingColor(paints.ground, [lerpColor(paints.wood, paints.ink, 0.55), paints.pale], 2);
  const body = (color: string) => {
    // Seen from above, head along +x: broad wings with spread finger feathers.
    ctx.fillStyle = color;
    ctx.beginPath();
    trace(ctx, [[0.36, 0.08], [0.24, 0.16], [0.3, 0.5], [0.22, 0.86], [0.12, 1.22], [0.04, 1.1], [-0.04, 1.24], [-0.09, 1.08], [-0.19, 1.18], [-0.2, 0.96], [-0.3, 0.98], [-0.24, 0.6], [-0.16, 0.14], [-0.36, 0.12], [-0.72, 0.24]].map(([a, b]): Dot => [a * s, b * s]));
    ctx.lineTo(-s * 0.72, -s * 0.24);
    for (const [a, b] of [[-0.36, 0.12], [-0.16, 0.14], [-0.24, 0.6], [-0.3, 0.98], [-0.2, 0.96], [-0.19, 1.18], [-0.09, 1.08], [-0.04, 1.24], [0.04, 1.1], [0.12, 1.22], [0.22, 0.86], [0.3, 0.5], [0.24, 0.16], [0.36, 0.08]]) ctx.lineTo(a * s, -b * s);
    ctx.fill();
  };
  for (const [dx, dy, color] of [[s * 0.7, s * 1.5, withAlpha(paints.shade, 0.2)], [0, 0, feather]] as const) {
    ctx.save();
    ctx.translate(x + dx, y + dy);
    ctx.rotate(turn);
    body(color);
    ctx.restore();
  }
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  const light = contrastingColor(feather, [paints.pale, paints.ink], 2);
  oval(ctx, light, s * 0.36, 0, s * 0.15, s * 0.11);
  poly(ctx, light, [[-s * 0.5, -s * 0.17], [-s * 0.72, -s * 0.24], [-s * 0.72, s * 0.24], [-s * 0.5, s * 0.17]]);
  for (const side of [-1, 1]) line(ctx, lerpColor(feather, light, 0.35), s * 0.06, [[s * 0.06, side * s * 0.2], [s * 0.1, side * s * 0.55], [s * 0.02, side * s * 0.92]]);
  ctx.restore();
}

interface Tree {
  x: number;
  y: number;
  s: number;
  round: boolean;
  tone: number;
}

function drawTrees(ctx: Ctx, trees: readonly Tree[], paints: Paints, px: number) {
  if (trees.length === 0) return;
  const fine = trees[0].s > 6 * px;
  ctx.fillStyle = withAlpha(paints.shade, 0.2);
  ctx.beginPath();
  for (const { x, y, s } of trees) {
    ctx.moveTo(x + s * 0.9, y);
    ctx.ellipse(x + s * 0.28, y, s * 0.6, s * 0.2, 0, 0, TAU);
  }
  ctx.fill();
  if (!fine) {
    for (const [color, side] of [[paints.leaf, -1], [paints.leafDark, 1]] as const) {
      ctx.fillStyle = color;
      ctx.beginPath();
      for (const { x, y, s } of trees) {
        ctx.moveTo(x, y - s * 1.7);
        ctx.lineTo(x + side * s * 0.52, y);
        ctx.lineTo(x, y);
      }
      ctx.fill();
    }
    return;
  }
  for (const { x, y, s, round, tone } of trees) {
    const body = lerpColor(paints.leaf, tone > 0.5 ? paints.leafDark : paints.leafLight, Math.abs(tone - 0.5) * 0.7);
    const dark = lerpColor(body, paints.leafDark, 0.72);
    line(ctx, lerpColor(paints.wood, paints.ink, 0.5), s * 0.14, [[x, y], [x, y - s * 0.3]], 'butt');
    if (round) {
      oval(ctx, dark, x + s * 0.05, y - s * 0.72, s * 0.52, s * 0.55);
      oval(ctx, body, x - s * 0.06, y - s * 0.79, s * 0.42, s * 0.45);
      oval(ctx, lerpColor(body, paints.leafLight, 0.6), x - s * 0.17, y - s * 0.92, s * 0.18, s * 0.17);
      continue;
    }
    for (const [low, high, w] of [[0.16, 1.05, 0.54], [0.62, 1.45, 0.42], [1.05, 1.86, 0.29]]) {
      poly(ctx, dark, [[x, y - s * high], [x + s * w, y - s * low], [x, y - s * (low - 0.05)]]);
      poly(ctx, body, [[x, y - s * high], [x - s * w, y - s * low], [x, y - s * (low - 0.05)]]);
    }
  }
}

// ── Trails ──────────────────────────────────────────────────────────────────

type PlaceKind = 'hut' | 'chapel' | 'tent' | 'fork' | 'cows' | 'station' | 'foot';

interface Place {
  x: number;
  y: number;
  kind: PlaceKind;
  looks: readonly number[];
}

interface Obstacle {
  x: number;
  y: number;
  r: number;
}

/** Bends a straight way until it runs around the mountains and lakes. */
function routeAround(from: Dot, to: Dot, obstacles: readonly Obstacle[], bend: number): Dot[] {
  const d = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const count = Math.max(6, Math.ceil(d / 0.028));
  const [nx, ny] = [-(to[1] - from[1]) / d, (to[0] - from[0]) / d];
  let points = Array.from({ length: count + 1 }, (_, i): Dot => {
    const t = i / count;
    const sway = Math.sin(t * Math.PI) * bend * d + Math.sin(t * TAU * Math.max(1, Math.round(d / 0.3))) * 0.016 * Math.sin(t * Math.PI);
    return [mix(from[0], to[0], t) + nx * sway, mix(from[1], to[1], t) + ny * sway];
  });
  const near = obstacles.filter((o) => Math.hypot(o.x - (from[0] + to[0]) / 2, o.y - (from[1] + to[1]) / 2) < d / 2 + o.r + 0.1);
  for (let pass = 0; pass < 7 && near.length > 0; pass++) {
    points = points.map(([x, y], i): Dot => {
      if (i === 0 || i === count) return [x, y];
      for (const o of near) {
        const [ox, oy] = [x - o.x, (y - o.y) / 0.8];
        const far = Math.hypot(ox, oy) || 1e-6;
        if (far >= o.r) continue;
        x = o.x + (ox / far) * o.r;
        y = o.y + (oy / far) * o.r * 0.8;
      }
      return [x, y];
    });
    points = points.map(([x, y], i): Dot => (i === 0 || i === count ? [x, y] : [(points[i - 1][0] + points[i + 1][0] + 2 * x) / 4, (points[i - 1][1] + points[i + 1][1] + 2 * y) / 4]));
  }
  return points;
}

/** Looks up things by place, so that a wide banner does not compare everything with everything. */
function placeIndex<T extends { x: number; y: number }>(items: readonly T[], cell: number) {
  const cells = new Map<string, T[]>();
  for (const item of items) {
    const key = `${Math.floor(item.x / cell)},${Math.floor(item.y / cell)}`;
    const list = cells.get(key);
    if (list) list.push(item);
    else cells.set(key, [item]);
  }
  return (x: number, y: number): T[] => {
    const [cx, cy] = [Math.floor(x / cell), Math.floor(y / cell)];
    return [-1, 0, 1].flatMap((dy) => [-1, 0, 1].flatMap((dx) => cells.get(`${cx + dx},${cy + dy}`) ?? []));
  };
}

/** Tells whether a spot lies on something that was marked, such as a trail. */
function markedGround(cell: number) {
  const cells = new Set<number>();
  const key = (cx: number, cy: number) => (cx + 32768) * 65536 + cy + 32768;
  return {
    mark: (x: number, y: number) => cells.add(key(Math.round(x / cell), Math.round(y / cell))),
    has: (x: number, y: number) => {
      const [cx, cy] = [Math.floor(x / cell), Math.floor(y / cell)];
      return cells.has(key(cx, cy)) || cells.has(key(cx + 1, cy)) || cells.has(key(cx, cy + 1)) || cells.has(key(cx + 1, cy + 1));
    },
  };
}

// scheme-mode: semantic — meadows, trees, water, rock and roofs take the palette colour nearest to their natural hue; light and dark faces mix it with the lightest and darkest colour
export const mountainTrailMap: PatternGenerator = {
  name: 'mountain-trail-map',
  displayName: 'Mountain Trail Map',
  description:
    'A painted hiking map: mountains in relief with snow and summit crosses, forests, lakes and rivers, dashed trails that bend around the slopes, huts, cable cars, bridges, goats and walkers with backpacks. Alps, outdoor, travel.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const reliefScale = getParam(options, paramDefs, 'reliefScale');
    const trails = getParam(options, paramDefs, 'trails');
    const details = getParam(options, paramDefs, 'details');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.min(width, height) / granularity;
    const px = 1 / unit;

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const bright = withoutColor(withoutColor(fgColors, ink), pale);
    const night = contrastRatio(bg, '#000000') < 4;
    const shade = lerpColor(ink, '#000000', 0.45);
    const green = nearestHue(bright, 118);
    const stone = nearestHue(withoutColor(bright, green), 262);
    const blue = nearestHue(bright, 205);
    const earth = nearestHue(bright, 28);
    const red = nearestHue(bright, 5);
    const ground = night ? lerpColor(lerpColor(green, ink, 0.62), pale, 0.05) : lerpColor(green, pale, 0.52);
    const waterBase = night ? lerpColor(blue, pale, 0.12) : lerpColor(blue, pale, 0.18);
    const strong = (color: string, second: string) => contrastingColor(ground, [color, lerpColor(color, night ? pale : ink, 0.35), second, night ? pale : ink], 2.1);
    const paints: Paints = {
      pale,
      ink,
      shade,
      ground,
      meadow: night ? lerpColor(ground, green, 0.24) : lerpColor(ground, pale, 0.42),
      leaf: night ? lerpColor(green, ink, 0.34) : lerpColor(green, ink, 0.24),
      leafLight: night ? lerpColor(green, pale, 0.1) : lerpColor(green, pale, 0.12),
      leafDark: night ? lerpColor(green, shade, 0.72) : lerpColor(green, ink, 0.62),
      rock: [lerpColor(lerpColor(stone, ink, 0.56), pale, 0.08), lerpColor(lerpColor(stone, earth, 0.3), pale, 0.62)],
      slope: [lerpColor(green, ink, 0.5), night ? lerpColor(green, pale, 0.12) : lerpColor(green, pale, 0.26)],
      snow: [lerpColor(lerpColor(stone, blue, 0.5), pale, 0.58), lerpColor(pale, '#ffffff', 0.65)],
      water: contrastingColor(ground, [waterBase, lerpColor(waterBase, ink, 0.35), lerpColor(waterBase, pale, 0.5)], 1.3),
      foam: '',
      wood: earth,
      roofs: [strong(red, ink), strong(nearestHue(bright, 300), ink), strong(earth, ink)],
      coats: bright.concat(pale),
      skins: hasWarmth(fgColors) ? ['#f2c9a0', '#c98d5f', '#8a5a3c', '#e8b48a'] : [lerpColor(pale, ink, 0.12), lerpColor(pale, ink, 0.45), lerpColor(pale, ink, 0.7)],
      trails: [strong(red, ink), strong(nearestHue(bright, 45), pale), strong(nearestHue(bright, 285), ink)],
    };
    paints.foam = contrastingColor(paints.water, [lerpColor(paints.water, pale, 0.65), pale, ink], 1.4);

    // One great mountain stands near the middle. A river runs past it on one side.
    const first = forkRand(rand);
    const [hx, hy, hr, hside, lakeRoll, creaseX, creaseY] = rolls(first, 7);
    const flip = hside < 0.5 ? -1 : 1;
    const hero = { x: -flip * mix(0.02, 0.2, hx), y: mix(0.13, 0.22, hy), r: mix(0.33, 0.37, hr) * mix(1, reliefScale, 0.8) };
    const streams = forkPlaces(rand);
    const lakesOf = forkPlaces(rand);
    const river = (k: number) => {
      const [a, b, c] = rolls(streams(k, 0), 3);
      return (y: number) => flip * 0.7 + k * RIVER_STEP + (c - 0.5) * 0.12 + 0.12 * Math.sin(y * 2.3 + a * TAU) + 0.05 * Math.sin(y * 6.1 + b * TAU) + 0.02 * Math.sin(y * 15.7 + c * TAU);
    };
    // Trails need the land beyond the edges, or they would change with the size of the picture.
    const margin = 1.3;
    const halfW = width / 2 / unit;
    const halfH = height / 2 / unit;
    const riverList: { k: number; at: (y: number) => number }[] = [];
    for (let k = Math.floor((-halfW - margin - 1) / RIVER_STEP); k <= Math.ceil((halfW + margin + 1) / RIVER_STEP); k++) riverList.push({ k, at: river(k) });
    const lakes: (Obstacle & { ry: number; rand: Rand })[] = [];
    for (const { k, at } of riverList) {
      for (let j = Math.floor((-halfH - margin) / 1.24) - 1; j <= Math.ceil((halfH + margin) / 1.24); j++) {
        const own = lakesOf(k, j);
        const [a, b] = rolls(own, 2);
        const y = j * 1.24 + (k === 0 ? mix(0.18, 0.3, lakeRoll) : (((k * 0.37) % 1) + 1) % 1) + (k === 0 && j === 0 ? 0 : (a - 0.5) * 0.3);
        const r = mix(0.14, 0.2, b);
        lakes.push({ x: at(y), y, r, ry: r * mix(0.5, 0.62, a), rand: own });
      }
    }
    const lakesAt = placeIndex(lakes, 0.65);
    /** Distance to the closest river. Rivers sway by less than half of their spacing. */
    const riverX = (x: number, y: number) => {
      const k = Math.round((x - flip * 0.7) / RIVER_STEP) - riverList[0].k;
      return riverList.slice(Math.max(0, k - 1), k + 2).reduce((best, { at }) => Math.min(best, Math.abs(at(y) - x)), 9);
    };

    const wide = { width: width + 2 * margin * unit, height: height + 2 * margin * unit };
    const sized = 0.23 * mix(1, reliefScale, 0.8);
    const tossed = tossLayout(rand, {
      ...wide,
      granularity: Math.min(wide.width, wide.height) / unit,
      gap: 0.012,
      tiers: [
        { radius: sized, jitter: 0.2 },
        { radius: 0.13 * mix(1, reliefScale, 0.7), jitter: 0.2, fill: 0.7 },
        { radius: 0.06, jitter: 0.1, fill: 0.62 },
        { radius: 0.066, jitter: 0.25, fill: 0.95 },
        { radius: 0.036, jitter: 0.25, fill: 0.7 },
      ],
      accept: (cx, cy, cr) => {
        const [x, y, r] = [(cx - wide.width / 2) / unit, (cy - wide.height / 2) / unit, cr / unit];
        const hill = r > 0.095;
        if (Math.hypot(x - hero.x, (y - hero.y + hero.r * 0.1) / (hill ? 0.95 : 0.82)) < hero.r * 1.06 + r * 0.92) return false;
        if (lakesAt(x, y).some((lake) => Math.hypot(x - lake.x, (y - lake.y) / 0.72) < lake.r + r * 1.02)) return false;
        return Math.min(riverX(x, y), riverX(x, y + r * 0.5), riverX(x, y - r * 0.8)) > r * (hill ? 0.92 : 0.7) + 0.02;
      },
    }).map((item) => ({ x: (item.x - wide.width / 2) / unit, y: (item.y - wide.height / 2) / unit, r: item.r / unit, tier: item.tier, rand: item.rand }));

    const mountains: Mountain[] = [];
    const obstacles: Obstacle[] = lakes.map(({ x, y, r }) => ({ x, y, r: r * 1.16 }));
    const places: Place[] = [];
    const clumps: { x: number; y: number; r: number; rand: Rand }[] = [];
    const addMassif = (x: number, y: number, r: number, own: Rand, great: boolean) => {
      const [tall, sideRoll, cableRoll, climbRoll, a, b, c, d] = rolls(own, 8);
      const side = great ? -flip : sideRoll < 0.5 ? -1 : 1;
      const main: Mountain = { x, y: y + r * 0.18, r: r * 0.92, height: r * mix(1, 1.2, tall) * reliefScale ** 0.6, rand: forkRand(own), main: true, cable: great ? 0 : cableRoll, side, climbed: great || climbRoll < 0.55 };
      const shoulder = (dx: number, dy: number, k: number, roll: number): Mountain => {
        const pr = r * k;
        return { x: x + dx * r, y: y + dy * r, r: pr, height: pr * mix(1, 1.25, roll) * reliefScale ** 0.6, rand: forkRand(own), main: false, cable: 1, side, climbed: false };
      };
      const others = [shoulder(side * 0.62, -0.16 + a * 0.14, mix(0.5, 0.62, b), a), shoulder(-side * 0.6, -0.02 - c * 0.2, mix(0.42, 0.56, d), c)];
      mountains.push(main, ...(r > 0.17 ? others : []));
      obstacles.push({ x, y: y - r * 0.05, r: r * 1.16 });
      if (r > 0.17) {
        if (main.cable < 0.4) {
          const [sx, sy] = station(main);
          places.push({ x: sx, y: sy + 0.022, kind: 'station', looks: [a, b, c, d] });
        }
        if (main.climbed) {
          const [fx, fy] = climb(main)[0];
          places.push({ x: fx, y: fy, kind: 'foot', looks: [a, b, c, d] });
        }
      }
    };
    addMassif(hero.x, hero.y, hero.r, first, true);
    for (const item of tossed) {
      if (item.tier < 2) addMassif(item.x, item.y, item.r, item.rand, false);
      else if (item.tier >= 3) clumps.push(item);
      else {
        const looks = rolls(item.rand, 5);
        const kind = pick<PlaceKind>(['hut', 'hut', 'fork', 'chapel', 'tent', 'hut', 'cows', 'fork'], looks[4]);
        if (!places.some((p) => (p.kind === 'foot' || p.kind === 'station') && Math.hypot(p.x - item.x, p.y - item.y) < 0.12)) places.push({ x: item.x, y: item.y, kind, looks });
      }
    }

    // Trails join each place with its closest neighbours, so the net holds together.
    const ways: { points: Dot[]; color: string; roll: number; length: number }[] = [];
    const longest = 0.62;
    const placesAt = placeIndex(places, longest);
    const obstaclesAt = placeIndex(obstacles, 1);
    const nearOf = places.map((p) => placesAt(p.x, p.y).filter((q) => q !== p && Math.abs(p.x - q.x) < longest && Math.hypot(p.x - q.x, p.y - q.y) < longest));
    places.forEach((p, i) => {
      for (const q of nearOf[i]) {
        if (q.x < p.x || (q.x === p.x && q.y < p.y)) continue;
        const d = Math.hypot(p.x - q.x, p.y - q.y);
        if (nearOf[i].some((o) => o !== q && Math.hypot(o.x - p.x, o.y - p.y) < d && Math.hypot(o.x - q.x, o.y - q.y) < d)) continue;
        const roll = (p.looks[0] + q.looks[1] * 0.73 + p.looks[3] * 0.31) % 1;
        // A few trails drop out of the net first, the short ones stay.
        const kept = [p.kind, q.kind].some((kind) => kind === 'foot' || kind === 'station');
        if (d > 0.16 && !kept && roll > 0.34 + trails * 0.7) continue;
        if (Math.max(Math.min(Math.abs(p.x), Math.abs(q.x)) - halfW, Math.min(Math.abs(p.y), Math.abs(q.y)) - halfH) > 0.4) continue;
        const points = routeAround([p.x, p.y], [q.x, q.y], obstaclesAt((p.x + q.x) / 2, (p.y + q.y) / 2).filter((o) => Math.hypot(o.x - p.x, o.y - p.y) > o.r * 0.6 || o.r < 0.05), (q.looks[2] - 0.5) * 0.3);
        ways.push({ points, color: paints.trails[Math.floor(((p.looks[2] + q.looks[3]) % 1) * 3)], roll, length: d });
      }
    });
    const busy = markedGround(0.034);
    for (const { points } of ways) for (const [x, y] of points) busy.mark(x, y);
    for (const { x, y, kind } of places) {
      const reach = kind === 'fork' || kind === 'foot' ? 1 : 2;
      for (let i = -reach; i <= reach; i++) for (let j = -reach; j <= 0; j++) busy.mark(x + i * 0.034, y + j * 0.034);
    }

    const seen = (x: number, y: number, r: number) => Math.abs(x) < halfW + r && Math.abs(y) < halfH + r;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);

    // ── Ground: meadows, rivers and lakes ──
    ctx.fillStyle = ground;
    ctx.fillRect(-halfW, -halfH, halfW * 2, halfH * 2);
    const fields = forkPlaces(rand);
    for (let row = Math.floor(-halfH / 0.3) - 1; row <= Math.ceil(halfH / 0.3); row++) {
      for (let col = Math.floor(-halfW / 0.36) - 1; col <= Math.ceil(halfW / 0.36); col++) {
        const own = fields(col, row);
        const [a, b, c, d] = rolls(own, 4);
        const blob = blobPoints(own, { x: (col + a) * 0.36, y: (row + b) * 0.3, rx: mix(0.12, 0.24, c), ry: mix(0.05, 0.1, d), points: 8, irregularity: 0.24 });
        ctx.fillStyle = d < 0.62 ? withAlpha(paints.meadow, 0.75) : withAlpha(paints.leaf, 0.14);
        ctx.beginPath();
        traceClosedPath(ctx, blob);
        ctx.fill();
      }
    }
    const bank = lerpColor(ground, shade, 0.28);
    for (const { at } of riverList) {
      const course: Dot[] = [];
      for (let y = -halfH - 0.1; y <= halfH + 0.12; y += Math.max(0.02, 3 * px)) course.push([at(y), y]);
      if (!course.some(([x]) => Math.abs(x) < halfW + 0.1)) continue;
      // Streams swell and shrink on their way.
      const shores = (grow: number): Dot[] => {
        const breadth = (y: number) => 0.0165 + 0.006 * Math.sin(y * 9.3 + at(0) * 9) + 0.003 * Math.sin(y * 23) + grow;
        return [...course.map(([x, y]): Dot => [x - breadth(y), y]), ...course.map(([x, y]): Dot => [x + breadth(y + 0.05), y]).reverse()];
      };
      poly(ctx, bank, shores(0.0055));
      poly(ctx, paints.water, shores(0));
      if (unit > 180) {
        ctx.strokeStyle = paints.foam;
        ctx.lineWidth = Math.max(px, 0.0032);
        ctx.lineCap = 'round';
        ctx.beginPath();
        for (let y = Math.floor(-halfH / 0.055) * 0.055; y < halfH; y += 0.055) {
          const sway = Math.sin(y * 71) * 0.008;
          ctx.moveTo(at(y) + sway, y);
          ctx.quadraticCurveTo(at(y + 0.01) + sway + 0.005, y + 0.01, at(y + 0.022) + sway - 0.001, y + 0.022);
        }
        ctx.stroke();
      }
    }
    for (const lake of lakes) {
      if (!seen(lake.x, lake.y, lake.r * 1.3)) continue;
      const shore = blobPoints(lake.rand, { x: 0, y: 0, rx: lake.r, ry: lake.ry, points: 9, irregularity: 0.18 });
      const ring = (k: number, color: string, dy = 0) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        traceClosedPath(ctx, shore.map((p) => ({ x: lake.x + p.x * k, y: lake.y + p.y * k + dy })));
        ctx.fill();
      };
      ring(1.07, bank, -0.004);
      ring(1, lerpColor(paints.water, paints.foam, 0.4));
      ring(0.9, paints.water, 0.003);
      ring(0.6, lerpColor(paints.water, ink, 0.12), 0.004);
      if (unit < 90) continue;
      ctx.strokeStyle = paints.foam;
      ctx.lineWidth = Math.max(px, 0.0035);
      ctx.lineCap = 'round';
      ctx.beginPath();
      const waves = rolls(forkRand(lake.rand), 12);
      for (let i = 0; i < 6; i++) {
        const wx = lake.x + (waves[i] - 0.5) * lake.r * 1.1;
        const wy = lake.y + (((i + waves[i + 6]) / 6) - 0.5) * lake.ry * 1.3;
        ctx.moveTo(wx - 0.016, wy);
        ctx.quadraticCurveTo(wx - 0.008, wy - 0.007, wx, wy);
        ctx.quadraticCurveTo(wx + 0.008, wy + 0.005, wx + 0.016, wy);
      }
      ctx.stroke();
      const s = 0.034;
      if (waves[0] < 0.35 + details * 0.65) {
        const [bx, by] = [lake.x - lake.r * 0.22, lake.y + lake.ry * 0.1];
        poly(ctx, pale, [[bx + s * 0.06, by - s * 0.2], [bx + s * 0.06, by - s * 1.6], [bx + s * 0.75, by - s * 0.28]]);
        poly(ctx, paints.trails[0], [[bx - s * 0.06, by - s * 0.25], [bx - s * 0.06, by - s * 1.35], [bx - s * 0.5, by - s * 0.3]]);
        poly(ctx, ink, [[bx - s * 0.7, by - s * 0.18], [bx + s * 0.8, by - s * 0.18], [bx + s * 0.5, by + s * 0.16], [bx - s * 0.48, by + s * 0.16]]);
      }
    }

    // ── Trails ──
    const dashed = (points: readonly Dot[], color: string, w: number) => {
      line(ctx, withAlpha(night ? shade : pale, 0.72), Math.max(w * 1.9, 3.4 * px), points);
      ctx.setLineDash([w * 2.5, w * 2]);
      line(ctx, color, Math.max(w, 1.5 * px), points, 'butt');
      ctx.setLineDash([]);
    };
    const trailWidth = 0.0095;
    for (const { points, color } of ways) if (points.some(([x, y]) => seen(x, y, 0.05))) dashed(points, color, trailWidth);
    const bridges: { x: number; y: number; dx: number; dy: number }[] = [];
    for (const { points } of ways) {
      for (const { k, at } of riverList) {
        if (Math.abs(points[0][0] - flip * 0.7 - k * RIVER_STEP) > 1.6) continue;
        for (let i = 1; i < points.length - 1; i++) {
          const [a, b] = [points[i - 1], points[i]];
          if (Math.sign(a[0] - at(a[1])) === Math.sign(b[0] - at(b[1]))) continue;
          const [p, q] = [points[Math.max(0, i - 3)], points[Math.min(points.length - 1, i + 2)]];
          if (lakes.some((lake) => Math.hypot(b[0] - lake.x, (b[1] - lake.y) * 1.6) < lake.r)) continue;
          bridges.push({ x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, dx: q[0] - p[0], dy: q[1] - p[1] });
        }
      }
    }

    // ── Everything that stands up, from far to near ──
    const stack: { y: number; draw: () => void }[] = [];
    const add = (x: number, y: number, r: number, draw: () => void) => {
      if (seen(x, y, r)) stack.push({ y, draw });
    };
    const contrast = mix(0.85, 1.3, (reliefScale - 0.7) / 0.7);
    const showSmall = unit > 80;
    for (const m of mountains) {
      add(m.x, m.y + m.r * 0.3, m.r * 1.7 + 0.1, () => {
        drawMountain(ctx, m, paints, px, contrast);
        const extras = forkRand(m.rand);
        const [goatRoll, goatSide, crossRoll, cheerRoll, ...looks] = rolls(extras, 16);
        if (!m.main) return;
        const [topX, topY] = onFace(m, 0, 0);
        const s = Math.max(0.028, m.r * 0.13);
        if (m.r > 0.15 && m.climbed && trails > 0.35) {
          const path = climb(m);
          dashed(path, paints.trails[0], trailWidth * 0.86);
          if (showSmall) {
            for (const [i, at] of [[0, 5], [1, 13]] as const) {
              if (looks[i] > trails) continue;
              drawWalker(ctx, path[at][0], path[at][1], 0.05, path[at + 1][0] > path[at][0] ? 1 : -1, looks.slice(i * 4, i * 4 + 4), paints);
            }
          }
        }
        if (m.r > 0.15 && m.cable < 0.4 && showSmall) drawCable(ctx, m, paints, px);
        if (m.r > 0.15 && (m.climbed || crossRoll < 0.6)) drawCross(ctx, topX, topY, s * 1.25, paints, px);
        if (showSmall && m.r > 0.15 && m.climbed && cheerRoll < 0.3 + trails * 0.6) drawWalker(ctx, topX + m.side * 0.034, topY + 0.012, 0.048, -m.side, looks.slice(8, 12), paints, true);
        if (showSmall && m.r > 0.11 && goatRoll < details * 1.05) {
          const way = goatSide < 0.5 ? -1 : 1;
          const [gx, gy] = onFace(m, Math.PI / 2 - way * 0.95, 0.52);
          drawGoat(ctx, gx, gy, 0.034, way, paints);
          if (goatRoll < details * 0.6) {
            const [kx, ky] = onFace(m, Math.PI / 2 - way * 0.86, 0.72);
            drawGoat(ctx, kx, ky, 0.024, -way, paints);
          }
        }
      });
    }
    for (const clump of clumps) {
      const list: Tree[] = [];
      const [size, roundRoll, count] = rolls(clump.rand, 3);
      const spots = rolls(clump.rand, 20 * 4);
      for (let i = 0; i < Math.round(mix(10, 20, count) * Math.min(1, (clump.r / 0.066) ** 1.4)); i++) {
        const [a, d, s, tone] = spots.slice(i * 4, i * 4 + 4);
        const x = clump.x + Math.cos(a * TAU) * Math.sqrt(d) * clump.r * 1.35;
        const y = clump.y + Math.sin(a * TAU) * Math.sqrt(d) * clump.r * 0.95;
        if (busy.has(x, y) || busy.has(x, y - 0.03) || riverX(x, y) < 0.03) continue;
        list.push({ x, y, s: mix(0.024, 0.034, size) * mix(0.8, 1.15, s), round: roundRoll < 0.24, tone });
      }
      list.sort((p, q) => p.y - q.y);
      add(clump.x, clump.y + clump.r * 0.5, clump.r * 2, () => drawTrees(ctx, list, paints, px));
    }
    for (const { x, y, dx, dy } of bridges) add(x, y, 0.1, () => drawBridge(ctx, x, y, dx, dy, 0.042, paints, px));
    if (showSmall) {
      for (const { x, y, kind, looks } of places) {
        const s = 0.043;
        const roof = pick(paints.roofs, looks[1]);
        const small = looks[3] < details;
        add(x, y + 0.012, 0.12, () => {
          if (kind === 'hut' || kind === 'chapel') {
            drawHut(ctx, x, y, s, roof, paints, kind);
            if (kind === 'hut' && small) {
              drawFlag(ctx, x - s * 1.05, y + s * 0.1, s * 0.95, paints.trails[0], paints, px);
              ctx.fillStyle = withAlpha(paints.snow[1], 0.7);
              for (const [cx, cy, cr] of [[0.42, 1.68, 0.13], [0.55, 1.95, 0.18], [0.42, 2.3, 0.24]]) oval(ctx, ctx.fillStyle as string, x + cx * s, y - cy * s, cr * s);
            }
          } else if (kind === 'tent' && small) drawTent(ctx, x, y, s * 0.9, pick(paints.coats, looks[2]), paints);
          else if (kind === 'fork' && small) drawSign(ctx, x, y, s * 0.9, paints, px);
          else if (kind === 'cows' && small) {
            drawCow(ctx, x - s * 0.7, y - s * 0.55, s * 0.8, 1, paints, looks[1] < 0.5);
            drawCow(ctx, x + s * 0.75, y - s * 0.1, s * 0.9, looks[2] < 0.5 ? 1 : -1, paints, looks[2] < 0.5);
          }
        });
      }
      for (const { points, roll, length } of ways) {
        if (length < 0.2 || (roll * 7.7) % 1 > trails * 0.85) continue;
        const i = Math.floor(points.length * mix(0.3, 0.6, (roll * 13.1) % 1));
        const crew = 1 + Math.floor(((roll * 29.7) % 1) * 3);
        for (let k = 0; k < crew; k++) {
          const at = i + k * 2 - 1;
          if (at < 1 || at > points.length - 2) continue;
          const [x, y] = points[at];
          if (bridges.some((b) => Math.hypot(b.x - x, b.y - y) < 0.05)) continue;
          const way = points[at + 1][0] > points[at][0] ? 1 : -1;
          add(x, y + 0.004, 0.08, () => drawWalker(ctx, x, y, mix(0.05, 0.056, (roll * 3.3 + k * 0.4) % 1), way, [0, 1, 2, 3].map((n) => (roll * (11.3 + n * 7.9) + k * 0.37) % 1), paints));
        }
      }
    }
    stack.sort((a, b) => a.y - b.y);
    for (const { draw } of stack) draw();

    // Eagles circle high above, their shadows far below.
    const sky = forkPlaces(rand);
    if (showSmall) {
      for (let row = Math.floor(-halfH / 0.95) - 1; row <= Math.ceil(halfH / 0.95); row++) {
        for (let col = Math.floor(-halfW / 1.1) - 1; col <= Math.ceil(halfW / 1.1); col++) {
          const [a, b, c, d] = rolls(sky(col, row), 4);
          const [x, y] = [(col + a) * 1.1, (row + b) * 0.95];
          if (d < details * 0.75 && seen(x, y, 0.2)) drawEagle(ctx, x, y, 0.05, -Math.PI / 2 + (c - 0.5) * 2.2, paints);
        }
      }
    }

    // The map has been folded: one side of every crease is in the light.
    const fold = (offset: number, step: number, half: number, across: (at: number, w: number) => void) => {
      for (let i = Math.floor((-half - offset) / step) - 1; i <= Math.ceil((half - offset) / step); i++) {
        const at = offset + i * step;
        for (const [w, alpha] of [[0.05, 0.035], [0.025, 0.05], [0.008, 0.08]]) {
          ctx.fillStyle = withAlpha(shade, alpha);
          across(at, w);
          ctx.fillStyle = withAlpha('#ffffff', alpha);
          across(at - w, w);
        }
      }
    };
    fold(mix(0.3, 0.6, creaseX), 0.9, halfW, (at, w) => ctx.fillRect(at, -halfH, w, halfH * 2));
    fold(mix(-0.2, 0.2, creaseY), 1.15, halfH, (at, w) => ctx.fillRect(-halfW, at, halfW * 2, w));
    ctx.restore();
  },
};
