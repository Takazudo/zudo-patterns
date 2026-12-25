import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, nearestHue, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'elephantSize', label: 'Elephant Size', type: 'slider', min: 0.85, max: 1.2, step: 0.01, defaultValue: 1 },
  { key: 'splash', label: 'Splash', type: 'slider', min: 0.2, max: 1, step: 0.01, defaultValue: 0.75 },
  { key: 'playing', label: 'Playing (nonsense in the water)', type: 'slider', min: 0.2, max: 1, step: 0.01, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];


const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const mod = (value: number, by: number) => ((value % by) + by) % by;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (x: number, y: number, r: number, angle: number): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  let [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  // Equal colours get black or white as their second tone.
  if (contrastRatio(pale, ink) < 1.8) {
    if (lightness(pale) > 5) ink = lerpColor(ink, '#000000', 0.85);
    else pale = lerpColor(pale, '#ffffff', 0.85);
  }
  const strong = fgColors.filter((color) => contrastRatio(color, ink) >= 1.12 && contrastRatio(color, pale) >= 1.12);
  return {
    bg,
    ink,
    pale,
    brights: strong.length > 0 ? strong : [0.62, 0.34, 0.8].map((by) => lerpColor(ink, pale, by)),
    single: strong.length === 0,
    night: bg === ink || (bg !== pale && lightness(bg) < contrastRatio(bg, '#ffffff')),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp01(Math.log(lightness(color) / lightness(ink)) / span);
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

/** The palette colour closest to a hue, at a given brightness */
const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

/** Adds a smooth line through the points, closed or open. */
function traceSmooth(ctx: Ctx, points: readonly Dot[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[Math.max(0, Math.min(n - 1, i))]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

function traceStraight(ctx: Ctx, points: readonly Dot[]) {
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
}

interface Spot {
  x: number;
  y: number;
  /** Half width */
  w: number;
  /** Heading */
  a: number;
}

/** Points along a smooth line, with half a width and a heading at each of them. */
function sampleLimb(points: readonly Dot[], widths: readonly number[], steps: number): Spot[] {
  const at = <T,>(list: readonly T[], i: number) => list[Math.max(0, Math.min(list.length - 1, i))];
  const result: Spot[] = [];
  const last = points.length - 1;
  const add = (x: number, y: number, w: number) => result.push({ x, y, w, a: 0 });
  for (let i = 0; i < last; i++) {
    const [a, b, c, d] = [at(points, i - 1), at(points, i), at(points, i + 1), at(points, i + 2)];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      const w = (i + t) * ((widths.length - 1) / last);
      add(spline(0), spline(1), mix(at(widths, Math.floor(w)), at(widths, Math.floor(w) + 1), w % 1));
    }
  }
  add(points[last][0], points[last][1], at(widths, widths.length - 1));
  result.forEach((spot, i) => {
    const [a, b] = [result[Math.max(0, i - 1)], result[Math.min(result.length - 1, i + 1)]];
    spot.a = Math.atan2(b.y - a.y, b.x - a.x);
  });
  return result;
}

/** The outline of a limb between two of its spots, round at the ends that are free. */
function traceLimb(ctx: Ctx, spots: readonly Spot[], more = 0, roundStart = true, roundEnd = true) {
  spots.forEach(({ x, y, w, a }, i) => {
    const [px, py] = [x + Math.sin(a) * (w + more), y - Math.cos(a) * (w + more)];
    if (i) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  });
  const end = spots[spots.length - 1];
  if (roundEnd) ctx.arc(end.x, end.y, end.w + more, end.a - Math.PI / 2, end.a + Math.PI / 2);
  for (let i = spots.length - 1; i >= 0; i--) {
    const { x, y, w, a } = spots[i];
    ctx.lineTo(x - Math.sin(a) * (w + more), y + Math.cos(a) * (w + more));
  }
  const start = spots[0];
  if (roundStart) ctx.arc(start.x, start.y, start.w + more, start.a + Math.PI / 2, start.a + Math.PI * 1.5);
  ctx.closePath();
}

type Paint = string | CanvasGradient;

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.03,
    /** Draws everything in this one colour, for shadows */
    readonly flatColor?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor));
    ctx.restore();
  }
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.1 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
    ctx.fill();
  }
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceStraight(ctx, points), rim);
  }
  blob(color: Paint, points: readonly Dot[], rim?: number, edge?: string) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim, edge);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), 0);
  }
  /** Many small discs of one colour */
  dots(color: Paint, r: number, spots: readonly Dot[]) {
    this.form(
      color,
      (ctx) => {
        for (const [x, y] of spots) {
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, TAU);
        }
      },
      0,
    );
  }
  /** A smooth patch without a rim */
  patch(color: Paint, points: readonly Dot[]) {
    this.blob(color, points, 0);
  }
  facet(color: Paint, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths along the line, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 70 ? 7 : 4);
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = deep(look, color, 0.72);
      ctx.beginPath();
      traceLimb(ctx, spots, Math.max(rim, 1.1 / pixel) / 2);
      ctx.fill();
    }
    ctx.fillStyle = flatColor ?? color;
    ctx.beginPath();
    traceLimb(ctx, spots);
    ctx.fill();
  }
  line(color: Paint, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))));
  }
  /** Many short lines of one colour */
  lines(color: Paint, width: number, list: readonly (readonly [Dot, Dot])[]) {
    this.stroke(color, width, (ctx) => {
      for (const [from, to] of list) {
        ctx.moveTo(...from);
        ctx.lineTo(...to);
      }
    });
  }
  curve(color: Paint, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: Paint, width: number, x: number, y: number, r: number, from: number, to: number) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: Paint, width: number, trace: (ctx: Ctx) => void) {
    const { ctx } = this;
    ctx.strokeStyle = this.flatColor ?? color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  clip(trace: (ctx: Ctx) => void, draw: () => void, rule: CanvasFillRule = 'nonzero') {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip(rule);
    draw();
    ctx.restore();
  }
}

/** One elephant is about 1.2 units high. */
const ROW = 1.12;
const COLUMN = 2.7;
/** Every so many rows there is a strip of land. */
const RIVER = 6;

interface Skin {
  color: string;
  far: string;
  wet: string;
  wetFar: string;
  shine: string;
  ear: string;
  fold: string;
}
interface Kit {
  waters: string[];
  foam: string;
  drop: string;
  dropEdge: string;
  ring: string;
  ivory: string;
  red: string;
  gold: string;
  green: string;
  blue: string;
  mud: string;
  grass: string;
  leaf: string;
  wood: string;
}

type Mood = 'happy' | 'joy' | 'calm' | 'wow' | 'cheeky';

// ── Water ───────────────────────────────────────────────────────────────────

/** A line of round puffs between two points of a wave */
function tracePuffs(ctx: Ctx, points: readonly Dot[], bulge: number) {
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    const size = Math.hypot(b[0] - a[0], b[1] - a[1]) * bulge;
    ctx.bezierCurveTo(a[0], a[1] - size, b[0], b[1] - size, b[0], b[1]);
  }
}

interface Drop {
  x: number;
  y: number;
  r: number;
  /** Where it flies to */
  a: number;
}
/** Drops with a tail, all in one shape */
function drawDrops(pen: Pen, kit: Kit, drops: readonly Drop[]) {
  pen.form(kit.drop, (ctx) => {
    for (const { x, y, r, a } of drops) {
      ctx.moveTo(...polar(x, y, r * 2.5, a + Math.PI));
      ctx.lineTo(...polar(x, y, r, a - 1.75));
      ctx.arc(x, y, r, a - 1.75, a + 1.75);
      ctx.closePath();
    }
  }, 0.018, kit.dropEdge);
}

