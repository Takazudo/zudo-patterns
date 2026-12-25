import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'pufferSize', label: 'Puffer Size', type: 'slider', min: 0.8, max: 1.2, step: 0.01, defaultValue: 1 },
  { key: 'puff', label: 'Puff', type: 'slider', min: 0.3, max: 1, step: 0.01, defaultValue: 0.75 },
  { key: 'reef', label: 'Reef (corals, cups, sponges)', type: 'slider', min: 0.2, max: 1, step: 0.01, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
];


const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const mod = (value: number, by: number) => ((value % by) + by) % by;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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

interface Kit {
  brights: readonly string[];
  cream: string;
  red: string;
  gold: string;
  sea: string;
}

// ── A body in space ─────────────────────────────────────────────────────────

interface Place3 {
  x: number;
  y: number;
  /** Normal on the screen, and towards the viewer */
  nx: number;
  ny: number;
  nz: number;
}
/** `side` runs round the fish from its nose (0), `up` from its waist (0) to the top (π/2) */
type Globe = (side: number, up: number) => Place3;

/** An egg with half axes `wide`, `high` and `long` whose nose is turned away from the viewer by `yaw` */
function globe(wide: number, high: number, long: number, yaw: number): Globe {
  const [c, s] = [Math.cos(yaw), Math.sin(yaw)];
  return (side, up) => {
    const [lx, ly, lz] = [Math.cos(up) * Math.sin(side), Math.sin(up), Math.cos(up) * Math.cos(side)];
    const [mx, my, mz] = [lx / wide, ly / high, lz / long];
    const m = Math.hypot(mx, my, mz);
    return {
      x: lx * wide * c + lz * long * s,
      y: -ly * high,
      nx: (mx * c + mz * s) / m,
      ny: -my / m,
      nz: (mz * c - mx * s) / m,
    };
  };
}

const EVEN = Array.from({ length: 130 }, (_, i): Dot => [mod(i * 2.399963, TAU), Math.asin(1 - (2 * i + 1) / 130)]);

/** Draws something that lies flat on the skin */
function onSkin({ ctx, look, pixel, rim }: Pen, { x, y, nx, ny, nz }: Place3, draw: (pen: Pen) => void, flattest = 0.2) {
  if (nz < 0.04) return;
  const a = Math.atan2(ny, nx);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(a);
  ctx.scale(Math.max(flattest, nz), 1);
  ctx.rotate(-a);
  draw(new Pen(ctx, look, pixel, rim));
  ctx.restore();
}

/** A line on the skin, only where it can be seen */
function skinLine(pen: Pen, color: string, width: number, places: readonly Place3[]) {
  let run: Dot[] = [];
  const flush = () => {
    if (run.length > 1) pen.curve(color, width, run);
    run = [];
  };
  for (const { x, y, nz } of places) nz > 0.02 ? run.push([x, y]) : flush();
  flush();
}

// ── Skins ───────────────────────────────────────────────────────────────────

interface Coat {
  color: string;
  mark: string;
  belly: string;
  fin: string;
  spike: string;
}
type Skin = (pen: Pen, on: Globe, coat: Coat, rand: Rand) => void;

const upper = (from: number) => EVEN.filter(([, up]) => up > from);

const SKINS: readonly Skin[] = [
  // Dots, smaller towards the belly
  (pen, on, { mark }) => {
    for (const [side, up] of upper(-0.14)) onSkin(pen, on(side, up), (own) => own.disc(mark, 0, 0, 0.045 + clamp01(up) * 0.045));
  },
  // Rings like a leopard's
  (pen, on, { mark, color }) => {
    for (const [side, up] of upper(-0.05).filter((_, i) => i % 2 === 0)) onSkin(pen, on(side, up), (own) => {
      own.disc(mark, 0, 0, 0.115);
      own.disc(light(own.look, color, 0.3), 0.012, 0, 0.06);
    });
  },
  // Stripes over the back
  (pen, on, { mark }) => {
    for (let k = 0; k < 14; k++) skinLine(pen, mark, 0.085, Array.from({ length: 12 }, (_, i) => on((k / 14) * TAU + 0.22 + Math.sin(i * 0.8) * 0.05, -0.06 + i * 0.115)));
  },
  // A maze
  (pen, on, { mark }, rand) => {
    for (const [side, up] of upper(-0.1).filter((_, i) => i % 2 === 0)) {
      const [turn, bend] = rolls(rand, 2);
      let [a, u, v] = [turn * TAU, side, up];
      skinLine(pen, mark, 0.05, Array.from({ length: 7 }, () => {
        const here = on(u, v);
        a += (bend - 0.5) * 1.8;
        u += (Math.cos(a) * 0.085) / Math.max(0.3, Math.cos(v));
        v += Math.sin(a) * 0.085;
        return here;
      }));
    }
  },
  // Large clouds with a bright edge
  (pen, on, { mark, belly }) => {
    for (const [side, up, size] of [[-1.5, 0.5, 0.3], [-0.2, 1.05, 0.34], [1.5, 0.5, 0.3], [2.7, 0.55, 0.34], [-2.4, 0.2, 0.26], [0, 0.42, 0.13], [-0.8, 0.06, 0.12]]) onSkin(pen, on(side, up), (own) => {
      own.poly(belly, Array.from({ length: 11 }, (_, i): Dot => polar(0, 0, size * 1.14 * (1 + Math.sin(i * 2.3 + size * 40) * 0.12), (i / 11) * TAU)), 0);
      own.patch(mark, Array.from({ length: 11 }, (_, i): Dot => polar(0, 0, size * (1 + Math.sin(i * 2.3 + size * 40) * 0.12), (i / 11) * TAU)));
    });
  },
  // A net
  (pen, on, { belly }) => {
    for (let k = 0; k < 12; k++) for (const s of [-1, 1]) skinLine(pen, belly, 0.034, Array.from({ length: 16 }, (_, i) => on((k / 12) * TAU + s * i * 0.085, -0.12 + i * 0.1)));
  },
  // Stars at night and a robber's mask
  (pen, on, { mark, belly }) => {
    for (const [i, [side, up]] of upper(-0.05).entries()) onSkin(pen, on(side, up), (own) => own.disc(belly, 0, 0, i % 3 ? 0.026 : 0.046));
    skinLine(pen, mark, 0.36, Array.from({ length: 15 }, (_, i) => on(mix(-1.5, 1.5, i / 14), 0.36)));
  },
  // Three saddles
  (pen, on, { mark, belly }) => {
    for (const lean of [-1.35, 0, 1.35]) for (const [color, width] of [[belly, 0.27], [mark, 0.2]] as const) skinLine(pen, color, width, Array.from({ length: 15 }, (_, i) => {
      const a = mix(0.12, Math.PI - 0.12, i / 14);
      return on(Math.atan2(Math.cos(a), Math.sin(lean) * Math.sin(a)), Math.asin(Math.sin(a) * Math.cos(lean)));
    }));
  },
];

