import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cartonSize', label: 'Carton Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'voices', label: 'Voices', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'shells', label: 'Shells', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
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
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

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

// ── Animals ─────────

interface Tones {
  ground: string;
  weave: string;
  gold: string;
  line: string;
  chocolate: string;
  shells: readonly string[];
  cloths: readonly string[];
}

// ── Eggs. The middle of the egg is 0, it is one high to each side. ─────────

type Voice = 'high' | 'open' | 'low' | 'hum' | 'shut' | 'calm' | 'wrong' | 'late' | 'proud' | 'shy';
const VOICES: readonly Voice[] = ['open', 'high', 'low', 'hum', 'shut', 'wrong', 'proud', 'shy', 'open', 'late'];
type Topping = 'none' | 'cap' | 'beanie' | 'bow' | 'beret' | 'ears' | 'curls' | 'glasses' | 'moustache' | 'flower' | 'crown' | 'scarf';
const TOPPINGS: readonly Topping[] = ['none', 'beanie', 'glasses', 'bow', 'moustache', 'beret', 'flower', 'curls', 'cap', 'crown', 'scarf', 'ears'];

const eggTrace = (c: Ctx) => {
  c.moveTo(0, -1);
  c.bezierCurveTo(0.44, -1, 0.76, -0.28, 0.76, 0.22);
  c.bezierCurveTo(0.76, 0.7, 0.42, 0.98, 0, 0.98);
  c.bezierCurveTo(-0.42, 0.98, -0.76, 0.7, -0.76, 0.22);
  c.bezierCurveTo(-0.76, -0.28, -0.44, -1, 0, -1);
};

function voiceFace(pen: Pen, shell: string, voice: Voice, rouge: string) {
  const { look } = pen;
  const dark = distinct(shell, [look.ink, look.pale], 100);
  const eye = (s: number, how: 'dot' | 'up' | 'down' | 'wide' | 'line') => {
    const x = s * 0.27;
    if (how === 'dot') pen.disc(dark, x, -0.12, 0.066, 0.085);
    else if (how === 'up') pen.arc(dark, 0.062, x, -0.06, 0.11, Math.PI, TAU);
    else if (how === 'down') pen.arc(dark, 0.062, x, -0.16, 0.11, 0, Math.PI);
    else if (how === 'line') pen.line(dark, 0.062, [x - 0.1, -0.12], [x + 0.1, -0.12]);
    else {
      pen.ball(look.pale, x, -0.14, 0.13, 0.15, 0, 0.04);
      pen.disc(look.ink, x + 0.02, -0.17, 0.06, 0.07);
    }
  };
  const brow = (s: number, inner: number, outer: number) => pen.line(dark, 0.055, [s * 0.15, inner], [s * 0.4, outer]);
  const mouth = (y: number, rx: number, ry: number, tongue = true) => {
    pen.disc(look.ink, 0, y, rx, ry);
    if (tongue) pen.clip((c) => c.ellipse(0, y, rx, ry, 0, 0, TAU), () => pen.disc(rouge, 0, y + ry * 0.75, rx * 0.8, ry * 0.5));
  };
  for (const s of [-1, 1]) pen.disc(lerpColor(rouge, shell, 0.4), s * 0.47, 0.12, 0.12, 0.085);
  const both = (how: Parameters<typeof eye>[1]) => [-1, 1].forEach((s) => eye(s, how));
  if (voice === 'high') {
    both('up');
    [-1, 1].forEach((s) => brow(s, -0.4, -0.34));
    mouth(0.3, 0.2, 0.28);
  } else if (voice === 'open') {
    both('dot');
    mouth(0.24, 0.17, 0.17);
  } else if (voice === 'low') {
    both('line');
    [-1, 1].forEach((s) => brow(s, -0.28, -0.34));
    mouth(0.27, 0.26, 0.1, false);
  } else if (voice === 'hum') {
    both('down');
    pen.curve(dark, 0.06, [[-0.18, 0.22], [-0.06, 0.18], [0.06, 0.24], [0.18, 0.19]]);
  } else if (voice === 'shut') {
    both('down');
    mouth(0.23, 0.12, 0.14);
  } else if (voice === 'calm') {
    both('down');
    pen.arc(dark, 0.06, 0, 0.12, 0.16, 0.4, Math.PI - 0.4);
  } else if (voice === 'wrong') {
    both('wide');
    brow(-1, -0.4, -0.36);
    brow(1, -0.44, -0.5);
    pen.at(0.08, 0.26, 1, (p) => {
      p.disc(look.ink, 0, 0, 0.18, 0.1);
      p.disc(rouge, 0.03, 0.04, 0.1, 0.045);
    }, -0.4);
  } else if (voice === 'late') {
    both('wide');
    [-1, 1].forEach((s) => brow(s, -0.42, -0.38));
    pen.disc(look.ink, 0, 0.24, 0.07, 0.08);
  } else if (voice === 'proud') {
    both('up');
    pen.form(look.ink, (c) => {
      c.arc(0, 0.13, 0.25, 0, Math.PI);
      c.closePath();
    }, 0);
    pen.flat(look.pale, -0.2, 0.13, 0.4, 0.07);
  } else {
    eye(-1, 'dot');
    eye(1, 'dot');
    pen.disc(look.ink, 0.0, 0.22, 0.09, 0.07);
  }
}