/** Water from a trunk: a fan of drops in arcs that get bigger and fall down */
function drawFan(pen: Pen, kit: Kit, [x, y]: Dot, heading: number, spread: number, force: number, splash: number) {
  const rays = Math.round(mix(3, 8, splash));
  const steps = Math.round(mix(2, 5, splash));
  const drops: Drop[] = [];
  const jets: Dot[][] = [];
  for (let ray = 0; ray < rays; ray++) {
    const a = heading + spread * (ray / (rays - 1) - 0.5);
    const speed = force * mix(0.72, 1.28, splash) * (1 - Math.abs(ray / (rays - 1) - 0.5) * 0.3);
    const at = (t: number): Dot => [x + Math.cos(a) * speed * t, y + Math.sin(a) * speed * t + 0.62 * t * t];
    jets.push([at(0), at(0.15), at(0.3), at(0.42 + (ray % 2) * 0.12)]);
    for (let i = 1; i <= steps; i++) {
      const t = 0.5 + ((i - 0.6 + (ray % 2) * 0.5) / steps) * mix(0.4, 0.85, splash);
      const [dx, dy] = at(t);
      drops.push({ x: dx, y: dy, r: 0.018 + 0.026 * t * mix(0.8, 1.25, splash), a: Math.atan2(Math.sin(a) * speed + 1.24 * t, Math.cos(a) * speed) });
    }
  }
  for (const jet of jets) pen.curve(kit.dropEdge, 0.044, jet);
  for (const jet of jets) pen.curve(kit.drop, 0.026, jet);
  drawDrops(pen, kit, drops);
}

/** Water that jumps up around something, higher at the sides */
function drawCrown(pen: Pen, kit: Kit, x: number, y: number, r: number, splash: number) {
  const tongues = 8;
  const high = r * mix(0.45, 1.05, splash);
  const points: Dot[] = [];
  for (let i = 0; i <= tongues * 2; i++) {
    const t = i / (tongues * 2) - 0.5;
    const reach = 0.55 + ((i * 0.31) % 1) * 0.5;
    if (i % 2) points.push([x + t * r * 3.2, y - high * reach], [x + t * r * 3.3 + 0.02, y - high * reach * 0.94]);
    else points.push([x + t * r * 2.1, y - high * 0.2 * (1 - t * t * 4)]);
  }
  pen.form(kit.foam, (ctx) => {
    traceSmooth(ctx, [...points, [x + r * 0.7, y + r * 0.2], [x, y + r * 0.27], [x - r * 0.7, y + r * 0.2]]);
  }, 0.02, kit.dropEdge);
  const drops: Drop[] = [];
  for (let i = 0; i < Math.round(mix(4, 13, splash)); i++) {
    const t = ((i * 0.618) % 1) - 0.5;
    drops.push({ x: x + t * r * 3, y: y - high * (1.15 + ((i * 0.37) % 1) * 0.5) * (1 - t * t * 1.4), r: 0.022 + 0.022 * ((i * 0.53) % 1), a: Math.PI / 2 + t * 2.2 + (t > 0 ? Math.PI * 0.75 : -Math.PI * 0.75) });
  }
  drawDrops(pen, kit, drops);
}

/** Rings on the water around a leg or a body */
function drawRings(pen: Pen, kit: Kit, x: number, r: number, splash: number) {
  const count = 1 + Math.round(splash * 2);
  for (let i = count; i > 0; i--) {
    const wide = r + i * 0.1;
    pen.stroke(withAlpha(kit.ring, 0.95 - i * 0.2), 0.03 - i * 0.004, (ctx) => ctx.ellipse(x, 0.02, wide, wide * 0.26, 0, 0.35 * i - 0.2, Math.PI * (1.2 - i * 0.05)));
  }
  pen.form(kit.foam, (ctx) => {
    const n = Math.max(5, Math.round(r / 0.06));
    const edge = Array.from({ length: n + 1 }, (_, i): Dot => polar(0, 0, 1, Math.PI * (1 - i / n))).map(([dx, dy]): Dot => [x + dx * (r + 0.04), 0.01 + dy * r * 0.24]);
    ctx.moveTo(...edge[0]);
    for (let i = 1; i < edge.length; i++) {
      const size = 0.05 + (i % 3) * 0.012;
      ctx.bezierCurveTo(edge[i - 1][0], edge[i - 1][1] + size, edge[i][0], edge[i][1] + size, ...edge[i]);
    }
    for (let i = edge.length - 1; i >= 0; i--) ctx.lineTo(edge[i][0], edge[i][1] - 0.03);
    ctx.closePath();
  }, 0);
}

function drawSoap(pen: Pen, kit: Kit, spots: readonly (readonly [x: number, y: number, r: number])[]) {
  for (const [x, y, r] of spots) {
    pen.form(withAlpha(kit.foam, 0.4), (ctx) => ctx.arc(x, y, r, 0, TAU), 0.014, kit.dropEdge);
    pen.arc(kit.foam, r * 0.2, x, y, r * 0.66, Math.PI * 1.05, Math.PI * 1.5);
  }
}

/** A pile of foam, from the bottom up */
function drawFoam(pen: Pen, kit: Kit, x: number, y: number, w: number, h: number) {
  const puffs: [number, number, number][] = [];
  for (let level = 0; level < 4; level++) {
    const n = 4 - level;
    for (let i = 0; i < n; i++) puffs.push([x + (i - (n - 1) / 2) * w * 0.3 + (level % 2) * 0.012, y - level * h * 0.25 - (i % 2) * 0.016, w * (0.24 - level * 0.026)]);
  }
  pen.form(kit.foam, (ctx) => {
    for (const [px, py, r] of puffs) {
      ctx.moveTo(px + r, py);
      ctx.arc(px, py, r, 0, TAU);
    }
  }, 0.036, kit.dropEdge);
  for (const [px, py, r] of puffs) pen.arc(light(pen.look, kit.dropEdge, 0.55), 0.014, px, py, r * 0.62, 0.3, 1.7);
}

// ── Elephants ───────────────────────────────────────────────────────────────

const TRUNKS = {
  /** Over the own back */
  shower: [[0.84, -0.9], [1.14, -0.9], [1.3, -1.16], [1.16, -1.46], [0.86, -1.58], [0.62, -1.5]],
  forward: [[0.84, -0.9], [1.1, -0.78], [1.32, -0.88], [1.42, -1.12], [1.54, -1.3]],
  drink: [[0.84, -0.9], [1.08, -0.78], [1.16, -0.5], [1.18, -0.2], [1.2, 0.1]],
  scrub: [[0.84, -0.9], [1.14, -0.94], [1.24, -1.24], [1.02, -1.52], [0.66, -1.56], [0.34, -1.42]],
  raised: [[0.84, -0.9], [1.12, -0.86], [1.28, -1.08], [1.2, -1.36], [1.3, -1.56]],
  carry: [[0.84, -0.9], [1.08, -0.72], [1.28, -0.66], [1.42, -0.82]],
} satisfies Record<string, Dot[]>;
type TrunkName = keyof typeof TRUNKS;

/** A trunk with folds across it that follow the bend. It grows out of the head without a line. */
function drawTrunk(pen: Pen, skin: Skin, points: readonly Dot[], thick = 1) {
  const widths = [0.19, 0.145, 0.115, 0.092, 0.076, 0.07].map((w) => w * thick);
  pen.limb(skin.color, points, widths, 0);
  const spots = sampleLimb(points, widths, 4);
  pen.stroke(skin.fold, 0.017, (ctx) => {
    for (const { x, y, w, a } of spots.slice(3, -1)) {
      const [nx, ny] = [Math.sin(a), -Math.cos(a)];
      const [bx, by] = [Math.cos(a) * w * 0.3, Math.sin(a) * w * 0.3];
      ctx.moveTo(x - nx * w * 0.86, y - ny * w * 0.86);
      ctx.quadraticCurveTo(x + bx, y + by, x + nx * w * 0.35, y + ny * w * 0.35);
    }
  });
  const { x, y, w, a } = spots[spots.length - 1];
  pen.disc(deep(pen.look, skin.ear, 0.3), x + Math.cos(a) * w * 0.55, y + Math.sin(a) * w * 0.55, w * 0.34, w * 0.72, a);
}

