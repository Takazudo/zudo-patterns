import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'islandSize', label: 'Island Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'relief', label: 'Relief (bare to hills and woods)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'shipping', label: 'Shipping', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
const lightness = (color: string) => contrastRatio(color, '#000000');

// ── Colours ─────────

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
  skins: string[];
  hairs: string[];
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  let [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  // A palette of equal colours gets black or white as its second tone.
  if (contrastRatio(pale, ink) < 2) [pale, ink] = night ? ['#ffffff', ink] : [pale, '#000000'];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  const warm = hasWarmth(fgColors) && !single;
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#2a2224', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp(Math.log(lightness(color) / lightness(ink)) / span);
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

/** The palette's colour closest to a hue, at a given brightness */
const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

/** The first colour that is easy to tell from `base`, by hue or by brightness */
function distinct(base: string, candidates: readonly string[], far = 105): string {
  const [r, g, b] = hexToRgb(base);
  const distance = (color: string) => {
    const [r2, g2, b2] = hexToRgb(color);
    return Math.hypot(r - r2, g - g2, b - b2);
  };
  return candidates.find((color) => distance(color) >= far) ?? contrastingColor(base, candidates);
}

// ── Drawing ─────────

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

/** Points along a smooth line, with a half width at each of them. */
function sampleLimb(points: readonly Dot[], widths: readonly number[], steps: number): [number, number, number][] {
  const at = <T,>(list: readonly T[], i: number) => list[Math.max(0, Math.min(list.length - 1, i))];
  const result: [number, number, number][] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [at(points, i - 1), at(points, i), at(points, i + 1), at(points, i + 2)];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      result.push([spline(0), spline(1), mix(at(widths, i), at(widths, i + 1), t)]);
    }
  }
  const last = points.length - 1;
  result.push([points[last][0], points[last][1], at(widths, last)]);
  return result;
}

const blobOf = (points: readonly Dot[]): Trace => (ctx) => traceSmooth(ctx, points);

const ballOf = (x: number, y: number, rx: number, ry = rx, turn = 0): Trace => (ctx) => {
  ctx.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
};

const polyOf = (points: readonly Dot[]): Trace => (ctx) => {
  points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point)));
  ctx.closePath();
};

