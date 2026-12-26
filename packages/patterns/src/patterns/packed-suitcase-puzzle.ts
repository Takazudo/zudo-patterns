import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'caseSize', label: 'Suitcase Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'packing', label: 'Careless Packing', min: 0, max: 1, step: 0.05, defaultValue: 0.35 },
  { type: 'slider', key: 'travellers', label: 'Travellers', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.75 }),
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
 * Things shrink more slowly than the granularity grows and hardly below `smallest`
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

/** How far two colours lie from each other, 0 to 441 */
function apart(one: string, other: string): number {
  const [a, b] = [hexToRgb(one), hexToRgb(other)];
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** The first colour that is easy to tell from `base`, by hue or by brightness */
const distinct = (base: string, candidates: readonly string[], far = 105): string => candidates.find((color) => apart(base, color) >= far) ?? contrastingColor(base, candidates);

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

// ── What goes into a suitcase. The pen stands in the middle of a cell of w by h. ─────────

interface Kit {
  look: Look;
  /** Bottom of the suitcase */
  floor: string;
  /** Strong colours, one after the other, that differ from the bottom of the suitcase */
  any: (k: number) => string;
  tone: (hue: number, level: number) => string;
  steel: string;
  gold: string;
  wood: string;
  /** Somebody travels with the luggage */
  company: boolean;
  skin: string;
}
type Fill = (pen: Pen, w: number, h: number, kit: Kit) => void;
type Cell = readonly [x: number, y: number, w: number, h: number, fill: Fill];

/** An invented print on a piece of cloth of w by h around the origin */
function print(pen: Pen, kind: number, w: number, h: number, mark: string) {
  const [l, t] = [-w / 2, -h / 2];
  if (kind === 1) for (let y = t + 0.03; y < h / 2; y += 0.052) pen.flat(mark, l, y, w, 0.022);
  if (kind === 2) for (let j = 0; t + 0.03 + j * 0.05 < h / 2; j++) for (let i = 0; l + 0.03 + i * 0.056 < w / 2 + 0.03; i++) pen.disc(mark, l + 0.03 + i * 0.056 - (j % 2) * 0.028, t + 0.03 + j * 0.05, 0.011);
  if (kind === 3) {
    for (let x = l + 0.03; x < w / 2; x += 0.07) pen.flat(withAlpha(mark, 0.6), x, t, 0.028, h);
    for (let y = t + 0.03; y < h / 2; y += 0.07) pen.flat(withAlpha(mark, 0.6), l, y, w, 0.028);
  }
  if (kind === 4) for (let x = l + 0.024; x < w / 2; x += 0.05) pen.flat(mark, x, t, 0.02, h);
  if (kind === 5) for (let y = t + 0.035; y < h / 2 + 0.03; y += 0.06) pen.line(mark, 0.013, ...Array.from({ length: Math.ceil(w / 0.036) + 2 }, (_, i): Dot => [l + i * 0.036, y + (i % 2 ? 0.024 : 0)]));
  if (kind === 6) for (let j = 0; t + 0.05 + j * 0.085 < h / 2 + 0.03; j++) for (let i = 0; l + 0.05 + i * 0.1 < w / 2 + 0.05; i++) {
    const [x, y] = [l + 0.05 + i * 0.1 - (j % 2) * 0.05, t + 0.05 + j * 0.085];
    pen.facet(mark, [x, y - 0.03], [x + 0.022, y], [x, y + 0.03], [x - 0.022, y]);
  }
}

/** Folded cloth: the edges of the layers show at the bottom */
const cloth = (k: number, kind = 0): Fill => (pen, w, h, { any, look }) => {
  const color = any(k);
  const mark = distinct(color, [any(k + 2), light(look, color, 0.6), look.pale, look.ink], 80);
  for (const i of [2, 1]) pen.box(deep(look, color, 0.1 * i), -w / 2 + 0.006, -h / 2 + i * 0.016, w - 0.012, h - 0.036, 0.026);
  const top = (c: Ctx) => c.roundRect(-w / 2 + 0.006, -h / 2 + 0.006, w - 0.012, h - 0.05, 0.026);
  pen.form(color, top);
  pen.clip(top, () => {
    print(pen, kind, w, h, mark);
    pen.flat(withAlpha(look.ink, 0.13), w / 2 - 0.045, -h / 2, 0.05, h);
  });
  pen.curve(deep(look, color, 0.4), 0.009, [[-w / 2 + 0.04, h / 2 - 0.075], [0, h / 2 - 0.066], [w / 2 - 0.05, h / 2 - 0.075]]);
};

const shirt = (k: number, kind = 0): Fill => (pen, w, h, kit) => {
  const { any, look } = kit;
  cloth(k, kind)(pen, w, h, kit);
  const color = any(k);
  const t = -h / 2;
  const collar = light(look, color, 0.45);
  pen.disc(deep(look, color, 0.5), 0, t + 0.035, 0.05, 0.03);
  for (const side of [-1, 1]) pen.poly(collar, [[0, t + 0.075], [side * 0.036, t + 0.008], [side * 0.09, t + 0.022], [side * 0.07, t + 0.1]], 0.01);
  for (let y = t + 0.12; y < h / 2 - 0.09; y += 0.06) pen.disc(distinct(color, [look.pale, look.ink], 80), 0, y, 0.0095);
};

/** Socks, rolled up in pairs */
const socks = (k: number): Fill => (pen, w, h, { any, look }) => {
  const cols = Math.max(1, Math.round(w / 0.13));
  const rows = Math.max(1, Math.round(h / 0.13));
  const r = Math.min(w / cols, h / rows) * 0.5;
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const [x, y] = [-w / 2 + (i + 0.5) * (w / cols), -h / 2 + (j + 0.5) * (h / rows)];
    const color = any(k + i + j * 2);
    pen.ball(color, x, y, Math.min(r * 1.05, w / cols / 2), r * 0.95);
    pen.stroke(distinct(color, [light(look, color, 0.6), look.ink], 60), 0.012, (c) => { for (let s = 0; s <= 13; s++) c.lineTo(...polar(0.004 + s * r * 0.052, s * 0.62 + i, x - r * 0.1, y)); });
    pen.box(distinct(color, [any(k + i + 1), look.pale], 70), x + r * 0.42, y - r * 0.72, r * 0.36, r * 1.44, 0.012, 0.01);
  }
};

/** A pair of shoes, seen from above */
const shoes = (k: number, laces = true): Fill => (pen, w, h, { any, look }) => {
  const s = Math.min(w / 0.24, h / 0.3);
  for (const side of [-1, 1]) pen.at(side * w * 0.24, 0, s, (p) => {
    const color = any(k);
    p.blob(deep(look, color, 0.45), [[0, -0.145], [0.05, -0.1], [0.05, 0], [0.042, 0.125], [0, 0.145], [-0.042, 0.125], [-0.046, 0], [-0.048, -0.1]]);
    p.blob(color, [[0, -0.135], [0.04, -0.095], [0.04, 0], [0.032, 0.115], [0, 0.13], [-0.032, 0.115], [-0.036, 0], [-0.038, -0.095]], 0.008);
    p.ball(deep(look, color, 0.6), 0, 0.07, 0.024, 0.045, 0, 0.007);
    if (laces) for (const y of [-0.05, -0.025, 0]) p.line(look.pale, 0.009, [-0.022, y], [0.022, y - 0.008]);
  }, side * 0.05, side < 0);
};

const books = (k: number): Fill => (pen, w, h, { any, look }) => {
  const upright = h > w;
  const count = Math.max(2, Math.round((upright ? w : h) / 0.07));
  for (let i = 0; i < count; i++) {
    const thick = (upright ? w : h) / count;
    const color = any(k + i);
    const [x, y, bw, bh] = upright ? [-w / 2 + i * thick, -h / 2, thick, h] : [-w / 2, -h / 2 + i * thick, w, thick];
    pen.box(color, x + 0.004, y + 0.004, bw - 0.008, bh - 0.008, 0.01);
    const mark = distinct(color, [light(look, color, 0.65), look.ink], 70);
    if (upright) for (const t of [0.14, 0.8]) pen.flat(mark, x + 0.01, y + bh * t, bw - 0.02, 0.018);
    else for (const t of [0.1, 0.86]) pen.flat(mark, x + bw * t, y + 0.01, 0.018, bh - 0.02);
  }
};

const nothing: Fill = () => undefined;

/** Animals and other faces look straight up at us: a head of radius one */
function furryFace(pen: Pen, fur: string, eyes: 'open' | 'shut' | 'wide', nose: string) {
  const line = distinct(fur, [pen.look.ink, pen.look.pale], 90);
  for (const side of [-1, 1]) {
    if (eyes === 'shut') pen.arc(line, 0.12, side * 0.4, -0.06, 0.2, 0.1 * Math.PI, 0.9 * Math.PI);
    else {
      pen.disc(line, side * 0.38, -0.06, eyes === 'wide' ? 0.2 : 0.14, eyes === 'wide' ? 0.24 : 0.18);
      pen.disc(light(pen.look, fur, 0.8), side * 0.38 - 0.05, -0.15, 0.06);
    }
  }
  pen.disc(nose, 0, 0.28, 0.13, 0.1);
  pen.curve(line, 0.09, [[-0.24, 0.48], [-0.1, 0.56], [0, 0.42], [0.1, 0.56], [0.24, 0.48]]);
}

const bone = (pen: Pen, { look, tone }: Kit, long: number) => {
  const white = lerpColor(look.pale, tone(40, 0.8), 0.15);
  pen.form(white, (c) => {
    for (const side of [-1, 1]) for (const up of [-1, 1]) {
      c.moveTo(side * long + 0.045, up * 0.034);
      c.arc(side * long, up * 0.034, 0.045, 0, TAU);
    }
    c.rect(-long, -0.032, long * 2, 0.064);
  });
  pen.flat(white, -long, -0.032, long * 2, 0.064);
  pen.line(look.pale, 0.012, [-long * 0.7, -0.014], [long * 0.6, -0.014]);
};

const yarn = (pen: Pen, r: number, color: string, look: Look) => {
  pen.curve(deep(look, color, 0.5), 0.024, [[r * 0.5, r * 0.8], [r * 0.9, r * 1.1], [r * 1.35, r * 0.95]]);
  pen.curve(color, 0.014, [[r * 0.5, r * 0.8], [r * 0.9, r * 1.1], [r * 1.35, r * 0.95]]);
  pen.ball(color, 0, 0, r);
  pen.clip((c) => c.arc(0, 0, r, 0, TAU), () => {
    for (const [turn, x] of [[0.5, -0.5], [0.5, -0.1], [0.5, 0.3], [-0.9, 0.2], [-0.9, 0.55], [2.1, 0.35], [2.1, 0.7]]) pen.at(0, 0, r, (p) => p.arc(deep(look, color, 0.3), 0.07, x - 1.1, 0, 1.3, -0.9, 0.9), turn);
    pen.arc(light(look, color, 0.5), r * 0.09, 0, 0, r * 0.76, 3.6, 4.5);
  });
};

function shoesRow(pen: Pen, kit: Kit) {
  for (const [i, s] of [0.72, 0.56].entries()) pen.at(-0.08 + i * 0.155, 0, s, (p) => shoes(i + 3, i > 0)(p, 0.2, 0.28, kit));
}

// ── The owners. A suitcase is 1.2 wide and 0.76 high inside, from its upper left corner. ─────────

const hatFromAbove = (k: number, band: number, extra?: Fill): Fill => (pen, w, h, kit) => {
  const { any, look } = kit;
  const r = Math.min(w, h) / 2 - 0.004;
  const color = any(k);
  pen.ball(color, 0, 0, w / 2 - 0.004, h / 2 - 0.004);
  for (const s of [0.86, 0.72]) pen.stroke(deep(look, color, 0.2), 0.008, (c) => c.ellipse(0, 0, (w / 2) * s, (h / 2) * s, 0, 0, TAU));
  pen.ball(distinct(color, [any(band), look.ink], 70), 0, 0, r * 0.6, r * 0.56);
  pen.ball(light(look, color, 0.14), 0, -0.008, r * 0.52, r * 0.47, 0, 0.01);
  extra?.(pen, w, h, kit);
};