const EAR: readonly Dot[] = [[0.06, -0.1], [-0.16, -0.24], [-0.4, -0.18], [-0.5, 0.08], [-0.4, 0.36], [-0.2, 0.54], [-0.06, 0.4], [0.04, 0.16]];
function drawEar(pen: Pen, skin: Skin, x: number, y: number, size: number, turn = 0, mirror = false) {
  pen.at(x, y, size, (own) => {
    own.blob(skin.color, EAR);
    own.patch(skin.ear, EAR.map(([ex, ey]): Dot => [-0.2 + (ex + 0.2) * 0.72, 0.1 + (ey - 0.1) * 0.74]));
    own.curve(skin.fold, 0.018, [[-0.02, 0.0], [-0.14, 0.1], [-0.18, 0.3]]);
    own.curve(skin.fold, 0.016, [[-0.14, -0.06], [-0.28, 0.02], [-0.32, 0.2]]);
  }, turn, mirror);
}

function drawEye(pen: Pen, x: number, y: number, mood: Mood, size = 1) {
  const { ink, pale } = pen.look;
  const r = 0.052 * size;
  if (mood === 'joy') return pen.arc(ink, 0.026, x, y + r * 0.4, r, Math.PI * 1.08, Math.PI * 1.92);
  if (mood === 'calm') {
    pen.arc(ink, 0.026, x, y - r * 0.4, r, 0.15, Math.PI - 0.15);
    return pen.lines(ink, 0.016, [[[x + r * 0.7, y + r * 0.25], [x + r * 1.35, y + r * 0.55]], [[x + r * 0.2, y + r * 0.6], [x + r * 0.45, y + r * 1.15]]]);
  }
  pen.ball(pale, x, y, r * (mood === 'wow' ? 1.25 : 1), r * (mood === 'wow' ? 1.3 : 1.05), 0, 0.016);
  pen.disc(ink, x + r * 0.25, y, r * 0.58);
  pen.disc(pale, x + r * 0.42, y - r * 0.26, r * 0.2);
  if (mood === 'cheeky') pen.line(ink, 0.024, [x - r * 1.3, y - r * 1.9], [x + r * 1.2, y - r * 1.2]);
}

interface Posture {
  trunk: readonly Dot[];
  mood: Mood;
  /** How far the water reaches up, from the feet. 0 on dry land */
  depth: number;
  calf?: boolean;
  earTurn?: number;
  /** Front leg that is lifted */
  lift?: boolean;
  /** Something on the back, drawn behind the head */
  back?: (pen: Pen) => void;
}

/** An elephant from the side. The feet are at y = 0, and it looks to the right. */
function drawElephant(pen: Pen, kit: Kit, skin: Skin, { trunk, mood, depth, calf, earTurn = 0, lift, back }: Posture) {
  const { look } = pen;
  const lower = (own: Pen, color: string, far: string) => {
    const foot = (x: number, tone: string) => {
      own.limb(tone, [[x * 0.92, -0.66], [x, -0.36], [x + 0.01, -0.13]], [0.2, 0.15, 0.155]);
      own.box(tone, x - 0.17, -0.14, 0.35, 0.14, [0.04, 0.04, 0.05, 0.05]);
      own.flat(tone, x - 0.14, -0.2, 0.3, 0.12);
    };
    foot(-0.2, far);
    foot(0.14, far);
    own.blob(color, [[-0.68, -0.62], [-0.72, -0.86], [-0.54, -1.1], [-0.2, -1.2], [0.14, -1.14], [0.46, -1.16], [0.66, -0.94], [0.6, -0.6], [0.34, -0.44], [0, -0.38], [-0.38, -0.42]]);
    foot(-0.47, color);
    if (lift) {
      own.limb(color, [[0.4, -0.62], [0.68, -0.52], [0.86, -0.26]], [0.2, 0.15, 0.13]);
      own.dots(kit.ivory, 0.034, [[0.84, -0.12], [0.92, -0.14], [0.98, -0.2]]);
    } else foot(0.4, color);
    own.patch(color, [[-0.66, -0.7], [-0.4, -0.95], [0.4, -0.95], [0.6, -0.7], [0.5, -0.5], [0.3, -0.52], [0, -0.44], [-0.36, -0.5], [-0.6, -0.5]]);
  };
  // Tail
  pen.curve(deep(look, skin.color, 0.6), 0.066, [[-0.66, -0.88], [-0.82, -0.74], [-0.84, -0.54]]);
  pen.curve(skin.color, 0.036, [[-0.66, -0.88], [-0.82, -0.74], [-0.84, -0.54]]);
  pen.blob(deep(look, skin.color, 0.6), [[-0.84, -0.56], [-0.78, -0.46], [-0.86, -0.36], [-0.9, -0.48]], 0);
  lower(pen, skin.color, skin.far);
  // Light from above, folds along the body
  pen.patch(skin.shine, [[-0.56, -1.0], [-0.24, -1.14], [0.16, -1.09], [0.1, -1.0], [-0.24, -1.02], [-0.5, -0.9]]);
  if (depth > 0) {
    // The tide mark on the skin
    const top = -depth - 0.2;
    pen.clip((ctx) => {
      ctx.moveTo(-1, 0.2);
      ctx.lineTo(-1, top);
      for (let i = 0; i < 8; i++) ctx.quadraticCurveTo(-1 + (i + 0.5) * 0.25, top + (i % 2 ? 0.1 : -0.07), -1 + (i + 1) * 0.25, top + (i % 3) * 0.03);
      ctx.lineTo(1, 0.2);
      ctx.closePath();
    }, () => lower(pen, skin.wet, skin.wetFar));
  }
  const folds: Dot[][] = [
    [[-0.58, -0.86], [-0.48, -0.74], [-0.46, -0.6]], [[-0.48, -0.9], [-0.37, -0.76], [-0.35, -0.6]],
    [[-0.16, -0.5], [0.02, -0.46], [0.2, -0.5]], [[-0.1, -0.58], [0.02, -0.55], [0.14, -0.58]],
    [[-0.58, -0.42], [-0.47, -0.39], [-0.36, -0.42]], [[-0.58, -0.35], [-0.47, -0.32], [-0.36, -0.35]],
    ...(lift ? [] : [[[0.29, -0.42], [0.4, -0.39], [0.51, -0.42]], [[0.29, -0.35], [0.4, -0.32], [0.51, -0.35]]] as Dot[][]),
  ];
  for (const fold of folds) pen.curve(depth > 0 && fold[0][1] > -depth - 0.2 ? deep(look, skin.fold, 0.25) : skin.fold, 0.018, fold);
  if (depth < 0.1) for (const x of lift ? [-0.47] : [-0.47, 0.4]) pen.form(kit.ivory, (ctx) => {
    for (const dx of [-0.07, 0.02, 0.11]) {
      ctx.moveTo(x + dx + 0.036, 0);
      ctx.arc(x + dx, 0, 0.036, 0, Math.PI, true);
    }
  }, 0);
  back?.(pen);
  // Head
  const tall = calf ? 1.16 : 1;
  pen.at(0.66, -0.98, tall, (own) => {
    const line = trunk.map(([x, y]): Dot => [x - 0.66, y + 0.98]);
    own.limb(skin.color, line, [0.19, 0.145, 0.115, 0.092, 0.076, 0.07]);
    own.blob(skin.color, [[-0.2, -0.24], [0.04, -0.38], [0.28, -0.26], [0.36, -0.02], [0.28, 0.2], [0.12, 0.36], [-0.08, 0.34], [-0.22, 0.12]]);
    own.patch(skin.shine, [[-0.02, -0.33], [0.14, -0.31], [0.25, -0.2], [0.12, -0.2]]);
    // Mouth
    if (mood === 'joy' || mood === 'wow') {
      own.blob(deep(look, kit.red, 0.55), [[0.08, 0.2], [0.22, 0.16], [0.27, 0.24], [0.18, 0.33], [0.09, 0.3]], 0.016);
      own.disc(kit.red, 0.18, 0.28, 0.05, 0.03);
    } else own.curve(look.ink, 0.022, [[0.04, 0.2], [0.13, 0.26], [0.24, 0.22]]);
    drawTrunk(own, skin, line);
    if (!calf) own.limb(kit.ivory, [[0.19, 0.12], [0.3, 0.24], [0.42, 0.22]], [0.045, 0.035, 0.014]);
    drawEye(own, 0.15, -0.08, mood, calf ? 1.25 : 1);
    own.disc(withAlpha(skin.ear, 0.75), 0.06, 0.08, 0.06, 0.036);
    drawEar(own, skin, -0.1, -0.1, 1, earTurn);
  });
}

