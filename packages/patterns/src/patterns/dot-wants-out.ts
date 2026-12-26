import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dotSize', label: 'Dot Size', min: 0.24, max: 0.42, step: 0.02, defaultValue: 0.34 },
  { type: 'slider', key: 'escape', label: 'Escape', min: 0.1, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'unrest', label: 'Unrest', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37'] : tones([0.98, 0.72, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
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
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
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
  ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string, more: number) => {
      ctx.fillStyle = fill;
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
    if (rim > 0) paint(deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
    paint(color, 0);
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
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
}
const heartPath = (r: number) => (c: Ctx) => {
  c.moveTo(0, r);
  c.bezierCurveTo(-r * 1.9, -r * 0.2, -r * 0.9, -r * 1.5, 0, -r * 0.45);
  c.bezierCurveTo(r * 0.9, -r * 1.5, r * 1.9, -r * 0.2, 0, r);
};

// ── Stories. A cell of the grid is one unit; the first dot of a story sits on the origin. ─────────

interface Trouble {
  /** Radius of the dots, and how far this one goes, 0 to 1 */
  r: number;
  go: number;
  /** The calm tone, and tones of those who move */
  calm: string;
  hot: readonly string[];
  line: string;
  ground: string;
}
interface Story {
  /** Dots of the grid that have left their place */
  gone: readonly Dot[];
  draw: (pen: Pen, trouble: Trouble) => void;
}

type Feeling = 'glad' | 'bold' | 'gasp' | 'shut' | 'sour';

function eyes(pen: Pen, body: string, { line, ground }: Trouble, x: number, y: number, r: number, feeling: Feeling = 'glad', look = 0) {
  if (pen.pixel * r < 4) return;
  const tone = distinct(body, [ground, line], 110);
  const g = look * r * 0.24;
  for (const s of [-1, 1]) {
    if (feeling === 'shut') pen.arc(tone, r * 0.13, x + s * r * 0.36 + g, y - r * 0.08, r * 0.17, 0.1, Math.PI - 0.1);
    else pen.disc(tone, x + s * r * 0.34 + g, y - r * 0.14, r * 0.12, r * 0.19);
  }
  if (feeling === 'gasp') pen.disc(tone, x + g, y + r * 0.38, r * 0.15, r * 0.2);
  else if (feeling === 'sour') pen.arc(tone, r * 0.12, x + g, y + r * 0.6, r * 0.28, Math.PI * 1.2, Math.PI * 1.8);
  else if (feeling === 'bold') pen.form(tone, (c) => {
    c.moveTo(x + g - r * 0.36, y + r * 0.2);
    c.quadraticCurveTo(x + g, y + r * 0.86, x + g + r * 0.36, y + r * 0.2);
    c.closePath();
  }, 0);
  else pen.arc(tone, r * 0.12, x + g, y + r * 0.14, r * 0.3, 0.15 * Math.PI, 0.85 * Math.PI);
}

/** The empty place somebody has left behind */
const hole = (pen: Pen, { calm, r, ground }: Trouble, x = 0, y = 0) => {
  pen.disc(lerpColor(ground, calm, 0.16), x, y, r);
  for (let k = 0; k < 8; k++) pen.arc(calm, 0.035, x, y, r, (k / 8) * TAU, (k / 8) * TAU + 0.42);
};

/** A dot with thin legs, standing on y = 0, on its way to the right */
function walker(pen: Pen, trouble: Trouble, body: string, x: number, y: number, r: number, feeling: Feeling, step = 1, load = 0) {
  const { line, hot } = trouble;
  const hip = y - r * 1.05;
  for (const s of [-1, 1]) {
    const foot: Dot = [x + s * r * 0.72 * step + (step ? r * 0.1 : s * r * 0.3), y - (s < 0 && step ? r * 0.14 : 0)];
    pen.line(line, 0.05, [x + s * r * 0.26, hip], [x + s * r * (0.4 + step * 0.2), y - r * 0.5], foot);
    pen.line(line, 0.07, foot, [foot[0] + r * 0.32, foot[1]]);
  }
  pen.disc(body, x, hip - r * 0.72, r);
  eyes(pen, body, trouble, x, hip - r * 0.72, r, feeling, step ? 0.8 : 0);
  if (load) {
    const [cx, cy] = [x - r * 1.36, y - r * 0.92];
    const bag = hot[wrap(load, hot.length)];
    pen.line(line, 0.05, [x - r * 0.7, hip - r * 0.4], [cx, cy]);
    if (load % 3 === 0) {
      pen.line(line, 0.045, [x - r * 0.4, hip - r * 0.6], [x - r * 1.9, hip - r * 1.7]);
      pen.disc(bag, x - r * 1.9, hip - r * 1.5, r * 0.5);
      pen.poly(bag, [[x - r * 2.2, hip - r * 2.1], [x - r * 1.9, hip - r * 1.8], [x - r * 1.6, hip - r * 2.1]], 0);
    } else {
      pen.arc(line, 0.045, cx, cy, r * 0.22, Math.PI, TAU);
      pen.flat(bag, cx - r * 0.5, cy, r, r * 0.72, 0.03);
      pen.line(line, 0.04, [cx - r * 0.22, cy + 0.02], [cx - r * 0.22, cy + r * 0.7]);
      pen.line(line, 0.04, [cx + r * 0.22, cy + 0.02], [cx + r * 0.22, cy + r * 0.7]);
    }
  }
}

const STORIES: readonly Story[] = [
  { // It stretches until the next ones have to move
    gone: [[0, 0], [1, 0], [2, 0]],
    draw: (pen, t) => {
      const end = 0.4 + t.go * 0.95;
      pen.limb(t.hot[0], [[0, 0], [end * 0.5, 0.03], [end, 0]], [t.r, t.r * (1 - t.go * 0.34), t.r], 0);
      eyes(pen, t.hot[0], t, end, 0, t.r, 'shut', 0.5);
      const push = Math.max(1, end + t.r * 1.75);
      pen.ball(t.calm, push, 0, t.r * 0.74, t.r * 1.22, 0, 0);
      eyes(pen, t.calm, t, push, 0, t.r * 0.8, 'gasp');
      pen.disc(t.calm, Math.max(2, push + t.r * 1.6), 0, t.r * 0.92, t.r * 1.06);
    },
  },
  { // It rolls through the row
    gone: [[0, 0], [1, 0], [2, 0], [3, 0]],
    draw: (pen, t) => {
      hole(pen, t);
      const at = 0.9 + t.go * 1.5;
      for (const [k, y] of [[0, -0.2], [1, 0.02], [2, 0.22]]) pen.line(t.hot[1 % t.hot.length], 0.05, [at - t.r * 1.4 - 0.62 + k * 0.1, y], [at - t.r * 1.4 - k * 0.05, y]);
      pen.disc(t.calm, 1, -0.44 * t.go - 0.06, t.r);
      eyes(pen, t.calm, t, 1, -0.44 * t.go - 0.06, t.r, 'gasp', 1);
      const next = Math.max(2, at + t.r * 2.12);
      pen.disc(t.calm, next, 0, t.r);
      eyes(pen, t.calm, t, next, 0, t.r, 'sour', -0.6);
      pen.at(at, 0, 1, (p) => {
        p.disc(t.hot[1 % t.hot.length], 0, 0, t.r * 1.08);
        eyes(p, t.hot[1 % t.hot.length], t, 0, 0, t.r, 'bold');
      }, 0.5);
      pen.disc(t.calm, Math.max(3, next + t.r * 2.04), 0, t.r);
    },
  },
  { // It has borrowed two lines as legs
    gone: [[0, 0], [0, -1]],
    draw: (pen, t) => {
      hole(pen, t);
      walker(pen, t, t.hot[2 % t.hot.length], 0.5 * t.go + 0.02, -0.5 + t.r * 0.1, t.r, 'bold');
    },
  },
  { // It tries on a square
    gone: [[0, 0], [1, 0]],
    draw: (pen, t) => {
      const s = t.r * (1.02 + t.go * 0.14);
      pen.at(0, 0, 1, (p) => {
        p.flat(t.hot[3 % t.hot.length], -s, -s, s * 2, s * 2, t.r * (0.9 - t.go * 0.86));
        eyes(p, t.hot[3 % t.hot.length], t, 0, 0, t.r, 'glad', 0.8);
      }, -0.12 * t.go);
      // A mirror
      pen.line(t.line, 0.05, [1 - t.r * 0.9, 0.44], [1, -0.1], [1 + t.r * 0.9, 0.44]);
      pen.ball(lerpColor(t.ground, t.calm, 0.24), 1, -0.06, t.r * 0.96, t.r * 1.22, 0, 0);
      pen.stroke(t.line, 0.06, (c) => c.ellipse(1, -0.06, t.r * 0.96, t.r * 1.22, 0, 0, TAU));
      pen.flat(t.hot[3 % t.hot.length], 1 - t.r * 0.45, -0.06 - t.r * 0.45, t.r * 0.9, t.r * 0.9, 0.02);
    },
  },
  { // A small unrest
    gone: [[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1]],
    draw: (pen, t) => {
      for (const [k, [x, y]] of ([[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1]] as const).entries()) {
        const [dx, dy] = [Math.sin(k * 2.4) * 0.2 * t.go, Math.cos(k * 1.9) * 0.2 * t.go - 0.04];
        const body = k % 2 ? t.hot[k % t.hot.length] : t.calm;
        for (const s of [-1, 1]) if (k !== 1 && k !== 3) pen.line(t.line, 0.05, [x + dx + s * t.r * 0.8, y + dy - t.r * 0.3], [x + dx + s * t.r * 1.3, y + dy - t.r * 1.2]);
        if (k === 1 || k === 3) {
          // A sign that shows a square
          pen.line(t.line, 0.055, [x + dx + t.r * 0.7, y + dy], [x + dx + t.r * 0.9, y + dy - 0.86]);
          pen.at(x + dx + t.r * 0.9, y + dy - 0.9, 1, (p) => {
            p.flat(t.line, -0.29, -0.22, 0.58, 0.44, 0.02);
            p.flat(t.ground, -0.245, -0.175, 0.49, 0.35, 0.01);
            if (k === 1) p.flat(t.hot[0], -0.1, -0.1, 0.2, 0.2);
            else p.poly(t.hot[1 % t.hot.length], [[-0.13, 0.11], [0, -0.13], [0.13, 0.11]], 0);
          }, 0.1);
        }
        pen.disc(body, x + dx, y + dy, t.r);
        eyes(pen, body, t, x + dx, y + dy, t.r, k % 3 ? 'gasp' : 'bold', Math.sin(k));
      }
    },
  },
  { // The first ones follow with luggage
    gone: [[0, 0], [1, 0], [2, 0], [3, 0]],
    draw: (pen, t) => {
      for (const k of [0, 1, 2, 3]) {
        const x = k + 0.24 * t.go + (k % 2) * 0.06;
        walker(pen, t, k === 3 ? t.hot[0] : k === 1 ? t.hot[2 % t.hot.length] : t.calm, x, 0.44, t.r * (k === 2 ? 0.72 : 0.94), k === 2 ? 'gasp' : 'glad', 1, k + 1);
      }
    },
  },
  { // It jumps, and the row below is the net
    gone: [[0, 0], [0, 1], [1, 1], [-1, 1], [0, -1]],
    draw: (pen, t) => {
      const high = 0.2 + t.go * 0.42;
      for (const s of [-1, 0, 1]) pen.disc(t.calm, s, 1 + (s ? 0.02 : t.r * 0.32), t.r * (s ? 1 : 1.14), t.r * (s ? 1 : 0.64));
      eyes(pen, t.calm, t, 0, 1 + t.r * 0.32, t.r * 0.72, 'shut');
      for (const s of [-1, 1]) pen.curve(t.hot[1 % t.hot.length], 0.045, [[s * 0.2, 0.66], [s * 0.26, 0.4 - high * 0.3], [s * 0.2, 0.2 - high * 0.4]]);
      pen.ball(t.hot[1 % t.hot.length], 0, -high * 0.62, t.r * 0.9, t.r * 1.12, 0, 0);
      eyes(pen, t.hot[1 % t.hot.length], t, 0, -high * 0.62, t.r, 'bold');
      for (const s of [-1, 1]) pen.line(t.line, 0.05, [s * t.r * 0.78, -high * 0.62], [s * t.r * 1.36, -high * 0.62 - t.r * 0.9]);
    },
  },
  { // It hides behind the neighbour
    gone: [[0, 0], [1, 0]],
    draw: (pen, t) => {
      hole(pen, t);
      const out = t.r * (0.9 + t.go * 0.5);
      pen.disc(t.hot[2 % t.hot.length], 1 - out, -t.r * 0.42, t.r * 0.94);
      eyes(pen, t.hot[2 % t.hot.length], t, 1 - out - t.r * 0.24, -t.r * 0.42, t.r * 0.8, 'glad', -0.6);
      pen.disc(t.ground, 1, 0, t.r + 0.05);
      pen.disc(t.calm, 1, 0, t.r);
      eyes(pen, t.calm, t, 1, 0, t.r, 'sour', -0.4);
    },
  },
  { // It climbs on top of another one
    gone: [[0, 0], [0, 1]],
    draw: (pen, t) => {
      pen.disc(t.calm, 0, 1.04, t.r * 1.05, t.r * 0.95);
      eyes(pen, t.calm, t, 0, 1.04, t.r, 'sour');
      const y = 1.04 - t.r * 1.9;
      pen.disc(t.hot[0], 0.03, y, t.r);
      eyes(pen, t.hot[0], t, 0.03, y, t.r, 'bold', 0.5);
      // With a telescope, or a flag when it goes far
      pen.line(t.line, 0.05, [t.r * 0.8, y], [t.r * 1.3, y - t.r * 0.7], [t.r * 1.36, y - t.r * (1.4 + t.go * 1.2)]);
      pen.poly(t.hot[3 % t.hot.length], [[t.r * 1.36, y - t.r * (1.4 + t.go * 1.2)], [t.r * 1.36 + 0.36, y - t.r * (1.1 + t.go * 1.2)], [t.r * 1.36, y - t.r * (0.8 + t.go * 1.2)]], 0);
    },
  },
  { // It has found a balloon and leaves
    gone: [[0, 0], [0, 1], [0, -1]],
    draw: (pen, t) => {
      hole(pen, t, 0, 1);
      const y = 0.62 - t.go * 0.36;
      pen.curve(t.line, 0.04, [[0.06, y - t.r], [0.02, y - 0.5], [0.1, y - 0.72]]);
      pen.ball(t.hot[1 % t.hot.length], 0.1, y - 0.74 - t.r * 1.2, t.r * 1.06, t.r * 1.24, 0, 0);
      pen.arc(lerpColor(t.hot[1 % t.hot.length], t.ground, 0.6), 0.05, 0.1, y - 0.74 - t.r * 1.3, t.r * 0.7, 3.4, 4.3);
      pen.disc(t.hot[3 % t.hot.length], 0.05, y, t.r * 0.84);
      eyes(pen, t.hot[3 % t.hot.length], t, 0.05, y, t.r * 0.84, 'glad');
      for (const s of [-1, 1]) pen.line(t.line, 0.05, [0.05 + s * 0.09, y + t.r * 0.8], [0.05 + s * 0.13 + 0.05, y + t.r * 1.5]);
    },
  },
  { // Two have found each other
    gone: [[0, 0], [1, 0]],
    draw: (pen, t) => {
      const near = 0.5 - t.r * (1.5 - t.go * 0.52);
      const [a, b] = [near * t.go, 1 - near * t.go];
      pen.at(a, 0, 1, (p) => {
        p.disc(t.hot[0], 0, 0, t.r);
        eyes(p, t.hot[0], t, 0, 0, t.r, 'shut', 0.8);
      }, 0.14);
      pen.at(b, 0, 1, (p) => {
        p.disc(t.hot[2 % t.hot.length], 0, 0, t.r);
        eyes(p, t.hot[2 % t.hot.length], t, 0, 0, t.r, 'shut', -0.8);
      }, -0.14);
      pen.at(0.5, -t.r - 0.14, 1, (p) => p.form(t.hot[0], heartPath(0.13), 0));
    },
  },
  { // It has lain down in the sun
    gone: [[0, 0], [1, 0]],
    draw: (pen, t) => {
      const hue = t.hot[3 % t.hot.length];
      pen.line(t.line, 0.06, [-0.3, 0.3], [0.9, 0.3]);
      pen.ball(hue, 0.12, 0.3 - t.r * 0.74, t.r * (1.1 + t.go * 0.3), t.r * 0.72, 0, 0);
      eyes(pen, hue, t, 0, 0.3 - t.r * 0.74, t.r * 0.86, 'shut');
      pen.line(t.line, 0.055, [0.94, 0.3], [0.86, -0.72]);
      pen.form(t.hot[0], (c) => {
        c.moveTo(0.86 - 0.62, -0.5);
        c.quadraticCurveTo(0.76, -1.1, 1.38, -0.62);
        c.closePath();
      }, 0);
      pen.poly(t.ground, [[0.62, -0.53], [0.84, -0.83], [1.0, -0.58]], 0);
    },
  },
];

// scheme-mode: semantic — bg as ground, one calm tone for the grid, brights for those who leave
export const dotWantsOut: PatternGenerator = {
  name: 'dot-wants-out',
  displayName: 'Dot Wants Out',
  description:
    'A strict grid of equal dots in which one has had enough: it stretches, rolls through the row, borrows two lines as legs, tries on a square and starts a small unrest, until the first ones follow with luggage.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dotSize = getParam(options, paramDefs, 'dotSize');
    const escape = getParam(options, paramDefs, 'escape');
    const unrest = getParam(options, paramDefs, 'unrest');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.11, 16);
    const [slideX, slideY, firstStory, firstHue, strideRoll, calmRoll] = rolls(forkRand(rand), 6);
    const blockAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.03);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    // The grid keeps its middle in the middle of the picture
    const [offX, offY] = [slideX < 0.5 ? 0 : 0.5, slideY < 0.5 ? 0 : 0.5];
    const line = night ? pale : ink;
    const colors = single ? [0.3, 0.5, 0.72].map((level) => toned(look, look.brights[0], night ? 1 - level * 0.6 : level)) : look.brights;
    const calm = single ? lerpColor(bg, line, 0.6) : night ? lerpColor(bg, pale, 0.3 + calmRoll * 0.1) : lerpColor(ink, colors[Math.floor(calmRoll * colors.length)], 0.3);
    const readable = colors.filter((color) => contrastRatio(color, bg) > 1.5);
    const stride = pick([1, 5, 7], strideRoll);
    const [wide, high] = [5, 3];

    // Which dots have left the grid
    const gone = new Set<string>();
    const troubles: { x: number; y: number; story: Story; trouble: Trouble; flip: boolean }[] = [];
    for (let row = Math.floor(-halfY / high) - 1; row * high < halfY + high; row++) for (let col = Math.floor(-halfX / wide) - 2; col * wide < halfX + wide; col++) {
      const [there, dx, mirror, far, tint] = rolls(blockAt(row, col), 5);
      if (there > unrest * 0.94) continue;
      const story = STORIES[wrap((col + row * 5) * stride + Math.floor(firstStory * STORIES.length), STORIES.length)];
      const flip = mirror < 0.5;
      const x = col * wide + wrap(row, 2) * 2 + 1 + Math.floor(dx * 2) + (flip ? 2 : 0);
      const y = row * high;
      for (const [gx, gy] of story.gone) gone.add(`${x + gx * (flip ? -1 : 1)},${y + gy}`);
      const first = Math.floor(tint * 3 + firstHue * 7);
      const pool = readable.length ? readable : [line];
      const hot = [0, 1, 2, 3].map((k) => distinct(calm, [pool[wrap(first + k, pool.length)], ...pool, line], 70));
      troubles.push({ x, y, story, flip, trouble: { r: dotSize, go: escape * (0.8 + far * 0.2), calm, hot, line, ground: bg } });
    }

    ctx.fillStyle = calm;
    ctx.beginPath();
    for (let j = Math.floor(-halfY - offY) - 1; j + offY < halfY + 1; j++) for (let i = Math.floor(-halfX - offX) - 1; i + offX < halfX + 1; i++) {
      if (gone.has(`${i},${j}`)) continue;
      ctx.moveTo(i + offX + dotSize, j + offY);
      ctx.arc(i + offX, j + offY, dotSize, 0, TAU);
    }
    ctx.fill();
    for (const { x, y, story, trouble, flip } of troubles) {
      if (Math.abs(x + offX) > halfX + 4.5 || Math.abs(y + offY) > halfY + 2.5) continue;
      pen.at(x + offX, y + offY, 1, (p) => story.draw(p, trouble), 0, flip);
    }
    ctx.restore();
  },
};
