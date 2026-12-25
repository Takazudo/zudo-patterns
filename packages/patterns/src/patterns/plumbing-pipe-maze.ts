import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pipeWidth', label: 'Pipe Width', min: 0.7, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'fittings', label: 'Fittings', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'layers', label: 'Layers', min: 1, max: 4, step: 1, defaultValue: 3 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Radius of a main pipe, as a share of the canvas's short side. */
const RADIUS = 0.034;
/** Half the length of a fitting along its pipe. */
const HALF = 0.112;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mod = (value: number, by: number) => ((value % by) + by) % by;

interface Look {
  bg: string;
  ink: string;
  pale: string;
  water: string;
  brass: string;
  steam: string;
  brights: string[];
  /** Pixels per unit */
  unit: number;
}

// ── Flat shapes ─────────────────────────────────────────────────────────────

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const point of points) ctx.lineTo(...point);
  ctx.closePath();
  ctx.fill();
}

function rect(ctx: Ctx, color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[]) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const point of points) ctx.lineTo(...point);
  ctx.stroke();
}

// ── Round metal ─────────────────────────────────────────────────────────────

/** The lamp hangs to the upper left, in front of the wall. */
const LAMP = { x: -0.5, y: -0.62, z: 0.6 };

/** From dark to light: how much light a stripe needs, how far its colour goes to dark or pale. */
const STRIPES = [
  { over: 0.06, mix: -0.26 },
  { over: 0.34, mix: 0 },
  { over: 0.66, mix: 0.3 },
] as const;

function shade(look: Look, color: string, mix: number): string {
  return mix < 0 ? lerpColor(color, look.ink, -mix) : lerpColor(color, look.pale, mix);
}

/** A round bar along `points`, lit from the lamp also where it turns a corner. */
function bar(ctx: Ctx, look: Look, points: readonly Dot[], radius: number, color: string) {
  const n = points.length;
  const headings = points.map((_, i): Dot => {
    const [a, b] = [points[Math.max(0, i - 1)], points[Math.min(n - 1, i + 1)]];
    const span = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[0] - a[0]) / span, (b[1] - a[1]) / span];
  });
  const ribbon = (paint: string, edges: (tx: number, ty: number) => Dot) => {
    const [one, two]: [Dot[], Dot[]] = [[], []];
    for (let i = 0; i < n; i++) {
      const [tx, ty] = headings[i];
      const [from, to] = edges(tx, ty);
      one.push([points[i][0] - ty * from * radius, points[i][1] + tx * from * radius]);
      two.push([points[i][0] - ty * to * radius, points[i][1] + tx * to * radius]);
    }
    poly(ctx, paint, [...one, ...two.reverse()]);
  };
  const lit = (need: number, relative = false) => (tx: number, ty: number): Dot => {
    const across = -ty * LAMP.x + tx * LAMP.y;
    const most = Math.hypot(across, LAMP.z);
    const middle = Math.atan2(across, LAMP.z);
    const reach = Math.acos(Math.max(-1, Math.min(1, relative ? need : need / most)));
    return [Math.sin(Math.max(-Math.PI / 2, middle - reach)), Math.sin(Math.min(Math.PI / 2, middle + reach))];
  };
  const rim = 1 + Math.max(0.1, 0.9 / (radius * look.unit));
  ribbon(shade(look, color, -0.72), () => [-rim, rim]);
  ribbon(shade(look, color, -0.48), () => [-1, 1]);
  for (const { over, mix } of STRIPES) ribbon(shade(look, color, mix), lit(over));
  if (radius * look.unit > 3) ribbon(shade(look, color, 0.78), lit(0.985, true));
}

/** Corner points to a line with round corners. */
function bent(corners: readonly Dot[], round: number): Dot[] {
  const points: Dot[] = [corners[0]];
  for (let i = 1; i < corners.length - 1; i++) {
    const [a, b, c] = [corners[i - 1], corners[i], corners[i + 1]];
    const [la, lc] = [Math.hypot(a[0] - b[0], a[1] - b[1]), Math.hypot(c[0] - b[0], c[1] - b[1])];
    const r = Math.min(round, la * 0.5, lc * 0.5);
    const [ua, uc]: [Dot, Dot] = [[(a[0] - b[0]) / la, (a[1] - b[1]) / la], [(c[0] - b[0]) / lc, (c[1] - b[1]) / lc]];
    const o: Dot = [b[0] + (ua[0] + uc[0]) * r, b[1] + (ua[1] + uc[1]) * r];
    for (let k = 0; k <= 12; k++) {
      const t = (k / 12) * (Math.PI / 2);
      points.push([o[0] - uc[0] * r * Math.cos(t) - ua[0] * r * Math.sin(t), o[1] - uc[1] * r * Math.cos(t) - ua[1] * r * Math.sin(t)]);
    }
  }
  points.push(corners[corners.length - 1]);
  return points;
}

/** Draws in the direction of a pipe: `u` along it, `v` to its side. */
class Bench {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    readonly x: number,
    readonly y: number,
    readonly upright: boolean,
    readonly r: number,
    /** Colours of the pipes that arrive at both ends */
    readonly before: string,
    readonly after: string,
    readonly random: Rand,
  ) {}
  at(u: number, v: number): Dot {
    return this.upright ? [this.x - v, this.y + u] : [this.x + u, this.y + v];
  }
  bar(color: string, r: number, ...points: Dot[]) {
    bar(this.ctx, this.look, points.map(([u, v]) => this.at(u, v)), r, color);
  }
  flange(u: number, color: string, big = 1.5) {
    const { r } = this;
    this.bar(color, r * big, [u - r * 0.42, 0], [u - r * 0.04, 0]);
    this.bar(color, r * big, [u + r * 0.04, 0], [u + r * 0.42, 0]);
  }
  through(from: number, to: number) {
    if (from < 0) this.bar(this.before, this.r, [from, 0], [Math.min(0, to), 0]);
    if (to > 0) this.bar(this.after, this.r, [Math.max(0, from), 0], [to, 0]);
  }
}