/** Clips away what is under water. `y` is the surface. */
const above = (pen: Pen, draw: () => void) => pen.clip((ctx) => {
  ctx.moveTo(-3, -4);
  ctx.lineTo(3, -4);
  ctx.lineTo(3, 0.03);
  for (let i = 0; i < 24; i++) ctx.quadraticCurveTo(3 - (i + 0.5) * 0.25, i % 2 ? 0.0 : 0.07, 3 - (i + 1) * 0.25, 0.03);
  ctx.closePath();
}, draw);

/** An elephant that stands in the water. The surface is at y = 0. */
function bather(pen: Pen, kit: Kit, skin: Skin, posture: Posture, splash: number) {
  const { depth } = posture;
  above(pen, () => pen.at(0, depth, 1, (own) => drawElephant(own, kit, skin, posture)));
  if (depth > 0.42) drawRings(pen, kit, 0, 0.68, splash);
  else for (const x of [-0.47, 0.4]) drawRings(pen, kit, x, 0.17, splash);
}

const calfTrunk = (trunk: readonly Dot[], short = 0.78): Dot[] => trunk.map(([x, y]) => [0.84 + (x - 0.84) * short, -0.9 + (y + 0.9) * short]);
const tipOf = (trunk: readonly Dot[]): { at: Dot; a: number } => {
  const [before, end] = trunk.slice(-2);
  return { at: end, a: Math.atan2(end[1] - before[1], end[0] - before[0]) };
};

/** Two bent legs, a long neck and a lot of dignity */
function drawEgret(pen: Pen, kit: Kit, x: number, y: number, size: number, mirror = false, broom = false) {
  pen.at(x, y, size, (own) => {
    const { look } = own;
    const white = kit.foam;
    own.lines(look.ink, 0.034, [[[-0.06, -0.32], [-0.04, 0]], [[0.06, -0.32], [0.1, -0.16]], [[0.1, -0.16], [0.05, 0]]]);
    if (broom) {
      own.line(kit.wood, 0.05, [0.16, -0.66], [0.52, -0.1]);
      own.poly(kit.gold, [[0.42, -0.14], [0.58, -0.2], [0.76, 0.02], [0.44, 0.06]], 0.024);
    }
    own.blob(white, [[-0.42, -0.24], [-0.2, -0.5], [0.12, -0.56], [0.22, -0.42], [0.08, -0.28], [-0.14, -0.24]], 0.034);
    own.limb(white, [[0.1, -0.46], [0.28, -0.62], [0.12, -0.8], [0.22, -0.98]], [0.1, 0.06, 0.05, 0.06], 0.034);
    own.poly(kit.gold, [[0.26, -1.03], [0.54, -0.94], [0.26, -0.92]], 0.026);
    own.disc(look.ink, 0.23, -0.99, 0.022);
    own.curve(light(look, kit.dropEdge, 0.3), 0.022, [[-0.28, -0.28], [-0.08, -0.42], [0.12, -0.42]]);
  }, 0, mirror, 0.03);
}

// ── Scenes in the water ─────────────────────────────────────────────────────

/** The surface is at y = 0. `roll` chooses details. */
type Scene = (pen: Pen, kit: Kit, skins: readonly Skin[], splash: number, roll: number) => void;

const CALM: readonly Scene[] = [
  // A shower for the own back
  (pen, kit, [skin], splash, roll) => {
    const { at, a } = tipOf(TRUNKS.shower);
    bather(pen, kit, skin, { trunk: TRUNKS.shower, mood: roll < 0.5 ? 'calm' : 'joy', depth: 0.3, earTurn: 0.12 }, splash);
    pen.at(0, 0.3, 1, (own) => drawFan(own, kit, at, a - 0.5, 1.3, 1.0, splash));
  },
  // A drink, with egrets on the back
  (pen, kit, [skin], splash, roll) => {
    bather(pen, kit, skin, { trunk: TRUNKS.drink, mood: 'happy', depth: 0.36, earTurn: roll < 0.5 ? 0 : -0.14, back: (own) => {
      drawEgret(own, kit, -0.36, -1.13, 0.46, roll < 0.5);
      if (roll > 0.3) drawEgret(own, kit, 0.08, -1.13, 0.4, roll >= 0.5);
    } }, splash);
    drawSoap(pen, kit, [[1.32, -0.05, 0.07], [1.06, -0.03, 0.05], [1.25, -0.16, 0.045], [1.42, -0.16, 0.035]]);
    pen.at(1.2, 0, 1, (own) => drawRings(own, kit, 0, 0.12, splash));
  },
  // Mother and calf
  (pen, kit, [skin, other], splash) => {
    pen.at(-0.42, 0, 1, (own) => bather(own, kit, skin, { trunk: TRUNKS.carry, mood: 'happy', depth: 0.34 }, splash));
    pen.at(1.06, 0.08, 0.6, (own) => bather(own, kit, other, { trunk: calfTrunk(TRUNKS.raised), mood: 'joy', depth: 0.3, calf: true, earTurn: 0.15 }, splash), 0, true);
  },
];