const OWNERS: readonly { cells: readonly Cell[]; over?: (pen: Pen, kit: Kit) => void; pocket: Fill }[] = [
  { // A diver, and the octopus who came along
    cells: [
      [0, 0, 0.44, 0.46, (pen, w, h, { look, gold, tone }) => {
        const r = Math.min(w, h) / 2 - 0.01;
        for (let i = 0; i < 8; i++) pen.ball(deep(look, gold, 0.2), ...polar(r * 0.98, i * 0.785 + 0.4), 0.022);
        pen.ball(gold, 0, 0, r);
        pen.arc(light(look, gold, 0.5), 0.022, 0, 0, r * 0.84, 3.4, 4.6);
        pen.ball(deep(look, gold, 0.3), 0, 0.015, r * 0.62);
        pen.ball(lerpColor(near(look, 200, 0.6), look.pale, 0.2), 0, 0.015, r * 0.5, r * 0.5, 0, 0.012);
        for (const [a, b] of [[[-0.08, -0.06], [-0.08, 0.09]], [[0, -0.09], [0, 0.12]], [[0.08, -0.06], [0.08, 0.09]]] as readonly (readonly Dot[])[]) pen.line(deep(look, gold, 0.3), 0.018, a, b);
        pen.facet(withAlpha(look.pale, 0.6), [-0.07, 0.02], [0.0, -0.07], [0.03, -0.06], [-0.05, 0.05]);
        for (const side of [-1, 1]) pen.ball(tone(6, 0.5), side * r * 0.86, 0.02, 0.045);
      }],
      [0.44, 0, 0.34, 0.46, (pen, w, h, { any, look }) => {
        for (const side of [-1, 1]) pen.at(side * w * 0.25, 0, 1, (p) => {
          const fin = any(0);
          p.form(fin, (c) => {
            c.moveTo(-0.03, h / 2 - 0.02);
            c.lineTo(-0.078, -h / 2 + 0.04);
            c.quadraticCurveTo(-0.04, -h / 2 - 0.0, 0, -h / 2 + 0.035);
            c.quadraticCurveTo(0.04, -h / 2 - 0.0, 0.078, -h / 2 + 0.04);
            c.lineTo(0.03, h / 2 - 0.02);
            c.quadraticCurveTo(0, h / 2 + 0.005, -0.03, h / 2 - 0.02);
          });
          for (const x of [-0.04, 0, 0.04]) p.line(deep(look, fin, 0.3), 0.012, [x, -h / 2 + 0.07], [x * 0.5, 0.05]);
          p.ball(deep(look, fin, 0.6), 0, 0.13, 0.026, 0.045, 0, 0.008);
        }, 0, side < 0);
      }],
      [0.78, 0, 0.42, 0.27, shirt(1, 1)],
      [0.78, 0.27, 0.42, 0.19, (pen, w, h, { any, look, tone }) => {
        pen.box(any(3), -w / 2 + 0.02, -h / 2 + 0.02, w - 0.13, h - 0.04, 0.07);
        pen.box(lerpColor(tone(200, 0.6), look.pale, 0.3), -w / 2 + 0.05, -h / 2 + 0.045, w - 0.19, h - 0.09, 0.045, 0.012);
        pen.facet(withAlpha(look.pale, 0.7), [-0.12, 0.02], [-0.04, -0.045], [0.0, -0.045], [-0.08, 0.03]);
        pen.curve(any(0), 0.04, [[0.17, -h / 2 + 0.03], [0.185, 0], [0.16, h / 2 - 0.03], [0.09, h / 2 - 0.02]]);
      }],
      [0, 0.46, 0.38, 0.3, cloth(4, 2)],
      [0.38, 0.46, 0.4, 0.3, (pen, _w, _h, { wood, look }) => {
        const rope = lerpColor(wood, look.pale, 0.45);
        for (const r of [0.135, 0.095, 0.055]) {
          pen.arc(deep(look, rope, 0.6), 0.046, 0, 0, r, 0, TAU);
          pen.arc(rope, 0.032, 0, 0, r, 0, TAU);
          for (let i = 0; i < r * 130; i++) pen.line(deep(look, rope, 0.35), 0.007, polar(r - 0.014, i / (r * 21)), polar(r + 0.014, i / (r * 21) + 0.1));
        }
      }],
      [0.78, 0.46, 0.42, 0.3, socks(2)],
    ],
    over: (pen, { look, tone, company }) => {
      if (!company) return;
      const skin = tone(350, 0.52);
      for (const points of [[[0.3, 0.2], [0.46, 0.14], [0.6, 0.26], [0.74, 0.2]], [[0.28, 0.24], [0.42, 0.32], [0.56, 0.44], [0.5, 0.56]], [[0.22, 0.26], [0.2, 0.42], [0.06, 0.48], [0.04, 0.62]], [[0.12, 0.24], [-0.06, 0.3], [-0.24, 0.22], [-0.36, 0.3]], [[0.14, 0.18], [0, 0.12], [-0.12, 0.16]]] as readonly (readonly Dot[])[]) {
        pen.limb(skin, points, [0.045, 0.036, 0.026, 0.012]);
        for (const [x, y] of points.slice(1, 3)) pen.disc(light(look, skin, 0.5), x, y, 0.013);
      }
      pen.at(0.21, 0.14, 0.13, (head) => {
        head.blob(skin, [[0, -1.35], [0.95, -0.9], [0.95, 0.1], [0.7, 0.8], [-0.7, 0.8], [-0.95, 0.1], [-0.95, -0.9]]);
        for (const side of [-1, 1]) head.disc(look.ink, side * 0.38, 0.0, 0.15, 0.2);
        head.arc(look.ink, 0.1, 0, 0.22, 0.24, 0.15 * Math.PI, 0.85 * Math.PI);
        for (const [x, y] of [[-0.4, -0.8], [0.1, -0.95], [0.5, -0.6]]) head.disc(light(look, skin, 0.4), x, y, 0.12);
      }, 0, false, 0.12);
    },
    pocket: (pen, w, h, { look, tone }) => {
      pen.box(tone(200, 0.7), -w / 2, -h / 2, w, h, 0.01);
      pen.blob(tone(46, 0.72), [[-0.08, 0], [-0.02, -0.05], [0.07, -0.02], [0.05, 0.05], [-0.03, 0.05]], 0.008);
      for (const y of [-0.06, 0.07]) pen.curve(look.pale, 0.008, [[-w / 2 + 0.02, y], [-0.03, y - 0.014], [0.03, y + 0.014], [w / 2 - 0.02, y]]);
    },
  },
  { // A baker who does not trust the bread of others
    cells: [
      [0, 0, 1.2, 0.13, (pen, w, _h, { wood, look }) => {
        const tone = lerpColor(wood, look.pale, 0.3);
        for (const side of [-1, 1]) pen.box(deep(look, tone, 0.25), side > 0 ? w / 2 - 0.16 : -w / 2 + 0.02, -0.026, 0.14, 0.052, 0.024);
        pen.box(tone, -w / 2 + 0.14, -0.058, w - 0.28, 0.116, 0.03);
        pen.line(light(look, tone, 0.5), 0.014, [-w / 2 + 0.19, -0.028], [w / 2 - 0.2, -0.028]);
      }],
      [0, 0.13, 0.56, 0.36, (pen, w, h, { tone, look }) => {
        for (const [i, y] of [-0.11, 0, 0.11].entries()) {
          const crust = lerpColor(tone(32, 0.6), tone(20, 0.46), i * 0.3);
          pen.box(crust, -w / 2 + 0.015, y - 0.05, w - 0.03, 0.1, 0.05);
          for (let k = 0; k < 6; k++) pen.line(light(look, crust, 0.6), 0.022, [-w / 2 + 0.08 + k * 0.078, y - 0.022], [-w / 2 + 0.105 + k * 0.078, y + 0.024]);
        }
      }],
      [0.56, 0.13, 0.3, 0.36, (pen, w, h, { look, tone }) => {
        pen.box(lerpColor(look.pale, tone(40, 0.7), 0.14), -w / 2 + 0.01, -h / 2 + 0.03, w - 0.02, h - 0.04, 0.03);
        pen.blob(look.pale, [[-w / 2 + 0.01, -h / 2 + 0.06], [-0.06, -h / 2 + 0.01], [0.06, -h / 2 + 0.02], [w / 2 - 0.01, -h / 2 + 0.06], [0, -h / 2 + 0.09]]);
        const wheat = tone(40, 0.56);
        pen.curve(wheat, 0.014, [[0, 0.13], [0, 0.02], [0.01, -0.05]]);
        for (let i = 0; i < 4; i++) for (const side of [-1, 1]) pen.disc(wheat, side * 0.026, 0.05 - i * 0.034, 0.024, 0.013, side * -0.8);
      }],
      [0.86, 0.13, 0.34, 0.36, (pen, w, h, { look, tone }) => {
        pen.box(lerpColor(look.pale, look.ink, 0.2), -w / 2 + 0.01, -h / 2 + 0.01, w - 0.02, h - 0.02, 0.03);
        for (let j = 0; j < 3; j++) for (let i = 0; i < 2; i++) {
          const [x, y] = [(i - 0.5) * 0.145, (j - 1) * 0.11];
          pen.disc(lerpColor(look.pale, look.ink, 0.4), x, y, 0.056, 0.05);
          pen.ball((i + j) % 2 ? lerpColor(tone(28, 0.7), look.pale, 0.3) : look.pale, x, y - 0.004, 0.041, 0.046, 0, 0.01);
        }
      }],
      [0, 0.49, 0.4, 0.27, cloth(0, 4)],
      [0.4, 0.49, 0.42, 0.27, (pen, _w, _h, { tone, look }) => {
        for (const [x, y, t] of [[-0.1, -0.05, 0.3], [0.09, -0.06, -0.4], [0.0, 0.07, 0.1]]) pen.at(x, y, 1.05, (p) => {
          const dough = tone(34, 0.62);
          p.limb(dough, [[-0.105, 0.035], [-0.05, -0.03], [0.05, -0.03], [0.105, 0.035]], [0.018, 0.05, 0.05, 0.018]);
          for (const k of [-0.05, -0.012, 0.026, 0.06]) p.curve(deep(look, dough, 0.35), 0.01, [[k, -0.072 + Math.abs(k) * 0.4], [k - 0.008, -0.03], [k * 0.7, 0.012]]);
        }, t);
      }],
      [0.82, 0.49, 0.38, 0.27, (pen, w, h, { any, look }) => {
        for (const side of [-1, 1]) pen.at(side * w * 0.24, 0, 1, (p) => {
          p.blob(any(1), [[-0.06, 0.11], [-0.066, -0.05], [-0.02, -0.12], [0.045, -0.1], [0.06, 0], [0.055, 0.11]]);
          p.limb(any(1), [[-0.05, 0.02], [-0.085, -0.03]], [0.026, 0.022]);
          p.box(look.pale, -0.064, 0.07, 0.124, 0.045, 0.01, 0.01);
        }, 0, side < 0);
      }],
    ],
    over: (pen, { steel, wood }) => {
      pen.at(0.73, 0.3, 1, (p) => {
        p.line(wood, 0.036, [0, 0.14], [0, 0.34]);
        for (const s of [-1, -0.45, 0.45, 1]) p.curve(steel, 0.012, [[0, 0.14], [s * 0.075, -0.01], [s * 0.05, -0.12], [0, -0.15]]);
      }, 0.5);
    },
    pocket: (pen, w, h, { tone, look }) => {
      for (const [x, k] of [[-0.05, 0], [0.05, 1]]) pen.at(x, 0, 1, (p) => {
        const dough = tone(28, 0.5 + k * 0.1);
        for (const [dx, dy, r] of [[0, -0.05, 0.026], [0, 0.06, 0.03]]) p.ball(dough, dx, dy, r);
        p.box(dough, -0.024, -0.05, 0.048, 0.1, 0.02);
        for (const y of [-0.02, 0.02]) p.disc(look.pale, 0, y, 0.008);
      }, k - 0.4);
    },
  },
  { // A magician, and a rabbit who does not want to go
    cells: [
      [0, 0, 0.48, 0.5, (pen, w, h, { look, tone, company, any }) => {
        const felt = lerpColor(look.ink, look.pale, 0.12);
        pen.ball(felt, 0, 0.0, w / 2 - 0.01, h / 2 - 0.02);
        pen.ball(tone(6, 0.44), 0, 0, w * 0.33, h * 0.32);
        pen.ball(lerpColor(look.ink, tone(6, 0.3), 0.3), 0, 0.01, w * 0.27, h * 0.26, 0, 0.01);
        if (!company) {
          for (const [x, y, k] of [[-0.05, -0.02, 0], [0.05, 0.04, 2]]) pen.box(any(k), x - 0.03, y - 0.045, 0.06, 0.09, 0.01);
          return;
        }
        const fur = lerpColor(look.pale, tone(40, 0.8), 0.08);
        for (const side of [-1, 1]) {
          pen.limb(fur, [[side * 0.05, -0.09], [side * 0.075, -0.2], [side * 0.12, -0.28]], [0.03, 0.04, 0.018]);
          pen.limb(tone(350, 0.66), [[side * 0.055, -0.12], [side * 0.078, -0.2], [side * 0.112, -0.255]], [0.01, 0.017, 0.008], 0);
        }
        pen.at(0, -0.01, 0.105, (head) => {
          head.ball(fur, 0, 0, 1.08, 0.98);
          furryFace(head, fur, 'wide', tone(350, 0.55));
          for (const side of [-1, 1]) head.line(look.ink, 0.09, [side * 0.2, -0.42], [side * 0.6, -0.34]);
        }, 0, false, 0.12);
        // Holds on with both paws
        for (const side of [-1, 1]) pen.limb(fur, [[side * 0.09, 0.09], [side * 0.15, 0.13], [side * 0.18, 0.17]], [0.03, 0.028, 0.032]);
      }],
      [0.48, 0, 0.4, 0.28, (pen, _w, _h, { look, tone }) => {
        for (const [i, turn] of [-0.62, -0.31, 0, 0.31, 0.62].entries()) pen.at(0, 0.15, 1, (p) => {
          p.box(look.pale, -0.052, -0.27, 0.104, 0.16, 0.014);
          const mark = i % 2 ? look.ink : tone(6, 0.46);
          if (i % 2) p.facet(mark, [0, -0.225], [0.026, -0.185], [0, -0.145], [-0.026, -0.185]);
          else for (const [dx, dy] of [[0, -0.21], [-0.016, -0.18], [0.016, -0.18]]) p.disc(mark, dx, dy, 0.015);
        }, turn);
      }],
      [0.88, 0, 0.32, 0.38, (pen, w, h, { look, tone, gold }) => {
        const box = tone(280, 0.4);
        pen.box(box, -w / 2 + 0.01, -h / 2 + 0.01, w - 0.02, h - 0.02, 0.02);
        pen.at(0, 0, 0.115, (p) => p.poly(gold, Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.45 : 1, (i / 10) * TAU - Math.PI / 2)), 0.09));
        for (const [x, y] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) pen.disc(gold, x * (w / 2 - 0.04), y * (h / 2 - 0.04), 0.014);
      }],
      [0.48, 0.28, 0.4, 0.22, cloth(1, 2)],
      [0, 0.5, 0.46, 0.26, (pen, w, h, { look }) => {
        for (const side of [-1, 1]) pen.at(side * w * 0.24, 0.01, 1, (p) => {
          for (const [k, tall] of [[-0.045, 0.085], [-0.015, 0.11], [0.015, 0.105], [0.045, 0.08]]) p.limb(look.pale, [[k * 0.8, 0], [k, -tall]], [0.018, 0.015]);
          p.limb(look.pale, [[0.04, 0.05], [0.085, 0.0]], [0.018, 0.015]);
          p.blob(look.pale, [[-0.055, -0.02], [0.055, -0.02], [0.05, 0.07], [0.045, 0.11], [-0.045, 0.11], [-0.05, 0.07]]);
          p.flat(look.pale, -0.05, -0.035, 0.1, 0.04);
          for (const k of [-0.02, 0, 0.02]) p.line(lerpColor(look.pale, look.ink, 0.35), 0.008, [k, 0], [k, 0.045]);
        }, side * 0.1, side < 0);
      }],
      [0.46, 0.5, 0.42, 0.26, shirt(3, 0)],
      [0.88, 0.38, 0.32, 0.38, (pen, _w, _h, { steel, look }) => {
        for (const [x, y, r] of [[-0.05, -0.06, 0.085], [0.05, -0.02, 0.085], [-0.01, 0.08, 0.085]]) {
          pen.arc(deep(look, steel, 0.6), 0.036, x, y, r, 0, TAU);
          pen.arc(steel, 0.02, x, y, r, 0, TAU);
        }
      }],
    ],
    over: (pen, { look, tone, any }) => {
      // Silk cloths that never end
      const silks = [tone(6, 0.5), tone(46, 0.72), tone(150, 0.44), tone(210, 0.46), any(4)];
      const knots: readonly Dot[] = [[0.44, 0.47], [0.62, 0.52], [0.8, 0.46], [0.98, 0.54], [1.16, 0.47], [1.32, 0.6]];
      for (let i = 0; i < 5; i++) pen.limb(silks[i], [knots[i], between(knots[i], knots[i + 1], 0.5), knots[i + 1]], [0.012, 0.05, 0.012]);
      for (const [x, y] of knots.slice(1, 5)) pen.ball(look.pale, x, y, 0.02);
      pen.at(0.7, 0.3, 1, (p) => {
        p.box(look.ink, -0.2, -0.018, 0.4, 0.036, 0.01);
        for (const x of [-0.2, 0.15]) p.box(look.pale, x, -0.018, 0.05, 0.036, 0.01, 0.01);
      }, -0.3);
    },
    pocket: (pen, _w, _h, { look, tone }) => {
      for (const [x, y] of [[-0.04, 0.0], [0.045, -0.02]]) pen.at(x, y, 1, (p) => {
        p.limb(look.pale, [[-0.05, 0.03], [0, 0], [0.03, -0.04]], [0.016, 0.034, 0.022]);
        p.disc(look.ink, 0.034, -0.045, 0.006);
        p.facet(tone(36, 0.6), [0.05, -0.05], [0.078, -0.04], [0.05, -0.034]);
      });
    },
  },
  { // Somebody who takes only hats
    cells: [
      [0, 0, 0.5, 0.44, hatFromAbove(0, 1)],
      [0.5, 0, 0.32, 0.3, hatFromAbove(3, 4)],
      [0.82, 0, 0.38, 0.38, hatFromAbove(1, 5, (pen, _w, _h, { look, tone }) => {
        for (let i = 0; i < 6; i++) pen.ball(tone(340, 0.62), ...polar(0.036, i * 1.047, 0.08, 0.08), 0.026, 0.026, 0, 0.008);
        pen.disc(look.pale, 0.08, 0.08, 0.02);
      })],
      [0, 0.44, 0.36, 0.32, (pen, w, h, { any, look }) => { // A cowboy hat
        const felt = any(5);
        pen.blob(felt, [[-w / 2 + 0.01, 0], [-w / 2 + 0.05, -h / 2 + 0.06], [0, -h / 2 + 0.03], [w / 2 - 0.05, -h / 2 + 0.06], [w / 2 - 0.01, 0], [w / 2 - 0.05, h / 2 - 0.06], [0, h / 2 - 0.03], [-w / 2 + 0.05, h / 2 - 0.06]]);
        pen.ball(light(look, felt, 0.12), 0, 0, 0.085, 0.11);
        for (const s of [-1, 1]) pen.curve(deep(look, felt, 0.4), 0.014, [[s * 0.03, -0.07], [s * 0.014, 0], [s * 0.03, 0.07]]);
        for (const s of [-1, 1]) pen.curve(deep(look, felt, 0.3), 0.01, [[s * 0.13, -0.09], [s * 0.15, 0], [s * 0.13, 0.09]]);
      }],
      [0.36, 0.3, 0.46, 0.24, (pen, w, h, { look, tone }) => { // A top hat on its side
        const silk = lerpColor(look.ink, look.pale, 0.12);
        pen.box(silk, -w / 2 + 0.06, -h / 2 + 0.03, w - 0.1, h - 0.06, 0.02);
        pen.flat(tone(6, 0.46), -w / 2 + 0.09, -h / 2 + 0.03, 0.05, h - 0.06);
        pen.box(silk, -w / 2 + 0.02, -h / 2 + 0.005, 0.05, h - 0.01, 0.022);
        pen.line(lerpColor(look.ink, look.pale, 0.4), 0.018, [-0.04, -0.05], [w / 2 - 0.09, -0.05]);
      }],
      [0.82, 0.38, 0.38, 0.38, (pen, w, _h, { any, look }) => { // A bobble hat
        pen.form(any(2), (c) => {
          c.moveTo(-0.14, 0.08);
          c.bezierCurveTo(-0.15, -0.19, 0.15, -0.19, 0.14, 0.08);
          c.closePath();
        });
        for (const y of [-0.05, 0.01]) pen.line(light(look, any(2), 0.6), 0.02, ...Array.from({ length: 9 }, (_, i): Dot => [-0.1 + i * 0.025, y + (i % 2) * 0.022]));
        pen.box(any(4), -0.155, 0.06, 0.31, 0.075, 0.03);
        for (let i = 0; i < 9; i++) pen.line(deep(look, any(4), 0.35), 0.009, [-0.13 + i * 0.0325, 0.072], [-0.13 + i * 0.0325, 0.122]);
        pen.ball(any(4), 0, -0.135, 0.045);
      }],
      [0.36, 0.54, 0.46, 0.22, (pen, w, _h, { any, look, gold }) => { // A cap of a captain, and a beret
        pen.ball(look.pale, -0.09, -0.02, 0.125, 0.072);
        pen.box(any(1), -0.2, 0.0, 0.22, 0.05, 0.02);
        pen.blob(look.ink, [[-0.19, 0.05], [-0.09, 0.04], [0.01, 0.05], [-0.04, 0.09], [-0.14, 0.09]]);
        pen.ball(gold, -0.09, 0.02, 0.022, 0.022, 0, 0.008);
        pen.blob(any(0), [[0.03, 0.03], [0.02, -0.03], [0.1, -0.085], [0.2, -0.05], [w / 2 - 0.01, 0.02], [0.16, 0.07], [0.07, 0.065]]);
        pen.line(any(0), 0.02, [0.12, -0.08], [0.125, -0.1]);
      }],
    ],
    pocket: (pen, w, h, { any, look }) => {
      pen.ball(any(1), 0, 0.02, w * 0.46, 0.03);
      pen.form(any(1), (c) => {
        c.moveTo(-0.07, 0.02);
        c.bezierCurveTo(-0.07, -0.1, 0.07, -0.1, 0.07, 0.02);
        c.closePath();
      });
      pen.line(light(look, any(1), 0.6), 0.018, [-0.066, 0.0], [0.066, 0.0]);
    },
  },
  { // A family of four who forgot a gap. The cat has solved it alone.
    cells: [
      [0, 0, 0.32, 0.3, shoes(0, false)],
      [0, 0.3, 0.32, 0.22, (pen, _w, _h, kit) => {
        shoesRow(pen, kit);
      }],
      [0, 0.52, 0.46, 0.24, socks(1)],
      [0.32, 0, 0.42, 0.24, cloth(2, 6)],
      [0.74, 0, 0.46, 0.3, (pen, w, h, { any, look, tone }) => { // Bucket and spade
        pen.form(any(0), (c) => {
          c.moveTo(-w / 2 + 0.03, -0.1);
          c.lineTo(-w / 2 + 0.25, -0.1);
          c.lineTo(-w / 2 + 0.22, 0.125);
          c.lineTo(-w / 2 + 0.06, 0.125);
          c.closePath();
        });
        pen.ball(light(look, any(0), 0.3), -w / 2 + 0.14, -0.1, 0.11, 0.03);
        pen.at(-w / 2 + 0.14, 0.02, 0.045, (p) => p.poly(tone(46, 0.75), Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.45 : 1, (i / 10) * TAU - Math.PI / 2)), 0.12));
        pen.line(tone(46, 0.72), 0.026, [0.1, -0.12], [0.1, 0.03]);
        pen.line(tone(46, 0.72), 0.026, [0.06, -0.125], [0.14, -0.125]);
        pen.blob(tone(46, 0.72), [[0.055, 0.02], [0.145, 0.02], [0.14, 0.1], [0.1, 0.13], [0.06, 0.1]]);
      }],
      [0.32, 0.24, 0.42, 0.28, (pen, w, h, { look, tone, company, floor }) => { // The gap
        pen.box(deep(look, floor, 0.4), -w / 2 + 0.01, -h / 2 + 0.01, w - 0.02, h - 0.02, 0.03);
        if (!company) {
          for (const [x, y] of [[-0.08, -0.03], [0.02, 0.04], [0.1, -0.03]]) {
            pen.disc(look.pale, x, y, 0.017, 0.014);
            for (const k of [-1, 0, 1]) pen.disc(look.pale, x + k * 0.016, y - 0.02 + Math.abs(k) * 0.005, 0.0065);
          }
          return;
        }
        const fur = tone(28, 0.6);
        pen.box(fur, -w / 2 + 0.004, -h / 2 + 0.004, w - 0.008, h - 0.008, 0.08);
        for (let i = 0; i < 5; i++) pen.curve(deep(look, fur, 0.32), 0.018, [[-0.03 + i * 0.042, -h / 2 + 0.014], [-0.02 + i * 0.042, -h / 2 + 0.05], [-0.03 + i * 0.042, -h / 2 + 0.085]]);
        pen.limb(fur, [[w / 2 - 0.04, -0.02], [w / 2 - 0.035, 0.07], [0.06, h / 2 - 0.035], [-0.04, h / 2 - 0.035]], [0.026, 0.028, 0.028, 0.022]);
        for (const k of [0, 1]) pen.line(deep(look, fur, 0.32), 0.016, [0.05 + k * 0.05, h / 2 - 0.06], [0.05 + k * 0.05, h / 2 - 0.012]);
        pen.at(-0.095, 0.01, 0.095, (head) => {
          for (const side of [-1, 1]) {
            head.poly(fur, [[side * 0.18, -0.75], [side * 0.86, -1.34], [side * 0.96, -0.36]]);
            head.facet(tone(350, 0.6), [side * 0.44, -0.8], [side * 0.8, -1.1], [side * 0.84, -0.6]);
          }
          head.ball(fur, 0, 0, 1.1, 0.95);
          head.ball(look.pale, 0, 0.42, 0.44, 0.32, 0, 0);
          furryFace(head, fur, 'shut', tone(350, 0.52));
        }, 0, false, 0.12);
      }],
      [0.74, 0.3, 0.46, 0.22, cloth(3, 1)],
      [0.46, 0.52, 0.36, 0.24, (pen, _w, _h, { any, look, skin }) => { // Four toothbrushes, and sun cream
        for (const [i, x] of [-0.13, -0.08, -0.03, 0.02].entries()) {
          pen.box(any(i), x - 0.011, -0.1 + i * 0.012, 0.022, 0.2 - i * 0.012, 0.01, 0.01);
          pen.box(look.pale, x - 0.015, -0.1 + i * 0.012, 0.034, 0.045, 0.006, 0.008);
        }
        pen.box(any(4), 0.06, -0.07, 0.09, 0.165, 0.02);
        pen.box(look.pale, 0.08, -0.1, 0.05, 0.035, 0.008, 0.01);
        pen.disc(look.pale, 0.105, 0.01, 0.026);
      }],
      [0.82, 0.52, 0.38, 0.24, (pen, _w, _h, { wood, look, tone }) => { // The bear goes first
        const fur = lerpColor(wood, look.pale, 0.24);
        for (const side of [-1, 1]) {
          pen.ball(fur, side * 0.12, 0.03, 0.05, 0.034, side * 0.5);
          pen.ball(fur, side * 0.07, -0.09, 0.028);
        }
        pen.ball(fur, 0, 0.06, 0.09, 0.055);
        pen.ball(fur, 0, -0.03, 0.085, 0.078);
        pen.at(0, -0.02, 0.08, (head) => furryFace(head, fur, 'open', look.ink));
        for (const side of [-1, 1]) pen.poly(tone(6, 0.5), [[0, 0.055], [side * 0.05, 0.03], [side * 0.05, 0.08]], 0.01);
      }],
    ],
    pocket: (pen, w, h, { look, any }) => {
      pen.box(look.pale, -w / 2, -h / 2, w, h, 0.01);
      for (const [i, x] of [-0.06, -0.02, 0.025, 0.06].entries()) {
        pen.disc(any(i), x, 0.03, 0.02, 0.035);
        pen.disc(look.ink, x, -0.022 + (i % 2) * 0.014, 0.015);
      }
    },
  },
  { // A band that consists of one person
    cells: [
      [0, 0, 0.74, 0.3, (pen, _w, _h, { gold, look }) => { // Trumpet
        pen.stroke(deep(look, gold, 0.7), 0.066, (c) => c.roundRect(-0.2, -0.06, 0.34, 0.13, 0.06));
        pen.stroke(gold, 0.034, (c) => c.roundRect(-0.2, -0.06, 0.34, 0.13, 0.06));
        pen.limb(gold, [[-0.34, -0.06], [0.16, -0.06], [0.26, -0.06], [0.33, -0.06]], [0.014, 0.02, 0.05, 0.105]);
        pen.ball(gold, -0.345, -0.06, 0.02, 0.034);
        pen.disc(deep(look, gold, 0.5), 0.335, -0.06, 0.03, 0.09);
        for (const x of [-0.09, -0.03, 0.03]) {
          pen.box(light(look, gold, 0.3), x - 0.02, -0.12, 0.04, 0.2, 0.01);
          pen.ball(look.pale, x, -0.13, 0.02, 0.012, 0, 0.008);
        }
      }],
      [0.74, 0, 0.46, 0.46, (pen, w, _h, { any, look, gold }) => { // Drum
        const r = w / 2 - 0.02;
        pen.ball(any(0), 0, 0, r);
        pen.ball(look.pale, 0, 0, r * 0.82, r * 0.82, 0, 0.012);
        pen.arc(lerpColor(look.pale, look.ink, 0.25), 0.01, 0, 0, r * 0.66, 0, TAU);
        for (let i = 0; i < 8; i++) pen.ball(gold, ...polar(r * 0.92, i * 0.785 + 0.39), 0.018, 0.018, 0, 0.008);
      }],
      [0, 0.3, 0.42, 0.46, (pen, w, h, { any, look }) => { // Accordion
        const body = any(1);
        for (let i = 0; i < 7; i++) pen.box(i % 2 ? look.ink : light(look, body, 0.5), -0.07 + i * 0.02, -h / 2 + 0.03 + (i % 2) * 0.008, 0.02, h - 0.06 - (i % 2) * 0.016, 0.004, 0.006);
        for (const side of [-1, 1]) pen.box(body, side < 0 ? -w / 2 + 0.015 : 0.07, -h / 2 + 0.015, w / 2 - 0.085, h - 0.03, 0.025);
        for (let i = 0; i < 7; i++) pen.box(look.pale, -w / 2 + 0.03, -h / 2 + 0.05 + i * 0.052, 0.07, 0.046, 0.006, 0.008);
        for (let i = 0; i < 12; i++) pen.disc(look.pale, 0.1 + (i % 2) * 0.04, -h / 2 + 0.07 + Math.floor(i / 2) * 0.056, 0.011);
      }],
      [0.42, 0.3, 0.32, 0.22, shirt(3, 2)],
      [0.42, 0.52, 0.32, 0.24, socks(4)],
      [0.74, 0.46, 0.46, 0.3, (pen, w, h, { look, tone }) => { // Notes and a bow tie
        for (const t of [0.08, -0.06]) pen.at(-0.02, 0, 1, (p) => {
          p.box(look.pale, -w / 2 + 0.06, -h / 2 + 0.03, w - 0.13, h - 0.07, 0.006);
          for (const j of [0, 1]) for (const k of [0, 1, 2]) p.line(lerpColor(look.pale, look.ink, 0.45), 0.005, [-w / 2 + 0.09, -0.08 + j * 0.1 + k * 0.018], [w / 2 - 0.1, -0.08 + j * 0.1 + k * 0.018]);
          for (const [x, y] of [[-0.1, -0.06], [-0.03, -0.075], [0.05, -0.055], [-0.07, 0.03], [0.02, 0.045], [0.09, 0.03]]) {
            p.disc(look.ink, x, y, 0.014, 0.01, -0.3);
            p.line(look.ink, 0.007, [x + 0.012, y], [x + 0.012, y - 0.045]);
          }
        }, t);
        for (const side of [-1, 1]) pen.poly(tone(6, 0.46), [[0.12, 0.09], [0.12 + side * 0.075, 0.045], [0.12 + side * 0.075, 0.13]]);
        pen.ball(tone(6, 0.46), 0.12, 0.09, 0.018);
      }],
    ],
    over: (pen, { wood, look }) => {
      for (const turn of [0.35, -0.3]) pen.at(0.97, 0.23, 1, (p) => {
        p.line(deep(look, wood, 0.6), 0.034, [-0.2, 0], [0.2, 0]);
        p.line(lerpColor(wood, look.pale, 0.3), 0.022, [-0.2, 0], [0.2, 0]);
        p.ball(lerpColor(wood, look.pale, 0.3), -0.21, 0, 0.026, 0.018);
      }, turn);
    },
    pocket: (pen, _w, _h, { steel, look }) => {
      pen.poly(steel, [[0, -0.08], [0.07, 0.05], [-0.07, 0.05]], 0.012);
      pen.line(look.ink, 0.01, [-0.05, 0.01], [0.06, -0.05]);
    },
  },
  { // A gardener who cannot leave the radishes alone
    cells: [
      [0, 0, 0.5, 0.36, (pen, w, h, { wood, look, tone }) => { // A tray of young plants
        pen.box(wood, -w / 2 + 0.01, -h / 2 + 0.01, w - 0.02, h - 0.02, 0.015);
        for (let j = 0; j < 2; j++) for (let i = 0; i < 3; i++) {
          const [x, y] = [(i - 1) * 0.15, (j - 0.5) * 0.155];
          pen.box(lerpColor(look.ink, wood, 0.4), x - 0.066, y - 0.068, 0.132, 0.136, 0.02, 0.01);
          for (let k = 0; k < 5; k++) pen.at(x, y, 1, (p) => p.blob(k % 2 ? tone(130, 0.46) : tone(105, 0.56), [[0, 0], [0.024, -0.034], [0, -0.066], [-0.024, -0.034]], 0.008), k * 1.256 + i + j);
        }
      }],
      [0.5, 0, 0.44, 0.36, (pen, _w, _h, { any, look }) => { // Watering can from the side
        const can = any(0);
        pen.stroke(deep(look, can, 0.7), 0.05, (c) => c.arc(0.02, -0.03, 0.115, Math.PI * 1.1, Math.PI * 1.95));
        pen.stroke(can, 0.026, (c) => c.arc(0.02, -0.03, 0.115, Math.PI * 1.1, Math.PI * 1.95));
        pen.limb(can, [[0.09, 0.09], [0.15, 0.0], [0.18, -0.08]], [0.03, 0.02, 0.018]);
        pen.ball(light(look, can, 0.2), 0.185, -0.1, 0.045, 0.022, 0.5);
        pen.box(can, -0.1, -0.05, 0.21, 0.19, 0.03);
        pen.flat(light(look, can, 0.45), -0.1, 0.0, 0.21, 0.03);
        pen.curve(can, 0.026, [[-0.09, -0.03], [-0.17, 0.0], [-0.16, 0.09], [-0.09, 0.11]]);
      }],
      [0.94, 0, 0.26, 0.44, (pen, w, h, { any, look }) => { // Rubber boots, lying down
        for (const side of [-1, 1]) pen.at(side * w * 0.24, 0, 1, (p) => {
          const boot = any(3);
          p.form(boot, (c) => {
            c.moveTo(-0.045, -h / 2 + 0.02);
            c.lineTo(0.045, -h / 2 + 0.02);
            c.lineTo(0.04, h / 2 - 0.12);
            c.quadraticCurveTo(0.06, h / 2 - 0.02, 0.01, h / 2 - 0.015);
            c.lineTo(-0.03, h / 2 - 0.015);
            c.quadraticCurveTo(-0.05, h / 2 - 0.08, -0.045, -h / 2 + 0.02);
          });
          p.flat(light(look, boot, 0.5), -0.045, -h / 2 + 0.04, 0.09, 0.03);
        }, 0, side < 0);
      }],
      [0, 0.36, 0.34, 0.4, (pen, _w, _h, { look, tone }) => { // A bunch of radishes
        for (const [x, turn] of [[-0.07, -0.3], [0, 0], [0.07, 0.3]]) pen.at(x * 0.3, 0.0, 1, (p) => {
          p.blob(tone(130, 0.44), [[0, -0.02], [-0.04, -0.1], [-0.03, -0.17], [0, -0.185], [0.035, -0.16], [0.04, -0.09]]);
          p.line(light(look, tone(130, 0.44), 0.4), 0.008, [0, -0.04], [0, -0.16]);
        }, turn);
        for (const [x, y] of [[-0.08, 0.05], [0.08, 0.05], [0, 0.08]]) {
          pen.line(look.pale, 0.01, [x, y + 0.03], [x * 1.2, y + 0.1]);
          pen.ball(tone(345, 0.5), x, y, 0.052, 0.05);
          pen.disc(look.pale, x, y + 0.036, 0.026, 0.014);
          pen.disc(light(look, tone(345, 0.5), 0.6), x - 0.018, y - 0.018, 0.01);
        }
        pen.limb(tone(46, 0.72), [[-0.05, 0], [0.05, 0]], [0.014, 0.014]);
      }],
      [0.34, 0.36, 0.34, 0.4, shirt(2, 3)],
      [0.68, 0.36, 0.26, 0.4, (pen, _w, _h, { look, tone, any }) => { // The gnome
        pen.form(tone(6, 0.46), (c) => {
          c.moveTo(-0.075, -0.03);
          c.quadraticCurveTo(-0.03, -0.12, 0.01, -0.19);
          c.quadraticCurveTo(0.05, -0.12, 0.075, -0.03);
          c.closePath();
        });
        pen.blob(any(1), [[-0.07, 0.02], [0.07, 0.02], [0.09, 0.15], [0, 0.17], [-0.09, 0.15]]);
        pen.ball(lerpColor(tone(25, 0.72), look.pale, 0.2), 0, -0.01, 0.062, 0.05);
        pen.blob(look.pale, [[-0.066, 0.0], [0, 0.02], [0.066, 0.0], [0.04, 0.09], [0, 0.12], [-0.04, 0.09]]);
        for (const side of [-1, 1]) pen.disc(look.ink, side * 0.022, -0.016, 0.008);
        pen.ball(tone(10, 0.6), 0, 0.004, 0.015, 0.013, 0, 0.007);
      }],
      [0.94, 0.44, 0.26, 0.32, socks(4)],
    ],
    over: (pen, { wood, steel }) => {
      pen.at(0.36, 0.39, 1, (p) => {
        p.line(wood, 0.04, [0, 0.1], [0, 0.21]);
        p.poly(steel, [[-0.045, 0.06], [0.045, 0.06], [0.04, -0.05], [0, -0.11], [-0.04, -0.05]]);
      }, 0.8);
    },
    pocket: (pen, _w, _h, { look, tone, any }) => {
      for (const [x, k, t] of [[-0.05, 0, -0.1], [0.05, 1, 0.12]]) pen.at(x, 0, 1, (p) => {
        p.box(k ? any(2) : look.pale, -0.05, -0.08, 0.1, 0.16, 0.006);
        for (let i = 0; i < 5; i++) p.disc(k ? look.pale : tone(340, 0.55), ...polar(0.022, i * 1.256, 0, -0.02), 0.014);
        p.line(tone(130, 0.44), 0.01, [0, 0.0], [0, 0.055]);
      }, t);
    },
  },
  { // Somebody who never leaves home without wool
    cells: [
      [0, 0, 0.4, 0.38, (pen, _w, _h, kit) => yarn(pen, 0.17, kit.any(0), kit.look)],
      [0.4, 0, 0.28, 0.27, (pen, _w, _h, kit) => yarn(pen, 0.125, kit.any(1), kit.look)],
      [0.68, 0, 0.52, 0.4, (pen, w, h, { any, look }) => { // A scarf, folded many times
        for (let i = 0; i < 6; i++) pen.box([any(3), look.pale, any(4)][i % 3], -w / 2 + 0.012, -h / 2 + 0.012 + i * (h - 0.024) / 6, w - 0.024, (h - 0.024) / 6, 0.03);
        for (let i = 0; i < 9; i++) pen.line(any(4), 0.012, [w / 2 - 0.02, h / 2 - 0.075 + i * 0.007], [w / 2 + 0.03, h / 2 - 0.085 + i * 0.011]);
        for (let j = 0; j < 6; j++) for (let i = 0; i < 11; i++) pen.line(withAlpha(look.ink, 0.2), 0.007, [-w / 2 + 0.04 + i * 0.044, -h / 2 + 0.034 + j * (h - 0.024) / 6], [-w / 2 + 0.054 + i * 0.044, -h / 2 + 0.055 + j * (h - 0.024) / 6]);
      }],
      [0.4, 0.27, 0.28, 0.26, (pen, _w, _h, kit) => yarn(pen, 0.12, kit.any(2), kit.look)],
      [0, 0.38, 0.4, 0.38, (pen, _w, _h, { any, look }) => { // A teapot in a jumper
        const wool = any(5);
        pen.curve(look.pale, 0.034, [[-0.1, -0.04], [-0.18, -0.02], [-0.16, 0.08], [-0.09, 0.1]]);
        pen.limb(look.pale, [[0.09, 0.08], [0.15, 0.03], [0.18, -0.06]], [0.034, 0.022, 0.018]);
        pen.ball(wool, 0, 0.03, 0.125, 0.115);
        pen.clip((c) => c.ellipse(0, 0.03, 0.125, 0.115, 0, 0, TAU), () => { for (const y of [-0.02, 0.05]) pen.line(light(look, wool, 0.6), 0.02, ...Array.from({ length: 12 }, (_, i): Dot => [-0.14 + i * 0.026, y + (i % 2) * 0.024])); });
        pen.ball(look.pale, 0, -0.085, 0.06, 0.022);
        pen.ball(any(0), 0, -0.12, 0.028);
      }],
      [0.68, 0.4, 0.52, 0.36, (pen, w, h, kit) => { // Half a jumper, with three arms
        const { any, look } = kit;
        const wool = any(1);
        for (const [x, y, dx, dy] of [[-0.12, -0.1, -0.1, 0.17], [0.12, -0.1, 0.1, 0.17], [0.13, 0.0, 0.11, -0.12]]) pen.limb(wool, [[x, y], [x + dx, y + dy]], [0.045, 0.036]);
        const body = (c: Ctx) => c.roundRect(-0.14, -h / 2 + 0.03, 0.28, h - 0.06, 0.03);
        pen.form(wool, body);
        pen.clip(body, () => {
          for (const y of [-0.05, 0.03]) pen.line(light(look, wool, 0.6), 0.02, ...Array.from({ length: 13 }, (_, i): Dot => [-0.15 + i * 0.026, y + (i % 2) * 0.03]));
          pen.flat(deep(look, wool, 0.2), -0.2, h / 2 - 0.075, 0.4, 0.06);
        });
        pen.ball(deep(look, wool, 0.5), 0, -h / 2 + 0.035, 0.055, 0.02);
      }],
      [0.4, 0.53, 0.28, 0.23, (pen, _w, _h, kit) => yarn(pen, 0.105, kit.any(3), kit.look)],
    ],
    over: (pen, { steel, any, look }) => {
      for (const [x, y, t, k] of [[0.55, 0.3, 0.6, 0], [0.5, 0.34, -0.5, 1]]) pen.at(x, y, 1, (p) => {
        p.line(deep(look, steel, 0.6), 0.03, [0, -0.25], [0, 0.2]);
        p.line(steel, 0.018, [0, -0.25], [0, 0.2]);
        p.ball(any(k), 0, -0.26, 0.026);
      }, t);
    },
    pocket: (pen, w, h, { look, wood }) => { // A picture of the sheep
      pen.box(wood, -w / 2, -h / 2, w, h, 0.01);
      pen.flat(look.pale, -w / 2 + 0.02, -h / 2 + 0.02, w - 0.04, h - 0.04);
      for (const [x, y, r] of [[-0.02, 0, 0.034], [0.03, -0.01, 0.034], [0.01, 0.02, 0.034]]) pen.ball(lerpColor(look.pale, look.ink, 0.16), x, y, r, r, 0, 0.008);
      pen.ball(look.ink, -0.048, -0.012, 0.018, 0.024, 0.3, 0);
    },
  },
  { // A snowman, for once to the south
    cells: [
      [0, 0, 0.5, 0.34, (pen, _w, _h, { tone, look }) => { // Spare noses
        for (const [i, y] of [-0.12, -0.04, 0.04, 0.12].entries()) pen.at(i % 2 ? 0.03 : -0.03, y, 1, (p) => {
          const root = tone(22, 0.6);
          p.limb(tone(130, 0.44), [[0.15, 0], [0.2, -0.014]], [0.018, 0.026]);
          p.limb(root, [[-0.18, 0], [0, 0], [0.15, 0]], [0.006, 0.026, 0.036]);
          for (const x of [-0.05, 0.03, 0.1]) p.line(deep(look, root, 0.3), 0.009, [x, -0.02], [x + 0.008, 0.0]);
        }, 0, i % 2 === 1);
      }],
      [0.5, 0, 0.36, 0.34, (pen, w, h, { look, tone }) => { // Ice, for the journey
        const ice = lerpColor(look.pale, tone(200, 0.6), 0.36);
        for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
          const [x, y] = [-w / 2 + 0.01 + i * (w / 2 - 0.005), -h / 2 + 0.01 + j * (h / 2 - 0.005)];
          pen.box(ice, x, y, w / 2 - 0.015, h / 2 - 0.015, 0.03);
          pen.facet(look.pale, [x + 0.025, y + 0.08], [x + 0.08, y + 0.025], [x + 0.105, y + 0.025], [x + 0.025, y + 0.105]);
        }
      }],
      [0.86, 0, 0.34, 0.34, (pen, _w, _h, { look, any }) => { // Sun glasses and coal
        for (const side of [-1, 1]) pen.ball(lerpColor(look.ink, any(1), 0.35), side * 0.072, -0.06, 0.062, 0.05, 0, 0.026);
        pen.line(look.ink, 0.022, [-0.02, -0.07], [0.02, -0.07]);
        for (const side of [-1, 1]) pen.facet(withAlpha(look.pale, 0.5), [side * 0.072 - 0.03, -0.05], [side * 0.072 + 0.0, -0.09], [side * 0.072 + 0.015, -0.085], [side * 0.072 - 0.018, -0.04]);
        for (const [x, y] of [[-0.09, 0.07], [-0.02, 0.09], [0.05, 0.06], [0.1, 0.1]]) pen.poly(look.ink, [[x - 0.03, y], [x - 0.01, y - 0.03], [x + 0.026, y - 0.02], [x + 0.03, y + 0.014], [x, y + 0.03]], 0.008);
      }],
      [0, 0.34, 0.6, 0.18, (pen, w, _h, { any, look }) => { // The good scarf
        const wool = any(0);
        for (const y of [-0.04, 0.045]) pen.box(wool, -w / 2 + 0.015, y - 0.042, w - 0.03, 0.084, 0.036);
        for (let i = 0; i < 6; i++) for (const y of [-0.04, 0.045]) pen.flat(light(look, wool, 0.65), -w / 2 + 0.05 + i * 0.09, y - 0.042, 0.035, 0.084);
      }],
      [0, 0.52, 0.32, 0.24, cloth(2, 6)],
      [0.32, 0.52, 0.28, 0.24, socks(1)],
      [0.6, 0.34, 0.6, 0.42, (pen, _w, _h, { look, tone, company, any, wood }) => {
        if (!company) {
          cloth(3, 1)(pen, 0.6, 0.42, { look, tone, any } as Kit);
          return;
        }
        // Lies on its back and tries to keep cool
        const snow = look.pale;
        const shade = lerpColor(look.pale, tone(210, 0.6), 0.28);
        for (const [x, r] of [[0.14, 0.15], [-0.1, 0.12]]) {
          pen.ball(snow, x, 0, r);
          pen.clip((c) => c.arc(x, 0, r, 0, TAU), () => pen.disc(shade, x + 0.03, r * 0.72, r * 0.9, r * 0.5));
        }
        for (const x of [0.06, 0.13, 0.2]) pen.disc(look.ink, x, 0, 0.014);
        pen.at(-0.11, 0, 0.115, (head) => {
          for (const side of [-1, 1]) head.disc(look.ink, -0.3, side * 0.36, 0.13);
          head.limb(tone(22, 0.6), [[0.0, 0], [0.1, 0.5], [0.12, 0.95]], [0.17, 0.12, 0.03], 0.1);
          for (const a of [-0.5, -0.17, 0.17, 0.5]) head.disc(look.ink, ...polar(0.62, a), 0.075);
        }, 0, false, 0.12);
        pen.box(any(1), -0.27, -0.1, 0.05, 0.2, 0.02);
        for (const side of [-1, 1]) pen.line(wood, 0.018, [0.06, side * 0.11], [0.02, side * 0.18], [-0.03, side * 0.185]);
      }],
    ],
    pocket: (pen, w, h, { look, tone }) => {
      pen.box(tone(200, 0.68), -w / 2, -h / 2, w, h, 0.008);
      pen.disc(tone(46, 0.76), 0.03, -0.03, 0.03);
      pen.flat(tone(40, 0.7), -w / 2 + 0.006, 0.03, w - 0.012, h / 2 - 0.036);
      pen.curve(tone(30, 0.4), 0.014, [[-0.05, 0.06], [-0.045, 0], [-0.03, -0.03]]);
      for (const t of [2.4, 3.3, 4.6, 5.6]) pen.curve(tone(130, 0.42), 0.014, [[-0.03, -0.03], polar(0.03, t, -0.03, -0.034), polar(0.052, t - 0.2, -0.03, -0.026)]);
    },
  },
  { // The dog has packed for everybody
    cells: [
      [0, 0, 0.44, 0.22, (pen, _w, _h, kit) => bone(pen, kit, 0.17)],
      [0.44, 0, 0.34, 0.34, (pen, _w, _h, { tone, look }) => {
        const felt = tone(70, 0.72);
        pen.ball(felt, 0, 0, 0.15);
        for (const side of [-1, 1]) pen.arc(look.pale, 0.022, side * 0.17, 0, 0.12, side < 0 ? -0.85 : Math.PI - 0.85, side < 0 ? 0.85 : Math.PI + 0.85);
      }],
      [0.78, 0, 0.42, 0.34, (pen, _w, _h, { tone, look }) => { // Sausages, in one piece
        const spots: readonly Dot[] = [[-0.16, -0.1], [-0.06, -0.12], [0.05, -0.11], [0.14, -0.07], [0.15, 0.03], [0.07, 0.07], [-0.03, 0.05], [-0.13, 0.07]];
        for (let i = 0; i < spots.length - 1; i++) {
          const [a, b] = [between(spots[i], spots[i + 1], 0.1), between(spots[i], spots[i + 1], 0.9)];
          pen.limb(tone(8, 0.48), [a, b], [0.034, 0.034]);
          pen.line(light(look, tone(8, 0.48), 0.5), 0.01, between(a, b, 0.2), between(a, b, 0.6));
        }
      }],
      [0, 0.22, 0.44, 0.26, cloth(1, 3)],
      [0, 0.48, 0.3, 0.28, (pen, _w, _h, { any, look }) => { // One slipper, not his
        const plush = any(3);
        pen.blob(deep(look, plush, 0.4), [[-0.05, 0.12], [-0.07, -0.02], [-0.06, -0.1], [0, -0.125], [0.06, -0.1], [0.07, -0.02], [0.05, 0.12]]);
        pen.blob(plush, [[-0.07, 0.0], [-0.066, -0.09], [0, -0.12], [0.066, -0.09], [0.07, 0.0], [0, 0.02]]);
        pen.ball(look.pale, 0, -0.05, 0.032);
        pen.arc(look.ink, 0.024, 0.066, 0.06, 0.03, 1.8, 4.6);
      }],
      [0.3, 0.48, 0.36, 0.28, (pen, w, _h, { any, look, wood }) => { // Bowl
        pen.ball(any(0), 0, 0.01, w / 2 - 0.03, 0.115);
        pen.ball(deep(look, any(0), 0.4), 0, 0, w / 2 - 0.07, 0.08);
        for (let i = 0; i < 11; i++) pen.ball(lerpColor(wood, look.pale, 0.2 + (i % 3) * 0.12), ...polar(i ? 0.03 + (i % 3) * 0.024 : 0, i * 2.4), 0.022, 0.018, i, 0.008);
      }],
      [0.44, 0.34, 0.22, 0.14, socks(4)],
      [0.66, 0.34, 0.54, 0.42, (pen, w, h, { look, tone, company, wood }) => {
        const fur = lerpColor(wood, look.pale, 0.34);
        if (!company) {
          bone(pen, { look, tone } as Kit, 0.19);
          return;
        }
        const ear = lerpColor(wood, look.ink, 0.3);
        pen.blob(fur, [[-w / 2 + 0.02, 0.02], [-0.16, -h / 2 + 0.03], [0.08, -h / 2 + 0.02], [w / 2 - 0.03, -0.06], [w / 2 - 0.03, 0.12], [0.1, h / 2 - 0.02], [-0.14, h / 2 - 0.02]]);
        pen.limb(fur, [[w / 2 - 0.06, 0.06], [w / 2 + 0.03, 0.0], [w / 2 + 0.04, -0.1]], [0.03, 0.026, 0.014]);
        for (const y of [-0.04, 0.02]) pen.curve(deep(look, fur, 0.35), 0.012, [[0.06, y + 0.1], [0.15, y + 0.12], [0.2, y + 0.07]]);
        pen.at(-0.08, 0.0, 0.115, (head) => {
          head.ball(fur, 0, 0, 1.02, 1.0);
          head.blob(look.pale, [[0, -0.95], [0.2, -0.3], [0.5, 0.4], [0, 0.95], [-0.5, 0.4], [-0.2, -0.3]], 0);
          for (const side of [-1, 1]) head.blob(ear, [[side * 0.6, -0.76], [side * 1.2, -0.6], [side * 1.36, 0.3], [side * 1.02, 0.6], [side * 0.84, -0.1]]);
          furryFace(head, look.pale, 'open', look.ink);
          head.blob(tone(350, 0.56), [[-0.14, 0.58], [0.14, 0.58], [0.15, 0.94], [0, 1.06], [-0.15, 0.94]], 0.08);
        }, 0, false, 0.12);
        for (const side of [-1, 1]) pen.ball(fur, -0.08 + side * 0.1, h / 2 - 0.05, 0.045, 0.034);
      }],
    ],
    pocket: (pen, _w, _h, kit) => {
      pen.at(0, 0, 0.5, (p) => bone(p, kit, 0.17), 0.5);
    },
  },
  { // A painter
    cells: [
      [0, 0, 0.56, 0.42, (pen, _w, _h, { wood, look, any }) => {
        const board = lerpColor(wood, look.pale, 0.4);
        pen.blob(board, [[-0.25, 0.02], [-0.18, -0.15], [0.02, -0.19], [0.21, -0.12], [0.25, 0.03], [0.14, 0.09], [0.09, 0.17], [-0.12, 0.18]]);
        pen.ball(deep(look, board, 0.6), 0.12, 0.02, 0.034, 0.026, 0, 0.01);
        for (let i = 0; i < 6; i++) {
          const [x, y] = polar(0.15, 2.2 + i * 0.66, 0, 0);
          pen.blob(any(i), [[x - 0.045, y], [x - 0.02, y - 0.04], [x + 0.03, y - 0.03], [x + 0.045, y + 0.012], [x + 0.01, y + 0.04]], 0.01);
          pen.disc(light(look, any(i), 0.6), x - 0.012, y - 0.014, 0.01);
        }
      }],
      [0.56, 0, 0.64, 0.22, (pen, w, h, { look, any, steel }) => { // Tubes
        const n = 6;
        for (let i = 0; i < n; i++) pen.at(-w / 2 + (i + 0.5) * (w / n), 0, 1, (p) => {
          p.poly(lerpColor(look.pale, steel, 0.4), [[-0.04, -h / 2 + 0.02], [0.04, -h / 2 + 0.02], [0.028, h / 2 - 0.05], [-0.028, h / 2 - 0.05]]);
          p.flat(any(i), -0.036, -0.03, 0.072, 0.07);
          p.box(any(i), -0.016, h / 2 - 0.05, 0.032, 0.034, 0.006, 0.008);
        }, 0);
      }],
      [0.56, 0.22, 0.34, 0.3, shirt(4, 1)],
      [0.9, 0.22, 0.3, 0.3, (pen, _w, _h, { any }) => {
        pen.blob(any(1), [[-0.13, 0.03], [-0.11, -0.08], [0, -0.125], [0.12, -0.07], [0.135, 0.04], [0.04, 0.115], [-0.07, 0.105]]);
        pen.line(any(1), 0.024, [0.01, -0.02], [0.03, -0.05]);
        pen.arc(withAlpha(pen.look.ink, 0.3), 0.012, 0, 0.0, 0.085, 0.4, 2.4);
      }],
      [0, 0.42, 0.56, 0.34, (pen, w, h, { look, tone, wood }) => { // A small picture that is still wet
        pen.box(lerpColor(wood, look.pale, 0.2), -w / 2 + 0.015, -h / 2 + 0.015, w - 0.03, h - 0.03, 0.01);
        const inner = (c: Ctx) => c.rect(-w / 2 + 0.045, -h / 2 + 0.045, w - 0.09, h - 0.09);
        pen.form(tone(200, 0.7), inner, 0.008);
        pen.clip(inner, () => {
          pen.disc(tone(46, 0.78), 0.12, -0.05, 0.04);
          pen.blob(tone(140, 0.44), [[-0.3, 0.05], [-0.12, -0.03], [0.04, 0.05], [0.2, 0.0], [0.3, 0.06], [0.3, 0.2], [-0.3, 0.2]], 0.01);
          pen.blob(tone(20, 0.5), [[-0.3, 0.12], [-0.05, 0.08], [0.3, 0.12], [0.3, 0.2], [-0.3, 0.2]], 0.01);
        });
      }],
      [0.56, 0.52, 0.64, 0.24, (pen, w, h, { look, any, wood }) => { // Brushes in a roll
        pen.box(any(2), -w / 2 + 0.01, -h / 2 + 0.03, w - 0.02, h - 0.04, 0.02);
        for (let i = 0; i < 7; i++) {
          const x = -w / 2 + 0.08 + i * 0.08;
          pen.box(i % 2 ? wood : any(i + 3), x - 0.011, -h / 2 + 0.05, 0.022, h - 0.09, 0.008, 0.009);
          pen.box(lerpColor(look.pale, look.ink, 0.35), x - 0.014, -h / 2 + 0.03, 0.028, 0.03, 0.002, 0.008);
          pen.blob(any(i), [[x - 0.016, -h / 2 + 0.03], [x, -h / 2 - 0.03], [x + 0.016, -h / 2 + 0.03]], 0.008);
        }
        pen.box(deep(look, any(2), 0.2), -w / 2 + 0.01, 0.02, w - 0.02, h / 2 - 0.03, [0, 0, 0.02, 0.02]);
      }],
    ],
    pocket: (pen, _w, _h, { tone, look }) => {
      pen.blob(tone(8, 0.48), [[0, -0.05], [0.06, -0.06], [0.075, 0.02], [0.03, 0.08], [0, 0.066], [-0.03, 0.08], [-0.075, 0.02], [-0.06, -0.06]]);
      pen.line(tone(30, 0.36), 0.014, [0, -0.05], [0.01, -0.085]);
      pen.disc(look.pale, -0.035, -0.015, 0.012, 0.02, 0.4);
    },
  },
  { // Somebody who wants to look at the moon from there
    cells: [
      [0, 0, 0.84, 0.24, (pen, _w, _h, { gold, any, look }) => {
        const tube = any(0);
        pen.box(tube, -0.02, -0.095, 0.38, 0.19, 0.02);
        pen.box(deep(look, tube, 0.2), -0.22, -0.07, 0.22, 0.14, 0.02);
        pen.box(tube, -0.36, -0.046, 0.16, 0.092, 0.02);
        for (const [x, h] of [[-0.03, 0.2], [0.33, 0.2], [-0.22, 0.15], [-0.38, 0.1]]) pen.box(gold, x, -h / 2, 0.036, h, 0.01);
        pen.line(light(look, tube, 0.6), 0.018, [0.04, -0.055], [0.28, -0.055]);
      }],
      [0.84, 0, 0.36, 0.38, (pen, _w, _h, { look, gold, tone }) => { // A cushion with craters
        const moon = lerpColor(tone(48, 0.8), look.pale, 0.4);
        pen.ball(moon, 0, 0, 0.165);
        for (const [x, y, r] of [[-0.06, -0.05, 0.04], [0.06, -0.02, 0.026], [-0.01, 0.07, 0.034], [0.07, 0.08, 0.018], [0.03, -0.1, 0.02]]) pen.disc(deep(look, moon, 0.18), x, y, r);
        pen.arc(deep(look, moon, 0.35), 0.01, 0, 0, 0.145, 0.3, 2.2);
      }],
      [0, 0.24, 0.42, 0.52, (pen, w, h, { look, tone }) => { // A chart of the sky
        const night = lerpColor(look.ink, tone(225, 0.3), 0.6);
        pen.box(night, -w / 2 + 0.012, -h / 2 + 0.012, w - 0.024, h - 0.024, 0.01);
        const bright = distinct(night, [look.pale], 90);
        const spots: readonly Dot[] = [[-0.13, -0.16], [-0.04, -0.1], [0.05, -0.15], [0.12, -0.04], [0.03, 0.03], [-0.09, 0.02], [-0.12, 0.14], [0.02, 0.17], [0.13, 0.12]];
        pen.line(withAlpha(bright, 0.6), 0.007, spots[0], spots[1], spots[2], spots[3], spots[4], spots[5], spots[1]);
        pen.line(withAlpha(bright, 0.6), 0.007, spots[6], spots[7], spots[8]);
        spots.forEach(([x, y], i) => pen.disc(bright, x, y, 0.009 + (i % 3) * 0.004));
        for (const x of [-w / 6, w / 6]) pen.line(lerpColor(night, look.pale, 0.2), 0.007, [x, -h / 2 + 0.02], [x, h / 2 - 0.02]);
      }],
      [0.42, 0.24, 0.42, 0.26, shirt(2, 6)],
      [0.42, 0.5, 0.42, 0.26, socks(3)],
      [0.84, 0.38, 0.36, 0.38, (pen, _w, _h, { any, look, tone }) => { // Night cap
        pen.form(any(1), (c) => {
          c.moveTo(-0.14, 0.1);
          c.bezierCurveTo(-0.15, -0.14, 0.02, -0.2, 0.14, -0.1);
          c.quadraticCurveTo(0.17, -0.04, 0.13, 0.04);
          c.quadraticCurveTo(0.11, -0.05, 0.09, -0.02);
          c.quadraticCurveTo(0.12, 0.02, 0.1, 0.1);
          c.closePath();
        });
        for (const [x, y] of [[-0.06, -0.05], [0.02, 0.02], [-0.04, 0.05], [0.04, -0.09]]) pen.disc(tone(46, 0.76), x, y, 0.013);
        pen.limb(look.pale, [[-0.14, 0.115], [0.1, 0.115]], [0.032, 0.032]);
        pen.ball(look.pale, 0.13, 0.055, 0.034);
      }],
    ],
    pocket: (pen, w, h, { look, tone, any }) => {
      pen.box(any(3), -w / 2 + 0.03, -h / 2 + 0.03, w - 0.06, h - 0.03, 0.02);
      pen.ball(tone(48, 0.85), 0, 0.02, 0.035, 0.035, 0, 0.01);
      pen.box(look.ink, -0.05, -h / 2 + 0.01, 0.1, 0.03, 0.01, 0);
    },
  },
];