function shellPrint(pen: Pen, color: string, what: number) {
  if (what === 0) for (const [x, y, r] of [[-0.44, -0.4, 0.06], [-0.3, 0.52, 0.07], [0.5, -0.26, 0.05], [0.42, 0.56, 0.06], [0.16, -0.72, 0.05], [-0.6, 0.3, 0.05], [0.06, 0.66, 0.045], [-0.12, -0.6, 0.04], [0.64, 0.3, 0.05]]) pen.disc(color, x, y, r, r * 0.8);
  else if (what === 1) for (const y of [-0.62, 0.5]) pen.line(color, 0.11, ...Array.from({ length: 11 }, (_, i): Dot => [-0.9 + i * 0.18, y + (i % 2) * 0.13]));
  else if (what === 2) for (const y of [-0.66, 0.52, 0.76]) pen.flat(color, -1, y, 2, 0.11);
  else if (what === 3) for (const [x, y] of [[-0.5, 0.52], [-0.17, 0.58], [0.17, 0.58], [0.5, 0.52], [-0.2, -0.62], [0.2, -0.62], [0, -0.8]]) pen.disc(color, x, y, 0.09);
  else for (let i = -3; i < 4; i++) pen.arc(color, 0.07, i * 0.25, 0.46, 0.125, 0, Math.PI);
}

