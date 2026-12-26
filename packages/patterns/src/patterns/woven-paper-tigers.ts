import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stripWidth', label: 'Strip Width', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tigers', label: 'Tigers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'papers', label: 'Printed Papers', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;

type Ctx = CanvasRenderingContext2D;

type Dot = readonly [number, number];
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

// ── The plane ─────────

interface Scene {
  pen: Pen;
  /** Half the picture, in units */
  hx: number;
  hy: number;
  /** Whether a circle can show in the picture */
  see: (x: number, y: number, radius: number) => boolean;
}

/** An endless plane around the middle of the canvas. The caller restores the context. */
function openScene(options: PatternOptions, ctx: Ctx, look: Look, unit: number, rim: number): Scene {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  const [hx, hy] = [options.width / 2 / unit, options.height / 2 / unit];
  return { pen: new Pen(ctx, look, unit, rim), hx, hy, see: (x, y, radius) => Math.abs(x) < hx + radius && Math.abs(y) < hy + radius };
}

/** The numbers below `count` in a random order. Draws one number. */
function deckOf(rand: Rand, count: number): number[] {
  const random = forkRand(rand);
  const deck = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}
const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

// ── Paper ─────────

interface Paper {
  color: string;
  mark: string;
  /** 0 plain, 1 tiger marks, 2 dots, 3 stripes across, 4 a zigzag, 5 checks, 6 lines along */
  print: number;
}

/** Runs from `from` to `to` along x or y, `mid` is its middle on the other axis */
interface Strip {
  mid: number;
  from: number;
  to: number;
  paper: Paper;
  /** How slanted its ends are cut */
  cut: number;
}

const SHADOW: Dot = [0.035, 0.045];

function drawPrint(pen: Pen, { paper, mid }: Strip, wide: number, from: number, to: number, down: boolean) {
  const { mark, print } = paper;
  if (print === 0 || wide * pen.pixel < 9) return;
  const h = wide / 2;
  const spot = (along: number, across: number): Dot => (down ? [mid + across, along] : [along, mid + across]);
  const step = wide * (print === 1 ? 0.85 : print === 5 ? 0.5 : print === 3 ? 0.52 : 0.6);
  const [a, b] = [Math.floor(from / step) - 1, Math.ceil(to / step) + 1];
  if (print === 6) {
    for (const s of [-0.5, 0, 0.5]) pen.line(mark, wide * 0.1, spot(from - 1, s * h), spot(to + 1, s * h));
    return;
  }
  if (print === 4) {
    pen.stroke(mark, wide * 0.15, (c) => {
      for (let k = a; k <= b; k++) c.lineTo(...spot(k * step, k % 2 ? h * 0.5 : -h * 0.5));
    });
    return;
  }
  pen.form(mark, (c) => {
    for (let k = a; k <= b; k++) {
      const y = k * step;
      if (print === 1) {
        const s = k % 2 ? 1 : -1;
        c.moveTo(...spot(y - step * 0.3, s * h * 1.1));
        c.quadraticCurveTo(...spot(y - step * 0.12, s * h * 0.1), ...spot(y + step * 0.1, -s * h * 0.45));
        c.quadraticCurveTo(...spot(y + step * 0.26, s * h * 0.3), ...spot(y + step * 0.24, s * h * 1.1));
        c.closePath();
      } else if (print === 2) {
        const [x0, y0] = spot(y, k % 2 ? h * 0.42 : -h * 0.42);
        c.moveTo(x0 + wide * 0.13, y0);
        c.arc(x0, y0, wide * 0.13, 0, TAU);
      } else {
        const [x0, y0] = spot(y, print === 5 ? (k % 2 ? 0 : -h) : -h);
        const [long, broad] = [step * (print === 5 ? 1 : 0.45), print === 5 ? h : wide];
        c.rect(x0, y0, down ? broad : long, down ? long : broad);
      }
    }
  }, 0);
}

