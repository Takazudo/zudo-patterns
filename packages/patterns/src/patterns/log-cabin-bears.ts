import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cabinSize', label: 'Cabin Size', min: 0.8, max: 1.12, step: 0.04, defaultValue: 1 },
  { type: 'slider', key: 'logs', label: 'Logs in a Wall', min: 5, max: 10, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'tenants', label: 'Tenants', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.8 }),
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

// ── People, one unit tall, standing on y = 0 ─────────

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

// ── Logs ─────────

const HALF = 0.72;
const WALL = 0.84;

interface Wood {
  look: Look;
  line: string;
  bark: string;
  cut: string;
  moss: string;
  roof: string;
  roofLight: string;
  glow: string;
  iron: string;
  cream: string;
  red: string;
  blue: string;
  gold: string;
  steam: string;
  cloths: readonly string[];
  /** Height of one log */
  thick: number;
  courses: number;
}

type Trace = (c: Ctx) => void;

/** The end of a trunk with its rings */
function logEnd(pen: Pen, w: Wood, x: number, y: number, r: number) {
  pen.ball(w.cut, x, y, r, r, 0, r * 0.36);
  pen.stroke(deep(w.look, w.cut, 0.42), r * 0.13, (c) => {
    for (const k of [0.64, 0.34]) {
      c.moveTo(x + r * k, y);
      c.arc(x, y, r * k, 0, TAU);
    }
    c.moveTo(x + r * 0.3, y - r * 0.3);
    c.lineTo(x + r * 0.8, y - r * 0.62);
  });
}

function trunk(pen: Pen, w: Wood, x0: number, x1: number, y: number, h: number, bark = w.bark, turn = 0) {
  pen.box(bark, x0, y - h / 2, x1 - x0, h, h * 0.42, 0.024);
  pen.line(light(w.look, bark, 0.34), h * 0.15, [x0 + h * 0.5, y - h * 0.24], [x1 - h * 0.5, y - h * 0.24]);
  pen.line(deep(w.look, bark, 0.24), h * 0.17, [x0 + h * 0.5, y + h * 0.28], [x1 - h * 0.5, y + h * 0.28]);
  pen.stroke(deep(w.look, bark, 0.46), 0.012, (c) => {
    const n = Math.max(1, Math.round((x1 - x0) * 3));
    for (let i = 0; i < n; i++) {
      const x = mix(x0 + h, x1 - h * 1.4, (i + ((i * 0.618 + turn) % 1)) / n);
      c.moveTo(x, y + h * 0.03);
      c.lineTo(x + h * 0.5, y + h * 0.05);
    }
  });
}

/** The front wall from the ground up to a number of logs */
function wall(pen: Pen, w: Wood, from: number, to: number, reach = (_: number) => HALF) {
  const t = w.thick;
  for (let i = from; i < to; i++) {
    const r = reach(i);
    const y = -(i + 0.5) * t;
    trunk(pen, w, -r - 0.13, r + 0.13, y, t * 0.96, i % 3 === 1 ? deep(w.look, w.bark, 0.1) : i % 3 === 2 ? light(w.look, w.bark, 0.1) : w.bark, i * 0.37);
  }
  pen.stroke(w.moss, 0.022, (c) => {
    for (let i = from + 1; i < to; i++) {
      const r = Math.min(reach(i), reach(i - 1)) - 0.1;
      for (let k = 0; k < 3; k++) {
        const x = mix(-r, r, (k + ((i * 0.43 + k * 0.29) % 0.7)) / 3);
        c.moveTo(x, -i * t);
        c.lineTo(Math.min(r, x + 0.13 + ((i * 7 + k * 3) % 5) * 0.03), -i * t);
      }
    }
  });
  // The logs of the side walls cross here
  for (let i = from; i < to; i++) for (const m of [-1, 1]) logEnd(pen, w, m * (reach(i) - 0.01), -(i + 1) * t, t * 0.43);
}

function shingles(pen: Pen, w: Wood, trace: Trace, [x0, y0, x1, y1]: Area, lifted = false) {
  pen.form(w.roof, trace, 0.03);
  pen.clip(trace, () => {
    const step = 0.115;
    const rows = Math.ceil((y1 - y0) / step);
    for (let row = rows; row >= 0; row--) {
      const y = y0 + row * step;
      const tone = row % 2 ? w.roof : w.roofLight;
      pen.form(tone, (c) => {
        for (let x = x0 - (row % 2) * 0.065; x < x1 + 0.1; x += 0.13) c.roundRect(x, y - 0.05, 0.13, step + 0.05, [0, 0, 0.05, 0.05]);
      }, 0.018);
    }
  });
  if (lifted) for (let i = 0; i < 9; i++) {
    // Breath comes through the roof
    const a = -FAN + (i / 8) * FAN * 2;
    const far = 0.3 + (i % 3) * 0.13;
    pen.at(Math.sin(a) * far * 1.5, y0 + 0.2 - Math.cos(a) * far, 1, (p) => p.box(i % 2 ? w.roof : w.roofLight, -0.06, -0.07, 0.12, 0.15, [0, 0, 0.05, 0.05], 0.022), a * 1.4);
  }
}
const FAN = 1.15;

function chimney(pen: Pen, w: Wood, x: number, y: number) {
  pen.box(w.iron, x - 0.11, y - 0.34, 0.22, 0.5, 0.02, 0.026);
  for (const [dx, dy, s] of [[-0.05, -0.24, 0.05], [0.04, -0.15, 0.055], [-0.04, -0.05, 0.05], [0.05, 0.04, 0.045]]) pen.ball(light(w.look, w.iron, 0.3), x + dx, y + dy, s, s * 0.7, 0, 0.014);
  pen.box(light(w.look, w.iron, 0.16), x - 0.14, y - 0.38, 0.28, 0.07, 0.02, 0.024);
}