// ── Moods ───────────────────────────────────────────────────────────────────

interface Mood {
  eyes: 'open' | 'tiny' | 'shut' | 'smile' | 'dizzy' | 'squeezed' | 'half';
  /** Slope of the brows: worried above 0, cross below 0 */
  brow: number;
  mouth: 'oh' | 'wave' | 'smile' | 'held' | 'teeth' | 'cork' | 'small' | 'kiss';
  blush: number;
}
const MOODS: readonly Mood[] = [
  { eyes: 'open', brow: 0.5, mouth: 'oh', blush: 0.35 },
  { eyes: 'squeezed', brow: 0, mouth: 'held', blush: 0.9 },
  { eyes: 'tiny', brow: 0.65, mouth: 'wave', blush: 0.2 },
  { eyes: 'dizzy', brow: 0.3, mouth: 'wave', blush: 0.35 },
  { eyes: 'smile', brow: 0, mouth: 'teeth', blush: 0.8 },
  { eyes: 'half', brow: 0, mouth: 'small', blush: 0.2 },
  { eyes: 'open', brow: 0.45, mouth: 'cork', blush: 0.7 },
  { eyes: 'shut', brow: 0, mouth: 'smile', blush: 0.5 },
  { eyes: 'open', brow: 0.55, mouth: 'kiss', blush: 0.5 },
  { eyes: 'half', brow: 0.4, mouth: 'smile', blush: 0.9 },
];

function drawEye(pen: Pen, coat: Coat, iris: string, { eyes, brow }: Mood, inner: number, [gx, gy]: Dot) {
  const { look } = pen;
  const r = 0.2;
  if (eyes === 'shut' || eyes === 'smile' || eyes === 'squeezed') {
    pen.disc(light(look, coat.color, 0.25), 0, 0, r * 0.96);
    if (eyes === 'squeezed') pen.lines(look.ink, 0.05, [[[-0.11 * inner, -0.09], [0.09 * inner, 0]], [[0.09 * inner, 0], [-0.11 * inner, 0.09]]]);
    else if (eyes === 'smile') pen.arc(look.ink, 0.05, 0, 0.06, 0.12, Math.PI * 1.1, Math.PI * 1.9);
    else {
      pen.arc(look.ink, 0.045, 0, -0.03, 0.125, 0.3, Math.PI - 0.3);
      pen.lines(look.ink, 0.03, [0.6, Math.PI / 2, Math.PI - 0.6].map((a): [Dot, Dot] => [polar(0, -0.03, 0.125, a), polar(0, -0.03, 0.18, a)]));
    }
    return;
  }
  pen.ball(look.pale, 0, 0, r, r, 0, 0.035);
  if (eyes === 'dizzy') {
    pen.curve(look.ink, 0.034, Array.from({ length: 20 }, (_, i): Dot => polar(0, 0, 0.012 + i * 0.0072, i * 0.72 * inner)));
  } else {
    const tiny = eyes === 'tiny';
    const [x, y] = [gx * 0.07, gy * 0.07];
    pen.disc(iris, x, y, tiny ? 0.075 : 0.125);
    pen.disc(look.ink, x, y, tiny ? 0.042 : 0.078);
    pen.disc(look.pale, x - 0.03, y - 0.04, tiny ? 0.014 : 0.032);
  }
  if (eyes === 'half') pen.form(coat.color, (c) => c.arc(0, 0, r, Math.PI + 0.05, TAU - 0.05), 0.03);
  if (brow) pen.curve(look.ink, 0.045, [[-0.16 * inner, -0.23 + brow * 0.08], [-0.02 * inner, -0.29], [0.11 * inner, -0.3 - brow * 0.13]]);
}