const stripShape = ({ mid, from, to, cut }: Strip, wide: number, down: boolean) => (c: Ctx) => {
  const h = wide / 2;
  const points: Dot[] = [[from + cut, -h], [to - cut * 0.6, -h], [to + cut * 0.6, h], [from - cut, h]];
  for (const [along, across] of points) down ? c.lineTo(mid + across, along) : c.lineTo(along, mid + across);
  c.closePath();
};

function drawStrip(pen: Pen, strip: Strip, wide: number, down: boolean, shade: string) {
  const { ctx } = pen;
  const shape = stripShape(strip, wide, down);
  ctx.save();
  ctx.translate(...SHADOW);
  pen.form(shade, shape, 0);
  ctx.restore();
  pen.form(strip.paper.color, shape);
  pen.clip(shape, () => drawPrint(pen, strip, wide, strip.from, strip.to, down));
}

/** Strips that run down and strips that run across, over and under in turn */
function weave(pen: Pen, downs: readonly Strip[], across: readonly Strip[], wide: number, shade: string, turn = 0) {
  for (const strip of downs) drawStrip(pen, strip, wide, true, shade);
  for (const strip of across) drawStrip(pen, strip, wide, false, shade);
  const more = wide * 0.09;
  downs.forEach((strip, i) => across.forEach((other, j) => {
    if (wrap(i + j + turn, 2) || other.mid < strip.from + wide * 0.4 || other.mid > strip.to - wide * 0.4 || strip.mid < other.from + wide * 0.4 || strip.mid > other.to - wide * 0.4) return;
    const [x, y] = [strip.mid - wide / 2, other.mid - wide / 2 - more];
    const h = wide + more * 2;
    pen.flat(shade, x - wide * 0.07, y + more, wide * 1.3, wide);
    pen.flat(strip.paper.color, x, y, wide, h);
    pen.clip((c) => c.rect(x, y, wide, h), () => drawPrint(pen, strip, wide, y, y + h, true));
    const line = deep(pen.look, strip.paper.color, 0.72);
    for (const s of [0, wide]) pen.stroke(line, pen.rim * 0.55, (c) => {
      c.moveTo(x + s, y);
      c.lineTo(x + s, y + h);
    });
  }));
}

/** Three strands, plaited along a line */
function plait(pen: Pen, points: readonly Dot[], widths: readonly number[], papers: readonly Paper[], loose: boolean) {
  const spots = sampleLimb(points, widths, 7);
  const n = spots.length - 1;
  const long = spots.slice(1).reduce((sum, [x, y], i) => sum + Math.hypot(x - spots[i][0], y - spots[i][1]), 0);
  const count = Math.round(long / (widths[0] * 0.62));
  for (let k = 0; k < count; k++) {
    const t = Math.min(n - 1, Math.round((k / count) * n));
    const [x, y, w] = spots[t];
    const a = Math.atan2(spots[t + 1][1] - y, spots[t + 1][0] - x);
    const s = k % 2 ? 1 : -1;
    pen.at(...polar(w * 0.4 * s, a + Math.PI / 2, x, y), 1, (p) => p.ball(papers[k % papers.length].color, 0, 0, w * 1.15, w * 0.62), a - s * 0.6);
  }
  if (!loose) return;
  const [x, y, w] = spots[n];
  for (const [i, bend] of [-0.9, 0, 0.9].entries()) pen.limb(papers[i % papers.length].color, [[x, y], [x + 0.1 + bend * 0.03, y - 0.13 + bend * 0.1], [x + 0.26, y - 0.2 + bend * 0.24]], [w * 0.5, w * 0.6, w * 0.55]);
}

interface Craft {
  look: Look;
  shade: string;
  /** Tiger paper, leaf paper, odd paper */
  fur: readonly Paper[];
  leaf: readonly Paper[];
  odd: readonly Paper[];
  cream: string;
  dark: string;
  pink: string;
}

type Story = 'calm' | 'zebra' | 'loose' | 'tail' | 'proud' | 'sleep' | 'laugh' | 'plain';
const STORIES: readonly Story[] = ['zebra', 'loose', 'tail', 'calm', 'proud', 'sleep', 'laugh', 'plain'];

