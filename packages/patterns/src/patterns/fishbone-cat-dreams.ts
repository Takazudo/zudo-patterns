import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boneSize', label: 'Bone Size', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dreaming', label: 'Dreams', min: 0.25, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'cats', label: 'Sleeping Cats', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Paint = string | CanvasGradient;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');
/** Points on an ellipse, for `blob` and `traceSmooth` */
const ringOf = (count: number, at: (t: number, i: number) => Dot): Dot[] => Array.from({ length: count }, (_, i) => at(i / count, i));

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
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a', '#d9a077'] : tones([0.96, 0.74, 0.58, 0.86, 0.66, 0.8]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e', '#cfc6bd'] : tones([0.08, 0.3, 0.02, 0.4, 0.18, 0.5]),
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
  form(color: Paint, trace: Trace, rim = this.rim, edge?: string) {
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
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number, edge?: string) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim, edge);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number, edge?: string) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
      edge,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number, edge?: string) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim, edge);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number, edge?: string) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim, edge);
  }
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: Paint, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim, edge?: string) {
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
    if (rim > 0) paint(edge ?? deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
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
  stroke(color: string, width: number, trace: Trace) {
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
  clip(trace: Trace, draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

const nightCap = (color: string, trim: string, way = 1) => (pen: Pen) => {
  pen.form(color, (c) => {
    c.moveTo(-1.04, -0.42);
    c.bezierCurveTo(-1, -1.5, -0.1 * way, -1.9, way * 0.8, -1.62);
    c.quadraticCurveTo(way * 1.7, -1.3, way * 1.66, -0.5);
    c.quadraticCurveTo(way * 1.4, -1, 1.04 * way, -0.86);
    c.lineTo(1.04, -0.42);
    c.quadraticCurveTo(0, -0.7, -1.04, -0.42);
  });
  pen.limb(trim, [[-1.02, -0.42], [0, -0.62], [1.02, -0.42]], [0.17, 0.17, 0.17]);
  pen.ball(trim, way * 1.66, -0.36, 0.27);
};
// ── Cats. One unit is about as high as a cat that sits. ─────────

interface Fur {
  base: string;
  mark: string;
  second: string;
  belly: string;
  /** Ears, paws and the end of the tail */
  tips: string;
  kind: 'plain' | 'tabby' | 'patches' | 'spots' | 'mask' | 'bib';
  eye: string;
  pink: string;
  line: string;
}
type CatMood = 'calm' | 'happy' | 'sleep' | 'keen';
type Area = readonly [number, number, number, number];

function fursOf(look: Look): Fur[] {
  const { ink, pale, single } = look;
  const tone = (hue: number, level: number, mono: number) => (single ? lerpColor(ink, pale, mono) : near(look, hue, level));
  const white = lerpColor(pale, tone(40, 0.85, 1), 0.06);
  const [ginger, brown, dark] = [tone(28, 0.62, 0.6), lerpColor(tone(22, 0.34, 0.34), ink, 0.15), lerpColor(ink, pale, single ? 0.16 : 0.1)];
  const [grey, sand] = [lerpColor(ink, pale, 0.56), lerpColor(tone(40, 0.74, 0.82), white, 0.35)];
  const line = lerpColor(ink, look.brights[0], 0.05);
  const make = (kind: Fur['kind'], base: string, mark: string, belly = base, tips = base, second = dark): Fur => ({ kind, base, mark, belly, tips, second, line, eye: tone(62, 0.84, 0.95), pink: tone(352, 0.66, 0.7) });
  return [
    make('tabby', ginger, lerpColor(ginger, brown, 0.6), white, white),
    make('patches', white, ginger, white, white),
    make('bib', dark, dark, white, white),
    make('tabby', grey, lerpColor(ink, pale, 0.26), lerpColor(grey, white, 0.7)),
    make('mask', sand, brown, sand, brown),
    make('spots', lerpColor(ginger, white, 0.45), brown, white),
    make('patches', white, dark, white, white, grey),
    make('plain', white, white),
  ];
}

/** Fur with its marks, and shade on the lower side */
function pelt(pen: Pen, fur: Fur, points: readonly Dot[], [x0, y0, x1, y1]: Area, lying = true, more?: () => void) {
  const trace = (c: Ctx) => traceSmooth(c, points);
  const [w, h] = [x1 - x0, y1 - y0];
  pen.form(fur.base, trace, pen.rim, fur.line);
  pen.clip(trace, () => {
    if (fur.kind === 'tabby') {
      const count = Math.round((lying ? w : h) / 0.115);
      for (let i = 0; i < count; i++) {
        const t = (i + 0.4) / count;
        if (lying) pen.limb(fur.mark, [[x0 + w * t, y0 - 0.02], [x0 + w * t + 0.025, y0 + h * 0.24], [x0 + w * t - 0.015, y0 + h * (0.44 + (i % 2) * 0.12)]], [0.028, 0.021, 0.004], 0);
        else for (const s of [0, 1]) pen.limb(fur.mark, [[s ? x1 : x0, y0 + h * t], [mix(s ? x1 : x0, x0 + w / 2, 0.42), y0 + h * t + 0.02], [mix(s ? x1 : x0, x0 + w / 2, 0.72), y0 + h * t]], [0.028, 0.021, 0.004], 0);
      }
    }
    if (fur.kind === 'patches') for (const [x, y, rx, ry, which] of [[0.2, 0.2, 0.2, 0.34, 0], [0.62, 0.12, 0.17, 0.28, 1], [0.9, 0.55, 0.16, 0.34, 0], [0.42, 0.72, 0.1, 0.14, 1]]) {
      pen.blob(which ? fur.second : fur.mark, ringOf(7, (t, i) => polar(1 + (i % 2 ? 0.16 : -0.12), t * TAU + x * 5)).map(([a, b]): Dot => [x0 + w * x + a * w * rx, y0 + h * y + b * h * ry]), 0);
    }
    if (fur.kind === 'spots') for (let j = 0; j * 0.1 < h; j++) for (let i = 0; i * 0.13 < w; i++) pen.disc(fur.mark, x0 + i * 0.13 + (j % 2) * 0.065, y0 + 0.03 + j * 0.1, 0.027 + ((i * 3 + j) % 3) * 0.007, 0.021, i + j);
    more?.();
    pen.form(withAlpha(fur.line, 0.15), (c) => {
      c.moveTo(x0 - 0.1, y1 - h * 0.2);
      c.quadraticCurveTo(x0 + w * 0.6, y1 - h * 0.12, x1 + 0.1, y0 + h * 0.3);
      c.lineTo(x1 + 0.1, y1 + 0.1);
      c.lineTo(x0 - 0.1, y1 + 0.1);
    }, 0);
  });
}

function furLimb(pen: Pen, fur: Fur, points: readonly Dot[], widths: readonly number[], tail = false, far = false) {
  pen.limb(far ? lerpColor(fur.base, fur.line, 0.2) : fur.base, points, widths, pen.rim, fur.line);
  const spots = sampleLimb(points, widths, 5);
  if (fur.kind === 'tabby' || (tail && fur.kind === 'spots')) for (let i = 2; i < spots.length - 1; i += tail ? 2 : 3) {
    const [[x, y, r], [nx, ny]] = [spots[i], spots[i + 1]];
    const a = Math.atan2(ny - y, nx - x) + Math.PI / 2;
    const end = tail ? -0.92 : 0.1;
    pen.line(fur.mark, 0.034, [x + Math.cos(a) * r * 0.92, y + Math.sin(a) * r * 0.92], [x + Math.cos(a) * r * end, y + Math.sin(a) * r * end]);
  }
  if (fur.tips !== fur.base) {
    const from = Math.floor(spots.length * 0.7);
    pen.limb(far ? lerpColor(fur.tips, fur.line, 0.2) : fur.tips, spots.slice(from).map(([x, y]): Dot => [x, y]), spots.slice(from).map(([, , r]) => r), 0);
  }
}

function paw(pen: Pen, fur: Fur, x: number, y: number, r = 0.062, turn = 0) {
  pen.at(x, y, r, (p) => {
    p.form(fur.tips, (c) => c.ellipse(0.15, 0, 1.32, 0.86, 0, 0, TAU), 0.3, fur.line);
    for (const k of [0.45, 0.95]) p.line(distinct(fur.tips, [fur.line, pen.look.pale], 95), 0.15, [k, 0.02], [k + 0.08, 0.56]);
  }, turn);
}

/** Head with a radius of one */
function catHead(pen: Pen, fur: Fur, mood: CatMood, gaze: Dot = [0, 0]) {
  const { look } = pen;
  const { base, mark, second, belly, tips, kind, eye, pink, line } = fur;
  for (const s of [-1, 1]) {
    pen.form(kind === 'mask' ? tips : kind === 'patches' ? (s < 0 ? mark : second) : base, (c) => {
      c.moveTo(s * 1.0, 0);
      c.quadraticCurveTo(s * 1.14, -0.8, s * 1.0, -1.26);
      c.quadraticCurveTo(s * 0.52, -1.08, s * 0.16, -0.74);
      c.closePath();
    }, pen.rim, line);
    pen.facet(pink, [s * 0.84, -0.5], [s * 0.9, -1.02], [s * 0.44, -0.8]);
  }
  const trace: Trace = (c) => traceSmooth(c, [[0, -0.84], [0.56, -0.76], [0.98, -0.26], [1.12, 0.2], [0.76, 0.66], [0, 0.82], [-0.76, 0.66], [-1.12, 0.2], [-0.98, -0.26], [-0.56, -0.76]]);
  pen.form(base, trace, pen.rim, line);
  pen.clip(trace, () => {
    if (kind === 'tabby') {
      for (const x of [-0.28, 0, 0.28]) pen.limb(mark, [[x * 1.2, -0.95], [x * 0.8, -0.44]], [0.1, 0.03], 0);
      for (const s of [-1, 1]) for (const y of [0, 0.26]) pen.limb(mark, [[s * 1.2, y - 0.05], [s * 0.74, y + 0.04]], [0.075, 0.02], 0);
    }
    if (kind === 'patches') {
      pen.disc(mark, -0.62, -0.42, 0.56, 0.6, 0.4);
      pen.disc(second, 0.78, -0.56, 0.42, 0.44);
    }
    if (kind === 'spots') for (const [x, y] of [[-0.3, -0.62], [0, -0.68], [0.3, -0.62], [-0.84, 0.1], [0.84, 0.1], [-0.72, 0.34], [0.72, 0.34]]) pen.disc(mark, x, y, 0.09, 0.07);
    if (kind === 'mask') pen.disc(tips, 0, 0.16, 0.66, 0.6);
    if (kind === 'bib') pen.facet(belly, [0, -0.6], [0.34, 0.2], [0.8, 1], [-0.8, 1], [-0.34, 0.2]);
  });
  const muzzle = kind === 'mask' ? lerpColor(tips, base, 0.3) : belly;
  for (const s of [-1, 1]) {
    pen.disc(muzzle, s * 0.2, 0.36, 0.3, 0.25);
    const [x, y] = [s * 0.46, -0.06];
    const dark = distinct(kind === 'patches' ? (s < 0 ? mark : base) : kind === 'mask' ? tips : base, [look.ink, look.pale], 95);
    if (mood === 'calm' || mood === 'keen') {
      const r = mood === 'keen' ? 0.29 : 0.25;
      pen.ball(eye, x, y, r, r * 1.04, 0, 0.07);
      pen.disc(look.ink, x + gaze[0] * 0.08, y + gaze[1] * 0.06, mood === 'keen' ? 0.2 : 0.11, mood === 'keen' ? 0.22 : 0.21);
      pen.disc(look.pale, x + gaze[0] * 0.08 - 0.07, y + gaze[1] * 0.06 - 0.1, 0.065);
    } else pen.arc(dark, 0.11, x, y + (mood === 'happy' ? 0.12 : -0.08), 0.23, mood === 'happy' ? Math.PI * 1.1 : Math.PI * 0.1, mood === 'happy' ? Math.PI * 1.9 : Math.PI * 0.9);
  }
  pen.form(pink, (c) => {
    c.moveTo(-0.13, 0.17);
    c.quadraticCurveTo(0, 0.12, 0.13, 0.17);
    c.quadraticCurveTo(0.08, 0.3, 0, 0.31);
    c.quadraticCurveTo(-0.08, 0.3, -0.13, 0.17);
  }, 0.04, look.ink);
  pen.curve(distinct(muzzle, [look.ink, look.pale], 95), 0.065, [[-0.26, 0.4], [-0.12, 0.49], [0, 0.32], [0.12, 0.49], [0.26, 0.4]]);
  for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(line, 0.035, [s * 0.68, 0.34 + k * 0.07], [s * 1.4, 0.3 + k * 0.2]);
}
const headAt = (pen: Pen, fur: Fur, x: number, y: number, r: number, mood: CatMood, turn = 0, gaze: Dot = [0, 0]) => pen.at(x, y, r, (head) => catHead(head, fur, mood, gaze), turn, false, pen.rim / r);

/** Curled up like a snail, the tail around the nose. The middle is at 0, 0. */
function catCurl(pen: Pen, fur: Fur, breath = 0) {
  const up = breath * 0.03;
  pelt(pen, fur, [[-0.54, 0.06], [-0.48, -0.2], [-0.2, -0.36 - up], [0.18, -0.38 - up], [0.48, -0.2], [0.57, 0.08], [0.42, 0.28], [0.06, 0.34], [-0.34, 0.28]], [-0.55, -0.4, 0.58, 0.35]);
  pen.curve(fur.line, 0.016, [[0.04, 0.12], [0.06, -0.1], [0.26, -0.18], [0.44, -0.04]]);
  furLimb(pen, fur, [[0.46, 0.08], [0.4, 0.26], [0.12, 0.36], [-0.14, 0.34], [-0.34, 0.24]], [0.075, 0.09, 0.09, 0.08, 0.05], true);
  headAt(pen, fur, -0.24, 0.04, 0.24, 'sleep', -0.2);
}
/** A loaf, all paws hidden. The floor is at y = 0.3. */
function catLoaf(pen: Pen, fur: Fur, breath = 0) {
  const up = breath * 0.03;
  furLimb(pen, fur, [[0.42, 0.18], [0.62, 0.26], [0.42, 0.33], [0.1, 0.33]], [0.07, 0.075, 0.07, 0.045], true);
  pelt(pen, fur, [[-0.52, 0.16], [-0.44, -0.14], [-0.14, -0.3 - up], [0.24, -0.32 - up], [0.5, -0.08], [0.54, 0.18], [0.38, 0.31], [-0.4, 0.31]], [-0.54, -0.34, 0.56, 0.32]);
  headAt(pen, fur, -0.3, -0.04, 0.24, 'sleep', 0.08);
  for (const x of [-0.42, -0.2]) paw(pen, fur, x, 0.28, 0.06);
}
/** Flat out, as a cat lies on a hot day. The floor is at y = 0.2. */
function catFlat(pen: Pen, fur: Fur, breath = 0) {
  const up = breath * 0.03;
  furLimb(pen, fur, [[0.52, 0.06], [0.74, 0.1], [0.86, -0.02], [0.78, -0.14]], [0.06, 0.06, 0.055, 0.03], true);
  furLimb(pen, fur, [[0.3, 0.1], [0.5, 0.2], [0.72, 0.2]], [0.1, 0.07, 0.056]);
  paw(pen, fur, 0.76, 0.2);
  pelt(pen, fur, [[-0.5, 0.02], [-0.4, -0.16], [-0.06, -0.24 - up], [0.34, -0.26 - up], [0.56, -0.08], [0.56, 0.12], [0.36, 0.2], [-0.36, 0.2]], [-0.5, -0.28, 0.58, 0.21]);
  pen.curve(fur.line, 0.015, [[0.22, 0.16], [0.2, -0.02], [0.36, -0.1], [0.5, 0]]);
  furLimb(pen, fur, [[-0.3, 0.12], [-0.56, 0.2], [-0.82, 0.16]], [0.075, 0.06, 0.054]);
  paw(pen, fur, -0.86, 0.16, 0.06, Math.PI - 0.1);
  headAt(pen, fur, -0.5, 0.0, 0.23, 'sleep', 0.24);
}
/** On its back. The floor is at y = 0.24. */
function catBelly(pen: Pen, fur: Fur) {
  furLimb(pen, fur, [[-0.46, 0.12], [-0.7, 0.2], [-0.86, 0.12], [-0.9, -0.04]], [0.055, 0.055, 0.05, 0.028], true);
  furLimb(pen, fur, [[-0.24, -0.08], [-0.2, -0.3], [-0.08, -0.36]], [0.1, 0.066, 0.05], false, true);
  furLimb(pen, fur, [[0.28, -0.06], [0.36, -0.28], [0.46, -0.28]], [0.07, 0.054, 0.05], false, true);
  pelt(pen, fur, [[-0.56, 0.2], [-0.6, 0.02], [-0.42, -0.16], [-0.02, -0.22], [0.34, -0.14], [0.54, 0.06], [0.5, 0.24], [-0.4, 0.25]], [-0.62, -0.23, 0.56, 0.26], true, () => pen.disc(lerpColor(fur.belly, fur.base, 0.12), 0, -0.18, 0.46, 0.17));
  furLimb(pen, fur, [[-0.4, -0.02], [-0.44, -0.3], [-0.3, -0.4]], [0.13, 0.075, 0.054]);
  paw(pen, fur, -0.27, -0.42, 0.058, -0.6);
  furLimb(pen, fur, [[0.2, -0.08], [0.18, -0.3], [0.3, -0.34]], [0.08, 0.06, 0.05]);
  paw(pen, fur, 0.33, -0.345, 0.056, 0.4);
  headAt(pen, fur, 0.62, 0.0, 0.23, 'sleep', 1.75);
}
/** From the front, feet at y = 0 */
function catSit(pen: Pen, fur: Fur, mood: CatMood, gaze: Dot = [0, 0], tail = true) {
  if (tail) furLimb(pen, fur, [[0.22, -0.08], [0.5, -0.03], [0.68, -0.14], [0.6, -0.3]], [0.06, 0.06, 0.055, 0.03], true);
  pelt(pen, fur, [[0, -0.74], [0.18, -0.64], [0.28, -0.4], [0.35, -0.12], [0.26, 0], [-0.26, 0], [-0.35, -0.12], [-0.28, -0.4], [-0.18, -0.64]], [-0.36, -0.76, 0.36, 0.02], false, () => {
    if (fur.belly !== fur.base) pen.disc(fur.belly, 0, -0.42, 0.13, 0.24);
  });
  for (const s of [-1, 1]) {
    pen.curve(fur.line, 0.014, [[s * 0.2, -0.27], [s * 0.31, -0.18], [s * 0.3, -0.05]]);
    paw(pen, fur, s * 0.25, -0.035, 0.05);
  }
  for (const s of [-1, 1]) {
    furLimb(pen, fur, [[s * 0.09, -0.46], [s * 0.085, -0.24], [s * 0.075, -0.06]], [0.066, 0.056, 0.052]);
    paw(pen, fur, s * 0.07 - 0.01, -0.035);
  }
  headAt(pen, fur, 0, -0.84, 0.23, mood, 0, gaze);
}
/** Up on its hind legs, both front paws at the right. Feet at y = 0. */
function catReach(pen: Pen, fur: Fur, mood: CatMood, hands: readonly [Dot, Dot] = [[0.36, -1.06], [0.42, -0.84]], gaze: Dot = [0.9, -0.6]) {
  furLimb(pen, fur, [[-0.24, -0.16], [-0.46, -0.05], [-0.62, -0.2], [-0.56, -0.4]], [0.06, 0.058, 0.05, 0.03], true);
  furLimb(pen, fur, [[0.02, -0.28], [0.14, -0.14], [0.08, -0.05]], [0.12, 0.07, 0.05], false, true);
  paw(pen, fur, 0.13, -0.035);
  furLimb(pen, fur, [[0.1, -0.7], between([0.1, -0.66], hands[1], 0.55), hands[1]], [0.07, 0.056, 0.05], false, true);
  pelt(pen, fur, [[0.03, -0.88], [0.17, -0.78], [0.17, -0.52], [0.15, -0.28], [0, -0.12], [-0.22, -0.1], [-0.32, -0.28], [-0.24, -0.56], [-0.12, -0.8]], [-0.33, -0.9, 0.19, -0.08], false, () => {
    if (fur.belly !== fur.base) pen.disc(fur.belly, 0.13, -0.5, 0.09, 0.3, 0.05);
  });
  furLimb(pen, fur, [[-0.16, -0.28], [-0.02, -0.16], [-0.14, -0.05]], [0.14, 0.09, 0.055]);
  paw(pen, fur, -0.09, -0.035, 0.066);
  furLimb(pen, fur, [[0.03, -0.72], between([0.03, -0.62], hands[0], 0.55), hands[0]], [0.08, 0.062, 0.052]);
  paw(pen, fur, ...hands[0], 0.056, -0.6);
  headAt(pen, fur, 0.04, -0.98, 0.22, mood, -0.1, gaze);
}

// ── Fish bones ─────────

/** Moves a point of the floor, so that bones can sink under a cat. */
type Bend = (x: number, y: number) => Dot;

/**
 * A clean fish skeleton from its head at x = 0 to its tail at x = 1.
 * Ribs are `tall` at the head and get shorter.
 */
function bones(pen: Pen, color: string, hole: string, bend: Bend, tall = 0.2, bold = 0.026, ribs = 6, happy = true) {
  const { ctx } = pen;
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.strokeStyle = color;
  ctx.lineWidth = bold * 1.3;
  ctx.beginPath();
  for (let i = 0; i <= 8; i++) ctx.lineTo(...bend(0.16 + (i / 8) * 0.72, 0));
  ctx.stroke();
  ctx.lineWidth = bold;
  ctx.beginPath();
  for (let i = 0; i < ribs; i++) {
    const t = (i + 0.7) / ribs;
    const [x, long] = [0.24 + t * 0.56, tall * (1 - t * 0.62)];
    for (const s of [-1, 1]) {
      ctx.moveTo(...bend(x, 0));
      ctx.quadraticCurveTo(...bend(x + 0.02, s * long * 0.62), ...bend(x + 0.075, s * long));
    }
  }
  ctx.stroke();
  const shape = (points: readonly Dot[], round = true) => {
    ctx.beginPath();
    const at = points.map(([x, y]) => bend(x, y));
    if (round) traceSmooth(ctx, at);
    else {
      for (const p of at) ctx.lineTo(...p);
      ctx.closePath();
    }
  };
  ctx.fillStyle = color;
  shape([[-0.02, 0.015], [0.08, -tall * 0.62], [0.2, -tall * 0.84], [0.235, 0], [0.2, tall * 0.84], [0.08, tall * 0.62]]);
  ctx.fill();
  ctx.lineWidth = bold * 0.7;
  shape([[0.86, 0], [0.99, -tall * 0.72], [0.955, 0], [0.99, tall * 0.72]], false);
  ctx.fill();
  ctx.stroke();
  // A hole for the eye, and a smile
  ctx.fillStyle = hole;
  ctx.beginPath();
  ctx.arc(...bend(0.125, -tall * 0.26), tall * 0.17, 0, TAU);
  ctx.fill();
  if (happy) {
    ctx.strokeStyle = hole;
    ctx.lineWidth = bold * 0.62;
    ctx.beginPath();
    ctx.moveTo(...bend(0.02, tall * 0.16));
    ctx.quadraticCurveTo(...bend(0.07, tall * 0.42), ...bend(0.13, tall * 0.26));
    ctx.stroke();
  }
}

// ── What they dream ─────────

interface Night {
  furs: readonly Fur[];
  bone: string;
  /** Colour of the dream behind the scene */
  hole: string;
  cheese: string;
  smell: string;
  fish: string;
  fin: string;
  wood: string;
  cloth: string;
  milk: string;
  line: string;
}
type Dream = (pen: Pen, n: Night, fur: Fur, kitten: Fur) => void;

const swim = (pen: Pen, color: string, hole: string, x: number, y: number, size: number, turn: number, wave = 0.05) =>
  pen.at(x, y, size, (p) => bones(p, color, hole, (u, v) => [u - 0.5, v + Math.sin(u * 5 + x * 9) * wave], 0.24, 0.05, 5, size > 0.24), turn);

const DREAMS: readonly Dream[] = [
  (p, n, fur) => { // A ladder to the moon. It is cheese, and it smells.
    p.ball(n.cheese, 0.34, -0.3, 0.29, 0.29, 0, p.rim, n.line);
    for (const [x, y, r] of [[0.26, -0.42, 0.055], [0.45, -0.32, 0.07], [0.28, -0.2, 0.04], [0.4, -0.13, 0.03], [0.16, -0.31, 0.03]]) p.disc(lerpColor(n.cheese, n.line, 0.28), x, y, r, r * 0.9);
    p.arc(lerpColor(n.cheese, n.milk, 0.6), 0.024, 0.34, -0.3, 0.24, Math.PI * 1.05, Math.PI * 1.5);
    for (const [x, y] of [[0.68, -0.3], [0.64, -0.5], [0.5, -0.64]]) p.stroke(n.smell, 0.03, (c) => {
      c.moveTo(x, y + 0.06);
      c.bezierCurveTo(x + 0.08, y + 0.02, x - 0.02, y - 0.06, x + 0.07, y - 0.12);
    });
    // Ribs are the rungs
    p.at(-0.02, 0.04, 1.22, (l) => bones(l, n.bone, n.hole, (u, v) => [u - 0.5, v], 0.2, 0.034, 7), -1.1);
    p.at(-0.4, 0.44, 0.56, (c) => catReach(c, fur, 'happy', [[0.42, -0.94], [0.5, -0.7]]), 0.06, false, 0.034);
  },
  (p, n, fur) => { // Ribs like the strings of a harp
    p.stroke(n.line, 0.1, (c) => {
      c.moveTo(-0.42, 0.44);
      c.lineTo(0.16, 0.44);
    });
    p.stroke(n.wood, 0.065, (c) => {
      c.moveTo(-0.42, 0.44);
      c.lineTo(0.16, 0.44);
    });
    const spine: Dot[] = [[-0.36, 0.42], [-0.46, 0.06], [-0.4, -0.3], [-0.12, -0.5], [0.2, -0.46]];
    for (let i = 0; i < 7; i++) {
      const x = -0.38 + i * 0.085;
      p.line(n.bone, 0.022, [x + 0.04, 0.42], [x, [-0.24, -0.38, -0.46, -0.5, -0.5, -0.49, -0.47][i]]);
    }
    p.limb(n.bone, spine, [0.034, 0.03, 0.034, 0.04, 0.03], p.rim, n.line);
    p.blob(n.bone, [[0.08, -0.5], [0.2, -0.62], [0.38, -0.52], [0.42, -0.44], [0.3, -0.36], [0.14, -0.38]], p.rim, n.line);
    p.disc(n.hole, 0.27, -0.51, 0.03);
    p.curve(n.hole, 0.017, [[0.28, -0.42], [0.33, -0.42], [0.37, -0.45]]);
    p.at(0.4, 0.46, 0.72, (c) => catReach(c, fur, 'happy', [[0.66, -0.84], [0.72, -0.52]]), 0, true, 0.028);
    for (const [x, y, s, a] of [[-0.68, -0.14, 0.17, 0.5], [-0.62, -0.42, 0.2, 0.2], [0.62, -0.44, 0.18, -0.4]]) swim(p, n.bone, n.hole, x, y, s, a);
  },
  (p, n) => { // A living fish on its walk, very polite
    p.stroke(n.line, 0.018, (c) => {
      c.moveTo(-0.3, 0.12);
      c.quadraticCurveTo(-0.52, 0.34, -0.6, 0.26);
    });
    p.at(-0.6, 0.34, 0.36, (b) => bones(b, n.bone, n.hole, (u, v) => [0.5 - u, v], 0.24, 0.05, 5), 0.06);
    for (const [x, y] of [[-0.06, 0.48], [0.18, 0.44]]) {
      p.limb(n.fin, [[x + 0.02, 0.18], [x + 0.03, 0.34], [x, y - 0.03]], [0.045, 0.04, 0.036], p.rim, n.line);
      p.box(n.line, x - 0.05, y - 0.04, 0.17, 0.07, [0.05, 0.05, 0.02, 0.02], 0.008);
    }
    p.poly(n.fin, [[-0.36, 0.0], [-0.72, -0.3], [-0.6, -0.02], [-0.7, 0.2]], p.rim, n.line);
    p.blob(n.fin, [[-0.16, -0.24], [0.0, -0.44], [0.2, -0.36], [0.24, -0.22]], p.rim, n.line);
    const body: Trace = (c) => {
      c.moveTo(-0.42, 0.0);
      c.bezierCurveTo(-0.2, -0.36, 0.3, -0.4, 0.5, -0.06);
      c.bezierCurveTo(0.42, 0.3, -0.16, 0.36, -0.42, 0.0);
    };
    p.form(n.fish, body, p.rim, n.line);
    p.clip(body, () => {
      for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) p.arc(lerpColor(n.fish, n.milk, 0.45), 0.018, -0.28 + i * 0.13, -0.2 + j * 0.13 + (i % 2) * 0.065, 0.055, -1.2, 1.2);
      p.disc(lerpColor(n.fish, n.milk, 0.35), 0.44, 0.02, 0.24, 0.36);
    });
    p.ball(n.milk, 0.32, -0.08, 0.058, 0.062, 0, 0.012, n.line);
    p.disc(n.line, 0.336, -0.075, 0.03);
    p.curve(n.line, 0.02, [[0.35, 0.09], [0.42, 0.085], [0.46, 0.03]]);
    // The hat goes up for a greeting
    p.limb(n.fin, [[0.12, 0.08], [0.34, 0.2], [0.58, -0.06], [0.6, -0.3]], [0.035, 0.034, 0.032, 0.034], p.rim, n.line);
    p.at(0.6, -0.4, 0.2, (h) => {
      h.form(n.line, (c) => {
        c.moveTo(-0.6, 0.1);
        c.bezierCurveTo(-0.6, -0.9, 0.6, -0.9, 0.6, 0.1);
      }, 0);
      h.box(n.line, -0.95, 0.04, 1.9, 0.18, 0.09, 0);
      h.flat(n.cloth, -0.6, -0.16, 1.2, 0.18);
    }, 0.4);
  },
  (p, n, fur) => { // A comb for the finest tail in the house
    const spots = sampleLimb([[-0.08, 0.36], [-0.42, 0.34], [-0.58, 0.0], [-0.4, -0.34], [-0.12, -0.42]], [0.08, 0.16, 0.21, 0.2, 0.04], 5);
    const outline = (s: number) => spots.map(([x, y, r], i): Dot => {
      const [nx, ny] = spots[Math.min(spots.length - 1, i + 1)];
      const [px, py] = spots[Math.max(0, i - 1)];
      const a = Math.atan2(ny - py, nx - px) + (s * Math.PI) / 2;
      const out = r * (i % 2 ? 1.16 : 0.86);
      return [x + Math.cos(a) * out, y + Math.sin(a) * out];
    });
    p.blob(fur.base, [...outline(1), ...outline(-1).reverse()], p.rim, fur.line);
    const strand = distinct(fur.base, [fur.mark, fur.second, n.line], 60);
    for (const k of [-0.5, 0, 0.5]) p.curve(strand, 0.018, spots.slice(3, -2).map(([x, y, r]): Dot => [x + (x + 0.2) * k * r * 2, y + y * k * r * 2]));
    p.at(0.24, 0.46, 0.92, (c) => catSit(c, fur, 'happy', [0, 0], false), 0, false, 0.022);
    // Comb with a long back
    p.at(-0.44, -0.08, 1, (c) => {
      for (let i = 0; i < 8; i++) c.line(n.line, 0.04, [-0.26 + i * 0.075, 0], [-0.3 + i * 0.075, 0.2]);
      for (let i = 0; i < 8; i++) c.line(n.bone, 0.022, [-0.26 + i * 0.075, 0], [-0.3 + i * 0.075, 0.2]);
      c.limb(n.bone, [[-0.3, 0], [0.32, 0]], [0.03, 0.03], c.rim, n.line);
      c.blob(n.bone, [[0.28, -0.06], [0.42, -0.08], [0.54, 0.01], [0.42, 0.09], [0.28, 0.07]], c.rim, n.line);
      c.disc(n.hole, 0.42, -0.02, 0.022);
      c.poly(n.bone, [[-0.28, 0], [-0.44, -0.1], [-0.4, 0], [-0.44, 0.1]], c.rim, n.line);
    }, -0.5);
  },
  (p, n, fur) => { // A cradle of ribs
    for (const s of [-1, 1]) p.curve(n.bone, 0.022, [[s * 0.66, -0.06], [s * 0.6, -0.36], [s * 0.42, -0.66]]);
    p.at(0.02, 0.0, 0.8, (c) => catBelly(c, fur), 0, false, 0.026);
    const spine: Dot[] = [[-0.68, -0.06], [-0.44, 0.24], [0, 0.36], [0.44, 0.24], [0.66, -0.04]];
    for (let i = 0; i < 8; i++) {
      const x = -0.46 + i * 0.13;
      const low = 0.36 - (x * x) * 0.62;
      p.stroke(n.line, 0.046, (c) => {
        c.moveTo(x, low);
        c.quadraticCurveTo(x - 0.03, low - 0.1, x + 0.01, low - 0.2);
      });
      p.stroke(n.bone, 0.028, (c) => {
        c.moveTo(x, low);
        c.quadraticCurveTo(x - 0.03, low - 0.1, x + 0.01, low - 0.2);
      });
    }
    p.limb(n.bone, spine, [0.026, 0.03, 0.034, 0.03, 0.026], p.rim, n.line);
    p.blob(n.bone, [[-0.62, 0.06], [-0.78, 0.0], [-0.8, -0.14], [-0.64, -0.2], [-0.54, -0.06]], p.rim, n.line);
    p.disc(n.hole, -0.7, -0.09, 0.028);
    p.poly(n.bone, [[0.64, -0.04], [0.74, -0.24], [0.77, -0.1], [0.88, -0.06]], p.rim, n.line);
  },
  (p, n, fur) => { // A swarm around one sleeper
    for (let i = 0; i < 11; i++) {
      const a = (i / 11) * TAU;
      swim(p, i % 3 ? n.bone : n.cloth, n.hole, Math.cos(a) * 0.56, Math.sin(a) * 0.43, 0.25, a - Math.PI / 2 + 0.1, 0.04);
    }
    p.at(0, 0.02, 0.56, (c) => catCurl(c, fur), 0, false, 0.036);
  },
  (p, n, fur, kitten) => { // Out on the milk, in a boat of ribs
    p.at(-0.2, 0.2, 0.62, (c) => catSit(c, fur, 'calm', [0.8, -0.2], false), 0, false, 0.032);
    p.at(0.2, 0.2, 0.46, (c) => catSit(c, kitten, 'happy', [0, 0], false), 0, false, 0.04);
    p.limb(n.wood, [[0.46, 0.2], [0.44, -0.52]], [0.022, 0.018], p.rim, n.line);
    p.poly(n.cloth, [[0.42, -0.5], [0.42, -0.06], [0.0, -0.44]], p.rim, n.line);
    for (let i = 0; i < 9; i++) {
      const x = -0.44 + i * 0.11;
      p.stroke(n.line, 0.056, (c) => {
        c.moveTo(x, 0.06);
        c.quadraticCurveTo(x + 0.03, 0.24, x * 0.8, 0.38);
      });
      p.stroke(n.bone, 0.036, (c) => {
        c.moveTo(x, 0.06);
        c.quadraticCurveTo(x + 0.03, 0.24, x * 0.8, 0.38);
      });
    }
    p.limb(n.bone, [[-0.56, 0.04], [0, 0.09], [0.56, 0.02]], [0.026, 0.03, 0.026], p.rim, n.line);
    p.blob(n.bone, [[0.5, 0.1], [0.56, -0.1], [0.74, -0.08], [0.82, 0.03], [0.68, 0.14]], p.rim, n.line);
    p.disc(n.hole, 0.66, -0.02, 0.028);
    p.poly(n.bone, [[-0.54, 0.05], [-0.76, -0.16], [-0.7, 0.03], [-0.78, 0.16]], p.rim, n.line);
    p.form(n.milk, (c) => {
      c.moveTo(-0.62, 0.32);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(-0.465 + i * 0.31, i % 2 ? 0.4 : 0.22, -0.31 + i * 0.31, 0.32);
      c.bezierCurveTo(0.5, 0.52, 0.2, 0.6, 0, 0.6);
      c.bezierCurveTo(-0.2, 0.6, -0.5, 0.52, -0.62, 0.32);
    }, p.rim, n.line);
  },
  (p, n) => { // The wrong one is asleep in the basket
    p.ball(n.wood, 0, 0.16, 0.66, 0.3, 0, p.rim, n.line);
    p.disc(n.cloth, 0, 0.12, 0.54, 0.21);
    p.poly(n.fin, [[-0.34, 0.0], [-0.6, -0.26], [-0.54, 0.0], [-0.62, 0.16]], p.rim, n.line);
    p.blob(n.fin, [[-0.12, -0.16], [0.02, -0.34], [0.18, -0.24], [0.2, -0.12]], p.rim, n.line);
    p.form(n.fish, (c) => {
      c.moveTo(-0.42, 0.04);
      c.bezierCurveTo(-0.2, -0.28, 0.3, -0.3, 0.5, 0.06);
      c.bezierCurveTo(0.4, 0.3, -0.16, 0.32, -0.42, 0.04);
    }, p.rim, n.line);
    for (const [x, y] of [[-0.2, -0.04], [-0.08, 0.08], [0.02, -0.08], [-0.2, 0.12], [0.06, 0.12]]) p.arc(lerpColor(n.fish, n.milk, 0.45), 0.018, x, y, 0.055, -1.2, 1.2);
    p.arc(n.line, 0.02, 0.3, -0.02, 0.05, 0.3, 2.8);
    p.curve(n.line, 0.02, [[0.32, 0.14], [0.38, 0.15], [0.44, 0.1]]);
    p.at(0.3, -0.12, 0.17, (h) => nightCap(n.cloth, n.milk, 1)(h), 0.3, false, 0.1);
    const front: Trace = (c) => {
      c.moveTo(-0.66, 0.16);
      c.bezierCurveTo(-0.5, 0.36, 0.5, 0.36, 0.66, 0.16);
      c.bezierCurveTo(0.66, 0.42, 0.5, 0.52, 0, 0.52);
      c.bezierCurveTo(-0.5, 0.52, -0.66, 0.42, -0.66, 0.16);
    };
    p.form(n.wood, front, p.rim, n.line);
    p.clip(front, () => {
      for (let i = 0; i < 12; i++) for (let j = 0; j < 4; j++) p.line(lerpColor(n.wood, n.line, 0.35), 0.018, [-0.66 + i * 0.115 + (j % 2) * 0.057, 0.2 + j * 0.09], [-0.6 + i * 0.115 + (j % 2) * 0.057, 0.25 + j * 0.09]);
    });
  },
];

type Sleeper = (pen: Pen, fur: Fur, kitten: Fur, breath: number) => void;
const SLEEPERS: readonly Sleeper[] = [
  (p, fur, _, breath) => catCurl(p, fur, breath),
  (p, fur, _, breath) => catFlat(p, fur, breath),
  (p, fur, _, breath) => catLoaf(p, fur, breath),
  (p, fur) => catBelly(p, fur),
  (p, fur, kitten, breath) => { // A kitten uses its mother as a pillow
    catLoaf(p, fur, breath);
    p.at(0.2, -0.42, 0.5, (k) => catCurl(k, kitten), 0.08, false, p.rim * 2);
  },
  (p, fur, kitten, breath) => { // Two of them, one shape
    p.at(0.3, -0.12, 0.8, (k) => catCurl(k, kitten, breath), 0.1, true);
    p.at(-0.2, 0.1, 0.84, (k) => catCurl(k, fur, breath), -0.05);
  },
];

// scheme-mode: semantic — bg tints the night, foregrounds for the parquet, fur and fish
export const fishboneCatDreams: PatternGenerator = {
  name: 'fishbone-cat-dreams',
  displayName: 'Fishbone Cat Dreams',
  description:
    'Cats asleep on a parquet of fish bones that sinks under their weight. In their dreams bones become a harp, a comb, a cradle and a ladder to a moon that smells of cheese, and a living fish lifts its hat.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boneSize = getParam(options, paramDefs, 'boneSize');
    const dreaming = getParam(options, paramDefs, 'dreaming');
    const cats = getParam(options, paramDefs, 'cats');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.29, 50);
    const [slideX, slideY, firstDream, firstSleeper, firstFur, dreamStep, furStep, firstGap, floorX, floorY] = rolls(forkRand(rand), 10);
    const cellAt = forkPlaces(rand);
    const plankAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.48, 1.04];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down * 0.6];

    const line = lerpColor(ink, look.brights[0], 0.05);
    const tone = (hue: number, level: number, mono: number) => (single ? lerpColor(ink, pale, mono) : near(look, hue, level));
    const calm = (color: string, by = 0.3) => (single ? color : lerpColor(color, lerpColor(ink, pale, 0.45), by));
    // Three quiet tones for the wood of the parquet
    const blue = lerpColor(night ? bg : ink, tone(235, 0.4, 0.4), 0.7);
    const violet = lerpColor(night ? bg : ink, tone(285, 0.4, 0.5), 0.7);
    const planks = [toned(look, blue, 0.36), toned(look, violet, 0.45), toned(look, blue, 0.54)].map((color) => calm(color, 0.2));
    const boneTones = [lerpColor(pale, planks[2], 0.06), lerpColor(pale, planks[1], 0.2), lerpColor(pale, planks[2], 0.3)];
    const n: Night = {
      furs: fursOf(look),
      bone: lerpColor(pale, planks[2], 0.04),
      hole: toned(look, blue, night ? 0.13 : 0.2),
      cheese: tone(50, 0.82, 0.9),
      smell: tone(130, 0.66, 0.7),
      fish: calm(tone(12, 0.56, 0.6), 0.1),
      fin: calm(tone(30, 0.68, 0.44), 0.1),
      wood: calm(tone(30, 0.52, 0.5), 0.15),
      cloth: calm(tone(345, 0.6, 0.66), 0.1),
      milk: pale,
      line,
    };

    // First the plan: who lies where
    interface Spot {
      x: number;
      y: number;
      dream: boolean;
      serial: number;
      row: number;
      col: number;
      breath: number;
      turn: number;
      size: number;
      mirror: boolean;
    }
    const spots: Spot[] = [];
    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const shift = offX + wrap(row, 2) * across * 0.5;
      for (let col = Math.floor((-halfX - shift) / across) - 1; col <= Math.ceil((halfX - shift) / across) + 1; col++) {
        const [dx, dy, breath, turn, sizeRoll, side] = rolls(cellAt(row, col), 6);
        const dream = wrap(col + row, 3) === 0;
        const serial = dream ? Math.floor((col + row) / 3) * 3 + row * 2 : col + row * 4;
        const here = wrap(serial * 0.618 + firstGap, 1) < (dream ? dreaming : cats);
        if (!here) continue;
        spots.push({ x: shift + col * across + (dx - 0.5) * 0.14, y: offY + row * down + (dy - 0.5) * 0.12, dream, serial, row, col, breath, turn: turn - 0.5, size: 0.94 + sizeRoll * 0.14, mirror: side < 0.5 });
      }
    }
    const sleepers = spots.filter((spot) => !spot.dream);
    // Bones give way under a cat
    const sink: Bend = (x, y) => {
      let [toX, toY] = [x, y];
      for (const cat of sleepers) {
        const [px, py] = [(x - cat.x) / 0.74, (y - cat.y - 0.06) / 0.52];
        const far = px * px + py * py;
        if (far > 5) continue;
        const press = Math.exp(-far * 1.1);
        toX += px * press * 0.12;
        toY += press * 0.2;
      }
      return [toX, toY];
    };

    // The parquet
    const [wide, step, rise] = [0.66 * boneSize, 0.31 * boneSize, 0.44 * boneSize];
    const [floorOffX, floorOffY] = [(floorX - 0.5) * wide, (floorY - 0.5) * step];
    for (let col = Math.floor((-halfX - floorOffX) / wide) - 1; col * wide + floorOffX < halfX + 0.2; col++) {
      const up = wrap(col, 2) === 0;
      const x = floorOffX + col * wide;
      for (let row = Math.floor((-halfY - floorOffY - rise) / step) - 2; row * step + floorOffY < halfY + rise + 0.3; row++) {
        const y = floorOffY + row * step;
        const [from, to] = up ? [y, y - rise] : [y - rise, y];
        const kind = wrap(row, 3);
        const base = up ? planks[kind] : lerpColor(planks[kind], ink, 0.12);
        const edge = (t: number, low: number): Dot => sink(x + wide * t, mix(from, to, t) + low * step);
        pen.form(base, (c) => {
          for (let i = 0; i <= 5; i++) c.lineTo(...edge(i / 5, 0));
          for (let i = 5; i >= 0; i--) c.lineTo(...edge(i / 5, 1));
          c.closePath();
        }, 0.022, lerpColor(n.hole, ink, 0.2));
        const [flip] = rolls(plankAt(row, col), 1);
        const along = Math.hypot(wide, rise);
        const angle = Math.atan2(to - from, wide);
        const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
        const long = along * 0.9;
        bones(pen, boneTones[kind], base, (u, v) => {
          const [a, b] = [((flip < 0.5 ? 1 - u : u) - 0.5) * long, v * long];
          return sink(x + wide / 2 + a * cos - b * sin, (from + to) / 2 + step / 2 + a * sin + b * cos);
        }, 0.155 * (step / long) * 2.45, 0.021 * boneSize, 6);
      }
    }

    const dreamTurn = pick([1, 3, 5], dreamStep);
    const furTurn = pick([1, 3, 5], furStep);
    const furOf = (serial: number, more = 0) => n.furs[wrap(serial * furTurn + Math.floor(firstFur * 8) + more, 8)];
    // Dark fur would get lost in a dream
    const furOnDark = (serial: number, more: number) => (furOf(serial, more).kind === 'bib' ? furOf(serial, more + 2) : furOf(serial, more));
    for (const spot of spots) if (spot.dream) pen.at(spot.x, spot.y, spot.size, (p) => {
      const ring = (r: number, wobble: number) => ringOf(11, (t, i) => {
        const [x, y] = polar(r * (i % 2 ? 1 + wobble : 1 - wobble), t * TAU + spot.turn);
        return [x * 0.76, y * 0.61];
      });
      p.blob(withAlpha(pale, night ? 0.2 : 0.3), ring(1.1, 0.03), 0);
      p.blob(n.hole, ring(1, 0.035), 0.022, n.bone);
      // Three small bubbles lead to the next sleeper
      for (const [x, y, r] of [[-0.8, 0.44, 0.062], [-0.92, 0.56, 0.04]]) p.ball(n.hole, x, y, r, r, 0, 0.02, n.bone);
      p.at(0, 0, 0.94, (d) => DREAMS[wrap(Math.floor(firstDream * 8) + (Math.floor((spot.col + spot.row) / 3) * 3 + spot.row) * dreamTurn, 8)](d, n, furOnDark(spot.serial, 1), furOnDark(spot.serial, 4)), 0, spot.mirror);
    });
    for (const spot of sleepers) pen.at(spot.x, spot.y, spot.size * 0.9, (p) => {
      p.disc(withAlpha(ink, 0.3), 0.02, 0.3, 0.7, 0.16);
      SLEEPERS[wrap(spot.serial * 5 + Math.floor(firstSleeper * 6), 6)](p, furOf(spot.serial), furOf(spot.serial, 3), spot.breath);
    }, spot.turn * 0.2, spot.mirror);
    ctx.restore();
  },
};
