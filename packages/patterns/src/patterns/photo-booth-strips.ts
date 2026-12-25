import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stripSize', label: 'Strip Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dotScreen', label: 'Dot Screen (fine to coarse)', min: 0.7, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'nonsense', label: 'Nonsense', min: 0.1, max: 1, step: 0.05, defaultValue: 0.65 },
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
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const point of points) ctx.lineTo(...point);
    });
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
}

// ── Printing: flat colour first, then dark dots that grow with the shade ─────────

type Shade = number | ((x: number, y: number) => number);
type Box = readonly [number, number, number, number];
type Trace = (ctx: Ctx) => void;

/** One picture of a strip. It reaches from -1 to 1 in both directions. */
class Print {
  constructor(
    readonly ctx: Ctx,
    /** Pixels per unit of the picture */
    readonly pixel: number,
    readonly ink: string,
    readonly paper: string,
    /** Flat colours: the curtain, then two for clothes and things */
    readonly spots: readonly [string, string, string],
    /** Distance of the dots */
    readonly step: number,
    /** No dots further out than this */
    readonly reach = 1,
  ) {}
  /** A form in a flat colour, with dots as dark as `shade` (0 to 1), and an outline */
  form(color: string, shade: Shade, box: Box, trace: Trace, edge = 0.03) {
    const { ctx, ink, pixel } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.fillStyle = color;
    ctx.fill();
    if (edge > 0) {
      ctx.strokeStyle = ink;
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(edge * 2, 1.6 / pixel);
    }
    ctx.save();
    ctx.clip();
    this.dots(shade, box);
    ctx.restore();
    if (edge > 0) {
      ctx.lineWidth = Math.max(edge, 0.9 / pixel);
      ctx.beginPath();
      trace(ctx);
      ctx.stroke();
    }
    ctx.restore();
  }
  dots(shade: Shade, [x0, y0, x1, y1]: Box) {
    const { ctx, step, ink, reach } = this;
    const at = typeof shade === 'number' ? () => shade : shade;
    ctx.fillStyle = ink;
    ctx.beginPath();
    const half = step / 2;
    for (let j = Math.floor(Math.max(-reach, y0) / half); j * half <= Math.min(reach, y1) + half; j++) for (let i = Math.floor(Math.max(-reach, x0) / step) - 1; i * step <= Math.min(reach, x1) + step; i++) {
      const [x, y] = [(i + (wrap(j, 2) ? 0.5 : 0)) * step, j * half];
      const tone = at(x, y);
      if (tone < 0.035) continue;
      const r = Math.sqrt(Math.min(1, tone)) * step * 0.54;
      if (r * this.pixel > 2.6) {
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, TAU);
        continue;
      }
      // Small dots as octagons are many times faster and look the same
      const [a, b] = [r * 1.03, r * 0.73];
      ctx.moveTo(x + a, y);
      ctx.lineTo(x + b, y + b);
      ctx.lineTo(x, y + a);
      ctx.lineTo(x - b, y + b);
      ctx.lineTo(x - a, y);
      ctx.lineTo(x - b, y - b);
      ctx.lineTo(x, y - a);
      ctx.lineTo(x + b, y - b);
      ctx.closePath();
    }
    ctx.fill();
  }
  ball(color: string, shade: Shade, x: number, y: number, rx: number, ry = rx, turn = 0, edge?: number) {
    const r = Math.max(rx, ry);
    this.form(color, shade, [x - r, y - r, x + r, y + r], (c) => c.ellipse(x, y, rx, ry, turn, 0, TAU), edge);
  }
  blob(color: string, shade: Shade, points: readonly Dot[], edge?: number) {
    this.form(color, shade, boxOf(points, 0.08), (c) => traceSmooth(c, points), edge);
  }
  poly(color: string, shade: Shade, points: readonly Dot[], edge?: number) {
    this.form(color, shade, boxOf(points, 0), (c) => {
      for (const point of points) c.lineTo(...point);
      c.closePath();
    }, edge);
  }
  /** Solid colour without dots or outline */
  flat(color: string, trace: Trace) {
    const { ctx } = this;
    ctx.fillStyle = color;
    ctx.beginPath();
    trace(ctx);
    ctx.fill();
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx) {
    this.flat(color, (c) => c.ellipse(x, y, rx, ry, 0, 0, TAU));
  }
  line(width: number, points: readonly Dot[], color = this.ink) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(width, 0.9 / this.pixel);
    ctx.beginPath();
    if (points.length < 3) for (const point of points) ctx.lineTo(...point);
    else traceSmooth(ctx, points, false);
    ctx.stroke();
  }
  arc(width: number, x: number, y: number, r: number, from: number, to: number) {
    this.line(width, [0, 0.25, 0.5, 0.75, 1].map((t) => polar(r, mix(from, to, t), x, y)));
  }
}

const boxOf = (points: readonly Dot[], more: number): Box => {
  const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])];
  return [Math.min(...xs) - more, Math.min(...ys) - more, Math.max(...xs) + more, Math.max(...ys) + more];
};

/** Darker on one side, as in the light of the booth */
const shaded = (from: number, to: number, x0: number, x1: number): Shade => (x) => mix(from, to, Math.max(0, Math.min(1, (x - x0) / (x1 - x0))));

/** Curtain with folds */
const curtain = (p: Print, open = 0) => {
  p.flat(p.spots[0], (c) => c.rect(-1.1, -1.1, 2.2, 2.2));
  p.dots((x, y) => 0.1 + 0.3 * (0.5 + 0.5 * Math.sin(x * 13 + Math.sin(y * 1.4) * 0.7)) ** 2 + 0.08 * (y + 1), [-1, -1, 1, 1]);
  if (open > 0) {
    p.flat(p.ink, (c) => c.rect(-1.1, -1.1, open, 2.2));
    p.line(0.05, [[-1.1 + open, -1.1], [-1.06 + open, 0], [-1.1 + open, 1.1]], p.paper);
  }
};
const stool = (p: Print, y = 0.5) => {
  p.poly(p.paper, 0.7, [[-0.07, y], [0.07, y], [0.07, 1.2], [-0.07, 1.2]]);
  p.ball(p.spots[1], shaded(0.05, 0.45, -0.4, 0.45), 0, y, 0.46, 0.13);
};

type Mood = 'smile' | 'laugh' | 'open' | 'shut' | 'sour' | 'tongue' | 'wink' | 'calm' | 'wow';
interface Mug {
  x: number;
  y: number;
  r: number;
  skin: number;
  /** 0 short, 1 bob, 2 bun, 3 curls, 4 bald, 5 tails, 6 quiff */
  hair: number;
  hairShade: number;
  mood: Mood;
  /** Where the face looks, -1 to 1 */
  turn?: number;
  tilt?: number;
  specs?: boolean;
  extra?: (p: Print) => void;
}