// ── The suitcase itself ─────────

const [WIDE, DEEP, RIM] = [1.2, 0.76, 0.055];

/** Soft shade along the inner edge of a tray */
function innerShade(pen: Pen, x: number, y: number, w: number, h: number) {
  for (const k of [0.1, 0.066, 0.034]) {
    pen.flat(withAlpha(pen.look.ink, 0.09), x, y, w, k);
    pen.flat(withAlpha(pen.look.ink, 0.09), x, y, k * 0.8, h);
  }
}

function lining(pen: Pen, kind: number, x: number, y: number, color: string, mark: string) {
  const [w, h] = [WIDE, DEEP];
  pen.flat(color, x, y, w, h);
  if (kind === 0) for (let j = 0; j < 7; j++) for (let i = 0; i < 11; i++) pen.disc(mark, x + 0.03 + i * 0.12 + (j % 2) * 0.06, y + 0.05 + j * 0.112, 0.022);
  else if (kind === 1) for (let i = 0; i < 16; i++) pen.flat(mark, x + i * 0.08, y, 0.036, h);
  else if (kind === 2) for (let j = 0; j < 7; j++) for (let i = 0; i < 9; i++) {
    const [cx, cy] = [x + 0.03 + i * 0.15 + (j % 2) * 0.075, y + 0.04 + j * 0.12];
    pen.facet(mark, [cx, cy - 0.045], [cx + 0.034, cy], [cx, cy + 0.045], [cx - 0.034, cy]);
  } else if (kind === 3) for (let j = 0; j < 8; j++) for (let i = 0; i < 11; i++) pen.arc(mark, 0.014, x + i * 0.12 + (j % 2) * 0.06, y + 0.08 + j * 0.1, 0.055, Math.PI, TAU);
  else if (kind === 4) for (let j = 0; j < 6; j++) for (let i = 0; i < 9; i++) {
    const [cx, cy] = [x + 0.05 + i * 0.15 + (j % 2) * 0.075, y + 0.06 + j * 0.135];
    for (let k = 0; k < 5; k++) pen.disc(mark, ...polar(0.026, k * 1.256 - 1.57, cx, cy), 0.017);
    pen.disc(color, cx, cy, 0.012);
  } else if (kind === 5) for (let j = 0; j < 8; j++) pen.line(mark, 0.02, ...Array.from({ length: 26 }, (_, i): Dot => [x + i * 0.05, y + 0.04 + j * 0.1 + (i % 2) * 0.036]));
  else for (let j = 0; j < 5; j++) for (let i = 0; i < 8; i++) pen.at(x + 0.08 + i * 0.16 + (j % 2) * 0.08, y + 0.08 + j * 0.155, 1, (p) => {
    p.disc(mark, 0, 0, 0.016, 0.044);
    p.line(color, 0.007, [0, -0.03], [0, 0.04]);
  }, (i + j) % 2 ? 0.7 : -0.7);
}