function smoke(pen: Pen, w: Wood, x: number, y: number, size = 1) {
  for (const [dx, dy, r] of [[0, -0.05, 0.05], [0.05, -0.15, 0.075], [-0.01, -0.29, 0.1], [0.09, -0.45, 0.125]]) pen.disc(withAlpha(w.steam, 0.8), x + dx * size, y + dy * size, r * size, r * size * 0.86);
}

/** 0 is a gable of logs, 1 shingles, 2 a meadow, 3 only the beams, 4 shingles that lift */
function roofOf(pen: Pen, w: Wood, kind: number) {
  const top = -w.courses * w.thick;
  if (kind === 0) {
    const n = Math.max(3, Math.round(0.5 / w.thick));
    const reach = (i: number) => HALF - ((i - w.courses + 0.7) / n) * HALF * 0.86;
    wall(pen, w, w.courses, w.courses + n - 1, reach);
    const peak = top - n * w.thick - 0.1;
    for (const m of [-1, 1]) {
      const edge = (from: number, to: number): Dot[] => [[m * -0.03, peak - from], [m * (HALF + 0.3), top + 0.13 - from], [m * (HALF + 0.3), top + 0.13 - to], [m * -0.03, peak - to]];
      pen.poly(w.roofLight, edge(0, 0.12), 0.028);
      pen.line(w.roof, 0.026, ...edge(0.05, 0.05).slice(0, 2));
    }
    logEnd(pen, w, 0, peak - 0.03, 0.08);
    return;
  }
  const slope: Trace = (c) => {
    c.moveTo(-HALF - 0.26, top + 0.07);
    c.lineTo(-HALF + 0.05, top - 0.5);
    c.lineTo(HALF - 0.05, top - 0.5);
    c.lineTo(HALF + 0.26, top + 0.07);
    c.closePath();
  };
  if (kind === 3) {
    for (const x of [-0.6, -0.2, 0.2, 0.6]) {
      pen.line(w.line, 0.09, [x, top], [x * 0.9, top - 0.5]);
      pen.line(light(w.look, w.bark, 0.3), 0.056, [x, top], [x * 0.9, top - 0.5]);
    }
    trunk(pen, w, -0.82, 0.82, top - 0.5, 0.11);
    for (const m of [-1, 1]) logEnd(pen, w, m * 0.84, top - 0.5, 0.06);
    return;
  }
  if (kind === 2) {
    pen.form(w.moss, slope, 0.03);
    pen.stroke(light(w.look, w.moss, 0.35), 0.022, (c) => {
      for (let i = 0; i < 22; i++) {
        const x = -0.74 + ((i * 0.75488) % 1) * 1.44;
        const y = top - 0.03 - ((i * 0.56984) % 1) * 0.4;
        c.moveTo(x - 0.025, y - 0.05);
        c.lineTo(x, y);
        c.lineTo(x + 0.03, y - 0.055);
      }
    });
    for (let i = 0; i < 9; i++) {
      const [x, y] = [-0.68 + i * 0.17, top - 0.12 - ((i * 0.56984) % 1) * 0.32];
      pen.disc([w.cream, w.gold, w.red][i % 3], x, y, 0.034);
      pen.disc(i % 3 === 1 ? w.red : w.gold, x, y, 0.013);
    }
    trunk(pen, w, -HALF - 0.28, HALF + 0.28, top + 0.05, 0.1);
    return;
  }
  shingles(pen, w, slope, [-HALF - 0.3, top - 0.5, HALF + 0.3, top + 0.1], kind === 4);
  trunk(pen, w, -HALF - 0.04, HALF + 0.04, top - 0.51, 0.085);
}

function windowAt(pen: Pen, w: Wood, x: number, y: number, inside?: (p: Pen) => void, wide = 0.38, high = 0.34) {
  const hole: Trace = (c) => c.rect(x - wide / 2, y - high / 2, wide, high);
  pen.form(w.glow, hole, 0.03);
  if (inside) pen.clip(hole, () => pen.at(x, y, 1, inside));
  else {
    pen.line(w.roof, 0.034, [x, y - high / 2], [x, y + high / 2]);
    pen.line(w.roof, 0.034, [x - wide / 2, y], [x + wide / 2, y]);
  }
  for (const [dx, dy, a, b] of [[-wide / 2 - 0.03, -high / 2 - 0.04, 0.06, high + 0.08], [wide / 2 - 0.03, -high / 2 - 0.04, 0.06, high + 0.08], [-wide / 2 - 0.06, high / 2 - 0.02, wide + 0.12, 0.06], [-wide / 2 - 0.06, -high / 2 - 0.05, wide + 0.12, 0.06]]) pen.box(w.roofLight, x + dx, y + dy, a, b, 0.012, 0.018);
}

function door(pen: Pen, w: Wood, x: number, open = false) {
  const arch: Trace = (c) => {
    c.moveTo(x - 0.2, 0);
    c.lineTo(x - 0.2, -0.42);
    c.quadraticCurveTo(x, -0.68, x + 0.2, -0.42);
    c.lineTo(x + 0.2, 0);
    c.closePath();
  };
  pen.form(open ? w.glow : w.roof, arch, 0.075, w.roofLight);
  pen.form(open ? w.glow : w.roof, arch, 0.022);
  if (open) return;
  for (const d of [-0.07, 0.07]) pen.line(deep(w.look, w.roof, 0.3), 0.014, [x + d, 0], [x + d, -0.5]);
  pen.ball(w.gold, x + 0.13, -0.26, 0.026, 0.026, 0, 0.014);
}