/** Runs a drawing about another origin; the dots keep their size. */
function place(p: Print, x: number, y: number, r: number, turn: number, draw: (p: Print) => void) {
  const { ctx } = p;
  ctx.save();
  ctx.translate(x, y);
  if (turn) ctx.rotate(turn);
  ctx.scale(r, r);
  draw(new Print(ctx, p.pixel * r, p.ink, p.paper, p.spots, p.step / r, 2));
  ctx.restore();
}
/** A head with a radius of one about the origin of `place` */
function drawMug(print: Print, { x, y, r, skin, hair, hairShade, mood, turn = 0, tilt = 0, specs, extra }: Mug) {
  place(print, x, y, r, tilt, (p) => {
    const { ink, paper } = p;
    const hairColor = paper;
    const s = turn * 0.32;
    const lock = (points: readonly Dot[]) => p.blob(hairColor, hairShade, points, 0.06);
    if (hair === 1) lock([[0, -1.14], [0.95, -0.76], [1.2, 0.2], [0.96, 0.92], [0, 0.6], [-0.96, 0.92], [-1.2, 0.2], [-0.95, -0.76]]);
    if (hair === 2) p.ball(hairColor, hairShade, -s, -1.24, 0.44, 0.4, 0, 0.06);
    if (hair === 3) for (let i = 0; i < 10; i++) p.ball(hairColor, hairShade, ...polar(0.96, 2.7 + i * 0.44, 0, -0.14), 0.38, 0.38, 0, 0.05);
    if (hair === 5) for (const side of [-1, 1]) lock([[side * 0.8, -0.4], [side * 1.5, -0.5], [side * 1.7, 0.3], [side * 1.34, 0.9], [side * 1.04, 0.2]]);
    for (const side of [-1, 1]) p.ball(paper, skin + 0.1, side * 0.97 - s * 0.3, 0.08, 0.17, 0.23, 0, 0.05);
    p.form(paper, shaded(skin * 0.75, skin + 0.2, -0.5, 1.1), [-1, -1, 1, 1.05], (c) => traceSmooth(c, [[0, -1], [0.78, -0.68], [0.96, 0.06], [0.68, 0.76], [0, 1.03], [-0.68, 0.76], [-0.96, 0.06], [-0.78, -0.68]]), 0.06);
    if (hair === 4) for (const side of [-1, 1]) lock([[side * 0.84, -0.4], [side * 1.12, 0], [side * 0.98, 0.34], [side * 0.8, 0.08]]);
    else if (hair === 6) lock([[-1, 0.02], [-0.94, -0.7], [-0.3, -1.1], [0.4, -1.5], [1.0, -1.34], [0.96, -0.8], [1.0, -0.02], [0.78, -0.46], [0.2, -0.56], [-0.7, -0.4]]);
    else lock([[-1.02, 0.06], [-0.98, -0.62], [-0.5, -1.1], [0.1, -1.16], [0.7, -0.98], [1.0, -0.56], [1.02, 0.06], [0.84, -0.36], [0.3 + s, -0.52], [-0.4 + s, -0.5], [-0.84, -0.24]]);
    // Eyes, nose and mouth in solid ink
    const [a, b] = [s - 0.36, s + 0.36];
    for (const [i, ex] of [a, b].entries()) {
      if (mood === 'shut' || (mood === 'wink' && i)) p.arc(0.09, ex, -0.06, 0.16, 0.12 * Math.PI, 0.88 * Math.PI);
      else if (mood === 'laugh') p.arc(0.09, ex, 0.1, 0.16, 1.12 * Math.PI, 1.88 * Math.PI);
      else p.disc(ink, ex, 0.02, mood === 'wow' ? 0.13 : 0.105, mood === 'wow' ? 0.17 : 0.135);
      if (mood === 'wow' || mood === 'sour') p.line(0.075, [[ex - 0.17, mood === 'sour' ? (i ? -0.26 : -0.36) : -0.34], [ex + 0.17, mood === 'sour' ? (i ? -0.36 : -0.26) : -0.34]]);
      if (specs) for (const [w, tone] of [[0.19, ink], [0.09, p.spots[1]]] as const) {
        p.ctx.strokeStyle = tone;
        p.ctx.lineWidth = w;
        p.ctx.beginPath();
        p.ctx.ellipse(ex, 0.03, 0.3, 0.3, 0, 0, TAU);
        p.ctx.stroke();
      }
    }
    p.arc(0.07, s * 1.3, 0.2, 0.1, 0.1 * Math.PI, 0.9 * Math.PI);
    const my = 0.5;
    if (mood === 'laugh' || mood === 'tongue') {
      p.flat(ink, (c) => {
        c.moveTo(s - 0.38, my - 0.04);
        c.quadraticCurveTo(s, my + 0.06, s + 0.38, my - 0.04);
        c.quadraticCurveTo(s, my + 0.6, s - 0.38, my - 0.04);
      });
      if (mood === 'tongue') p.blob(p.spots[1], 0.08, [[s - 0.13, my + 0.14], [s + 0.13, my + 0.14], [s + 0.14, my + 0.52], [s, my + 0.6], [s - 0.14, my + 0.52]], 0.05);
    } else if (mood === 'open' || mood === 'wow') p.disc(ink, s, my + 0.08, 0.14, 0.18);
    else if (mood === 'sour') p.arc(0.09, s, my + 0.28, 0.22, 1.2 * Math.PI, 1.8 * Math.PI);
    else if (mood === 'calm') p.line(0.09, [[s - 0.18, my + 0.06], [s + 0.18, my + 0.06]]);
    else p.arc(0.09, s, my - 0.14, 0.3, 0.16 * Math.PI, 0.84 * Math.PI);
    extra?.(p);
  });
}

/** Neck, shoulders and clothes. `cloth`: 0 stripes, 1 dots, 2 collar, 3 plain with a scarf */
function bust(p: Print, x: number, y: number, w: number, color: string, cloth: number, skin: number) {
  const { ink, paper } = p;
  p.poly(paper, skin + 0.24, [[x - w * 0.24, y - w * 0.4], [x + w * 0.24, y - w * 0.4], [x + w * 0.24, y + w * 0.2], [x - w * 0.24, y + w * 0.2]]);
  const outline: Trace = (c) => {
    c.moveTo(x - w * 0.28, y);
    c.bezierCurveTo(x - w * 0.7, y + 0.03, x - w, y + 0.1, x - w * 1.06, y + 0.5);
    c.lineTo(x - w * 1.1, 1.3);
    c.lineTo(x + w * 1.1, 1.3);
    c.lineTo(x + w * 1.06, y + 0.5);
    c.bezierCurveTo(x + w, y + 0.1, x + w * 0.7, y + 0.03, x + w * 0.28, y);
    c.quadraticCurveTo(x, y + 0.1, x - w * 0.28, y);
  };
  p.form(color, shaded(0.02, 0.42, x - w * 0.4, x + w * 1.1), [x - w * 1.1, y, x + w * 1.1, 1.1], outline);
  p.ctx.save();
  p.ctx.beginPath();
  outline(p.ctx);
  p.ctx.clip();
  if (cloth === 0) for (let k = 0; k < 5; k++) p.flat(k % 2 ? ink : paper, (c) => c.rect(x - w * 1.2, y + 0.14 + k * 0.15, w * 2.4, 0.07));
  if (cloth === 1) for (let k = 0; k < 24; k++) p.disc(paper, x - w + (k % 6) * w * 0.4 + (Math.floor(k / 6) % 2) * w * 0.2, y + 0.18 + Math.floor(k / 6) * 0.17, 0.045);
  p.ctx.restore();
  if (cloth === 2) for (const side of [-1, 1]) p.poly(paper, 0.03, [[x, y + 0.16], [x + side * w * 0.3, y - 0.05], [x + side * w * 0.52, y + 0.16], [x + side * w * 0.2, y + 0.3]]);
  if (cloth === 3) p.blob(p.spots[2], 0.12, [[x - w * 0.46, y - 0.04], [x, y + 0.08], [x + w * 0.46, y - 0.04], [x + w * 0.44, y + 0.14], [x, y + 0.24], [x - w * 0.44, y + 0.14]]);
}

/** A head in profile that looks to the right; mirror it with a negative radius */
function drawProfile(print: Print, x: number, y: number, r: number, skin: number, hairShade: number, long: boolean, kiss: boolean) {
  const { ctx } = print;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(Math.sign(r), 1);
  place(print, 0, 0, Math.abs(r), kiss ? 0.1 : 0, (p) => {
    if (long) p.blob(p.paper, hairShade, [[-0.2, -1.1], [-1.1, -0.6], [-1.24, 0.5], [-0.9, 1.3], [-0.3, 0.9]], 0.06);
    p.form(p.paper, shaded(skin + 0.24, skin * 0.8, -0.8, 0.6), [-1.1, -1.1, 1.3, 1.1], (c) => {
      c.moveTo(-0.2, -1);
      c.bezierCurveTo(0.6, -1.06, 0.84, -0.6, 0.82, -0.2);
      c.quadraticCurveTo(1.1, 0.08, 1.12, 0.18);
      c.quadraticCurveTo(1.0, 0.26, 0.88, 0.26);
      if (kiss) {
        c.quadraticCurveTo(1.1, 0.34, 1.1, 0.42);
        c.quadraticCurveTo(1.1, 0.52, 0.9, 0.56);
      } else {
        c.quadraticCurveTo(0.96, 0.38, 0.86, 0.44);
        c.quadraticCurveTo(0.92, 0.54, 0.84, 0.6);
      }
      c.quadraticCurveTo(0.84, 0.98, 0.3, 0.98);
      c.bezierCurveTo(-0.7, 1.0, -1, 0.4, -0.98, 0);
      c.bezierCurveTo(-0.96, -0.7, -0.6, -1, -0.2, -1);
      c.closePath();
    }, 0.06);
    p.blob(p.paper, hairShade, [[0.82, -0.44], [0.7, -0.98], [0, -1.22], [-0.8, -0.96], [-1.14, -0.2], [-0.92, 0.6], [-0.5, 0.5], [-0.46, -0.1], [0.1, -0.46]], 0.06);
    if (kiss) p.arc(0.09, 0.56, -0.12, 0.16, 0.12 * Math.PI, 0.88 * Math.PI);
    else p.disc(p.ink, 0.6, -0.06, 0.09, 0.13);
    p.disc(p.spots[1], 0.36, 0.34, 0.2, 0.14);
    if (!kiss) p.arc(0.08, 0.62, 0.4, 0.2, 0.1, 0.5 * Math.PI);
  });
  ctx.restore();
}