function topping(pen: Pen, what: Topping, color: string, shell: string, tones: Tones) {
  const { look } = pen;
  const pale = look.pale;
  if (what === 'beanie') {
    pen.form(color, (c) => {
      c.moveTo(-0.5, -0.52);
      c.bezierCurveTo(-0.46, -1.24, 0.46, -1.24, 0.5, -0.52);
      c.closePath();
    });
    pen.box(light(look, color, 0.4), -0.56, -0.62, 1.12, 0.2, 0.09);
    pen.ball(pale, 0, -1.14, 0.15);
  } else if (what === 'cap') {
    pen.form(color, (c) => {
      c.moveTo(-0.5, -0.52);
      c.bezierCurveTo(-0.46, -1.16, 0.46, -1.16, 0.5, -0.52);
      c.closePath();
    });
    pen.poly(deep(look, color, 0.3), [[-0.1, -0.58], [0.5, -0.58], [0.86, -0.46], [0.1, -0.46]]);
  } else if (what === 'beret') {
    pen.blob(color, [[-0.56, -0.62], [-0.6, -0.86], [0, -1.08], [0.66, -0.92], [0.62, -0.7], [0.1, -0.62]]);
    pen.line(deep(look, color, 0.4), 0.07, [0.02, -1.04], [0.06, -1.18]);
  } else if (what === 'bow') {
    for (const s of [-1, 1]) pen.poly(color, [[0, -0.84], [s * 0.36, -1.04], [s * 0.36, -0.68]]);
    pen.ball(color, 0, -0.85, 0.09);
  } else if (what === 'ears') for (const s of [-1, 1]) {
    pen.at(s * 0.26, -0.84, 1, (p) => {
      p.ball(shell, 0, -0.22, 0.12, 0.34);
      p.disc(lerpColor(near(look, 350, 0.7), shell, 0.2), 0, -0.2, 0.055, 0.22);
    }, s * 0.24);
  } else if (what === 'curls') for (const [x, y] of [[-0.42, -0.62], [-0.24, -0.84], [0, -0.94], [0.24, -0.84], [0.42, -0.62]]) pen.ball(color, x, y, 0.17);
  else if (what === 'glasses') {
    for (const s of [-1, 1]) pen.arc(color, 0.07, s * 0.27, -0.13, 0.2, 0, TAU);
    pen.line(color, 0.07, [-0.07, -0.14], [0.07, -0.14]);
  } else if (what === 'moustache') for (const s of [-1, 1]) pen.limb(color, [[0, 0.08], [s * 0.2, 0.07], [s * 0.42, -0.02]], [0.06, 0.09, 0.02]);
  else if (what === 'flower') {
    for (let i = 0; i < 5; i++) pen.ball(color, ...polar(0.13, (i * TAU) / 5, 0.36, -0.74), 0.1);
    pen.disc(tones.gold, 0.36, -0.74, 0.09);
  } else if (what === 'crown') pen.poly(tones.gold, [[-0.38, -0.7], [-0.44, -1.14], [-0.18, -0.94], [0, -1.24], [0.18, -0.94], [0.44, -1.14], [0.38, -0.7]]);
}

interface Singer {
  shell: string;
  print: number;
  voice: Voice;
  top: Topping;
  color: string;
  what: 'egg' | 'hatching' | 'boiled' | 'chocolate';
}