function drawMouth(pen: Pen, kit: Kit, coat: Coat, { mouth }: Mood) {
  const { look } = pen;
  const lip = light(look, coat.color, 0.35);
  if (mouth === 'oh' || mouth === 'kiss' || mouth === 'cork') {
    const s = mouth === 'kiss' ? 0.7 : 1;
    pen.ball(lip, 0, 0, 0.125 * s, 0.14 * s, 0, 0.03);
    pen.disc(deep(look, kit.red, 0.45), 0, 0.005, 0.066 * s, 0.08 * s);
    if (mouth === 'cork') {
      pen.box(toned(look, kit.gold, 0.55), -0.07, -0.085, 0.14, 0.16, 0.03, 0.025);
      pen.dots(deep(look, toned(look, kit.gold, 0.55), 0.4), 0.014, [[-0.03, -0.03], [0.03, 0.01], [-0.01, 0.04]]);
    } else if (mouth === 'oh') pen.flat(look.pale, -0.045, -0.075, 0.09, 0.045, 0.012);
  } else if (mouth === 'teeth') {
    pen.form(deep(look, kit.red, 0.45), (c) => {
      c.moveTo(-0.17, -0.05);
      c.quadraticCurveTo(0, -0.015, 0.17, -0.05);
      c.quadraticCurveTo(0.12, 0.16, 0, 0.16);
      c.quadraticCurveTo(-0.12, 0.16, -0.17, -0.05);
    }, 0.03);
    pen.flat(look.pale, -0.062, -0.03, 0.058, 0.07, 0.012);
    pen.flat(look.pale, 0.004, -0.03, 0.058, 0.07, 0.012);
  } else if (mouth === 'wave') pen.curve(look.ink, 0.042, [[-0.17, 0.02], [-0.1, -0.035], [-0.035, 0.03], [0.035, -0.035], [0.1, 0.03], [0.17, -0.02]]);
  else if (mouth === 'smile') pen.arc(look.ink, 0.042, 0, -0.08, 0.15, 0.45, Math.PI - 0.45);
  else if (mouth === 'held') {
    pen.ball(lip, 0, 0, 0.13, 0.055, 0, 0.03);
    pen.line(look.ink, 0.03, [-0.1, 0], [0.1, 0]);
  } else pen.arc(look.ink, 0.042, 0, 0.09, 0.09, Math.PI * 1.2, Math.PI * 1.8);
}

/** A small fin with soft rays: a fan from (x, y) */
function drawFin(pen: Pen, color: string, x: number, y: number, long: number, from: number, to: number, rays = 5) {
  const { look } = pen;
  const edge: Dot[] = [];
  for (let i = 0; i < rays; i++) {
    const a = mix(from, to, (i + 0.5) / rays);
    const half = Math.abs(to - from) / rays / 2;
    edge.push(polar(x, y, long * 0.9, a - half * Math.sign(to - from)), polar(x, y, long * (1.02 + Math.sin((i / (rays - 1)) * Math.PI) * 0.12), a));
  }
  edge.push(polar(x, y, long * 0.9, to));
  pen.blob(color, [[x, y], ...edge]);
  pen.lines(deep(look, color, 0.35), 0.02, Array.from({ length: rays }, (_, i): [Dot, Dot] => {
    const a = mix(from, to, (i + 0.5) / rays);
    return [polar(x, y, long * 0.3, a), polar(x, y, long * 0.86, a)];
  }));
}

interface Puffer {
  coat: Coat;
  iris: string;
  skin: number;
  mood: Mood;
  /** 0 is a slim fish, 1 a ball */
  puff: number;
  yaw: number;
  /** Where the eyes look, one unit long at most */
  gaze: Dot;
  stuck: number;
  rand: Rand;
}