const heart = (p: Print, color: string, x: number, y: number, r: number) => p.form(color, 0, [x - r, y - r, x + r, y + r], (c) => {
  c.moveTo(x, y + r);
  c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.5, x, y - r * 0.45);
  c.bezierCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r);
});
const star = (p: Print, color: string, x: number, y: number, r: number, points: number, shade: Shade = 0) => p.form(color, shade, [x - r, y - r, x + r, y + r], (c) => {
  for (let i = 0; i < points * 2; i++) c.lineTo(...polar(i % 2 ? r * 0.62 : r, (i / points) * Math.PI, x, y));
  c.closePath();
});

// ── Four pictures, one small story ─────────

/** `own` keeps the same people through all four pictures. */
type Story = (p: Print, frame: number, own: readonly number[]) => void;
const skinOf = (roll: number) => [0.05, 0.16, 0.3, 0.42, 0.1][Math.floor(roll * 5)];
const hairOf = (roll: number) => [0.95, 0.72, 0.45, 1, 0.5][Math.floor(roll * 5)];
const person = (own: readonly number[], k: number) => ({ skin: skinOf(own[k]), hair: Math.floor(((own[k] * 13) % 1) * 7), hairShade: hairOf((own[k] * 7) % 1) });

const SENSIBLE: readonly Story[] = [
  (p, frame, own) => { // Friends squeeze in, one more each time
    curtain(p);
    const [a, b, d] = [person(own, 0), person(own, 1), person(own, 2)];
    const mood: Mood = frame === 3 ? 'laugh' : frame === 2 ? 'wow' : 'smile';
    if (frame > 0) {
      bust(p, 0.6, 0.62, 0.42, p.spots[2], 1, b.skin);
      drawMug(p, { ...b, x: 0.56, y: 0.12, r: 0.37, mood: frame === 1 ? 'laugh' : 'smile', tilt: frame === 3 ? -0.3 : 0.12, turn: -0.5 });
    }
    if (frame > 1) {
      bust(p, -0.62, 0.7, 0.4, p.spots[1], 3, d.skin);
      drawMug(p, { ...d, x: -0.58, y: frame === 3 ? 0.3 : 0.2, r: 0.35, mood: 'laugh', tilt: frame === 3 ? 0.36 : -0.1, turn: 0.5 });
    }
    bust(p, frame ? -0.04 : 0, 0.6, 0.48, p.paper, 0, a.skin);
    drawMug(p, { ...a, x: frame ? -0.02 : 0, y: frame === 3 ? -0.26 : -0.06, r: 0.42, mood, tilt: frame === 3 ? 0.14 : 0 });
    if (frame === 3) for (const [x, side] of [[0.24, 1], [-0.44, -1]] as const) for (const k of [-0.1, 0.1]) p.line(0.085, [[x, -0.5], [x + k + side * 0.04, -0.84]], p.ink);
  },
  (p, frame, own) => { // The kiss
    curtain(p);
    const [a, b] = [person(own, 0), person(own, 1)];
    bust(p, -0.52, 0.62, 0.48, p.spots[1], 2, a.skin);
    bust(p, 0.52, 0.62, 0.48, p.spots[2], 1, b.skin);
    if (frame === 0 || frame === 3) {
      drawMug(p, { ...a, hair: 0, x: frame ? -0.36 : -0.46, y: 0, r: 0.42, mood: frame ? 'laugh' : 'smile', tilt: frame ? 0.16 : 0, extra: frame ? (h) => h.dots(0.34, [-0.9, 0.2, -0.4, 0.5]) : undefined });
      drawMug(p, { ...b, hair: 1, x: frame ? 0.36 : 0.46, y: 0.02, r: 0.4, mood: frame ? 'shut' : 'smile', tilt: frame ? -0.16 : 0 });
    } else {
      const gap = frame === 1 ? 0.56 : 0.445;
      drawProfile(p, -gap, 0, 0.42, a.skin, 0.95, false, frame === 2);
      drawProfile(p, gap, 0, -0.42, b.skin, hairOf(own[4]), true, frame === 2);
    }
    if (frame === 2) for (const [x, y, r] of [[0, -0.62, 0.2], [0.3, -0.82, 0.1], [-0.3, -0.8, 0.12]]) heart(p, p.spots[1], x, y, r);
  },
  (p, frame, own) => { // The sneeze
    const a = { ...person(own, 0), skin: 0.05 };
    curtain(p);
    if (frame === 2) star(p, p.paper, 0, 0.1, 1.5, 15, (x, y) => Math.max(0, 0.5 - Math.hypot(x, y) * 0.42));
    bust(p, 0, frame === 2 ? 0.72 : 0.6, 0.6, p.spots[1], 0, a.skin);
    if (frame === 2) {
      drawMug(p, { ...a, x: 0, y: 0.16, r: 0.52, mood: 'laugh', hair: 6, tilt: 0.1, extra: (h) => {
        h.disc(h.ink, 0, 0.62, 0.34, 0.36);
        h.disc(h.spots[1], 0, 0.78, 0.2, 0.14);
      } });
      for (let k = 0; k < 9; k++) p.ball(p.paper, 0.1, ...polar(0.62 + (k % 3) * 0.13, 0.5 + k * 0.27, 0, 0.36), 0.045 + (k % 2) * 0.025);
    } else drawMug(p, { ...a, x: 0, y: frame === 1 ? -0.16 : -0.06, r: 0.5, mood: (['smile', 'open', 'calm', 'shut'] as const)[frame], tilt: frame === 1 ? -0.24 : 0, hair: a.hair });
    if (frame === 1) for (const k of [0, 1, 2]) p.arc(0.05, 0.02, -0.02, 0.62 + k * 0.1, -0.5, 0.1);
    if (frame === 3) {
      p.poly(p.paper, (x, y) => 0.12 + 0.2 * Math.sin(x * 9 + y * 5) ** 2, [[-0.42, 0.02], [0.04, -0.06], [0.44, 0.06], [0.34, 0.62], [-0.02, 0.76], [-0.36, 0.56]]);
      p.ball(p.paper, a.skin, 0.36, 0.5, 0.16, 0.13);
    }
  },
  (p, frame, own) => { // Grandparents are serious at first
    curtain(p);
    const [a, b] = [person(own, 0), person(own, 1)];
    const laughing = frame === 3;
    bust(p, -0.48, 0.6, 0.48, p.spots[2], 2, a.skin);
    bust(p, 0.5, 0.64, 0.46, p.spots[1], 1, b.skin);
    drawMug(p, { ...a, hair: 4, hairShade: 0.14, x: -0.45, y: 0, r: 0.42, mood: laughing ? 'laugh' : frame === 2 ? 'wow' : 'calm', turn: frame === 2 ? 0.7 : 0, tilt: laughing ? -0.2 : 0, specs: true });
    drawMug(p, { ...b, hair: 2, hairShade: 0.1, x: 0.46, y: 0.06, r: 0.4, mood: laughing ? 'laugh' : frame === 2 ? 'tongue' : 'calm', tilt: laughing ? 0.2 : frame === 2 ? 0.14 : 0, specs: own[5] < 0.5 });
  },
  (p, frame, own) => { // Bubble gum
    curtain(p);
    const a = { ...person(own, 0), skin: 0.05 };
    bust(p, 0, 0.62, 0.56, p.spots[2], 0, a.skin);
    drawMug(p, { ...a, hair: 5, x: 0, y: -0.08, r: 0.48, mood: (['calm', 'calm', 'wow', 'shut'] as const)[frame] });
    const pink = p.spots[1];
    if (frame === 1) p.ball(pink, shaded(0, 0.3, -0.1, 0.2), 0, 0.2, 0.2);
    if (frame === 2) {
      p.ball(pink, (x, y) => Math.max(0, (x + y) * 0.34), 0, 0.28, 0.62);
      p.disc(p.paper, -0.24, 0.02, 0.1, 0.15);
    }
    if (frame === 3) {
      p.blob(pink, (x) => 0.06 + Math.max(0, x) * 0.4, [[-0.5, -0.04], [-0.24, 0.06], [-0.06, -0.12], [0.14, 0.06], [0.46, -0.06], [0.4, 0.24], [0.56, 0.44], [0.2, 0.42], [0.04, 0.6], [-0.18, 0.42], [-0.52, 0.5], [-0.36, 0.22]]);
      for (const [x, y] of [[-0.74, 0.1], [0.78, 0.2], [0.66, -0.5], [-0.6, -0.56]]) p.ball(pink, 0, x, y, 0.06, 0.05);
    }
  },
  (p, frame, own) => { // Falls asleep
    curtain(p);
    const a = person(own, 0);
    const drop = [0, 0.12, 0.42, 0.98][frame];
    bust(p, frame > 1 ? 0.06 : 0, 0.6 + drop * 0.5, 0.58, p.spots[1], 3, a.skin);
    drawMug(p, { ...a, hair: frame === 3 ? 2 : a.hair, x: frame > 1 ? 0.18 : 0, y: -0.08 + drop, r: 0.49, mood: frame ? 'shut' : 'calm', tilt: [0, 0.16, 0.5, 0.2][frame] });
    if (frame > 1) for (const k of [0, 1, 2]) p.ball(p.paper, 0.05, -0.36 - k * 0.2, -0.06 - k * 0.28 + drop * 0.1, 0.07 + k * 0.045);
  },
  (p, frame, own) => { // An ice cream that is too large
    curtain(p);
    const a = { ...person(own, 0), skin: 0.05 };
    bust(p, 0, 0.66, 0.5, p.spots[2], 1, a.skin);
    drawMug(p, { ...a, x: 0, y: 0, r: 0.46, mood: (['smile', 'tongue', 'open', 'laugh'] as const)[frame], tilt: frame === 1 ? 0.16 : 0, extra: frame > 1 ? (h) => {
      h.ball(h.spots[2], 0.05, 0, 0.18, 0.17, 0.15, 0, 0.05);
      h.blob(h.spots[1], 0.05, [[0.42, 0.24], [0.74, 0.2], [0.78, 0.44], [0.7, 0.78], [0.6, 0.5], [0.46, 0.46]], 0.05);
      if (frame === 3) h.blob(h.spots[2], 0.05, [[-0.78, 0.3], [-0.5, 0.26], [-0.46, 0.44], [-0.62, 0.52], [-0.68, 0.76], [-0.78, 0.5]], 0.05);
    } : undefined });
    const full = [1, 0.8, 0.45, 0][frame];
    const [x, y] = [0.62, 0.1];
    p.poly(p.paper, (u, v) => 0.24 + 0.2 * Math.sin((u + v) * 26) * Math.sin((u - v) * 26), [[x - 0.2, y + 0.14], [x + 0.2, y + 0.14], [x, y + 0.78]]);
    if (full > 0) for (const [dx, dy, r, k] of [[0, 0, 0.26, 1], [-0.02, -0.34, 0.24, 2], [0.03, -0.64, 0.2, 1]] as const) if (-dy < full * 0.8) p.ball(p.spots[k], shaded(0, 0.3, x - 0.1, x + 0.3), x + dx, y + dy, r * mix(0.7, 1, full));
    p.ball(p.paper, a.skin, x, y + 0.5, 0.15, 0.13);
  },
];