function drawSinger(pen: Pen, tones: Tones, singer: Singer) {
  const { look } = pen;
  const { shell, print, voice, top, color, what } = singer;
  const rouge = near(look, 355, 0.6);
  if (what === 'hatching') {
    // At the high note it could wait no longer
    const chick = near(look, 50, 0.82);
    pen.ball(chick, 0, -0.34, 0.52, 0.5);
    for (const x of [-0.12, 0.02, 0.14]) pen.line(deep(look, chick, 0.3), 0.06, [0, -0.8], [x * 1.4, -1.02]);
    for (const s of [-1, 1]) {
      pen.disc(look.ink, s * 0.2, -0.44, 0.07, 0.09);
      pen.limb(chick, [[s * 0.44, -0.12], [s * 0.72, -0.38]], [0.13, 0.07]);
    }
    pen.poly(near(look, 28, 0.64), [[-0.13, -0.32], [0, -0.46], [0.13, -0.32], [0, -0.06]]);
    pen.disc(look.ink, 0, -0.27, 0.06, 0.07);
    const crack: readonly Dot[] = [[-0.86, 0.06], [-0.5, -0.14], [-0.28, 0.08], [0, -0.1], [0.26, 0.1], [0.52, -0.12], [0.86, 0.08]];
    pen.form(shell, (c) => {
      crack.forEach(([x, y]) => c.lineTo(x * 0.88, y));
      c.bezierCurveTo(0.8, 0.72, 0.42, 0.98, 0, 0.98);
      c.bezierCurveTo(-0.42, 0.98, -0.8, 0.72, -0.757, 0.06);
      c.closePath();
    });
    pen.at(0.06, -0.86, 0.62, (p) => p.form(shell, (c) => {
      c.moveTo(-0.66, 0.1);
      c.quadraticCurveTo(-0.5, -0.76, 0, -0.76);
      c.quadraticCurveTo(0.5, -0.76, 0.66, 0.1);
      for (const [x, y] of [[0.4, -0.08], [0.2, 0.12], [-0.04, -0.08], [-0.3, 0.12], [-0.46, -0.06]]) c.lineTo(x, y);
      c.closePath();
    }), 0.24);
    return;
  }
  const base = what === 'chocolate' ? tones.chocolate : what === 'boiled' ? lerpColor(look.pale, tones.gold, 0.05) : shell;
  pen.form(base, eggTrace);
  pen.clip(eggTrace, () => {
    pen.form(deep(look, base, 0.14), (c) => {
      c.rect(-1, -1.2, 2, 2.4);
      c.ellipse(-0.16, -0.1, 0.82, 1.02, 0, 0, TAU, true);
    }, 0);
    if (what === 'egg' && print >= 0) shellPrint(pen, color, print);
    if (what === 'chocolate') {
      // Still half in its foil
      pen.poly(color, [[-1, 0.42], [-0.6, 0.56], [-0.36, 0.38], [-0.1, 0.6], [0.16, 0.4], [0.44, 0.58], [0.66, 0.38], [1, 0.5], [1, 1.2], [-1, 1.2]]);
      for (const [x, y] of [[-0.4, 0.74], [0.02, 0.8], [0.4, 0.74]]) pen.disc(tones.gold, x, y, 0.07);
    }
  });
  pen.disc(light(look, base, 0.55), -0.3, -0.56, 0.1, 0.17, 0.5);
  voiceFace(pen, base, what === 'boiled' ? 'calm' : what === 'chocolate' ? 'shy' : voice, rouge);
  if (what === 'boiled') {
    // Four minutes, and nothing can upset it any more
    pen.form(tones.cloths[0], (c) => {
      c.moveTo(-0.44, -0.6);
      c.quadraticCurveTo(0, -1.26, 0.44, -0.6);
      c.quadraticCurveTo(0, -0.76, -0.44, -0.6);
    });
    pen.curve(lerpColor(base, look.ink, 0.3), 0.05, [[0.34, 0.5], [0.44, 0.38], [0.58, 0.44]]);
    return;
  }
  if (what === 'egg') topping(pen, top, distinct(base, [color, ...tones.cloths, look.ink], 70), base, tones);
}

// ── The carton. One cup is one wide and one deep. ─────────

const COLS = 4;
const ROWS = 3;
const HIGH = 0.86;

function drawCup(pen: Pen, card: string) {
  const { look } = pen;
  pen.ball(deep(look, card, 0.56), 0, 0, 0.44, 0.36);
  pen.disc(deep(look, card, 0.7), 0.05, 0.05, 0.36, 0.27);
}

/** The front wall of a cup, drawn over the egg that sits in it */
function drawLip(pen: Pen, card: string) {
  const { look } = pen;
  pen.form(card, (c) => {
    c.moveTo(-0.46, 0.0);
    c.bezierCurveTo(-0.42, 0.34, 0.42, 0.34, 0.46, 0.0);
    c.bezierCurveTo(0.5, 0.2, 0.4, 0.42, 0.3, 0.46);
    c.lineTo(-0.3, 0.46);
    c.bezierCurveTo(-0.4, 0.42, -0.5, 0.2, -0.46, 0.0);
  });
  pen.curve(light(look, card, 0.4), 0.03, [[-0.4, 0.12], [-0.2, 0.26], [0, 0.29], [0.2, 0.26], [0.4, 0.12]]);
}