/** Head of cut paper with a radius of one */
function tigerHead(pen: Pen, craft: Craft, coat: string, story: Story) {
  const { look } = pen;
  const { dark, cream, pink, shade } = craft;
  const skull: Dot[] = [[0, -0.9], [0.7, -0.82], [1.02, -0.2], [0.98, 0.42], [0.5, 0.86], [0, 0.94], [-0.5, 0.86], [-0.98, 0.42], [-1.02, -0.2], [-0.7, -0.82]];
  const cast = (draw: (p: Pen, color?: string) => void) => {
    pen.at(0.09, 0.11, 1, (p) => draw(p, shade), 0, false, 0);
    draw(pen);
  };
  for (const s of [-1, 1]) {
    cast((p, color) => p.ball(color ?? coat, s * 0.74, -0.76, 0.36, 0.36));
    pen.disc(cream, s * 0.74, -0.74, 0.21);
    pen.disc(dark, s * 0.74, -0.68, 0.11);
  }
  // Ruffs of cut paper on the cheeks
  for (const s of [-1, 1]) cast((p, color) => p.poly(color ?? cream, [[s * 0.7, -0.1], [s * 1.28, 0.02], [s * 1.06, 0.24], [s * 1.3, 0.4], [s * 0.98, 0.52], [s * 1.08, 0.78], [s * 0.5, 0.86]]));
  cast((p, color) => p.blob(color ?? coat, skull));
  const outline = (c: Ctx) => traceSmooth(c, skull);
  pen.clip(outline, () => {
    for (const s of [-1, 1]) for (const [y, long] of [[-0.3, 0.42], [0.02, 0.36], [0.32, 0.3]] as const) pen.facet(story === 'zebra' && s < 0 ? dark : dark, [s * 1.1, y - 0.12], [s * (1.1 - long), y + 0.04], [s * 1.1, y + 0.08]);
    pen.facet(dark, [-0.13, -1], [0.13, -1], [0, -0.42]);
    for (const s of [-1, 1]) pen.facet(dark, [s * 0.24, -1], [s * 0.46, -1], [s * 0.26, -0.56]);
  });
  const lower: Dot[] = [[0, 0.1], [0.42, 0.16], [0.6, 0.48], [0.36, 0.82], [0, 0.88], [-0.36, 0.82], [-0.6, 0.48], [-0.42, 0.16]];
  cast((p, color) => p.blob(color ?? cream, lower));
  for (const s of [-1, 1]) {
    pen.disc(cream, s * 0.42, -0.26, 0.24, 0.17, s * 0.2);
    if (story === 'sleep' || story === 'laugh') pen.arc(dark, 0.09, s * 0.42, story === 'sleep' ? -0.3 : -0.14, 0.17, story === 'sleep' ? 0.2 : Math.PI + 0.2, story === 'sleep' ? Math.PI - 0.2 : TAU - 0.2);
    else {
      pen.disc(dark, s * 0.42 + (story === 'tail' || story === 'loose' ? 0.08 : 0), -0.14, 0.13, 0.17);
      pen.disc(cream, s * 0.42 - 0.03, -0.2, 0.045);
    }
    pen.disc(pink, s * 0.7, 0.3, 0.16, 0.11);
  }
  pen.form(pink, (c) => {
    c.moveTo(-0.24, 0.14);
    c.quadraticCurveTo(0, 0.04, 0.24, 0.14);
    c.quadraticCurveTo(0.1, 0.4, 0, 0.4);
    c.quadraticCurveTo(-0.1, 0.4, -0.24, 0.14);
  });
  if (story === 'laugh') pen.form(dark, (c) => {
    c.moveTo(-0.28, 0.5);
    c.quadraticCurveTo(0, 0.56, 0.28, 0.5);
    c.quadraticCurveTo(0, 0.96, -0.28, 0.5);
  }, 0);
  else for (const s of [-1, 1]) pen.arc(dark, 0.08, s * 0.16, 0.46, 0.16, s < 0 ? 0.1 : 0.4, s < 0 ? Math.PI - 0.4 : Math.PI - 0.1);
  if (story === 'proud') pen.poly(near(look, 46, 0.76), [[-0.42, -0.84], [-0.5, -1.36], [-0.2, -1.12], [0, -1.46], [0.2, -1.12], [0.5, -1.36], [0.42, -0.84]]);
}

