import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cabinSize', label: 'Cabin Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cabling', label: 'Cabling', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'passengers', label: 'Passengers', min: 0.35, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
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

/** Three colours for one cloth that can be told apart: base, figure and small figure */
function clothColors(look: Look, colors: readonly string[], roll: number, behind?: string): [string, string, string] {
  const from = Math.floor(roll * colors.length);
  const turned = [...colors.slice(from), ...colors.slice(0, from)];
  const base = behind ? distinct(behind, [...turned, look.pale, look.ink], 70) : turned[0];
  const second = distinct(base, [...(roll * 7.3 % 1 < 0.4 ? [look.pale] : []), ...turned.slice(1), look.pale, look.ink], 110);
  const third = distinct(second, [...turned.slice(2), look.pale, look.ink].filter((color) => color !== base), 90);
  return [base, second, third];
}

/** The whole numbers from the first to the last place of a row that can show */
function span(from: number, to: number, step: number, shift: number, margin = 1): number[] {
  const first = Math.floor((from - shift) / step) - margin;
  const last = Math.ceil((to - shift) / step) + margin;
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
}

/** Runs through all of `list` in a seeded order before anything comes back, along a row and from row to row */
function dealer(rand: Rand, count: number): (serial: number) => number {
  const order = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return (serial) => order[wrap(serial, count)];
}

interface Company {
  look: Look;
  sky: string;
  rope: string;
  brass: string;
  wood: string;
  flame: string;
  colors: string[];
}

// ── Moths and beetles, one unit tall, standing on y = 0 ─────────

type Way = 'stand' | 'fly' | 'sit' | 'sleep' | 'point';

interface Insect {
  wing: Trio;
  fur: string;
  kind: number;
  hat: number;
  hatColor: string;
  /** 1.5 has to pay double */
  build: number;
  beetle: boolean;
}
type Trio = readonly [string, string, string];

function insectOf(company: Company, rand: Rand): Insect {
  const { look, colors, sky } = company;
  const own = rolls(rand, 6);
  const wing = clothColors(look, colors, own[0], sky);
  return {
    wing,
    fur: distinct(wing[0], [lerpColor(look.pale, pick(colors, own[1]), 0.5), lerpColor(look.pale, pick(colors, own[4]), 0.35), look.ink], 80),
    kind: Math.floor(own[2] * 5),
    hat: Math.floor(own[3] * 7),
    hatColor: distinct(wing[0], [pick(colors, own[4]), ...colors, look.pale], 90),
    build: 0.92 + own[5] * 0.25,
    beetle: own[1] < 0.2,
  };
}

/** One side of the wings; the other one is its mirror picture */
function wings(pen: Pen, { wing: [a, b, c], kind }: Insect, spread: number) {
  for (const side of [-1, 1]) pen.at(0, -0.42, 1, (p) => {
    const lower: Dot[] = [[0, 0.02], [0.3, 0.02], [0.44, 0.24], [0.3, 0.46], [0.1, 0.3]];
    const upper: Dot[] = kind % 2 ? [[0, 0], [0.24, -0.34], [0.66, -0.46], [0.7, -0.2], [0.56, 0.06], [0.2, 0.12]] : [[0, 0], [0.2, -0.3], [0.5, -0.42], [0.68, -0.3], [0.64, 0], [0.4, 0.16], [0.16, 0.1]];
    p.blob(b, lower);
    p.disc(c, 0.3, 0.25, 0.075, 0.09);
    const trace = (g: Ctx) => traceSmooth(g, upper);
    p.form(a, trace);
    p.clip(trace, () => {
      if (kind < 2) {
        p.disc(c, 0.46, -0.16, 0.155);
        p.disc(b, 0.46, -0.16, 0.1);
        p.disc(a, 0.46, -0.16, 0.045);
      } else if (kind === 2) for (const r of [0.62, 0.46, 0.3]) p.arc(r === 0.46 ? c : b, 0.06, 0, 0, r, -1.6, 0.6);
      else if (kind === 3) for (const [x, y] of [[0.24, -0.16], [0.42, -0.3], [0.4, -0.06], [0.58, -0.18], [0.56, -0.36]]) p.disc(x > 0.5 ? c : b, x, y, 0.06);
      else for (const [r, color] of [[0.66, b], [0.5, c], [0.34, b]] as const) p.curve(color, 0.065, Array.from({ length: 9 }, (_, i): Dot => polar(r + (i % 2 ? 0.05 : -0.05), -1.5 + i * 0.26)));
    });
  }, side * spread, side < 0);
}