/** The body fits into a circle of radius 0.84, the spikes into one of radius 1. The nose is on the right. */
function drawPuffer(pen: Pen, kit: Kit, { coat, iris, skin, mood, puff, yaw, gaze, stuck, rand }: Puffer) {
  const { ctx, look } = pen;
  const R = 0.84;
  const [wide, high, long] = [mix(0.38, 1, puff) * R, mix(0.41, 1, puff) * R, R];
  const on = globe(wide, high, long, yaw);
  const rx = Math.hypot(wide * Math.cos(yaw), long * Math.sin(yaw));
  const body = (c: Ctx) => c.ellipse(0, 0, rx, high, 0, 0, TAU);

  // Tail, far fin and the spikes on the far side
  const wag = mix(-0.1, 0.35, rand());
  const [tx, ty] = [-rx * 0.94, -high * 0.12];
  pen.limb(coat.color, [[-rx * 0.6, 0], [tx, ty], [tx - 0.17, ty - wag * 0.12]], [mix(0.2, 0.13, puff), mix(0.12, 0.09, puff), 0.055]);
  drawFin(pen, coat.fin, tx - 0.13, ty - wag * 0.1, mix(0.34, 0.24, puff), Math.PI - 0.62 + wag, Math.PI + 0.62 + wag);
  const crown = on(2.7, 1.15);
  drawFin(pen, coat.fin, crown.x + 0.03, crown.y + 0.06, 0.24, -Math.PI / 2 - 0.95, -Math.PI / 2 + 0.25, 4);
  const far = on(1.75, -0.08);
  drawFin(pen, deep(look, coat.fin, 0.2), far.x * 0.97, far.y, 0.22, -0.75, 0.55, 4);

  const eyeAt = [-0.62, 0.62].map((side) => [side, mix(0.42, 0.34, puff)] as Dot);
  const face: Dot[] = [...eyeAt, [0, -0.06]];
  const clear = ([side, up]: Dot) => face.every(([a, b], k) => Math.hypot(Math.atan2(Math.sin(side - a), Math.cos(side - a)) * Math.cos(up), up - b) > (k === 2 ? 0.3 : 0.36));
  const length = puff ** 1.4 * 0.25;
  const thick = mix(0.018, 0.034, puff);
  const spikes = (pen.pixel > 45 ? EVEN : EVEN.filter((_, i) => i % 2 === 0)).filter(clear).map(([side, up]) => on(side, up));
  const drawSpikes = (list: readonly Place3[]) => {
    // They turn with the skin and get shorter towards the edge.
    const cones = list.map(({ x, y, nx, ny, nz }) => {
      const reach = length * (0.68 + 0.32 * Math.abs(nz));
      const flat = Math.hypot(nx, ny) || 1;
      const [px, py] = [(-ny / flat) * thick, (nx / flat) * thick];
      const base: Dot = [x - nx * 0.02, y - ny * 0.02];
      const tip: Dot = [x + nx * reach, y + ny * reach];
      return { left: [base[0] + px, base[1] + py] as Dot, right: [base[0] - px, base[1] - py] as Dot, base, tip, short: reach * flat < thick * 1.6 };
    });
    pen.form(coat.spike, (c) => {
      for (const { left, right, tip, base, short } of cones) if (short) {
        c.moveTo(base[0] + thick, base[1]);
        c.arc(base[0], base[1], thick, 0, TAU);
      } else traceStraight(c, [left, tip, right]);
    }, 0.022);
    pen.form(deep(look, coat.spike, 0.3), (c) => {
      for (const { right, tip, base, short } of cones) if (!short) traceStraight(c, [base, tip, right]);
    }, 0);
  };
  if (length > 0.03) drawSpikes(spikes.filter(({ nz }) => nz <= 0.02));

  // Skin
  pen.form(coat.color, body, 0.036);
  pen.clip(body, () => {
    const edge = Array.from({ length: 13 }, (_, i) => on(mix(-Math.PI / 2, Math.PI / 2, i / 12) - yaw, -0.3));
    const waist = (lift: number): Dot[] => edge.map(({ x, y }, i): Dot => [x * 1.04, y - lift + (i % 2) * 0.02]);
    pen.patch(lerpColor(coat.belly, coat.color, 0.5), [[-1.1, 0.1], ...waist(0.075), [1.1, 0.1], [1.1, 1.2], [-1.1, 1.2]]);
    SKINS[skin](pen, on, coat, rand);
    pen.patch(coat.belly, [[-1.1, 0.12], ...waist(0), [1.1, 0.12], [1.1, 1.2], [-1.1, 1.2]]);
    // Light from the top left, shade around the side, and light that comes back from the sand below
    const shade = ctx.createRadialGradient(-rx * 0.34, -high * 0.42, 0, -rx * 0.1, -high * 0.1, Math.max(rx, high) * 1.18);
    shade.addColorStop(0, withAlpha(look.pale, 0.34));
    shade.addColorStop(0.32, withAlpha(look.pale, 0));
    shade.addColorStop(0.55, withAlpha(look.ink, 0));
    shade.addColorStop(1, withAlpha(look.ink, 0.58));
    pen.form(shade, body, 0);
    const glow = ctx.createRadialGradient(-0.05, -high * 0.3, high * 0.9, -0.05, -high * 0.3, high * 1.32);
    glow.addColorStop(0, withAlpha(kit.sea, 0));
    glow.addColorStop(0.55, withAlpha(kit.sea, 0.12));
    glow.addColorStop(1, withAlpha(kit.sea, 0.85));
    pen.form(glow, body, 0);
  });
  if (length > 0.03) drawSpikes(spikes.filter(({ nz }) => nz > 0.02).sort((a, b) => a.nz - b.nz));
  else if (pen.pixel > 30) pen.dots(coat.spike, 0.014, spikes.filter(({ nz }) => nz > 0.2).map(({ x, y }): Dot => [x, y]));

  // Face
  for (const side of [-0.92, 0.92]) onSkin(pen, on(side, 0.0), (own) => own.disc(withAlpha(kit.red, 0.45 * mood.blush), 0, 0, 0.13, 0.09));
  onSkin(pen, on(mix(-0.42, -0.04, puff), mix(-0.2, -0.06, puff)), (own) => drawMouth(own, kit, coat, mood), 0.6);
  for (const [k, place] of eyeAt.entries()) {
    const spot = on(...place);
    if (spot.nz > 0.1) onSkin(pen, spot, (own) => drawEye(own, coat, iris, mood, k ? -1 : 1, gaze), 0.5);
  }
  const near2 = on(-1.45 - (1 - puff) * 0.35, -0.12);
  drawFin(pen, coat.fin, near2.x, near2.y, 0.27, Math.PI - 0.55 - wag, Math.PI + 0.6 - wag);
  pen.disc(withAlpha(look.pale, 0.85), -rx * 0.42, -high * 0.62, rx * 0.12, high * 0.06, -0.62);

  // Things that got stuck
  if (puff > 0.55 && stuck < 0.3) {
    const { x, y } = on(-0.9, 1.0);
    pen.at(x, y - 0.06, 0.24, (own) => {
      if (stuck < 0.1) drawStarfish(own, kit.red);
      else if (stuck < 0.2) {
        own.form(kit.gold, (c) => {
          c.ellipse(0, 0, 0.9, 0.62, 0, 0, TAU);
          c.ellipse(0, -0.05, 0.34, 0.2, 0, 0, TAU, true);
        }, 0.09);
        own.stroke(kit.red, 0.3, (c) => c.ellipse(0, -0.05, 0.62, 0.4, 0, 0, TAU));
        own.lines(look.pale, 0.09, [[[-0.62, 0.02], [-0.5, 0.12]], [[0.1, 0.36], [0.26, 0.32]], [[0.5, -0.24], [0.6, -0.12]], [[-0.3, -0.42], [-0.14, -0.44]]]);
      } else {
        own.line(deep(look, kit.sea, 0.5), 0.12, [0, 0.4], [0.06, -0.3]);
        for (let i = 0; i < 5; i++) own.ball(kit.brights[0], ...polar(0.06, -0.4, 0.34, (i / 5) * TAU - 0.3), 0.27, 0.27, 0, 0.08);
        own.ball(kit.gold, 0.06, -0.4, 0.2, 0.2, 0, 0.07);
      }
    }, -0.3);
  }
}

