import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stallSize', label: 'Stall Size', min: 0.85, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'awningDesigns', label: 'Awning Designs', min: 2, max: 10, step: 1, defaultValue: 10 },
  { type: 'slider', key: 'crowd', label: 'Crowd', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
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
  protected fork(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
  }
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.fork(pixel * size, rim));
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
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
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

// ── Palette ─────────

/** Named tones of the palette. With a single foreground colour they are steps between ink and pale. */
interface Paint {
  by: (level: number) => string;
  /** The palette's colour closest to a hue, at a brightness; `mono` is the step for a single colour */
  hue: (hue: number, level: number, mono?: number) => string;
  line: string;
  white: string;
  cream: string;
  bright: string[];
}

function paintOf(look: Look): Paint {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const hue = (h: number, level: number, mono = level) => (single ? by(mono) : near(look, h, level));
  const white = lerpColor(pale, '#ffffff', single ? 0 : 0.45);
  return {
    by,
    hue,
    line: lerpColor(ink, hue(20, 0.2), 0.3),
    white,
    cream: lerpColor(pale, hue(38, 0.84, 0.94), 0.5),
    bright: single ? [by(0.88), by(0.34), by(0.66), by(0.5), by(0.78), by(0.24)] : [hue(4, 0.52), hue(44, 0.68), hue(208, 0.42), hue(158, 0.46), hue(300, 0.44), hue(20, 0.7)],
  };
}
const from = <T,>(list: readonly T[], i: number): T => list[wrap(Math.floor(i), list.length)];// ── Straight from above. Stalls sell towards +y ─────────

interface Goods {
  wood: string;
  fruit: readonly string[];
  leaf: string;
  white: string;
  cream: string;
  line: string;
  shadow: string;
}

function crate(pen: Pen, x: number, y: number, kind: number, { wood, fruit, leaf, white, line }: Goods) {
  pen.box(wood, x - 0.085, y - 0.065, 0.17, 0.13, 0.012, 0.009);
  pen.flat(deep(pen.look, wood, 0.4), x - 0.07, y - 0.05, 0.14, 0.1, 0.008);
  const tone = from(fruit, kind);
  const sort = wrap(kind, 5);
  if (sort === 0) for (let i = 0; i < 6; i++) pen.ball(tone, x - 0.046 + (i % 3) * 0.046, y - 0.024 + Math.floor(i / 3) * 0.047, 0.027, 0.027, 0, 0.006);
  else if (sort === 1) for (const s of [-1, 1]) {
    pen.ball(tone, x + s * 0.034, y, 0.036, 0.046, 0, 0.007);
    pen.facet(leaf, [x + s * 0.034, y - 0.01], [x + s * 0.034 - 0.02, y - 0.045], [x + s * 0.034 + 0.02, y - 0.045]);
  }
  else if (sort === 2) for (let i = 0; i < 4; i++) pen.limb(tone, [[x - 0.05 + i * 0.033, y + 0.04], [x - 0.054 + i * 0.033, y - 0.03]], [0.016, 0.01], 0.006);
  else if (sort === 3) for (const s of [-1, 1]) for (let k = 0; k < 5; k++) pen.disc(k % 2 ? leaf : lerpColor(leaf, white, 0.4), ...polar(0.022, k * 1.257, x + s * 0.034, y), 0.022);
  else for (const s of [-1, 1]) {
    pen.ball(tone, x + s * 0.034, y, 0.037, 0.043, 0, 0.007);
    for (const k of [-1, 1]) pen.line(line, 0.006, [x + s * 0.034 + k * 0.014, y - 0.036], [x + s * 0.034 + k * 0.014, y + 0.036]);
  }
}