/** The cone between four cups */
function drawCone(pen: Pen, card: string) {
  const { look } = pen;
  pen.form(light(look, card, 0.24), (c) => {
    c.moveTo(-0.17, 0.14);
    c.lineTo(-0.075, -0.32);
    c.quadraticCurveTo(0, -0.38, 0.075, -0.32);
    c.lineTo(0.17, 0.14);
    c.quadraticCurveTo(0, 0.22, -0.17, 0.14);
  });
  pen.facet(deep(look, card, 0.2), [0.02, -0.33], [0.075, -0.32], [0.17, 0.14], [0.04, 0.17]);
}

function drawHen(pen: Pen, tones: Tones, body: string, apron: string, sad: number) {
  const { look } = pen;
  const red = near(look, 5, 0.5);
  const beak = near(look, 40, 0.72);
  for (const s of [-1, 1]) {
    pen.line(beak, 0.07, [s * 0.14, 0.74], [s * 0.14, 0.94]);
    pen.line(beak, 0.06, [s * 0.14 - 0.1, 0.96], [s * 0.14, 0.93], [s * 0.14 + 0.1, 0.96]);
  }
  for (const [k, a] of [[0, -0.7], [1, -0.4], [2, -0.1]]) pen.limb(k === 1 ? apron : deep(look, body, 0.2), [[-0.4, 0.3], [-0.72, 0.1 + a * 0.4], [-0.8, -0.2 + a * 0.5]], [0.14, 0.12, 0.05]);
  pen.blob(body, [[0, -0.9], [0.26, -0.72], [0.3, -0.3], [0.56, 0.2], [0.44, 0.66], [0, 0.8], [-0.44, 0.66], [-0.56, 0.2], [-0.3, -0.3], [-0.26, -0.72]]);
  pen.form(apron, (c) => {
    c.moveTo(-0.24, 0.02);
    c.lineTo(0.24, 0.02);
    c.quadraticCurveTo(0.46, 0.5, 0.3, 0.7);
    c.quadraticCurveTo(0, 0.82, -0.3, 0.7);
    c.quadraticCurveTo(-0.46, 0.5, -0.24, 0.02);
  });
  for (const [x, y] of [[-0.14, 0.24], [0.12, 0.3], [-0.04, 0.5], [0.22, 0.54], [-0.24, 0.56]]) pen.disc(light(look, apron, 0.6), x, y, 0.045);
  for (const [x, r] of [[-0.14, 0.11], [0.02, 0.14], [0.17, 0.1]]) pen.ball(red, x, -0.92, r);
  // Wings, one with the stick
  pen.limb(deep(look, body, 0.14), [[-0.34, -0.06], [-0.62, -0.18], [-0.74, -0.52]], [0.12, 0.15, 0.06]);
  pen.limb(deep(look, body, 0.14), [[0.34, -0.06], [0.64, -0.1], [0.78, -0.4]], [0.12, 0.15, 0.06]);
  pen.line(tones.line, 0.045, [0.76, -0.38], [1.02, -0.84]);
  pen.disc(look.pale, 1.02, -0.84, 0.045);
  for (const s of [-1, 1]) {
    pen.arc(tones.line, 0.055, s * 0.12, -0.6, 0.075, 0, Math.PI);
    // So moved
    if (sad > 0.3) {
      const tear = lerpColor(near(look, 200, 0.72), look.pale, 0.3);
      pen.ball(tear, s * 0.2, -0.4, 0.045, 0.075, 0, 0.02);
      if (sad > 0.6) pen.ball(tear, s * 0.24, -0.2, 0.04, 0.065, 0, 0.02);
    }
  }
  pen.poly(beak, [[-0.09, -0.52], [0.09, -0.52], [0, -0.34]]);
  pen.ball(red, 0, -0.27, 0.06, 0.09);
}

const TILT = -0.2;
const WIDE = 4.95;
const DOWN = 4.3;