// ── The reef ────────────────────────────────────────────────────────────────

function drawStarfish(pen: Pen, color: string) {
  const { look } = pen;
  pen.blob(color, Array.from({ length: 10 }, (_, i): Dot => polar(0, 0, i % 2 ? 0.44 : 0.98, (i / 10) * TAU - Math.PI / 2)), 0.08);
  pen.dots(light(look, color, 0.5), 0.055, Array.from({ length: 5 }, (_, i) => [0.28, 0.5, 0.68].map((r) => polar(0, 0, r, (i / 5) * TAU - Math.PI / 2))).flat());
  pen.disc(look.ink, -0.13, -0.05, 0.05);
  pen.disc(look.ink, 0.13, -0.05, 0.05);
  pen.arc(look.ink, 0.04, 0, 0.02, 0.1, 0.4, Math.PI - 0.4);
}

/** Every coral stands on y = 0.95 and is about two units high. */
type Coral = (pen: Pen, color: string, kit: Kit, rand: Rand) => void;

const antler: Coral = (pen, color, _kit, rand) => {
  const { look } = pen;
  const twigs: { points: Dot[]; r: number }[] = [];
  const tips: Dot[] = [];
  const branch = (x: number, y: number, a: number, long: number, depth: number) => {
    const [one, two, three] = rolls(rand, 3);
    const mid = polar(x, y, long * 0.5, a + (one - 0.5) * 0.3);
    const end = polar(x, y, long, a);
    twigs.push({ points: [[x, y], mid, end], r: 0.062 + depth * 0.02 });
    if (depth === 0) tips.push(end);
    else for (const s of [-1, 1]) branch(end[0], end[1], a + s * mix(0.3, 0.62, s < 0 ? two : three) - (a + Math.PI / 2) * 0.18, long * 0.72, depth - 1);
  };
  for (const a of [-0.62, 0, 0.62]) branch(a * 0.18, 0.95, -Math.PI / 2 + a, 0.62, 2);
  for (const pass of [0, 1]) for (const { points, r } of twigs) pen.curve(pass ? color : deep(look, color, 0.66), r * 2 + (pass ? 0 : 0.055), points);
  for (const { points, r } of twigs) pen.curve(light(look, color, 0.35), r * 0.4, points.map(([x, y]): Dot => [x - r * 0.4, y]));
  pen.dots(light(look, color, 0.6), 0.05, tips);
};

const tubes: Coral = (pen, color, _kit, rand) => {
  const { look } = pen;
  for (const [x, r, top] of [[0.42, 0.21, -0.1], [-0.46, 0.2, -0.22], [0.02, 0.27, -0.62], [0.68, 0.13, 0.38], [-0.24, 0.15, 0.34]]) {
    const y = top + (rand() - 0.5) * 0.3;
    pen.form(color, (c) => {
      c.moveTo(x - r * 0.72, 0.95);
      c.quadraticCurveTo(x - r * 1.12, (y + 0.95) / 2, x - r, y);
      c.lineTo(x + r, y);
      c.quadraticCurveTo(x + r * 0.9, (y + 0.95) / 2, x + r * 0.72, 0.95);
    }, 0.04);
    pen.line(light(look, color, 0.4), r * 0.24, [x - r * 0.55, y + 0.2], [x - r * 0.5, 0.72]);
    pen.dots(deep(look, color, 0.35), r * 0.12, [[x + r * 0.3, y + 0.3], [x + r * 0.05, y + 0.48], [x + r * 0.42, y + 0.56]]);
    pen.ball(light(look, color, 0.3), x, y, r * 1.08, r * 0.42, 0, 0.04);
    pen.disc(deep(look, color, 0.62), x, y, r * 0.72, r * 0.24);
  }
};

