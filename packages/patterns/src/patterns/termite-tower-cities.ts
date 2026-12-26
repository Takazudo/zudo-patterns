import { type ParamDef, type PatternGenerator, type PatternOptions, contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'towerSize', label: 'Tower Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'chambers', label: 'Chambers (closed to cut open)', min: 0.4, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'savanna', label: 'Savanna Life', min: 0.1, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.8 }),
];
const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Pixels per drawing unit, when a unit is `share` of the picture's short side.
 * Motifs shrink more slowly than the granularity grows and hardly below `smallest`
 * pixels, so they stay readable. The backing scale is taken out here, so the
 * oversample law is `none`.
 */
function unitOf(options: PatternOptions, granularity: number, share: number, smallest: number): number {
  const full = (Math.min(options.width, options.height) / getOversampleScale(options)) * share;
  // At least seven tenths of the full size, so that the granularity still works on small pictures
  return Math.max(full / (granularity > 1 ? granularity ** 0.68 : granularity), Math.min(full * 0.7, smallest));
}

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
  const all = [bg, ...fgColors];
  // A palette without any contrast gets black or white as its second tone
  const flat = all.every((color) => contrastRatio(color, bg) < 1.4);
  const byLight = (flat ? [...all, contrastingColor(bg, ['#ffffff', '#111111'])] : all).sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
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
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.96, 0.76, 0.6, 0.86, 0.68]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e', '#cfc6bd'] : tones([0.08, 0.3, 0.02, 0.4, 0.18, 0.5]),
  };
}
const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / span));
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

/** The palette's colour closest to a hue, at a given brightness */
const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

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