const PLAY: readonly Scene[] = [
  // Water for the calf, whether it wants it or not
  (pen, kit, [skin, other], splash, roll) => {
    const { at, a } = tipOf(TRUNKS.forward);
    pen.at(-1.02, 0.12, 0.56, (own) => bather(own, kit, other, { trunk: calfTrunk(TRUNKS.raised), mood: roll < 0.5 ? 'joy' : 'wow', depth: 0.34, calf: true, earTurn: 0.2 }, splash));
    pen.at(0.28, 0, 1, (own) => {
      bather(own, kit, skin, { trunk: TRUNKS.forward, mood: 'cheeky', depth: 0.32, earTurn: -0.1 }, splash);
      own.at(0, 0.32, 1, (body) => drawFan(body, kit, at, a, 1.0, 1.25, splash));
    }, 0, true);
  },
  // Snorkelling
  (pen, kit, [skin], splash) => {
    above(pen, () => {
      pen.limb(skin.color, [[0.3, 0.05], [0.5, -0.12], [0.58, -0.42], [0.56, -0.76], [0.62, -0.96]], [0.17, 0.13, 0.1, 0.085, 0.09]);
      pen.blob(skin.color, [[-0.34, 0.2], [-0.3, -0.16], [-0.06, -0.34], [0.2, -0.32], [0.4, -0.14], [0.44, 0.2]]);
      drawTrunk(pen, skin, [[0.3, 0.05], [0.5, -0.12], [0.58, -0.42], [0.56, -0.76], [0.62, -0.96]], 1);
      pen.patch(skin.shine, [[-0.14, -0.26], [0.06, -0.3], [0.2, -0.26], [0.04, -0.2]]);
      // Diving mask
      pen.line(kit.red, 0.06, [-0.3, -0.1], [0.12, -0.08]);
      pen.box(kit.red, 0.06, -0.2, 0.32, 0.22, 0.08);
      pen.flat(light(pen.look, kit.drop, 0.3), 0.1, -0.16, 0.24, 0.14, 0.05);
      drawEye(pen, 0.22, -0.09, 'wow', 0.9);
      drawEar(pen, skin, -0.12, -0.06, 0.8, 0.9);
      // The back is an island far behind.
      pen.blob(skin.wet, [[-1.3, 0.2], [-1.2, -0.06], [-0.95, -0.16], [-0.66, -0.06], [-0.56, 0.2]]);
    });
    pen.disc(kit.dropEdge, 0.62, -1.02, 0.07, 0.034, 0.1);
    drawSoap(pen, kit, [[0.68, -1.14, 0.06], [0.58, -1.26, 0.045], [0.74, -1.32, 0.07], [0.62, -1.44, 0.04]]);
    drawRings(pen, kit, 0.06, 0.44, splash);
    drawRings(pen, kit, -0.93, 0.34, splash);
  },
  // A hat of foam and a brush for the back
  (pen, kit, [skin], splash, roll) => {
    const [bx, by] = tipOf(TRUNKS.scrub).at;
    bather(pen, kit, skin, { trunk: TRUNKS.scrub, mood: roll < 0.6 ? 'calm' : 'happy', depth: 0.38, back: (own) => drawFoam(own, kit, -0.24, -1.14, 0.7, 0.16) }, splash);
    pen.at(bx, by + 0.38, 1, (own) => {
      own.box(kit.wood, -0.19, 0.0, 0.38, 0.1, 0.05);
      own.lines(kit.foam, 0.034, [-0.14, -0.07, 0, 0.07, 0.14].map((x): [Dot, Dot] => [[x, 0.11], [x, 0.19]]));
    }, -0.12);
    drawFoam(pen, kit, 0.66, -0.98, 0.62, 0.42);
    drawSoap(pen, kit, [[0.2, -1.42, 0.07], [-0.1, -1.3, 0.05], [1.36, -1.3, 0.08], [1.46, -1.06, 0.05], [-0.62, -1.2, 0.06]]);
  },
  // Floating on the back, with a fountain
  (pen, kit, [skin], splash, roll) => {
    const trunk: Dot[] = [[0.72, -0.12], [0.98, -0.2], [1.06, -0.46], [0.98, -0.74], [1.04, -0.92]];
    above(pen, () => {
      for (const [x, tone] of [[-0.42, skin.far], [0.22, skin.far], [-0.62, skin.color], [0.06, skin.color]] as const) {
        const lean = x < 0 ? -0.08 : 0.08;
        pen.limb(tone, [[x, -0.1], [x + lean * 0.5, -0.42], [x + lean, -0.66]], [0.17, 0.145, 0.15]);
        pen.ball(light(pen.look, tone, 0.2), x + lean * 1.1, -0.74, 0.145, 0.07, 0, 0.018);
        pen.dots(kit.ivory, 0.03, [-0.08, 0, 0.08].map((dx): Dot => [x + lean * 1.1 + dx, -0.79]));
      }
      pen.blob(skin.color, [[-0.92, 0.2], [-0.86, -0.1], [-0.5, -0.32], [0, -0.38], [0.42, -0.28], [0.6, 0], [0.6, 0.2]]);
      pen.patch(skin.shine, [[-0.7, -0.08], [-0.4, -0.25], [0.04, -0.3], [0.36, -0.2], [0.1, -0.16], [-0.4, -0.12]]);
      drawEar(pen, skin, 0.56, 0.02, 0.8, 0.5);
      pen.limb(skin.color, trunk, [0.17, 0.13, 0.1, 0.08, 0.076]);
      pen.blob(skin.color, [[0.38, 0.2], [0.42, -0.18], [0.62, -0.32], [0.84, -0.26], [0.96, -0.04], [0.92, 0.2]]);
      drawTrunk(pen, skin, trunk, 0.92);
      drawEye(pen, 0.68, -0.1, 'joy');
      pen.curve(pen.look.ink, 0.022, [[0.54, -0.02], [0.6, 0.02], [0.7, 0.0]]);
    });
    if (roll < 0.6) drawEgret(pen, kit, -0.24, -0.35, 0.42, roll < 0.3);
    drawFan(pen, kit, [1.04, -0.94], -Math.PI / 2, 1.5, 0.85, splash);
    drawRings(pen, kit, 0, 0.94, splash);
  },
  // Head first
  (pen, kit, [skin], splash) => {
    drawCrown(pen, kit, 0, 0.04, 0.7, splash);
    above(pen, () => {
      for (const [x, tone] of [[0.24, skin.wetFar], [-0.2, skin.wet]] as const) {
        const lean = x < 0 ? -0.16 : 0.2;
        pen.limb(tone, [[x, -0.4], [x + lean * 0.7, -0.76], [x + lean, -1.04]], [0.2, 0.15, 0.15]);
        pen.ball(light(pen.look, tone, 0.24), x + lean * 1.08, -1.12, 0.15, 0.08, lean, 0.018);
        pen.dots(kit.ivory, 0.032, [-0.08, 0, 0.08].map((dx): Dot => [x + lean * 1.08 + dx, -1.16 + dx * lean]));
        pen.curve(skin.fold, 0.018, [[x + lean * 0.6 - 0.11, -0.72], [x + lean * 0.6, -0.68], [x + lean * 0.6 + 0.11, -0.72]]);
      }
      pen.blob(skin.wet, [[-0.52, 0.2], [-0.54, -0.2], [-0.36, -0.54], [0, -0.64], [0.36, -0.54], [0.54, -0.2], [0.52, 0.2]]);
      pen.patch(light(pen.look, skin.wet, 0.2), [[-0.4, -0.24], [-0.28, -0.46], [-0.08, -0.54], [-0.16, -0.38], [-0.28, -0.2]]);
      pen.curve(deep(pen.look, skin.wet, 0.6), 0.07, [[0, -0.6], [0.06, -0.38], [-0.04, -0.22]]);
      pen.curve(skin.wet, 0.038, [[0, -0.6], [0.06, -0.38], [-0.04, -0.22]]);
      pen.disc(deep(pen.look, skin.wet, 0.6), -0.05, -0.16, 0.04, 0.07);
    });
    drawRings(pen, kit, 0, 0.56, splash);
    drawSoap(pen, kit, [[0.86, -0.04, 0.08], [1.0, -0.14, 0.05], [0.92, -0.26, 0.04]]);
  },
  // From the front, very proud of the beard
  (pen, kit, [skin], splash, roll) => {
    above(pen, () => {
      pen.blob(skin.far, [[-0.56, 0.2], [-0.6, -0.4], [-0.36, -0.74], [0.36, -0.74], [0.6, -0.4], [0.56, 0.2]]);
      drawEar(pen, skin, -0.24, -0.86, 1.12, -0.08);
      drawEar(pen, skin, 0.24, -0.86, 1.12, 0.08, true);
      const trunk: Dot[] = [[0, -0.66], [0.02, -0.4], [0.2, -0.24], [0.44, -0.34], [0.48, -0.56]];
      pen.blob(skin.color, [[-0.34, -0.5], [-0.38, -0.84], [-0.24, -1.12], [0, -1.2], [0.24, -1.12], [0.38, -0.84], [0.34, -0.5], [0, -0.36]]);
      pen.patch(skin.shine, [[-0.2, -1.02], [0, -1.13], [0.2, -1.02], [0, -0.98]]);
      for (const s of [-1, 1]) {
        drawEye(pen, s * 0.21, -0.76, roll < 0.5 ? 'joy' : 'happy', 1.1);
        pen.limb(kit.ivory, [[s * 0.2, -0.5], [s * 0.27, -0.36], [s * 0.22, -0.26]], [0.05, 0.04, 0.016]);
      }
      drawFoam(pen, kit, 0, -0.24, 0.66, 0.26);
      pen.limb(skin.color, trunk, [0.17, 0.13, 0.11, 0.09, 0.08]);
      drawTrunk(pen, skin, trunk, 0.94);
    });
    drawFoam(pen, kit, 0, -1.16, 0.66, 0.42);
    drawRings(pen, kit, 0, 0.58, splash);
    drawSoap(pen, kit, [[0.86, -0.6, 0.08], [0.96, -0.84, 0.05], [-0.9, -0.76, 0.06], [-0.86, -1.16, 0.08]]);
  },
  // A bucket from above
  (pen, kit, [skin, other], splash) => {
    bather(pen, kit, skin, { trunk: TRUNKS.drink, mood: 'wow', depth: 0.42, back: (own) => {
      own.at(-0.24, -1.1, 0.54, (calf) => drawElephant(calf, kit, other, { trunk: calfTrunk(TRUNKS.forward, 1), mood: 'joy', depth: 0, calf: true, earTurn: 0.1 }));
    } }, splash);
    pen.at(1.2, 0, 1, (own) => drawRings(own, kit, 0, 0.12, splash));
    const [x, y] = [0.62, -1.42];
    const spill: Dot[] = [[0.12, 0.0], [0.26, 0.1], [0.3, 0.42], [0.44, 0.56], [0.5, 0.8], [0.4, 0.78], [0.32, 0.66], [0.24, 0.84], [0.14, 0.68], [0.04, 0.74], [-0.04, 0.6], [0.04, 0.46], [0.1, 0.24]];
    pen.form(kit.drop, (ctx) => traceSmooth(ctx, spill.map(([dx, dy]): Dot => [x + dx, y + dy])), 0.02, kit.dropEdge);
    pen.curve(kit.foam, 0.03, [[x + 0.2, y + 0.14], [x + 0.2, y + 0.4], [x + 0.3, y + 0.54]]);
    drawDrops(pen, kit, Array.from({ length: Math.round(mix(3, 9, splash)) }, (_, i): Drop => {
      const a = -Math.PI / 2 + (i % 2 ? 1 : -1) * (0.5 + i * 0.13);
      const [dx, dy] = polar(x + 0.18, y + 0.5, 0.36 + (i % 3) * 0.09, a);
      return { x: dx, y: dy, r: 0.03 + (i % 3) * 0.006, a };
    }));
    pen.at(x, y, 1, (own) => {
      own.stroke(own.look.ink, 0.024, (ctx) => ctx.ellipse(0, -0.14, 0.17, 0.2, 0, 0, Math.PI));
      own.poly(kit.blue, [[-0.19, -0.16], [0.19, -0.16], [0.13, 0.18], [-0.13, 0.18]]);
      own.curve(light(own.look, kit.blue, 0.5), 0.03, [[-0.16, 0.06], [0, 0.09], [0.16, 0.06]]);
      own.ball(deep(own.look, kit.blue, 0.4), 0, -0.16, 0.19, 0.06);
    }, 2.0);
  },
  // Here comes the calf
  (pen, kit, [skin], splash, roll) => {
    pen.disc(withAlpha(kit.dropEdge, 0.35), 0, 0.02, 0.6, 0.13);
    drawRings(pen, kit, 0, 0.62, splash);
    pen.at(-0.08, -0.5, 0.74, (own) => {
      own.limb(skin.far, [[-0.3, -0.5], [-0.46, -0.24], [-0.32, -0.08]], [0.18, 0.15, 0.14]);
      own.limb(skin.far, [[0.3, -0.5], [0.52, -0.3], [0.7, -0.34]], [0.17, 0.14, 0.13]);
      drawElephant(own, kit, skin, { trunk: calfTrunk(TRUNKS.raised, 0.86), mood: roll < 0.5 ? 'joy' : 'wow', depth: 0, calf: true, earTurn: 0.7 });
      // Swimming ring
      own.at(-0.04, -0.62, 1, (ring) => {
        ring.stroke(deep(ring.look, kit.red, 0.72), 0.27, (ctx) => ctx.ellipse(0, 0, 0.72, 0.17, 0, -0.25, Math.PI + 0.25));
        ring.stroke(kit.red, 0.22, (ctx) => ctx.ellipse(0, 0, 0.72, 0.17, 0, -0.25, Math.PI + 0.25));
        ring.stroke(kit.foam, 0.22, (ctx) => {
          for (const a of [0.1, 0.9, 1.7, 2.5]) {
            ctx.moveTo(Math.cos(a) * 0.72, Math.sin(a) * 0.17);
            ctx.ellipse(0, 0, 0.72, 0.17, 0, a, a + 0.32);
          }
        });
      });
    }, -0.24);
    drawDrops(pen, kit, Array.from({ length: Math.round(mix(3, 10, splash)) }, (_, i): Drop => ({ x: ((i * 0.618) % 1) * 1.5 - 0.8, y: -0.16 - ((i * 0.37) % 1) * 0.3, r: 0.03 + (i % 3) * 0.008, a: Math.PI / 2 })));
  },
  // Sunglasses, a drink with a straw and a parasol
  (pen, kit, [skin], splash) => {
    pen.line(kit.wood, 0.05, [-0.5, 0], [-0.34, -1.3]);
    pen.form(kit.gold, (ctx) => {
      ctx.arc(-0.33, -1.22, 0.6, Math.PI + 0.1, TAU + 0.1);
      ctx.closePath();
    });
    pen.clip((ctx) => {
      ctx.arc(-0.33, -1.22, 0.6, Math.PI + 0.1, TAU + 0.1);
      ctx.closePath();
    }, () => {
      for (const [from, to] of [[-0.62, -0.3], [0.05, 0.42]]) pen.facet(kit.red, [-0.31, -1.84], [-0.33 + from, -1.1], [-0.33 + to, -1.1]);
    });
    bather(pen, kit, skin, { trunk: TRUNKS.carry, mood: 'happy', depth: 0.62 }, splash);
    pen.at(0.66, -0.98 + 0.62, 1, (own) => {
      own.box(own.look.ink, 0.04, -0.17, 0.2, 0.15, 0.05, 0);
      own.line(own.look.ink, 0.034, [-0.12, -0.12], [0.3, -0.13]);
      own.box(own.look.ink, 0.27, -0.17, 0.1, 0.14, 0.04, 0);
      own.line(own.look.pale, 0.02, [0.08, -0.06], [0.14, -0.13]);
    });
    pen.at(1.44, -0.24, 1, (own) => {
      own.curve(kit.red, 0.03, [[0.02, -0.16], [0.04, -0.34], [0.16, -0.38]]);
      own.poly(kit.gold, [[-0.12, -0.2], [0.12, -0.2], [0.08, 0.12], [-0.08, 0.12]]);
      own.ball(kit.green, -0.12, -0.2, 0.07, 0.07, 0, 0.018);
    }, 0.1);
  },
];