// ── Fittings ────────────────────────────────────────────────────────────────

type Fitting = (bench: Bench) => void;

function dial(ctx: Ctx, look: Look, x: number, y: number, r: number, color: string, roll: number) {
  const { ink, pale, unit } = look;
  disc(ctx, withAlpha(ink, 0.24), x + r * 0.14, y + r * 0.2, r * 1.04);
  disc(ctx, shade(look, color, -0.6), x, y, r * 1.06);
  disc(ctx, color, x, y, r);
  ctx.strokeStyle = shade(look, color, 0.65);
  ctx.lineWidth = r * 0.09;
  ctx.beginPath();
  ctx.arc(x, y, r * 0.9, Math.PI * 0.95, Math.PI * 1.6);
  ctx.stroke();
  disc(ctx, pale, x, y, r * 0.78);
  const [from, sweep] = [Math.PI * 0.75, Math.PI * 1.5];
  ctx.lineWidth = r * 0.14;
  ctx.lineCap = 'butt';
  for (const [a, b, paint] of [[0, 0.62, look.brights[0]], [0.62, 1, contrastingColor(pale, look.brights.slice(1).concat(ink), 1.6)]] as const) {
    ctx.strokeStyle = paint;
    ctx.beginPath();
    ctx.arc(x, y, r * 0.62, from + sweep * a, from + sweep * b);
    ctx.stroke();
  }
  if (r * unit > 9) {
    for (let i = 0; i <= 8; i++) {
      const a = from + (sweep * i) / 8;
      line(ctx, ink, r * 0.05, [[x + Math.cos(a) * r * 0.54, y + Math.sin(a) * r * 0.54], [x + Math.cos(a) * r * 0.7, y + Math.sin(a) * r * 0.7]]);
    }
  }
  const a = from + sweep * (0.06 + roll * 0.88);
  poly(ctx, ink, [[x + Math.cos(a) * r * 0.58, y + Math.sin(a) * r * 0.58], [x + Math.cos(a + 1.75) * r * 0.1, y + Math.sin(a + 1.75) * r * 0.1], [x - Math.cos(a) * r * 0.18, y - Math.sin(a) * r * 0.18], [x + Math.cos(a - 1.75) * r * 0.1, y + Math.sin(a - 1.75) * r * 0.1]]);
  disc(ctx, color, x, y, r * 0.1);
}

function bucket(ctx: Ctx, look: Look, x: number, y: number, s: number, color: string, duck: boolean) {
  const { ink, water, pale } = look;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  // A little shelf carries the bucket
  rect(ctx, withAlpha(ink, 0.22), -0.86, 1.06, 1.9, 0.22, 0.05);
  poly(ctx, shade(look, look.brass, -0.55), [[-0.5, 1.1], [-0.34, 1.1], [-0.34, 1.5]]);
  poly(ctx, shade(look, look.brass, -0.55), [[0.5, 1.1], [0.34, 1.1], [0.34, 1.5]]);
  rect(ctx, shade(look, look.brass, -0.3), -0.95, 0.98, 1.9, 0.16, 0.05);
  rect(ctx, shade(look, look.brass, 0.3), -0.95, 0.98, 1.9, 0.05, 0.02);
  line(ctx, shade(look, color, -0.6), 0.07, [[-0.72, 0.05], [-0.88, 0.5], [-0.5, 0.78]]);
  const side = (from: number, to: number): Dot[] => [[from * 0.74, 0], [to * 0.74, 0], [to * 0.54, 1], [from * 0.54, 1]];
  poly(ctx, shade(look, color, -0.7), side(-1.09, 1.09));
  poly(ctx, shade(look, color, -0.3), side(-1, 1));
  poly(ctx, color, side(-1, 0.5));
  poly(ctx, shade(look, color, 0.35), side(-0.72, -0.2));
  poly(ctx, shade(look, color, 0.75), side(-0.58, -0.42));
  disc(ctx, shade(look, color, -0.7), 0, 0, 0.82, 0.24);
  disc(ctx, shade(look, color, -0.45), 0, 0, 0.72, 0.19);
  disc(ctx, water, 0, 0.03, 0.66, 0.15);
  ctx.strokeStyle = lerpColor(water, pale, 0.6);
  ctx.lineWidth = 0.045;
  ctx.beginPath();
  ctx.ellipse(0, 0.03, 0.32, 0.07, 0, 0, TAU);
  ctx.stroke();
  if (duck) {
    const down = contrastingColor(water, [look.brass, pale], 1.5);
    disc(ctx, down, 0.3, -0.06, 0.27, 0.17);
    disc(ctx, down, 0.12, -0.27, 0.16);
    disc(ctx, ink, 0.08, -0.3, 0.032);
    poly(ctx, contrastingColor(down, look.brights, 1.3), [[-0.02, -0.3], [-0.16, -0.22], [0.0, -0.2]]);
  }
  ctx.restore();
}

function drop(ctx: Ctx, look: Look, x: number, y: number, r: number, turn = 0) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(r, r);
  for (const [paint, grow] of [[shade(look, look.water, -0.5), 1.28], [look.water, 1]] as const) {
    ctx.fillStyle = paint;
    ctx.beginPath();
    ctx.moveTo(0, -1.7 * grow);
    ctx.bezierCurveTo(0.2, -0.9, grow, -0.5, grow, 0.1);
    ctx.arc(0, 0.1, grow, 0, Math.PI);
    ctx.bezierCurveTo(-grow, -0.5, -0.2, -0.9, 0, -1.7 * grow);
    ctx.fill();
  }
  disc(ctx, look.pale, -0.35, 0.05, 0.2, 0.34, 0.4);
  ctx.restore();
}