/** Looks to the left and stands on y = 0. The strips of its body are its legs as well. */
function drawTiger(pen: Pen, craft: Craft, story: Story, wide: number, own: readonly number[], printed: number) {
  const { fur, odd, cream, dark, shade, look } = craft;
  const pitch = wide * 1.12;
  const cols = Math.max(7, Math.round(1.9 / pitch));
  const rows = Math.max(3, Math.round(0.84 / pitch));
  const lie = story === 'sleep' ? 0.28 : 0;
  const [left, top] = [-(cols - 1) / 2 * pitch + 0.12, -1.16 + lie];
  const coat = Math.floor(own[0] * 3);
  const main = fur[coat];
  const second = fur[(coat + 1) % 3].color;
  const warp: readonly Paper[] = [{ color: light(look, second, 0.14), mark: deep(look, second, 0.3), print: 6 }, { color: light(look, main.color, 0.5), mark: main.color, print: 5 }];
  const print = (paper: Paper, roll: number): Paper => (roll < printed ? paper : { ...paper, print: 0 });
  const belly: Paper = { color: cream, mark: near(look, 30, 0.6), print: own[1] < printed ? 2 : 0 };
  const zebra = (i: number): Paper => ({ color: i % 2 ? dark : cream, mark: i % 2 ? cream : dark, print: i % 2 ? 0 : 3 });
  const [end, back] = [cols - 1, rows - 1];
  const legs = [0, 2, end - 2, end];
  const downs = Array.from({ length: cols }, (_, i): Strip => {
    const leg = legs.indexOf(i);
    const paper = story === 'zebra' && i < cols / 2 ? zebra(i) : i % 3 === 2 ? { ...main, print: 0 } : main;
    const wobble = (own[3 + (i % 5)] - 0.5) * 0.1;
    return { mid: left + i * pitch, from: top - pitch * 0.72 - Math.sin((i / end) * Math.PI) * 0.07 + wobble * 0.5, to: leg >= 0 && !lie ? (leg % 2 ? -0.1 : -0.05) : top + (back + 0.78) * pitch + wobble, paper, cut: ((i % 3) - 1) * 0.02 };
  });
  const across = Array.from({ length: rows }, (_, j): Strip => ({
    mid: top + j * pitch, from: left - pitch * 0.8, to: left + (end + 0.72) * pitch + ((j % 2) - 0.5) * 0.1,
    paper: j === back ? belly : j === 1 && own[6] < printed * 0.82 ? print(odd[Math.floor(own[9] * 4 + 1) % 4], own[7]) : print(warp[j % 2], own[8]), cut: ((j % 2) - 0.5) * 0.05,
  }));
  // The tail
  const tip = left + end * pitch;
  const strands = [main, { ...main, color: dark }, fur[(coat + 1) % 3]];
  if (story === 'tail') plait(pen, [[tip, top + 0.05], [tip + 0.2, top - 0.02], [tip + 0.36, top - 0.2]], [0.1, 0.1, 0.095], strands, true);
  else if (lie) plait(pen, [[tip, top + 0.4], [tip + 0.3, top + 0.5], [tip + 0.2, top + 0.78], [tip - 0.5, top + 0.8]], [0.11, 0.105, 0.1, 0.07], strands, false);
  else plait(pen, [[tip, top + 0.05], [tip + 0.24, top + 0.02], [tip + 0.4, top - 0.24], [tip + 0.3, top - 0.52], [tip + 0.44, top - 0.72]], [0.115, 0.11, 0.105, 0.1, 0.075], strands, false);
  // Shadow under the feet
  pen.disc(shade, left + (cols * pitch) / 2 - 0.1, 0.02, 1.15, 0.09);
  weave(pen, downs, across, wide, shade);
  if (!lie) for (const i of legs) {
    const { mid, to } = downs[i];
    pen.box(cream, mid - wide * 0.72, to - 0.09, wide * 1.3, 0.14, [0.07, 0.07, 0.03, 0.03]);
    for (const k of [-0.2, 0.16]) pen.line(dark, 0.02, [mid + k * wide - 0.01, to - 0.02], [mid + k * wide - 0.01, to + 0.04]);
  }
  if (story === 'loose') {
    // One strip has had enough
    const paper = odd[Math.floor(own[9] * odd.length)];
    const x = left + (end - 3) * pitch;
    pen.limb(shade, [[x + 0.04, top - 0.1], [x + 0.08, top - 0.5], [x + 0.36, top - 0.64], [x + 0.46, top - 0.42]], [wide / 2, wide / 2, wide * 0.46, wide * 0.4], 0);
    pen.limb(paper.color, [[x, top - 0.06], [x + 0.02, top - 0.52], [x + 0.3, top - 0.7], [x + 0.42, top - 0.46], [x + 0.26, top - 0.4]], [wide / 2, wide / 2, wide * 0.48, wide * 0.42, wide * 0.3]);
    pen.curve(light(look, paper.color, 0.5), 0.03, [[x, top - 0.12], [x + 0.03, top - 0.5], [x + 0.28, top - 0.66]]);
  }
  pen.at(left - 0.16, top - 0.06 + lie * 1.1, 0.46, (p) => tigerHead(p, craft, main.color, story), story === 'sleep' ? 0.12 : (own[4] - 0.5) * 0.24, false, 0.055);
}