// ── Bears ─────────

interface Bear {
  hands: readonly [Dot, Dot];
  /** On the bottom, legs in front */
  sit?: boolean;
  /** Where the head is, from the neck */
  head?: Dot;
  tilt?: number;
  mood?: Mood;
  wear?: 'scarf' | 'apron' | 'cap' | 'shirt' | 'none';
  held?: (pen: Pen) => void;
}

function bearHead(pen: Pen, w: Wood, fur: string, mood: Mood = 'smile', cap?: string) {
  const { look } = w;
  const nose = light(look, fur, 0.46);
  for (const [x, y] of [[-0.17, -0.17], [0.13, -0.2]]) {
    pen.ball(fur, x, y, 0.085, 0.085, 0, 0.026);
    pen.disc(nose, x, y, 0.042);
  }
  pen.ball(fur, 0, 0, 0.245, 0.215, 0, 0.028);
  pen.ball(nose, 0.13, 0.07, 0.135, 0.1, 0, 0.022);
  pen.disc(w.line, 0.19, 0.015, 0.05, 0.036);
  const lid = lightness(fur) < 2.6 ? w.cream : w.line;
  for (const x of [0.0, 0.15]) {
    if (mood === 'laugh' || mood === 'shut') pen.arc(lid, 0.022, x, -0.055, 0.03, Math.PI + 0.2, TAU - 0.2);
    else if (mood === 'sleep') pen.arc(lid, 0.022, x, -0.075, 0.032, 0.2, Math.PI - 0.2);
    else pen.disc(lid, x, -0.065, 0.022, 0.028);
  }
  if (mood === 'open' || mood === 'laugh') pen.disc(w.line, 0.14, 0.115, 0.05, 0.042);
  else pen.arc(w.line, 0.02, 0.14, 0.07, 0.055, 0.3, Math.PI - 0.3);
  if (cap) {
    pen.form(cap, (c) => {
      c.moveTo(-0.2, -0.11);
      c.quadraticCurveTo(-0.16, -0.32, 0.03, -0.32);
      c.quadraticCurveTo(0.2, -0.3, 0.21, -0.12);
      c.closePath();
    }, 0.024);
    pen.ball(w.cream, 0.02, -0.34, 0.055, 0.055, 0, 0.02);
    pen.line(w.cream, 0.05, [-0.19, -0.12], [0.2, -0.12]);
  }
}

/** A bear about one unit tall on y = 0 who looks to the right */
function drawBear(pen: Pen, w: Wood, fur: string, cloth: string, pose: Bear) {
  const { look } = w;
  const { hands, sit = false, head = [0.05, -0.79], tilt = 0, mood, wear = 'none', held } = pose;
  const far = deep(look, fur, 0.2);
  const belly = light(look, fur, 0.26);
  const drop = sit ? 0.12 : 0;
  const arm = (i: 0 | 1, from: Dot) => {
    const to: Dot = [hands[i][0], hands[i][1] + drop];
    const sag: Dot = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2 + 0.05];
    pen.limb(wear === 'shirt' ? (i ? cloth : deep(look, cloth, 0.2)) : i ? fur : far, [from, sag, to], [0.088, 0.078, 0.066], 0.026);
    pen.ball(i ? fur : far, to[0], to[1], 0.07, 0.065, 0, 0.022);
  };
  pen.ball(far, -0.27, -0.22 + drop, 0.06, 0.055, 0, 0.022);
  arm(0, [0.1, -0.56 + drop]);
  if (!sit) for (const [x, tone] of [[0.12, far], [-0.1, fur]] as const) {
    pen.limb(tone, [[x, -0.2], [x + 0.02, -0.05]], [0.11, 0.09], 0.026);
    pen.ball(tone, x + 0.05, -0.035, 0.11, 0.045, 0, 0.022);
  }
  const body: Trace = (c) => {
    c.moveTo(-0.1, -0.66 + drop);
    c.bezierCurveTo(-0.38, -0.56 + drop, -0.36, -0.08 + drop, -0.04, -0.1 + drop);
    c.bezierCurveTo(0.34, -0.06 + drop, 0.34, -0.52 + drop, 0.15, -0.66 + drop);
    c.closePath();
  };
  pen.form(wear === 'shirt' ? cloth : fur, body, 0.028);
  if (wear === 'shirt') pen.clip(body, () => {
    for (const x of [-0.2, -0.02, 0.16]) pen.line(withAlpha(w.line, 0.3), 0.05, [x, -0.7 + drop], [x, 0]);
    for (const y of [-0.52, -0.34, -0.16]) pen.line(withAlpha(w.cream, 0.5), 0.034, [-0.4, y + drop], [0.4, y + drop]);
  });
  else pen.ball(belly, 0.07, -0.33 + drop, 0.16, 0.2, 0, 0);
  if (wear === 'apron') {
    pen.box(cloth, -0.08, -0.5 + drop, 0.32, 0.4, [0.02, 0.02, 0.08, 0.08], 0.022);
    pen.flat(w.cream, 0.0, -0.32 + drop, 0.16, 0.1, 0.02);
  }
  if (sit) for (const [x, tone] of [[0.16, far], [0.08, fur]] as const) {
    pen.limb(tone, [[x - 0.06, -0.08], [x + 0.2, -0.06]], [0.1, 0.08], 0.026);
    pen.ball(tone, x + 0.27, -0.09, 0.055, 0.09, 0, 0.024);
  }
  pen.at(head[0], head[1] + drop, 1, (p) => bearHead(p, w, fur, mood, wear === 'cap' ? cloth : undefined), tilt);
  if (wear === 'scarf') {
    pen.limb(cloth, [[-0.13, -0.6 + drop], [0.04, -0.56 + drop], [0.2, -0.6 + drop]], [0.05, 0.055, 0.05], 0.022);
    pen.limb(cloth, [[-0.1, -0.58 + drop], [-0.16, -0.38 + drop]], [0.05, 0.055], 0.022);
  }
  arm(1, [-0.08, -0.55 + drop]);
  if (held) pen.at(hands[1][0], hands[1][1] + drop, 1, held);
}