function handWheel(ctx: Ctx, look: Look, x: number, y: number, r: number, color: string, turn: number) {
  const { ink } = look;
  const rim = (paint: string, width: number, dx = 0, dy = 0) => {
    ctx.strokeStyle = paint;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.arc(x + dx, y + dy, r, 0, TAU);
    ctx.stroke();
  };
  rim(withAlpha(ink, 0.26), r * 0.3, r * 0.14, r * 0.2);
  for (const [paint, w] of [[shade(look, color, -0.7), 0.27], [color, 0.17]] as const) {
    for (let i = 0; i < 5; i++) {
      const a = turn + (i / 5) * TAU;
      line(ctx, paint, r * w, [[x, y], [x + Math.cos(a) * r, y + Math.sin(a) * r]]);
    }
  }
  rim(shade(look, color, -0.7), r * 0.34);
  rim(color, r * 0.23);
  for (const [from, to, paint] of [[0.95, 1.65, shade(look, color, 0.6)], [0.0, 0.6, shade(look, color, -0.32)]] as const) {
    ctx.strokeStyle = paint;
    ctx.lineWidth = r * 0.09;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(x, y, r * 1.02, Math.PI * from, Math.PI * to);
    ctx.stroke();
  }
  disc(ctx, shade(look, color, -0.7), x, y, r * 0.3);
  poly(ctx, shade(look, look.brass, 0.1), Array.from({ length: 6 }, (_, i): Dot => [x + Math.cos((i / 6) * TAU + turn) * r * 0.24, y + Math.sin((i / 6) * TAU + turn) * r * 0.24]));
  disc(ctx, shade(look, look.brass, 0.7), x - r * 0.05, y - r * 0.06, r * 0.08);
}

const others = (bench: Bench, roll: number) => pick(withoutColor(withoutColor(bench.look.brights, bench.before), bench.after), roll);

const coupling: Fitting = (bench) => {
  bench.through(-HALF, HALF);
  bench.flange(0, bench.look.brass);
};

const wheelValve: Fitting = (bench) => {
  const { ctx, look, r, random } = bench;
  const [turn, tint, side] = rolls(random, 3);
  bench.through(-HALF, HALF);
  bench.bar(look.brass, r * 1.35, [-0.05, 0], [0.05, 0]);
  bench.flange(-0.066, look.brass, 1.6);
  bench.flange(0.066, look.brass, 1.6);
  const color = others(bench, tint);
  const away = bench.upright ? (side < 0.5 ? 1 : -1) * 0.02 : -0.012;
  handWheel(ctx, look, ...bench.at(0, away), 0.074, color, turn * TAU);
};

const gauge: Fitting = (bench) => {
  const { ctx, look, r, random } = bench;
  const [needle, tint, side] = rolls(random, 3);
  bench.through(-HALF, HALF);
  bench.bar(look.brass, r * 1.3, [-0.034, 0], [0.034, 0]);
  const way = bench.upright && side < 0.5 ? 1 : -1;
  bench.bar(look.brass, r * 0.42, [0, way * r], [0, way * (r + 0.04)]);
  bench.bar(look.brass, r * 0.7, [0, way * (r * 1.3 + 0.01)], [0, way * (r * 1.3 + 0.022)]);
  dial(ctx, look, ...bench.at(0, way * (r + 0.098)), 0.07, others(bench, tint), needle);
};

const tap: Fitting = (bench) => {
  const { ctx, look, r, random, x, y } = bench;
  const [tint, duck, fall, tint2] = rolls(random, 4);
  bench.through(-HALF, HALF);
  bench.bar(look.brass, r * 1.3, [-0.04, 0], [0.04, 0]);
  const color = look.brass;
  const s = r / RADIUS;
  bucket(ctx, look, x + 0.055 * s, y + 0.225, 0.062, others(bench, tint), duck < 0.5);
  bar(ctx, look, [[x, y + r], [x, y + r + 0.03]], r * 0.8, color);
  bar(ctx, look, bent([[x, y + 0.055 + r * 0.6], [x + 0.055 * s, y + 0.055 + r * 0.6], [x + 0.055 * s, y + 0.105 + r]], 0.03), r * 0.62, color);
  bar(ctx, look, [[x - 0.035, y + 0.055 + r * 0.6], [x + 0.012, y + 0.055 + r * 0.6]], r * 0.86, color);
  bar(ctx, look, [[x + 0.055 * s, y + 0.1 + r], [x + 0.055 * s, y + 0.112 + r]], r * 0.78, color);
  // Cross handle in front
  const grip = others(bench, tint2);
  for (const a of [0.5, 0.5 + Math.PI / 2]) {
    const [cos, sin] = [Math.cos(a) * 0.034, Math.sin(a) * 0.034];
    bar(ctx, look, [[x - 0.012 - cos, y + 0.055 + r * 0.6 - sin], [x - 0.012 + cos, y + 0.055 + r * 0.6 + sin]], r * 0.26, grip);
  }
  disc(ctx, shade(look, grip, 0.4), x - 0.012, y + 0.055 + r * 0.6, r * 0.24);
  drop(ctx, look, x + 0.055 * s, y + 0.15 + r + fall * 0.03, 0.0095);
};