const brain: Coral = (pen, color, _kit, rand) => {
  const { look } = pen;
  const dome = (c: Ctx) => {
    c.moveTo(-0.92, 0.95);
    c.bezierCurveTo(-1.08, -0.25, 1.08, -0.25, 0.92, 0.95);
  };
  pen.form(color, dome, 0.045);
  pen.clip(dome, () => {
    for (let row = 0; row < 5; row++) {
      const [a, b] = rolls(rand, 2);
      pen.curve(deep(look, color, 0.38), 0.075, Array.from({ length: 19 }, (_, i): Dot => {
        const u = -1 + (i / 18) * 2;
        return [u, 0.18 + row * 0.22 + u * u * (0.5 - row * 0.08) + (i % 2 ? 0.055 : -0.055) + Math.sin(u * 4 + a * TAU) * 0.03 * b];
      }));
    }
    pen.curve(withAlpha(look.pale, 0.55), 0.07, [[-0.6, 0.42], [-0.4, 0.2], [-0.12, 0.13]]);
  });
};

const seaFan: Coral = (pen, color, _kit, rand) => {
  const { look } = pen;
  const outline = Array.from({ length: 13 }, (_, i): Dot => polar(0, 0.72, 1.56 * (0.92 + (i % 2) * 0.09 + (rand() - 0.5) * 0.08), mix(-Math.PI * 0.96, -Math.PI * 0.04, i / 12)));
  pen.line(deep(look, color, 0.5), 0.13, [0, 0.95], [0, 0.6]);
  pen.blob(light(look, color, 0.12), [[0, 0.8], ...outline], 0.045);
  pen.clip((c) => traceSmooth(c, [[0, 0.8], ...outline]), () => {
    for (let i = 0; i <= 8; i++) {
      const a = mix(-Math.PI * 0.94, -Math.PI * 0.06, i / 8);
      pen.curve(deep(look, color, 0.35), 0.05, [[0, 0.76], polar(0, 0.74, 0.8, a + Math.sin(i) * 0.04), polar(0, 0.74, 1.62, a)]);
    }
    for (const r of [0.45, 0.72, 0.98, 1.24]) pen.arc(deep(look, color, 0.3), 0.032, 0, 0.74, r, -Math.PI, 0);
  });
};
const CORALS: readonly Coral[] = [antler, tubes, brain, seaFan];

/** A bath sponge, just as surprised as everybody else */
function drawSponge(pen: Pen, color: string, rand: Rand) {
  const { look } = pen;
  const outline: Dot[] = [[-0.86, -0.5], [-0.3, -0.62], [0.35, -0.56], [0.88, -0.6], [0.95, 0], [0.88, 0.56], [0.3, 0.62], [-0.3, 0.55], [-0.9, 0.6], [-0.95, 0.05]];
  pen.blob(color, outline, 0.045);
  pen.clip((c) => traceSmooth(c, outline), () => {
    pen.patch(deep(look, color, 0.2), [[-1, 0.3], [0, 0.42], [1, 0.28], [1.1, 0.8], [-1.1, 0.8]]);
    for (let i = 0; i < 13; i++) {
      const [a, b, c] = rolls(rand, 3);
      const [x, y] = [mix(-0.85, 0.85, (i + a) / 13), mix(-0.48, 0.5, mod(i * 0.382 + b * 0.2, 1))];
      pen.disc(deep(look, color, 0.42), x, y, 0.06 + c * 0.05, 0.05 + c * 0.035, a);
    }
  });
  for (const [x, y, r] of [[-0.62, -0.62, 0.2], [-0.32, -0.72, 0.26], [0.02, -0.64, 0.19], [0.28, -0.7, 0.14]]) {
    pen.ball(light(look, color, 0.86), x, y, r, r, 0, 0.03);
    pen.disc(look.pale, x - r * 0.3, y - r * 0.35, r * 0.2);
  }
}

/** Somebody blew up while looking into the cup. */
function drawTeacup(pen: Pen, color: string, guest: (pen: Pen) => void) {
  const { look } = pen;
  pen.stroke(deep(look, color, 0.7), 0.19, (c) => c.ellipse(0.72, 0.3, 0.26, 0.24, 0.2, 0, TAU));
  pen.stroke(color, 0.12, (c) => c.ellipse(0.72, 0.3, 0.26, 0.24, 0.2, 0, TAU));
  pen.ball(deep(look, color, 0.4), 0, 0, 0.78, 0.19, 0, 0.045);
  pen.at(-0.02, -0.4, 0.68, guest, -0.08);
  pen.ball(light(look, color, 0.4), 0, 0.92, 0.95, 0.13, 0, 0.045);
  pen.form(color, (c) => {
    c.moveTo(-0.78, 0);
    c.bezierCurveTo(-0.74, 0.62, -0.42, 0.9, 0, 0.9);
    c.bezierCurveTo(0.42, 0.9, 0.74, 0.62, 0.78, 0);
    c.quadraticCurveTo(0, 0.37, -0.78, 0);
  }, 0.045);
  pen.curve(look.pale, 0.045, [[-0.72, 0.1], [-0.36, 0.25], [0, 0.29], [0.36, 0.25], [0.72, 0.1]]);
  for (const [x, y] of [[-0.42, 0.42], [0, 0.55], [0.42, 0.42]]) {
    for (let i = 0; i < 5; i++) pen.disc(look.pale, ...polar(x, y, 0.07, (i / 5) * TAU), 0.05);
    pen.disc(deep(look, color, 0.5), x, y, 0.035);
  }
}