const boxOf = (x: number, y: number, w: number, h: number, r: number | number[] = 0): Trace => (ctx) => ctx.roundRect(x, y, w, h, r);

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.03,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  /** One shape made of one or more outlines: the rim goes round all of them together. */
  form(color: string | CanvasGradient, traces: Trace | readonly Trace[], rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    const list = typeof traces === 'function' ? [traces] : traces;
    if (rim > 0) {
      // Round corners cost much and do not show on small things
      ctx.lineJoin = pixel < 60 ? 'bevel' : 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      for (const trace of list) {
        ctx.beginPath();
        trace(ctx);
        ctx.stroke();
      }
    }
    ctx.fillStyle = color;
    for (const trace of list) {
      ctx.beginPath();
      trace(ctx);
      ctx.fill();
    }
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, ballOf(x, y, rx, ry, turn), rim);
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, boxOf(x, y, w, h, r), rim);
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, blobOf(points), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, polyOf(points), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.form(color, boxOf(x, y, w, h, r), 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.form(color, ballOf(x, y, rx, ry, turn), 0);
  }
  facet(color: string, ...points: Dot[]) {
    this.form(color, polyOf(points), 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point))));
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: string, width: number, x: number, y: number, r: number, from = 0, to = TAU) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: Trace) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  /** Ornament inside an outline */
  clip(traces: Trace | readonly Trace[], draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    for (const trace of typeof traces === 'function' ? [traces] : traces) trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

/** Pixels per short side. Things shrink more slowly than the slider grows, so faces stay readable. */
const unitOf = (short: number, granularity: number, smallest: number) => Math.max(short / (granularity > 1 ? granularity ** 0.64 : granularity), Math.min(short, smallest));

// ── Coasts: closed lines through points, kept as polygons to know what lies on land ─────────

/** Closed smooth line as a polygon */
function coastOf(points: readonly Dot[], steps = 5): Dot[] {
  const n = points.length;
  return points.flatMap((_, i) => {
    const [a, b, c, d] = [points[(i + n - 1) % n], points[i], points[(i + 1) % n], points[(i + 2) % n]];
    return range(0, steps - 1).map((s): Dot => {
      const t = s / steps;
      const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      return [spline(0), spline(1)];
    });
  });
}

/** A leg, a neck or an arm as a polygon */
function armOf(points: readonly Dot[], widths: readonly number[]): Dot[] {
  const spots = sampleLimb(points, widths, points.length < 3 ? 2 : 5);
  const last = spots.length - 1;
  const heading = spots.map((_, i) => Math.atan2(spots[Math.min(last, i + 1)][1] - spots[Math.max(0, i - 1)][1], spots[Math.min(last, i + 1)][0] - spots[Math.max(0, i - 1)][0]));
  const side = (s: number) => spots.map(([x, y, r], i): Dot => [x - Math.sin(heading[i]) * r * s, y + Math.cos(heading[i]) * r * s]);
  const cap = (i: number, from: number) => range(1, 5).map((k) => polar(spots[i][2], heading[i] + from - (k / 6) * Math.PI, spots[i][0], spots[i][1]));
  return [...side(1), ...cap(last, Math.PI / 2), ...side(-1).reverse(), ...cap(0, -Math.PI / 2)];
}

const roundOf = (x: number, y: number, rx: number, ry = rx, turn = 0): Dot[] => range(0, 19).map((k): Dot => {
  const [px, py] = [Math.cos((k / 20) * TAU) * rx, Math.sin((k / 20) * TAU) * ry];
  return [x + px * Math.cos(turn) - py * Math.sin(turn), y + px * Math.sin(turn) + py * Math.cos(turn)];
});

function holds(polygon: readonly Dot[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [[ax, ay], [bx, by]] = [polygon[i], polygon[j]];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

// ── Map signs ─────────

interface Tones {
  land: string;
  second: string;
  sand: string;
  wood: string;
  rock: string;
  water: string;
  deepWater: string;
  roof: string;
  road: string;
}
type Cover = 'wood' | 'pines' | 'hills' | 'peaks' | 'fields' | 'grass' | 'none';

function drawSign(pen: Pen, cover: Cover, x: number, y: number, size: number, own: number, tones: Tones) {
  const { look } = pen;
  const fine = pen.pixel * size > 5;
  if (cover === 'wood') {
    const tree = own < 0.5 ? tones.wood : deep(look, tones.wood, 0.16);
    pen.disc(deep(look, tones.wood, 0.5), x + size * 0.12, y + size * 0.2, size * 0.66, size * 0.6);
    pen.disc(tree, x, y, size * 0.62);
    if (fine) pen.disc(light(look, tree, 0.24), x - size * 0.2, y - size * 0.2, size * 0.24);
  } else if (cover === 'pines') {
    const tree = own < 0.5 ? tones.wood : deep(look, tones.wood, 0.2);
    pen.facet(deep(look, tones.wood, 0.55), [x - size * 0.5, y + size * 0.6], [x + size * 0.12, y - size * 1.15], [x + size * 0.72, y + size * 0.62]);
    pen.facet(tree, [x - size * 0.5, y + size * 0.5], [x, y - size * 1.1], [x + size * 0.5, y + size * 0.5]);
    if (fine) pen.facet(light(look, tree, 0.24), [x - size * 0.5, y + size * 0.5], [x, y - size * 1.1], [x - size * 0.08, y + size * 0.5]);
  } else if (cover === 'hills') {
    const hill = deep(look, tones.land, 0.14);
    pen.form(hill, (c) => {
      c.moveTo(x - size, y + size * 0.4);
      c.bezierCurveTo(x - size * 0.6, y - size * 0.95, x + size * 0.5, y - size * 0.95, x + size, y + size * 0.4);
      c.closePath();
    }, 0);
    pen.form(deep(look, tones.land, 0.4), (c) => {
      c.moveTo(x + size * 0.1, y - size * 0.62);
      c.quadraticCurveTo(x + size * 0.7, y - size * 0.5, x + size, y + size * 0.4);
      c.lineTo(x + size * 0.28, y + size * 0.4);
      c.closePath();
    }, 0);
    if (fine) pen.curve(light(look, tones.land, 0.4), size * 0.12, [[x - size * 0.72, y + size * 0.1], [x - size * 0.36, y - size * 0.44], [x, y - size * 0.6]]);
  } else if (cover === 'peaks') {
    pen.facet(deep(look, tones.rock, 0.45), [x, y - size * 1.25], [x + size * 0.95, y + size * 0.5], [x + size * 0.1, y + size * 0.5]);
    pen.facet(light(look, tones.rock, 0.12), [x, y - size * 1.25], [x + size * 0.2, y + size * 0.5], [x - size * 0.95, y + size * 0.5]);
    pen.facet(look.pale, [x, y - size * 1.25], [x + size * 0.38, y - size * 0.55], [x + size * 0.1, y - size * 0.72], [x - size * 0.08, y - size * 0.48], [x - size * 0.4, y - size * 0.54]);
  } else if (cover === 'grass') {
    const blade = own < 0.6 ? deep(look, tones.land, 0.26) : light(look, tones.land, 0.32);
    pen.curve(blade, size * 0.3, [[x - size, y], [x - size * 0.4, y - size * 0.5], [x + size * 0.3, y - size * 0.45], [x + size, y + size * 0.1]]);
  } else if (cover === 'fields') {
    const color = own < 0.34 ? tones.sand : own < 0.67 ? light(look, tones.land, 0.3) : deep(look, tones.land, 0.2);
    pen.at(x, y, size, (p) => {
      p.flat(color, -0.8, -0.55, 1.6, 1.1, 0.1);
      if (fine) for (let k = -1; k < 2; k++) p.line(deep(look, color, 0.24), 0.09, [-0.6, k * 0.32], [0.6, k * 0.32]);
    }, own * 9);
  }
}

function drawTown(pen: Pen, x: number, y: number, size: number, tones: Tones, count = 4) {
  const { look } = pen;
  for (let k = 0; k < count; k++) {
    const [hx, hy] = [x + ((k % 3) - 1) * size * 0.95 + (k > 2 ? size * 0.45 : 0), y + Math.floor(k / 3) * size * 0.8 + (k % 2) * size * 0.16];
    pen.facet(look.pale, [hx - size * 0.38, hy - size * 0.35], [hx + size * 0.38, hy - size * 0.35], [hx + size * 0.38, hy + size * 0.3], [hx - size * 0.38, hy + size * 0.3]);
    pen.facet(k % 3 === 1 ? deep(look, tones.roof, 0.3) : tones.roof, [hx - size * 0.5, hy - size * 0.3], [hx, hy - size * 0.9], [hx + size * 0.5, hy - size * 0.3]);
    if (pen.pixel * size > 8) pen.flat(look.ink, hx - size * 0.09, hy - size * 0.1, size * 0.2, size * 0.4);
  }
}

function drawLighthouse(pen: Pen, x: number, y: number, size: number, tones: Tones) {
  const { look } = pen;
  const lamp = near(look, 47, 0.84);
  for (const s of [-1, 1]) pen.facet(withAlpha(lamp, 0.42), [x, y - size * 1.42], [x + s * size * 2, y - size * 1.95], [x + s * size * 2, y - size * 0.95]);
  pen.poly(look.pale, [[x - size * 0.34, y], [x - size * 0.22, y - size * 1.2], [x + size * 0.22, y - size * 1.2], [x + size * 0.34, y]]);
  for (const k of [0.12, 0.62]) pen.facet(tones.roof, [x - size * 0.32, y - size * k], [x - size * 0.28, y - size * (k + 0.28)], [x + size * 0.28, y - size * (k + 0.28)], [x + size * 0.32, y - size * k]);
  pen.box(lamp, x - size * 0.18, y - size * 1.58, size * 0.36, size * 0.38, 0);
  pen.poly(tones.roof, [[x - size * 0.32, y - size * 1.55], [x, y - size * 1.95], [x + size * 0.32, y - size * 1.55]]);
}

/** An eye is a lake with an island in it. */
function drawEye(pen: Pen, x: number, y: number, r: number, tones: Tones, shut = false) {
  const { look } = pen;
  if (shut) {
    pen.arc(deep(look, tones.deepWater, 0.4), r * 0.55, x, y - r * 0.5, r, 0.12 * Math.PI, 0.88 * Math.PI);
    return;
  }
  pen.ball(look.pale, x, y, r * 1.3, r * 1.18, 0);
  pen.disc(tones.deepWater, x, y, r * 0.95, r * 0.98);
  pen.disc(look.ink, x, y, r * 0.62, r * 0.68);
  pen.disc(look.pale, x + r * 0.3, y - r * 0.32, r * 0.26);
}

const drawRoad = (pen: Pen, tones: Tones, width: number, points: readonly Dot[]) => {
  pen.curve(deep(pen.look, tones.land, 0.3), width * 1.7, points);
  pen.curve(tones.road, width, points);
};

function drawBoat(pen: Pen, hull: string, sail: string) {
  const { look } = pen;
  const foam = light(look, near(look, 200, 0.7), 0.6);
  pen.curve(foam, 0.09, [[-1.3, 0.34], [-0.7, 0.25], [0, 0.34], [0.7, 0.25], [1.3, 0.34]]);
  pen.blob(hull, [[-0.95, -0.12], [0, -0.04], [0.95, -0.12], [0.62, 0.24], [-0.6, 0.24]]);
  pen.line(look.ink, 0.09, [0, -0.1], [0, -1.35]);
  pen.poly(sail, [[0.08, -1.3], [0.78, -0.3], [0.08, -0.24]]);
  pen.poly(look.pale, [[-0.08, -1.1], [-0.62, -0.32], [-0.08, -0.26]]);
}

function drawFerry(pen: Pen, hull: string, funnel: string) {
  const { look } = pen;
  const foam = light(look, near(look, 200, 0.7), 0.6);
  pen.curve(foam, 0.09, [[-1.7, 0.36], [-0.9, 0.27], [0, 0.36], [0.9, 0.27], [1.6, 0.36]]);
  for (const [x, y, r] of [[-0.35, -1.05, 0.17], [-0.65, -1.25, 0.23], [-1.05, -1.4, 0.3]]) pen.disc(withAlpha(look.pale, 0.8), x, y, r);
  pen.box(funnel, -0.22, -0.95, 0.3, 0.42, 0.05);
  pen.box(look.pale, -0.72, -0.56, 1.35, 0.42, 0.08);
  pen.poly(hull, [[-1.15, -0.18], [1.3, -0.18], [0.95, 0.26], [-0.95, 0.26]]);
  for (const x of [-0.5, -0.15, 0.2, 0.5]) pen.disc(look.ink, x, -0.36, 0.07);
}

// ── The animals, about 2 wide around (0, 0). What makes their fur is woods, hills and fields. ─────────

interface Zone {
  points: readonly Dot[];
  color: 'second' | 'sand' | 'land' | 'rock' | 'wood';
}
interface Animal {
  coast: readonly (readonly Dot[])[];
  zones?: readonly Zone[];
  /** Which sign grows where: the first area that holds a place decides, everything else stays free. */
  covers: readonly { area: readonly Dot[]; cover: Cover; step: number; size: number }[];
  /** Circles that stay free */
  free: readonly Spot[];
  draw: (pen: Pen, tones: Tones) => void;
}
type Spot = readonly [number, number, number];

/** All of the drawing area of one animal */
const polyBox: readonly Dot[] = [[-1.4, -1], [1.4, -1], [1.4, 1], [-1.4, 1]];

const spikes = (x: number, y: number, r: number, squash: number, from: number, to: number, count: number): Dot[] => range(0, count * 2).map((k): Dot => {
  const a = mix(from, to, k / (count * 2));
  const far = r * (k % 2 ? 1.13 : 0.97);
  return [x + Math.cos(a) * far, y + Math.sin(a) * far * squash];
});

const CAT_BODY = coastOf([[-0.3, -0.2], [0.1, -0.44], [0.55, -0.42], [0.86, -0.12], [0.86, 0.24], [0.6, 0.42], [0.1, 0.42], [-0.3, 0.3]]);
const CAT_HEAD = coastOf([[-0.86, -0.16], [-0.82, -0.42], [-0.5, -0.54], [-0.2, -0.42], [-0.16, -0.14], [-0.32, 0.06], [-0.68, 0.06]]);
const TURTLE_SHELL = roundOf(-0.08, 0, 0.62, 0.54);
const WHALE_BODY = coastOf([[-1, 0.02], [-0.9, -0.32], [-0.5, -0.5], [0, -0.44], [0.45, -0.22], [0.8, -0.26], [0.92, -0.12], [0.62, 0.14], [0.2, 0.34], [-0.4, 0.42], [-0.86, 0.3]]);
const SNAIL_SHELL = roundOf(0.16, -0.16, 0.56, 0.54);
const HOG_BACK = [...spikes(0.14, 0.18, 0.78, 0.92, Math.PI * 1.02, Math.PI * 2.04, 15), [0.72, 0.42], [-0.44, 0.42]] as Dot[];
const HOG_FACE = coastOf([[-0.42, -0.18], [-0.74, 0], [-1.08, 0.16], [-1.1, 0.27], [-0.78, 0.4], [-0.3, 0.42], [-0.16, 0.1]]);
const CROC_BODY = coastOf([[-0.36, -0.2], [0.1, -0.28], [0.5, -0.2], [0.84, -0.02], [1.18, 0.0], [1.26, 0.1], [0.9, 0.24], [0.4, 0.3], [-0.2, 0.28]]);
const ELEPHANT_BODY = coastOf([[-0.2, -0.42], [0.3, -0.5], [0.78, -0.4], [0.96, -0.05], [0.88, 0.3], [0.3, 0.34], [-0.2, 0.3], [-0.4, 0]]);
const ELEPHANT_EAR = coastOf([[-0.36, -0.42], [-0.08, -0.46], [0.1, -0.2], [0.04, 0.08], [-0.2, 0.12], [-0.34, -0.12]]);
const OCTO_HEAD = coastOf([[-0.36, -0.02], [-0.44, -0.36], [-0.26, -0.68], [0.04, -0.78], [0.32, -0.66], [0.46, -0.34], [0.36, -0.02], [0, 0.12]]);
const SWAN_BODY = coastOf([[-0.52, 0.1], [-0.3, -0.12], [0.15, -0.2], [0.6, -0.18], [1.06, -0.42], [0.98, 0.0], [0.72, 0.34], [0.2, 0.48], [-0.32, 0.42]]);
const SWAN_WING = coastOf([[-0.18, 0.02], [0.2, -0.1], [0.62, -0.1], [0.92, -0.22], [0.76, 0.12], [0.36, 0.3], [-0.02, 0.24]]);
const DOG_BODY = coastOf([[-0.52, -0.16], [-0.2, -0.16], [0.4, -0.18], [0.84, -0.18], [0.98, 0.04], [0.88, 0.26], [0.3, 0.28], [-0.4, 0.28], [-0.6, 0.1]]);
const DOG_HEAD = coastOf([[-0.52, -0.52], [-0.4, -0.3], [-0.5, -0.06], [-0.74, -0.02], [-1.08, -0.04], [-1.14, -0.18], [-0.96, -0.28], [-0.78, -0.5]]);
const DOG_EAR = coastOf([[-0.58, -0.46], [-0.36, -0.42], [-0.28, -0.12], [-0.36, 0.08], [-0.52, 0.02], [-0.56, -0.2]]);

const ANIMALS: readonly Animal[] = [
  {
    // Cat, the harbour lies between the paws
    coast: [CAT_BODY, CAT_HEAD, coastOf([[-0.84, -0.3], [-0.8, -0.76], [-0.72, -0.74], [-0.5, -0.46]]), coastOf([[-0.5, -0.46], [-0.24, -0.76], [-0.17, -0.74], [-0.16, -0.26]]), armOf([[-0.42, 0.12], [-0.72, 0.24], [-0.94, 0.4]], [0.15, 0.12, 0.11]), armOf([[0.0, 0.36], [-0.26, 0.54], [-0.46, 0.72]], [0.15, 0.12, 0.11]), armOf([[0.74, 0.28], [1.02, 0.16], [1.1, -0.14], [0.98, -0.4]], [0.1, 0.08, 0.08, 0.075])],
    zones: [{ points: coastOf([[-0.68, -0.1], [-0.51, -0.18], [-0.34, -0.1], [-0.36, 0.05], [-0.51, 0.09], [-0.66, 0.05]]), color: 'sand' }, ...[0.12, 0.38, 0.64].map((x): Zone => ({ points: coastOf([[x, -0.5], [x + 0.12, -0.5], [x + 0.13, -0.2], [x + 0.06, 0.06], [x, -0.2]]), color: 'second' }))],
    covers: [{ area: coastOf([[-0.05, -0.46], [0.8, -0.46], [0.82, -0.02], [-0.02, 0.02]]), cover: 'wood', step: 0.1, size: 0.068 }, { area: coastOf([[-0.1, 0.06], [0.8, 0], [0.8, 0.36], [0.05, 0.36]]), cover: 'hills', step: 0.18, size: 0.1 }],
    free: [],
    draw: (p, tones) => {
      drawEye(p, -0.66, -0.23, 0.066, tones);
      drawEye(p, -0.37, -0.23, 0.066, tones);
      p.poly(tones.roof, [[-0.57, -0.12], [-0.45, -0.12], [-0.51, -0.05]]);
      p.curve(p.look.ink, 0.018, [[-0.62, 0.0], [-0.565, 0.03], [-0.51, -0.03], [-0.455, 0.03], [-0.4, 0.0]]);
      for (const y of [-0.12, -0.02]) {
        p.line(tones.sand, 0.022, [-0.86, y], [-1.12, y - 0.04]);
        p.line(tones.sand, 0.022, [-0.14, y], [0.02, y - 0.02]);
      }
      // Harbour: two piers and boats at anchor
      p.line(tones.road, 0.035, [-0.42, 0.34], [-0.58, 0.46]);
      p.line(tones.road, 0.035, [-0.5, 0.4], [-0.46, 0.5]);
      drawTown(p, -0.3, 0.3, 0.09, tones, 5);
      p.at(-0.68, 0.5, 0.09, (b) => drawBoat(b, tones.roof, tones.road), 0, false, 0.08);
      p.at(-0.6, 0.66, 0.075, (b) => drawBoat(b, tones.second, tones.roof), 0, true, 0.08);
    },
  },
  {
    // Turtle with a volcano on its back
    coast: [TURTLE_SHELL, armOf([[0.46, -0.06], [0.76, -0.1], [0.94, -0.12]], [0.13, 0.13, 0.17]), armOf([[0.26, -0.44], [0.44, -0.68], [0.36, -0.82]], [0.14, 0.12, 0.07]), armOf([[-0.4, -0.4], [-0.62, -0.62], [-0.78, -0.66]], [0.13, 0.11, 0.07]), armOf([[0.26, 0.42], [0.46, 0.66], [0.4, 0.8]], [0.14, 0.12, 0.07]), armOf([[-0.4, 0.4], [-0.62, 0.6], [-0.78, 0.62]], [0.13, 0.11, 0.07]), armOf([[-0.66, 0.02], [-0.86, 0.06]], [0.08, 0.035])],
    zones: [{ points: roundOf(-0.08, 0, 0.51, 0.43), color: 'second' }, ...range(0, 5).map((k): Zone => ({ points: roundOf(-0.08 + Math.cos(k * 1.047 + 0.5) * 0.35, Math.sin(k * 1.047 + 0.5) * 0.29, 0.135, 0.115, k), color: 'land' }))],
    covers: [{ area: roundOf(-0.08, 0, 0.5, 0.42), cover: 'wood', step: 0.1, size: 0.062 }],
    free: [[-0.08, -0.06, 0.25]],
    draw: (p, tones) => {
      const { look } = p;
      const smoke = light(look, tones.rock, 0.6);
      for (const [x, y, r] of [[-0.02, -0.42, 0.07], [0.06, -0.54, 0.1], [0.2, -0.62, 0.13], [0.0, -0.66, 0.09]]) p.ball(smoke, x, y, r, r * 0.85);
      p.form(tones.rock, blobOf([[-0.4, 0.16], [-0.26, -0.06], [-0.16, -0.31], [0.0, -0.31], [0.1, -0.06], [0.24, 0.16], [-0.08, 0.22]]));
      p.form(deep(look, tones.rock, 0.36), blobOf([[-0.02, -0.29], [0.03, -0.28], [0.12, -0.06], [0.23, 0.15], [0.04, 0.18], [0.03, -0.08]]), 0);
      p.form(tones.roof, blobOf([[-0.16, -0.31], [0, -0.32], [0.0, -0.2], [-0.045, -0.12], [-0.06, 0.04], [-0.1, -0.12], [-0.15, -0.16]]), 0);
      p.ball(near(look, 45, 0.8), -0.08, -0.31, 0.08, 0.03);
      drawEye(p, 0.92, -0.18, 0.046, tones);
      drawEye(p, 1.02, -0.13, 0.04, tones);
      p.arc(look.ink, 0.016, 0.96, -0.07, 0.06, 0.1 * Math.PI, 0.8 * Math.PI);
      drawTown(p, 0.62, -0.06, 0.06, tones, 3);
    },
  },
  {
    // Whale of rock with a geyser
    coast: [WHALE_BODY, coastOf([[0.7, -0.2], [0.76, -0.46], [0.54, -0.64], [0.62, -0.76], [0.9, -0.6], [1.12, -0.74], [1.2, -0.6], [0.98, -0.4], [0.92, -0.12]]), coastOf([[-0.42, 0.3], [-0.34, 0.6], [-0.16, 0.7], [-0.08, 0.56], [-0.12, 0.28]])],
    zones: [{ points: coastOf([[-1.1, 0.04], [-0.6, 0.16], [-0.1, 0.18], [0.4, 0.06], [0.5, 0.4], [-0.4, 0.6], [-1.1, 0.5]]), color: 'sand' }],
    covers: [{ area: coastOf([[-0.52, -0.42], [0, -0.38], [0.5, -0.16], [0.44, 0], [0, 0.08], [-0.46, 0.06], [-0.6, -0.2]]), cover: 'peaks', step: 0.16, size: 0.115 }, { area: coastOf([[0.7, -0.24], [0.9, -0.6], [1.0, -0.4], [0.86, -0.12]]), cover: 'hills', step: 0.14, size: 0.06 }],
    free: [[-0.72, -0.06, 0.16]],
    draw: (p, tones) => {
      const { look } = p;
      for (let k = 0; k < 6; k++) p.curve(deep(look, tones.sand, 0.26), 0.02, [[-0.92 + k * 0.05, 0.16 + k * 0.045], [-0.5, 0.215 + k * 0.045], [-0.02 + k * 0.02, 0.2 + k * 0.03]]);
      drawEye(p, -0.72, -0.05, 0.062, tones);
      p.curve(look.ink, 0.02, [[-0.98, 0.08], [-0.82, 0.13], [-0.62, 0.1]]);
      const jet = light(look, tones.water, 0.55);
      for (const [dx, top] of [[-0.2, -0.66], [0.2, -0.66], [-0.09, -0.8], [0.1, -0.78]]) p.curve(jet, 0.045, [[-0.6, -0.42], [-0.6 + dx * 0.4, top], [-0.6 + dx, top + 0.1], [-0.6 + dx * 1.25, top + 0.22]]);
      p.ball(tones.deepWater, -0.6, -0.4, 0.075, 0.035);
    },
  },
  {
    // Snail with a spiral road
    coast: [SNAIL_SHELL, coastOf([[-1.0, 0.22], [-0.98, -0.04], [-0.8, -0.14], [-0.6, 0.0], [-0.4, 0.2], [0.3, 0.26], [0.8, 0.26], [1.2, 0.44], [0.7, 0.52], [-0.6, 0.52], [-0.92, 0.42]]), armOf([[-0.9, -0.04], [-1.02, -0.42]], [0.05, 0.045]), armOf([[-0.74, -0.06], [-0.72, -0.48]], [0.05, 0.045]), roundOf(-1.03, -0.46, 0.09), roundOf(-0.72, -0.52, 0.09)],
    zones: [{ points: SNAIL_SHELL, color: 'second' }],
    covers: [{ area: coastOf([[-0.5, 0.34], [0.8, 0.36], [0.7, 0.5], [-0.5, 0.5]]), cover: 'hills', step: 0.16, size: 0.062 }, { area: SNAIL_SHELL, cover: 'wood', step: 0.1, size: 0.052 }],
    free: [],
    draw: (p, tones) => {
      const { look } = p;
      const spiral = range(0, 44).map((k): Dot => {
        const a = 2.1 - k * 0.32;
        const r = 0.52 * (1 - k / 48) ** 0.9;
        return [0.16 + Math.cos(a) * r, -0.16 + Math.sin(a) * r * 0.96];
      });
      p.curve(deep(look, tones.second, 0.4), 0.13, spiral);
      p.curve(tones.road, 0.085, spiral);
      if (p.pixel > 60) for (let k = 3; k < 43; k += 5) drawTown(p, ...polar(0.52 * (1 - k / 48) ** 0.9 + 0.08, 2.1 - k * 0.32, 0.16, -0.16), 0.045, tones, 1);
      p.box(look.pale, 0.1, -0.27, 0.13, 0.13, 0);
      for (const x of [0.09, 0.2]) p.poly(tones.roof, [[x - 0.02, -0.26], [x + 0.02, -0.36], [x + 0.06, -0.26]]);
      drawEye(p, -1.03, -0.46, 0.046, tones);
      drawEye(p, -0.72, -0.52, 0.046, tones);
      p.arc(look.ink, 0.018, -0.84, 0.12, 0.09, 0.1 * Math.PI, 0.9 * Math.PI);
    },
  },
  {
    // Hedgehog, all its prickles are firs
    coast: [HOG_BACK, HOG_FACE, roundOf(-0.36, 0.46, 0.14, 0.09), roundOf(0.44, 0.46, 0.14, 0.09)],
    zones: [{ points: HOG_BACK, color: 'second' }, { points: HOG_FACE, color: 'sand' }],
    covers: [{ area: HOG_FACE, cover: 'none', step: 1, size: 1 }, { area: HOG_BACK, cover: 'pines', step: 0.115, size: 0.095 }],
    free: [],
    draw: (p, tones) => {
      drawEye(p, -0.68, 0.12, 0.06, tones);
      p.ball(p.look.ink, -1.08, 0.2, 0.065, 0.06);
      p.arc(p.look.ink, 0.018, -0.86, 0.22, 0.1, 0.15 * Math.PI, 0.75 * Math.PI);
      p.ball(tones.second, -0.36, 0.0, 0.1, 0.12, 0.3);
      p.disc(deep(p.look, tones.second, 0.3), -0.36, 0.02, 0.05, 0.065, 0.3);
      drawTown(p, -0.5, 0.34, 0.05, tones, 3);
    },
  },
  {
    // Crocodile, the teeth are cliffs in a dangerous bay
    coast: [CROC_BODY, coastOf([[-0.24, -0.28], [-0.46, -0.36], [-0.66, -0.26], [-1.06, -0.26], [-1.14, -0.16], [-0.8, -0.1], [-0.3, 0.02]]), coastOf([[-0.28, 0.02], [-0.6, 0.14], [-1.0, 0.24], [-0.98, 0.35], [-0.6, 0.34], [-0.16, 0.26]]), armOf([[-0.02, 0.2], [-0.08, 0.46], [-0.22, 0.52]], [0.09, 0.07, 0.06]), armOf([[0.56, 0.16], [0.56, 0.42], [0.42, 0.48]], [0.09, 0.07, 0.06])],
    zones: [{ points: coastOf([[-0.2, 0.12], [0.4, 0.14], [0.9, 0.12], [0.4, 0.4], [-0.3, 0.4]]), color: 'sand' }],
    covers: [{ area: coastOf([[-0.24, -0.24], [0.1, -0.24], [0.5, -0.16], [0.9, 0.04], [1.12, 0.05], [0.8, 0.12], [0.3, 0.04], [-0.24, 0.02]]), cover: 'peaks', step: 0.14, size: 0.115 }],
    free: [[-0.44, -0.24, 0.14]],
    draw: (p, tones) => {
      drawEye(p, -0.46, -0.26, 0.062, tones);
      for (let k = 0; k < 5; k++) {
        p.poly(p.look.pale, [[-1.02 + k * 0.13, -0.13 + k * 0.012], [-0.94 + k * 0.13, -0.12 + k * 0.012], [-0.98 + k * 0.13, -0.02 + k * 0.012]]);
        if (k < 4) p.poly(p.look.pale, [[-0.96 + k * 0.13, 0.23 - k * 0.028], [-0.88 + k * 0.13, 0.215 - k * 0.028], [-0.92 + k * 0.13, 0.12 - k * 0.028]]);
      }
      p.ball(p.look.ink, -1.05, -0.24, 0.024);
      drawTown(p, 0.2, 0.2, 0.055, tones, 3);
      p.at(-1.24, 0.12, 0.085, (b) => drawBoat(b, tones.roof, tones.second), 0, false, 0.08);
    },
  },
  {
    // Elephant with a lighthouse on its nose
    coast: [ELEPHANT_BODY, coastOf([[-0.74, -0.1], [-0.7, -0.44], [-0.4, -0.58], [-0.1, -0.46], [0, -0.1], [-0.3, 0.12], [-0.6, 0.1]]), armOf([[-0.6, -0.08], [-0.76, 0.16], [-0.96, 0.2], [-1.08, 0.02], [-1.06, -0.2]], [0.16, 0.12, 0.1, 0.085, 0.08]), armOf([[-0.12, 0.2], [-0.12, 0.62]], [0.13, 0.12]), armOf([[0.2, 0.2], [0.18, 0.6]], [0.12, 0.11]), armOf([[0.76, 0.16], [0.78, 0.62]], [0.14, 0.12]), armOf([[0.92, -0.18], [1.08, 0.0], [1.08, 0.2]], [0.04, 0.03, 0.045])],
    zones: [{ points: ELEPHANT_EAR, color: 'second' }],
    covers: [{ area: ELEPHANT_EAR, cover: 'fields', step: 0.17, size: 0.1 }, { area: ELEPHANT_BODY, cover: 'hills', step: 0.19, size: 0.11 }],
    free: [[-0.54, -0.2, 0.16]],
    draw: (p, tones) => {
      drawEye(p, -0.52, -0.22, 0.058, tones);
      p.form(p.look.pale, polyOf(armOf([[-0.52, 0.08], [-0.62, 0.3], [-0.8, 0.36]], [0.05, 0.04, 0.015])));
      drawRoad(p, tones, 0.022, [[-0.62, -0.02], [-0.76, 0.16], [-0.96, 0.19], [-1.07, 0.02], [-1.06, -0.18]]);
      drawLighthouse(p, -1.06, -0.2, 0.17, tones);
      for (const x of [-0.12, 0.18, 0.78]) for (const k of [-1, 0, 1]) p.disc(tones.sand, x + k * 0.07, 0.68, 0.032);
      drawTown(p, 0.42, 0.24, 0.06, tones, 3);
    },
  },
  {
    // Octopus, a village street on every arm
    coast: [OCTO_HEAD, ...([[[-0.3, -0.02], [-0.7, 0.0], [-0.96, -0.2], [-0.84, -0.42]], [[-0.24, 0.02], [-0.56, 0.28], [-0.92, 0.3], [-1.06, 0.1]], [[-0.12, 0.04], [-0.24, 0.42], [-0.5, 0.64], [-0.76, 0.56]], [[0.12, 0.04], [0.2, 0.44], [0.06, 0.68], [-0.14, 0.72]], [[0.24, 0.02], [0.5, 0.34], [0.52, 0.6], [0.34, 0.72]], [[0.3, 0.0], [0.72, 0.2], [0.94, 0.42], [0.84, 0.62]], [[0.34, -0.06], [0.74, -0.08], [1.02, 0.02], [1.1, 0.22]]] as Dot[][]).map((path) => armOf(path, [0.15, 0.1, 0.075, 0.045]))],
    zones: [{ points: coastOf([[-0.3, -0.5], [0, -0.8], [0.32, -0.56], [0.2, -0.46], [0, -0.52], [-0.2, -0.44]]), color: 'second' }],
    covers: [{ area: coastOf([[-0.32, -0.44], [-0.2, -0.66], [0.04, -0.76], [0.28, -0.62], [0.36, -0.44], [0, -0.4]]), cover: 'hills', step: 0.15, size: 0.07 }],
    free: [[-0.16, -0.22, 0.13], [0.16, -0.22, 0.13]],
    draw: (p, tones) => {
      const lines: Dot[][] = [[[-0.36, 0], [-0.7, 0.0], [-0.95, -0.2]], [[-0.3, 0.08], [-0.56, 0.28], [-0.9, 0.29]], [[-0.15, 0.14], [-0.24, 0.42], [-0.5, 0.63]], [[0.14, 0.14], [0.2, 0.44], [0.06, 0.67]], [[0.3, 0.1], [0.5, 0.34], [0.52, 0.58]], [[0.42, 0.06], [0.72, 0.2], [0.93, 0.42]], [[0.44, -0.07], [0.74, -0.08], [1.01, 0.02]]];
      lines.forEach((path, i) => {
        drawRoad(p, tones, 0.02, path);
        sampleLimb(path, [1], 3).forEach(([x, y], k) => {
          if (k % 2) drawTown(p, x, y - 0.045, 0.052, tones, 1);
          else if ((i + k) % 3 === 0) drawSign(p, 'wood', x, y + 0.05, 0.045, 0.3, tones);
        });
      });
      drawEye(p, -0.16, -0.22, 0.074, tones);
      drawEye(p, 0.16, -0.22, 0.074, tones);
      p.arc(p.look.ink, 0.02, 0, -0.1, 0.07, 0.1 * Math.PI, 0.9 * Math.PI);
    },
  },
  {
    // Swan, terraced fields make the wing
    coast: [SWAN_BODY, armOf([[-0.34, 0.24], [-0.6, 0.06], [-0.6, -0.24], [-0.42, -0.46], [-0.5, -0.68], [-0.7, -0.66]], [0.2, 0.13, 0.1, 0.09, 0.115, 0.12]), coastOf([[-0.74, -0.74], [-0.9, -0.66], [-1.04, -0.54], [-0.98, -0.49], [-0.76, -0.56]])],
    zones: [{ points: SWAN_WING, color: 'sand' }, { points: coastOf([[-0.76, -0.76], [-0.92, -0.68], [-1.08, -0.54], [-0.98, -0.47], [-0.78, -0.55]]), color: 'rock' }],
    covers: [{ area: SWAN_WING, cover: 'none', step: 1, size: 1 }, { area: coastOf([[-0.4, 0.1], [-0.1, 0.24], [0.4, 0.34], [0.8, 0.16], [0.6, 0.44], [0, 0.48], [-0.4, 0.36]]), cover: 'wood', step: 0.105, size: 0.062 }],
    free: [],
    draw: (p, tones) => {
      for (const [k, color] of [[0, tones.second], [1, tones.wood], [2, tones.second]] as const) p.clip(polyOf(SWAN_WING), () => {
        // Every terrace is a row of feathers
        for (let i = 0; i < 8; i++) p.ball(i % 2 ? color : light(p.look, color, 0.3), -0.02 + i * 0.13, 0.17 - k * 0.12 - i * 0.022, 0.072, 0.085, 0.5, 0.012);
      });
      drawEye(p, -0.68, -0.68, 0.05, tones);
      p.disc(p.look.ink, -0.84, -0.62, 0.016);
      drawRoad(p, tones, 0.02, [[-0.5, -0.62], [-0.44, -0.46], [-0.6, -0.24], [-0.6, 0.04], [-0.4, 0.22], [-0.1, 0.38], [0.3, 0.42]]);
      drawTown(p, -0.14, 0.34, 0.058, tones, 4);
    },
  },
  {
    // Dachshund, long enough for a railway
    coast: [DOG_BODY, DOG_HEAD, DOG_EAR, armOf([[-0.42, 0.2], [-0.44, 0.44], [-0.56, 0.48]], [0.1, 0.08, 0.07]), armOf([[-0.18, 0.2], [-0.2, 0.44], [-0.32, 0.48]], [0.09, 0.075, 0.065]), armOf([[0.82, 0.16], [0.82, 0.42], [0.7, 0.48]], [0.11, 0.08, 0.07]), armOf([[0.58, 0.18], [0.56, 0.44], [0.44, 0.48]], [0.09, 0.075, 0.065]), armOf([[0.92, -0.08], [1.1, -0.26], [1.12, -0.5]], [0.06, 0.045, 0.03])],
    zones: [{ points: DOG_EAR, color: 'second' }, { points: coastOf([[-0.4, 0.14], [0.2, 0.18], [0.8, 0.14], [0.8, 0.36], [-0.5, 0.36]]), color: 'sand' }],
    covers: [{ area: DOG_EAR, cover: 'wood', step: 0.1, size: 0.064 }, { area: coastOf([[-0.3, -0.18], [0.86, -0.2], [0.9, 0.06], [-0.3, 0.07]]), cover: 'hills', step: 0.13, size: 0.075 }],
    free: [[-0.72, -0.3, 0.12]],
    draw: (p, tones) => {
      drawEye(p, -0.74, -0.31, 0.056, tones);
      p.curve(p.look.ink, 0.018, [[-1.02, -0.06], [-0.88, -0.05], [-0.74, -0.1]]);
      p.ball(p.look.ink, -1.12, -0.17, 0.055, 0.05);
      // Rails from collar to tail
      p.curve(p.look.pale, 0.05, [[-0.28, 0.1], [0.1, 0.13], [0.5, 0.1], [0.86, 0.1]]);
      if (p.pixel > 60) for (let k = 0; k < 18; k++) p.line(p.look.ink, 0.012, [-0.26 + k * 0.064, 0.075 + 0.02 * Math.sin(k * 0.35)], [-0.26 + k * 0.064, 0.14 + 0.02 * Math.sin(k * 0.35)]);
      drawTown(p, 0.1, 0.24, 0.056, tones, 4);
    },
  },
];

// scheme-mode: semantic — lands in all colours of the palette, the sea in its nearest hue
export const animalShapedIslands: PatternGenerator = {
  name: 'animal-shaped-islands',
  displayName: 'Animal-Shaped Islands',
  description:
    'A sea chart full of islands that look like animals: a cat with a harbour between its paws, a turtle with a volcano on its back, a whale made of rock, a snail with a spiral road, a hedgehog of firs, and an elephant with a lighthouse on its nose.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const islandSize = getParam(options, paramDefs, 'islandSize');
    const relief = getParam(options, paramDefs, 'relief');
    const shipping = getParam(options, paramDefs, 'shipping');
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 8);

    const look = lookOf(bg, fgColors);
    const { brights, pale, night, ink } = look;
    const level = (day: number, dark: number) => (night ? dark : day);
    const unit = unitOf(Math.min(width, height) / getOversampleScale(options), getParam(options, paramDefs, 'granularity'), 90);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.004);

    const size = 0.202 * islandSize;
    const [stepX, stepY] = [size * 2.62, size * 2.02];
    const sea = lerpColor(lerpColor(near(look, 205, level(0.56, 0.24)), near(look, 180, level(0.6, 0.24)), 0.22), bg, look.single ? 0.5 : 0.04);
    const shallow = lerpColor(lerpColor(near(look, 195, level(0.84, 0.5)), near(look, 165, level(0.86, 0.5)), 0.4), sea, look.single ? 0.2 : 0);
    const sand = near(look, 44, level(0.88, 0.78));
    const shift = Math.floor(scene[2] * 8);
    const lands = range(0, 9).map((i): Tones => {
      const land = toned(look, i % 3 === 2 ? near(look, 120, 0.6) : nth(brights, i + shift), (look.single ? (night ? [0.76, 0.6, 0.86, 0.68] : [0.5, 0.36, 0.62, 0.43]) : [0.64, 0.74, 0.58, 0.7])[i % 4]);
      const second = distinct(land, [toned(look, nth(brights, i + shift), 0.5), toned(look, nth(brights, i + shift + 1), 0.76), toned(look, nth(brights, i + shift + 2), 0.44), sand], 85);
      return {
        land,
        second,
        sand,
        wood: distinct(second, [near(look, 130, 0.44), near(look, 95, 0.6), near(look, 150, 0.3), near(look, 28, 0.34)], 55),
        rock: lerpColor(lerpColor(ink, pale, 0.5), near(look, 25, 0.5), 0.35),
        water: near(look, 200, 0.6),
        deepWater: near(look, 210, 0.42),
        roof: distinct(land, [near(look, 5, 0.52), near(look, 215, 0.36), ink], 90),
        road: lerpColor(sand, pale, 0.5),
      };
    });
    // The same land for every island of a kind: places of the signs are found once
    const signs = ANIMALS.map(({ covers: own, free, coast }, a) => {
      // Grass grows wherever nothing else does
      const covers: Animal['covers'] = [...own, { area: polyBox, cover: 'grass', step: 0.12, size: 0.034 }];
      return covers.flatMap(({ area, cover, step, size: big }, c) => {
      if (cover === 'none') return [];
      const list: { cover: Cover; x: number; y: number; big: number; own: number }[] = [];
      for (let j = -9; j <= 9; j++) for (let i = -11; i <= 11; i++) {
        const seed = rolls(place(10 + a, i + c * 40, j), 4);
        const x = (i + (wrapIndex(j, 2) ? 0.5 : 0) + (seed[0] - 0.5) * 0.4) * step;
        const y = (j * 0.86 + (seed[1] - 0.5) * 0.36) * step;
        const land = (px: number, py: number) => holds(area, px, py) && coast.some((line) => holds(line, px, py));
        const m = big * 0.55;
        if (seed[2] > 0.15 + relief * 0.9 || !land(x, y) || !land(x + m, y) || !land(x - m, y) || !land(x, y + m) || !land(x, y - m)) continue;
        if (covers.slice(0, c).some((other) => holds(other.area, x, y)) || free.some(([fx, fy, r]) => Math.hypot(x - fx, y - fy) < r)) continue;
        list.push({ cover, x, y, big: big * (0.55 + relief * 0.55) * (0.88 + seed[3] * 0.24), own: seed[3] });
      }
      return list;
    }).sort((one, two) => one.y - two.y);
    });

    pen.flat(sea, -w, -h, w * 2, h * 2);
    const [r0, r1] = [Math.floor(-h / stepY - scene[0]) - 1, Math.ceil(h / stepY - scene[0]) + 1];
    const reach = Math.ceil(w / stepX) + 1;
    const spotOf = (q: number, row: number) => {
      const own = rolls(place(1, q, row), 6);
      return { own, x: (q + scene[1] + wrapIndex(row, 2) * 0.5) * stepX + (own[0] - 0.5) * size * 0.3, y: (row + scene[0]) * stepY + (own[1] - 0.5) * size * 0.36 };
    };
    const cells = range(r0, r1).flatMap((row) => range(-reach, reach).map((q) => ({ q, row, ...spotOf(q, row) })));
    const shown = (x: number, y: number) => Math.abs(x) < w + size * 1.6 && Math.abs(y) < h + size * 1.3;
    const chart = light(look, sea, level(0.3, 0.2));
    const kindOf = (q: number, row: number) => wrapIndex(q * 3 + row * 9 + Math.floor(scene[3] * 10), 10);

    // Compass lines, then the roses themselves between the islands
    const corner = (q: number, row: number): Dot => {
      const [a, b] = [spotOf(q, row), spotOf(q + 1, row)];
      return [(a.x + b.x) / 2, (a.y + b.y) / 2 + size * 0.98];
    };
    const hasRose = (q: number, row: number) => wrapIndex(q * 2 + row * 3 + Math.floor(scene[4] * 5), 5) === 0;
    for (let row = r0 - 2; row <= r1 + 2; row++) for (let q = -reach - 2; q <= reach + 2; q++) if (hasRose(q, row)) for (let k = 0; k < 16; k++) pen.line(chart, 0.0025, corner(q, row), polar(size * 5, (k * Math.PI) / 8 + 0.0001, ...corner(q, row)));
    // Ferry lines from island to island
    for (const { q, row, x, y, own } of cells) for (const [k, dq, dr] of [[0, 1, 0], [1, wrapIndex(row, 2), 1]]) {
      if (own[2 + k] > 0.25 + shipping * 0.8) continue;
      const to = spotOf(q + dq, row + dr);
      const bend = (own[4] - 0.5) * size * 1.1;
      const path = range(0, 22).map((i): Dot => {
        const t = i / 22;
        return [mix(x, to.x, t) + (k ? bend : 0) * 4 * t * (1 - t), mix(y, to.y, t) + (k ? 0 : bend + size * 0.5) * 4 * t * (1 - t)];
      });
      for (let i = 0; i < 22; i++) pen.line(pale, 0.0065, path[i], between(path[i], path[i + 1], 0.5));
    }
    // Depth lines follow every coast
    const facing = (q: number, row: number) => wrapIndex(Math.floor(rolls(place(3, q, row), 1)[0] * 2), 2) === 1;
    // All lines turn the same way, so that they add up to one land
    const coasts = ANIMALS.map(({ coast }) => coast.map((line) => {
      const area = line.reduce((sum, [ax, ay], i) => sum + ax * line[(i + 1) % line.length][1] - line[(i + 1) % line.length][0] * ay, 0);
      const fine = unit > 200 ? [...line] : line.filter((_, i) => i % 2 === 0);
      return polyOf(area > 0 ? fine : fine.reverse());
    }));
    for (const [k, wide] of [[0, 0.52], [1, 0.36], [2, 0.21], [3, 0.09]]) for (const { q, row, x, y } of cells) if (shown(x, y) && (k || unit > 130)) pen.at(x, y, size, (p) => {
      const color = lerpColor(sea, shallow, [0.24, 0.48, 0.76, 1][k]);
      for (const line of coasts[kindOf(q, row)]) {
        p.stroke(color, wide, line);
        if (k === 2 && p.pixel > 60) p.stroke(color, wide, line);
      }
    }, 0, facing(q, row));

    for (const { q, row, x, y } of cells) {
      const kind = kindOf(q, row);
      const tones = nth(lands, q * 3 + row * 5);
      const { zones = [], draw } = ANIMALS[kind];
      if (shown(x, y)) pen.at(x, y, size, (p) => {
        const lines = coasts[kind];
        p.form(tones.land, lines, 0.03, deep(look, tones.land, 0.68));
        for (const line of lines) p.stroke(sand, 0.05, line);
        p.form(tones.land, lines, 0);
        for (const { points, color } of zones) p.clip(lines, () => p.form(tones[color], polyOf(points), 0));
        for (const sign of signs[kind]) drawSign(p, sign.cover, sign.x, sign.y, sign.big, sign.own, tones);
        draw(p, tones);
      }, 0, facing(q, row), 0.018);
    }

    // Between the islands: roses, ferries, reefs and islets like paws
    for (const { q, row } of cells) {
      const [x, y] = corner(q, row);
      if (!shown(x, y)) continue;
      const own = rolls(place(4, q, row), 8);
      const [hull, sail] = [toned(look, nth(brights, q + row * 2), 0.46), toned(look, nth(brights, q + row * 2 + 1), 0.66)];
      if (hasRose(q, row)) pen.at(x, y, size * 0.34, (p) => {
        p.ball(light(look, sea, 0.3), 0, 0, 0.74, 0.74, 0, 0.05);
        for (const [turn, long, wide] of [[Math.PI / 4, 0.7, 0.17], [0, 1.08, 0.2]]) for (let k = 0; k < 4; k++) {
          const a = turn + (k * Math.PI) / 2 - Math.PI / 2;
          p.poly(pale, [[0, 0], polar(wide * 1.3, a - Math.PI / 4), polar(long, a)], 0.045);
          p.poly(k === 0 && turn === 0 ? near(look, 5, 0.5) : deep(look, sea, 0.6), [[0, 0], polar(wide * 1.3, a + Math.PI / 4), polar(long, a)], 0.045);
        }
      }, 0, false, 0.05);
      else if (own[0] < shipping) pen.at(x + (own[1] - 0.5) * size * 0.4, y + (own[2] - 0.5) * size * 0.3, size * (own[3] < 0.5 ? 0.17 : 0.2), (p) => (own[3] < 0.5 ? drawFerry(p, hull, sail) : drawBoat(p, hull, sail)), 0, own[4] < 0.5, 0.07);
      else pen.at(x, y, size * 0.2, (p) => {
        // Islets like the print of a paw
        const spots: Spot[] = [[0, 0.24, 0.42], [-0.5, -0.24, 0.17], [-0.18, -0.5, 0.18], [0.2, -0.5, 0.18], [0.52, -0.22, 0.17]];
        for (const [k, wide] of [[0.5, 0.6], [1, 0.24]]) for (const [px, py, r] of spots) p.stroke(lerpColor(sea, shallow, k), wide, ballOf(px, py, r, r * 0.86));
        for (const [px, py, r] of spots) p.ball(sand, px, py, r, r * 0.86);
        drawSign(p, 'wood', -0.12, 0.2, 0.2, 0.2, nth(lands, q));
        drawSign(p, 'wood', 0.14, 0.28, 0.2, 0.8, nth(lands, q));
      }, (own[5] - 0.5) * 1.2, false, 0.06);
      // Reefs
      if (own[6] < 0.3 + shipping * 0.4) for (let k = 0; k < 6; k++) {
        const [rx, ry] = [x + size * (0.5 + 0.13 * (k % 3) + own[7] * 0.2), y - size * (0.12 - 0.12 * Math.floor(k / 3)) + (k % 2) * size * 0.05];
        pen.curve(pale, 0.005, [[rx - size * 0.06, ry + size * 0.012], [rx - size * 0.02, ry - size * 0.014], [rx + size * 0.02, ry + size * 0.014], [rx + size * 0.06, ry - size * 0.012]]);
      }
    }
    ctx.restore();
  },
};