// ── On the bank ─────────────────────────────────────────────────────────────

/** The bird that tests the temperature. It does not trust the elephants. */
const testTheWater: Scene = (pen, kit, _skins, splash) => {
  pen.at(-0.1, 0, 0.92, (own) => {
    const { look } = own;
    const stone = lerpColor(kit.foam, look.ink, 0.4);
    above(own, () => {
      own.blob(stone, [[-0.62, 0.2], [-0.56, -0.12], [-0.26, -0.26], [0.1, -0.22], [0.3, -0.06], [0.34, 0.2]]);
      own.patch(light(look, stone, 0.35), [[-0.46, -0.1], [-0.24, -0.2], [0.02, -0.17], [-0.16, -0.12]]);
    });
    drawRings(own, kit, -0.14, 0.42, splash);
    drawRings(own, kit, 0.41, 0.06, splash);
    own.line(look.ink, 0.03, [-0.08, -0.36], [-0.1, -0.22]);
    own.line(look.ink, 0.03, [0.04, -0.36], [0.36, -0.12], [0.4, 0.06]);
    own.blob(kit.red, [[-0.38, -0.62], [-0.2, -0.62], [-0.06, -0.82], [0.14, -0.8], [0.22, -0.6], [0.12, -0.38], [-0.1, -0.34]]);
    own.patch(kit.gold, [[0.18, -0.58], [0.1, -0.4], [-0.06, -0.36], [0.02, -0.56]]);
    own.poly(kit.gold, [[0.19, -0.7], [0.36, -0.64], [0.18, -0.6]], 0.02);
    drawEye(own, 0.08, -0.69, 'wow', 0.9);
    // Thermometer
    own.line(look.ink, 0.12, [0.56, -0.62], [0.56, 0.0]);
    own.line(kit.foam, 0.076, [0.56, -0.62], [0.56, 0.0]);
    own.line(kit.red, 0.036, [0.56, -0.4], [0.56, 0.02]);
    own.ball(kit.red, 0.56, 0.04, 0.07, 0.07, 0, 0.022);
  });
};