function insect(pen: Pen, company: Company, self: Insect, way: Way = 'stand') {
  const { look, brass } = company;
  const { wing, fur, hat, hatColor, build, beetle } = self;
  const leg = distinct(company.sky, [deep(look, fur, 0.35), look.pale], 60);
  if (way === 'stand' || way === 'point') for (const s of [-1, 1]) pen.line(leg, 0.04, [s * 0.07, -0.16], [s * 0.09, 0]);
  if (way === 'sit') for (const s of [-1, 1]) pen.line(leg, 0.04, [s * 0.08, -0.12], [s * 0.2, -0.1], [s * 0.2, 0]);
  if (beetle) {
    const shell = (g: Ctx) => g.ellipse(0, -0.36, 0.27 * build, 0.3, 0, 0, TAU);
    pen.form(wing[0], shell);
    pen.clip(shell, () => {
      for (const [x, y] of [[-0.14, -0.48], [0.14, -0.48], [-0.17, -0.28], [0.17, -0.28], [-0.07, -0.16], [0.07, -0.16]]) pen.disc(wing[1], x * build, y, 0.055);
      pen.line(wing[2], 0.03, [0, -0.7], [0, 0]);
    });
  } else {
    wings(pen, self, way === 'fly' ? 0.05 : way === 'sleep' ? 1 : 0.62);
    pen.blob(fur, [[0, -0.66], [0.13 * build, -0.56], [0.15 * build ** 2, -0.3], [0.07, -0.08], [-0.07, -0.08], [-0.15 * build ** 2, -0.3], [-0.13 * build, -0.56]]);
    for (const y of [-0.34, -0.24, -0.15]) pen.line(deep(look, fur, 0.4), 0.026, [-0.1 * build ** 2 * (0.6 - y), y], [0.1 * build ** 2 * (0.6 - y), y]);
  }
  if (way === 'point') pen.limb(fur, [[0.08, -0.5], [0.24, -0.46], [0.42, -0.52]], [0.035, 0.03, 0.026]);
  // Feelers
  for (const s of [-1, 1]) {
    const tip: Dot[] = [[s * 0.07, -0.88], [s * 0.18, -1.04], [s * 0.32, -1.06]];
    pen.curve(leg, 0.026, tip);
    if (!beetle) for (const [x, y] of [[0.14, -1], [0.21, -1.05], [0.28, -1.06]]) pen.line(leg, 0.018, [s * x, y - 0.055], [s * (x + 0.012), y + 0.05]);
    else pen.disc(leg, ...tip[2], 0.035);
  }
  pen.ball(fur, 0, -0.76, 0.17, 0.16);
  const dark = distinct(fur, [look.ink, look.pale], 100);
  for (const s of [-1, 1]) {
    if (way === 'sleep') pen.arc(dark, 0.022, s * 0.07, -0.79, 0.035, 0.1 * Math.PI, 0.9 * Math.PI);
    else pen.disc(dark, s * 0.07, -0.77, 0.027, 0.036);
  }
  for (const s of [-1, 1]) pen.disc(lerpColor(fur, look.single ? look.ink : near(look, 5, 0.5), 0.35), s * 0.115, -0.715, 0.032, 0.022);
  pen.arc(dark, 0.02, 0, -0.73, 0.04, 0.15 * Math.PI, 0.85 * Math.PI);
  if (hat === 0) {
    pen.box(hatColor, -0.1, -1.12, 0.2, 0.22, 0.02);
    pen.box(hatColor, -0.18, -0.92, 0.36, 0.045, 0.02);
  } else if (hat === 1) {
    pen.form(hatColor, (g) => {
      g.arc(0, -0.87, 0.14, Math.PI, 0);
      g.closePath();
    });
    pen.box(hatColor, -0.19, -0.9, 0.38, 0.04, 0.02);
  } else if (hat === 2) {
    pen.poly(hatColor, [[-0.13, -0.88], [0.13, -0.88], [0.03, -1.17]]);
    pen.ball(brass, 0.03, -1.17, 0.035);
  } else if (hat === 3) {
    pen.box(hatColor, -0.14, -0.98, 0.28, 0.1, [0.06, 0.06, 0, 0]);
    pen.poly(look.ink, [[-0.14, -0.89], [0.2, -0.89], [0.14, -0.85], [-0.14, -0.86]]);
  }
}

