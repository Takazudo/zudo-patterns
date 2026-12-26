import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bubbleSize', label: 'Bubble Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'mixUp', label: 'Mix-up (how far the message drifts)', min: 0.2, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'chain', label: 'Chain (short to long)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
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
  facet(color: string | CanvasGradient, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const trace = (more: number) => {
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
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = color.startsWith('#') ? deep(look, color, 0.72) : look.ink;
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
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
    ctx.strokeStyle = this.flatColor ?? color;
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

// ── People, one unit tall, feet at y = 0 ─────────

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  /** Hair: 0 short, 1 bun, 2 long, 3 tails, 4 curls, 5 bob, 6 bald with a fringe of hair, 7 side parting */
  style: number;
  /** 0 none, 1 moustache, 2 full, 3 none but the mouth sits lower */
  beard: number;
  cut: 'trousers' | 'skirt' | 'dress' | 'coat';
  /** 0 plain, 1 stripes, 2 dots, 3 waistcoat, 4 one broad stripe */
  cloth: number;
  /** Width of the body, 1 is slim */
  wide: number;
  child: boolean;
  specs: boolean;
}

type Mood = 'smile' | 'open' | 'closed' | 'sour' | 'laugh' | 'calm';

/** A head of radius one. `face` turns it from -1 to 1. */
function drawHead(pen: Pen, wear: Pick<Wear, 'skin' | 'hair' | 'style' | 'beard' | 'specs'>, face: number, back: boolean, mood: Mood, hat?: (pen: Pen) => void) {
  const { look } = pen;
  const { skin, hair, style, beard, specs } = wear;
  const way = face < 0 ? -1 : 1;
  const sheen = light(look, hair, 0.22);
  if (style === 1) pen.ball(hair, -face * 0.5, -1.16, 0.46, 0.42);
  if (style === 3) for (const side of face ? [-way] : [-1, 1]) {
    pen.blob(hair, [[side * 0.8, -0.35], [side * 1.5, -0.45], [side * 1.72, 0.3], [side * 1.42, 0.95], [side * 1.05, 0.3]]);
    pen.ball(look.pale, side * 0.98, -0.16, 0.16, 0.2, 0, 0.05);
  }
  if (!back) {
    if (style === 2) pen.blob(hair, [[0, -1.1], [1.06, -0.6], [1.18, 0.5], [1.06, 1.36], [0, 1.2], [-1.06, 1.36], [-1.18, 0.5], [-1.06, -0.6]]);
    if (style === 5) pen.blob(hair, [[0, -1.1], [1.06, -0.6], [1.22, 0.2], [1.02, 0.72], [-1.02, 0.72], [-1.22, 0.2], [-1.06, -0.6]]);
    if (style === 4) for (let i = 0; i < 11; i++) pen.ball(hair, Math.cos(i * 0.4 + 2.72) * 0.94, -0.16 + Math.sin(i * 0.4 + 2.72) * 0.94, 0.38, 0.38, 0, pen.rim * 0.8);
  }
  for (const side of [-1, 1]) if (!face || side !== way) pen.ball(skin, side * 0.96 - face * 0.16, 0.1, 0.17, 0.22);
  pen.blob(skin, [[0, -1], [0.78, -0.68], [0.96, 0.06], [0.68, 0.74], [0, 1.02], [-0.68, 0.74], [-0.96, 0.06], [-0.78, -0.68]]);
  if (back) {
    const drop = style === 2 ? 1.36 : style === 5 ? 0.8 : style === 6 ? 0.5 : 0.62;
    if (style === 4) for (const [x, y, r] of [[-0.6, -0.6, 0.5], [0, -0.82, 0.52], [0.6, -0.6, 0.5], [-0.84, 0, 0.42], [0.84, 0, 0.42], [-0.5, 0.42, 0.44], [0.5, 0.42, 0.44], [0, 0.1, 0.7]]) pen.ball(hair, x, y, r, r, 0, pen.rim * 0.8);
    else pen.blob(hair, [[0, -1.12], [0.86, -0.74], [1.05, 0], [0.9, drop * 0.8], [0, drop], [-0.9, drop * 0.8], [-1.05, 0], [-0.86, -0.74]]);
    if (style !== 4) for (const x of [-0.45, 0, 0.45]) pen.curve(sheen, 0.06, [[x * 0.5, -0.8], [x * 1.3, -0.1], [x * 1.2, drop * 0.72]]);
    hat?.(pen);
    return;
  }
  const s = face * 0.3;
  if (style === 6) for (const side of [-1, 1]) pen.blob(hair, [[side * 0.86, -0.4], [side * 1.12, 0], [side * 1.0, 0.36], [side * 0.8, 0.1]]);
  else pen.form(hair, (c) => {
    c.moveTo(-1.02, 0.08);
    c.bezierCurveTo(-1.2, -1.38, 1.2, -1.38, 1.02, 0.08);
    if (style === 7) {
      c.quadraticCurveTo(0.94, -0.36, 0.72, -0.44);
      c.quadraticCurveTo(0, -0.34, -0.4 + s, -0.74);
      c.quadraticCurveTo(-0.86, -0.4, -1.02, 0.08);
    } else {
      c.quadraticCurveTo(0.9, -0.36, 0.42 + s, -0.5);
      c.quadraticCurveTo(-0.5 + s, -0.56, -0.8 + s * 0.6, -0.24);
      c.quadraticCurveTo(-0.94, -0.12, -1.02, 0.08);
    }
  });
  const line = distinct(skin, [look.ink, look.pale], 55);
  const blush = lerpColor(skin, look.single ? look.ink : near(look, 6, 0.5), 0.24);
  const [a, b] = [s - 0.35 * (1 + (face > 0 ? 0 : -Math.abs(face) * 0.3)), s + 0.35 * (1 + (face < 0 ? 0 : -Math.abs(face) * 0.3))];
  const eyeY = 0.02;
  for (const x of [a, b]) {
    pen.disc(blush, x + (x < s ? -0.2 : 0.2) * (1 - Math.abs(face) * 0.5), 0.36, 0.17, 0.12);
    if (mood === 'closed' || mood === 'laugh') pen.arc(line, 0.09, x, eyeY + (mood === 'laugh' ? 0.08 : -0.06), 0.14, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
    else pen.disc(line, x, eyeY, 0.1, 0.13);
    if (specs) {
      pen.form(withAlpha(near(look, 200, 0.75), 0.45), (c) => c.ellipse(x, eyeY + 0.02, 0.26, 0.26, 0, 0, TAU), 0.09, line);
    }
  }
  if (specs) pen.line(line, 0.08, [a + 0.24, eyeY], [b - 0.24, eyeY]);
  pen.disc(lerpColor(skin, look.ink, 0.2), s * 1.35, 0.22, 0.1, 0.075);
  const y = beard ? 0.7 : 0.56;
  if (beard === 2) {
    pen.blob(hair, [[-0.96, 0.16], [-0.66, 0.5], [s, 0.36], [0.66, 0.5], [0.96, 0.16], [0.84, 0.94], [s, 1.4], [-0.84, 0.94]]);
    pen.disc(skin, s, 0.68, 0.3, 0.17);
  }
  if (beard === 1) for (const side of [-1, 1]) pen.limb(hair, [[s + side * 0.05, 0.4], [s + side * 0.34, 0.46], [s + side * 0.6, 0.26]], [0.12, 0.12, 0.04], 0.05);
  if (mood === 'open') pen.disc(line, s, y + 0.02, 0.15, 0.17);
  else if (mood === 'laugh') pen.form(line, (c) => {
    c.moveTo(s - 0.3, y - 0.1);
    c.quadraticCurveTo(s, y - 0.02, s + 0.3, y - 0.1);
    c.quadraticCurveTo(s, y + 0.44, s - 0.3, y - 0.1);
  }, 0);
  else if (mood === 'sour') pen.arc(line, 0.09, s, y + 0.2, 0.22, 1.2 * Math.PI, 1.8 * Math.PI);
  else if (mood === 'calm') pen.line(line, 0.09, [s - 0.16, y], [s + 0.16, y]);
  else pen.arc(line, 0.09, s, y - 0.2, 0.26, 0.16 * Math.PI, 0.84 * Math.PI);
  hat?.(pen);
}

// ── What people think they have heard. Each picture keeps something of the one before it. ─────────

interface Inks {
  a: string;
  b: string;
  c: string;
  leaf: string;
}
type Rumour = (pen: Pen, inks: Inks) => void;

const topHat = (pen: Pen, x: number, y: number, size: number, color: string, ribbon: string, turn = 0) => pen.at(x, y, size, (p) => {
  p.box(color, -0.5, -1.05, 1, 1.05, [0.1, 0.1, 0, 0]);
  p.box(ribbon, -0.5, -0.3, 1, 0.22, 0, 0.05);
  p.box(color, -0.85, -0.1, 1.7, 0.2, 0.1);
}, turn, false, 0.11);
const candle = (pen: Pen, x: number, y: number, h: number, color: string, flame: string) => {
  pen.box(color, x - 0.065, y - h, 0.13, h, 0.02);
  pen.blob(flame, [[x, y - h - 0.32], [x + 0.09, y - h - 0.12], [x, y - h - 0.03], [x - 0.09, y - h - 0.12]]);
};
const wheel = (pen: Pen, x: number, y: number, r: number, color: string) => {
  pen.ball(pen.look.ink, x, y, r);
  pen.ball(color, x, y, r * 0.55, r * 0.55, 0, 0);
};
const dotEyes = (pen: Pen, x: number, y: number, gap: number, r = 0.055) => {
  for (const side of [-1, 1]) pen.disc(pen.look.ink, x + side * gap, y, r, r * 1.25);
};
const smile = (pen: Pen, x: number, y: number, r: number) => pen.arc(pen.look.ink, 0.045, x, y, r, 0.15 * Math.PI, 0.85 * Math.PI);

const fish = (pen: Pen, a: string, b: string, y = 0) => {
  pen.blob(b, [[-0.55, y], [-0.95, y - 0.42], [-0.86, y], [-0.95, y + 0.42]]);
  pen.blob(a, [[0.86, y], [0.42, y - 0.4], [-0.16, y - 0.4], [-0.64, y], [-0.16, y + 0.4], [0.42, y + 0.4]]);
  pen.curve(deep(pen.look, a, 0.35), 0.05, [[0.32, y - 0.3], [0.22, y], [0.32, y + 0.3]]);
  for (const x of [-0.05, -0.28]) pen.arc(deep(pen.look, a, 0.35), 0.045, x, y, 0.16, -1, 1);
  pen.disc(pen.look.ink, 0.54, y - 0.08, 0.065, 0.08);
  pen.arc(pen.look.ink, 0.045, 0.7, y + 0.06, 0.12, 0.5, 1.9);
};
const hull = (pen: Pen, a: string, b: string) => {
  pen.form(a, (c) => {
    c.moveTo(-0.92, 0.02);
    c.lineTo(0.96, 0.02);
    c.quadraticCurveTo(0.74, 0.56, 0.4, 0.58);
    c.lineTo(-0.46, 0.58);
    c.quadraticCurveTo(-0.8, 0.52, -0.92, 0.02);
  });
  pen.line(b, 0.09, [-0.74, 0.2], [0.8, 0.2]);
};
const waves = (pen: Pen, color: string) => pen.stroke(color, 0.08, (c) => {
  c.moveTo(-1, 0.68);
  for (let i = 0; i < 5; i++) c.quadraticCurveTo(-0.8 + i * 0.4, i % 2 ? 0.82 : 0.54, -0.6 + i * 0.4, 0.68);
});
const cakeBody = (pen: Pen, a: string, b: string, y: number) => {
  pen.box(a, -0.72, y - 0.5, 1.44, 0.5, 0.06);
  pen.form(pen.look.pale, (c) => {
    c.moveTo(-0.76, y - 0.52);
    c.lineTo(0.76, y - 0.52);
    c.lineTo(0.76, y - 0.36);
    for (let i = 0; i < 5; i++) c.quadraticCurveTo(0.61 - i * 0.304, y - (i % 2 ? 0.1 : 0.2), 0.456 - i * 0.304, y - 0.36);
    c.closePath();
  });
  for (const x of [-0.45, 0, 0.45]) pen.disc(b, x, y - 0.1, 0.055);
};
const house = (pen: Pen, a: string, b: string, y: number, roof = true) => {
  pen.box(a, -0.52, y - 0.7, 1.04, 0.7);
  if (roof) pen.poly(b, [[-0.72, y - 0.66], [0, y - 1.24], [0.72, y - 0.66]]);
};
const flowerHead = (pen: Pen, x: number, y: number, r: number, petal: string, middle: string) => {
  for (let i = 0; i < 9; i++) pen.at(x, y, r, (p) => p.ball(petal, 0, -0.74, 0.27, 0.36, 0, 0.09), (i / 9) * TAU);
  pen.ball(middle, x, y, r * 0.56);
};
const catHead = (pen: Pen, x: number, y: number, r: number, fur: string, inner: string) => pen.at(x, y, r, (p) => {
  for (const side of [-1, 1]) {
    p.poly(fur, [[side * 0.2, -0.76], [side * 0.86, -1.2], [side * 0.92, -0.3]]);
    p.facet(inner, [side * 0.46, -0.76], [side * 0.76, -0.98], [side * 0.79, -0.54]);
  }
  p.ball(fur, 0, 0, 1, 0.86);
  dotEyes(p, 0, -0.1, 0.4, 0.1);
  p.facet(p.look.ink, [-0.1, 0.14], [0.1, 0.14], [0, 0.26]);
  for (const side of [-1, 1]) {
    p.arc(p.look.ink, 0.07, side * 0.13, 0.28, 0.13, 0, Math.PI);
    for (const k of [-1, 1]) p.line(p.look.ink, 0.045, [side * 0.55, 0.22 + k * 0.05], [side * 1.18, 0.18 + k * 0.17]);
  }
}, 0, false, pen.rim / r);
const teapot = (pen: Pen, a: string, b: string, y = 0) => {
  pen.arc(a, 0.13, -0.6, y + 0.1, 0.27, 0.5 * Math.PI, 1.5 * Math.PI);
  pen.limb(a, [[0.45, y + 0.26], [0.7, y + 0.12], [0.88, y - 0.24]], [0.16, 0.1, 0.075]);
  pen.blob(a, [[0, y - 0.38], [0.5, y - 0.22], [0.62, y + 0.18], [0.36, y + 0.54], [-0.36, y + 0.54], [-0.62, y + 0.18], [-0.5, y - 0.22]]);
  pen.line(b, 0.09, [-0.55, y + 0.12], [0.55, y + 0.12]);
  pen.ball(b, 0, y - 0.37, 0.32, 0.09);
};
const elephant = (pen: Pen, a: string, b: string) => {
  for (const x of [-0.42, -0.14, 0.24]) pen.box(a, x - 0.1, 0.2, 0.2, 0.44, 0.04);
  pen.blob(a, [[-0.2, -0.42], [0.3, -0.36], [0.42, 0.1], [0.26, 0.42], [-0.44, 0.42], [-0.62, 0.08], [-0.5, -0.28]]);
  pen.limb(a, [[0.62, -0.08], [0.86, 0.18], [0.92, 0.42], [1.02, 0.36]], [0.17, 0.1, 0.075, 0.05]);
  pen.ball(a, 0.46, -0.22, 0.32, 0.31);
  pen.blob(b, [[0.32, -0.42], [0.1, -0.5], [0.0, -0.18], [0.14, 0.1], [0.34, -0.02]]);
  pen.disc(pen.look.ink, 0.58, -0.24, 0.05, 0.065);
};

const RUMOURS: readonly Rumour[] = [
  (p, { a, b }) => fish(p, a, b),
  (p, { a, b, c }) => {
    fish(p, a, b, 0.18);
    topHat(p, 0.3, -0.22, 0.5, p.look.ink, c, 0.08);
  },
  (p, { a, b, c }) => { // A boat with a hat for a funnel
    topHat(p, 0, 0.02, 0.66, p.look.ink, c);
    hull(p, a, b);
    p.disc(p.look.ink, 0.62, 0.3, 0.055, 0.07);
    waves(p, b);
  },
  (p, { a, b, c }) => { // Candles where the funnel was
    for (const x of [-0.45, 0, 0.45]) candle(p, x, 0.02, 0.46, c, b);
    hull(p, a, b);
    waves(p, b);
  },
  (p, { a, b, c }) => {
    for (const x of [-0.42, 0, 0.42]) candle(p, x, 0.06, 0.4, c, b);
    cakeBody(p, a, c, 0.6);
    p.box(b, -0.95, 0.6, 1.9, 0.12, 0.06);
  },
  (p, { a, b, c }) => { // The cake drives
    for (const x of [-0.42, 0, 0.42]) candle(p, x, -0.12, 0.36, c, b);
    cakeBody(p, a, c, 0.4);
    for (const x of [-0.42, 0.42]) wheel(p, x, 0.5, 0.21, b);
  },
  (p, { a, b, c }) => { // A car with one candle
    candle(p, -0.08, -0.38, 0.34, c, b);
    p.form(a, (q) => {
      q.moveTo(-0.92, 0.42);
      q.lineTo(-0.9, 0.06);
      q.quadraticCurveTo(-0.6, -0.02, -0.5, -0.06);
      q.lineTo(-0.34, -0.38);
      q.lineTo(0.24, -0.38);
      q.lineTo(0.46, -0.02);
      q.quadraticCurveTo(0.9, 0.02, 0.94, 0.42);
      q.closePath();
    });
    p.poly(p.look.pale, [[-0.34, -0.06], [-0.24, -0.28], [-0.06, -0.28], [-0.06, -0.06]]);
    p.poly(p.look.pale, [[0.04, -0.06], [0.04, -0.28], [0.18, -0.28], [0.32, -0.06]]);
    for (const x of [-0.48, 0.5]) wheel(p, x, 0.46, 0.21, b);
  },
  (p, { a, b, c }) => { // A house on wheels
    p.box(c, 0.26, -0.72, 0.17, 0.36);
    house(p, a, b, 0.42);
    for (const x of [-0.24, 0.24]) p.box(p.look.pale, x - 0.12, -0.12, 0.24, 0.26);
    for (const x of [-0.32, 0.32]) wheel(p, x, 0.5, 0.18, b);
  },
  (p, { a, b, c }) => { // A house
    p.box(c, 0.26, -0.62, 0.17, 0.4);
    house(p, a, b, 0.64);
    p.box(c, -0.13, 0.2, 0.26, 0.44, [0.13, 0.13, 0, 0]);
    for (const x of [-0.34, 0.34]) p.box(p.look.pale, x - 0.1, 0.12, 0.2, 0.22);
  },
  (p, { a, b, c }) => { // A house with whiskers
    house(p, a, b, 0.64, false);
    for (const side of [-1, 1]) p.poly(b, [[side * 0.08, -0.06], [side * 0.5, -0.62], [side * 0.62, -0.06]]);
    p.box(b, -0.62, -0.1, 1.24, 0.14);
    dotEyes(p, 0, 0.2, 0.25, 0.065);
    p.box(c, -0.12, 0.38, 0.24, 0.26, [0.12, 0.12, 0, 0]);
    for (const side of [-1, 1]) for (const k of [-1, 1]) p.line(p.look.ink, 0.035, [side * 0.34, 0.34 + k * 0.04], [side * 0.86, 0.3 + k * 0.12]);
  },
  (p, { a, b }) => catHead(p, 0, 0.12, 0.62, a, b),
  (p, { a, b, c }) => { // A cat with petals
    for (let i = 0; i < 12; i++) p.at(0, 0, 1, (q) => q.ball(b, 0, -0.64, 0.17, 0.24), (i / 12) * TAU);
    catHead(p, 0, 0.05, 0.48, a, c);
  },
  (p, { a, b, leaf }) => { // A flower with a face
    p.line(leaf, 0.09, [0, 0], [0, 0.82]);
    p.blob(leaf, [[0, 0.76], [0.3, 0.42], [0.62, 0.42], [0.36, 0.7]]);
    flowerHead(p, 0, -0.2, 0.66, b, a);
    dotEyes(p, 0, -0.26, 0.14, 0.05);
    smile(p, 0, -0.2, 0.16);
  },
  (p, { a, b, c, leaf }) => { // A flower in a pot
    p.line(leaf, 0.09, [0, -0.2], [0, 0.3]);
    p.blob(leaf, [[0, 0.24], [0.2, -0.04], [0.46, -0.06], [0.28, 0.18]]);
    flowerHead(p, 0, -0.42, 0.48, b, c);
    p.poly(a, [[-0.36, 0.3], [0.36, 0.3], [0.26, 0.8], [-0.26, 0.8]]);
    p.box(a, -0.42, 0.2, 0.84, 0.16, 0.03);
  },
  (p, { a, b, c, leaf }) => { // A pot with a spout
    p.line(leaf, 0.08, [0, -0.5], [0, -0.1]);
    flowerHead(p, 0, -0.62, 0.32, b, c);
    teapot(p, a, b, 0.24);
  },
  (p, { a, b, c }) => { // A teapot
    teapot(p, a, b, 0.1);
    p.ball(c, 0, -0.42, 0.1);
    for (const x of [0.9, 1.0]) p.curve(p.look.ink, 0.035, [[x - 0.02, -0.28], [x + 0.05, -0.42], [x - 0.04, -0.56], [x + 0.03, -0.7]]);
  },
  (p, { a, b }) => elephant(p, a, b),
  (p, { a, b, c }) => { // An elephant with fins
    p.blob(b, [[-0.5, 0.06], [-0.98, -0.36], [-0.88, 0.06], [-0.98, 0.46]]);
    p.blob(a, [[-0.1, -0.36], [0.3, -0.34], [0.5, 0], [0.26, 0.4], [-0.24, 0.4], [-0.62, 0.05]]);
    p.poly(c, [[-0.24, -0.34], [0.04, -0.66], [0.12, -0.34]]);
    p.limb(a, [[0.62, 0], [0.84, 0.22], [0.92, 0.44], [1.02, 0.38]], [0.15, 0.09, 0.07, 0.045]);
    p.ball(a, 0.46, -0.08, 0.29, 0.28);
    p.blob(b, [[0.32, -0.26], [0.12, -0.32], [0.04, -0.04], [0.16, 0.2], [0.34, 0.1]]);
    p.disc(p.look.ink, 0.58, -0.1, 0.05, 0.065);
  },
];

// ── Who passes it on. The head has a radius of about one, the chest ends at y = 0. All look right. ─────────

interface Person {
  skin: string;
  hair: string;
  top: string;
  trim: string;
  hat: string;
  mood: Mood;
}
const HEAD: Dot = [0.22, -2.72];

/** Shoulders, and both arms: one hand behind the own ear, one beside the mouth */
function body(pen: Pen, color: string, wide = 1) {
  pen.form(color, (c) => {
    c.moveTo(-1.42 * wide, 0.1);
    c.bezierCurveTo(-1.5 * wide, -1.1, -1.1 * wide, -1.62, -0.42, -1.74);
    c.quadraticCurveTo(0.05, -1.6, 0.52, -1.72);
    c.bezierCurveTo(1.2 * wide, -1.6, 1.52 * wide, -1.0, 1.44 * wide, 0.1);
    c.closePath();
  });
}
function listening(pen: Pen, sleeve: string, skin: string) {
  pen.limb(sleeve, [[-0.95, -1.12], [-1.72, -1.5], [-1.3, -2.36]], [0.36, 0.31, 0.24]);
  hand(pen, skin, -1.08, -2.78, 0.3);
}
function whispering(pen: Pen, sleeve: string, skin: string) {
  pen.limb(sleeve, [[1.0, -0.98], [1.78, -0.92], [1.62, -1.72]], [0.35, 0.31, 0.24]);
  hand(pen, skin, 1.56, -2.24, 0.12);
}
/** A flat hand with its fingers up */
function hand(pen: Pen, skin: string, x: number, y: number, turn: number) {
  pen.at(x, y, 1, (h) => {
    h.limb(skin, [[-0.14, 0.2], [-0.32, -0.1]], [0.12, 0.09]);
    h.form(skin, (c) => {
      c.moveTo(-0.22, 0.42);
      c.lineTo(-0.24, -0.1);
      for (const [i, top] of [-0.4, -0.52, -0.54, -0.42].entries()) {
        const from = -0.24 + i * 0.125;
        c.lineTo(from, top);
        c.arc(from + 0.062, top, 0.062, Math.PI, 0);
        c.lineTo(from + 0.125, -0.08);
      }
      c.quadraticCurveTo(0.28, 0.28, 0.14, 0.44);
      c.closePath();
    });
    for (const i of [1, 2, 3]) h.line(deep(h.look, skin, 0.4), 0.035, [-0.24 + i * 0.125, -0.42], [-0.24 + i * 0.125, -0.06]);
  }, turn);
}
type Teller = (pen: Pen, who: Person) => void;
/** People share a body; what makes them special goes on the head or the chest */
const human = (style: number, options: { beard?: number; specs?: boolean; size?: number; hat?: (pen: Pen, who: Person) => void; chest?: (pen: Pen, who: Person) => void; hair?: string } = {}): Teller => (pen, who) => {
  const { skin, top } = who;
  const { size = 1.04 } = options;
  pen.limb(skin, [[0.05, -1.4], [0.12, -2]], [0.32, 0.3], 0);
  body(pen, top);
  options.chest?.(pen, who);
  pen.at(HEAD[0], HEAD[1], size, (h) => drawHead(h, { skin, hair: options.hair ?? who.hair, style, beard: options.beard ?? 0, specs: options.specs ?? false }, 0.85, false, who.mood, options.hat && ((p) => options.hat?.(p, who))), 0.1);
  listening(pen, top, skin);
  whispering(pen, top, skin);
};
const plump = (pen: Pen, color: string, spots: readonly (readonly [number, number, number])[]) => {
  for (const [x, y, r] of spots) pen.ball(color, x, y, r, r, 0, pen.rim * 0.8);
};

const TELLERS: readonly Teller[] = [
  human(0, { size: 1.12, hat(pen, { hat, trim }) { // A child with a cap
    pen.form(hat, (c) => {
      c.moveTo(-1.02, -0.36);
      c.bezierCurveTo(-1.0, -1.5, 0.9, -1.5, 1.0, -0.44);
      c.closePath();
    });
    pen.form(trim, (c) => {
      c.moveTo(0.3, -0.58);
      c.quadraticCurveTo(1.2, -0.76, 1.6, -0.36);
      c.quadraticCurveTo(1.0, -0.4, 0.3, -0.36);
      c.closePath();
    });
  }, chest(pen, { trim }) {
    for (const y of [-1.1, -0.6, -0.1]) pen.curve(trim, 0.2, [[-1.3, y + 0.06], [0, y + 0.16], [1.3, y + 0.06]]);
  } }),
  (pen, who) => { // A judge
    const wig = lerpColor(pen.look.pale, pen.look.ink, 0.07);
    const robe = lerpColor(pen.look.ink, who.top, 0.22);
    plump(pen, wig, [[-0.86, -2.0, 0.34], [-0.92, -2.5, 0.38], [-0.7, -1.6, 0.3]]);
    human(6, { hat(p) {
      plump(p, wig, [[-0.98, 0.32, 0.36], [-1.05, -0.22, 0.4], [-0.86, -0.76, 0.42], [-0.34, -1.12, 0.44], [0.26, -1.14, 0.42], [0.74, -0.82, 0.34]]);
      p.blob(wig, [[-0.9, -0.4], [-0.5, -1.1], [0.3, -1.14], [0.7, -0.76], [0.1, -0.62], [-0.5, -0.4]], 0);
    }, chest(p) {
      p.poly(p.look.pale, [[-0.12, -1.72], [0.3, -1.72], [0.5, -0.8], [0.14, -0.94], [-0.2, -0.78]]);
      p.line(lerpColor(p.look.pale, p.look.ink, 0.5), 0.05, [0.12, -1.6], [0.14, -0.96]);
    } })(pen, { ...who, top: robe, mood: 'calm' });
  },
  (pen, who) => { // A cow
    const { look } = pen;
    const hide = lerpColor(look.pale, look.brights[0], 0.05);
    const patch = lerpColor(look.ink, look.pale, 0.12);
    const pink = look.single ? lerpColor(look.pale, look.ink, 0.25) : lerpColor(near(look, 355, 0.7), look.pale, 0.25);
    body(pen, who.top);
    pen.ball(near(look, 45, 0.6), 0.2, -1.36, 0.3, 0.32);
    pen.line(look.ink, 0.06, [0.2, -1.2], [0.2, -1.04]);
    pen.at(HEAD[0] - 0.05, HEAD[1] - 0.05, 1, (h) => {
      for (const [x, tip] of [[-0.42, -0.62], [0.42, 0.56]] as const) h.limb(lerpColor(look.pale, look.ink, 0.25), [[x, -0.8], [tip * 1.2, -1.2], [tip, -1.5]], [0.15, 0.12, 0.04]);
      h.blob(hide, [[-0.7, -0.5], [-1.24, -0.7], [-1.5, -0.3], [-1.0, -0.08], [-0.7, -0.2]]);
      h.blob(hide, [[-0.1, -1], [0.62, -0.84], [0.82, -0.2], [1.02, 0.3], [0.86, 0.9], [0.2, 1.02], [-0.42, 0.66], [-0.86, 0], [-0.76, -0.66]]);
      h.clip((c) => traceSmooth(c, [[-0.1, -1], [0.62, -0.84], [0.82, -0.2], [1.02, 0.3], [0.86, 0.9], [0.2, 1.02], [-0.42, 0.66], [-0.86, 0], [-0.76, -0.66]]), () => h.disc(patch, -0.42, -0.5, 0.52, 0.6, 0.4));
      h.blob(pink, [[0.24, 0.22], [0.92, 0.12], [1.18, 0.5], [0.94, 0.94], [0.36, 1.0], [0.06, 0.64]]);
      for (const x of [0.48, 0.88]) h.disc(deep(look, pink, 0.5), x, 0.44, 0.075, 0.1);
      h.curve(look.ink, 0.08, [[0.42, 0.76], [0.7, 0.84], [0.94, 0.72]]);
      h.disc(look.pale, 0, -0.22, 0.15, 0.18);
      h.disc(look.ink, 0.03, -0.2, 0.1, 0.13);
      h.disc(look.ink, 0.56, -0.24, 0.09, 0.13);
      h.curve(look.ink, 0.06, [[-0.14, -0.42], [0.02, -0.5], [0.18, -0.42]]);
    }, 0.06);
    for (const [draw, x, y] of [[0, -1.1, -2.76], [1, 1.56, -2.2]] as const) {
      pen.limb(who.top, draw ? [[1.0, -0.98], [1.78, -0.92], [1.62, -1.72]] : [[-0.95, -1.12], [-1.72, -1.5], [-1.3, -2.36]], [0.35, 0.31, 0.25]);
      pen.box(patch, x - 0.25, y - 0.34, 0.5, 0.62, 0.16);
      pen.line(lerpColor(patch, look.pale, 0.5), 0.045, [x, y - 0.32], [x, y - 0.02]);
    }
  },
  (pen, { top, hat, trim }) => { // A robot
    const { look } = pen;
    const steel = lerpColor(look.pale, look.ink, 0.24);
    const dark = lerpColor(look.pale, look.ink, 0.5);
    pen.limb(dark, [[0.05, -1.5], [0.1, -2]], [0.18, 0.18]);
    pen.box(steel, -1.15, -1.66, 2.36, 1.8, 0.2);
    pen.box(top, -0.62, -1.3, 1.3, 0.86, 0.1);
    for (const [i, color] of [hat, trim, look.ink].entries()) pen.ball(color, -0.3 + i * 0.34, -0.86, 0.12, 0.12, 0, 0.05);
    pen.at(HEAD[0], HEAD[1], 1, (h) => {
      h.line(dark, 0.09, [0, -0.86], [0, -1.24]);
      h.ball(hat, 0, -1.34, 0.17);
      h.box(dark, -1.12, -0.26, 0.3, 0.6, 0.08);
      h.box(steel, -0.92, -0.86, 1.84, 1.66, 0.26);
      h.box(lerpColor(look.ink, top, 0.2), -0.62, -0.5, 1.42, 0.62, 0.24);
      for (const x of [-0.18, 0.44]) h.disc(light(look, trim, 0.35), x, -0.19, 0.16, 0.17);
      h.box(look.pale, -0.26, 0.34, 0.92, 0.26, 0.06);
      for (const x of [-0.04, 0.2, 0.44]) h.line(look.ink, 0.045, [x, 0.36], [x, 0.58]);
    }, 0.1);
    for (const [path, x, y, turn] of [[[[-0.95, -1.12], [-1.72, -1.5], [-1.34, -2.34]], -1.18, -2.62, 0.4], [[[1.05, -0.98], [1.8, -0.92], [1.64, -1.74]], 1.58, -2.04, 0.1]] as const) {
      pen.limb(dark, path as readonly Dot[], [0.2, 0.19, 0.18]);
      pen.ball(steel, path[1][0], path[1][1], 0.27);
      pen.at(x, y, 1, (h) => {
        h.arc(look.ink, 0.27, 0, -0.18, 0.24, -0.9, Math.PI + 0.9);
        h.arc(steel, 0.16, 0, -0.18, 0.24, -0.86, Math.PI + 0.86);
      }, turn);
    }
  },
  human(0, { beard: 1, hat(pen, { trim }) { // A cook
    const white = lerpColor(pen.look.pale, trim, 0.05);
    plump(pen, white, [[-0.72, -1.42, 0.46], [0.6, -1.42, 0.46], [-0.06, -1.68, 0.54]]);
    pen.box(white, -0.86, -1.34, 1.66, 0.8, 0.1);
    pen.flat(white, -0.8, -1.46, 1.54, 0.3);
    for (const x of [-0.4, 0, 0.4]) pen.line(lerpColor(white, pen.look.ink, 0.25), 0.05, [x, -1.2], [x, -0.8]);
  }, chest(pen, { trim }) {
    pen.poly(trim, [[-0.36, -1.76], [0.62, -1.76], [0.14, -1.2]]);
    for (const [x, y] of [[-0.24, -0.9], [0.5, -0.9], [-0.24, -0.4], [0.5, -0.4]]) pen.ball(trim, x, y, 0.09, 0.09, 0, 0.04);
  } }),
  (pen, who) => human(1, { specs: true, hair: pen.look.single ? lerpColor(pen.look.pale, pen.look.ink, 0.3) : lerpColor(pen.look.pale, pen.look.ink, 0.22), chest(p, { trim }) { // A grandmother with a shawl
    p.form(trim, (c) => {
      c.moveTo(-1.5, -0.7);
      c.quadraticCurveTo(-0.9, -1.9, 0.1, -1.72);
      c.quadraticCurveTo(1.0, -1.86, 1.52, -0.7);
      c.lineTo(0.16, -0.24);
      c.closePath();
    });
    for (let i = 0; i < 9; i++) p.disc(light(p.look, trim, 0.5), -1.16 + i * 0.3, -0.68 + (i < 5 ? i : 8 - i) * 0.08, 0.075);
  } })(pen, who),
  human(3, { size: 1.12, chest(pen, { trim }) { // A girl with bunches
    for (let i = 0; i < 12; i++) pen.disc(trim, -0.9 + (i % 4) * 0.62 + (Math.floor(i / 4) % 2) * 0.3, -1.3 + Math.floor(i / 4) * 0.5, 0.1);
  } }),
  human(5, { hat(pen, { hat, trim }) { // A queen
    pen.poly(hat, [[-0.82, -0.62], [-1.0, -1.48], [-0.5, -1.12], [-0.08, -1.7], [0.36, -1.12], [0.84, -1.48], [0.72, -0.62]]);
    for (const [x, y] of [[-1.0, -1.5], [-0.08, -1.72], [0.84, -1.5]] as const) pen.ball(trim, x, y, 0.13, 0.13, 0, 0.07);
  }, chest(pen) {
    const fur = pen.look.pale;
    pen.form(fur, (c) => {
      c.moveTo(-1.36, -0.9);
      c.quadraticCurveTo(-0.7, -2.0, 0.1, -1.72);
      c.quadraticCurveTo(0.9, -1.96, 1.42, -0.9);
      c.quadraticCurveTo(0.8, -0.8, 0.1, -1.1);
      c.quadraticCurveTo(-0.7, -0.76, -1.36, -0.9);
    });
    for (const [x, y] of [[-0.8, -1.16], [-0.3, -1.42], [0.4, -1.42], [0.9, -1.16]]) pen.disc(pen.look.ink, x, y, 0.05, 0.1);
  } }),
  (pen, who) => { // A dog in a jersey
    const { look } = pen;
    const fur = distinct(who.top, [who.hair, ...look.hairs.slice(1)], 80);
    const muzzle = light(look, fur, 0.55);
    body(pen, who.top);
    pen.curve(who.trim, 0.24, [[-1.3, -0.5], [0, -0.38], [1.36, -0.5]]);
    pen.at(HEAD[0] - 0.08, HEAD[1], 1.02, (h) => {
      h.ball(fur, 0, 0, 0.94, 0.9);
      h.blob(muzzle, [[0.14, -0.04], [0.8, -0.14], [1.28, 0.16], [1.16, 0.62], [0.5, 0.78], [0.06, 0.5]]);
      h.ball(look.ink, 1.12, 0.06, 0.2, 0.16, 0.2, 0);
      h.curve(look.ink, 0.08, [[0.46, 0.5], [0.8, 0.54], [1.08, 0.38]]);
      h.disc(look.ink, 0.36, -0.28, 0.1, 0.14);
      h.blob(deep(look, fur, 0.35), [[-0.5, -0.84], [0.0, -0.6], [-0.14, 0.2], [-0.5, 0.72], [-0.92, 0.5], [-0.94, -0.34]]);
    }, 0.06);
    pen.limb(who.top, [[1.0, -0.98], [1.78, -0.92], [1.62, -1.72]], [0.35, 0.31, 0.25]);
    pen.ball(fur, 1.56, -2.16, 0.3, 0.36);
    for (const x of [1.46, 1.64]) pen.line(deep(look, fur, 0.5), 0.045, [x, -2.46], [x, -2.24]);
    pen.limb(who.top, [[-0.95, -1.12], [-1.72, -1.5], [-1.4, -2.2]], [0.36, 0.31, 0.25]);
    pen.ball(fur, -1.2, -2.54, 0.3, 0.36, 0.3);
  },
  (pen, who) => { // Somebody from space
    const { look } = pen;
    const suit = lerpColor(look.pale, look.ink, 0.1);
    body(pen, suit, 1.06);
    pen.box(who.top, -0.42, -1.12, 1.1, 0.62, 0.1);
    for (const [i, color] of [who.hat, who.trim, look.ink].entries()) pen.disc(color, -0.16 + i * 0.3, -0.82, 0.09);
    pen.at(HEAD[0], HEAD[1] - 0.06, 1.0, (h) => {
      h.ball(suit, -0.06, 0, 1.3, 1.24);
      h.ball(light(look, near(look, 205, 0.7), 0.3), 0.14, 0, 1.0, 0.98);
      h.at(0.14, 0.12, 0.76, (f) => drawHead(f, { skin: who.skin, hair: who.hair, style: 7, beard: 0, specs: false }, 0.85, false, who.mood));
      h.stroke(withAlpha(look.pale, 0.85), 0.11, (c) => c.arc(0.14, 0, 0.84, Math.PI * 1.1, Math.PI * 1.42));
    });
    listening(pen, suit, suit);
    whispering(pen, suit, suit);
  },
  human(4, { chest(pen, { trim }) { // A gardener in a bib
    pen.box(trim, -0.6, -1.16, 1.5, 1.4, 0.1);
    for (const x of [-0.46, 0.76]) pen.line(trim, 0.2, [x, -1.1], [x * 0.9, -1.66]);
    pen.arc(deep(pen.look, trim, 0.4), 0.06, 0.15, -0.8, 0.3, 0, Math.PI);
  }, hat(pen, { hat, trim }) {
    pen.form(hat, (c) => {
      c.moveTo(-0.7, -0.68);
      c.bezierCurveTo(-0.7, -1.6, 0.6, -1.6, 0.66, -0.68);
      c.closePath();
    });
    pen.blob(hat, [[-1.6, -0.5], [-0.8, -0.8], [0, -0.86], [0.8, -0.82], [1.6, -0.6], [0.8, -0.56], [0, -0.58], [-0.8, -0.5]]);
    pen.curve(trim, 0.16, [[-0.68, -0.9], [0, -1.0], [0.64, -0.92]]);
  } }),
  (pen, who) => { // A goose
    const { look } = pen;
    const white = lerpColor(look.pale, look.ink, 0.04);
    const bill = look.single ? lerpColor(look.ink, look.pale, 0.45) : near(look, 30, 0.56);
    pen.limb(white, [[0, -0.6], [-0.1, -1.6], [0.1, -2.5]], [0.7, 0.44, 0.4]);
    pen.form(white, (c) => traceSmooth(c, [[-1.4, 0.2], [-1.3, -0.8], [-0.4, -1.3], [0.7, -1.1], [1.2, -0.4], [1.2, 0.2]]));
    pen.box(who.trim, -0.5, -1.72, 0.92, 0.3, 0.14);
    pen.poly(who.trim, [[0.2, -1.5], [0.72, -1.1], [0.36, -0.94], [0.06, -1.44]]);
    pen.poly(bill, [[0.7, -3.16], [1.5, -2.84], [0.72, -2.62]]);
    pen.line(deep(look, bill, 0.5), 0.05, [0.74, -2.86], [1.3, -2.84]);
    pen.ball(white, 0.24, -2.9, 0.66, 0.6);
    pen.disc(look.ink, 0.46, -3.0, 0.09, 0.12);
    // Wings can do it too
    pen.blob(white, [[0.7, -0.9], [1.5, -0.86], [1.86, -1.7], [1.7, -2.5], [1.46, -2.1], [1.3, -1.6], [0.6, -1.3]]);
    pen.blob(white, [[-0.9, -0.9], [-1.6, -1.2], [-1.6, -2.1], [-0.92, -2.96], [-0.86, -2.2], [-0.8, -1.4]]);
    for (const [x, y] of [[1.6, -1.96], [1.52, -1.5]] as const) pen.line(lerpColor(white, look.ink, 0.35), 0.045, [x - 0.12, y], [x + 0.14, y - 0.3]);
  },
  human(2, { chest(pen, { trim }) { // A pilot with a scarf
    pen.blob(trim, [[-0.66, -1.9], [0.1, -1.66], [0.86, -1.86], [0.8, -1.42], [0.1, -1.24], [-0.6, -1.44]]);
    pen.blob(trim, [[-0.36, -1.5], [0.02, -1.4], [-0.1, -0.5], [-0.52, -0.56]]);
  }, hat(pen, { hat }) {
    pen.form(hat, (c) => {
      c.moveTo(-1.04, 0.3);
      c.bezierCurveTo(-1.26, -1.42, 0.8, -1.5, 0.94, -0.5);
      c.quadraticCurveTo(0.3, -0.66, -0.3, -0.36);
      c.quadraticCurveTo(-0.46, 0, -0.5, 0.66);
      c.quadraticCurveTo(-0.9, 0.76, -1.04, 0.3);
    });
    for (const x of [-0.06, 0.56]) pen.form(light(pen.look, near(pen.look, 205, 0.7), 0.3), (c) => c.ellipse(x, -0.82, 0.3, 0.24, 0, 0, TAU), 0.11, pen.look.ink);
  } }),
  (pen, who) => { // A frog on tiptoe
    const { look } = pen;
    const green = distinct(who.top, [look.single ? look.brights[0] : near(look, 120, 0.5), look.brights[0], look.pale], 70);
    const belly = light(look, green, 0.5);
    body(pen, who.top, 0.92);
    pen.poly(look.pale, [[0.1, -1.4], [-0.5, -1.66], [-0.5, -1.12]]);
    pen.poly(look.pale, [[0.1, -1.4], [0.7, -1.66], [0.7, -1.12]]);
    pen.ball(who.trim, 0.1, -1.4, 0.14);
    pen.at(HEAD[0], HEAD[1] + 0.2, 1.1, (h) => {
      for (const x of [-0.44, 0.44]) h.ball(green, x, -0.66, 0.36);
      h.blob(green, [[0, -0.7], [0.8, -0.52], [1.1, 0.06], [0.74, 0.62], [0, 0.76], [-0.74, 0.62], [-1.1, 0.06], [-0.8, -0.52]]);
      h.disc(belly, 0.1, 0.5, 0.56, 0.2);
      for (const x of [-0.38, 0.5]) {
        h.disc(look.pale, x, -0.68, 0.22, 0.23);
        h.disc(look.ink, x + 0.05, -0.68, 0.15, 0.08);
      }
      h.curve(deep(look, green, 0.7), 0.08, [[-0.72, 0.12], [0.14, 0.32], [0.94, 0.06]]);
    }, 0.08);
    pen.limb(who.top, [[-0.95, -1.12], [-1.72, -1.5], [-1.36, -2.2]], [0.32, 0.27, 0.22]);
    pen.limb(who.top, [[0.95, -0.98], [1.72, -0.92], [1.6, -1.66]], [0.32, 0.27, 0.22]);
    for (const [x, y, turn] of [[-1.16, -2.4, 0.3], [1.56, -1.9, 0.1]] as const) pen.at(x, y, 1, (h) => {
      for (const a of [-0.5, 0, 0.5]) {
        h.limb(green, [[0, 0.1], polar(0.44, a - Math.PI / 2)], [0.12, 0.08]);
        h.ball(green, ...polar(0.48, a - Math.PI / 2), 0.13);
      }
      h.ball(green, 0, 0.1, 0.22);
    }, turn);
  },
];

const BUBBLES: readonly ((c: Ctx) => void)[] = [
  (c) => c.ellipse(0, 0, 1.12, 0.96, 0, 0, TAU),
  (c) => c.roundRect(-1.08, -0.9, 2.16, 1.8, 0.42),
  (c) => {
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * TAU;
      c.arc(Math.cos(a) * 0.86, Math.sin(a) * 0.7, 0.33, a - 1.15, a + 1.15);
    }
    c.closePath();
  },
  (c) => traceSmooth(c, [[-1.1, -0.1], [-0.8, -0.82], [0.1, -0.94], [0.96, -0.72], [1.12, 0.08], [0.78, 0.82], [-0.1, 0.92], [-0.9, 0.7]]),
];

// scheme-mode: semantic
export const whisperChainMixups: PatternGenerator = {
  name: 'whisper-chain-mixups',
  displayName: 'Whisper Chain Mix-ups',
  description: 'A message goes from ear to ear and changes on the way: a fish becomes a fish with a hat, then a boat, then a birthday cake. Children, a judge, a cow and a robot pass it on, and all of them are very sure of what they have heard.',
  paramDefs,

  generate(ctx, options) {
    const { width: fullWidth, height: fullHeight, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const place = forkPlaces(rand);
    const [firstRumour, firstTeller, stepRoll, firstColor, turnRoll] = rolls(rand, 5);
    const bubbleSize = getParam(options, paramDefs, 'bubbleSize');
    const mixUp = getParam(options, paramDefs, 'mixUp');
    const chain = getParam(options, paramDefs, 'chain');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const { width, height } = enterVisibleFrame(ctx, options);
    const tall = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.49, 92);
    const rows = Math.max(1, Math.round(height / tall));
    const s = tall / 9.1;
    // What the edges cut off is bench at the top and at the bottom, never the heads
    const spare = height - rows * tall;
    const lift = spare > 0 ? Math.min(spare * 0.3, s * 1.2) : spare * 0.35;
    const colors = look.single ? [look.brights[0]] : brights;
    const colorAt = (index: number) => colors[wrap(index + Math.floor(firstColor * 7), colors.length)];
    const margin = Math.max(fullWidth, fullHeight);
    const wallOf = (row: number) => (look.single ? lerpColor(bg, look.brights[0], row % 2 ? 0.22 : 0.12) : lerpColor(bg, colorAt(row * 2 + 1), night ? 0.2 : 0.3));

    // Length of the chain, and how far the message may wander
    const perRow = Math.max(2, Math.round((width - s * 1.2) / (s * mix(6.6, 4.1, chain))));
    const pitch = (width - s * 1.2) / perRow;
    const range = Math.round(mix(3, RUMOURS.length, mixUp));
    const start = Math.floor(firstRumour * RUMOURS.length);
    const rumourAt = (n: number) => {
      if (range >= RUMOURS.length) return wrap(start + n, RUMOURS.length);
      const t = wrap(n, range * 2 - 2);
      return wrap(start + (t < range ? t : range * 2 - 2 - t), RUMOURS.length);
    };
    const step = pick([3, 5, 9, 11], stepRoll);
    const hose = distinct(wallOf(0), [colorAt(4), pale, ink], 80);

    const first = lift > 0 ? -1 : 0;
    for (let row = first; lift + row * tall < height; row++) {
      const [top, floor] = [lift + row * tall, lift + (row + 1) * tall];
      const wall = wallOf(row);
      const seat = distinct(wall, [colorAt(row * 2 + 3), colorAt(row * 2 + 4), look.single ? brights[1] : ink], 80);
      const forward = wrap(row + (turnRoll < 0.5 ? 0 : 1), 2) === 0;
      ctx.fillStyle = wall;
      ctx.fillRect(-margin, row > first ? top : -margin, width + margin * 2, row > first ? tall : tall + margin);
      // Wallpaper stripes, as quiet as possible
      ctx.fillStyle = lerpColor(wall, night ? pale : ink, 0.035);
      const stripe = s * 1.1;
      for (let i = -Math.ceil(margin / stripe / 2); i * stripe * 2 < width + margin; i++) ctx.fillRect(i * stripe * 2, row > first ? top : -margin, stripe, row > first ? tall : tall + margin);
      const pen = new Pen(ctx, look, 1, 0.09);
      const bench = floor - s * 1.35;
      const spots = Array.from({ length: perRow }, (_, i) => {
        const col = forward ? i : perRow - 1 - i;
        const serial = row * perRow + i;
        return { x: s * 0.6 + (col + 0.5) * pitch, serial, own: rolls(place(row, col), 8) };
      });
      // The last one of a row whispers into a hose that leads to the row below
      const hoseX = forward ? width - s * 0.42 : s * 0.42;
      const inX = forward ? s * 0.42 : width - s * 0.42;
      const wayIn: Dot[] = [[inX, top - tall * 0.6], [inX, top + s * 2.4], [inX + (forward ? 1 : -1) * s * 0.06, bench - s * 3.4], [inX + (forward ? 1 : -1) * s * 0.75, bench - s * 2.9]];
      const wayOut: Dot[] = [[hoseX - (forward ? 1 : -1) * s * 0.52, bench - s * 2.55], [hoseX, bench - s * 1.9], [hoseX, floor], [hoseX, floor + tall * 0.6]];
      for (const way of [wayIn, wayOut]) {
        pen.curve(deep(look, hose, 0.65), s * 0.34, way);
        pen.curve(hose, s * 0.2, way);
      }
      for (const { x, serial, own } of spots) {
        const skin = distinct(wall, [pick(look.skins, own[0]), ...look.skins], 40);
        const shirts = [colorAt(serial + row), colorAt(serial + row + 1), ...colors, pale, ink].filter((color) => contrastRatio(color, wall) > 1.2);
        const shirt = distinct(skin, shirts.length > 0 ? shirts : [ink], 90);
        const trim = distinct(shirt, [colorAt(serial + 3), pale, ink], 90);
        const who: Person = {
          skin,
          hair: distinct(skin, [pick(look.hairs, own[1]), ...look.hairs, ink], 55),
          top: shirt,
          trim,
          hat: distinct(wall, [colorAt(serial + 2), colorAt(serial + 4), ...colors, pale], 80),
          mood: pick(['open', 'smile', 'open', 'calm', 'open'] as const, own[2]),
        };
        const teller = TELLERS[wrap(serial * step + Math.floor(firstTeller * TELLERS.length), TELLERS.length)];
        pen.at(x, bench + s * 0.1, s, (p) => teller(p, who), (own[3] - 0.5) * 0.06, !forward);
      }
      // A long bench back in front of everybody
      const planks = s * 1.45;
      ctx.fillStyle = seat;
      ctx.fillRect(-margin, bench, width + margin * 2, planks);
      ctx.fillStyle = deep(look, seat, 0.18);
      for (const y of [0.52, 0.98]) ctx.fillRect(-margin, bench + s * y, width + margin * 2, Math.max(1, s * 0.07));
      ctx.fillStyle = deep(look, seat, 0.55);
      ctx.fillRect(-margin, bench - s * 0.05, width + margin * 2, Math.max(1.2, s * 0.09));
      ctx.fillStyle = light(look, seat, 0.35);
      ctx.fillRect(-margin, bench + s * 0.05, width + margin * 2, Math.max(1, s * 0.1));
      // The whisper itself, and what it is about
      for (const [i, { x, serial, own }] of spots.entries()) pen.at(x, bench + s * 0.1, s, (p) => {
        const mirror = forward ? 1 : -1;
        if (i < perRow - 1) for (const k of [0, 1, 2]) p.arc(distinct(wall, [ink, pale], 90), 0.075, 1.62, -2.55, 0.42 + k * 0.23, -0.55, 0.4);
        const shape = BUBBLES[Math.floor(own[4] * BUBBLES.length)];
        const paint = colorAt(serial * 2 + 1);
        const inks: Inks = { a: distinct(pale, [paint, ...colors], 100), b: distinct(paint, [colorAt(serial * 2 + 2), colorAt(serial * 2 + 3), ...(look.single ? [brights[1], ink] : []), ink], 90), c: distinct(paint, [colorAt(serial * 2 + 4), colorAt(serial * 2 + 5), ...(look.single ? [brights[2]] : []), ink], 80), leaf: look.single ? brights[1] : near(look, 130, 0.42) };
        const size = Math.min(1.72, pitch / s / 2.42) * bubbleSize;
        const y = -4.55 - size * 0.96;
        const cx = Math.max(-0.4, Math.min(0.75, pitch / s / 6));
        const edge = night ? ink : deep(look, paint, 0.5);
        const tail = (c: Ctx) => {
          c.moveTo(cx - 0.4, y + size * 0.72);
          c.quadraticCurveTo(cx + 0.1, -4.4, 1.05, -3.86);
          c.quadraticCurveTo(cx + 0.5, -4.6, cx + 0.42, y + size * 0.7);
          c.closePath();
        };
        p.form(pale, tail, 0.12, edge);
        p.at(cx, y, size, (b) => b.form(pale, shape, 0.12 / size, edge));
        p.form(pale, tail, 0);
        // The picture never stands on its head and never runs backwards
        p.at(cx, y, size * 0.76, (b) => RUMOURS[rumourAt(serial)](b, inks), (own[5] - 0.5) * 0.12, mirror < 0);
      }, 0, !forward);
      // Funnels on the ends of the hose
      for (const [x, y, turn] of [[wayIn[3][0], wayIn[3][1], forward ? 0.35 : Math.PI - 0.35], [wayOut[0][0], wayOut[0][1], forward ? Math.PI + 0.55 : -0.55]] as const) pen.at(x, y, s, (p) => p.poly(hose, [[-0.16, -0.13], [0.42, -0.4], [0.42, 0.4], [-0.16, 0.13]]), turn);
    }
    ctx.restore();
  },
};