function beaver(pen: Pen, w: Wood, fur: string) {
  pen.form(deep(w.look, fur, 0.4), (c) => c.ellipse(-0.3, -0.07, 0.24, 0.09, 0.25, 0, TAU), 0.028);
  pen.stroke(fur, 0.016, (c) => {
    for (const x of [-0.42, -0.32, -0.22]) {
      c.moveTo(x, -0.15);
      c.lineTo(x + 0.06, -0.02);
    }
  });
  pen.ball(fur, 0, -0.22, 0.18, 0.23, 0, 0.03);
  pen.ball(fur, 0.05, -0.5, 0.17, 0.15, 0, 0.03);
  pen.ball(fur, -0.07, -0.62, 0.05, 0.05, 0, 0.024);
  pen.ball(light(w.look, fur, 0.35), 0.15, -0.45, 0.09, 0.065, 0, 0.022);
  pen.box(w.cream, 0.13, -0.41, 0.075, 0.085, 0.01, 0.018);
  pen.disc(w.line, 0.21, -0.48, 0.034, 0.028);
  pen.disc(w.line, 0.08, -0.55, 0.022);
  pen.form(w.gold, (c) => {
    c.moveTo(-0.13, -0.58);
    c.quadraticCurveTo(-0.08, -0.76, 0.07, -0.75);
    c.quadraticCurveTo(0.2, -0.72, 0.21, -0.59);
    c.closePath();
  }, 0.026);
  pen.line(w.line, 0.03, [-0.17, -0.58], [0.28, -0.585]);
  pen.limb(fur, [[-0.03, -0.32], [0.2, -0.3]], [0.055, 0.04], 0.024);
  // A magnifying glass for the joints
  pen.line(w.line, 0.05, [0.22, -0.28], [0.28, -0.38]);
  pen.ball(withAlpha(w.cream, 0.6), 0.33, -0.47, 0.1, 0.1, 0, 0.034);
}

// ── What happens ─────────

interface Plot {
  pen: Pen;
  w: Wood;
  top: number;
  furs: readonly string[];
  /** Some of the tenants are away */
  home: (n: number) => boolean;
  bear: (n: number, x: number, y: number, pose: Bear, mirror?: boolean, size?: number) => void;
}

const FULL = 0.72;
const CUB = 0.46;

interface Cabin {
  roof: number;
  done: number;
  chimney?: boolean;
  wall?: (plot: Plot) => void;
  above?: (plot: Plot) => void;
  yard: (plot: Plot) => void;
}