const SILLY: readonly Story[] = [
  (p, frame) => { // A dog tries on glasses
    curtain(p);
    const near = frame === 3;
    p.blob(p.paper, 0.32, [[-0.6, 1.2], [-0.46, 0.5], [0.46, 0.5], [0.6, 1.2]]);
    p.poly(p.spots[1], 0.1, [[-0.42, 0.56], [0.42, 0.56], [0.4, 0.74], [-0.4, 0.74]]);
    place(p, 0, near ? 0.16 : -0.02, near ? 0.72 : 0.56, frame === 1 ? 0.12 : frame === 2 ? -0.1 : 0, (d) => {
      const patch = 0.62;
      d.blob(d.paper, 0.14, [[0, -0.92], [0.62, -0.7], [0.78, 0], [0.56, 0.7], [0, 0.94], [-0.56, 0.7], [-0.78, 0], [-0.62, -0.7]], 0.05);
      d.blob(d.paper, patch, [[0.08, -0.7], [0.56, -0.66], [0.66, 0], [0.34, 0.24], [0.06, -0.1]], 0);
      for (const side of [-1, 1]) d.blob(d.paper, 0.8, [[side * 0.46, -0.84], [side * 0.92, -0.74], [side * 1.14, 0.26], [side * 0.86, 0.5], [side * 0.66, -0.12]], 0.05);
      d.ball(d.paper, 0.04, 0, 0.4, 0.46, 0.36, 0, 0.04);
      for (const side of [-1, 1]) d.disc(d.ink, side * 0.32, -0.16, 0.12, 0.15);
      d.disc(d.ink, 0, 0.2, 0.2, 0.14);
      d.line(0.06, [[0, 0.3], [0, 0.5]]);
      for (const side of [-1, 1]) d.arc(0.06, side * 0.15, 0.46, 0.15, 0.1, Math.PI - 0.1);
      if (frame === 3) d.blob(d.spots[1], shaded(0.04, 0.3, -0.1, 0.3), [[-0.24, 0.6], [0.24, 0.6], [0.3, 1.1], [0, 1.3], [-0.3, 1.1]], 0.05);
      if (frame === 1 || frame === 2) {
        for (const side of [-1, 1]) d.ball(d.spots[2], 0.18, side * 0.36, -0.14, 0.32, 0.3, 0, 0.09);
        d.line(0.1, [[-0.08, -0.16], [0.08, -0.16]]);
        for (const side of [-1, 1]) d.line(0.06, [[side * 0.5, -0.32], [side * 0.36, -0.06]], d.paper);
      }
      if (frame === 2) {
        d.poly(d.spots[1], 0.2, [[-0.42, -0.86], [0.42, -0.86], [0.38, -1.5], [-0.38, -1.5]], 0.05);
        d.poly(d.ink, 0, [[-0.42, -0.98], [0.42, -0.98], [0.42, -0.84], [-0.42, -0.84]], 0);
        d.ball(d.spots[1], 0.2, 0, -0.84, 0.74, 0.12, 0, 0.05);
      }
    });
  },
  (p, frame) => { // A ghost, if you look closely
    curtain(p, frame === 0 ? 0 : 0.2);
    if (frame !== 2) stool(p, 0.56);
    const ghost = (x: number, y: number, r: number, mood: number) => place(p, x, y, r, 0, (g) => {
      g.form(g.paper, (u, v) => 0.03 + Math.max(0, v - 0.1) * 0.22 + Math.max(0, u) * 0.16, [-0.8, -1, 0.8, 1.2], (c) => {
        c.moveTo(-0.72, 1.06);
        c.bezierCurveTo(-0.76, -0.3, -0.74, -1, 0, -1);
        c.bezierCurveTo(0.74, -1, 0.76, -0.3, 0.72, 1.06);
        for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.54 - i * 0.36, i % 2 ? 1.24 : 0.74, 0.36 - i * 0.36, 1.02);
        c.closePath();
      }, 0.05);
      for (const side of [-1, 1]) g.disc(g.ink, side * 0.26, -0.36, 0.11, 0.17);
      if (mood) {
        g.flat(g.ink, (c) => {
          c.moveTo(-0.28, 0);
          c.quadraticCurveTo(0, 0.1, 0.28, 0);
          c.quadraticCurveTo(0, 0.5, -0.28, 0);
        });
        for (const side of [-1, 1]) g.blob(g.paper, 0.05, [[side * 0.66, 0.1], [side * 1.06, -0.36], [side * 1.2, -0.2], [side * 0.8, 0.4]], 0.05);
      } else g.disc(g.ink, 0, 0.02, 0.1, 0.13);
    });
    if (frame === 1) ghost(-0.86, 0.1, 0.62, 0);
    if (frame === 2) ghost(0, 0.12, 0.8, 1);
    if (frame === 3) {
      // Only the hat is left
      p.poly(p.spots[1], shaded(0, 0.4, -0.2, 0.3), [[-0.28, -0.24], [0.28, -0.24], [0.32, -0.78], [-0.32, -0.78]]);
      p.poly(p.ink, 0, [[-0.28, -0.36], [0.28, -0.36], [0.28, -0.24], [-0.28, -0.24]], 0);
      p.ball(p.spots[1], 0.2, 0, -0.22, 0.52, 0.09);
      for (const k of [0, 1, 2]) p.arc(0.04, 0, -0.1 + k * 0.14, 0.2, 0.2 * Math.PI, 0.8 * Math.PI);
    }
  },
  (p, frame) => { // A giraffe does not fit
    curtain(p);
    const spots = (list: readonly (readonly [number, number, number])[], turn: number) => {
      for (const [x, y, r] of list) p.poly(p.paper, 0.72, Array.from({ length: 6 }, (_, k) => polar(r * (0.8 + ((k * 0.37 + x) % 0.4)), k * 1.047 + turn + y, x, y)));
    };
    if (frame < 2) {
      const lean = frame ? 0.16 : -0.1;
      p.poly(p.paper, shaded(0.06, 0.32, -0.3, 0.4), [[-0.3 + lean, -1.1], [0.26 + lean, -1.1], [0.44, 1.1], [-0.46, 1.1]]);
      spots([[-0.1 + lean, -0.76, 0.15], [0.14 + lean, -0.42, 0.13], [-0.16, -0.2, 0.17], [0.16, 0.08, 0.17], [-0.2, 0.4, 0.18], [0.2, 0.62, 0.18], [-0.14, 0.86, 0.13]], frame);
      p.line(0.12, [[-0.3 + lean, -1.05], [-0.42, 0], [-0.5, 1.05]], p.spots[1]);
      if (frame) p.ball(p.spots[2], 0.16, 0.02, 0.24, 0.2, 0.13);
      if (frame) for (const side of [-1, 1]) p.poly(p.spots[2], 0.1, [[0.02, 0.24], [0.02 + side * 0.5, 0.02], [0.02 + side * 0.5, 0.46]]);
      return;
    }
    // The head comes down from above, upside down
    const low = frame === 3 ? 0.3 : -0.2;
    p.poly(p.paper, shaded(0.06, 0.3, -0.3, 0.4), [[-0.26, -1.1], [0.3, -1.1], [0.3, low - 0.3], [-0.26, low - 0.3]]);
    spots([[-0.06, -0.86, 0.14], [0.14, -0.6 + low * 0.2, 0.13]], 1);
    place(p, 0.02, low, 0.74, Math.PI, (g) => {
      for (const side of [-1, 1]) {
        g.line(0.12, [[side * 0.2, -0.6], [side * 0.24, -1.0]]);
        g.ball(g.spots[1], 0.3, side * 0.24, -1.02, 0.11, 0.11, 0, 0.05);
        g.blob(g.paper, 0.26, [[side * 0.5, -0.5], [side * 1.04, -0.66], [side * 0.98, -0.36], [side * 0.54, -0.2]], 0.05);
      }
      g.blob(g.paper, 0.1, [[0, -0.74], [0.5, -0.54], [0.46, 0.1], [0.44, 0.66], [0, 0.88], [-0.44, 0.66], [-0.46, 0.1], [-0.5, -0.54]], 0.05);
      for (const side of [-1, 1]) {
        g.disc(g.ink, side * 0.34, -0.22, 0.1, 0.13);
        for (const k of [0, 1]) g.line(0.04, [[side * 0.4, -0.3], [side * (0.52 + k * 0.04), -0.4 + k * 0.1]]);
        g.disc(g.ink, side * 0.16, 0.44, 0.05, 0.07);
      }
      if (frame === 3) g.arc(0.08, 0, 0.46, 0.26, 0.12 * Math.PI, 0.88 * Math.PI);
      else g.line(0.07, [[-0.2, 0.68], [0.2, 0.68]]);
    });
  },
  (p, frame) => { // The cat is not in the mood
    curtain(p);
    const fur = 0.9;
    if (frame === 3) {
      p.ball(p.paper, fur, 0.02, 0.1, 0.74, 0.66);
      for (const [x, y] of [[-0.42, -0.24], [-0.14, -0.4], [0.18, -0.4], [0.46, -0.24]]) p.ball(p.spots[1], 0.06, x, y, 0.13, 0.15);
      p.blob(p.spots[1], 0.1, [[-0.3, 0.2], [0, -0.06], [0.32, 0.2], [0.24, 0.44], [-0.22, 0.44]]);
      p.blob(p.paper, fur, [[-0.3, 0.6], [0.36, 0.6], [0.7, 1.2], [-0.2, 1.2]], 0);
      return;
    }
    if (frame === 2) {
      stool(p, 0.62);
      p.line(0.32, [[0.7, 1.1], [0.62, 0.3], [0.2, 0.0], [0.24, -0.5], [0.56, -0.62]]);
      return;
    }
    p.blob(p.paper, fur, [[-0.5, 1.2], [-0.4, 0.4], [0.4, 0.4], [0.5, 1.2]]);
    place(p, 0, -0.06, 0.62, 0, (c) => {
      c.blob(c.paper, fur, [[-0.8, -1.0], [-0.34, -0.62], [0.34, -0.62], [0.8, -1.0], [0.86, 0.14], [0.44, 0.62], [-0.44, 0.62], [-0.86, 0.14]], 0.05);
      if (frame === 1) {
        for (const y of [-0.4, -0.14, 0.12]) c.line(0.06, [[-0.2, y], [0, y + 0.08], [0.2, y]], c.paper);
        return;
      }
      for (const side of [-1, 1]) {
        c.disc(c.spots[2], side * 0.36, -0.06, 0.2, 0.2);
        c.disc(c.ink, side * 0.36, -0.06, 0.06, 0.18);
        for (const k of [0, 1, 2]) c.line(0.035, [[side * 0.4, 0.26 + k * 0.07], [side * 1.06, 0.12 + k * 0.15]], c.paper);
      }
      c.flat(c.spots[1], (t) => { t.moveTo(-0.1, 0.2); t.lineTo(0.1, 0.2); t.lineTo(0, 0.33); });
      c.line(0.05, [[-0.34, -0.36], [-0.1, -0.26]], c.paper);
      c.line(0.05, [[0.34, -0.36], [0.1, -0.26]], c.paper);
    });
    if (frame === 0) p.line(0.24, [[0.52, 1.1], [0.84, 0.7], [0.7, 0.3]]);
  },
  (p, frame, own) => { // A rabbit lives in the hat
    curtain(p);
    const a = person(own, 0);
    const rabbit = (x: number, y: number, r: number) => place(p, x, y, r, 0, (b) => {
      for (const side of [-1, 1]) {
        b.ball(b.paper, 0.05, side * 0.34, -1.3, 0.24, 0.72, side * 0.14, 0.06);
        b.ball(b.spots[1], 0.05, side * 0.35, -1.26, 0.1, 0.5, side * 0.14, 0);
      }
      b.ball(b.paper, shaded(0.02, 0.26, -0.4, 0.9), 0, 0, 0.84, 0.76, 0, 0.06);
      for (const side of [-1, 1]) b.disc(b.ink, side * 0.36, -0.08, 0.1, 0.14);
      b.disc(b.spots[1], 0, 0.16, 0.12, 0.09);
      b.poly(b.paper, 0, [[-0.13, 0.36], [0.13, 0.36], [0.13, 0.62], [-0.13, 0.62]], 0.05);
      b.line(0.04, [[0, 0.36], [0, 0.62]]);
      for (const side of [-1, 1]) for (const k of [0, 1]) b.line(0.04, [[side * 0.4, 0.2 + k * 0.1], [side * 0.96, 0.12 + k * 0.18]]);
    });
    const hat = (x: number, y: number, r: number, turn = 0) => place(p, x, y, r, turn, (h) => {
      h.poly(h.paper, shaded(0.8, 1, -0.4, 0.4), [[-0.72, 0], [0.72, 0], [0.84, -1.3], [-0.84, -1.3]], 0.05);
      h.poly(h.spots[1], 0.06, [[-0.74, -0.34], [0.74, -0.34], [0.72, 0], [-0.72, 0]], 0.05);
      h.ball(h.paper, 0.9, 0, 0, 1.24, 0.18, 0, 0.05);
    });
    if (frame === 3) {
      p.blob(p.paper, shaded(0.04, 0.3, -0.4, 0.6), [[-0.5, 1.2], [-0.4, 0.56], [0.4, 0.56], [0.5, 1.2]]);
      rabbit(0, 0.26, 0.48);
      hat(0, 0.0, 0.4, 0.06);
      return;
    }
    bust(p, 0, 0.72, 0.56, p.spots[2], 2, a.skin);
    if (frame === 2) rabbit(0, -0.4, 0.3);
    drawMug(p, { ...a, hair: 0, x: 0, y: 0.14, r: 0.44, mood: (['smile', 'smile', 'wow'] as const)[frame] });
    if (frame === 0) hat(0, -0.2, 0.44);
    if (frame === 1) {
      hat(-0.5, -0.18, 0.34, -0.5);
      p.ball(p.paper, a.skin, -0.64, 0.0, 0.13, 0.12);
    }
    if (frame === 2) for (const side of [-1, 1]) p.ball(p.paper, 0.05, side * 0.17, -0.2, 0.1, 0.07);
  },
  (p, frame, own) => { // A disguise gets out of hand
    curtain(p);
    const a = person(own, 0);
    bust(p, 0, 0.64, 0.58, p.spots[1], 2, a.skin);
    drawMug(p, { ...a, x: 0, y: 0, r: 0.48, mood: (['smile', 'calm', 'wow', 'laugh'] as const)[frame], hair: frame === 2 ? 3 : frame === 3 ? 4 : a.hair, hairShade: frame === 2 ? 0.4 : a.hairShade, extra: (h) => {
      if (frame === 0) return;
      for (const side of [-1, 1]) for (const [w, tone] of [[0.22, h.ink], [0.1, h.spots[0]]] as const) {
        h.ctx.strokeStyle = tone;
        h.ctx.lineWidth = w;
        h.ctx.beginPath();
        h.ctx.ellipse(side * 0.4, 0.02, 0.32, 0.3, 0, 0, TAU);
        h.ctx.stroke();
      }
      h.blob(h.paper, a.skin + 0.12, [[0, -0.08], [0.17, 0.2], [0.24, 0.36], [0, 0.44], [-0.24, 0.36], [-0.17, 0.2]], 0.06);
      for (const side of [-1, 1]) h.blob(h.paper, 0.95, [[0, 0.44], [side * 0.36, 0.4], [side * 0.7, 0.58], [side * 0.34, 0.64], [0, 0.56]], 0.04);
      if (frame === 3) {
        h.poly(h.spots[2], 0.12, [[-0.8, -0.6], [-0.96, -1.5], [-0.46, -1.1], [0, -1.7], [0.46, -1.1], [0.96, -1.5], [0.8, -0.6]], 0.06);
        for (const x of [-0.5, 0, 0.5]) h.disc(h.ink, x, -0.84, 0.1);
      }
    } });
  },
  (p, frame) => { // Who is in the armour? A mouse
    curtain(p);
    const steel = shaded(0.12, 0.62, -0.4, 0.6);
    p.blob(p.paper, steel, [[-0.86, 1.2], [-0.62, 0.62], [0, 0.5], [0.62, 0.62], [0.86, 1.2]]);
    place(p, 0, 0.02, 0.62, 0, (h) => {
      h.blob(h.spots[1], 0.12, [[0, -0.8], [0.1, -1.4], [0.8, -1.4], [1.1, -0.6], [0.6, -0.86]], 0.05);
      h.blob(h.paper, steel, [[0, -1], [0.7, -0.74], [0.8, 0.3], [0.5, 0.9], [-0.5, 0.9], [-0.8, 0.3], [-0.7, -0.74]], 0.06);
      const open = [0, 0.3, 0.72, 0.72][frame];
      h.form(h.ink, 0, [-0.7, -0.4, 0.7, 0.4], (c) => c.roundRect(-0.62, -0.36, 1.24, 0.7, 0.1), 0.05);
      if (frame === 1) for (const side of [-1, 1]) h.disc(h.paper, side * 0.14, 0.18, 0.05, 0.06);
      if (frame > 1) {
        for (const side of [-1, 1]) h.ball(h.spots[1], 0.1, side * 0.24, -0.16, 0.17, 0.17, 0, 0.04);
        h.blob(h.paper, 0.26, [[0, -0.18], [0.26, 0.04], [0.22, 0.32], [-0.22, 0.32], [-0.26, 0.04]], 0.04);
        for (const side of [-1, 1]) h.disc(h.ink, side * 0.11, 0.06, 0.04, 0.06);
        h.disc(h.ink, 0, 0.17, 0.045, 0.035);
        if (frame === 3) h.blob(h.paper, 0.2, [[0.3, 0.3], [0.42, -0.06], [0.52, -0.1], [0.46, 0.3]], 0.04);
      }
      h.form(h.paper, steel, [-0.8, -1.2, 0.8, 0.5], (c) => c.roundRect(-0.74, -0.4 - open, 1.48, 0.62 - open * 0.3, 0.1), 0.06);
      for (const x of [-0.4, -0.2, 0, 0.2, 0.4]) h.line(0.06, [[x, -0.3 - open], [x, 0.08 - open * 1.2]]);
      for (const x of [-0.26, 0, 0.26]) h.line(0.07, [[x, 0.52], [x, 0.74]]);
    });
  },
  (p, frame) => { // An octopus takes up room
    curtain(p);
    const skin = p.spots[1];
    if (frame === 3) {
      p.flat(p.ink, (c) => c.rect(-1.1, -1.1, 2.2, 2.2));
      for (const side of [-1, 1]) {
        p.disc(p.paper, side * 0.26, -0.06, 0.17, 0.2);
        p.disc(p.ink, side * 0.22, -0.02, 0.08, 0.1);
      }
      for (const [x, y, r] of [[-0.6, -0.6, 0.12], [0.66, 0.5, 0.09], [0.5, -0.7, 0.07], [-0.5, 0.66, 0.08]]) p.arc(0.05, x, y, r, 0, TAU);
      return;
    }
    const arms = [2, 5, 8][frame];
    const paths: readonly Dot[][] = [
      [[-0.2, 0.5], [-0.7, 0.4], [-0.8, -0.2], [-0.5, -0.36]], [[0.2, 0.5], [0.7, 0.4], [0.82, -0.2], [0.52, -0.4]],
      [[-0.1, 0.6], [-0.6, 0.8], [-0.9, 0.5]], [[0.1, 0.6], [0.6, 0.86], [0.96, 0.46]], [[0.3, 0.2], [0.8, 0.0], [0.7, -0.7], [0.3, -0.8]],
      [[-0.3, 0.2], [-0.86, 0.0], [-0.74, -0.72], [-0.3, -0.84]], [[0, 0.6], [0.2, 0.9], [0.5, 0.96]], [[0, 0.6], [-0.24, 0.92], [-0.5, 0.98]],
    ];
    for (const path of paths.slice(0, arms)) {
      p.line(0.24, path);
      p.line(0.18, path, skin);
      for (const t of [0.3, 0.7]) p.disc(p.paper, ...between(path[1], path[2], t), 0.04);
    }
    p.blob(skin, (x, y) => 0.05 + Math.max(0, x * 0.5) + Math.max(0, y) * 0.2, [[0, -0.78], [0.44, -0.6], [0.5, -0.1], [0.32, 0.3], [0.36, 0.72], [-0.36, 0.72], [-0.32, 0.3], [-0.5, -0.1], [-0.44, -0.6]]);
    for (const side of [-1, 1]) {
      p.disc(p.paper, side * 0.17, -0.02, 0.13, 0.15);
      p.disc(p.ink, side * 0.15 + (frame - 1) * 0.04, 0, 0.065, 0.085);
    }
    if (frame < 2) p.arc(0.05, 0, 0.12, 0.12, 0.15 * Math.PI, 0.85 * Math.PI);
    else p.disc(p.ink, 0, 0.26, 0.07, 0.09);
  },
  (p, frame) => { // Somebody from far away
    curtain(p, frame === 0 ? 1.0 : 0);
    const green = p.spots[2];
    const [x, y, r] = ([[-0.2, 0.2, 0.46], [0, 0.06, 0.52], [0, 0.0, 0.52], [0, 0.42, 0.52]] as const)[frame];
    p.blob(p.paper, shaded(0.2, 0.5, -0.4, 0.6), [[x - 0.4, 1.3], [x - 0.24, y + r * 0.8], [x + 0.24, y + r * 0.8], [x + 0.4, 1.3]]);
    place(p, x, y, r, frame === 1 ? 0.1 : 0, (h) => {
      for (const side of [-1, 1]) {
        h.line(0.09, [[side * 0.34, -0.7], [side * 0.5, -1.1], [side * (frame === 3 ? 0.9 : 0.66), frame === 3 ? -1.1 : -1.4]]);
        h.ball(h.spots[1], 0.05, side * (frame === 3 ? 0.9 : 0.66), frame === 3 ? -1.1 : -1.44, 0.17, 0.17, 0, 0.05);
      }
      h.blob(green, (u, v) => 0.05 + Math.max(0, u * 0.4 + v * 0.14), [[0, -0.86], [0.86, -0.62], [1.02, 0], [0.5, 0.7], [0, 0.9], [-0.5, 0.7], [-1.02, 0], [-0.86, -0.62]], 0.06);
      for (const [ex, ey] of [[-0.5, -0.12], [0, -0.32], [0.5, -0.12]]) {
        h.ball(h.paper, 0, ex, ey, 0.24, 0.26, 0, 0.05);
        if (frame === 2 && ex) h.line(0.08, [[ex - 0.2, ey], [ex + 0.2, ey]]);
        else h.disc(h.ink, ex + 0.03, ey + 0.03, 0.11, 0.13);
      }
      if (frame === 1) h.arc(0.09, 0, 0.26, 0.3, 0.12 * Math.PI, 0.88 * Math.PI);
      else if (frame === 2) h.line(0.08, [[-0.2, 0.44], [0.2, 0.44]]);
      else h.disc(h.ink, 0, 0.42, 0.11, 0.13);
    });
    if (frame === 1) for (const side of [-1, 1]) for (const k of [-0.09, 0, 0.09]) p.line(0.08, [[side * 0.76, 0.5], [side * 0.8 + k * 1.4, 0.16]], p.ink);
    if (frame === 1) for (const side of [-1, 1]) p.ball(green, 0.1, side * 0.76, 0.52, 0.12);
  },
];