/** The roof, 0.6 wide, scalloped at the front */
function awning(pen: Pen, design: number, a: string, b: string, plain = false) {
  const [w, back, front] = [0.31, -0.24, 0.12];
  const n = 6;
  const trace = (c: Ctx) => {
    c.moveTo(-w, back);
    c.lineTo(w, back);
    c.lineTo(w, front);
    for (let i = 0; i < n; i++) c.arc(w - ((i + 0.5) * w * 2) / n, front, w / n, 0, Math.PI);
    c.closePath();
  };
  pen.form(plain ? a : b, trace);
  if (!plain) pen.clip(trace, () => {
    const step = (w * 2) / n;
    if (design === 0) for (let i = 0; i < n; i += 2) pen.flat(a, -w + i * step, -0.3, step, 0.5);
    else if (design === 1) for (const y of [-0.24, -0.08, 0.08]) pen.flat(a, -w, y, w * 2, 0.08);
    else if (design === 2) for (let i = 0; i < n; i++) for (let k = 0; k < 5; k++) { if ((i + k) % 2) pen.flat(a, -w + i * step, back + k * 0.094, step, 0.094); }
    else if (design === 3) for (let i = -5; i < 6; i += 2) pen.facet(a, [i * 0.09, -0.3], [i * 0.09 + 0.09, -0.3], [i * 0.09 + 0.34, 0.2], [i * 0.09 + 0.25, 0.2]);
    else if (design === 4) {
      pen.flat(a, -w, -0.3, w * 2, 0.6);
      pen.flat(b, -0.21, -0.17, 0.42, 0.22);
      pen.flat(a, -0.13, -0.11, 0.26, 0.1);
    } else if (design === 5) for (let i = 0; i < 15; i++) pen.disc(a, -0.25 + (i % 5) * 0.125, -0.18 + Math.floor(i / 5) * 0.12, 0.034);
    else if (design === 6) for (let i = -3; i < 3; i++) {
      pen.facet(a, [i * step, -0.3], [i * step + step / 2, -0.2], [i * step + step, -0.3], [i * step + step, -0.14], [i * step + step / 2, -0.04], [i * step, -0.14]);
      pen.facet(a, [i * step, 0.02], [i * step + step / 2, 0.12], [i * step + step, 0.02], [i * step + step, 0.3], [i * step, 0.3]);
    }
    else if (design === 7) {
      pen.flat(a, -w, -0.3, w, 0.6);
      for (const s of [-1, 1]) pen.disc(s < 0 ? b : a, s * w * 0.5, -0.05, 0.075);
    } else if (design === 8) for (let i = 0; i < n; i++) pen.flat(i % 3 === 0 ? a : i % 3 === 1 ? b : lerpColor(a, b, 0.5), -w + i * step, -0.3, step, 0.5);
    else for (const [x, y] of [[-0.2, -0.05], [0, -0.05], [0.2, -0.05]]) pen.facet(a, [x, y - 0.15], [x + 0.09, y], [x, y + 0.15], [x - 0.09, y]);
  });
  // The ridge and the fall of the cloth
  pen.facet(withAlpha(pen.look.ink, 0.13), [-w, back], [w, back], [w, -0.09], [-w, -0.09]);
  pen.line(withAlpha(pen.look.ink, 0.45), 0.01, [-w, -0.09], [w, -0.09]);
}