const tank: Fitting = (bench) => {
  const { ctx, look, r, random, x, y, upright } = bench;
  const [tint, level, needle, face, bubble] = rolls(random, 5);
  bench.through(-HALF - 0.01, HALF + 0.01);
  const color = others(bench, tint);
  const [w, h] = upright ? [0.105, 0.088] : [0.09, 0.115];
  ctx.fillStyle = withAlpha(look.ink, 0.25);
  ctx.beginPath();
  ctx.roundRect(x - w + 0.016, y - h - 0.02, w * 2, h * 2 + 0.064, 0.06);
  ctx.fill();
  if (!upright) for (const side of [-1, 1]) bar(ctx, look, [[x + side * w * 0.6, y + h], [x + side * w * 0.72, y + h + 0.045]], 0.01, look.brass);
  // Domed ends, then the body between them
  for (const [dy, squash] of [[-h, 0.034], [h, 0.026]] as const) {
    disc(ctx, shade(look, color, -0.72), x, y + dy, w + 0.0034, squash + 0.0034);
    disc(ctx, shade(look, color, dy < 0 ? 0.12 : -0.3), x, y + dy, w, squash);
    if (dy < 0) disc(ctx, shade(look, color, 0.6), x - w * 0.42, y + dy - squash * 0.45, w * 0.26, squash * 0.22, -0.2);
  }
  bar(ctx, look, [[x, y - h], [x, y + h]], w, color);
  for (const dy of [-h * 0.8, h * 0.8]) {
    bar(ctx, look, [[x, y + dy - 0.009], [x, y + dy + 0.009]], w * 1.03, look.brass);
    if (look.unit > 200) for (let i = -3; i <= 3; i++) disc(ctx, shade(look, look.brass, -0.55), x + Math.sin(i * 0.42) * w, y + dy, 0.0042);
  }
  if (face < 0.55) {
    // A round window with the water behind it
    const R = Math.min(w, h) * 0.6;
    disc(ctx, shade(look, look.brass, -0.6), x, y, R * 1.24);
    disc(ctx, look.brass, x, y, R * 1.17);
    disc(ctx, lerpColor(look.pale, look.water, 0.12), x, y, R);
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, R, 0, TAU);
    ctx.clip();
    const top = y + R * (0.5 - level * 0.9);
    ctx.fillStyle = look.water;
    ctx.beginPath();
    ctx.moveTo(x - R, top);
    ctx.bezierCurveTo(x - R * 0.4, top - R * 0.24, x + R * 0.4, top + R * 0.24, x + R, top);
    ctx.lineTo(x + R, y + R);
    ctx.lineTo(x - R, y + R);
    ctx.fill();
    for (const [i, at] of [[-0.4, 0.62], [0.1, 0.42], [0.42, 0.7]].entries()) disc(ctx, lerpColor(look.water, look.pale, 0.6), x + at[0] * R, y + (at[1] + bubble * 0.2) * R, R * (0.09 - i * 0.02));
    ctx.restore();
    line(ctx, withAlpha(look.pale, 0.85), R * 0.14, [[x - R * 0.62, y - R * 0.2], [x - R * 0.28, y - R * 0.6]]);
  } else {
    dial(ctx, look, x, y, Math.min(w, h) * 0.66, look.brass, needle);
  }
  if (r > 0) for (const side of [-1, 1]) bench.bar(look.brass, r * 1.5, [side * ((upright ? h : w) + r * 0.5) - r * 0.25, 0], [side * ((upright ? h : w) + r * 0.5) + r * 0.25, 0]);
};

const aquarium: Fitting = (bench) => {
  const { ctx, look, r, random, x, y, upright } = bench;
  const [tint, facing, weed] = rolls(random, 3);
  const wide = r * 1.75;
  bench.through(-HALF, HALF);
  const corner = (u: number, v: number) => bench.at(u, v);
  const [a, b] = [corner(-0.082, -wide), corner(0.082, wide)];
  const [left, top, w, h] = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])];
  rect(ctx, withAlpha(look.ink, 0.22), left + 0.012, top + 0.018, w, h, 0.01);
  rect(ctx, shade(look, look.water, -0.5), left - 0.003, top - 0.003, w + 0.006, h + 0.006, 0.008);
  rect(ctx, lerpColor(look.water, look.pale, 0.72), left, top, w, h, 0.006);
  const surface = upright ? 0.16 : 0.2;
  rect(ctx, lerpColor(look.water, look.pale, 0.38), left, top + h * surface, w, h * (1 - surface), 0.006);
  // Weed and a goldfish that has lost its way
  const leaf = nearestHue(look.brights, 130);
  for (const dx of [0.12, 0.22, 0.84]) {
    const foot = left + w * dx;
    ctx.strokeStyle = leaf;
    ctx.lineWidth = 0.006;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(foot, top + h);
    ctx.bezierCurveTo(foot + 0.012, top + h * 0.8, foot - 0.012, top + h * 0.65, foot + 0.006, top + h * (0.4 + weed * 0.2));
    ctx.stroke();
  }
  const fish = contrastingColor(lerpColor(look.water, look.pale, 0.38), [nearestHue(look.brights, 20), ...withoutColor(look.brights, look.water), look.ink], 1.4);
  const size = Math.min(wide * 0.82, 0.05);
  ctx.save();
  ctx.translate(x + 0.004, y + wide * 0.12);
  ctx.scale(facing < 0.5 ? -size : size, size);
  poly(ctx, shade(look, fish, -0.2), [[-0.5, 0], [-1.05, -0.5], [-0.9, 0], [-1.05, 0.5]]);
  poly(ctx, shade(look, fish, -0.2), [[-0.25, -0.3], [0.05, -0.68], [0.3, -0.3]]);
  disc(ctx, fish, 0, 0, 0.66, 0.42);
  disc(ctx, shade(look, fish, 0.45), 0.05, 0.16, 0.44, 0.2);
  disc(ctx, look.pale, 0.36, -0.1, 0.14);
  disc(ctx, look.ink, 0.39, -0.1, 0.08);
  ctx.restore();
  for (const [dx, dy, s] of [[0.3, -0.5, 0.0055], [0.36, -0.75, 0.004]]) disc(ctx, look.pale, x + (facing < 0.5 ? -1 : 1) * w * dx, y + dy * wide * 0.7, s);
  // Shine on the glass
  bench.ctx.fillStyle = withAlpha(look.pale, 0.75);
  const [p, q] = upright ? [corner(-0.07, wide * 0.72), corner(0.05, wide * 0.56)] : [corner(-0.07, -wide * 0.72), corner(0.05, -wide * 0.56)];
  bench.ctx.fillRect(Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.abs(q[0] - p[0]), Math.abs(q[1] - p[1]));
  const cap = others(bench, tint);
  for (const side of [-1, 1]) bench.bar(cap, r * 2, [side * 0.084 - 0.009, 0], [side * 0.084 + 0.009, 0]);
};