/** Points along a smooth line, with a width at each of them. */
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
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
    ctx.fill();
  }
  box(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string | CanvasGradient, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const trace = (more: number) => {
      ctx.beginPath();
      spots.forEach(([x, y, w], i) => ctx.lineTo(x + Math.sin(heading[i]) * (w + more), y - Math.cos(heading[i]) * (w + more)));
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1 + more, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * (w + more), y + Math.cos(heading[i]) * (w + more));
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0 + more, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
      ctx.fill();
    };
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = color.startsWith('#') ? deep(look, color, 0.72) : look.ink;
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const point of points) ctx.lineTo(...point);
    });
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: (ctx: Ctx) => void) {
    const { ctx } = this;
    ctx.strokeStyle = this.flatColor ?? color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  /** Ornament inside an outline */
  clip(trace: (ctx: Ctx) => void, draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

interface Colors {
  clay: string;
  shade: string;
  cut: string;
  sand: string;
  air: string;
  rooms: readonly string[];
  body: string;
  head: string;
  dark: string;
  white: string;
  red: string;
  yellow: string;
  green: string;
  leaf: string;
  blue: string;
  rose: string;
  straw: string;
  wood: string;
}

// ── The people of the tower, one unit tall, looking to the right ─────────

interface Task {
  load?: string;
  hands?: readonly [Dot, Dot];
  soldier?: boolean;
  mood?: 'smile' | 'open' | 'closed';
}

function termite(pen: Pen, c: Colors, x: number, y: number, size: number, { load, hands = [[0.3, -0.42], [0.24, -0.3]], soldier, mood = 'smile' }: Task = {}, mirror = false) {
  pen.at(x, y, size, (p) => {
    const tiny = p.pixel < 34;
    for (const [from, to] of [[-0.06, -0.14], [0.04, 0.1]]) p.curve(c.dark, 0.06, [[from, -0.36], [(from + to) / 2 + 0.05, -0.16], [to, 0]]);
    p.ball(c.body, -0.15, -0.27, 0.19, 0.27, 0.5);
    if (!tiny) for (const k of [-0.1, 0.02, 0.14]) p.curve(c.head, 0.045, [[-0.3 + k * 0.6, -0.36 - k * 0.9 + 0.04], [-0.17 + k * 0.5, -0.24 - k * 0.9], [-0.02 + k * 0.4, -0.23 - k * 0.7]]);
    p.ball(c.body, 0.02, -0.5, 0.12, 0.13);
    for (const [hx, hy] of hands) {
      p.curve(c.dark, 0.05, [[0.04, -0.52], [0.04 + (hx - 0.04) * 0.55, (hy - 0.52) / 2 + 0.06], [hx, hy]]);
      if (!tiny) p.disc(c.dark, hx, hy, 0.04);
    }
    const [r, hy] = soldier ? [0.27, -0.8] : [0.21, -0.77];
    if (soldier) for (const side of [-1, 1]) p.curve(c.dark, 0.075, [[0.24, hy + 0.05 * side], [0.46, hy + 0.2 * side], [0.56, hy + 0.03 * side]]);
    if (load) {
      p.ball(load, 0.05, hy - r - 0.13, 0.2, 0.17);
      if (!tiny) p.disc(withAlpha(c.white, 0.35), -0.02, hy - r - 0.18, 0.06, 0.04);
    } else for (const [ax, ay] of [[-0.12, -1.16], [0.24, -1.18]]) {
      p.curve(c.dark, 0.035, [[0.05, hy - r * 0.8], [0.05 + (ax - 0.05) * 0.4, ay + 0.06], [ax, ay]]);
      p.disc(c.dark, ax, ay, 0.045);
    }
    p.ball(c.head, 0.06, hy, r, r * 0.96);
    if (mood === 'closed') p.arc(c.dark, 0.035, 0.14, hy - 0.03, 0.05, 0.2, Math.PI - 0.2);
    else {
      p.disc(c.white, 0.14, hy - 0.04, 0.075, 0.085);
      p.disc(c.dark, 0.165, hy - 0.035, 0.042, 0.052);
    }
    if (mood === 'open') p.disc(c.dark, 0.17, hy + 0.1, 0.045, 0.05);
    else p.arc(c.dark, 0.032, 0.13, hy + 0.05, 0.065, 0.3, Math.PI - 0.5);
  }, 0, mirror);
}

const mushroom = (p: Pen, c: Colors, x: number, y: number, size: number, cap = c.white) => p.at(x, y, size, (q) => {
  q.box(c.white, -0.12, -0.6, 0.24, 0.62, 0.08);
  q.form(cap, (k) => { k.moveTo(-0.42, -0.5); k.bezierCurveTo(-0.36, -1.1, 0.36, -1.1, 0.42, -0.5); k.quadraticCurveTo(0, -0.38, -0.42, -0.5); });
});

type Room = (p: Pen, c: Colors, half: number) => void;

/** What happens in the rooms: the floor is y = 0, the ceiling y = -1, the walls stand about 0.75 from the middle */
const ROOMS: readonly Room[] = [
  (p, c) => { // The fungus garden
    for (const [x, r] of [[-0.42, 0.24], [0.02, 0.2], [0.56, 0.17]]) {
      p.blob(c.sand, [[x - r, 0.04], [x - r * 1.05, -r * 0.8], [x - r * 0.4, -r * 1.35], [x + r * 0.4, -r * 1.3], [x + r * 1.05, -r * 0.8], [x + r, 0.04]]);
      for (let k = 0; k < 5; k++) p.disc(c.wood, x + (k - 2) * r * 0.36, -r * (0.42 + (k % 2) * 0.42), r * 0.13);
      mushroom(p, c, x - r * 0.4, -r * 1.2, r * 1.1);
      mushroom(p, c, x + r * 0.45, -r * 1.15, r * 1.5, c.rose);
    }
    termite(p, c, 0.32, 0, 0.62, { hands: [[-0.2, -0.42], [-0.14, -0.36]] }, false);
    p.box(c.blue, 0.04, -0.38, 0.17, 0.14, 0.03);
    p.line(c.blue, 0.035, [0.05, -0.32], [-0.07, -0.4]);
    for (let k = 0; k < 3; k++) p.disc(c.air, -0.1 - k * 0.05, -0.36 + k * 0.05, 0.02);
  },
  (p, c) => { // The nursery
    for (const [k, x] of [-0.44, 0.52].entries()) {
      p.ball(c.white, x, -0.3, 0.13, 0.11);
      p.disc(c.dark, x - 0.04, -0.31, 0.017);
      p.disc(c.dark, x + 0.05, -0.31, 0.017);
      p.arc(c.dark, 0.016, x, -0.28, 0.035, 0.3, Math.PI - 0.3);
      p.form(k ? c.yellow : c.rose, (g) => { g.moveTo(x - 0.24, -0.26); g.lineTo(x + 0.24, -0.26); g.quadraticCurveTo(x + 0.2, -0.05, x, -0.05); g.quadraticCurveTo(x - 0.2, -0.05, x - 0.24, -0.26); });
      p.arc(c.wood, 0.045, x, -0.3, 0.3, Math.PI * 0.24, Math.PI * 0.76);
    }
    termite(p, c, 0.0, 0, 0.7, { hands: [[-0.3, -0.42], [0.3, -0.42]], mood: 'closed' });
    p.box(c.white, 0.2, -0.42, 0.08, 0.14, 0.03);
  },
  (p, c) => { // Eggs, counted every hour
    for (let row = 0; row < 4; row++) for (let k = 0; k < 5 - row; k++) p.ball(row % 2 ? c.white : lerpColor(c.white, c.yellow, 0.25), -0.62 + k * 0.19 + row * 0.095, -0.09 - row * 0.14, 0.1, 0.085);
    termite(p, c, 0.46, 0, 0.7, { hands: [[0.34, -0.5], [0.2, -0.36]] }, true);
    p.box(c.wood, 0.12, -0.5, 0.18, 0.22, 0.02);
    for (const y of [-0.44, -0.38, -0.32]) p.line(c.white, 0.02, [0.15, y], [0.27, y]);
  },
  (p, c) => { // The kitchen
    for (let k = 0; k < 3; k++) p.disc(k % 2 ? c.yellow : c.red, -0.34 + k * 0.12, -0.05, 0.06, 0.09);
    p.form(c.dark, (g) => { g.moveTo(-0.52, -0.46); g.lineTo(0.08, -0.46); g.bezierCurveTo(0.12, -0.08, -0.56, -0.08, -0.52, -0.46); });
    p.ball(c.green, -0.22, -0.46, 0.3, 0.07);
    for (const [x, y] of [[-0.34, -0.6], [-0.16, -0.7]]) p.curve(withAlpha(c.white, 0.8), 0.035, [[x, y + 0.08], [x + 0.06, y], [x, y - 0.08], [x + 0.06, y - 0.16]]);
    termite(p, c, 0.42, 0, 0.72, { hands: [[0.36, -0.52], [0.22, -0.36]], mood: 'open' }, true);
    p.line(c.wood, 0.045, [0.2, -0.36], [-0.08, -0.5]);
    p.form(c.white, (g) => { g.roundRect(0.28, -0.86, 0.2, 0.14, 0.03); g.ellipse(0.38, -0.9, 0.16, 0.08, 0, 0, TAU); });
  },
  (p, c) => { // Straw for a dry year
    for (const [x, y] of [[-0.5, 0], [-0.12, 0], [-0.32, -0.27], [-0.5, -0.54]]) {
      p.box(c.straw, x - 0.18, y - 0.26, 0.36, 0.26, 0.05);
      for (const k of [-0.1, 0, 0.1]) p.line(c.wood, 0.018, [x + k - 0.02, y - 0.22], [x + k + 0.02, y - 0.04]);
      p.line(c.red, 0.04, [x - 0.17, y - 0.13], [x + 0.17, y - 0.13]);
    }
    termite(p, c, 0.44, 0, 0.7, { load: c.straw, hands: [[0.24, -0.98], [-0.12, -0.96]] }, true);
  },
  (p, c) => { // The school
    p.box(c.wood, -0.7, -0.84, 0.6, 0.48, 0.03);
    p.flat(c.dark, -0.66, -0.8, 0.52, 0.4);
    mushroom(p, c, -0.4, -0.44, 0.3);
    termite(p, c, 0.0, 0, 0.66, { hands: [[-0.34, -0.7], [0.2, -0.36]], mood: 'open' }, false);
    p.line(c.white, 0.025, [-0.2, -0.46], [-0.34, -0.62]);
    termite(p, c, 0.38, 0, 0.36, {}, true);
    termite(p, c, 0.62, 0, 0.36, { mood: 'closed' }, true);
  },
  (p, c) => { // The well
    p.disc(c.air, -0.24, -0.04, 0.34, 0.06);
    p.box(c.sand, -0.56, -0.28, 0.62, 0.3, 0.04);
    for (const [x, y] of [[-0.46, -0.2], [-0.24, -0.2], [-0.02, -0.2], [-0.36, -0.08], [-0.13, -0.08]]) p.disc(c.cut, x, y, 0.07, 0.04);
    p.line(c.wood, 0.05, [-0.52, -0.28], [-0.52, -0.84], [0.02, -0.84], [0.02, -0.28]);
    p.line(c.white, 0.022, [-0.25, -0.84], [-0.25, -0.54]);
    p.poly(c.blue, [[-0.35, -0.56], [-0.15, -0.56], [-0.18, -0.38], [-0.32, -0.38]]);
    termite(p, c, 0.42, 0, 0.7, { hands: [[0.44, -0.74], [0.4, -0.52]] }, true);
    p.line(c.white, 0.022, [-0.25, -0.84], [0.12, -0.52]);
  },
  (p, c) => { // The band rehearses
    p.form(c.red, (g) => { g.moveTo(-0.3, -0.42); g.lineTo(0.14, -0.42); g.lineTo(0.06, 0); g.lineTo(-0.22, 0); g.closePath(); });
    for (let k = 0; k < 4; k++) p.line(c.white, 0.022, [-0.27 + k * 0.12, -0.4], [-0.2 + k * 0.09, -0.02]);
    p.ball(c.white, -0.08, -0.42, 0.23, 0.06);
    termite(p, c, -0.46, 0, 0.68, { hands: [[0.52, -0.82], [0.46, -0.6]], mood: 'closed' });
    termite(p, c, 0.44, 0, 0.62, { hands: [[0.16, -0.62], [0.1, -0.5]], mood: 'open' }, true);
    p.form(c.yellow, (g) => { g.moveTo(0.34, -0.44); g.lineTo(0.1, -0.62); g.lineTo(0.18, -0.36); g.closePath(); });
    for (const [x, y] of [[-0.1, -0.68], [0.1, -0.8]]) { p.disc(c.white, x, y, 0.04, 0.03); p.line(c.white, 0.02, [x + 0.035, y], [x + 0.035, y - 0.13]); }
  },
  (p, c) => { // Bunk beds
    for (const x of [-0.62, 0.62]) p.line(c.wood, 0.06, [x, 0], [x, -0.92]);
    for (const [k, y] of [-0.12, -0.54].entries()) {
      p.box(c.white, -0.6, y - 0.07, 1.2, 0.1, 0.03);
      p.ball(c.white, -0.44, y - 0.12, 0.15, 0.07);
      p.ball(c.head, -0.4, y - 0.2, 0.13, 0.125);
      p.arc(c.dark, 0.022, -0.36, y - 0.21, 0.035, 0.2, Math.PI - 0.2);
      p.blob(k ? c.rose : c.blue, [[-0.28, y], [-0.27, y - 0.14], [-0.02, y - 0.27], [0.34, y - 0.2], [0.56, y - 0.09], [0.57, y]]);
      p.line(c.white, 0.03, [-0.02, y - 0.24], [0.02, y - 0.02]);
      p.line(c.white, 0.03, [0.24, y - 0.2], [0.27, y - 0.02]);
    }
  },
  (p, c) => { // A new wall
    for (let row = 0; row < 4; row++) for (let k = 0; k < 3; k++) if (row * 3 + k < 10) p.box(row + k < 3 ? c.clay : c.sand, -0.7 + k * 0.2 + (row % 2) * 0.08, -0.18 - row * 0.18, 0.2, 0.18, 0.05);
    termite(p, c, 0.2, 0, 0.7, { hands: [[0.38, -0.66], [0.3, -0.36]] }, true);
    p.facet(c.white, [-0.03, -0.42], [-0.12, -0.56], [0.03, -0.52]);
    p.poly(c.blue, [[0.42, -0.2], [0.68, -0.2], [0.64, 0], [0.46, 0]]);
    p.ball(c.clay, 0.55, -0.2, 0.12, 0.07);
  },
  (p, c) => { // The bath
    termite(p, c, -0.1, -0.14, 0.62, { hands: [[0.36, -0.86], [-0.2, -0.6]], mood: 'closed' });
    p.form(c.white, (g) => { g.moveTo(-0.58, -0.4); g.lineTo(0.5, -0.4); g.bezierCurveTo(0.5, -0.02, 0.28, -0.04, 0, -0.04); g.bezierCurveTo(-0.4, -0.04, -0.56, -0.04, -0.58, -0.4); });
    p.line(c.rose, 0.035, [-0.53, -0.26], [0.44, -0.26]);
    for (const [x, y, r] of [[-0.44, -0.44, 0.09], [-0.28, -0.48, 0.1], [0.12, -0.46, 0.09], [0.28, -0.44, 0.08], [0.4, -0.52, 0.06], [-0.4, -0.66, 0.05], [0.5, -0.72, 0.045]]) p.ball(c.air, x, y, r);
    p.line(c.wood, 0.04, [0.13, -0.68], [0.28, -0.84]);
    p.box(c.yellow, 0.2, -0.93, 0.16, 0.08, 0.03);
  },
  (p, c) => { // Fresh paint
    for (let k = 0; k < 6; k++) p.facet(k % 2 ? c.yellow : c.white, [-0.66 + k * 0.17, -0.3], [-0.5 + k * 0.17, -0.3], [-0.58 + k * 0.17, -0.52]);
    for (let k = 0; k < 4; k++) p.facet(c.red, [-0.66 + k * 0.17, -0.58], [-0.5 + k * 0.17, -0.58], [-0.58 + k * 0.17, -0.8]);
    termite(p, c, 0.4, 0, 0.72, { hands: [[0.38, -0.78], [0.3, -0.4]] }, true);
    p.line(c.wood, 0.035, [0.14, -0.52], [0.06, -0.62]);
    p.disc(c.red, 0.05, -0.64, 0.045, 0.06, -0.6);
    p.poly(c.white, [[-0.02, -0.16], [0.18, -0.16], [0.16, 0], [0, 0]]);
    p.disc(c.red, 0.08, -0.16, 0.09, 0.03);
  },
  (p, c) => { // Six sore feet
    p.box(c.wood, -0.64, -0.2, 0.9, 0.08, 0.02);
    for (const x of [-0.56, 0.18]) p.line(c.wood, 0.05, [x, -0.14], [x, 0]);
    termite(p, c, -0.42, -0.2, 0.52, { mood: 'open', hands: [[0.3, -0.24], [0.3, -0.14]] });
    for (let k = 0; k < 4; k++) { const x = -0.2 + k * 0.12; p.curve(c.dark, 0.035, [[x - 0.12, -0.32], [x - 0.03, -0.42], [x, -0.3]]); p.ball(c.white, x, -0.27, 0.05, 0.07); }
    termite(p, c, 0.52, 0, 0.72, { hands: [[0.34, -0.5], [0.28, -0.38]] }, true);
    p.box(c.white, 0.36, -0.77, 0.24, 0.11, 0.03);
    p.flat(c.red, 0.46, -0.76, 0.035, 0.09);
    p.flat(c.red, 0.43, -0.73, 0.09, 0.035);
  },
  (p, c) => { // Tea, with cake made of wood
    p.box(c.wood, -0.26, -0.36, 0.52, 0.07, 0.02);
    p.line(c.wood, 0.07, [0, -0.3], [0, 0]);
    termite(p, c, -0.5, 0, 0.68, { hands: [[0.42, -0.62], [0.24, -0.4]], mood: 'closed' });
    termite(p, c, 0.5, 0, 0.68, { hands: [[0.4, -0.6], [0.24, -0.4]] }, true);
    p.box(c.rose, -0.1, -0.52, 0.2, 0.16, 0.02);
    p.line(c.white, 0.035, [-0.1, -0.44], [0.1, -0.44]);
    for (const x of [-0.2, 0.22]) p.box(c.white, x - 0.05, -0.5, 0.1, 0.09, 0.02);
    p.line(c.dark, 0.02, [0, -1], [0, -0.84]);
    p.facet(c.yellow, [-0.14, -0.74], [0.14, -0.74], [0.05, -0.86], [-0.05, -0.86]);
  },
  (p, c) => { // The plan for the next tower
    p.box(c.white, -0.66, -0.78, 0.72, 0.56, 0.03);
    p.form(c.clay, (g) => { g.moveTo(-0.52, -0.3); g.quadraticCurveTo(-0.44, -0.52, -0.38, -0.72); g.quadraticCurveTo(-0.28, -0.6, -0.22, -0.5); g.quadraticCurveTo(-0.16, -0.62, -0.13, -0.6); g.quadraticCurveTo(-0.06, -0.4, -0.04, -0.3); g.closePath(); });
    for (const [x, y] of [[-0.38, -0.5], [-0.3, -0.38], [-0.14, -0.42]]) p.disc(c.dark, x, y, 0.04, 0.035);
    termite(p, c, 0.4, 0, 0.72, { hands: [[0.44, -0.7], [0.3, -0.36]], mood: 'open' }, true);
    p.line(c.wood, 0.03, [0.1, -0.5], [-0.02, -0.56]);
    p.ball(c.wood, 0.2, -0.05, 0.05, 0.05);
  },
];

/** The queen and her very long bed */
const queenHall: Room = (p, c, half) => {
  const [a, b] = [-half + 0.16, half - 0.56];
  p.box(c.wood, a - 0.06, -0.62, 0.09, 0.62, 0.04);
  p.box(c.wood, b - 0.03, -0.36, 0.09, 0.36, 0.04);
  p.box(c.white, a, -0.22, b - a, 0.14, 0.04);
  p.box(c.red, a, -0.12, b - a, 0.09, 0.02);
  const triangles = Math.floor((b - a) / 0.13);
  for (let k = 0; k < triangles; k++) p.facet(c.yellow, [a + 0.02 + k * 0.13, -0.04], [a + 0.13 + k * 0.13, -0.04], [a + 0.075 + k * 0.13, -0.11]);
  p.ball(c.rose, a + 0.2, -0.3, 0.2, 0.12, -0.2);
  // Most of her is abdomen
  const x0 = a + 0.42;
  p.blob(c.body, [[x0, -0.24], [x0 + 0.05, -0.46], [mix(x0, b, 0.3), -0.62], [mix(x0, b, 0.65), -0.6], [b - 0.1, -0.42], [b - 0.04, -0.26], [mix(x0, b, 0.6), -0.18], [mix(x0, b, 0.2), -0.18]]);
  const stripes = Math.max(4, Math.round((b - x0) / 0.2));
  for (let k = 1; k < stripes; k++) {
    const t = k / stripes;
    const high = Math.sin(Math.min(1, t * 1.05 + 0.12) * Math.PI) ** 0.6 * 0.36;
    p.curve(c.head, 0.05, [[mix(x0, b, t) - 0.02, -0.22 - high], [mix(x0, b, t) + 0.04, -0.24 - high * 0.5], [mix(x0, b, t) - 0.01, -0.2]]);
  }
  p.ball(c.body, x0 - 0.02, -0.38, 0.1, 0.12);
  p.ball(c.head, a + 0.24, -0.48, 0.17, 0.165);
  p.disc(c.white, a + 0.29, -0.51, 0.055, 0.06);
  p.disc(c.dark, a + 0.31, -0.505, 0.032, 0.036);
  p.arc(c.dark, 0.026, a + 0.27, -0.45, 0.055, 0.3, Math.PI - 0.4);
  p.poly(c.yellow, [[a + 0.1, -0.61], [a + 0.08, -0.8], [a + 0.17, -0.71], [a + 0.24, -0.84], [a + 0.31, -0.72], [a + 0.4, -0.8], [a + 0.37, -0.61]]);
  // One more, your Majesty
  termite(p, c, half - 0.24, 0, 0.62, { hands: [[0.34, -0.4], [0.26, -0.3]] }, true);
  p.ball(c.white, half - 0.5, -0.26, 0.09, 0.075);
  p.ball(c.white, half - 0.48, -0.07, 0.09, 0.075);
};

// ── Towers. The foot is at the origin, heights are counted upwards. ─────────

interface Tower {
  high: number;
  wide: number;
  lean: number;
  wave: number;
  /** Share of the width that is cut open, 0 for a closed tower */
  open: number;
  serial: number;
  spires: readonly (readonly [number, number, number])[];
}

const ROOM = 0.32;
const FLOOR = 0.44;

/** Bulging clay ribs inside an outline */
function ribs(p: Pen, c: Colors, left: (h: number) => number, right: (h: number) => number, high: number, count: number) {
  const steps = 8;
  for (let k = 0; k < count; k++) {
    const side = (t: number): Dot[] => Array.from({ length: steps + 1 }, (_, i) => { const h = (i / steps) * high; return [mix(left(h), right(h), t), -h]; });
    const [a, b] = [side((k + 0.52) / count), side((k + 1) / count)];
    p.form(c.shade, (g) => { for (const spot of a) g.lineTo(...spot); for (const spot of b.reverse()) g.lineTo(...spot); g.closePath(); }, 0);
  }
}
function band(p: Pen, c: Colors, left: number, right: number, h: number, style: number) {
  const n = Math.max(3, Math.round((right - left) / 0.12));
  p.line(c.dark, 0.022, [left, -h - 0.09], [right, -h - 0.09]);
  p.line(c.dark, 0.022, [left, -h + 0.09], [right, -h + 0.09]);
  for (let k = 0; k < n; k++) {
    const [a, b] = [mix(left, right, k / n), mix(left, right, (k + 1) / n)];
    if (style === 0) p.facet(k % 2 ? c.yellow : c.white, [a, -h + 0.07], [b, -h + 0.07], [(a + b) / 2, -h - 0.07]);
    else if (style === 1) p.facet(k % 2 ? c.dark : c.white, [(a + b) / 2, -h + 0.075], [b, -h], [(a + b) / 2, -h - 0.075], [a, -h]);
    else p.disc(k % 2 ? c.yellow : c.white, (a + b) / 2, -h, 0.036);
  }
}

function tower(pen: Pen, c: Colors, { high, wide, lean, wave, open, serial, spires }: Tower) {
  const middle = (h: number) => lean * h * 0.16 + Math.sin(h * 2.3 + wave) * 0.05;
  const half = (h: number) => {
    const t = Math.min(1, h / high);
    return wide * (0.88 * (1 - t ** 1.75) ** 0.92 + 0.12 * (1 - t) ** 5) + 0.06 + (Math.sin(h * 5.6 + wave * 3) * 0.055 + Math.sin(h * 12 + wave) * 0.02) * (1 - t * 0.5);
  };
  const left = (h: number) => middle(h) - half(h);
  const right = (h: number) => middle(h) + half(h);
  // Smaller spires lean against the big one
  for (const [at, share, broad] of spires) {
    const top = high * share;
    const [l, r] = [(h: number) => at * wide + lean * 0.1 * h - broad * (1 - (h / top) ** 1.3) - 0.04 + Math.sin(h * 6 + at * 5) * 0.02, (h: number) => at * wide + lean * 0.1 * h + broad * (1 - (h / top) ** 1.3) + 0.04 + Math.sin(h * 6 + at * 5) * 0.02];
    const steps = Array.from({ length: 9 }, (_, i) => (i / 8) * top);
    pen.form(c.clay, (g) => traceSmooth(g, [...steps.map((h): Dot => [l(h), -h]), ...steps.reverse().map((h): Dot => [r(h), -h])]));
    ribs(pen, c, l, r, top * 0.96, 3);
    band(pen, c, l(top * 0.52), r(top * 0.52), top * 0.52, (serial + 1) % 3);
    pen.ball(c.dark, (l(top) + r(top)) / 2, -top - 0.005, 0.045, 0.022);
  }
  const levels = Array.from({ length: 17 }, (_, i) => (i / 16) * high);
  const outline = (g: Ctx) => traceSmooth(g, [[left(0) - 0.08, 0.05], ...levels.map((h): Dot => [left(h), -h]), ...[...levels].reverse().map((h): Dot => [right(h), -h]), [right(0) + 0.08, 0.05]]);
  pen.form(c.clay, outline, 0.035);
  pen.clip(outline, () => {
    ribs(pen, c, left, right, high, 6);
    for (const [k, share] of [0.2, 0.42, 0.63].entries()) band(pen, c, left(high * share), right(high * share), high * share, (serial + k) % 3);
  });
  pen.ball(c.dark, middle(high), -high - 0.01, 0.055, 0.03);

  if (!open) { // Nobody looks into this one, except through the windows
    for (const [k, share] of [0.12, 0.31, 0.53, 0.74].entries()) {
      const [x, y] = [middle(high * share) + (k % 2 ? 0.16 : -0.16) * (1 - share), -high * share];
      pen.at(x, y, 0.3 - k * 0.03, (q) => {
        const arch = (g: Ctx) => { g.moveTo(-0.42, 0.4); g.lineTo(-0.42, -0.1); g.arc(0, -0.1, 0.42, Math.PI, 0); g.lineTo(0.42, 0.4); g.closePath(); };
        q.form(c.dark, arch, 0.14, c.cut);
        if (k !== 1) q.clip(arch, () => termite(q, c, -0.04, 0.72, 0.86, { mood: k ? 'open' : 'smile', hands: [[0.36, -0.7], [0.2, -0.36]] }, k % 2 === 1));
      });
    }
    return;
  }

  // The cut
  const wall = (h: number) => mix(left(h), right(h), 1 - open) + Math.sin(h * 9 + wave) * 0.03;
  const roof = high * 0.9;
  const cuts = Array.from({ length: 19 }, (_, i) => 0.02 + (i / 18) * (roof - 0.02));
  const face = (g: Ctx) => {
    for (const [i, h] of cuts.entries()) g.lineTo(wall(h) + (i % 2 ? 0.02 : -0.015), -h);
    for (const h of [...cuts].reverse()) g.lineTo(Math.max(wall(h) + 0.01, right(h) - 0.055), -h);
    g.closePath();
  };
  pen.form(c.cut, face, 0.03);

  const floors: { base: number; from: number; to: number }[] = [];
  const turn = (f: number) => (f % 2 ? 'left' : 'right');
  for (let f = 0; ; f++) {
    const base = 0.07 + f * FLOOR;
    if (base + ROOM > roof - 0.02) break;
    const marks = [0, 0.5, 1].map((t) => base + t * ROOM);
    const from = Math.max(...marks.map(wall)) + 0.27 + (f && turn(f - 1) === 'left' ? 0.1 : 0);
    const to = Math.min(...marks.map(right)) - 0.1 - (f && turn(f - 1) === 'right' ? 0.1 : 0);
    if (to - from < 0.3) break;
    floors.push({ base, from, to });
  }
  // The cool shaft from the cellar to the chimney
  const shaftTop = Math.min(roof - 0.08, floors.length * FLOOR + 0.24);
  const shaft = Array.from({ length: 10 }, (_, i): Dot => { const h = 0.16 + (i / 9) * (shaftTop - 0.16); return [wall(h) + 0.14, -h]; });
  pen.curve(c.dark, 0.205, shaft);
  pen.curve(c.air, 0.165, shaft);
  // One ramp winds through the whole house
  const ramp: Dot[] = [];
  const stops: Dot[] = [];
  floors.forEach(({ base }, f) => {
    const h = base + ROOM + (FLOOR - ROOM) / 2;
    if (h > roof - 0.05) return;
    const ends: Dot[] = [[wall(h) + 0.3, -h + 0.012], [right(h) - 0.13, -h - 0.012]];
    if (turn(f) === 'left') ends.reverse();
    ramp.push(...ends);
    const length = Math.abs(ends[1][0] - ends[0][0]);
    for (let k = 0; k * 0.24 < length - 0.1; k++) stops.push([mix(ends[0][0], ends[1][0], (k * 0.24 + 0.12) / length), -h + 0.04]);
  });
  if (ramp.length) {
    ramp.unshift([ramp[0][0] - 0.12, ramp[0][1] + 0.02]);
    for (const [color, w] of [[c.dark, 0.125], [c.sand, 0.092]] as const) pen.stroke(color, w, (g) => { for (const spot of ramp) g.lineTo(...spot); });
  }
  let count = 0;
  floors.forEach(({ base, from, to }, f) => {
    const n = f ? Math.max(1, Math.round((to - from) / 0.44)) : 1;
    for (let k = 0; k < n; k++) {
      const [a, b] = [mix(from, to, k / n) + (k ? 0.025 : 0), mix(from, to, (k + 1) / n) - (k < n - 1 ? 0.025 : 0)];
      const [x, w] = [(a + b) / 2, b - a];
      const royal = !f && w > 0.75;
      const job = serial * 7 + count++;
      const trace = (g: Ctx) => { g.moveTo(-w / 2 + 0.03, 0); g.lineTo(w / 2 - 0.03, 0); g.quadraticCurveTo(w / 2, 0, w / 2, -0.04); g.lineTo(w / 2, -ROOM * 0.55); g.bezierCurveTo(w / 2, -ROOM * 1.02, w * 0.3, -ROOM, 0, -ROOM); g.bezierCurveTo(-w * 0.3, -ROOM, -w / 2, -ROOM * 1.02, -w / 2, -ROOM * 0.55); g.lineTo(-w / 2, -0.04); g.quadraticCurveTo(-w / 2, 0, -w / 2 + 0.03, 0); g.closePath(); };
      pen.at(x, -base, 1, (q) => {
        const back = c.rooms[wrap(serial + count * 2 + f, c.rooms.length)];
        q.form(back, trace, 0.035, c.dark);
        q.clip(trace, () => {
          q.flat(lerpColor(back, c.dark, 0.35), -w, -0.018, w * 2, 0.05);
          const scale = royal ? ROOM * 0.94 : Math.min(ROOM * 0.94, w / 1.56);
          q.at(0, -0.018, scale, (r) => (royal ? queenHall : ROOMS[wrap(job, ROOMS.length)])(r, c, w / 2 / scale), 0, false, 0.05);
        });
      });
    }
  });
  // Little cells up to the tip
  for (let h = floors.length * FLOOR + 0.2, k = 0; h < roof - 0.12; h += 0.2, k++) {
    const from = wall(h) + (h < shaftTop + 0.12 ? 0.27 : 0.05);
    const to = right(h) - 0.12;
    if (to - from < 0.12) continue;
    const n = Math.max(1, Math.round((to - from) / 0.3));
    for (let i = 0; i < n; i++) pen.at(mix(from, to, (i + 0.5) / n), -h, 0.17, (q) => {
      const w = Math.min(0.72, ((to - from) / n / 0.17) * 0.44);
      const trace = (g: Ctx) => g.ellipse(0, -0.42, w, 0.44, 0, 0, TAU);
      q.form(c.rooms[wrap(serial + k * 2 + i, c.rooms.length)], trace, 0.2, c.dark);
      const kind = wrap(serial + k + i * 2, 4);
      if (kind === 0) mushroom(q, c, 0, -0.06, 0.62, c.rose);
      else if (kind === 1) for (const [ex, ey] of [[-0.18, -0.2], [0.18, -0.2], [0, -0.42]]) q.disc(c.white, ex, ey, 0.17, 0.15);
      else q.clip(trace, () => termite(q, c, -0.04, 0.12, 0.8, { mood: kind === 2 ? 'closed' : 'open', hands: [[0.2, -0.3], [-0.16, -0.3]] }, i % 2 === 1));
    });
  }
  stops.forEach(([x, y], k) => termite(pen, c, x, y, 0.105, k % 3 === 1 ? {} : { load: c.clay, hands: [[0.24, -1.0], [-0.12, -1.0]] }, k % 2 === 1));
  // Down draughts and a parachute
  shaft.slice(1, -1).forEach(([x, y], k) => {
    if (k === 3) {
      pen.form(c.red, (g) => { g.moveTo(x - 0.07, y); g.bezierCurveTo(x - 0.06, y - 0.1, x + 0.06, y - 0.1, x + 0.07, y); g.closePath(); }, 0.015);
      for (const side of [-1, 1]) pen.line(c.dark, 0.01, [x + side * 0.06, y], [x, y + 0.08]);
      termite(pen, c, x, y + 0.2, 0.12, { hands: [[0.14, -1.1], [-0.1, -1.1]] });
    } else if (k !== 4) for (const side of [-0.035, 0.035]) pen.curve(c.white, 0.014, [[x + side, y + 0.06], [x + side + 0.02, y + 0.02], [x + side - 0.02, y - 0.03], [x + side, y - 0.07]]);
  });
}

// ── Guests ─────────

function aardvark(pen: Pen, c: Colors, x: number, y: number, size: number, mirror: boolean) {
  pen.at(x, y, size, (p) => {
    const skin = lerpColor(c.rose, c.wood, 0.35);
    const shade = lerpColor(skin, c.dark, 0.25);
    p.limb(skin, [[-0.18, -0.2], [-0.42, -0.12], [-0.72, -0.03]], [0.13, 0.08, 0.025]);
    for (const at of [-0.12, 0.12]) { p.limb(shade, [[at, -0.24], [at + 0.02, -0.06]], [0.1, 0.075]); p.ball(shade, at + 0.07, -0.035, 0.12, 0.05); }
    p.blob(skin, [[-0.26, -0.2], [-0.25, -0.42], [-0.14, -0.66], [0.04, -0.74], [0.17, -0.6], [0.22, -0.36], [0.16, -0.14], [-0.1, -0.1]]);
    p.blob(c.blue, [[-0.255, -0.36], [-0.14, -0.64], [0.0, -0.68], [0.06, -0.46], [0.04, -0.28], [-0.24, -0.26]]);
    for (const [ex, turn] of [[-0.1, -0.35], [0.03, 0.1]]) { p.ball(skin, ex, -1.06, 0.065, 0.19, turn); p.disc(c.rose, ex + 0.005, -1.05, 0.03, 0.13, turn); }
    p.limb(skin, [[-0.02, -0.8], [0.18, -0.8], [0.4, -0.7], [0.6, -0.6]], [0.15, 0.125, 0.07, 0.055]);
    p.ball(c.rose, 0.63, -0.585, 0.04, 0.055, 0.4);
    p.disc(c.white, 0.1, -0.86, 0.045, 0.05);
    p.disc(c.dark, 0.12, -0.855, 0.027, 0.032);
    p.line(c.dark, 0.022, [0.03, -0.94], [0.12, -0.96]);
    p.curve(c.dark, 0.022, [[0.3, -0.68], [0.36, -0.625], [0.46, -0.6]]);
    p.facet(c.red, [0.02, -0.63], [0.14, -0.7], [0.13, -0.54]);
    p.facet(c.red, [0.02, -0.63], [-0.08, -0.7], [-0.08, -0.55]);
    // The hat comes off when one asks for something
    p.limb(shade, [[-0.02, -0.52], [0.14, -0.4], [0.32, -0.42]], [0.065, 0.055, 0.045]);
    p.ball(c.dark, 0.42, -0.36, 0.17, 0.035, -0.12);
    p.box(c.dark, 0.32, -0.36, 0.2, 0.17, 0.02);
    p.line(c.yellow, 0.035, [0.32, -0.32], [0.52, -0.32]);
  }, 0, mirror);
}

function antelope(pen: Pen, c: Colors, x: number, y: number, size: number, mirror: boolean, leaping: boolean) {
  pen.at(x, y, size, (p) => {
    const fur = lerpColor(c.wood, c.yellow, 0.35);
    const legs: Dot[][] = leaping
      ? [[[-0.32, -0.5], [-0.56, -0.36], [-0.72, -0.2]], [[-0.28, -0.48], [-0.48, -0.26], [-0.62, -0.08]], [[0.3, -0.46], [0.5, -0.34], [0.44, -0.16]], [[0.24, -0.46], [0.42, -0.26], [0.3, -0.12]]]
      : [[[-0.3, -0.46], [-0.36, -0.24], [-0.32, 0]], [[-0.22, -0.44], [-0.24, -0.22], [-0.2, 0]], [[0.2, -0.44], [0.21, -0.22], [0.18, 0]], [[0.3, -0.44], [0.32, -0.22], [0.31, 0]]];
    for (const leg of legs) p.limb(fur, leg, [0.07, 0.035, 0.022], 0.03);
    p.blob(fur, [[-0.44, -0.6], [-0.3, -0.7], [0.1, -0.66], [0.32, -0.74], [0.42, -0.56], [0.28, -0.4], [-0.1, -0.38], [-0.38, -0.42]], 0.03);
    p.curve(c.dark, 0.06, [[-0.34, -0.5], [0, -0.49], [0.28, -0.53]]);
    p.curve(c.white, 0.06, [[-0.3, -0.42], [0, -0.41], [0.24, -0.44]]);
    p.limb(fur, [[0.3, -0.64], [0.44, -0.86], [0.5, -1.0]], [0.12, 0.07, 0.06], 0.03);
    p.limb(fur, [[0.48, -1.02], [0.68, -0.95]], [0.075, 0.04], 0.03);
    p.disc(c.dark, 0.72, -0.95, 0.025);
    p.disc(c.dark, 0.54, -1.03, 0.022);
    p.ball(fur, 0.38, -1.06, 0.09, 0.035, 0.5, 0.03);
    for (const s of [0, 0.08]) p.curve(c.dark, 0.036, [[0.44 + s, -1.07], [0.34 + s, -1.26], [0.46 + s, -1.44]]);
    p.curve(c.dark, 0.035, [[-0.43, -0.6], [-0.52, -0.52], [-0.5, -0.42]]);
  }, 0, mirror);
}

function acacia(pen: Pen, c: Colors, x: number, y: number, size: number, mirror: boolean, birds: boolean) {
  pen.at(x, y, size, (p) => {
    for (const [points, widths] of [[[[0, 0], [0.03, -0.3], [-0.04, -0.55]], [0.075, 0.05, 0.045]], [[[-0.04, -0.52], [-0.24, -0.78], [-0.4, -0.95]], [0.045, 0.03, 0.02]], [[[-0.03, -0.52], [0.16, -0.76], [0.36, -1.02]], [0.045, 0.03, 0.02]]] as const) p.limb(c.wood, points, widths, 0.025);
    for (const [cx, cy, w] of [[-0.34, -0.95, 0.52], [0.36, -1.02, 0.5], [0.0, -1.16, 0.56]]) {
      const points: Dot[] = [[cx - w, cy + 0.02]];
      for (let k = 1; k < 8; k++) points.push([cx - w * Math.cos((k / 8) * Math.PI), cy - 0.2 * Math.sin((k / 8) * Math.PI) ** 0.7 - (k % 2) * 0.035]);
      points.push([cx + w, cy + 0.02], [cx + w * 0.5, cy + 0.07], [cx, cy + 0.04], [cx - w * 0.5, cy + 0.07]);
      p.blob(c.green, points, 0.025);
      for (let k = 0; k < 5; k++) p.disc(c.leaf, cx - w * 0.6 + k * w * 0.3, cy - 0.09 - (k % 2) * 0.05, 0.06, 0.028);
    }
    if (birds) for (const [bx, by, turn] of [[-0.3, -1.33, -1], [0.16, -1.4, 1]]) {
      p.blob(c.white, [[bx - 0.09 * turn, by + 0.02], [bx, by - 0.05], [bx + 0.06 * turn, by - 0.1], [bx + 0.09 * turn, by - 0.03], [bx + 0.02 * turn, by + 0.05]], 0.02);
      p.facet(c.red, [bx + 0.08 * turn, by - 0.09], [bx + 0.18 * turn, by - 0.05], [bx + 0.08 * turn, by - 0.04]);
    }
  }, 0, mirror);
}

function tuft(pen: Pen, color: string, x: number, y: number, size: number, bend: number, seeds?: string) {
  pen.at(x, y, size, (p) => {
    for (let k = -3; k <= 3; k++) {
      const [tx, ty] = [k * 0.16 + bend * 0.2, -0.95 + Math.abs(k) * 0.14 + (k % 2 ? 0.1 : 0)];
      p.form(color, (g) => { g.moveTo(k * 0.05 - 0.045, 0.02); g.quadraticCurveTo(k * 0.07 - 0.02, ty * 0.6, tx, ty); g.quadraticCurveTo(k * 0.07 + 0.05, ty * 0.55, k * 0.05 + 0.045, 0.02); g.closePath(); }, 0);
      if (seeds && k % 2) p.disc(seeds, tx, ty, 0.035, 0.1, k * 0.15 + bend * 0.2);
    }
  });
}

export const termiteTowerCities: PatternGenerator = {
  name: 'termite-tower-cities',
  displayName: 'Termite Tower Cities',
  description:
    'Tall red earth spires in the savanna, cut open: halls, ramps, fungus gardens, nurseries and a cool air shaft, a queen with a very long bed, builders with clay on their heads and an aardvark who takes off the hat and asks politely.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const chambers = getParam(options, paramDefs, 'chambers');
    const savanna = getParam(options, paramDefs, 'savanna');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.3, 82) * getParam(options, paramDefs, 'towerSize');
    const [slideX, slideY, firstJob, wave] = rolls(forkRand(rand), 4);
    const towerAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);
    const grassAt = forkPlaces(rand);

    const clay = near(look, 4, night ? 0.5 : 0.52);
    const c: Colors = {
      clay,
      shade: deep(look, clay, 0.22),
      cut: toned(look, clay, 0.76),
      sand: near(look, 44, 0.86),
      air: near(look, 200, 0.76),
      rooms: single ? [0.12, 0.2, 0.06, 0.26].map((level) => lerpColor(ink, pale, level)) : [near(look, 214, 0.24), near(look, 160, 0.26), near(look, 290, 0.24), near(look, 200, 0.46), near(look, 350, 0.3), near(look, 140, 0.42)],
      body: single ? lerpColor(ink, pale, 0.94) : lerpColor(near(look, 44, 0.86), pale, 0.4),
      head: near(look, 26, 0.58),
      dark: lerpColor(ink, clay, 0.1),
      white: single ? pale : lerpColor(pale, near(look, 44, 0.9), 0.1),
      red: near(look, 6, 0.46),
      yellow: near(look, 46, 0.76),
      green: near(look, 140, night ? 0.34 : 0.38),
      leaf: near(look, 110, night ? 0.5 : 0.56),
      blue: near(look, 214, 0.42),
      rose: near(look, 350, 0.72),
      straw: near(look, 46, 0.8),
      wood: single ? toned(look, look.brights[0], 0.34) : lerpColor(near(look, 24, 0.42), ink, 0.18),
    };
    const fields = (night ? [0.22, 0.28, 0.18] : [0.8, 0.88, 0.72]).map((level, k) => (single ? lerpColor(ink, pale, night ? level - 0.08 : level + 0.1) : night ? near(look, [214, 160, 270][k], level) : lerpColor(near(look, 46, level), pale, [0.35, 0.6, 0.2][k])));

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const pen = new Pen(ctx, look, unit, 0.024);

    const STEP = 2.7;
    const ROW = 2.9;
    const horizon = (x: number, row: number) => -1.0 + Math.sin(x * 0.8 + row * 2 + wave * 9) * 0.12 + Math.sin(x * 1.9 + row * 5) * 0.04;
    const slots = (step: number, margin: number, shift: number, draw: (x: number, k: number) => void) => {
      for (let k = Math.floor((-halfX - margin) / step - 2); (k - 1) * step < halfX + margin; k++) {
        const x = (k + shift) * step;
        if (Math.abs(x) < halfX + margin) draw(x, k);
      }
    };
    for (let row = Math.floor(-halfY / ROW) - 2; ; row++) {
      const foot = (row + slideY * 0.5 + 0.15) * ROW;
      if (foot - 3.2 > halfY) break;
      if (foot + ROW < -halfY - 0.4) continue;
      const field = fields[wrap(row, 3)];
      const blade = single ? lerpColor(field, night ? pale : ink, 0.3) : lerpColor(field, near(look, 100, 0.4), night ? 0.7 : 0.42);
      pen.form(field, (g) => { const reach = Math.ceil(halfX * 3) + 2; for (let i = -reach; i <= reach; i++) g.lineTo(i / 3, foot + horizon(i / 3, row)); g.lineTo(halfX + 1, foot + ROW + 0.5); g.lineTo(-halfX - 1, foot + ROW + 0.5); g.closePath(); }, 0.03);
      const shift = slideX + (wrap(row, 2) ? 0.5 : 0);
      // Far away: trees and antelopes
      slots(STEP, 1.2, shift + 0.5, (x, k) => {
        const own = rolls(guestAt(row, k), 8);
        const at = x + (own[0] - 0.5) * 0.24;
        if (own[1] < 0.35 + savanna * 0.65) acacia(pen, c, at, foot + horizon(at, row) + 0.05, 1.02 + own[2] * 0.12, own[3] < 0.5, own[4] < 0.6);
        for (let i = 0; i < 2; i++) if (own[5 + i] < savanna * 0.95) { const x2 = at + (i ? 0.5 : -0.42); antelope(pen, c, x2, foot + horizon(x2, row) + 0.16 + i * 0.05, 0.4, own[7] < 0.5, (i + k + row) % 2 === 0); }
      });
      slots(0.55, 0.4, shift, (x, k) => {
        const own = rolls(grassAt(row, k), 5);
        if (own[0] < 0.35 + savanna * 0.5) tuft(pen, blade, x + own[1] * 0.4, foot - 0.62 + own[2] * 0.5, 0.17 + own[3] * 0.1, own[4] - 0.5);
        if (own[4] < 0.35 + savanna * 0.5) tuft(pen, blade, x + own[2] * 0.4, foot + 0.3 + own[1] * 1.3, 0.17 + own[0] * 0.1, own[3] - 0.5);
      });
      slots(STEP, 1.8, shift, (x, k) => {
        const own = rolls(towerAt(row, k), 8);
        const serial = wrap(k * 2 + row * 3 + Math.floor(firstJob * 15), 30);
        const closed = wrap(k + row * 2, 3) === 0 && own[0] > chambers;
        const mirror = own[1] < 0.5;
        pen.disc(withAlpha(ink, 0.2), x + 0.1, foot + 0.03, 1.25, 0.1);
        pen.at(x + (own[2] - 0.5) * 0.16, foot, 1, (p) => {
          const plan: Tower = {
            high: 2.28 + own[3] * 0.4, wide: 0.86 + own[4] * 0.08, lean: own[5] - 0.5, wave: own[6] * 6, serial,
            open: closed ? 0 : 0.42 + chambers * 0.42,
            spires: [[0.7, 0.62 + own[6] * 0.12, 0.24], [-0.7, 0.68 + own[7] * 0.14, 0.26], [-1.02, 0.34 + own[0] * 0.12, 0.18], [1.0, 0.26 + own[7] * 0.12, 0.17]],
          };
          tower(p, c, plan);
          // Somebody is always building on top
          const top = -plan.high;
          const lean = plan.lean * plan.high * 0.16 + Math.sin(plan.high * 2.3 + plan.wave) * 0.05;
          termite(p, c, lean - 0.17, top + 0.2, 0.2, { load: c.clay, hands: [[0.24, -1.0], [-0.12, -1.0]] });
          termite(p, c, lean + 0.16, top + 0.17, 0.2, { hands: [[0.4, -0.76], [0.3, -0.5]] }, true);
          // The guard at the door
          p.at(-0.52, 0.03, 1, (q) => {
            q.form(c.dark, (g) => { g.moveTo(-0.13, 0); g.lineTo(-0.13, -0.2); g.arc(0, -0.2, 0.13, Math.PI, 0); g.lineTo(0.13, 0); g.closePath(); }, 0.05, c.cut);
            termite(q, c, -0.06, 0.03, 0.3, { soldier: true, hands: [[0.5, -0.5], [0.3, -0.3]] }, true);
          });
        }, 0, mirror);
      });
      // Who would like to come in
      slots(STEP, 0.8, shift + 0.5, (x, k) => {
        const own = rolls(guestAt(row + 300, k), 4);
        if (own[0] < 0.25 + savanna * 0.5) aardvark(pen, c, x + (own[1] - 0.5) * 0.12, foot + 0.12, 0.62, own[2] < 0.5);
      });
      slots(0.3, 0.3, shift, (x, k) => {
        const own = rolls(grassAt(row + 300, k), 5);
        tuft(pen, own[3] < 0.5 ? c.green : blade, x + own[1] * 0.2, foot + 0.2 + own[2] * 0.14, 0.2 + own[0] * 0.14, own[4] - 0.5, own[0] < 0.5 ? c.straw : undefined);
      });
    }
    ctx.restore();
  },
};
