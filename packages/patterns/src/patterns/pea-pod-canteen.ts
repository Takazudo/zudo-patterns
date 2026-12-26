import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'podSize', label: 'Pod Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'garden', label: 'Garden (leaves and flowers)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.75 }),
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
type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

/** A pen in the middle of the picture, and half the size of the picture in its units */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

/** Soft marks of the same colour as the ground: tufts, stars or crumbs */
function leaf(pen: Pen, color: string, x: number, y: number, length: number, turn: number, wide = 0.32, rim = pen.rim) {
  pen.at(x, y, length, (p) => {
    p.form(color, (c) => {
      c.moveTo(0, 0);
      c.quadraticCurveTo(0.45, -wide, 1, 0);
      c.quadraticCurveTo(0.45, wide, 0, 0);
    }, rim / length);
    if (length * pen.pixel > 16) p.line(deep(pen.look, color, 0.3), 0.03, [0.05, 0], [0.8, 0]);
  }, turn);
}

// ── Peas, with a radius of one ─────────

type Dress = 'none' | 'cook' | 'bow' | 'cap' | 'top' | 'glasses' | 'sprout' | 'party' | 'scarf' | 'crown' | 'straw' | 'band';
const DRESSES: readonly Dress[] = ['none', 'cap', 'bow', 'sprout', 'glasses', 'top', 'band', 'straw', 'party', 'scarf', 'crown', 'sprout'];