const leak: Fitting = (bench) => {
  const { ctx, look, r, random, x, y } = bench;
  const [tint, duck, jog, tint2] = rolls(random, 4);
  bench.through(-HALF, HALF);
  bucket(ctx, look, x + 0.018, y + 0.215, 0.066, others(bench, tint), duck < 0.45);
  // A strip of cloth wound round the crack, with a bow
  const cloth = lerpColor(look.pale, others(bench, tint2), 0.24);
  for (const [i, u] of [-0.03, 0, 0.03].entries()) bench.bar(cloth, r * (1.16 + (i % 2) * 0.09), [u - 0.013, 0], [u + 0.013, 0]);
  for (const side of [-1, 1]) {
    poly(ctx, shade(look, cloth, -0.5), [[x, y - r * 1.05], [x + side * 0.05, y - r * 1.05 - 0.036], [x + side * 0.052, y - r * 1.05 + 0.006]]);
    poly(ctx, cloth, [[x, y - r * 1.05], [x + side * 0.046, y - r * 1.05 - 0.03], [x + side * 0.048, y - r * 1.05 + 0.001]]);
  }
  disc(ctx, shade(look, cloth, -0.3), x, y - r * 1.05, 0.009);
  // Water finds its way out all the same
  const from = y + r * 1.05;
  for (const [side, far, tall] of [[-1, 0.055, 0.1], [1, 0.075, 0.1], [1, 0.03, 0.12], [-1, 0.02, 0.12]] as const) {
    for (let i = 1; i <= 3; i++) {
      const t = (i - 0.4 + jog * 0.5) / 3.2;
      drop(ctx, look, x + 0.012 + side * far * t, from + tall * t * t + 0.012, 0.0062 + t * 0.002, -side * (1 - t) * 0.9);
    }
  }
};

const steamer: Fitting = (bench) => {
  const { ctx, look, r, random, upright } = bench;
  const [tint, side, size] = rolls(random, 3);
  bench.through(-HALF, HALF);
  bench.flange(0, others(bench, tint), 1.65);
  const way = upright ? (side < 0.5 ? 1 : -1) : side < 0.5 ? 0.3 : -0.3;
  const [x, y] = upright ? [bench.x + way * r * 1.5, bench.y] : [bench.x, bench.y - r * 1.6];
  const s = 0.8 + size * 0.35;
  const puffs: [number, number, number][] = [[0.012, 0.012, 0.011], [0.032, 0.03, 0.018], [0.058, 0.052, 0.026], [0.034, 0.066, 0.02], [0.092, 0.07, 0.033], [0.064, 0.096, 0.029], [0.106, 0.112, 0.026]];
  const spots = puffs.map(([dx, dy, pr]): [number, number, number] => (upright ? [x + way * dx * s, y - dy * s * 0.8, pr * s] : [x + way * dx * s * 1.4 + (dx - 0.05) * 0.3, y - dy * s, pr * s]));
  for (const [px, py, pr] of spots) disc(ctx, shade(look, look.steam, -0.32), px, py, pr + 0.0035);
  for (const [px, py, pr] of spots) disc(ctx, shade(look, look.steam, -0.1), px, py, pr);
  for (const [px, py, pr] of spots) disc(ctx, look.steam, px - pr * 0.12, py - pr * 0.16, pr * 0.82);
  for (const turn of [-0.5, 0.5]) {
    const a = (upright ? (way > 0 ? 0 : Math.PI) : -Math.PI / 2) + turn;
    line(ctx, shade(look, look.steam, -0.25), 0.005, [[x + Math.cos(a) * 0.014, y + Math.sin(a) * 0.014], [x + Math.cos(a) * 0.034, y + Math.sin(a) * 0.034]]);
  }
};