// ── Things that hold the prints ─────────

const drawingPin = (pen: Pen, color: string, x: number, y: number, r: number) => {
  pen.disc(withAlpha(pen.look.ink, 0.36), x + r * 0.7, y + r * 0.9, r * 1.1);
  pen.ball(color, x, y, r, r, 0, r * 0.2);
  pen.disc(deep(pen.look, color, 0.24), x + r * 0.08, y + r * 0.1, r * 0.62);
  pen.disc(light(pen.look, color, 0.3), x - r * 0.04, y - r * 0.05, r * 0.52);
  pen.disc(pen.look.pale, x - r * 0.34, y - r * 0.38, r * 0.18);
};
const tape = (pen: Pen, color: string, x: number, y: number, w: number, turn: number) => pen.at(x, y, 1, (p) => {
  const h = w * 0.34;
  const points: Dot[] = [];
  for (let i = 0; i <= 5; i++) points.push([-w / 2 - (i % 2) * h * 0.16, -h / 2 + (i / 5) * h]);
  for (let i = 5; i >= 0; i--) points.push([w / 2 + (i % 2) * h * 0.16, -h / 2 + (i / 5) * h]);
  p.poly(withAlpha(color, 0.78), points, 0);
  for (const k of [-0.28, 0.1]) p.flat(withAlpha(p.look.pale, 0.4), k * w, -h / 2, w * 0.07, h);
}, turn);