// ── Lamps. The flame is about 0.3 above the wheel at (0, 0). ─────────

const flame = (pen: Pen, company: Company, x: number, y: number, h: number) => {
  pen.blob(company.flame, [[x - h * 0.26, y - h * 0.24], [x - h * 0.1, y - h * 0.62], [x + h * 0.04, y - h], [x + h * 0.2, y - h * 0.5], [x + h * 0.26, y - h * 0.22], [x, y]]);
  pen.disc(company.look.pale, x + h * 0.01, y - h * 0.26, h * 0.11, h * 0.19);
};

const LAMPS: readonly ((pen: Pen, company: Company, color: string) => void)[] = [
  (pen, company, color) => {
    // Candle in a holder
    pen.box(company.look.pale, -0.045, -0.29, 0.09, 0.19, 0.012);
    pen.blob(company.look.pale, [[-0.05, -0.28], [0.05, -0.28], [0.065, -0.2], [0.045, -0.17], [0.03, -0.24], [-0.02, -0.235], [-0.055, -0.19]], 0.006);
    flame(pen, company, 0, -0.29, 0.17);
    pen.poly(color, [[-0.14, -0.13], [0.14, -0.13], [0.09, -0.07], [-0.09, -0.07]]);
    pen.arc(color, 0.022, 0.16, -0.11, 0.035, 0, TAU);
  },
  (pen, company, color) => {
    // Storm lantern
    pen.arc(company.brass, 0.014, 0, -0.4, 0.09, Math.PI, 0);
    pen.box(lerpColor(company.flame, company.look.pale, 0.35), -0.09, -0.34, 0.18, 0.22, 0.05);
    flame(pen, company, 0, -0.14, 0.15);
    pen.poly(color, [[-0.11, -0.34], [0.11, -0.34], [0.05, -0.43], [-0.05, -0.43]]);
    pen.box(color, -0.12, -0.13, 0.24, 0.06, 0.015);
    for (const x of [-0.09, 0.09]) pen.line(color, 0.014, [x, -0.34], [x, -0.12]);
  },
  (pen, company, color) => {
    // Bulb under a shade
    pen.curve(company.brass, 0.022, [[-0.12, -0.08], [-0.17, -0.3], [-0.08, -0.47], [0.02, -0.44]]);
    pen.ball(lerpColor(company.flame, company.look.pale, 0.4), 0.03, -0.27, 0.065, 0.075);
    pen.form(color, (g) => {
      g.moveTo(-0.14, -0.28);
      g.quadraticCurveTo(-0.1, -0.43, 0.03, -0.44);
      g.quadraticCurveTo(0.16, -0.43, 0.2, -0.28);
      g.closePath();
    });
  },
  (pen, company, color) => {
    // Paper lantern
    const paper = lerpColor(color, company.flame, 0.55);
    pen.ball(paper, 0, -0.27, 0.15, 0.165);
    for (const y of [-0.36, -0.3, -0.24, -0.18]) pen.stroke(deep(company.look, color, 0.1), 0.012, (g) => g.ellipse(0, y - 0.01, 0.15 * Math.sqrt(1 - ((y + 0.27) / 0.18) ** 2), 0.022, 0, 0, Math.PI));
    pen.box(company.wood, -0.06, -0.46, 0.12, 0.035, 0.008);
    pen.box(company.wood, -0.06, -0.12, 0.12, 0.035, 0.008);
  },
  (pen, company, color) => {
    // Oil lamp with a tall glass
    pen.blob(lerpColor(company.flame, company.look.pale, 0.45), [[-0.04, -0.46], [0.04, -0.46], [0.045, -0.36], [0.09, -0.26], [0.05, -0.17], [-0.05, -0.17], [-0.09, -0.26], [-0.045, -0.36]]);
    flame(pen, company, 0, -0.17, 0.14);
    pen.blob(color, [[-0.06, -0.17], [0.06, -0.17], [0.13, -0.11], [0.06, -0.06], [-0.06, -0.06], [-0.13, -0.11]]);
  },
  (pen, company, color) => {
    // Three candles on one stand
    pen.curve(company.brass, 0.022, [[-0.17, -0.2], [-0.14, -0.11], [0, -0.08], [0.14, -0.11], [0.17, -0.2]]);
    for (const [x, y] of [[-0.17, -0.2], [0, -0.17], [0.17, -0.2]]) {
      pen.line(company.brass, 0.022, [x, y + 0.1], [x, y]);
      pen.box(color, x - 0.026, y - 0.12, 0.052, 0.12, 0.008);
      flame(pen, company, x, y - 0.12, 0.11);
    }
  },
];