const CABINS: readonly Cabin[] = [
  {
    // The next trunk goes up
    roof: 9,
    done: 0.62,
    wall: ({ pen, w }) => {
      pen.flat(w.line, -0.17, -0.38, 0.34, 0.38);
      for (const x of [-0.19, 0.19]) pen.box(light(w.look, w.bark, 0.3), x - 0.035, -0.42, 0.07, 0.42, 0.01, 0.02);
    },
    yard: ({ pen, w, top, furs, home, bear }) => {
      const y = top * 0.62 - 0.32;
      if (home(2)) pen.at(0.0, top * 0.62 + 0.02, 0.62, (p) => beaver(p, w, furs[2]));
      pen.at(0, y + 0.02, 1, (p) => {
        trunk(p, w, -0.9, 0.9, 0, 0.15);
        for (const m of [-1, 1]) logEnd(p, w, m * 0.92, 0, 0.082);
      }, -0.05);
      bear(0, -0.88, 0.06, { hands: [[0.18, -1.05], [0.02, -1.1]], mood: 'puff', wear: 'shirt', tilt: -0.2 });
      bear(1, 0.88, 0.06, { hands: [[0.16, -0.94], [0.0, -1.0]], mood: 'open', wear: 'cap', tilt: -0.2 }, true);
    },
  },
  {
    // Round or square?
    roof: 0,
    done: 1,
    wall: ({ pen, w }) => pen.box(w.line, -0.2, -0.66, 0.4, 0.32, 0.01, 0.05),
    yard: ({ pen, w, bear }) => {
      bear(0, -0.5, 0.12, { hands: [[0.36, -0.62], [0.38, -0.32]], mood: 'open', wear: 'scarf', tilt: -0.08 });
      bear(1, 0.5, 0.12, { hands: [[0.36, -0.62], [0.38, -0.32]], mood: 'open', wear: 'shirt', tilt: -0.08 }, true);
      pen.at(0, -0.24, 1, (p) => {
        p.ball(w.glow, 0, 0, 0.24, 0.24, 0, 0.13);
        p.stroke(w.roofLight, 0.075, (c) => c.arc(0, 0, 0.25, 0, TAU));
        p.line(w.roofLight, 0.045, [0, -0.24], [0, 0.24]);
        p.line(w.roofLight, 0.045, [-0.24, 0], [0.24, 0]);
      });
    },
  },
  {
    // Soup for everybody
    roof: 2,
    done: 1,
    chimney: true,
    wall: ({ pen, w }) => {
      door(pen, w, -0.4);
      windowAt(pen, w, 0.3, -0.52);
    },
    yard: ({ pen, w, bear }) => {
      bear(0, -0.36, 0.14, { hands: [[0.3, -0.5], [0.36, -0.66]], wear: 'apron', mood: 'shut', held: (p) => {
        p.line(w.line, 0.06, [-0.04, -0.08], [0.17, 0.36]);
        p.line(w.roofLight, 0.034, [-0.04, -0.08], [0.17, 0.36]);
      } });
      pen.poly(w.gold, [[-0.12, 0.17], [-0.06, 0.03], [0, 0.1], [0.06, 0.0], [0.12, 0.1], [0.18, 0.04], [0.22, 0.17]], 0.02);
      pen.form(w.iron, (c) => {
        c.moveTo(-0.17, -0.2);
        c.bezierCurveTo(-0.22, 0.12, 0.32, 0.12, 0.27, -0.2);
        c.closePath();
      }, 0.028);
      pen.ball(w.red, 0.05, -0.2, 0.22, 0.05, 0, 0.024);
      for (const [x, y] of [[-0.05, -0.21], [0.07, -0.19], [0.14, -0.21]]) pen.disc(w.gold, x, y, 0.024, 0.014);
      smoke(pen, w, 0.05, -0.25, 0.7);
      bear(1, 0.58, 0.14, { hands: [[0.26, -0.44], [0.3, -0.4]], wear: 'scarf', mood: 'laugh', held: (p) => p.form(w.blue, (c) => {
        c.moveTo(-0.13, -0.05);
        c.quadraticCurveTo(0, 0.18, 0.13, -0.05);
        c.closePath();
      }, 0.026) }, true, CUB * 1.1);
    },
  },
  {
    // The quilt is out
    roof: 1,
    done: 1,
    chimney: true,
    wall: ({ pen, w }) => {
      windowAt(pen, w, -0.36, -0.52);
      door(pen, w, 0.36);
    },
    yard: ({ pen, w, bear }) => {
      const rope: Dot[] = [[-0.95, -0.62], [-0.45, -0.54], [0.2, -0.56]];
      for (const x of [-0.95, 0.2]) trunkPost(pen, w, x);
      pen.curve(w.line, 0.024, rope);
      const quilt: Trace = (c) => {
        c.moveTo(-0.8, -0.59);
        c.quadraticCurveTo(-0.45, -0.52, -0.12, -0.55);
        c.lineTo(-0.1, -0.05);
        c.quadraticCurveTo(-0.45, 0.02, -0.82, -0.08);
        c.closePath();
      };
      pen.form(w.cream, quilt, 0.03);
      pen.clip(quilt, () => {
        for (let r = 0; r < 4; r++) for (let q = 0; q < 5; q++) {
          const [x, y] = [-0.83 + q * 0.15, -0.6 + r * 0.155];
          const color = w.cloths[(q * 2 + r * 3) % w.cloths.length];
          if ((q + r) % 2) pen.facet(color, [x, y], [x + 0.15, y], [x, y + 0.155]);
          else pen.facet(color, [x + 0.075, y + 0.01], [x + 0.14, y + 0.078], [x + 0.075, y + 0.145], [x + 0.01, y + 0.078]);
        }
        pen.stroke(withAlpha(w.line, 0.4), 0.01, (c) => {
          for (let q = 1; q < 5; q++) {
            c.moveTo(-0.83 + q * 0.15, -0.65);
            c.lineTo(-0.83 + q * 0.15, 0.05);
          }
        });
      });
      for (const x of [-0.72, -0.2]) pen.box(w.gold, x - 0.018, -0.63, 0.036, 0.11, 0.01, 0.014);
      bear(0, 0.16, 0.14, { hands: [[0.3, -0.78], [0.36, -0.92]], wear: 'apron', tilt: -0.14 }, true);
      bear(1, 0.68, 0.16, { hands: [[0.25, -0.5], [0.24, -0.44]], sit: true, mood: 'laugh', wear: 'cap' }, true, CUB);
    },
  },
  {
    // The warmest chair of the house
    roof: 1,
    done: 1,
    wall: ({ pen, w }) => {
      door(pen, w, 0);
      for (const x of [-0.45, 0.45]) windowAt(pen, w, x, -0.52, undefined, 0.26, 0.3);
    },
    above: ({ pen, w, top, bear }) => {
      chimney(pen, w, 0.24, top - 0.42);
      for (const m of [-1, 1]) smoke(pen, w, 0.24 + m * 0.26, top - 0.72, 0.8);
      bear(0, 0.24, top - 0.76, { hands: [[0.22, -0.5], [0.24, -0.46]], sit: true, mood: 'shut', wear: 'scarf', held: (p) => {
        p.box(w.blue, -0.02, -0.12, 0.15, 0.14, 0.03, 0.024);
        p.arc(w.blue, 0.03, 0.14, -0.05, 0.04, -1.4, 1.4);
      } }, false, 0.62);
    },
    yard: ({ pen, w, bear }) => {
      // The axe is on its way
      stump(pen, w, 0.6, 0.16, 0.15);
      pen.box(w.cut, 0.53, -0.2, 0.14, 0.22, 0.02, 0.024);
      bear(1, 0.16, 0.16, { hands: [[-0.22, -1.06], [-0.32, -1.0]], wear: 'shirt', mood: 'puff', held: (p) => p.at(0, 0, 1, (q) => {
        q.line(w.line, 0.07, [0.16, 0.06], [-0.4, -0.14]);
        q.line(w.roofLight, 0.042, [0.16, 0.06], [-0.4, -0.14]);
        q.poly(w.iron, [[-0.36, -0.19], [-0.46, -0.21], [-0.55, 0.06], [-0.32, 0.03]], 0.026);
      }) });
      bear(2, -0.66, 0.14, { hands: [[0.22, -0.4], [0.3, -0.36]], mood: 'open', wear: 'scarf', held: (p) => {
        for (const [dx, dy] of [[0, 0], [0.02, -0.11]]) logEnd(p, w, dx, dy, 0.065);
      } }, false, CUB);
    },
  },
  {
    // One sleeps, the roof does not
    roof: 4,
    done: 1,
    wall: ({ pen, w, furs }) => {
      door(pen, w, -0.44);
      windowAt(pen, w, 0.24, -0.46, (p) => {
        p.blob(w.red, [[0.0, 0.3], [0.02, 0.0], [0.16, -0.12], [0.36, 0.0], [0.4, 0.3]], 0.024);
        p.box(w.cream, -0.29, 0.0, 0.36, 0.14, 0.06, 0.022);
        p.at(-0.1, 0.0, 0.72, (q) => bearHead(q, w, furs[0], 'sleep'), -0.45);
      }, 0.62, 0.42);
      for (const [x, y, r] of [[0.0, -1.05, 0.05], [0.12, -1.2, 0.07]]) pen.disc(withAlpha(w.steam, 0.7), x, y, r);
    },
    yard: ({ bear }) => {
      bear(1, 0.7, 0.14, { hands: [[0.2, -0.86], [-0.14, -0.84]], mood: 'shut', wear: 'scarf' }, true);
      bear(2, 0.12, 0.18, { hands: [[0.2, -0.86], [-0.14, -0.84]], mood: 'open', wear: 'none' }, true, CUB);
    },
  },
  {
    // Beams, honey and a long saw
    roof: 3,
    done: 1,
    wall: ({ pen, w }) => {
      pen.box(w.line, -0.62, -0.7, 0.32, 0.3, 0.01, 0.05);
      door(pen, w, 0.36, true);
    },
    above: ({ pen, w, top, bear }) => {
      bear(0, -0.3, top - 0.52, { hands: [[0.24, -0.42], [0.18, -0.72]], sit: true, mood: 'laugh', wear: 'cap' }, false, 0.58);
      pen.box(w.gold, -0.2, top - 0.72, 0.15, 0.16, 0.04, 0.026);
      pen.box(w.cream, -0.21, top - 0.75, 0.17, 0.045, 0.015, 0.02);
    },
    yard: ({ pen, w, bear }) => {
      for (const x of [-0.24, 0.24]) for (const m of [-1, 1]) pen.line(w.line, 0.05, [x - m * 0.1, 0.18], [x + m * 0.09, -0.16]);
      trunk(pen, w, -0.44, 0.44, -0.14, 0.17);
      logEnd(pen, w, 0.46, -0.14, 0.095);
      bear(1, -0.68, 0.14, { hands: [[0.34, -0.42], [0.36, -0.36]], mood: 'puff', wear: 'shirt', tilt: 0.1 });
      bear(2, 0.7, 0.14, { hands: [[0.36, -0.44], [0.38, -0.4]], mood: 'puff', wear: 'apron', tilt: -0.05 }, true);
      const teeth = Array.from({ length: 17 }, (_, i): Dot => [-0.4 + i * 0.05, i % 2 ? -0.08 : -0.13]);
      pen.poly(light(w.look, w.iron, 0.5), [[-0.4, -0.2], [0, -0.25], [0.4, -0.2], ...teeth.reverse()], 0.022);
    },
  },
  {
    // The plan had a smaller bear in mind
    roof: 0,
    done: 1,
    wall: ({ pen, w }) => {
      door(pen, w, 0.1, true);
      windowAt(pen, w, -0.46, -0.52, undefined, 0.28, 0.3);
    },
    yard: ({ pen, w, furs, home, bear }) => {
      bear(0, 0.1, 0.03, { hands: [[-0.33, -0.42], [0.36, -0.46]], head: [0.02, -0.8], mood: 'open', wear: 'scarf' }, false, 0.78);
      for (const m of [-1, 1]) for (const y of [-0.5, -0.62]) pen.line(w.cream, 0.022, [0.1 + m * 0.34, y], [0.1 + m * 0.42, y - 0.04]);
      bear(1, 0.62, 0.18, { hands: [[0.28, -0.54], [0.3, -0.48]], mood: 'puff', wear: 'cap', tilt: -0.1 }, true, CUB);
      if (home(2)) pen.at(-0.6, 0.16, 0.62, (p) => beaver(p, w, furs[2]));
    },
  },
];