function peaFace(pen: Pen, skin: string, mood: Mood, gaze: number) {
  const { look } = pen;
  const eye = distinct(skin, [look.ink, look.pale], 95);
  const cheek = lerpColor(skin, look.single ? look.ink : near(look, 8, 0.58), look.single ? 0.2 : 0.55);
  for (const s of [-1, 1]) {
    pen.disc(cheek, s * 0.56 + gaze * 0.14, 0.12, 0.16, 0.11);
    const x = s * 0.3 + gaze * 0.18;
    if (mood === 'sleep' || mood === 'laugh' || mood === 'shut') pen.arc(eye, 0.09, x, mood === 'sleep' ? -0.14 : -0.02, 0.14, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(eye, x, -0.1, 0.1, 0.14);
  }
  if (mood === 'laugh' || mood === 'open') pen.disc(eye, gaze * 0.18, 0.2, mood === 'laugh' ? 0.18 : 0.1, 0.13);
  else pen.arc(eye, 0.085, gaze * 0.18, 0.06, 0.18, 0.15 * Math.PI, 0.85 * Math.PI);
}

function peaDress(pen: Pen, dress: Dress, color: string, leafColor: string) {
  const { look } = pen;
  if (dress === 'cook') {
    for (const [x, y] of [[-0.4, -1.42], [0.4, -1.42], [0, -1.62]]) pen.ball(look.pale, x, y, 0.38);
    pen.box(look.pale, -0.5, -1.3, 1, 0.52, 0.06);
    pen.flat(look.pale, -0.44, -1.46, 0.88, 0.3);
  } else if (dress === 'bow') {
    for (const s of [-1, 1]) pen.poly(color, [[0, -0.92], [s * 0.52, -1.24], [s * 0.52, -0.66]]);
    pen.ball(color, 0, -0.94, 0.14);
  } else if (dress === 'cap') {
    pen.form(color, (c) => {
      c.arc(0, -0.48, 0.74, Math.PI, TAU);
      c.closePath();
    });
    pen.box(deep(look, color, 0.25), 0.1, -0.58, 1, 0.16, 0.08);
  } else if (dress === 'top') {
    pen.box(color, -0.44, -1.6, 0.88, 0.86, 0.05);
    pen.box(color, -0.82, -0.88, 1.64, 0.16, 0.08);
    pen.flat(light(look, color, 0.6), -0.42, -1.06, 0.84, 0.16);
  } else if (dress === 'glasses') {
    for (const s of [-1, 1]) pen.ball(withAlpha(color, 0.45), s * 0.32, -0.1, 0.26, 0.26, 0, 0.1);
    pen.line(deep(look, color, 0.6), 0.08, [-0.08, -0.12], [0.08, -0.12]);
  } else if (dress === 'sprout') {
    pen.line(deep(look, leafColor, 0.4), 0.09, [0, -0.96], [0.03, -1.26]);
    for (const s of [-1, 1]) leaf(pen, leafColor, 0.03, -1.24, 0.6, s < 0 ? -2.6 : -0.5, 0.42);
  } else if (dress === 'party') {
    pen.poly(color, [[-0.5, -0.8], [0.5, -0.8], [0.08, -1.8]]);
    pen.line(look.pale, 0.12, [-0.26, -1.1], [0.38, -1]);
    pen.ball(look.pale, 0.08, -1.82, 0.17);
  } else if (dress === 'scarf') {
    pen.form(color, (c) => {
      c.arc(0, 0, 1.03, Math.PI * 1.04, Math.PI * 1.96);
      c.quadraticCurveTo(0, -0.75, -1.02, -0.13);
      c.closePath();
    });
    for (const [x, y] of [[-0.45, -0.72], [0, -0.86], [0.45, -0.72]]) pen.disc(look.pale, x, y, 0.08);
  } else if (dress === 'crown') pen.poly(color, [[-0.56, -0.74], [-0.66, -1.42], [-0.28, -1.08], [0, -1.5], [0.28, -1.08], [0.66, -1.42], [0.56, -0.74]]);
  else if (dress === 'straw') {
    pen.ball(color, 0, -0.76, 1.12, 0.22);
    pen.form(color, (c) => {
      c.arc(0, -0.78, 0.58, Math.PI, TAU);
      c.closePath();
    });
  } else if (dress === 'band') pen.stroke(color, 0.2, (c) => c.arc(0, 0, 0.98, Math.PI * 1.16, Math.PI * 1.84));
}

function pea(pen: Pen, x: number, y: number, r: number, skin: string, dress: Dress, color: string, leafColor: string, mood: Mood, gaze = 0, turn = 0) {
  pen.at(x, y, r, (p) => {
    p.ball(skin, 0, 0, 1);
    p.disc(light(p.look, skin, 0.42), -0.12, -0.16, 0.76, 0.72);
    p.disc(skin, -0.03, -0.04, 0.78, 0.76);
    p.disc(light(p.look, skin, 0.75), -0.5, -0.56, 0.2, 0.12, -0.7);
    peaFace(p, skin, mood, gaze);
    peaDress(p, dress, color, leafColor);
  }, turn, false, 0.1);
}

// ── Staff and special guests ─────────

/** The cook, about one unit long, crawls to the right on y = 0 */
function snailCook(pen: Pen, body: string, shell: string, hot: string) {
  const { look } = pen;
  pen.form(body, (c) => {
    c.moveTo(-0.62, 0);
    c.quadraticCurveTo(-0.3, -0.16, 0.1, -0.14);
    c.bezierCurveTo(0.34, -0.12, 0.22, -0.62, 0.44, -0.68);
    c.bezierCurveTo(0.72, -0.72, 0.72, -0.4, 0.6, -0.24);
    c.quadraticCurveTo(0.56, -0.02, 0.36, 0);
    c.closePath();
  });
  pen.ball(shell, -0.1, -0.4, 0.37);
  pen.curve(deep(look, shell, 0.5), 0.05, Array.from({ length: 14 }, (_, i): Dot => polar(0.31 - i * 0.021, i * 0.72 + 1.6, -0.1, -0.4)));
  for (const x of [0.44, 0.62]) {
    pen.line(deep(look, body, 0.3), 0.035, [x, -0.62], [x + 0.04, -0.84]);
    pen.ball(look.pale, x + 0.04, -0.87, 0.055);
    pen.disc(look.ink, x + 0.055, -0.87, 0.028);
  }
  pen.arc(distinct(body, [look.ink, look.pale], 95), 0.03, 0.56, -0.5, 0.08, 0.2, 2);
  pen.at(0.44, -0.66, 0.24, (hat) => peaDress(hat, 'cook', look.pale, shell), -0.25, false, 0.12);
  // A pot on the arm
  pen.limb(body, [[0.5, -0.32], [0.74, -0.36]], [0.05, 0.04]);
  pen.box(hot, 0.7, -0.5, 0.34, 0.24, [0.02, 0.02, 0.08, 0.08]);
  pen.box(hot, 0.66, -0.54, 0.42, 0.06, 0.03);
  for (const x of [0.8, 0.94]) pen.curve(withAlpha(look.pale, 0.9), 0.035, [[x, -0.6], [x + 0.05, -0.7], [x - 0.02, -0.8], [x + 0.04, -0.9]]);
}

/** A beetle that carries a tray, one unit tall */
function waiter(pen: Pen, coat: string, tray: string, food: string) {
  const { look } = pen;
  const dark = lerpColor(look.ink, look.pale, 0.12);
  for (const x of [-0.1, 0.1]) pen.line(dark, 0.045, [x, -0.3], [x * 1.4, -0.03], [x * 1.4 + 0.08, -0.02]);
  pen.ball(coat, 0, -0.44, 0.25, 0.3);
  pen.facet(look.pale, [-0.1, -0.68], [0.1, -0.68], [0, -0.3]);
  for (const s of [-1, 1]) pen.disc(dark, s * 0.16, -0.36, 0.045);
  for (const s of [-1, 1]) pen.poly(dark, [[0, -0.64], [s * 0.1, -0.7], [s * 0.1, -0.58]]);
  pen.ball(lerpColor(look.ink, look.pale, 0.3), 0, -0.82, 0.18, 0.16);
  for (const s of [-1, 1]) {
    pen.curve(dark, 0.03, [[s * 0.07, -0.95], [s * 0.12, -1.08], [s * 0.22, -1.12]]);
    pen.disc(look.pale, s * 0.07, -0.83, 0.045);
    pen.disc(look.ink, s * 0.07, -0.82, 0.022);
  }
  pen.line(dark, 0.045, [-0.2, -0.54], [-0.34, -0.4], [-0.2, -0.32]);
  pen.line(dark, 0.045, [0.2, -0.54], [0.42, -0.6], [0.44, -0.86]);
  pen.box(tray, 0.18, -0.92, 0.54, 0.05, 0.02);
  for (const [x, r] of [[0.32, 0.09], [0.54, 0.11]]) {
    pen.box(food, x - r, -0.92 - r * 1.4, r * 2, r * 1.4, [0.02, 0.02, r, r]);
    pen.disc(light(look, food, 0.6), x, -0.92 - r * 1.4, r * 0.86, r * 0.3);
  }
}

// ── Pods. Half a pod is about 0.86 long, and it bends like a smile. ─────────

const HALF = 0.86;
const bendAt = (x: number) => -0.16 * (x / HALF) ** 2;
const depthAt = (x: number) => 0.185 * Math.max(0, 1 - Math.abs(x / HALF) ** 2.3) ** 0.72;

/** The outline between two heights of the pod, from -1 (upper edge) to 1 (lower edge) */
function shellTrace(from: number, to: number, reach = HALF) {
  return (c: Ctx) => {
    const steps = 22;
    for (let i = 0; i <= steps; i++) {
      const x = -reach + (i / steps) * reach * 2;
      c.lineTo(x, bendAt(x) + depthAt(x) * from);
    }
    for (let i = steps; i >= 0; i--) {
      const x = -reach + (i / steps) * reach * 2;
      c.lineTo(x, bendAt(x) + depthAt(x) * to);
    }
    c.closePath();
  };
}

type Scene = 'lunch' | 'round' | 'bean' | 'speech' | 'booked' | 'closed' | 'nap' | 'toast';
/** The order of the pods. The seed says where it starts. */
const SCENES: readonly Scene[] = ['lunch', 'round', 'booked', 'speech', 'closed', 'bean', 'toast', 'nap'];

interface Meal {
  shell: string;
  inside: string;
  peas: string[];
  green: string;
  colors: readonly string[];
  hot: string;
  guests: number;
}

function drawPod(pen: Pen, meal: Meal, scene: Scene, rand: Rand) {
  const { look } = pen;
  const { shell, inside, peas, green, colors, hot, guests } = meal;
  const deepShell = deep(look, shell, 0.26);
  // Stalk with a small cap, and the tip
  pen.limb(deepShell, [[-HALF + 0.03, bendAt(HALF) + 0.01], [-HALF - 0.1, bendAt(HALF) - 0.07], [-HALF - 0.13, bendAt(HALF) - 0.2]], [0.032, 0.024, 0.018]);
  pen.limb(shell, [[HALF - 0.05, bendAt(HALF) + 0.01], [HALF + 0.07, bendAt(HALF) - 0.05], [HALF + 0.1, bendAt(HALF) - 0.12]], [0.035, 0.018, 0.006]);
  const own = rolls(rand, 40);
  const closed = scene === 'closed';
  pen.form(closed ? shell : deepShell, shellTrace(-1, 1));
  if (closed) {
    pen.clip(shellTrace(-1, 1), () => {
      for (let i = 0; i < 7; i++) {
        const x = -0.63 + i * 0.21;
        pen.disc(light(look, shell, 0.24), x - 0.01, bendAt(x) + 0.02, 0.085, 0.1);
        pen.disc(shell, x + 0.012, bendAt(x) + 0.034, 0.075, 0.09);
      }
    });
    // One looks out of a gap
    pen.form(lerpColor(look.ink, shell, 0.2), (c) => {
      c.moveTo(-0.02, bendAt(0) - 0.1);
      c.quadraticCurveTo(0.21, -0.23, 0.44, bendAt(0.44) - 0.08);
      c.quadraticCurveTo(0.21, 0.02, -0.02, bendAt(0) - 0.1);
    });
    for (const x of [0.15, 0.26]) {
      pen.disc(look.pale, x, -0.115, 0.032, 0.036);
      pen.disc(look.ink, x + 0.008, -0.11, 0.016);
    }
    pen.curve(light(look, shell, 0.4), 0.014, [-0.7, -0.45, -0.2, 0].map((x): Dot => [x, bendAt(x) - depthAt(x) * 0.62]));
    return;
  }
  pen.form(inside, shellTrace(-0.84, 0.8, HALF - 0.05), 0);
  if (scene === 'booked') {
    // The caterpillar lies on all places
    const worm = near(look, 78, 0.66);
    for (let i = 0; i < 9; i++) {
      const x = -0.66 + i * 0.145;
      pen.ball(i % 2 ? worm : lerpColor(worm, near(look, 45, 0.7), 0.55), x, bendAt(x) - 0.06 - (i % 2) * 0.012, 0.105 * (0.72 + 0.28 * Math.sin(((i + 1) / 10) * Math.PI)), 0.115);
      if (i < 8) pen.disc(deep(look, worm, 0.5), x, bendAt(x) - 0.07, 0.022);
    }
    pea(pen, 0.62, bendAt(0.62) - 0.12, 0.14, worm, 'top', pick(colors, own[0]), green, 'smile', -0.3, 0.12);
    for (const s of [-1, 1]) pen.curve(deep(look, worm, 0.6), 0.014, [[0.62 + s * 0.07, bendAt(0.62) - 0.24], [0.62 + s * 0.12, bendAt(0.62) - 0.32]]);
  } else {
    let x = -0.655;
    const wide = scene === 'round' ? [1, 1, 1.75, 0.82, 0.82, 1] : scene === 'bean' ? [1, 1, 1.35, 1, 1, 1] : [1, 1.04, 1.06, 1.06, 1.04, 1, 0.92];
    const total = wide.reduce((sum, w) => sum + w, 0);
    wide.forEach((w, i) => {
      const step = (1.36 / total) * w;
      const px = x + step / 2;
      x += step;
      const [there, tone, dressRoll, colorRoll, moodRoll] = own.slice(i * 5, i * 5 + 5);
      const r = Math.min(step / 2, 0.108) * 1.02;
      const special = (scene === 'round' && i === 2) || (scene === 'bean' && i === 2) || (scene === 'speech' && i === 3);
      if (!special && there > guests) {
        pen.disc(lerpColor(inside, look.ink, 0.12), px, bendAt(px) + 0.02, r * 0.8, r * 0.7);
        return;
      }
      const color = pick(colors, colorRoll);
      const mood: Mood = scene === 'nap' ? 'sleep' : scene === 'round' && i !== 2 ? 'open' : pick(['smile', 'smile', 'laugh', 'open', 'shut'] as const, moodRoll);
      const dress = pick(DRESSES, dressRoll);
      if (scene === 'round' && i === 2) pea(pen, px, bendAt(px) - 0.09, 0.182, peas[1], 'bow', hot, green, 'smile');
      else if (scene === 'bean' && i === 2) {
        const bean = lerpColor(hot, look.ink, 0.12);
        pen.at(px, bendAt(px) - 0.09, 0.13, (p) => {
          p.blob(bean, [[-0.2, -1.5], [0.62, -1.35], [0.9, -0.3], [0.86, 0.8], [0.2, 1.3], [-0.62, 1], [-0.5, 0.2], [-0.78, -0.7]]);
          p.disc(light(look, bean, 0.4), 0.42, -0.9, 0.14, 0.3, -0.4);
          p.at(0.12, -0.1, 0.95, (q) => peaFace(q, bean, 'open', 0.2));
        }, 0.08, false, 0.09);
      } else if (scene === 'speech' && i === 3) {
        // Stands on the table and talks
        for (const s of [-1, 1]) pen.line(deep(look, peas[0], 0.5), 0.014, [px + s * 0.03, -0.12], [px + s * 0.035, 0.03]);
        pea(pen, px, -0.19, r, peas[0], 'top', lerpColor(look.ink, look.pale, 0.14), green, 'laugh');
        pen.line(deep(look, peas[0], 0.5), 0.013, [px + 0.1, -0.18], [px + 0.17, -0.27]);
        pen.poly(look.pale, [[px + 0.14, -0.36], [px + 0.2, -0.36], [px + 0.18, -0.28], [px + 0.16, -0.28]], 0.008);
      } else pea(pen, px, bendAt(px) - 0.025 - (scene === 'toast' ? (i % 2) * 0.03 : 0), r, pick(peas, tone), scene === 'nap' && i % 2 ? 'none' : dress, color, green, mood, scene === 'round' ? Math.sign(2 - i) : scene === 'speech' ? Math.sign(3 - i) : (moodRoll - 0.5) * 1.4, scene === 'nap' ? (i % 2 ? 0.3 : -0.25) : 0);
    });
  }
  // The front of the pod is the table
  const table = (c: Ctx) => {
    const steps = 22;
    for (let i = 0; i <= steps; i++) {
      const t = -HALF + (i / steps) * HALF * 2;
      c.lineTo(t, bendAt(t) + depthAt(t) * 0.36);
    }
    for (let i = steps; i >= 0; i--) {
      const t = -HALF + (i / steps) * HALF * 2;
      c.lineTo(t, bendAt(t) + depthAt(t) * 1.02);
    }
    c.closePath();
  };
  pen.form(shell, table);
  pen.curve(light(look, shell, 0.45), 0.014, [-0.74, -0.5, -0.25, 0, 0.25, 0.5, 0.74].map((x): Dot => [x, bendAt(x) + depthAt(x) * 0.5]));
  if (scene === 'nap' || scene === 'booked') return;
  for (let i = 0; i < 6; i++) {
    const x = -0.55 + i * 0.22;
    const y = bendAt(x) + depthAt(x) * 0.5;
    const color = pick(colors, own[34 - i]);
    if ((i + (scene === 'toast' ? 1 : 0)) % 2) {
      pen.form(light(look, color, 0.3), (c) => {
        c.moveTo(x - 0.05, y - 0.045);
        c.lineTo(x + 0.05, y - 0.045);
        c.quadraticCurveTo(x + 0.04, y + 0.01, x, y + 0.012);
        c.quadraticCurveTo(x - 0.04, y + 0.01, x - 0.05, y - 0.045);
      }, 0.008);
      pen.disc(hot, x, y - 0.045, 0.044, 0.012);
    } else {
      pen.box(look.pale, x - 0.018, y - 0.055, 0.036, 0.06, 0.006, 0.008);
      pen.line(hot, 0.01, [x + 0.004, y - 0.05], [x + 0.024, y - 0.09]);
    }
  }
}

function pendant(pen: Pen, color: string, glow: string, length: number) {
  pen.line(pen.look.ink, 0.009, [0, -length], [0, -0.06]);
  const beam = pen.ctx.createLinearGradient(0, 0, 0, 0.36);
  beam.addColorStop(0, withAlpha(glow, 0.42));
  beam.addColorStop(1, withAlpha(glow, 0));
  pen.facet(beam, [-0.06, 0], [0.06, 0], [0.26, 0.36], [-0.26, 0.36]);
  pen.disc(glow, 0, 0.005, 0.03, 0.026);
  // The bell of a flower is the shade
  pen.form(color, (c) => {
    c.moveTo(-0.09, 0.01);
    c.quadraticCurveTo(-0.06, -0.1, 0, -0.1);
    c.quadraticCurveTo(0.06, -0.1, 0.09, 0.01);
    c.quadraticCurveTo(0.06, -0.015, 0.03, 0.01);
    c.quadraticCurveTo(0, -0.015, -0.03, 0.01);
    c.quadraticCurveTo(-0.06, -0.015, -0.09, 0.01);
  });
}

function blossom(pen: Pen, color: string) {
  const { look } = pen;
  for (const s of [-1, 1]) pen.blob(color, [[0, 0.1], [s * 0.9, 0.2], [s * 1.15, -0.5], [s * 0.7, -1.05], [0, -0.7]]);
  pen.blob(light(look, color, 0.5), [[-0.42, 0], [-0.5, -0.36], [0, -0.52], [0.5, -0.36], [0.42, 0], [0, 0.34]]);
}

// scheme-mode: semantic — bg for the garden air, green-like foregrounds for pods, the others for hats, soup and flowers
export const peaPodCanteen: PatternGenerator = {
  name: 'pea-pod-canteen',
  displayName: 'Pea Pod Canteen',
  description:
    'Lunch is served in open pea pods: peas in hats sit in a row on their bench, one is too round for its place, a bean came to the wrong table, a snail cooks, and a caterpillar has booked a whole pod.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const podSize = getParam(options, paramDefs, 'podSize');
    const guests = getParam(options, paramDefs, 'guests');
    const garden = getParam(options, paramDefs, 'garden');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.48, 78);
    const [slideX, slideY, firstScene] = rolls(forkRand(rand), 3);
    const podAt = forkPlaces(rand);
    const leafAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.012);

    const base = single ? brights[0] : near(look, 125, 0.5);
    const green = single ? toned(look, base, 0.5) : base;
    const air = night ? toned(look, lerpColor(bg, green, 0.4), 0.1) : lerpColor(bg, green, 0.13);
    const shade = night ? toned(look, lerpColor(bg, green, 0.6), 0.2) : lerpColor(bg, green, 0.3);
    const flowers = brights.map((color) => toned(look, color, 0.62));
    const hot = single ? toned(look, base, 0.3) : near(look, 12, 0.48);
    const meal: Meal = {
      shell: toned(look, green, 0.46),
      inside: toned(look, lerpColor(green, single ? pale : near(look, 80, 0.8), 0.3), single ? 0.2 : 0.3),
      peas: [toned(look, lerpColor(green, single ? green : near(look, 62, 0.75), 0.35), 0.72), toned(look, lerpColor(green, single ? green : near(look, 62, 0.75), 0.62), 0.8), toned(look, green, 0.64)],
      green: toned(look, green, 0.58),
      colors: brights.map((color) => toned(look, color, 0.5)),
      hot,
      guests,
    };
    pen.flat(air, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const [across, down] = [2.02, 0.72];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.3];
    const [firstRow, lastRow] = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down) + 1];
    const shiftOf = (row: number) => offX + wrap(row, 2) * across * 0.5 + wrap(row, 3) * 0.13;

    // Large soft leaves far behind
    for (let row = firstRow; row <= lastRow; row++) for (let i = Math.floor((-halfX - offX) / 0.5) - 1; i * 0.5 + offX < halfX + 0.5; i++) {
      const [dx, dy, size, turn] = rolls(leafAt(row, i, 1), 4);
      const [x, y, length, angle] = [offX + (i + dx) * 0.5, offY + (row + dy) * down, 0.4 + size * 0.24, -0.4 - turn * 2.3];
      pen.blob(shade, [[x, y], polar(length * 0.55, angle - 0.42, x, y), polar(length, angle, x, y), polar(length * 0.55, angle + 0.42, x, y)], 0);
      pen.line(air, 0.012, polar(length * 0.12, angle, x, y), polar(length * 0.86, angle, x, y));
    }

    const vineY = (row: number, x: number) => offY + row * down - 0.43 + Math.sin(x * 2.3 + row * 1.7) * 0.045;
    for (let row = firstRow; row <= lastRow; row++) {
      const shift = shiftOf(row);
      // The vine carries leaves, flowers and lamps
      const vine: Dot[] = [];
      for (let i = Math.floor(-halfX / 0.25) - 1; i * 0.25 < halfX + 0.3; i++) vine.push([i * 0.25, vineY(row, i * 0.25)]);
      pen.curve(deep(look, green, 0.72), 0.046, vine);
      pen.curve(toned(look, green, 0.36), 0.026, vine);
      for (let i = Math.floor((-halfX - shift) / 0.24) - 1; i * 0.24 + shift < halfX + 0.3; i++) {
        const [there, dx, size, turn, what, tint] = rolls(leafAt(row, i, 2), 6);
        if (there > garden) continue;
        const x = shift + (i + dx * 0.7) * 0.24;
        const y = vineY(row, x);
        const up = turn < 0.6;
        if (what < 0.26) pen.at(x, y - 0.07, 0.065 + size * 0.02, (p) => blossom(p, pick(flowers, tint)), (turn - 0.5) * 0.8, false, 0.14);
        else {
          leaf(pen, lerpColor(meal.green, meal.shell, tint), x, y, 0.15 + size * 0.09, up ? -0.6 - turn * 3.2 : 0.7 + tint * 1.4, 0.5);
          if (what > 0.84) pen.curve(meal.shell, 0.013, Array.from({ length: 9 }, (_, k): Dot => polar(0.055 - k * 0.005, k * 0.9 + 2.6, x + 0.09, y - 0.1)));
        }
      }
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      for (let col = from; col <= to; col++) {
        const own = podAt(row, col);
        const [tilt, lift, staff, lamp, tone] = rolls(own, 5);
        const x = shift + col * across;
        const y = offY + row * down + (lift - 0.5) * 0.05;
        const scene = SCENES[wrap(col * 3 + row * 2 + Math.floor(firstScene * SCENES.length), SCENES.length)];
        const turn = (tilt - 0.5) * 0.12;
        // Tendril to the vine
        const [sx, sy] = polar(podSize * (HALF + 0.13), Math.PI + turn, x, y - 0.33 * podSize);
        pen.curve(toned(look, green, 0.36), 0.024, [[sx, sy + 0.02], [sx - 0.05, sy - 0.06], [sx + 0.02, vineY(row, sx) + 0.02]]);
        if (lamp < 0.75) pen.at(x + 1.01, y - 0.17, 1, (p) => pendant(p, pick(flowers, tone), single ? pale : near(look, 48, 0.86), y - 0.17 - vineY(row, x + 1.01)));
        const shell = lerpColor(meal.shell, meal.green, tone * 0.6);
        pen.at(x, y, podSize, (p) => {
          p.at(0.015, 0.03, 1, (q) => q.form(withAlpha(ink, night ? 0.3 : 0.14), shellTrace(-1, 1.12), 0));
          if (scene === 'closed' || staff > 0.86) p.at(-0.3, bendAt(-0.3) - depthAt(-0.3) + 0.02, 0.27, (q) => snailCook(q, single ? pale : near(look, 34, 0.76), pick(meal.colors, tone), hot), -0.1);
          drawPod(p, { ...meal, shell }, scene, own);
          if (scene === 'speech') p.at(0.36, -0.36, 1, (q) => {
            q.form(pale, (c) => {
              c.ellipse(0.02, 0, 0.2, 0.085, 0, Math.PI * 0.95, Math.PI * 2.72);
              c.lineTo(-0.23, 0.13);
              c.closePath();
            });
            q.curve(ink, 0.013, Array.from({ length: 9 }, (_, i): Dot => [-0.11 + i * 0.033, i % 2 ? 0.02 : -0.02]));
          });
        }, turn);
        // A waiter stands on the ground between two pods
        if (staff < 0.62) pen.at(x + 1.01, y + 0.3, 0.3 * podSize, (p) => waiter(p, toned(look, pick(brights, tone), 0.44), pale, pick(meal.colors, lamp)), 0, staff < 0.3, 0.045);
        if (staff < 0.62) pen.at(x + 1.01, y + 0.3, 1, (p) => p.at(-0.17, 0, 1, (q) => leaf(q, meal.green, 0, 0, 0.36, 0.04, 0.2)));
      }
    }
    ctx.restore();
  },
};