// ── What grows and lies between the tigers ─────────

/** A palm leaf of single strips, with its foot at (0, 0) */
function frond(pen: Pen, craft: Craft, papers: readonly Paper[], wide: number, high: number) {
  const { ctx } = pen;
  const n = 7;
  for (let i = 0; i < n; i++) {
    const k = i % 2 ? n - 1 - (i >> 1) : i >> 1;
    const paper = papers[k % papers.length];
    const long = high * (0.72 + 0.28 * Math.sin((k / (n - 1)) * Math.PI));
    ctx.save();
    ctx.rotate(((k - (n - 1) / 2) / (n - 1)) * 2.1);
    const shape = (c: Ctx) => {
      c.moveTo(-0.03, 0);
      c.lineTo(-wide * 0.5, -long * 0.4);
      c.lineTo(-wide * 0.46, -long * 0.82);
      c.lineTo(0, -long);
      c.lineTo(wide * 0.46, -long * 0.82);
      c.lineTo(wide * 0.5, -long * 0.4);
      c.lineTo(0.03, 0);
      c.closePath();
    };
    pen.at(...SHADOW, 1, (p) => p.form(craft.shade, shape, 0));
    pen.form(paper.color, shape);
    pen.clip(shape, () => drawPrint(pen, { mid: 0, from: -long, to: 0, paper, cut: 0 }, wide, -long, 0, true));
    pen.line(deep(pen.look, paper.color, 0.4), 0.016, [0, -0.06], [0, -long * 0.9]);
    ctx.restore();
  }
}

/** A broad leaf that is woven like a mat and cut out. Its foot is at (0, 0). */
function matLeaf(pen: Pen, craft: Craft, papers: readonly Paper[], wide: number, high: number) {
  const pitch = wide * 1.1;
  const shape = (c: Ctx) => {
    c.moveTo(0, 0);
    c.bezierCurveTo(-high * 0.52, -high * 0.12, -high * 0.42, -high * 0.8, 0, -high);
    c.bezierCurveTo(high * 0.42, -high * 0.8, high * 0.52, -high * 0.12, 0, 0);
  };
  pen.line(deep(pen.look, papers[0].color, 0.3), 0.07, [0, -0.1], [0.03, 0.2]);
  pen.at(...SHADOW, 1, (p) => p.form(craft.shade, shape, 0));
  pen.form(papers[0].color, shape);
  pen.clip(shape, () => pen.at(0, -high * 0.5, 1, (p) => {
    const n = Math.ceil(high * 0.62 / pitch);
    const line = (paper: Paper) => (_: unknown, i: number): Strip => ({ mid: (i - n) * pitch, from: -high * 0.7, to: high * 0.7, paper: i % 3 === 1 ? papers[2 % papers.length] : paper, cut: 0 });
    weave(p, Array.from({ length: n * 2 + 1 }, line(papers[0])), Array.from({ length: n * 2 + 1 }, line(papers[1 % papers.length])), wide, craft.shade);
  }, Math.PI / 4));
  pen.stroke(deep(pen.look, papers[0].color, 0.72), 0.036, shape);
  pen.line(craft.cream, 0.04, [0, -0.04], [0, -high * 0.9]);
}