// scheme-mode: semantic — bg for the floor, foregrounds for leather, cloth and things
export const packedSuitcasePuzzle: PatternGenerator = {
  name: 'packed-suitcase-puzzle',
  displayName: 'Packed Suitcase Puzzle',
  description:
    'Open suitcases from above, packed like puzzles by a diver, a baker, a gardener, a snowman and somebody who takes only hats. A rabbit will not leave the top hat, and a cat fills the gap that a family forgot.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const caseSize = getParam(options, paramDefs, 'caseSize');
    const careless = getParam(options, paramDefs, 'packing');
    const travellers = getParam(options, paramDefs, 'travellers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.4 * caseSize, 104);
    const [slideX, slideY, firstOwner, firstHue, stepRoll] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const floorAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const wood = look.single ? lerpColor(ink, pale, 0.5) : lerpColor(near(look, 32, 0.5), near(look, 20, 0.44), 0.4);

    // Floor boards
    const board = night ? toned(look, lerpColor(bg, wood, 0.4), 0.2) : lerpColor(bg, wood, look.single ? 0.16 : 0.24);
    pen.flat(board, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let j = Math.floor(-halfY / 0.26) - 1; j * 0.26 < halfY + 0.3; j++) {
      const [shade, cut] = rolls(floorAt(j, 0, 9), 2);
      const y = j * 0.26 + slideY * 0.26;
      pen.flat(lerpColor(board, shade < 0.5 ? pale : ink, Math.abs(shade - 0.5) * 0.16), -halfX - 0.1, y, halfX * 2 + 0.2, 0.26);
      pen.line(lerpColor(board, ink, 0.24), 0.008, [-halfX - 0.1, y], [halfX + 0.1, y]);
      for (let i = Math.floor(-halfX / 1.9) - 1; i * 1.9 < halfX + 2; i++) {
        const x = (i + cut) * 1.9;
        pen.line(lerpColor(board, ink, 0.24), 0.008, [x, y], [x, y + 0.26]);
        for (const dy of [0.06, 0.2]) pen.disc(lerpColor(board, ink, 0.3), x + 0.03, y + dy, 0.008);
        pen.curve(lerpColor(board, ink, 0.12), 0.008, [[x + 0.3, y + 0.13], [x + 0.6, y + 0.09], [x + 1, y + 0.15], [x + 1.4, y + 0.12]]);
      }
    }

    const [across, down] = [1.46, 2.02];
    const strong = colors.map((color) => toned(look, color, night ? 0.46 : 0.42));
    const vivid = colors.map((color) => toned(look, color, 0.56));
    const step = pick([1, 5, 7], stepRoll);
    for (let col = Math.floor((-halfX - slideX * across) / across) - 1; col * across + slideX * across < halfX + across; col++) {
      const lift = wrap(col, 2) * down * 0.5 + (floorAt(col, 0, 8)() - 0.5) * 0.3 + (slideY - 0.5) * 0.7;
      for (let row = Math.floor((-halfY - lift) / down) - 1; row * down + lift < halfY + down; row++) {
        const [x, y] = [(col + slideX) * across, row * down + lift];
        if (x + 1 < -halfX || x - 1 > halfX || y + 1.3 < -halfY || y - 1.2 > halfY) continue;
        const own = rolls(placeAt(col, row), 14);
        const serial = col * 3 + row;
        const owner = OWNERS[wrap(serial * step + Math.floor(firstOwner * OWNERS.length), OWNERS.length)];
        const leather = strong[wrap(serial + Math.floor(firstHue * 7), strong.length)];
        const trim = look.single ? lerpColor(leather, pale, 0.4) : distinct(leather, [lerpColor(near(look, 30, 0.5), pale, 0.15), near(look, 44, 0.66), pale], 60);
        const silk = look.single ? lerpColor(ink, pale, 0.9) : lerpColor(toned(look, colors[wrap(serial * 2 + 1 + Math.floor(own[0] * 2), colors.length)], 0.76), pale, night ? 0.08 : 0.2);
        const silkMark = lerpColor(silk, distinct(silk, [leather, ink], 60), 0.4);
        const start = Math.floor(own[1] * colors.length);
        const kit: Kit = {
          look,
          floor: silk,
          any: (k) => distinct(silk, [(k % 3 === 1 ? vivid : strong)[(start + k) % strong.length], strong[(start + k + 1) % strong.length], ink, pale], 74),
          tone: (hue, level) => distinct(silk, [near(look, hue, level), near(look, hue, level > 0.55 ? level - 0.24 : level + 0.24), ink, pale], 52),
          steel: distinct(silk, [lerpColor(pale, ink, 0.3), lerpColor(ink, pale, 0.3)], 40),
          gold: look.single ? lerpColor(ink, pale, 0.62) : near(look, 45, 0.66),
          wood,
          company: own[2] < travellers,
          skin: look.skins[Math.floor(own[3] * look.skins.length)],
        };
        const tilt = (own[4] - 0.5) * (0.05 + careless * 0.12);

        pen.at(x, y, 1, (spot) => {
          const left = -WIDE / 2;
          // Shadow on the boards
          spot.box(withAlpha(ink, night ? 0.4 : 0.2), left - RIM + 0.05, -DEEP - RIM + 0.06, WIDE + RIM * 2, (DEEP + RIM) * 2 + 0.03, 0.1, 0);
          // The lid, its lining and what is behind the straps
          spot.box(leather, left - RIM, -DEEP - RIM - 0.02, WIDE + RIM * 2, DEEP + RIM + 0.03, [0.09, 0.09, 0.03, 0.03]);
          const lid = (c: Ctx) => c.roundRect(left, -DEEP - 0.02, WIDE, DEEP, [0.05, 0.05, 0.01, 0.01]);
          spot.form(silk, lid, 0.012);
          spot.clip(lid, () => {
            lining(spot, Math.floor(own[5] * 7), left, -DEEP - 0.02, silk, silkMark);
            innerShade(spot, left, -DEEP - 0.02, WIDE, DEEP);
            // Something behind the net
            const [px, py] = [left + 0.27 + own[6] * 0.3, -0.3];
            spot.at(px, py, 1.25, (p) => owner.pocket(p, 0.24, 0.2, kit), (own[7] - 0.5) * 0.5);
            spot.at(px + 0.38, py - 0.0, 1, (p) => {
              p.box(pale, -0.12, -0.09, 0.24, 0.17, 0.008);
              p.box(kit.any(1), 0.05, -0.075, 0.055, 0.06, 0.004, 0.008);
              for (const dy of [0.0, 0.035]) p.line(lerpColor(pale, ink, 0.55), 0.008, [-0.09, dy], [-0.03, dy - 0.006], [0.02, dy]);
            }, 0.12 - own[7] * 0.3);
            spot.flat(withAlpha(silkMark, 0.55), left, -0.23, WIDE, 0.25);
            for (let i = 0; i < 20; i++) for (const side of [-1, 1]) spot.line(withAlpha(leather, 0.5), 0.006, [left + i * 0.066 - 0.03, -0.23], [left + i * 0.066 + side * 0.24 - 0.03, 0.0]);
            spot.limb(leather, [[left, -0.235], [0, -0.215], [-left, -0.235]], [0.018, 0.018, 0.018], 0.01);
          });
          // Crossed straps
          const strap = distinct(silk, [trim, leather], 60);
          for (const side of [-1, 1]) spot.line(deep(look, strap, 0.6), 0.054, [side * 0.52, -DEEP + 0.02], [side * 0.08, -0.52]);
          for (const side of [-1, 1]) spot.line(strap, 0.038, [side * 0.52, -DEEP + 0.02], [side * 0.08, -0.52]);
          spot.box(kit.gold, -0.09, -0.57, 0.18, 0.1, 0.02);
          spot.box(silk, -0.055, -0.545, 0.11, 0.05, 0.01, 0.01);
          // Hinges
          for (const hx of [-0.42, 0.42]) spot.box(kit.gold, hx - 0.06, -0.035, 0.12, 0.07, 0.015);

          // The bottom half and what is in it
          spot.box(leather, left - RIM, 0.01, WIDE + RIM * 2, DEEP + RIM + 0.02, [0.03, 0.03, 0.09, 0.09]);
          spot.line(light(look, leather, 0.35), 0.012, [left - RIM + 0.03, DEEP - 0.1], [left - RIM + 0.03, 0.06]);
          const tray = (c: Ctx) => c.roundRect(left, 0.02, WIDE, DEEP, [0.01, 0.01, 0.05, 0.05]);
          spot.form(deep(look, silk, 0.3), tray, 0.012);
          const handle = distinct(leather, [trim, ink], 50);
          spot.stroke(deep(look, handle, 0.6), 0.06, (c) => c.roundRect(-0.14, DEEP + RIM - 0.01, 0.28, 0.085, 0.04));
          spot.stroke(handle, 0.036, (c) => c.roundRect(-0.14, DEEP + RIM - 0.01, 0.28, 0.085, 0.04));
          for (const lx of [-0.4, 0.4]) spot.box(kit.gold, lx - 0.05, DEEP + RIM - 0.06, 0.1, 0.075, 0.015);
          for (const [cx, cy, a] of [[left - RIM, -DEEP - RIM - 0.02, 0], [-left + RIM, -DEEP - RIM - 0.02, 1], [-left + RIM, DEEP + RIM + 0.03, 2], [left - RIM, DEEP + RIM + 0.03, 3]]) spot.at(cx, cy, 1, (p) => p.form(trim, (c) => {
            c.moveTo(0.16, 0);
            c.lineTo(0.08, 0);
            c.quadraticCurveTo(0, 0, 0, 0.08);
            c.lineTo(0, 0.16);
            c.quadraticCurveTo(0.05, 0.13, 0.055, 0.055);
            c.quadraticCurveTo(0.13, 0.05, 0.16, 0);
          }, 0.01), a * Math.PI / 2);

          spot.at(left, 0.02, 1, (inside) => {
            // First what lies flat, then what is on top of it
            for (const [i, [cx, cy, w, h, fill]] of owner.cells.entries()) {
              const roll = own[8 + (i % 5)];
              const loose = (roll - 0.5) * careless * 0.3;
              inside.at(cx + w / 2 + loose * 0.1, cy + h / 2 + (own[8 + ((i + 2) % 5)] - 0.5) * careless * 0.06, 1, (p) => fill(p, w, h, kit), loose);
            }
            owner.over?.(inside, kit);
            innerShade(inside, 0, 0, WIDE, DEEP);
            // The last things hang out
            if (careless > own[13]) {
              const wool = kit.any(2);
              inside.limb(wool, [[WIDE - 0.13, DEEP - 0.03], [WIDE - 0.1, DEEP + 0.1], [WIDE - 0.13, DEEP + 0.27]], [0.056, 0.06, 0.048]);
              inside.box(light(look, wool, 0.6), WIDE - 0.182, DEEP + 0.24, 0.105, 0.055, 0.015, 0.01);
            }
            if (careless > own[12]) {
              const tie = kit.any(3);
              inside.limb(tie, [[0.12, DEEP * 0.6], [0.02, DEEP * 0.62], [-0.12, DEEP * 0.58], [-0.2, DEEP * 0.72]], [0.018, 0.024, 0.036, 0.05]);
              for (const t of [0.35, 0.6, 0.85]) inside.line(light(look, tie, 0.6), 0.014, between([0.1, DEEP * 0.58], [-0.2, DEEP * 0.66], t), between([0.12, DEEP * 0.66], [-0.17, DEEP * 0.76], t));
            }
          });
          // A label without a name
          spot.line(kit.gold, 0.01, [0.1, DEEP + RIM + 0.07], [0.22, DEEP + 0.16]);
          spot.at(0.24, DEEP + 0.17, 1, (p) => {
            p.box(pale, -0.02, -0.045, 0.17, 0.09, 0.015);
            p.disc(ink, 0.0, 0, 0.009);
            for (const dy of [-0.014, 0.014]) p.line(lerpColor(pale, ink, 0.5), 0.007, [0.035, dy], [0.12, dy]);
          }, 0.3 + own[7] * 0.4);
        }, tilt);

        // Who is waiting, and what did not fit
        const [what, dx, hue] = rolls(floorAt(col, row, 2), 3);
        const gapY = y + down / 2 + 0.02;
        const aside = x - 0.16 - dx * 0.28;
        const pair = distinct(board, [strong[Math.floor(hue * strong.length)], ...strong, ink], 74);
        if (what < travellers * 0.7) for (const s of [-1, 1]) pen.at(aside + s * 0.09, gapY + 0.03 + (s > 0 ? 0.02 : 0), 1, (p) => {
          p.disc(withAlpha(ink, 0.2), 0.02, 0.01, 0.07, 0.11);
          p.blob(pair, [[0, -0.12], [0.05, -0.08], [0.052, 0.0], [0.045, 0.08], [-0.045, 0.08], [-0.052, 0.0], [-0.05, -0.08]]);
          for (const ly of [-0.05, -0.02]) p.line(pale, 0.01, [-0.024, ly], [0.024, ly - 0.006]);
          p.box(distinct(pair, [strong[Math.floor(hue * strong.length + 2) % strong.length], ink], 70), -0.058, 0.02, 0.116, 0.1, 0.04);
        }, s * 0.16);
        else pen.at(aside, gapY + 0.02, 1, (p) => {
          if (hue < 0.5) {
            p.limb(pair, [[-0.12, -0.05], [0.02, -0.04], [0.05, 0.05]], [0.042, 0.042, 0.04]);
            p.limb(pale, [[-0.12, -0.05], [-0.08, -0.049]], [0.044, 0.044], 0.01);
          } else {
            p.ball(pair, 0, 0, 0.085);
            p.clip((c) => c.arc(0, 0, 0.085, 0, TAU), () => p.facet(pale, [0, 0], polar(0.2, 0.4), polar(0.2, 1.5)));
            p.clip((c) => c.arc(0, 0, 0.085, 0, TAU), () => p.facet(pale, [0, 0], polar(0.2, 3.5), polar(0.2, 4.6)));
          }
        }, dx * 3);
      }
    }
    ctx.restore();
  },
};