function wheel(pen: Pen, company: Company, r: number, color: string, turn: number) {
  const { look, brass } = company;
  pen.ball(color, 0, 0, r);
  pen.disc(deep(look, company.sky, 0.3), 0, 0, r * 0.68);
  for (let i = 0; i < 5; i++) pen.line(color, r * 0.2, [0, 0], polar(r * 0.74, turn + (i / 5) * TAU));
  pen.ball(brass, 0, 0, r * 0.26);
}

// ── Cabins. They hang from (0, 0); the floor is near y = 0.5. ─────────

type Cabin = (pen: Pen, company: Company, color: string, riders: () => void) => void;

const CABINS: readonly Cabin[] = [
  (pen, company, color, riders) => {
    // Thimble upside down
    pen.arc(company.brass, 0.016, 0, 0.25, 0.17, Math.PI * 1.05, Math.PI * 1.95);
    riders();
    const metal = lerpColor(company.look.pale, color, 0.35);
    const trace = (g: Ctx) => {
      g.moveTo(-0.2, 0.3);
      g.lineTo(0.2, 0.3);
      g.quadraticCurveTo(0.17, 0.53, 0.1, 0.56);
      g.quadraticCurveTo(0, 0.58, -0.1, 0.56);
      g.quadraticCurveTo(-0.17, 0.53, -0.2, 0.3);
    };
    pen.form(metal, trace);
    pen.clip(trace, () => {
      for (let j = 0; j < 4; j++) for (let i = -4; i <= 4; i++) pen.disc(deep(company.look, metal, 0.32), (i + (j % 2) * 0.5) * 0.045, 0.38 + j * 0.045, 0.012);
    });
    pen.box(metal, -0.215, 0.275, 0.43, 0.045, 0.02);
  },
  (pen, company, color, riders) => {
    // Matchbox
    for (const s of [-1, 1]) pen.line(company.rope, 0.014, [0, 0.02], [s * 0.24, 0.34]);
    riders();
    pen.box(lerpColor(company.look.pale, company.wood, 0.25), -0.27, 0.32, 0.54, 0.2, 0.01);
    pen.box(color, -0.19, 0.32, 0.38, 0.2, 0.005);
    pen.disc(company.look.pale, 0, 0.42, 0.07);
    flame(pen, company, 0, 0.47, 0.1);
    pen.flat(deep(company.look, company.wood, 0.4), -0.27, 0.5, 0.54, 0.03);
  },
  (pen, company, color, riders) => {
    // Snail shell
    pen.line(company.rope, 0.014, [0, 0], [0, 0.12]);
    pen.ball(color, -0.03, 0.34, 0.25, 0.235);
    pen.curve(distinct(color, [company.look.pale, company.look.ink], 90), 0.03, Array.from({ length: 16 }, (_, i): Dot => polar(0.2 - i * 0.012, i * 0.72 + 2.4, -0.08, 0.3)));
    pen.ball(deep(company.look, color, 0.55), 0.15, 0.42, 0.15, 0.13, 0.2);
    pen.at(0.14, 0.02, 0.92, () => riders());
    pen.limb(light(company.look, color, 0.3), [[-0.02, 0.51], [0.16, 0.56], [0.32, 0.48]], [0.028, 0.034, 0.02]);
  },
  (pen, company, color, riders) => {
    // Half a walnut
    for (const s of [-1, 1]) pen.line(company.rope, 0.014, [0, 0.02], [s * 0.22, 0.36]);
    riders();
    const nut = lerpColor(company.wood, color, 0.2);
    pen.form(nut, (g) => {
      g.moveTo(-0.26, 0.34);
      g.bezierCurveTo(-0.26, 0.64, 0.26, 0.64, 0.26, 0.34);
      g.closePath();
    });
    for (const x of [-0.14, -0.05, 0.05, 0.14]) pen.curve(deep(company.look, nut, 0.4), 0.014, [[x * 1.2, 0.37], [x * 1.35, 0.44], [x * 0.8, 0.52]]);
    pen.limb(light(company.look, nut, 0.25), [[-0.26, 0.34], [0.26, 0.34]], [0.022, 0.022]);
  },
  (pen, company, color, riders) => {
    // Tea cup
    pen.curve(company.rope, 0.014, [[0, 0], [-0.2, 0.2], [-0.21, 0.33]]);
    pen.curve(company.rope, 0.014, [[0, 0], [0.2, 0.2], [0.21, 0.33]]);
    riders();
    pen.arc(color, 0.034, 0.25, 0.42, 0.065, -1.4, 1.5);
    const trace = (g: Ctx) => {
      g.moveTo(-0.24, 0.31);
      g.lineTo(0.24, 0.31);
      g.quadraticCurveTo(0.22, 0.54, 0.09, 0.56);
      g.lineTo(-0.09, 0.56);
      g.quadraticCurveTo(-0.22, 0.54, -0.24, 0.31);
    };
    pen.form(color, trace);
    const mark = distinct(color, [company.look.pale, company.look.ink], 90);
    pen.clip(trace, () => {
      for (let i = -3; i <= 3; i++) pen.disc(mark, i * 0.075, 0.42 + Math.abs(i % 2) * 0.035, 0.022);
    });
    pen.line(mark, 0.02, [-0.23, 0.335], [0.23, 0.335]);
  },
];