interface Walker {
  shirt: string;
  skin: string;
  hair: string;
  hat: string;
  band: string;
  /** 0 straw hat, 1 cap, 2 bun, 3 scarf, 4 curls, 5 bald */
  kind: number;
}
/** A person from above who looks towards +y */
function person(pen: Pen, { shirt, skin, hair, hat, band, kind }: Walker, step: number, reach = false, carry?: (pen: Pen) => void) {
  const { ink } = pen.look;
  pen.disc(withAlpha(ink, 0.24), 0.035, 0.045, 0.12, 0.085);
  for (const s of [-1, 1]) pen.ball(ink, s * 0.035, 0.055 * step * s, 0.02, 0.034, 0, 0);
  for (const s of [-1, 1]) {
    const hand: Dot = reach ? [s * 0.05, 0.16] : [s * 0.1, 0.045 - s * step * 0.05];
    pen.limb(shirt, [[s * 0.09, 0], [s * 0.12, 0.045], between([s * 0.12, 0.045], hand, 0.7)], [0.034, 0.029, 0.025]);
    pen.ball(skin, hand[0], hand[1], 0.024, 0.024, 0, 0.007);
  }
  if (carry) carry(pen);
  pen.ball(shirt, 0, 0, 0.13, 0.066);
  if (kind === 0) {
    pen.ball(hat, 0, 0.012, 0.118);
    pen.ball(hat, 0, 0.012, 0.064);
    pen.arc(band, 0.016, 0, 0.012, 0.068, 0, TAU);
  } else if (kind === 1) {
    pen.limb(deep(pen.look, hat, 0.25), [[-0.03, 0.08], [0.03, 0.08]], [0.036, 0.036]);
    pen.ball(hat, 0, 0.012, 0.074);
    pen.disc(band, 0, 0.012, 0.016);
  } else if (kind === 2) {
    pen.ball(skin, 0, 0.04, 0.052);
    pen.ball(hair, 0, 0.008, 0.075);
    pen.ball(hair, 0, -0.05, 0.036);
  } else if (kind === 3) {
    pen.poly(hat, [[-0.035, -0.05], [0.035, -0.05], [0.05, -0.125], [-0.05, -0.125]]);
    pen.ball(skin, 0, 0.04, 0.052);
    pen.ball(hat, 0, 0, 0.077);
    for (const s of [-1, 1]) pen.disc(band, s * 0.032, -0.005, 0.013);
  } else if (kind === 4) for (let i = 0; i < 8; i++) pen.ball(hair, ...polar(i ? 0.05 : 0, i * 0.9, 0, 0.012), 0.042, 0.042, 0, i ? 0.01 : 0);
  else {
    pen.ball(skin, 0, 0.012, 0.074);
    pen.arc(hair, 0.03, 0, 0.012, 0.062, Math.PI * 0.95, TAU + 0.15);
  }
}

function dog(pen: Pen, coat: string, patch: string) {
  const { ink } = pen.look;
  pen.disc(withAlpha(ink, 0.22), 0.03, 0.03, 0.07, 0.13);
  pen.limb(coat, [[0, -0.12], [0.03, -0.18], [0.075, -0.2]], [0.018, 0.015, 0.009]);
  for (const s of [-1, 1]) for (const y of [-0.08, 0.06]) pen.ball(coat, s * 0.058, y + 0.02, 0.02, 0.032, 0, 0.007);
  pen.blob(coat, [[0, -0.14], [0.06, -0.09], [0.052, 0], [0.058, 0.08], [0, 0.12], [-0.058, 0.08], [-0.052, 0], [-0.06, -0.09]]);
  pen.disc(patch, 0.012, -0.05, 0.036, 0.046);
  for (const s of [-1, 1]) pen.ball(patch, s * 0.06, 0.13, 0.024, 0.038, s * -0.4, 0.008);
  pen.ball(coat, 0, 0.14, 0.055, 0.058);
  pen.ball(coat, 0, 0.19, 0.028, 0.032);
  pen.disc(ink, 0, 0.214, 0.014);
}