const lever: Fitting = (bench) => {
  const { ctx, look, r, random } = bench;
  const [tint, turn] = rolls(random, 2);
  bench.through(-HALF, HALF);
  bench.bar(look.brass, r * 1.5, [-0.034, 0], [0.034, 0]);
  bench.bar(look.brass, r * 1.25, [-0.062, 0], [-0.04, 0]);
  bench.bar(look.brass, r * 1.25, [0.04, 0], [0.062, 0]);
  const color = others(bench, tint);
  const [x, y] = bench.at(0, 0);
  const angle = (bench.upright ? Math.PI / 2 : 0) + (turn < 0.5 ? -0.75 : -2.3);
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  line(ctx, withAlpha(look.ink, 0.25), 0.026, [[x + 0.01, y + 0.016], [x + cos * 0.12 + 0.01, y + sin * 0.12 + 0.016]]);
  bar(ctx, look, [[x, y], [x + cos * 0.12, y + sin * 0.12]], 0.013, color);
  disc(ctx, shade(look, color, -0.7), x + cos * 0.12, y + sin * 0.12, 0.016);
  disc(ctx, color, x + cos * 0.12, y + sin * 0.12, 0.013);
  disc(ctx, shade(look, look.brass, -0.7), x, y, 0.0225);
  disc(ctx, shade(look, look.brass, 0.15), x, y, 0.019);
  poly(ctx, shade(look, look.brass, -0.35), Array.from({ length: 6 }, (_, i): Dot => [x + Math.cos((i / 6) * TAU) * 0.011, y + Math.sin((i / 6) * TAU) * 0.011]));
};

const pump: Fitting = (bench) => {
  const { ctx, look, random, x, y, r } = bench;
  const [tint, turn, tint2] = rolls(random, 3);
  bench.through(-HALF - 0.01, HALF + 0.01);
  bench.flange(-0.1, look.brass);
  bench.flange(0.1, look.brass);
  const color = others(bench, tint);
  const R = Math.max(0.082, r * 2.1);
  disc(ctx, withAlpha(look.ink, 0.25), x + 0.014, y + 0.02, R * 1.03);
  disc(ctx, shade(look, color, -0.72), x, y, R * 1.05);
  disc(ctx, shade(look, color, -0.3), x, y, R);
  disc(ctx, color, x - R * 0.05, y - R * 0.06, R * 0.92);
  disc(ctx, shade(look, color, 0.4), x - R * 0.09, y - R * 0.11, R * 0.82);
  disc(ctx, color, x, y, R * 0.76);
  if (look.unit > 150) {
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU + turn;
      disc(ctx, shade(look, look.brass, -0.6), x + Math.cos(a) * R * 0.87, y + Math.sin(a) * R * 0.87, R * 0.085);
      disc(ctx, shade(look, look.brass, 0.3), x + Math.cos(a) * R * 0.87 - R * 0.015, y + Math.sin(a) * R * 0.87 - R * 0.015, R * 0.055);
    }
  }
  // Fan behind a round grille
  const fan = others(bench, tint2);
  disc(ctx, shade(look, color, -0.6), x, y, R * 0.6);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * TAU + turn * 3;
    ctx.fillStyle = shade(look, fan, 0.25);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + Math.cos(a) * R * 0.5, y + Math.sin(a) * R * 0.5, x + Math.cos(a + 0.35) * R * 0.55, y + Math.sin(a + 0.35) * R * 0.55);
    ctx.quadraticCurveTo(x + Math.cos(a + 0.8) * R * 0.45, y + Math.sin(a + 0.8) * R * 0.45, x, y);
    ctx.fill();
  }
  disc(ctx, shade(look, look.brass, -0.6), x, y, R * 0.17);
  disc(ctx, shade(look, look.brass, 0.3), x, y, R * 0.13);
};

const meter: Fitting = (bench) => {
  const { ctx, look, random, x, y } = bench;
  const [tint, one, two, three] = rolls(random, 4);
  bench.through(-HALF, HALF);
  bench.flange(-0.094, look.brass);
  bench.flange(0.094, look.brass);
  const color = others(bench, tint);
  rect(ctx, withAlpha(look.ink, 0.25), x - 0.066, y - 0.05, 0.16, 0.13, 0.02);
  rect(ctx, shade(look, color, -0.72), x - 0.0835, y - 0.0685, 0.167, 0.137, 0.02);
  rect(ctx, shade(look, color, -0.25), x - 0.08, y - 0.065, 0.16, 0.13, 0.017);
  rect(ctx, color, x - 0.08, y - 0.065, 0.16, 0.12, 0.017);
  rect(ctx, shade(look, color, 0.45), x - 0.072, y - 0.06, 0.144, 0.008, 0.004);
  // Drums that count, without any figures
  rect(ctx, shade(look, color, -0.7), x - 0.064, y - 0.044, 0.128, 0.032, 0.005);
  for (let i = 0; i < 5; i++) {
    rect(ctx, look.pale, x - 0.06 + i * 0.0245, y - 0.04, 0.0215, 0.024, 0.003);
    rect(ctx, look.ink, x - 0.053 + i * 0.0245, y - 0.037 + (((i * 0.37 + one) % 1) * 0.012), 0.0075, 0.007, 0.002);
  }
  dial(ctx, look, x - 0.032, y + 0.02, 0.026, look.brass, two);
  dial(ctx, look, x + 0.032, y + 0.02, 0.026, look.brass, three);
};

/** The order puts different things next to one another. */
const ACROSS: readonly Fitting[] = [wheelValve, tank, gauge, leak, pump, aquarium, steamer, tap, lever, meter];
const DOWN: readonly Fitting[] = [gauge, pump, wheelValve, aquarium, lever, tank, steamer, meter];

// ── Runs of pipe ────────────────────────────────────────────────────────────

interface Layer {
  upright: boolean;
  /** Distance between two fittings on one pipe, and between two pipes */
  along: number;
  apart: number;
  radius: number;
  /** How far the layer fades into the wall */
  haze: number;
  small: boolean;
}

/** Height between two pipes of the front layer. */
const ROW = 0.43;
/** From the one in front to the one at the back. */
const LAYERS: readonly Layer[] = [
  { upright: false, along: 0.71, apart: ROW, radius: 1, haze: 0, small: false },
  { upright: true, along: ROW * 2, apart: 0.47, radius: 0.95, haze: 0.06, small: false },
  { upright: false, along: 0.55, apart: 0.31, radius: 0.6, haze: 0.3, small: true },
  { upright: true, along: 0.47, apart: 0.27, radius: 0.5, haze: 0.45, small: true },
];