function stump(pen: Pen, w: Wood, x: number, y: number, r: number) {
  pen.form(w.bark, (c) => {
    c.moveTo(x - r, y - r * 1.2);
    c.quadraticCurveTo(x - r, y - r * 0.2, x - r * 1.35, y);
    c.lineTo(x + r * 1.35, y);
    c.quadraticCurveTo(x + r, y - r * 0.2, x + r, y - r * 1.2);
    c.closePath();
  }, 0.026);
  pen.ball(w.cut, x, y - r * 1.2, r, r * 0.38, 0, 0.026);
  pen.stroke(deep(w.look, w.cut, 0.42), 0.014, (c) => {
    for (const k of [0.64, 0.3]) {
      c.moveTo(x + r * k, y - r * 1.2);
      c.ellipse(x, y - r * 1.2, r * k, r * 0.38 * k, 0, 0, TAU);
    }
  });
}

function trunkPost(pen: Pen, w: Wood, x: number) {
  pen.line(w.line, 0.075, [x, 0.14], [x, -0.7]);
  pen.line(light(w.look, w.bark, 0.2), 0.045, [x, 0.14], [x, -0.7]);
}

function fir(pen: Pen, w: Wood, green: string, tall: number) {
  pen.flat(w.line, -0.05, -0.2, 0.1, 0.26);
  for (let i = 0; i < 4; i++) {
    const [y, half] = [-0.12 - i * tall * 0.21, 0.36 - i * 0.075];
    pen.form(i % 2 ? green : deep(w.look, green, 0.14), (c) => {
      c.moveTo(0, y - tall * 0.42);
      c.quadraticCurveTo(half * 0.4, y - tall * 0.12, half, y);
      c.quadraticCurveTo(0, y + 0.09, -half, y);
      c.quadraticCurveTo(-half * 0.4, y - tall * 0.12, 0, y - tall * 0.42);
    }, 0.026);
  }
}