// scheme-mode: semantic — bg becomes the table, foregrounds the cartons and caps, eggs keep the colours of eggs
export const eggCartonChoir: PatternGenerator = {
  name: 'egg-carton-choir',
  displayName: 'Egg Carton Choir',
  description:
    'A choir rehearses in the egg carton: twelve voices, one already hatches at the high note, the brown ones sing low, one is boiled and very calm, the chocolate egg only moves its lips, and the hen conducts with tears in her eyes.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cartonSize = getParam(options, paramDefs, 'cartonSize');
    const voices = getParam(options, paramDefs, 'voices');
    const shells = getParam(options, paramDefs, 'shells');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.2, 58) * cartonSize;
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const placeAt = forkPlaces(rand);
    const eggAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.rotate(TILT);
    const reach = Math.hypot(width, height) / 2 / unit;
    const [halfX, halfY] = [
      (Math.abs(Math.cos(TILT)) * width + Math.abs(Math.sin(TILT)) * height) / 2 / unit,
      (Math.abs(Math.sin(TILT)) * width + Math.abs(Math.cos(TILT)) * height) / 2 / unit,
    ];
    const colors = single ? [0.4, 0.58, 0.76].map((level) => toned(look, look.brights[0], level)) : look.brights;
    const pool = (colors.length < 3 ? [...colors, ...colors, ...colors] : colors).map((color, i) => toned(look, color, 0.54 + [0, 0.13, -0.08][i % 3]));
    const ground = night ? lerpColor(near(look, 230, 0.2), bg, 0.3) : lerpColor(near(look, 48, 0.88), bg, 0.5);
    const tones: Tones = {
      ground,
      weave: lerpColor(ground, night ? pale : near(look, 40, 0.7), night ? 0.07 : 0.22),
      gold: near(look, 46, 0.78),
      line: ink,
      chocolate: near(look, 22, 0.3),
      shells: [lerpColor(pale, near(look, 40, 0.8), 0.12), lerpColor(near(look, 32, 0.74), pale, 0.42), near(look, 26, 0.62), lerpColor(near(look, 24, 0.5), pale, 0.08), lerpColor(near(look, 160, 0.76), pale, 0.45), lerpColor(near(look, 210, 0.74), pale, 0.45), lerpColor(near(look, 350, 0.74), pale, 0.45)],
      cloths: pool,
    };
    const base = new Pen(ctx, look, unit, 0.02);
    base.flat(ground, -reach - 0.1, -reach - 0.1, reach * 2 + 0.2, reach * 2 + 0.2);
    // A cloth with wide stripes under all
    for (let i = Math.floor(-halfX / 0.8) - 1; i * 0.8 < halfX + 0.8; i += 2) base.flat(tones.weave, i * 0.8, -halfY - 0.1, 0.8, halfY * 2 + 0.2);

    const offX = (slideX - 0.5) * WIDE;
    const offY = (slideY - 0.5) * DOWN;
    const [c0, c1] = [Math.floor((-halfX - offX - WIDE) / WIDE), Math.ceil((halfX - offX) / WIDE)];
    const cells: { col: number; row: number; x: number; y: number }[] = [];
    for (let col = c0; col <= c1; col++) {
      const shift = wrap(col, 2) * DOWN * 0.5;
      const [r0, r1] = [Math.floor((-halfY - offY - shift - DOWN) / DOWN), Math.ceil((halfY - offY - shift + 0.6) / DOWN)];
      for (let row = r0; row <= r1; row++) cells.push({ col, row, x: offX + col * WIDE, y: offY + shift + row * DOWN });
    }
    cells.sort((a, b) => a.y - b.y || a.x - b.x);
    for (const { col, row, x, y } of cells) {
      const [a, b, c, d] = rolls(placeAt(row, col), 4);
      const card = lerpColor(pool[wrap(col + row * 2 + Math.floor(hue * pool.length), pool.length)], wrap(col + row, 3) ? near(look, 40, 0.7) : pale, 0.24);
      const box = distinct(ground, [card, light(look, card, 0.3), deep(look, card, 0.3)], 60);
      base.at(x, y, 1, (pen) => {
        const [w, h] = [COLS, ROWS * HIGH];
        // Shadow, side, tray
        pen.flat(lerpColor(ground, ink, 0.2), -0.02, 0.1, w + 0.22, h + 0.36, 0.3);
        pen.box(deep(look, box, 0.3), -0.12, -0.08, w + 0.24, h + 0.34, 0.26);
        pen.box(light(look, box, 0.12), -0.12, -0.12, w + 0.24, h + 0.2, 0.26);
        const special = [Math.floor(a * 12), Math.floor(b * 12), Math.floor(c * 12)];
        for (let j = 0; j < ROWS; j++) {
          for (let i = 0; i < COLS; i++) pen.at(i + 0.5, (j + 0.56) * HIGH, 1, (p) => drawCup(p, box));
          for (let i = 0; i < COLS; i++) {
            const n = j * COLS + i;
            const [r1, r2, r3, r4, r5] = rolls(eggAt(row * 3 + j, col * 4 + i), 5);
            const at: Dot = [i + 0.5, (j + 0.56) * HIGH];
            if (r1 < voices) {
              const serial = n * 7 + col * 7 + row * 3 + Math.floor(first * 60);
              const shell = Math.floor(r2 * 7);
              const color = pool[Math.floor(r3 * pool.length)];
              const what = n === special[0] ? 'hatching' : n === special[1] ? 'boiled' : n === special[2] ? 'chocolate' : 'egg';
              // Brown eggs sing low
              const voice: Voice = shell === 2 || shell === 3 ? (r5 < 0.6 ? 'low' : 'hum') : VOICES[wrap(serial, VOICES.length)];
              pen.disc(deep(look, box, 0.64), at[0] + 0.1, at[1] + 0.06, 0.36, 0.26);
              pen.at(at[0], at[1] - 0.14, 0.46, (p) => drawSinger(p, tones, {
                shell: tones.shells[shell], voice, what, color: distinct(tones.shells[shell], [color, ...pool], 60),
                print: r4 < shells ? wrap(serial, 5) : -1, top: TOPPINGS[wrap(serial, TOPPINGS.length)],
              }), (r5 - 0.5) * 0.22, false, 0.04);
            }
            pen.at(at[0], at[1], 1, (p) => drawLip(p, box));
          }
          if (j < ROWS - 1) for (let i = 1; i < COLS; i++) pen.at(i, (j + 1.12) * HIGH, 1, (p) => drawCone(p, box));
        }
        // The hen stands in front of the carton, notes rise next to it
        pen.at(1.1 + d * 1.6, h + 0.86, 0.86, (p) => {
          p.disc(lerpColor(ground, ink, 0.18), 0.06, 0.95, 0.6, 0.12);
          drawHen(p, tones, pick([lerpColor(pale, near(look, 40, 0.8), 0.14), near(look, 26, 0.46), lerpColor(ink, pale, 0.34), near(look, 34, 0.7)], b), pool[wrap(col + row + 1, pool.length)], c);
        }, 0, a < 0.5, 0.026);
        const note = distinct(ground, [pool[wrap(col + row, pool.length)], ...pool, ink, pale], 80);
        for (const [nx, ny, r, k] of [[0.3, h + 0.6, 0.11, 0], [0.66, h + 1.1, 0.08, 1], [3.5, h + 0.62, 0.1, 1], [3.86, h + 1.12, 0.12, 0], [3.2, h + 1.3, 0.07, 1]]) {
          pen.disc(note, nx, ny, r * 1.2, r, -0.3);
          pen.line(note, 0.04, [nx + r, ny], [nx + r, ny - 0.42]);
          if (k) pen.line(note, 0.055, [nx + r, ny - 0.42], [nx + r + 0.16, ny - 0.3]);
        }
      });
    }
    ctx.restore();
  },
};