// scheme-mode: semantic — bg tints the paving, foregrounds for awnings, fruit and hats
export const marketSquareOverhead: PatternGenerator = {
  name: 'market-square-overhead',
  displayName: 'Market Square Overhead',
  description:
    'From the church tower the market is a carpet: a cheese rolls between the awnings, a thief of plums runs a perfect circle, two dogs have tied up the mayor, and one stall sells only shade.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stallSize = getParam(options, paramDefs, 'stallSize');
    const awningDesigns = Math.round(getParam(options, paramDefs, 'awningDesigns'));
    const crowd = getParam(options, paramDefs, 'crowd');

    const look = lookOf(bg, fgColors);
    const { ink, single, night } = look;
    const paint = paintOf(look);
    const { by, hue, line, white, cream, bright } = paint;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.3, 72);
    const [slideX, slideY, firstStory, firstAwning, firstTone] = rolls(forkRand(rand), 5);
    const at = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.01);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.74, 1.96];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];

    const stone = single ? by(night ? 0.18 : 0.82) : night ? hue(30, 0.28, 0.2) : lerpColor(hue(34, 0.84, 0.86), white, 0.4);
    const stone2 = lerpColor(stone, night ? hue(210, 0.5, 0.5) : white, night ? 0.14 : 0.42);
    const stone3 = lerpColor(stone, line, night ? 0.3 : 0.12);
    const goods: Goods = { wood: hue(28, 0.5, 0.52), fruit: [hue(24, 0.62, 0.8), hue(4, 0.5, 0.45), hue(46, 0.76, 0.94), hue(300, 0.38, 0.3), hue(100, 0.56, 0.6)], leaf: hue(130, 0.44, 0.36), white, cream, line, shadow: withAlpha(ink, 0.24) };
    const plum = hue(290, 0.32, 0.22);
    const walker = (row: number, col: number, i: number): Walker => {
      const own = rolls(at(row, col, 20 + i), 6);
      const shirt = distinct(stone, [pick(bright, own[0]), line], 60);
      const skin = pick(look.skins, own[1]);
      return { shirt, skin, hair: pick(look.hairs, own[2]), hat: distinct(shirt, [pick([cream, hue(44, 0.76, 0.9), white, hue(4, 0.48, 0.4), hue(210, 0.42, 0.35)], own[3]), cream, ink], 70), band: pick([hue(4, 0.48, 0.3), line], own[4]), kind: [0, 1, 2, 0, 3, 4, 5, 0][Math.floor(own[5] * 8)] };
    };
    const rings: { x: number; y: number; row: number; col: number; story: number }[] = [];
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + 1.3; row++) {
      const shift = offX + wrap(row, 2) * across * 0.5;
      for (let col = Math.floor((-halfX - shift) / across) - 1; col * across + shift < halfX + 1.4; col++) rings.push({ x: col * across + shift, y: row * down + offY, row, col, story: wrap(col + row * 2 + Math.floor(firstStory * 4), 4) });
    }

    // ── Paving in calm bands ─────────
    pen.flat(stone, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const slab = 0.34;
    for (let i = Math.floor(-halfX / slab) - 1; i * slab < halfX; i++) for (let k = Math.floor(-halfY / slab) - 1; k * slab < halfY; k++) if (wrap(i + k, 2)) pen.flat(lerpColor(stone, stone3, 0.4), i * slab, k * slab, slab, slab);
    for (const { x, y } of rings) {
      pen.disc(stone3, x, y, 1.12);
      pen.disc(stone2, x, y, 1.06);
      pen.disc(stone, x, y, 0.58);
      for (const [r, n] of [[0.52, 22], [0.36, 16]]) for (let i = 0; i < n; i++) pen.disc(stone3, ...polar(r, (i * TAU) / n, x, y), 0.02);
    }

    for (const { x, y, row, col, story } of rings) {
      const own = rolls(at(row, col), 30);
      const turn = own[0] * TAU;

      // ── The fountain ─────────
      pen.disc(goods.shadow, x + 0.03, y + 0.04, 0.27);
      pen.ball(by(night ? 0.62 : 0.72), x, y, 0.255);
      const water = hue(200, 0.62, 0.7);
      pen.ball(water, x, y, 0.205);
      for (const r of [0.165, 0.12]) pen.arc(lerpColor(water, white, 0.55), 0.014, x, y, r, turn, turn + 4.6);
      for (let i = 0; i < 6; i++) pen.limb(white, [polar(0.04, i * 1.047 + turn, x, y), polar(0.13, i * 1.047 + turn + 0.25, x, y)], [0.009, 0.016], 0);
      pen.ball(by(night ? 0.72 : 0.6), x, y, 0.062);
      pen.disc(white, x, y, 0.028);

      // ── A ring of six stalls with one way in ─────────
      for (let i = 0; i < 6; i++) {
        const a = turn + ((i + 1) * TAU) / 7;
        const key = i + col * 3 + row * 5 + 90 + Math.floor(firstAwning * 10);
        const shade = story === 3 && i === 2;
        pen.at(...polar(0.815, a, x, y), stallSize, (p) => {
          p.box(goods.shadow, -0.29, -0.2, 0.64, 0.42, 0.03, 0);
          if (shade) {
            // Sells shade, and it is sold out
            p.flat(withAlpha(ink, 0.36), -0.33, 0.08, 0.66, 0.2, 0.04);
            for (const [k, sx] of [-0.19, 0.02, 0.21].entries()) p.at(sx, 0.12, 0.86, (q) => person(q, walker(row, col, 10 + k), 0.2), 0);
          } else {
            p.box(goods.wood, -0.3, 0.02, 0.6, 0.26, 0.015);
            for (const k of [0, 1, 2]) crate(p, -0.195 + k * 0.195, 0.205, key * 2 + (k === 1 ? 1 : 0) * 3 + k, goods);
            if (own[i + 1] < 0.7) p.at(0.02, -0.27, 0.9, (q) => person(q, walker(row, col, i), 0));
          }
          const color = shade ? line : from(bright, key + Math.floor(firstTone * 6));
          awning(p, Math.floor((wrap(key * 3, 10) * awningDesigns) / 10), color, distinct(color, [wrap(key, 3) ? white : cream, cream, ink], 90), shade);
        }, a + Math.PI / 2, false, 0.011);
      }

      // ── Inside the ring ─────────
      if (story === 1) {
        // The thief runs a perfect circle and loses plums on it
        ctx.setLineDash([0.05, 0.045]);
        pen.arc(plum, 0.014, x, y, 0.42, 0, TAU);
        ctx.setLineDash([]);
        const run = turn + 1;
        for (let i = 1; i < 8; i++) pen.ball(plum, ...polar(0.42 + (i % 2 ? 0.025 : -0.02), run - 0.35 - i * 0.24, x, y), 0.028, 0.028, 0, 0.007);
        pen.at(...polar(0.42, run, x, y), 1.12, (p) => {
          p.ball(cream, 0.13, -0.09, 0.09, 0.1);
          for (const [a, b] of [[0.11, -0.12], [0.16, -0.09], [0.12, -0.06]]) p.ball(plum, a, b, 0.026, 0.026, 0, 0.006);
          person(p, { ...walker(row, col, 12), shirt: white, kind: 1, hat: ink, band: white }, 1.2);
          for (const s of [-1, 1]) p.line(ink, 0.014, [s * 0.09, -0.035], [s * 0.09, 0.035]);
        }, run);
        for (const back of [1.0, 2.55]) pen.at(...polar(0.42, run - back - 1, x, y), 1, (p) => person(p, { ...walker(row, col, 13 + Math.floor(back)), kind: 5 }, 1.2, true), run - back - 1);
      } else for (let i = 0; i < 6; i++) {
        if (own[i + 8] >= crowd * 0.86) continue;
        const a = turn + ((i + 1 + (own[i + 14] - 0.5) * 0.5) * TAU) / 7;
        const buys = own[i + 14] < 0.72;
        const r = buys ? 0.47 : 0.38;
        pen.at(...polar(r, a, x, y), 1, (p) => person(p, walker(row, col, 14 + i), buys ? 0.3 : 0.9, buys && own[i + 14] < 0.3), a + (buys ? -Math.PI / 2 : 0));
      }
      // Through the gap
      if (own[21] < crowd) pen.at(...polar(0.8, turn, x, y), 1, (p) => person(p, walker(row, col, 21), 1, false, (q) => q.box(goods.wood, 0.08, -0.02, 0.1, 0.12, 0.03)), turn + Math.PI / 2);

      // ── Between the rings ─────────
      const [mx, my] = [x + across / 2, y];
      if (story === 0) {
        // The cheese is off
        const cheese = hue(46, 0.78, 0.94);
        for (const k of [-1, 0, 1]) pen.line(lerpColor(stone, line, 0.6), 0.016, [mx + k * 0.09, my - 0.42 + Math.abs(k) * 0.05], [mx + k * 0.09, my - 0.2]);
        pen.disc(goods.shadow, mx + 0.04, my + 0.06, 0.2);
        pen.ball(cheese, mx, my, 0.2);
        pen.arc(hue(30, 0.6, 0.7), 0.026, mx, my, 0.17, 0, TAU);
        for (const [a, b, r] of [[-0.07, -0.05, 0.034], [0.06, 0.02, 0.042], [-0.04, 0.08, 0.026], [0.05, -0.09, 0.022]]) pen.disc(hue(40, 0.62, 0.66), mx + a, my + b, r);
        for (const [i, [a, b]] of ([[-0.12, -0.52], [0.13, -0.62]] as const).entries()) pen.at(mx + a, my + b, 1.05, (p) => person(p, { ...walker(row, col, 2 + i), hat: white, kind: i ? 1 : 0 }, 1.2, true));
        pen.at(mx + 0.03, my + 0.36, 1, (p) => person(p, walker(row, col, 4), 1), -1.2);
      } else if (story === 2) {
        // The mayor and two dogs
        const coats = [hue(26, 0.48, 0.5), white];
        for (const [i, a] of [0.5, 3.5].entries()) {
          const [dx, dy] = polar(0.4, a + own[22] * 0.6, mx, my);
          pen.at(dx, dy, 1.1, (p) => dog(p, coats[i], i ? line : cream), a + own[22] * 0.6);
        }
        pen.at(mx, my, 1.2, (p) => {
          person(p, { shirt: line, skin: look.skins[0], hair: line, hat: ink, band: hue(4, 0.5, 0.5), kind: 0 }, 0.1);
          p.arc(hue(46, 0.76, 0.92), 0.02, 0, 0.05, 0.085, 0.1, Math.PI - 0.1);
        }, own[23] * 6);
        pen.stroke(hue(4, 0.5, 0.6), 0.022, (c) => {
          for (let i = 0; i <= 60; i++) c.lineTo(...polar(0.14 + Math.abs(i - 30) * 0.0082, 0.5 + own[22] * 0.6 + ((i - 30) / 60) * 15.7 + 1.35 + 0.4, mx, my));
        });
      } else {
        // A round table under a parasol
        const tone = from(bright, col + row * 2);
        for (let i = 0; i < 4; i++) if (own[22 + i] < crowd) pen.at(...polar(0.31, i * 1.571 + 0.5, mx, my), 1, (p) => person(p, walker(row, col, 4 + i), 0.2, true), i * 1.571 + 0.5 + Math.PI / 2);
        pen.disc(goods.shadow, mx + 0.04, my + 0.05, 0.24);
        pen.ball(white, mx, my, 0.235);
        for (let i = 0; i < 4; i++) pen.form(tone, (c) => {
          c.moveTo(mx, my);
          c.arc(mx, my, 0.23, i * 1.571, i * 1.571 + 0.785);
        }, 0);
        pen.ball(cream, mx, my, 0.03);
      }
      for (let i = 0; i < 4; i++) {
        if (own[26 + i] >= crowd) continue;
        const s = i < 2 ? -1 : 1;
        const spot: Dot = [mx + (i % 2 ? 0.17 : -0.17) + (own[i + 4] - 0.5) * 0.14, my + s * (0.6 + (i % 2) * 0.12)];
        if (story === 0 && s < 0) continue;
        pen.at(...spot, 1, (p) => person(p, walker(row, col, 8 + i), 0.9, false, i % 2 ? (q) => q.box(goods.wood, 0.08, -0.02, 0.1, 0.12, 0.03) : undefined), own[i + 9] * TAU);
      }
    }
    ctx.restore();
  },
};
