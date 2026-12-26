import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cubeSize', label: 'Cube Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tricks', label: 'Tricks', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'cats', label: 'Cats', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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
  limb(color: string | CanvasGradient, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string | CanvasGradient, more: number) => {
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
    if (rim > 0) paint(typeof color === 'string' ? deep(look, color, 0.72) : look.ink, Math.max(rim, 1.2 / pixel) / 2);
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

type Area = readonly [number, number, number, number];

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

type Trace = (ctx: Ctx) => void;

/** Points on an ellipse, for `blob` and `traceSmooth` */
const ringOf = (count: number, at: (t: number, i: number) => Dot): Dot[] => Array.from({ length: count }, (_, i) => at(i / count, i));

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
  pen.limb(far ? lerpColor(fur.base, fur.line, 0.2) : fur.base, points, widths, pen.rim);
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

/** Dots of an even size along a line */
function dotted(pen: Pen, color: string, points: readonly Dot[], size: number, gap: number) {
  const spots = sampleLimb(points, [0], 14);
  let left = 0;
  pen.ctx.fillStyle = color;
  pen.ctx.beginPath();
  for (let i = 1; i < spots.length; i++) {
    const [a, b] = [spots[i - 1], spots[i]];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (; left < long; left += gap) {
      const [x, y] = [mix(a[0], b[0], left / long), mix(a[1], b[1], left / long)];
      pen.ctx.moveTo(x + size, y);
      pen.ctx.arc(x, y, size, 0, TAU);
    }
    left -= long;
  }
  pen.ctx.fill();
}

// ── Cubes. The edge of a cube is one unit long, and its outline is a hexagon around the origin. ─────────

const HALF = Math.sqrt(3) / 2;
const [TOP, UP_RIGHT, LOW_RIGHT, FOOT, LOW_LEFT, UP_LEFT]: Dot[] = [[0, -1], [HALF, -0.5], [HALF, 0.5], [0, 1], [-HALF, 0.5], [-HALF, -0.5]];
const MIDDLE: Dot = [0, 0];
const HEXAGON = [TOP, UP_RIGHT, LOW_RIGHT, FOOT, LOW_LEFT, UP_LEFT];

/** The three tones. The same direction always has the same tone, so each cube can also be a corner. */
interface Tones {
  light: string;
  middle: string;
  dark: string;
  edge: string;
}

type Shape = 'cube' | 'corner' | 'frame' | 'none';

/** A cube seen from above, or a corner of a room: only the point in the middle decides. */
function drawCube(pen: Pen, { light: top, middle, dark, edge }: Tones, corner: boolean, print: number, trim: string) {
  const faces: [string, Dot[]][] = corner
    ? [[dark, [UP_LEFT, TOP, MIDDLE, LOW_LEFT]], [middle, [TOP, UP_RIGHT, LOW_RIGHT, MIDDLE]], [top, [LOW_LEFT, MIDDLE, LOW_RIGHT, FOOT]]]
    : [[top, [UP_LEFT, TOP, UP_RIGHT, MIDDLE]], [middle, [UP_LEFT, MIDDLE, FOOT, LOW_LEFT]], [dark, [MIDDLE, UP_RIGHT, LOW_RIGHT, FOOT]]];
  for (const [color, face] of faces) {
    pen.form(color, (c) => {
      for (const p of face) c.lineTo(...p);
      c.closePath();
    }, 0.045, edge);
    if (print && pen.pixel > 34) {
      const [cx, cy] = [face.reduce((sum, [x]) => sum + x, 0) / 4, face.reduce((sum, [, y]) => sum + y, 0) / 4];
      const inner = (k: number) => face.map(([x, y]): Dot => [mix(cx, x, k), mix(cy, y, k)]);
      const tone = lerpColor(color, trim, 0.5);
      if (print === 1) pen.stroke(tone, 0.05, (c) => {
        for (const p of inner(0.74)) c.lineTo(...p);
        c.closePath();
      });
      else if (print === 2) pen.facet(tone, ...inner(0.42));
      else for (const t of [0.25, 0.5, 0.75]) pen.line(tone, 0.055, between(face[0], face[1], t), between(face[3], face[2], t));
    }
  }
}

/** Twelve bars. `swap` puts one from the back in front. */
function drawFrame(pen: Pen, color: string, edge: string, part: 'back' | 'front', swap: boolean) {
  const inset = (p: Dot): Dot => [p[0] * 0.93, p[1] * 0.93];
  const [t, ur, lr, f, ll, ul] = HEXAGON.map(inset);
  const near2: Dot = [0, 0.035];
  const far: Dot = [0, -0.035];
  const back: [Dot, Dot][] = [[far, t], [far, ll], [far, lr]];
  const front: [Dot, Dot][] = [[near2, ul], [near2, ur], [near2, f]];
  const rim: [Dot, Dot][] = [[t, ur], [ur, lr], [lr, f], [f, ll], [ll, ul], [ul, t]];
  const bars = part === 'back' ? [...(swap ? back.slice(1) : back), rim[5], rim[0]] : [...rim.slice(1, 5), ...front, ...(swap ? [back[0]] : [])];
  for (const [a, b] of bars) pen.line(edge, 0.15, a, b);
  for (const [a, b] of bars) pen.line(part === 'back' ? lerpColor(color, edge, 0.35) : color, 0.095, a, b);
}

// ── What the cats make of it ─────────

interface Scene {
  look: Look;
  line: string;
  tones: Tones;
  yarn: string;
  gold: string;
}
type Prank = (pen: Pen, scene: Scene, fur: Fur, kitten: Fur, own: readonly number[]) => void;

const SIZE = 0.86;
const cat = (pen: Pen, x: number, y: number, draw: (pen: Pen) => void, turn = 0, mirror = false, size = SIZE) => pen.at(x, y, size, draw, turn, mirror, 0.028);
const FACE_ANGLE = Math.PI / 6;

/** A small cube on its way, with the path it takes */
const smallCube = (pen: Pen, { tones }: Scene, x: number, y: number, size: number, turn: number) => pen.at(x, y, size, (p) => drawCube(p, tones, false, 0, tones.edge), turn, false, 0.09);

/** On cubes that stand out towards us */
const ON: readonly Prank[] = [
  (pen, scene, fur, _, own) => { // Sits, and the tail hangs over the edge
    cat(pen, 0, -0.32, (p) => {
      catSit(p, fur, own[0] < 0.5 ? 'calm' : 'happy', [own[1] - 0.5, 0.3], false);
      furLimb(p, fur, [[0.26, -0.06], [0.42, 0.06], [0.44, 0.36], [0.34, 0.6], [0.46, 0.7]], [0.06, 0.06, 0.055, 0.05, 0.03], true);
    }, 0, own[2] < 0.5);
  },
  (pen, scene, fur) => { // On top and also inside
    const { tones, look } = scene;
    const well = [UP_LEFT, MIDDLE, UP_RIGHT, LOW_RIGHT, FOOT, LOW_LEFT].map(([x, y]): Dot => [x * 0.82, mix(0.25, y, 0.82)]);
    const below = (c: Ctx) => {
      for (const p of well) c.lineTo(...p);
      c.closePath();
    };
    pen.form(lerpColor(tones.dark, look.ink, 0.45), below, 0.04, tones.edge);
    pen.facet(lerpColor(tones.dark, look.ink, 0.25), ...[LOW_LEFT, MIDDLE, LOW_RIGHT, FOOT].map(([x, y]): Dot => [x * 0.82, mix(0.25, y, 0.82) + 0.02]));
    pen.clip(below, () => cat(pen, 0, 0.72, (p) => catSit(p, fur, 'calm', [0, 0], true), 0, false, 1.36));
    pen.clip((c) => {
      c.rect(-2, -3, 4, 2.5);
      for (const p of [UP_LEFT, [-HALF, -0.6], [HALF, -0.6], UP_RIGHT, MIDDLE] as Dot[]) c.lineTo(...p);
      c.closePath();
    }, () => cat(pen, 0, 0.72, (p) => catSit(p, fur, 'calm', [0, 0], true), 0, false, 1.36));
    for (const end of [UP_LEFT, UP_RIGHT]) {
      pen.line(tones.edge, 0.09, MIDDLE, end);
      pen.line(tones.light, 0.045, MIDDLE, end);
    }
  },
  (pen, scene, fur, _, own) => { // One paw goes through the wall
    const side = own[2] < 0.5 ? -1 : 1;
    const [hx, hy] = [side * 0.44, 0.24];
    cat(pen, -side * 0.12, -0.3, (p) => catSit(p, fur, 'keen', [side * 0.8, 1], true), 0, side > 0);
    pen.poly(scene.look.ink, [[hx - 0.17, hy - side * -0.1 - 0.12], [hx + 0.17, hy - side * 0.1 - 0.12], [hx + 0.17, hy - side * 0.1 + 0.08], [hx - 0.17, hy + side * 0.1 + 0.08]], 0.02);
    cat(pen, hx, hy, (p) => {
      furLimb(p, fur, [[0, -0.04], [side * 0.16, 0.02], [side * 0.36, 0.2], [side * 0.34, 0.42]], [0.08, 0.075, 0.068, 0.062]);
      paw(p, fur, side * 0.34, 0.46, 0.075, 1.3);
    });
    pen.ball(scene.yarn, hx + side * 0.36, hy + 0.62, 0.13);
    for (const a of [-0.5, 0.2]) pen.arc(deep(scene.look, scene.yarn, 0.4), 0.02, hx + side * 0.36, hy + 0.62, 0.08, a, a + 1.8);
  },
  (pen, scene, _, kitten, own) => { // Pushes a cube off the table, and the cube goes up
    const side = own[2] < 0.5 ? -1 : 1;
    cat(pen, -side * 0.22, -0.3, (p) => {
      catSit(p, kitten, 'happy', [0.9, -0.8], true);
      furLimb(p, kitten, [[0.1, -0.5], [0.3, -0.5], [0.48, -0.56]], [0.07, 0.06, 0.055]);
      paw(p, kitten, 0.51, -0.57, 0.062);
    }, 0, side < 0, 0.7);
    dotted(pen, scene.line, [[side * 0.42, -0.62], [side * 0.62, -0.9], [side * 0.5, -1.3], [side * 0.62, -1.5]], 0.025, 0.1);
    smallCube(pen, scene, side * 0.42, -0.62, 0.17, 0);
    smallCube(pen, scene, side * 0.62, -1.62, 0.17, 0.5 * side);
  },
  (pen, _, fur, __, own) => { // Lies down; it will be the right way up at some time
    cat(pen, 0.02, -0.52, (p) => catFlat(p, fur, 0.4), 0, own[2] < 0.5, 0.88);
  },
  (pen, scene, fur, kitten, own) => { // For one of them the wall is the floor
    const side = own[2] < 0.5 ? -1 : 1;
    cat(pen, side * 0.46, 0.3, (p) => catSit(p, fur, 'calm', [0.3, 0], true), side * (Math.PI / 2 + FACE_ANGLE), side < 0, 0.72);
    cat(pen, 0, -0.32, (p) => catSit(p, kitten, 'keen', [side, 1], true), 0, side > 0, 0.6);
  },
  (pen, _, fur, __, own) => { // A loaf
    cat(pen, 0, -0.62, (p) => catLoaf(p, fur, 0.5), 0, own[2] < 0.5, 0.86);
  },
];

/** In corners that go back from us */
const IN: readonly Prank[] = [
  (pen, _, fur, __, own) => cat(pen, 0, 0.62, (p) => catSit(p, fur, own[0] < 0.5 ? 'happy' : 'calm', [own[1] - 0.5, 0], true), 0, own[2] < 0.5, 0.94),
  (pen, scene, fur, _, own) => { // Jumps from a corner that is a hole
    const side = own[2] < 0.5 ? -1 : 1;
    pen.form(scene.look.ink, (c) => c.ellipse(0, 0.5, 0.52, 0.27, 0, 0, TAU), 0.04, scene.tones.edge);
    pen.clip((c) => {
      c.rect(-3, -3, 6, 3.5);
      c.ellipse(0, 0.5, 0.52, 0.27, 0, 0, TAU);
    }, () => cat(pen, -side * 0.08, 0.95, (p) => catReach(p, fur, 'happy', [[0.4, -1.2], [0.52, -0.96]]), 0.12 * side, side < 0, 1.16));
    for (const [x, a] of [[-0.5, -2.2], [-0.62, -2.6], [0.6, -0.6], [0.5, -0.95]]) pen.line(scene.line, 0.03, polar(0.1, a, x, 0.12), polar(0.26, a, x, 0.12));
  },
  (pen, _, fur, __, own) => cat(pen, 0, 0.52, (p) => catCurl(p, fur, 0.4), 0, own[2] < 0.5, 0.92),
  (pen, _, fur, kitten, own) => { // Both paws on a wall that is the outside of the next cube
    cat(pen, -0.18, 0.68, (p) => catReach(p, fur, 'keen', [[0.62, -1.02], [0.68, -0.76]]), 0, own[2] < 0.5, 0.86);
    if (own[3] < 0.5) cat(pen, own[2] < 0.5 ? -0.4 : 0.4, 0.66, (p) => catSit(p, kitten, 'happy'), 0, false, 0.46);
  },
];

const FRAMED: readonly Prank[] = [
  (pen, _, fur, __, own) => cat(pen, 0, 0.6, (p) => catSit(p, fur, 'calm', [own[1] - 0.5, 0], true), 0, own[2] < 0.5, 1),
  (pen, _, fur) => cat(pen, 0, 0.4, (p) => catLoaf(p, fur, 0.4), 0, false, 0.98),
  (pen, _, fur, __, own) => cat(pen, -0.12, 0.72, (p) => catReach(p, fur, 'happy', [[0.42, -1.1], [0.5, -0.86]]), 0, own[2] < 0.5, 0.92),
];

// scheme-mode: semantic — bg is the calm ground, each foreground gives three tones of a cube
export const floatingCubeCats: PatternGenerator = {
  name: 'floating-cube-cats',
  displayName: 'Floating Cube Cats',
  description:
    'Cats sit on cubes that cannot decide between box and corner: one is on top and also inside, one has a paw through the wall, one jumps from a corner that is a hole, and a kitten pushes a cube off the table, and the cube goes up.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cubeSize = getParam(options, paramDefs, 'cubeSize');
    const tricks = getParam(options, paramDefs, 'tricks');
    const cats = getParam(options, paramDefs, 'cats');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.172, 28) * cubeSize;
    const [slideX, slideY, firstHue, firstPrank, firstFur] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const patchAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.04);

    const furs = fursOf(look);
    const line = lerpColor(ink, brights[0], 0.06);
    const ground = night ? toned(look, lerpColor(bg, brights[0], 0.2), 0.14) : lerpColor(bg, pale, 0.2);
    pen.flat(ground, -halfX, -halfY, halfX * 2, halfY * 2);
    const levels = night ? [0.76, 0.5, 0.3] : [0.84, 0.58, 0.34];
    const tonesOf = (k: number): Tones => {
      const hue = brights[wrap(k, brights.length)];
      const [a, b, d] = levels.map((level) => toned(look, hue, single ? level + (wrap(k, 3) - 1) * 0.06 : level));
      return { light: a, middle: b, dark: d, edge: lerpColor(ink, hue, 0.12) };
    };

    const [stepX, stepY] = [HALF * 2, 1.5];
    const [offX, offY] = [(slideX - 0.5) * stepX, (slideY - 0.5) * stepY];
    const r0 = Math.floor((-halfY - offY) / stepY) - 1;
    const r1 = Math.ceil((halfY - offY) / stepY) + 2;
    const c0 = Math.floor((-halfX - offX) / stepX) - 2;
    const c1 = Math.ceil((halfX - offX) / stepX) + 1;
    const cells: { x: number; y: number; shape: Shape; own: number[]; k: number; tones: Tones; print: number }[] = [];
    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
      const x = offX + (col + wrap(row, 2) * 0.5) * stepX;
      const y = offY + row * stepY;
      if (Math.abs(x) > halfX + 1.3 || y < -halfY - 1.3 || y > halfY + 2.2) continue;
      const own = rolls(cellAt(col, row), 9);
      // Neighbours along slanted lines share a colour and like to stay together
      const lane = Math.floor((col * 2 + wrap(row, 2) + row) / 4);
      const [bunch, hue] = rolls(patchAt(lane, Math.floor((row + lane) / 3)), 2);
      const there = own[4] < 0.58 + bunch * 0.3;
      const shape: Shape = !there ? (own[5] < 0.12 + tricks * 0.22 ? 'frame' : 'none') : own[5] < 0.08 + tricks * 0.42 ? 'corner' : 'cube';
      cells.push({ x, y, shape, own, k: col + row * 3, tones: tonesOf(Math.floor(hue * 7) + Math.floor(firstHue * 7)), print: own[6] < 0.5 ? 0 : 1 + Math.floor(own[7] * 3) });
    }

    // Shadows on the ground far below
    const shade = lerpColor(ground, night ? ink : line, night ? 0.45 : 0.14);
    for (const { x, y, shape } of cells) if (shape === 'frame') pen.at(x + 0.42, y + 0.62, 1, (p) => {
      p.stroke(shade, 0.12, (c) => {
        for (const point of HEXAGON) c.lineTo(point[0] * 0.93, point[1] * 0.93);
        c.closePath();
      });
    });
    // In one go, so that no seams show between them
    ctx.fillStyle = shade;
    ctx.beginPath();
    for (const { x, y, shape } of cells) if (shape === 'cube' || shape === 'corner') {
      for (const [i, [a, b]] of HEXAGON.entries()) ctx[i ? 'lineTo' : 'moveTo'](x + 0.42 + a * 1.005, y + 0.62 + b * 1.005);
      ctx.closePath();
    }
    ctx.fill();
    for (const cell of cells) {
      const { x, y, shape, own, tones, print } = cell;
      if (shape === 'cube' || shape === 'corner') pen.at(x, y, 1, (p) => drawCube(p, tones, shape === 'corner', print, wrap(cell.k, 2) ? pale : ink));
      else if (shape === 'frame') pen.at(x, y, 1, (p) => drawFrame(p, tones.middle, tones.edge, 'back', own[7] < tricks));
      else if (own[7] < 0.5 && own[8] < 0.8) { // A small one that floats away
        const scene: Scene = { look, line, tones, yarn: tones.middle, gold: tones.light };
        pen.facet(shade, ...HEXAGON.map(([a, b]): Dot => [x + 0.34 + a * 0.3, y + 0.5 + b * 0.3]));
        smallCube(pen, scene, x + (own[0] - 0.5) * 0.3, y + (own[1] - 0.5) * 0.3, 0.3, 0);
      }
    }
    for (const cell of cells) {
      const { x, y, shape, own, tones, k } = cell;
      if (shape === 'none') continue;
      const busy = own[8] < cats * 0.88;
      const list = shape === 'cube' ? ON : shape === 'corner' ? IN : FRAMED;
      const roll = wrap(k * 3 + Math.floor(firstPrank * 21), list.length);
      const plain = shape === 'cube' ? pick([0, 4, 6], own[3]) : pick([0, 2, 0], own[3]);
      const prank = shape === 'frame' || own[1] < tricks ? roll : plain;
      const furAt = wrap(k * 3 + Math.floor(firstFur * furs.length), furs.length);
      const scene: Scene = { look, line, tones, yarn: toned(look, brights[wrap(k + 1, brights.length)], 0.5), gold: near(look, 44, 0.76) };
      pen.at(x, y, 1, (p) => {
        if (busy) list[prank](p, scene, furs[furAt], furs[wrap(furAt + 3, furs.length)], own);
        else if (shape === 'cube' && own[0] < 0.55) { // Something for later
          p.at(0, -0.46, 1, (q) => {
            q.ball(scene.yarn, 0, 0, 0.2);
            for (const a of [-0.6, 0.1, 0.8]) q.arc(deep(look, scene.yarn, 0.4), 0.026, -0.02, 0, 0.13, a, a + 1.6);
            q.curve(scene.yarn, 0.03, [[0.14, 0.12], [0.3, 0.16], [0.36, 0.34], [0.26, 0.6], [0.36, 0.8]]);
          });
        }
        if (shape === 'frame') drawFrame(p, tones.middle, tones.edge, 'front', own[7] < tricks);
      });
    }
    ctx.restore();
  },
};