function paperBird(pen: Pen, craft: Craft, papers: readonly Paper[]) {
  const { cream, dark, shade, look } = craft;
  const beak = near(look, 38, 0.7);
  const color = papers[0].color;
  for (let k = 0; k < 4; k++) pen.at(0.18, -0.24, 1, (p) => drawStrip(p, { mid: 0, from: 0, to: 0.5 - k * 0.04, paper: papers[k % papers.length], cut: 0.03 }, 0.1, false, shade), 0.62 - k * 0.24);
  pen.poly(beak, [[-0.4, -0.52], [-0.74, -0.4], [-0.4, -0.32]]);
  const body: Dot[] = [[-0.26, -0.7], [-0.02, -0.6], [0.12, -0.36], [0.32, -0.16], [0.1, 0.02], [-0.2, 0.02], [-0.38, -0.16], [-0.46, -0.44]];
  pen.at(...SHADOW, 1, (p) => p.blob(shade, body, 0));
  pen.blob(color, body);
  pen.disc(cream, -0.27, -0.46, 0.12, 0.13);
  pen.disc(dark, -0.29, -0.46, 0.05, 0.06);
  for (const [k, y] of [-0.24, -0.15, -0.06].entries()) pen.at(-0.06, y, 1, (p) => drawStrip(p, { mid: 0, from: -0.14, to: 0.2, paper: papers[(k + 1) % papers.length], cut: 0.03 }, 0.09, false, shade), 0.3);
  for (const x of [-0.16, -0.04]) pen.line(beak, 0.03, [x, 0.03], [x, 0.15], [x - 0.06, 0.15]);
}

/** A hand of cut paper that comes out of a sleeve, the finger tips near (0, 0). It comes from the right. */
function hand(pen: Pen, craft: Craft, skin: string, sleeve: string, held: (pen: Pen) => void) {
  const { look, shade, cream } = craft;
  const cuff: Dot[] = [[0.62, -0.17], [1.14, -0.3], [1.1, -0.12], [1.17, 0.0], [1.11, 0.12], [1.18, 0.28], [0.62, 0.2]];
  pen.at(...SHADOW, 1, (p) => {
    p.poly(shade, cuff, 0);
    p.ball(shade, 0.42, 0, 0.22, 0.17, 0, 0);
  });
  pen.limb(skin, [[0.36, 0.1], [0.16, 0.17], [0.02, 0.09]], [0.07, 0.055, 0.045]);
  held(pen);
  pen.box(skin, 0.28, -0.15, 0.42, 0.3, 0.12);
  for (const [k, y] of [0.07, -0.01, -0.09].entries()) pen.limb(skin, [[0.36, y - 0.02], [0.16, y - 0.07], [0.03 + k * 0.03, y]], [0.052, 0.048, 0.042]);
  pen.poly(sleeve, cuff);
  pen.box(cream, 0.58, -0.2, 0.1, 0.42, 0.03);
  pen.line(light(look, sleeve, 0.4), 0.03, [0.78, -0.18], [0.78, 0.2]);
}