// scheme-mode: semantic — each pipe takes one foreground colour, the most golden one makes the fittings
export const plumbingPipeMaze: PatternGenerator = {
  name: 'plumbing-pipe-maze',
  displayName: 'Plumbing Pipe Maze',
  description:
    'Round copper and painted pipes cross in layers on a tiled wall, with elbows, flanges, hand wheels, pressure gauges, pumps, boilers and taps. A leak drips into a bucket, steam hisses from a joint and a goldfish swims in the sight glass. Plumbing, boiler room, steampunk.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pipeWidth = getParam(options, paramDefs, 'pipeWidth');
    const fittings = getParam(options, paramDefs, 'fittings');
    const layers = Math.round(getParam(options, paramDefs, 'layers'));
    const unit = Math.min(width, height) / getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
    const single = strong.length === 0 || (strong.length === 1 && fgColors.length === 1);
    // A palette with one colour still needs two metals.
    const brights = single ? [0.24, 0.48, 0.72].map((by) => lerpColor(ink, pale, contrastRatio(bg, ink) < 2 ? by + 0.14 : by)) : strong;
    const look: Look = {
      bg,
      ink,
      pale,
      water: nearestHue(brights, 205),
      brass: single ? brights[2] : nearestHue(brights, 42),
      steam: contrastRatio(bg, pale) > 1.5 ? pale : lerpColor(bg, pale, 0.5),
      brights,
      unit,
    };
    const paints = withoutColor(brights, look.brass);
    const place = forkPlaces(rand);
    const visible = pictureTest({ width, height }, { unit });
    const [firstColour, firstKind] = rolls(place(0), 2);
    const frontShift = rolls(place(1, 0), 2)[1];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // Tiles on the wall
    const tile = 0.125;
    const grout = lerpColor(bg, contrastRatio(bg, ink) > 3 ? ink : pale, 0.09);
    ctx.fillStyle = grout;
    for (let i = -Math.ceil(halfX / tile); i <= halfX / tile; i++) ctx.fillRect(i * tile - 0.0025, -halfY, 0.005, halfY * 2);
    for (let i = -Math.ceil(halfY / tile); i <= halfY / tile; i++) ctx.fillRect(-halfX, i * tile - 0.0025, halfX * 2, 0.005);

    for (let index = layers - 1; index >= 0; index--) {
      const { upright, along, apart, radius, haze, small } = LAYERS[index];
      const r = RADIUS * radius * pipeWidth;
      const elbow = Math.max(r * 1.5, 0.036);
      const own: Look = haze === 0 ? look : { ...look, ink: lerpColor(ink, bg, haze * 0.8), pale: lerpColor(pale, bg, haze * 0.6), brass: lerpColor(look.brass, bg, haze), water: lerpColor(look.water, bg, haze), brights: brights.map((color) => lerpColor(color, bg, haze)) };
      const half = small ? HALF * 0.55 : HALF;
      const [reachU, reachV] = upright ? [halfY, halfX] : [halfX, halfY];
      const [shiftU, shiftV] = rolls(place(1, index), 2);
      const rowAt = (row: number) => (row + shiftV + (place(2, index, row)() - 0.5) * 0.16) * apart;
      const spotAt = (col: number, row: number) =>
        // Fittings of the second layer sit in the gaps between the pipes of the first.
        index === 1 ? (col * 2 + mod(row, 2) + 0.5 + frontShift + (place(3, index, col, row)() - 0.5) * 0.14) * ROW : (col + shiftU + (mod(row, 2) - 0.5) * 0.18 + (place(3, index, col, row)() - 0.5) * 0.12) * along;
      const world = (u: number, v: number): Dot => (upright ? [-v, u] : [u, v]);
      const colourOf = (col: number, row: number) => lerpColor(paints[mod(Math.floor(firstColour * 23) + col * 2 + row * 3 + index, paints.length)], bg, haze);
      const cols: [number, number] = [Math.floor(-reachU / along) - 2, Math.ceil(reachU / along) + 1];
      const rows: [number, number] = [Math.floor(-reachV / apart) - 2, Math.ceil(reachV / apart) + 1];

      /** Which row a pipe comes from: two neighbours may change places between two fittings. */
      const comesFrom = (col: number, row: number) => {
        const odd = place(4, index, col)() < 0.5 ? 0 : 1;
        const first = row - mod(row + odd, 2);
        return place(5, index, col, first)() < 0.55 ? (row === first ? first + 1 : first) : row;
      };

      const shadow = (points: readonly Dot[], thick: number) => {
        ctx.save();
        ctx.translate(0.016, 0.024);
        ctx.strokeStyle = withAlpha(ink, haze > 0.2 ? 0.12 : 0.26);
        ctx.lineWidth = thick * 2;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'butt';
        ctx.beginPath();
        for (const point of points) ctx.lineTo(...point);
        ctx.stroke();
        ctx.restore();
      };

      const run = (corners: Dot[], color: string, random: Rand) => {
        const [arrow, clamp, clampAt] = rolls(random, 3);
        const at = corners.map(([u, v]) => world(u, v));
        const points = bent(at, elbow);
        shadow(points, r);
        bar(ctx, own, points, r, color);
        // Sleeves where an elbow meets a straight pipe
        for (let i = 1; i < at.length - 1; i++) {
          for (const next of [at[i - 1], at[i + 1]]) {
            const span = Math.hypot(next[0] - at[i][0], next[1] - at[i][1]);
            const [dx, dy] = [(next[0] - at[i][0]) / span, (next[1] - at[i][1]) / span];
            const from = Math.min(elbow, span * 0.5);
            const spots: Dot[] = [from - r * 0.24, from + r * 0.3].map((d) => [at[i][0] + dx * d, at[i][1] + dy * d]);
            bar(ctx, own, spots, r * 1.2, color);
          }
        }
        // The longest straight piece carries a clamp or an arrow
        let best = 0;
        let long = 0;
        for (let i = 0; i < at.length - 1; i++) {
          const span = Math.hypot(at[i + 1][0] - at[i][0], at[i + 1][1] - at[i][1]);
          if (span > long) [long, best] = [span, i];
        }
        const [a, b] = [at[best], at[best + 1]];
        const [dx, dy] = [(b[0] - a[0]) / long, (b[1] - a[1]) / long];
        const spot = (d: number, v: number): Dot => [a[0] + dx * d - dy * v, a[1] + dy * d + dx * v];
        if (long > 0.26 && clamp < 0.35 + fittings * 0.5) {
          const d = long * (0.4 + clampAt * 0.2);
          const steel = shade(own, own.brass, -0.12);
          for (const side of [-1, 1]) bar(ctx, own, [spot(d, side * r), spot(d, side * r * 1.75)], r * 0.36, steel);
          bar(ctx, own, [spot(d - r * 0.36, 0), spot(d + r * 0.36, 0)], r * 1.14, steel);
          if (!small && r * unit > 9) for (const side of [-1, 1]) disc(ctx, shade(own, steel, -0.6), ...spot(d, side * r * 1.5), r * 0.13);
          if (!small && arrow < fittings * 0.8) {
            const mark = shade(own, color, contrastRatio(color, pale) > 2 ? 0.75 : -0.6);
            for (const at of [-1, 1]) {
              const e = d + at * r * 2.4;
              if (e < r * 2 || e > long - r * 2) continue;
              const way = arrow < fittings * 0.4 ? 1 : -1;
              poly(ctx, mark, [spot(e - way * r * 0.5, -r * 0.42), spot(e, -r * 0.42), spot(e + way * r * 0.55, 0), spot(e, r * 0.42), spot(e - way * r * 0.5, r * 0.42), spot(e, 0)]);
            }
          }
        }
      };

      for (let col = cols[0]; col <= cols[1]; col++) {
        for (let row = rows[0]; row <= rows[1]; row++) {
          const [u, v] = [spotAt(col, row), rowAt(row)];
          if (visible(...world(u, v), 0.2)) shadow([world(u - half * 0.9, v), world(u + half * 0.9, v)], r);
        }
      }
      for (let col = cols[0]; col <= cols[1]; col++) {
        const runs: { front: number; draw: () => void }[] = [];
        for (let row = rows[0]; row <= rows[1]; row++) {
          const source = comesFrom(col, row);
          const [from, to] = [spotAt(col - 1, source) + half * 0.9, spotAt(col, row) - half * 0.9];
          const [v0, v1] = [rowAt(source), rowAt(row)];
          const middle = world((from + to) / 2, (v0 + v1) / 2);
          const size = Math.hypot(to - from, v1 - v0) / 2 + 0.2;
          if (!visible(middle[0], middle[1], size)) continue;
          const random = place(6, index, col, row);
          const [shape, up, tall, front] = rolls(random, 4);
          const color = colourOf(col, row);
          const span = to - from;
          let corners: Dot[];
          if (source === row) {
            const bump = (up < 0.5 ? -1 : 1) * apart * (0.24 + tall * 0.1);
            corners =
              shape < 0.42 && span > elbow * 6
                ? [[from, v0], [from + span * 0.26, v0], [from + span * 0.26, v0 + bump], [to - span * 0.26, v0 + bump], [to - span * 0.26, v0], [to, v0]]
                : [[from, v0], [to, v0]];
          } else {
            // Two pipes change places: one climbs in a single step, the other hops over it.
            const pair = place(7, index, col, Math.min(row, source))();
            const hops = (pair < 0.5) === (row > source);
            const way = Math.sign(v1 - v0);
            const lane = v1 - way * Math.max(elbow * 1.9, r * 2.5);
            corners = hops
              ? [[from, v0], [from + span * 0.2, v0], [from + span * 0.2, lane], [from + span * 0.8, lane], [from + span * 0.8, v1], [to, v1]]
              : [[from, v0], [from + span * 0.5, v0], [from + span * 0.5, v1], [to, v1]];
          }
          runs.push({ front, draw: () => run(corners, color, random) });
        }
        runs.sort((a, b) => a.front - b.front);
        for (const { draw } of runs) draw();
      }

      for (let row = rows[0]; row <= rows[1]; row++) {
        for (let col = cols[0]; col <= cols[1]; col++) {
          const [x, y] = world(spotAt(col, row), rowAt(row));
          if (!visible(x, y, 0.3)) continue;
          const random = place(8, index, col, row);
          const [special] = rolls(random, 1);
          // The pipe that leaves here ends in the row that takes it over.
          const leaves = comesFrom(col + 1, row);
          const next = leaves === row ? row : comesFrom(col + 1, row + 1) === row ? row + 1 : row - 1;
          const bench = new Bench(ctx, own, x, y, upright, r, colourOf(col, row), colourOf(col + 1, next), random);
          if (small) {
            bench.through(-half, half);
            bench.flange(0, own.brass);
            continue;
          }
          const list = upright ? DOWN : ACROSS;
          const kind = list[mod(Math.floor(firstKind * list.length) + col * 3 + row * 4 + index, list.length)];
          (special < fittings * 1.1 ? kind : coupling)(bench);
        }
      }
    }
    ctx.restore();
  },
};