/** Mud, smooth and shining, from the top of the bank to the water. The start is at (0, 0). */
function drawSlide(pen: Pen, kit: Kit, skins: readonly Skin[], splash: number) {
  const { look } = pen;
  const wet = deep(look, kit.mud, 0.22);
  const hill = deep(look, kit.grass, 0.14);
  pen.blob(hill, [[-1.3, 0.3], [-1.02, -0.12], [-0.7, -0.62], [-0.24, -0.78], [0.2, -0.56], [0.62, 0.0], [1.1, 0.3], [0.8, 0.5], [-0.9, 0.5]]);
  pen.patch(light(look, hill, 0.22), [[-0.9, -0.16], [-0.64, -0.54], [-0.26, -0.7], [-0.02, -0.64], [-0.34, -0.5], [-0.62, -0.2]]);
  const lane: Dot[] = [[-0.2, -0.56], [0.16, -0.3], [0.46, 0.14], [0.92, 0.5], [1.5, 0.72]];
  const spots = sampleLimb(lane, [0.17, 0.22, 0.27, 0.32, 0.36], 6);
  pen.form(light(look, kit.mud, 0.3), (ctx) => traceLimb(ctx, spots));
  pen.form(wet, (ctx) => traceLimb(ctx, spots.map((spot) => ({ ...spot, w: spot.w * 0.72 }))), 0);
  const inside = (side: number): Dot[] => spots.filter((_, i) => i % 3 === 0).map(({ x, y, w, a }): Dot => [x + Math.sin(a) * w * side, y - Math.cos(a) * w * side]);
  pen.curve(light(look, wet, 0.6), 0.05, inside(0.5));
  pen.curve(light(look, wet, 0.35), 0.03, inside(-0.45));
  // Sitting down is part of the plan.
  pen.at(0.62, 0.2, 0.86, (own) => {
    const [skin] = skins;
    own.limb(skin.far, [[0.2, -0.14], [0.52, -0.2], [0.74, -0.36]], [0.17, 0.15, 0.14]);
    own.limb(skin.far, [[0.1, -0.7], [0.42, -0.94], [0.56, -1.2]], [0.14, 0.12, 0.11]);
    own.blob(skin.color, [[-0.44, -0.06], [-0.5, -0.4], [-0.34, -0.84], [-0.04, -1.0], [0.24, -0.84], [0.34, -0.44], [0.26, -0.08], [-0.1, 0.06]]);
    own.patch(skin.shine, [[-0.4, -0.4], [-0.26, -0.78], [-0.06, -0.9], [-0.14, -0.7], [-0.28, -0.4]]);
    own.limb(skin.color, [[0.02, -0.12], [0.4, -0.08], [0.7, -0.14]], [0.2, 0.17, 0.15]);
    own.ball(light(look, skin.color, 0.22), 0.83, -0.16, 0.07, 0.15, -0.1, 0.018);
    own.ball(light(look, skin.far, 0.22), 0.84, -0.42, 0.06, 0.13, -0.4, 0.018);
    own.limb(skin.color, [[-0.06, -0.72], [-0.3, -0.98], [-0.42, -1.26]], [0.15, 0.13, 0.12]);
    own.at(0.1, -1.1, 0.98, (head) => {
      const trunk: Dot[] = [[0.18, 0.08], [0.44, 0.02], [0.52, -0.24], [0.4, -0.5], [0.5, -0.66]];
      head.limb(skin.color, trunk, [0.18, 0.14, 0.11, 0.09, 0.08]);
      head.blob(skin.color, [[-0.2, -0.24], [0.04, -0.38], [0.28, -0.26], [0.36, -0.02], [0.28, 0.2], [0.12, 0.34], [-0.08, 0.32], [-0.22, 0.12]]);
      head.blob(deep(look, kit.red, 0.55), [[0.04, 0.16], [0.24, 0.14], [0.26, 0.24], [0.14, 0.33], [0.05, 0.28]], 0.016);
      drawTrunk(head, skin, trunk, 0.95);
      drawEye(head, 0.14, -0.08, 'joy', 1.1);
      drawEar(head, skin, -0.1, -0.1, 1, 0.75);
    });
  }, 0.32);
  drawEgret(pen, kit, -0.72, -0.44, 0.7, false, true);
  drawCrown(pen, kit, 1.56, 0.84, 0.42, splash);
}

function drawReeds(pen: Pen, kit: Kit, x: number, y: number, size: number, roll: number) {
  pen.at(x, y, size, (own) => {
    for (let i = 0; i < 7; i++) {
      const lean = (i - 3) * 0.11 + (roll - 0.5) * 0.1;
      const h = 0.5 + ((i * 0.37 + roll) % 1) * 0.4;
      own.poly(i % 2 ? kit.leaf : deep(own.look, kit.leaf, 0.25), [[i * 0.06 - 0.22, 0.04], [lean * 1.4 + 0.02, -h], [i * 0.06 - 0.14, 0.04]], 0.014);
    }
    for (const s of [-1, 1]) {
      own.line(kit.leaf, 0.026, [s * 0.1, 0], [s * 0.2, -0.72 - roll * 0.12]);
      own.box(kit.wood, s * 0.2 - 0.045, -0.98 - roll * 0.12, 0.09, 0.28, 0.045);
    }
  });
}

/** Things to do on dry land. The ground is at y = 0. */
const ASHORE: readonly Scene[] = [
  // One toe first
  (pen, kit, [skin]) => {
    drawElephant(pen, kit, skin, { trunk: TRUNKS.raised, mood: 'wow', depth: 0, lift: true, earTurn: -0.12 });
  },
  // Towel
  (pen, kit, [skin]) => {
    drawElephant(pen, kit, skin, { trunk: TRUNKS.scrub, mood: 'joy', depth: 0, back: (own) => {
      own.blob(kit.red, [[-0.62, -1.04], [-0.2, -1.24], [0.34, -1.2], [0.36, -0.86], [0.2, -0.7], [-0.1, -0.76], [-0.36, -0.68], [-0.62, -0.76]]);
      for (const x of [-0.4, -0.16, 0.08]) own.curve(kit.foam, 0.05, [[x - 0.08, -1.14], [x, -0.96], [x - 0.02, -0.76]]);
    } });
  },
  // Off to the water
  (pen, kit, [skin, other]) => {
    pen.at(-0.7, 0, 0.62, (own) => drawElephant(own, kit, skin, { trunk: calfTrunk(TRUNKS.raised), mood: 'joy', depth: 0, calf: true, lift: true, earTurn: 0.4 }));
    pen.at(0.56, 0.04, 0.56, (own) => drawElephant(own, kit, other, { trunk: calfTrunk(TRUNKS.forward), mood: 'cheeky', depth: 0, calf: true, lift: true, earTurn: 0.5 }));
  },
];