function scissors(pen: Pen, craft: Craft) {
  const { look, shade } = craft;
  const steel = lerpColor(look.ink, look.pale, look.night ? 0.76 : 0.66);
  const grip = near(look, 5, 0.5);
  for (const [dx, dy, tone] of [[0.04, 0.05, shade], [0, 0, '']] as const) for (const s of [-1, 1]) pen.at(dx, dy, 1, (p) => {
    p.poly(tone || steel, [[-0.05, 0.05], [-0.07, -0.2], [0.0, -0.78], [0.055, -0.2], [0.05, 0.05]], tone ? 0 : undefined);
    p.stroke(tone || deep(look, grip, 0.72), 0.13, (c) => c.ellipse(s * 0.08, 0.3, 0.12, 0.18, 0, 0, TAU));
    if (!tone) p.stroke(grip, 0.08, (c) => c.ellipse(s * 0.08, 0.3, 0.12, 0.18, 0, 0, TAU));
  }, s * 0.3, false);
  pen.ball(craft.dark, 0, 0, 0.04, 0.04, 0, 0);
}

const COL = 3.5;
const ROW = 1.98;

// scheme-mode: semantic — bg becomes the table, foregrounds the papers
export const wovenPaperTigers: PatternGenerator = {
  name: 'woven-paper-tigers',
  displayName: 'Woven Paper Tigers',
  description:
    'Tigers and jungle leaves woven from strips of coloured paper, over and under: one strip is loose, one tail is still being plaited, one tiger got the wrong paper and is a zebra on the left, and the scissors are treated with respect.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stripWidth = getParam(options, paramDefs, 'stripWidth');
    const tigers = getParam(options, paramDefs, 'tigers');
    const papers = getParam(options, paramDefs, 'papers');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.2, 46);
    const [slideX, slideY, hue, start, bird] = rolls(forkRand(rand), 5);
    const tigerAt = forkPlaces(rand);
    const thingAt = forkPlaces(rand);
    const deck = deckOf(rand, STORIES.length);

    const table = night ? lerpColor(near(look, [220, 160, 280][Math.floor(hue * 3)], 0.2), bg, 0.3) : lerpColor(near(look, [150, 200, 45][Math.floor(hue * 3)], 0.84), bg, 0.3);
    const dark = toned(look, near(look, 260, 0.14), 0.12);
    const cream = lerpColor(pale, near(look, 45, 0.85), 0.08);
    const paper = (color: string, mark: string, print: number): Paper => ({ color, mark, print });
    const few = single;
    const orange = few ? toned(look, look.brights[0], 0.64) : near(look, 24, 0.6);
    const gold = few ? toned(look, look.brights[0], 0.78) : near(look, 42, 0.74);
    const rust = few ? toned(look, look.brights[0], 0.52) : near(look, 12, 0.5);
    const greens = [near(look, 135, 0.42), near(look, 160, 0.54), near(look, 100, 0.64), near(look, 185, 0.5)].map((color, i) => (few ? toned(look, color, [0.32, 0.42, 0.54, 0.36][i]) : color));
    const clear = (color: string) => distinct(table, [color, light(look, color, 0.35), deep(look, color, 0.35), ink, pale], 60);
    const craft: Craft = {
      look, dark, cream,
      shade: withAlpha(ink, night ? 0.5 : 0.28),
      pink: near(look, 355, 0.64),
      fur: [paper(orange, dark, 1), paper(gold, dark, 1), paper(rust, dark, 1)],
      leaf: greens.map((color, i) => paper(clear(color), light(look, color, 0.45), papers > i * 0.22 ? [6, 2, 4, 3][i] : 0)),
      odd: [paper(near(look, 210, 0.5), cream, 2), paper(near(look, 330, 0.56), cream, 3), paper(cream, near(look, 5, 0.52), 5), paper(near(look, 280, 0.46), gold, 4)].map((sheet, i) => (papers > i * 0.2 ? sheet : { ...sheet, print: 0 })),
    };
    const { pen, hx, hy } = openScene(options, ctx, look, unit, 0.022);
    pen.flat(table, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    const wide = 0.2 * stripWidth;
    const [offX, offY] = [(slideX - 0.5) * COL, (slideY - 0.5) * 0.9 + 0.75];
    // The table is a mat of broad paper bands, hardly darker
    const band = lerpColor(table, night ? pale : ink, 0.05);
    for (const i of repeats(0, 1.1, hx)) if (wrap(i, 2)) pen.flat(band, i * 1.1, -hy - 0.1, 0.55, hy * 2 + 0.2);
    for (const j of repeats(0, 1.1, hy)) pen.flat(withAlpha(band, 0.75), -hx - 0.1, j * 1.1, hx * 2 + 0.2, 0.55);

    for (const row of repeats(offY, ROW, hy, ROW + 0.6)) {
      const base = offY + row * ROW;
      const cols = repeats(offX, COL, hx, COL);
      const xOf = (col: number) => offX + (col + wrap(row, 2) * 0.5) * COL;
      // Leaves stand behind, in the gaps
      for (const col of cols) {
        const x = xOf(col) + COL / 2;
        if (Math.abs(x) > hx + 1.6) continue;
        const [a, b, c, d] = rolls(thingAt(row, col, 1), 4);
        const from = Math.floor(a * 4);
        const tones = [0, 1, 2].map((i) => craft.leaf[(from + i) % 4]);
        const odd = [0, 1, 2, 3].map((i) => craft.odd[(from + i) % 4]);
        pen.at(x - 0.1, base - 0.1, 1, (p) => frond(p, craft, tones, wide * 1.1, 1.25 + b * 0.25), (c - 0.5) * 0.4);
        pen.at(x + 0.36, base + 0.02, 1, (p) => matLeaf(p, craft, [craft.leaf[(from + 3) % 4], tones[0], tones[1]], wide * 0.8, 0.86 + d * 0.16), 0.34);
        if (wrap(col + row + Math.floor(bird * 3), 3)) pen.at(x - 0.12, base + 0.02, 0.66, (p) => paperBird(p, craft, odd), 0, d < 0.5);
      }
      for (const col of cols) {
        const x = xOf(col);
        if (Math.abs(x) > hx + 1.9) continue;
        const own = rolls(tigerAt(row, col), 12);
        const story = STORIES[dealt(deck, col + row * 3 + Math.floor(start * 8))];
        const shown = own[10] < tigers || wrap(col + row, 3) === 0;
        const skin = look.skins[Math.floor(own[11] * look.skins.length)];
        const sleeve = distinct(skin, [craft.odd[Math.floor(own[5] * 4)].color, craft.odd[0].color, ink], 90);
        if (!shown) {
          // Not yet woven: a heap of strips, and the scissors
          for (let k = 0; k < 7; k++) pen.at(x - 0.8 + k * 0.24, base - 0.35 - (k % 3) * 0.16, 1, (p) => drawStrip(p, { mid: 0, from: -0.55, to: 0.55, paper: k % 2 ? craft.fur[k % 3] : craft.odd[k % 4], cut: 0.03 }, wide, false, craft.shade), own[k] * 2.6 - 1.3);
          pen.at(x + 0.2, base - 0.6, 1, (p) => scissors(p, craft), 1.1);
          continue;
        }
        pen.at(x, base + 0.05, 1, (p) => drawTiger(p, craft, story, wide, own, papers));
        if (story === 'tail') pen.at(x + 1.38, base - 1.42, 0.86, (p) => hand(p, craft, skin, sleeve, () => undefined), -0.24);
        if (story === 'loose') pen.at(x + 0.98, base - 1.6, 0.8, (p) => hand(p, craft, skin, sleeve, (q) => {
          q.box(cream, -0.32, -0.08, 0.5, 0.15, 0.03);
          q.flat(near(look, 210, 0.5), -0.16, -0.075, 0.16, 0.14);
          q.box(near(look, 45, 0.78), -0.4, -0.055, 0.09, 0.1, 0.03);
        }), -0.12);
        if (story === 'proud') {
          // They bow to it and keep their tails in
          pen.box(near(look, 330, 0.44), x + 1.0, base - 0.2, 0.62, 0.24, 0.1);
          for (const s of [0, 0.62]) pen.ball(near(look, 45, 0.76), x + 1.0 + s, base - 0.06, 0.055);
          pen.at(x + 1.31, base - 0.62, 0.72, (p) => scissors(p, craft));
        }
      }
    }
    ctx.restore();
  },
};