/** The band runs round both wheels, so its two halves touch them from outside */
function cable(pen: Pen, company: Company, a: Dot, b: Dot, r: number) {
  const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
  for (const [color, wide] of [[deep(company.look, company.rope, 0.65), 0.036], [company.rope, 0.018]] as const) pen.stroke(color, wide, (g) => {
    g.arc(...a, r, angle + Math.PI / 2, angle + Math.PI * 1.5);
    g.arc(...b, r, angle - Math.PI / 2, angle + Math.PI / 2);
    g.closePath();
  });
}

// scheme-mode: semantic — a night made of ink and one foreground, foregrounds for wings, lamps and cabins
export const candleLiftMoths: PatternGenerator = {
  name: 'candle-lift-moths',
  displayName: 'Candle Lift Moths',
  description:
    'The moths run a lift company: cables over wheels carry thimbles, matchboxes and shells to every lamp, one cabin is stuck and they play cards, a fat moth pays double, an inspector follows the string, and the last stop is the moon.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cabinSize = getParam(options, paramDefs, 'cabinSize');
    const cabling = getParam(options, paramDefs, 'cabling');
    const passengers = getParam(options, paramDefs, 'passengers');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.43, 74);
    const [slideX, slideY, skyRoll] = rolls(forkRand(rand), 3);
    const lampOf = dealer(forkRand(rand), LAMPS.length);
    const cabinOf = dealer(forkRand(rand), CABINS.length);
    const storyOf = dealer(forkRand(rand), 5);
    const [nodeAt, edgeAt, starAt] = [forkPlaces(rand), forkPlaces(rand), forkPlaces(rand)];

    const hue = look.single ? look.brights[0] : nearestHue(look.brights, skyRoll < 0.5 ? 235 : skyRoll < 0.75 ? 280 : 190);
    const sky = toned(look, lerpColor(hue, ink, 0.5), 0.17);
    const company: Company = {
      look,
      sky,
      rope: lerpColor(near(look, 40, 0.7), pale, 0.3),
      brass: near(look, 44, 0.72),
      wood: toned(look, near(look, 24, 0.5), 0.46),
      flame: lerpColor(near(look, 46, 0.86), pale, 0.15),
      colors: look.brights.map((color) => toned(look, color, 0.58)),
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.01);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.72, 1.32];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const isMoon = (row: number, col: number) => wrap(col + row * 2, 5) === 2;
    const node = (row: number, col: number): Dot => {
      const [dx, dy] = rolls(nodeAt(row, col), 2);
      return [offX + (col + wrap(row, 2) * 0.5) * across + (dx - 0.5) * 0.24, offY + row * down + (dy - 0.5) * 0.34];
    };
    const R = 0.085;
    const rows = span(-halfY, halfY, down, offY);
    const places = rows.flatMap((row) => span(-halfX, halfX, across, offX, 2).map((col) => ({ row, col, at: node(row, col) })));
    const shows = ([x, y]: Dot, more: number) => Math.abs(x) < halfX + more && Math.abs(y) < halfY + more;

    // Rings of light, flat and large
    for (const { row, col, at: [x, y] } of places) {
      const color = isMoon(row, col) ? lerpColor(pale, company.flame, 0.4) : company.flame;
      for (const [r, by] of [[0.66, 0.07], [0.5, 0.14], [0.35, 0.25]]) pen.disc(withAlpha(color, by), x, y - (isMoon(row, col) ? 0.34 : 0.26), r * (isMoon(row, col) ? 1.2 : 1));
      for (let i = 0; i < 5; i++) {
        const [sx, sy, r] = rolls(starAt(row, col, i), 3);
        pen.disc(lerpColor(pale, sky, 0.35), x + (sx - 0.5) * across, y + (sy - 0.5) * down, 0.006 + r * 0.007);
      }
    }

    const rideLater: (() => void)[] = [];
    for (const { row, col, at: a } of places) {
      const odd = wrap(row, 2);
      const goals: Dot[] = [node(row, col + 1), node(row + 1, col + odd), node(row + 1, col + odd - 1)];
      goals.forEach((b, k) => {
        const own = edgeAt(row, col, k);
        const [there, place, colorRoll, crowdRoll, wide] = rolls(own, 5);
        const crew = forkRand(own);
        if (k > 0 && there > cabling) return;
        if (!shows(between(a, b, 0.5), Math.hypot(a[0] - b[0], a[1] - b[1]) / 2 + 0.6)) return;
        cable(pen, company, a, b, R);
        // A cabin on the level hangs beside the lamp below it, so the two cables down share the other half
        const t = k === 0 ? (odd ? 0.7 : 0.24) + place * 0.06 : 0.46 + place * 0.08;
        if (k > 0 && (k === 1) !== (odd === 1)) return;
        const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
        // The lower half of the band carries the cabin
        const lower = Math.cos(angle) >= 0 ? 1 : -1;
        const [x, y] = between(a, b, t);
        const foot: Dot = [x - Math.sin(angle) * R * lower, y + Math.cos(angle) * R * lower];
        const story = k === 0 ? storyOf(col + row * 2) : 9;
        rideLater.push(() => {
          if (k > 0 && wide > 0.45) {
            // Nobody rides here, but somebody checks the string
            const self = insectOf(company, crew);
            if (crowdRoll < passengers * 0.5) pen.at(foot[0], foot[1] - R * 2 - 0.004, 0.32, (p) => {
              insect(p, company, { ...self, hat: 3, beetle: false }, 'point');
              p.stroke(company.brass, 0.05, (g) => g.arc(0.52, -0.56, 0.11, 0, TAU));
              p.line(company.wood, 0.05, [0.44, -0.48], [0.36, -0.36]);
            }, lower > 0 ? angle * 0.5 : (angle - Math.PI) * 0.5, lower < 0);
            else if (crowdRoll < passengers) pen.at(x, y, 0.36, (p) => insect(p, company, { ...self, beetle: false }, 'fly'), (wide - 0.5) * 0.9);
            return;
          }
          const color = pick(company.colors, colorRoll);
          pen.at(foot[0], foot[1], 1, (hanger) => {
            hanger.box(company.brass, -0.05, -0.035, 0.1, 0.05, 0.015);
            const kind = story === 1 ? 1 : story === 2 ? 3 : cabinOf(col * 2 + row + k);
            const size = 1.08 * cabinSize * (k === 0 ? 1.12 : 0.88);
            hanger.at(0, 0, size, (p) => {
              CABINS[kind](p, company, color, () => {
                const riders = Array.from({ length: 3 }, () => insectOf(company, crew));
                if (story === 1) {
                  // Stuck for an hour: they play cards
                  for (const s of [-1, 1]) p.at(s * 0.15, 0.53, 0.35, (q) => insect(q, company, { ...riders[s < 0 ? 0 : 1], beetle: s > 0 }, 'sit'));
                  for (const [dx, turn] of [[-0.06, -0.5], [-0.02, -0.15], [0.03, 0.2], [0.07, 0.5]]) p.at(dx, 0.3, 1, (q) => {
                    q.box(look.pale, -0.02, -0.075, 0.04, 0.06, 0.005, 0.005);
                    q.facet(color, [0, -0.058], [0.009, -0.045], [0, -0.032], [-0.009, -0.045]);
                  }, turn);
                } else if (story === 2) {
                  // Pays double
                  p.at(0, 0.54, 0.44, (q) => insect(q, company, { ...riders[0], build: 1.75, beetle: false, hat: 0 }, 'stand'));
                  for (const [dx, dy] of [[0.27, 0.2], [0.32, 0.26]]) p.ball(company.brass, dx, dy, 0.03, 0.03, 0, 0.006);
                } else {
                  const two = crowdRoll < passengers;
                  if (two && kind !== 2) p.at(-0.1, 0.53, 0.33, (q) => insect(q, company, riders[1]));
                  p.at(two && kind !== 2 ? 0.1 : 0, 0.54, 0.37, (q) => insect(q, company, riders[0]));
                }
              });
            });
            if (story === 1) {
              // Why it is stuck
              hanger.curve(company.rope, 0.026, [[-0.1, -0.02], [0.02, -0.12], [0.1, -0.02], [-0.02, 0.05], [-0.06, -0.08], [0.06, -0.1]]);
            }
          }, (wide - 0.5) * 0.14);
        });
      });
    }

    for (const { row, col, at: [x, y] } of places) {
      if (!shows([x, y], 0.8)) continue;
      const own = nodeAt(row, col, 7);
      const [tint, turn, crowd, waitA, waitB] = rolls(own, 5);
      const crew = forkRand(own);
      const color = pick(company.colors, tint);
      pen.at(x, y, 1, (stop) => {
        const waiting = (dx: number, dy: number, size: number, way: Way, k: number) => {
          const self = insectOf(company, crew);
          if (k < passengers) stop.at(dx, dy, size, (p) => insect(p, company, self, way));
        };
        if (isMoon(row, col)) {
          const cheese = lerpColor(pale, company.flame, 0.45);
          stop.ball(cheese, 0, -0.34, 0.38);
          for (const [cx, cy, r] of [[-0.18, -0.5, 0.06], [0.2, -0.24, 0.075], [0.12, -0.58, 0.035], [-0.24, -0.2, 0.04]]) stop.disc(deep(look, cheese, 0.13), cx, cy, r);
          for (const s of [-1, 1]) stop.arc(look.ink, 0.018, s * 0.1, -0.4, 0.04, 1.1 * Math.PI, 1.9 * Math.PI);
          stop.arc(look.ink, 0.018, 0, -0.36, 0.07, 0.15 * Math.PI, 0.85 * Math.PI);
          waiting(-0.16, -0.67, 0.3, 'stand', waitA * 0.9);
          waiting(0.18, -0.66, 0.27, 'sit', waitB * 0.9);
        } else {
          stop.box(company.wood, -0.36, -0.078, 0.72, 0.045, 0.012);
          stop.at(0, 0, 1.12, (p) => LAMPS[lampOf(col + row * 2)](p, company, color));
          waiting(-0.27, -0.078, 0.31, 'stand', waitA);
          waiting(0.28, -0.078, 0.29, crowd < 0.4 ? 'sleep' : 'sit', waitB * 1.2);
        }
        stop.at(0, 0, 1, (p) => wheel(p, company, R, distinct(sky, [color, pale], 90), turn * TAU));
      });
    }
    for (const ride of rideLater) ride();
    ctx.restore();
  },
};