// scheme-mode: semantic — a river between blue and green, grey elephants with a tint, white foam
export const elephantBathSplash: PatternGenerator = {
  name: 'elephant-bath-splash',
  displayName: 'Elephant Bath Splash',
  description:
    'Elephants take a bath in a wide river. They shower their backs and their neighbours, snorkel with the trunk, wear hats of foam, dive head first and slide down a very clean mud slide, while a tiny bird tests the temperature. Rows of foamy waves, rings and fans of drops.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const elephantSize = getParam(options, paramDefs, 'elephantSize');
    const splash = getParam(options, paramDefs, 'splash');
    const playing = getParam(options, paramDefs, 'playing');
    // Elephants shrink more slowly than the slider grows, so faces stay readable. An oversampled canvas keeps their size.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.75 * getOversampleScale(options);
    const unit = (Math.min(width, height) * 0.225 * elephantSize) / granularity;

    const look = lookOf(bg, fgColors);
    const { brights, night, ink, pale } = look;
    const place = forkPlaces(rand);
    const [shiftX, shiftY, startCalm, startPlay, startLand, startSkin] = rolls(place(0), 6);
    const few = fewHues(look);
    const river = nearestHue(brights, 200);
    const lagoon = nearestHue(brights, 165);
    const grey = lerpColor(ink, pale, 0.5);
    const levels = night ? [0.68, 0.58, 0.76] : few ? [0.4, 0.3, 0.5] : [0.52, 0.44, 0.6];
    const skins = [225, 280, 18].map((hue, i): Skin => {
      const color = toned(look, lerpColor(grey, nearestHue(brights, hue), 0.36), levels[i]);
      const wet = deep(look, color, 0.34);
      return {
        color, wet,
        far: deep(look, color, 0.2),
        wetFar: deep(look, color, 0.46),
        shine: light(look, color, 0.2),
        ear: few ? light(look, color, 0.42) : lerpColor(light(look, color, 0.25), near(look, 355, 0.7), 0.55),
        fold: deep(look, color, 0.36),
      };
    });
    const kit: Kit = {
      waters: (night ? [0.26, 0.34, 0.3, 0.38] : few ? [0.76, 0.86, 0.72, 0.82] : [0.6, 0.7, 0.55, 0.66]).map((level, i) => toned(look, i % 2 ? lerpColor(river, lagoon, 0.55) : river, level)),
      foam: lerpColor(pale, river, 0.05),
      drop: light(look, toned(look, river, 0.8), 0.45),
      dropEdge: toned(look, river, night ? 0.16 : 0.34),
      ring: lerpColor(pale, river, 0.12),
      ivory: lerpColor(pale, nearestHue(brights, 45), 0.14),
      red: near(look, 6, few ? 0.4 : 0.52),
      gold: near(look, 45, 0.76),
      green: near(look, 130, 0.5),
      blue: near(look, 215, 0.42),
      mud: near(look, 28, night ? 0.44 : 0.56),
      grass: near(look, 95, night ? 0.36 : 0.66),
      leaf: near(look, 125, night ? 0.44 : 0.4),
      wood: near(look, 28, 0.34),
    };

    ctx.fillStyle = kit.waters[0];
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.026);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const rows = Math.ceil(halfH / ROW) + 2;
    const cols = Math.ceil(halfW / COLUMN) + 1;
    /** The land is above the middle of the picture. */
    const isLand = (row: number) => mod(row + 1, RIVER) === 0;
    const crest = (row: number) => {
      const [phase, wide, high] = rolls(place(1, row), 3);
      return (x: number) => (row + shiftY - 0.5) * ROW + (0.06 + high * 0.04) * Math.sin(x * mix(1.7, 2.3, wide) + phase * TAU) + 0.03 * Math.sin(x * 4.3 + phase * 9);
    };
    // Everything along a row counts from the middle, so a larger canvas shows the same river.
    const steps = 6 * Math.ceil((halfW + 0.4) / 0.72);
    const [from, to] = [-steps * 0.12, steps * 0.12];

    for (let row = -rows; row <= rows; row++) {
      const land = isLand(row);
      const line = crest(row);
      const base = (row + shiftY - 0.5) * ROW;
      const body = land ? kit.grass : kit.waters[mod(row, 4)];
      const shore = Array.from({ length: steps * 2 + 1 }, (_, i): Dot => [from + i * 0.12, line(from + i * 0.12)]);
      if (!land) {
        // Foam in front of the row behind
        const puffs = shore.filter((_, i) => i % 2 === 0);
        pen.form(kit.foam, (c) => {
          c.moveTo(...puffs[0]);
          tracePuffs(c, puffs, mix(0.2, 0.55, splash));
          c.lineTo(to, base + 1.6);
          c.lineTo(from, base + 1.6);
          c.closePath();
        }, 0.02, kit.dropEdge);
      }
      pen.form(body, (c) => {
        const inner = shore.map(([x, y], i): Dot => [x, y + (land ? 0 : 0.1 + (i % 3) * 0.025)]);
        c.moveTo(...inner[0]);
        if (land) for (const spot of inner.slice(1)) c.lineTo(...spot);
        else tracePuffs(c, inner, -0.5);
        c.lineTo(to, base + ROW * 3);
        c.lineTo(from, base + ROW * 3);
        c.closePath();
      }, land ? 0.026 : 0);
      const paint = place(2, row);
      if (land) {
        const beach = shore.map(([x, y]): Dot => [x, y + 0.62 + Math.sin(x * 2.6 + row) * 0.05]);
        pen.form(kit.mud, (c) => {
          beach.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
          c.lineTo(to, base + ROW * 3);
          c.lineTo(from, base + ROW * 3);
          c.closePath();
        }, 0);
        const blades: [Dot, Dot][] = [];
        for (let i = -steps; i < steps; i++) {
          const x = i * 0.16;
          const y = line(x);
          const [a, b] = rolls(place(4, i), 2);
          blades.push([[x, y + 0.02], [x + (a - 0.5) * 0.08, y - 0.07 - b * 0.07]], [[x + a * 0.1, y + 0.16 + b * 0.4], [x + a * 0.1 + 0.03, y + 0.09 + b * 0.4]]);
        }
        pen.lines(kit.leaf, 0.028, blades);
      } else {
        // Two lines follow the wave, broken by the light.
        for (const [k, down] of [0.27, 0.5, 0.74].entries()) {
          const [start, gap] = rolls(paint, 2);
          const pitch = 1.15 + gap * 0.5;
          pen.stroke(lerpColor(body, kit.foam, 0.42 - k * 0.1), 0.034 - k * 0.005, (c) => {
            const count = Math.ceil(to / pitch) + 1;
            for (let i = -count; i < count; i++) {
              const x = (i + start) * pitch;
              const long = 0.5 + mod(i * 0.37, 1) * 0.36;
              c.moveTo(x, line(x) + down);
              c.quadraticCurveTo(x + long / 2, line(x + long / 2) + down - 0.03, x + long, line(x + long) + down);
            }
          });
        }
      }
      for (let col = -cols; col <= cols; col++) {
        const roll = rolls(place(3, row, col), 8);
        const x = (col + mod(row, 2) * 0.5 + shiftX - 0.5 + (roll[0] - 0.5) * 0.14) * COLUMN;
        const own = [0, 1, 2].map((i) => skins[mod(i + col + row * 2 + Math.floor(startSkin * 3), 3)]);
        const mirror = roll[1] < 0.45;
        if (Math.abs(x) > halfW + 2) continue;
        if (land) {
          const y = base + 0.62;
          const what = mod(col + Math.floor(startLand * 3), 3);
          if (what === 0) pen.at(x, base + 0.44, 1, (p) => drawSlide(p, kit, own, splash), 0, mirror);
          else {
            drawReeds(pen, kit, x + (mirror ? 1 : -1) * 1.06, base + 0.3, 0.8, roll[2]);
            pen.at(x, y, 1, (p) => ASHORE[what === 1 ? 0 : 1 + Math.floor(roll[3] * 2)](p, kit, own, splash, roll[4]), 0, mirror);
          }
          continue;
        }
        // Next to the elephant that tries the water with one foot
        if (isLand(row - 1) && mod(col + Math.floor(startLand * 3), 3) === 1) {
          pen.at(x, base + ROW * 0.5, 1, (p) => testTheWater(p, kit, own, splash, roll[6]), 0, mirror);
          continue;
        }
        // Somebody has just been here.
        if (roll[7] < splash * 0.8) drawCrown(pen, kit, x + COLUMN * 0.5, base + ROW * (0.36 + roll[2] * 0.2), 0.2 + roll[3] * 0.12, splash);
        const busy = roll[5] < mix(0.1, 1, playing);
        const list = busy ? PLAY : CALM;
        const turn = Math.floor((busy ? startPlay : startCalm) * list.length);
        const scene = list[mod(col * (busy ? 1 : 2) + row * (busy ? 4 : 1) + turn, list.length)];
        pen.at(x, base + ROW * 0.62, 1, (p) => scene(p, kit, own, splash, roll[6]), 0, mirror);
      }

    }
  },
};