// scheme-mode: semantic — a tint of the background as sea, every fish in two strong palette colours with a pale belly
export const pufferFishPop: PatternGenerator = {
  name: 'puffer-fish-pop',
  displayName: 'Puffer Fish Pop',
  description:
    'Round puffer fish swell from slim to full balloon in a chain reaction and bump into corals, a teacup, a bath sponge and each other. They have spikes, worried eyes, tiny fins and spotted, striped or maze skins. A comic sea in 3D.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pufferSize = getParam(options, paramDefs, 'pufferSize');
    const puffLevel = getParam(options, paramDefs, 'puff');
    const reef = getParam(options, paramDefs, 'reef');
    // Fish shrink more slowly than the slider grows, so their faces stay readable. An oversampled canvas keeps their size.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.75 * getOversampleScale(options);
    const unit = Math.min(width, height) / granularity;

    const look = lookOf(bg, fgColors);
    const { brights, night, ink, pale } = look;
    const place = forkPlaces(rand);
    const [tint, start, startSkin, startMood, wave, stretch, startProp] = rolls(place(0), 7);
    const few = fewHues(look);
    const water = pick([nearestHue(brights, 205), nearestHue(brights, 175), nearestHue(brights, 230)], tint);
    const ground = night ? lerpColor(ink, toned(look, water, 0.34), 0.5) : lerpColor(bg, toned(look, water, 0.7), 0.36);
    const kit: Kit = {
      brights,
      cream: lerpColor(pale, nearestHue(brights, 45), 0.06),
      red: near(look, 6, 0.5),
      gold: near(look, 45, 0.76),
      sea: light(look, toned(look, water, 0.7), night ? 0.25 : 0.45),
    };
    const sand = lerpColor(ground, toned(look, nearestHue(brights, 45), 0.68), 0.55);
    // Fish keep away from the colour of the water.
    const swimmers = brights.length > 2 ? withoutColor(brights, water) : brights;
    const coatOf = (index: number): Coat => {
      const base = swimmers[mod(index, swimmers.length)];
      const color = toned(look, base, few ? (night ? [0.62, 0.78, 0.52] : [0.42, 0.6, 0.28])[mod(index, 3)] : [0.56, 0.66, 0.48][mod(index, 3)]);
      const accents = brights.filter((other) => other !== base);
      const accent = accents.length > 0 ? accents[mod(index * 3 + 1, accents.length)] : base;
      return {
        color,
        mark: index % 3 === 0 && !few ? toned(look, accent, 0.4) : deep(look, color, 0.62),
        belly: lerpColor(kit.cream, color, 0.08),
        fin: few ? light(look, color, 0.3) : toned(look, accent, 0.66),
        spike: lerpColor(kit.cream, color, 0.12),
      };
    };

    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, width, height);

    // ── Far away: seaweed and corals as shadows, and light on the water
    const haze = lerpColor(ground, toned(look, water, night ? 0.5 : 0.52), night ? 0.32 : 0.26);
    const far = tossLayout(place(8), { width, height, granularity, gap: -0.12, tiers: [{ radius: 0.34, jitter: 0.2, fill: 0.35 + reef * 0.65 }] });
    for (const { x, y, r, rand: own } of far) {
      const [kind, lean, tone] = rolls(own, 3);
      const shadow = lerpColor(haze, ground, tone * 0.6);
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(lean < 0.5 ? -r : r, r);
      const pen = new Pen(ctx, look, r, 0);
      if (kind < 0.5) for (const [dx, a, tall] of [[-0.34, -0.3, 1.3], [0, 0.05, 1.7], [0.3, 0.32, 1.25]]) {
        const blade = Array.from({ length: 7 }, (_, i): Dot => [dx + a * (i / 6) + Math.sin(i * 1.5 + dx * 5) * 0.09, 0.95 - (i / 6) * tall]);
        pen.limb(shadow, blade, [0.09, 0.13, 0.12, 0.1, 0.02], 0);
      } else antler(new Pen(ctx, look, r, 0, shadow), shadow, kit, own);
      ctx.restore();
    }

    const items = tossLayout(place(1), {
      width,
      height,
      granularity,
      gap: -0.004,
      tiers: [
        { radius: 0.262 * pufferSize, jitter: 0.08 },
        { radius: 0.158 * pufferSize, jitter: 0.12 },
        { radius: 0.088 * pufferSize, jitter: 0.18 },
        { radius: 0.03, jitter: 0.4, fill: 0.7 },
      ],
    });
    // The chain reaction runs over the plane as a wave: somebody has just popped, somebody is about to.
    const puffAt = (x: number, y: number) => {
      const [u, v] = [(x - width / 2) / unit, (y - height / 2) / unit];
      const phase = Math.hypot(u - (wave - 0.5) * 1.2, v - (stretch - 0.5) * 0.8) / 1.15;
      const swell = 0.5 + 0.5 * Math.cos(phase * TAU);
      return clamp01(mix(puffLevel * 1.5 - 1.0, puffLevel * 0.55 + 0.6, swell));
    };
    const fish = items.filter(({ tier }) => tier < 3);

    // Where two of them touch
    const bump = night ? kit.gold : deep(look, ground, 0.62);
    ctx.strokeStyle = bump;
    ctx.lineCap = 'round';
    for (const [i, a] of fish.entries()) for (const b of fish.slice(i + 1)) {
      const [dx, dy] = [b.x - a.x, b.y - a.y];
      const far2 = Math.hypot(dx, dy);
      if (far2 > a.r + b.r + unit * 0.022 || Math.min(a.r, b.r) < unit * 0.1) continue;
      const [ux, uy] = [dx / far2, dy / far2];
      const [cx, cy] = [a.x + ux * (a.r + (far2 - a.r - b.r) / 2), a.y + uy * (a.r + (far2 - a.r - b.r) / 2)];
      ctx.lineWidth = Math.max(1.2, unit * 0.0065);
      ctx.beginPath();
      for (const s of [-1, 1]) for (const [spread, from, to] of [[0, 0.075, 0.115], [0.5, 0.075, 0.105], [-0.5, 0.075, 0.105]]) {
        const [vx, vy] = [-uy * s * Math.cos(spread) + ux * Math.sin(spread), ux * s * Math.cos(spread) + uy * Math.sin(spread)];
        ctx.moveTo(cx + vx * from * unit, cy + vy * from * unit);
        ctx.lineTo(cx + vx * to * unit, cy + vy * to * unit);
      }
      ctx.stroke();
    }

    for (const { x, y, r, rotation, tier, rand: own } of items) {
      const [kindRoll, coatRoll, skinRoll, side, turnRoll, stuck, propRoll] = rolls(own, 7);
      const boxed = (turn: number, size: number, mirror: boolean, draw: (pen: Pen) => void, rim = 0.032) => {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(turn);
        ctx.scale(mirror ? -size : size, size);
        draw(new Pen(ctx, look, size, rim));
        ctx.restore();
      };
      const lean = (turnRoll - 0.5) * 0.3;
      if (tier === 3) {
        // Bubbles
        ctx.lineWidth = Math.max(1, r * 0.14);
        ctx.strokeStyle = withAlpha(night ? kit.sea : lerpColor(kit.sea, pale, 0.5), 0.9);
        ctx.fillStyle = withAlpha(pale, 0.22);
        ctx.beginPath();
        ctx.arc(x, y, r * 0.8, 0, TAU);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = withAlpha(pale, 0.9);
        ctx.beginPath();
        ctx.ellipse(x - r * 0.3, y - r * 0.32, r * 0.2, r * 0.12, -0.7, 0, TAU);
        ctx.fill();
        continue;
      }
      const index = Math.floor(kindRoll * 997);
      const color = toned(look, pick(brights, coatRoll), few ? 0.5 : 0.58);
      const guest = (swollen: number, yaw: number): Puffer => {
        // Eyes go to the nearest neighbour, who is coming closer.
        let [gx, gy, best] = [0.4, 0, Infinity];
        for (const other of fish) {
          const gap = Math.hypot(other.x - x, other.y - y) - other.r * 1.3;
          if (other.x === x || gap >= best) continue;
          best = gap;
          const far2 = Math.hypot(other.x - x, other.y - y);
          [gx, gy] = [((other.x - x) / far2) * (side < 0.5 ? -1 : 1), (other.y - y) / far2];
        }
        return {
          coat: coatOf(index + Math.floor(start * 8)),
          iris: near(look, pick([45, 200, 120, 25], coatRoll), 0.62),
          skin: mod(Math.floor(skinRoll * 8) + Math.floor(startSkin * 8), SKINS.length),
          mood: MOODS[mod(index * 7 + Math.floor(startMood * 10), MOODS.length)],
          puff: swollen,
          yaw,
          gaze: [gx, gy],
          stuck,
          rand: forkRand(own),
        };
      };
      const isProp = propRoll < (tier === 0 ? reef * 0.3 : tier === 1 ? reef * 0.55 : reef * 0.5);
      if (isProp) {
        const kind = mod(index + Math.floor(startProp * 5), tier === 2 ? 5 : 6);
        const cup = kind === 0 && tier < 2;
        if (cup) boxed(lean * 0.5, r * 0.92, side < 0.5, (pen) => drawTeacup(pen, color, (own2) => drawPuffer(own2, kit, { ...guest(1, 0.35), stuck: 1 })));
        else if (kind === 1) boxed(lean, r * 0.92, false, (pen) => drawSponge(pen, kit.gold, own));
        else if (tier === 2 && kind < 3) boxed(rotation, r * 0.95, false, (pen) => drawStarfish(pen, color), 0.05);
        else boxed(lean * 0.6, r * 0.98, side < 0.5, (pen) => {
          CORALS[mod(index, 4)](pen, color, kit, own);
          pen.blob(sand, [[-1.02, 1.04], [-0.72, 0.86], [-0.2, 0.92], [0.24, 0.84], [0.7, 0.9], [1.02, 1.04], [0.4, 1.14], [-0.5, 1.13]], 0.035);
          for (const [px, py, pr] of [[-0.62, 0.96, 0.1], [-0.42, 1.02, 0.07], [0.5, 0.97, 0.11]]) pen.ball(light(look, sand, 0.4), px, py, pr, pr * 0.7, 0, 0.03);
        });
        continue;
      }
      const swollen = clamp01(puffAt(x, y) + (turnRoll - 0.5) * 0.16);
      const yaw = mix(1.08, mix(0.3, 0.72, skinRoll), swollen ** 0.8);
      boxed(lean * (side < 0.5 ? -1 : 1), r, side < 0.5, (pen) => {
        pen.disc(withAlpha(ink, night ? 0.3 : 0.14), side < 0.5 ? -0.05 : 0.05, 0.16, mix(0.8, 0.87, swollen), mix(0.36, 0.87, swollen));
        drawPuffer(pen, kit, guest(swollen, yaw));
      });
    }
  },
};