// scheme-mode: semantic — a coloured wall, pale prints, dark dots over flat colours
export const photoBoothStrips: PatternGenerator = {
  name: 'photo-booth-strips',
  displayName: 'Photo Booth Strips',
  description:
    'Strips from a photo booth, printed in halftone dots and pinned to the wall. Four pictures tell a small story: friends squeeze in, a kiss, a sneeze, a dog tries on glasses, a ghost appears and a giraffe shows only its neck.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stripSize = getParam(options, paramDefs, 'stripSize');
    const dotScreen = getParam(options, paramDefs, 'dotScreen');
    const nonsense = getParam(options, paramDefs, 'nonsense');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), stripSize, 330);
    const [slideX, slideY, firstStory, wallRoll, stepRoll, firstHue] = rolls(forkRand(rand), 6);
    const groupAt = forkPlaces(rand);
    const stripAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.004);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = look.single ? [look.brights[0], look.brights[2]] : look.brights;
    const seen = pictureTest({ width, height }, { unit });

    // ── The wall, with a soft print of its own
    const wallHue = look.single ? ink : colors[Math.floor(wallRoll * colors.length)];
    const wall = night ? toned(look, lerpColor(bg, wallHue, 0.5), 0.26) : toned(look, wallHue, look.single ? 0.5 : 0.64);
    pen.flat(wall, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    pen.form(night ? lerpColor(wall, pale, 0.09) : lerpColor(wall, pale, 0.2), (c) => {
      const step = 0.075;
      for (let j = Math.floor(-halfY / step) - 1; j * step < halfY + step; j++) for (let i = Math.floor(-halfX / step) - 1; i * step < halfX + step; i++) {
        const [x, y] = [(i + (wrap(j, 2) ? 0.5 : 0)) * step, j * step];
        const r = 0.006 + 0.012 * (0.5 + 0.5 * Math.sin(x * 2.1 + firstHue * 9 + Math.sin(y * 2.7) * 1.2));
        c.moveTo(x + r, y);
        c.arc(x, y, r, 0, TAU);
      }
    }, 0);

    // Dark inks for the dots and light flat colours below them
    const inks = look.single ? [ink] : [ink, ink, ...[215, 350, 285, 150].map((hue) => near(look, hue, 0.12))];
    const paper = night ? lerpColor(pale, ink, 0.03) : lerpColor(pale, '#ffffff', 0.3);
    const flatOf = (color: string, level: number) => toned(look, color, level);

    /** One picture, `size` wide, its middle at the origin of the pen */
    const picture = (p: Pen, story: number, silly: boolean, frame: number, size: number, own: readonly number[], hue: number, tone: string) => {
      const list = silly ? SILLY : SENSIBLE;
      const scale = size / 2;
      ctx.save();
      ctx.scale(scale, scale);
      ctx.beginPath();
      ctx.rect(-1, -1, 2, 2);
      ctx.clip();
      const pixel = p.pixel * scale;
      const spot = (k: number, level: number) => flatOf(colors[wrap(hue + k, colors.length)], level);
      const [cloth, second] = [spot(1, 0.66), spot(2, 0.72)];
      const print = new Print(ctx, pixel, tone, paper, [spot(0, 0.8), cloth, second], Math.max(0.088 * dotScreen, (4.1 * Math.max(0.9, dotScreen)) / pixel));
      list[story % list.length](print, frame, own);
      ctx.restore();
      p.stroke(tone, size * 0.006, (c) => c.rect(-size / 2, -size / 2, size, size));
    };
    /** Paper with some pictures below each other */
    const PIC = 0.205;
    const GAP = 0.017;
    const WIDE = PIC + GAP * 2;
    const print = (x: number, y: number, turn: number, frames: readonly number[], size: number, own: readonly number[], serial: number, curl: boolean) => {
      const tall = frames.length * (PIC + GAP) + GAP + (frames.length === 4 ? 0.028 : 0);
      if (!seen(x, y, Math.hypot(tall, WIDE) * 0.5 * size + 0.06)) return;
      const silly = own[6] < nonsense;
      const story = serial + Math.floor(firstStory * 60);
      const tone = inks[wrap(serial * 5 + Math.floor(firstHue * 7), inks.length)];
      pen.at(x, y, size, (p) => {
        const [w, h] = [WIDE, tall];
        const shadow = withAlpha(ink, night ? 0.5 : 0.32);
        p.form(shadow, (c) => {
          c.moveTo(-w / 2 + 0.012, -h / 2 + 0.012);
          c.lineTo(w / 2 + 0.012, -h / 2 + 0.012);
          c.quadraticCurveTo(w / 2 + 0.014, 0, w / 2 + 0.03, h / 2 + (curl ? 0.036 : 0.018));
          c.lineTo(-w / 2 + 0.03, h / 2 + (curl ? 0.036 : 0.018));
          c.quadraticCurveTo(-w / 2 + 0.01, 0, -w / 2 + 0.012, -h / 2 + 0.012);
        }, 0);
        p.box(paper, -w / 2, -h / 2, w, h, 0.004, 0.003);
        for (const [i, frame] of frames.entries()) {
          const py = -h / 2 + GAP + PIC / 2 + i * (PIC + GAP);
          if (!seen(x - Math.sin(turn) * py * size, y + Math.cos(turn) * py * size, PIC * 0.8 * size)) continue;
          p.at(0, py, 1, (q) => picture(q, story, silly, frame, PIC, own, Math.floor(own[7] * colors.length), tone));
        }
        if (curl) {
          // The lower end rolls towards us and shows its back
          const roll = 0.042;
          p.flat(withAlpha(ink, 0.2), -w / 2, h / 2 - roll - 0.012, w, 0.014);
          p.box(lerpColor(paper, ink, 0.16), -w / 2 - 0.002, h / 2 - roll, w + 0.004, roll + 0.004, 0.016, 0.003);
          p.flat(lerpColor(paper, ink, 0.05), -w / 2 + 0.002, h / 2 - roll + 0.005, w - 0.004, roll * 0.4, 0.008);
          p.flat(lerpColor(paper, ink, 0.3), -w / 2 + 0.002, h / 2 - 0.008, w - 0.004, 0.006, 0.003);
        }
      }, turn);
    };

    // ── Columns of strips; two of every five hold large prints instead
    const [pitch, down] = [0.292, 1.075];
    const group = pitch * 5;
    const [offX, offY] = [(slideX - 0.5) * group, (slideY - 0.5) * down];
    const storyStep = pick([1, 2, 4, 5], stepRoll);
    const [g0, g1] = [Math.floor((-halfX - offX - 0.4) / group) - 1, Math.ceil((halfX - offX + 0.4) / group)];
    for (let g = g0; g <= g1; g++) {
      const [bigAt] = rolls(groupAt(g), 1);
      const big = Math.floor(bigAt * 4);
      for (let k = 0; k < 5; k++) {
        if (k === big + 1) continue;
        const column = g * 5 + k;
        const hero = k === big;
        const x = offX + g * group + (k + (hero ? 1 : 0.5)) * pitch;
        const [lift] = rolls(groupAt(g, k), 1);
        const r0 = Math.floor((-halfY - offY) / down) - 1;
        const r1 = Math.ceil((halfY - offY) / down) + 1;
        for (let row = r0; row <= r1; row++) {
          const y = offY + (row + lift) * down;
          const own = rolls(stripAt(column, row), 20);
          const serial = wrap(column * storyStep + row * 3, 5040);
          const lean = (own[8] - 0.5) * 0.2;
          const pinned = colors[wrap(serial + 1, colors.length)];
          const tag = distinct(paper, [pinned, ...colors, ink], 80);
          if (!hero) {
            print(x + (own[9] - 0.5) * 0.03, y, lean, [0, 1, 2, 3], 1, own, serial, own[10] < 0.55);
            const top = -0.455;
            const [tx, ty] = [x + (own[9] - 0.5) * 0.03 - Math.sin(lean) * top, y + Math.cos(lean) * top];
            if (own[11] < 0.6) drawingPin(pen, tag, tx, ty + 0.004, 0.0155);
            else tape(pen, light(look, pinned, 0.4), tx, ty, 0.12, lean + (own[12] - 0.5) * 0.5);
            continue;
          }
          // One large print, two cut pictures and a cut pair
          const frame = pick([2, 2, 1, 3], own[13]);
          const bigger = 2.32;
          print(x, y - 0.2, lean * 0.6, [frame], bigger, own, serial, false);
          const up = 0.275;
          for (const side of [-1, 1]) {
            const [cx, cy] = [side * 0.23, -up + 0.01];
            const a = lean * 0.6;
            tape(pen, light(look, pinned, 0.45), x + cx * Math.cos(a) - cy * Math.sin(a), y - 0.2 + cx * Math.sin(a) + cy * Math.cos(a), 0.12, a + side * 0.75);
          }
          const other = rolls(stripAt(column, row, 1), 20);
          const third = rolls(stripAt(column, row, 2), 20);
          const [ax, ay, at] = [x - 0.135, y + 0.345, (own[14] - 0.5) * 0.22];
          print(ax, ay, at, own[15] < 0.5 ? [0, 1] : [2, 3], 0.92, other, serial + 1, own[16] < 0.5);
          drawingPin(pen, distinct(paper, [colors[wrap(serial + 2, colors.length)], ink], 80), ax + Math.sin(at) * 0.2, ay - Math.cos(at) * 0.2, 0.0155);
          const [bx, by, bt] = [x + 0.15, y + 0.29, (own[17] - 0.5) * 0.5];
          print(bx, by, bt, [Math.floor(third[14] * 4)], 1, third, serial + 2, false);
          drawingPin(pen, tag, bx + Math.sin(bt) * 0.105, by - Math.cos(bt) * 0.105, 0.0155);
          // A sticker for the best one
          const [hx, hy, hr] = [x + 0.14, y + 0.478, 0.036];
          const sticker = distinct(paper, [colors[wrap(serial, colors.length)], ...colors, ink], 110);
          pen.disc(withAlpha(ink, 0.24), hx + 0.008, hy + 0.012, hr * 1.5);
          pen.ball(paper, hx, hy, hr * 1.5, hr * 1.5, 0, 0.003);
          pen.form(sticker, (c) => {
            if (own[18] < 0.5) {
              c.moveTo(hx, hy + hr);
              c.bezierCurveTo(hx - hr * 1.9, hy - hr * 0.2, hx - hr * 0.9, hy - hr * 1.5, hx, hy - hr * 0.45);
              c.bezierCurveTo(hx + hr * 0.9, hy - hr * 1.5, hx + hr * 1.9, hy - hr * 0.2, hx, hy + hr);
            } else {
              for (let i = 0; i < 10; i++) c.lineTo(...polar(i % 2 ? hr * 0.5 : hr * 1.1, (i / 10) * TAU - Math.PI / 2, hx, hy));
              c.closePath();
            }
          }, 0);
        }
      }
    }
    ctx.restore();
  },
};