// scheme-mode: semantic — bg tints the forest, foregrounds for bark, fur, moss and quilts
export const logCabinBears: PatternGenerator = {
  name: 'log-cabin-bears',
  displayName: 'Log Cabin Bears',
  description:
    'Bears build log cabins and live in them. They lift trunks, argue about a round window, cook soup, hang out a quilt and get stuck in the door. One uses the chimney as a chair, one snores so that the shingles lift, and a beaver checks the joints.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cabinSize = getParam(options, paramDefs, 'cabinSize');
    const logs = Math.round(getParam(options, paramDefs, 'logs'));
    const tenants = getParam(options, paramDefs, 'tenants');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.26, 76);
    const [slideX, slideY, firstCabin, firstGround, ...shuffle] = rolls(forkRand(rand), 4 + CABINS.length);
    const placeAt = forkPlaces(rand);
    const order = CABINS.map((_, i) => i).sort((a, b) => shuffle[a] - shuffle[b]);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.024);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.34, 1.78];
    const tone = (level: number) => toned(look, look.brights[0], level);
    const wash = (hue: number, level: number, plain: number) => (single ? tone(plain) : near(look, hue, level));
    const line = lerpColor(ink, night ? bg : pale, 0.04);
    const cream = lerpColor(pale, bg, night ? 0 : 0.02);
    const barks = [wash(32, 0.6, 0.62), wash(18, 0.48, 0.5), lerpColor(wash(40, 0.66, 0.7), lerpColor(ink, pale, 0.6), 0.45), wash(36, 0.7, 0.74)];
    const roofs = [wash(8, 0.42, 0.34), wash(210, 0.42, 0.4), wash(150, 0.4, 0.3), wash(280, 0.42, 0.44)];
    const furs = [wash(24, 0.32, 0.26), lerpColor(ink, wash(24, 0.4, 0.3), 0.3), wash(28, 0.56, 0.52), lerpColor(wash(38, 0.8, 0.86), pale, 0.4), lerpColor(ink, pale, 0.52)];
    const cloths = single ? [tone(0.4), tone(0.62), tone(0.8), tone(0.26)] : look.brights.map((color) => toned(look, color, 0.54));
    const grounds = single ? [tone(night ? 0.3 : 0.66), tone(night ? 0.36 : 0.74)] : [140, 90, 190].map((hue) => (night ? lerpColor(near(look, hue, 0.3), bg, 0.35) : lerpColor(near(look, hue, 0.7), pale, 0.22)));
    const base: Omit<Wood, 'bark' | 'roof' | 'roofLight'> = {
      look, line, cream,
      cut: lerpColor(wash(38, 0.8, 0.86), pale, 0.25),
      moss: wash(130, 0.5, 0.46),
      glow: lerpColor(wash(46, 0.8, 0.88), pale, 0.15),
      iron: lerpColor(ink, pale, 0.34),
      red: wash(6, 0.5, 0.42),
      blue: wash(210, 0.56, 0.58),
      gold: wash(46, 0.74, 0.78),
      steam: lerpColor(pale, bg, night ? 0.2 : 0),
      cloths,
      thick: WALL / logs,
      courses: logs,
    };

    const offY = (slideY - 0.5) * 0.6 + 0.62;
    const start = Math.floor(firstCabin * CABINS.length);
    for (let row = Math.floor((-halfY - offY - 0.6) / down); row <= Math.ceil((halfY - offY + 1.7) / down); row++) {
      const y = offY + row * down;
      const offX = (slideX + (wrap(row, 2) ? 0.5 : 0)) * across;
      const [from, to] = [Math.floor((-halfX - offX - 1.4) / across), Math.ceil((halfX - offX + 1.4) / across)];
      const ground = grounds[wrap(row + Math.floor(firstGround * 3), grounds.length)];
      const shore = (x: number) => y - 0.32 + Math.sin(x * 1.1 + row * 2.3) * 0.07 + Math.sin(x * 2.7 + row) * 0.03;
      // Firs far away, then the hill
      const far = lerpColor(grounds[wrap(row - 1 + Math.floor(firstGround * 3), grounds.length)], night ? pale : wash(150, 0.4, 0.36), night ? 0.1 : 0.4);
      for (let col = from; col <= to; col++) {
        const luck = rolls(placeAt(row, col, 1), 8);
        pen.form(far, (c) => {
          for (let i = 0; i < 6; i++) {
            const x = offX + (col + (i + luck[i] * 0.6) / 6) * across;
            const h = 0.6 + luck[(i + 3) % 8] * 0.5;
            c.moveTo(x - 0.22, shore(x) + 0.12);
            c.lineTo(x, shore(x) - h);
            c.lineTo(x + 0.22, shore(x) + 0.12);
            c.closePath();
          }
        }, 0);
      }
      pen.form(ground, (c) => {
        c.moveTo(-halfX - 0.3, y + down + 0.4);
        for (let i = Math.floor((-halfX - 0.3) / 0.16); i * 0.16 <= halfX + 0.4; i++) c.lineTo(i * 0.16, shore(i * 0.16));
        c.lineTo(halfX + 0.5, y + down + 0.4);
        c.closePath();
      }, 0.026, line);
      const tuft = lerpColor(ground, night ? pale : wash(130, 0.44, 0.4), night ? 0.2 : 0.5);
      for (let col = from; col <= to; col++) {
        const luck = rolls(placeAt(row, col, 2), 24);
        const x = offX + (col + 0.5) * across;
        const own: Wood = { ...base, bark: barks[wrap(col + row, barks.length)], roof: ink, roofLight: pale };
        const green = single ? tone(0.36 + luck[0] * 0.1) : near(look, 140, 0.4 + luck[0] * 0.14);
        for (const [i, dx] of [-0.12, 0.16].entries()) if (luck[1 + i] < 0.86) {
          const fx = x + dx + (luck[3 + i] - 0.5) * 0.1;
          pen.at(fx, shore(fx) + 0.08 + i * 0.12, 1, (p) => fir(p, own, green, 0.92 + luck[5 + i] * 0.4));
        }
        for (let i = 0; i < 7; i++) {
          const [tx, ty] = [offX + (col + luck[8 + i]) * across, y + 0.1 + luck[15 + i] * 0.5];
          pen.stroke(tuft, 0.024, (c) => {
            c.moveTo(tx - 0.04, ty - 0.07);
            c.lineTo(tx, ty);
            c.lineTo(tx + 0.045, ty - 0.08);
          });
        }
        // Between the houses
        if (luck[22] < 0.5) {
          stump(pen, own, x, y + 0.3, 0.13);
          if (luck[23] < 0.6) {
            pen.line(line, 0.06, [x + 0.02, y + 0.12], [x + 0.2, y - 0.16]);
            pen.line(own.cut, 0.034, [x + 0.02, y + 0.12], [x + 0.2, y - 0.16]);
            pen.poly(base.iron, [[x - 0.06, y + 0.13], [x + 0.0, y + 0.02], [x + 0.09, y + 0.07], [x + 0.03, y + 0.17]], 0.02);
          }
        } else {
          for (const [i, [dx, dy, s]] of ([[-0.12, 0.3, 0.12], [0.07, 0.33, 0.09], [0.2, 0.27, 0.075]] as const).entries()) {
            pen.box(cream, x + dx - s * 0.3, y + dy - s, s * 0.6, s, 0.02, 0.02);
            pen.form(i === 1 ? base.gold : base.red, (c) => {
              c.ellipse(x + dx, y + dy - s, s, s * 0.86, 0, Math.PI, 0);
              c.closePath();
            }, 0.022);
            for (const k of [-0.45, 0.1, 0.5]) pen.disc(cream, x + dx + k * s, y + dy - s * (1.35 + (k === 0.1 ? 0.2 : 0)), s * 0.13);
          }
        }
      }

      for (let col = from; col <= to; col++) {
        const luck = rolls(placeAt(row, col, 3), 16);
        const kind = CABINS[order[wrap(col + row * 3 + start, CABINS.length)]];
        const paint = pick(roofs, luck[0]);
        const w: Wood = { ...base, bark: barks[wrap(col * 3 + row + Math.floor(luck[1] * 2), barks.length)], roof: paint, roofLight: light(look, paint, 0.3) };
        const first = Math.floor(luck[2] * furs.length);
        const own = [0, 1, 2].map((n) => distinct(w.bark, furs.map((_, i) => furs[wrap(first + n * 2 + i, furs.length)]), 60));
        const home = (n: number) => luck[4 + n] < tenants;
        pen.at(offX + col * across, y, cabinSize, (p) => {
          const plot: Plot = {
            pen: p, w, top: -WALL, furs: own, home,
            bear: (n, x, by, pose, mirror = false, size = FULL) => {
              if (!home(n)) return;
              p.at(x, by, size, (q) => drawBear(q, w, own[n], distinct(own[n], [pick(cloths, luck[8 + n]), ...cloths, cream], 95), pose), 0, mirror, 0.034);
            },
          };
          p.disc(withAlpha(line, 0.2), 0, 0.03, 1.02, 0.12);
          wall(p, w, 0, Math.max(3, Math.round(logs * kind.done)));
          if (kind.chimney) {
            chimney(p, w, -0.36, -WALL - 0.42);
            smoke(p, w, -0.36, -WALL - 0.8);
          }
          if (kind.roof < 9) roofOf(p, w, kind.roof);
          kind.wall?.(plot);
          kind.above?.(plot);
          kind.yard(plot);
        }, 0, luck[3] < 0.5);
      }
    }
    ctx.restore();
  },
};
