import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bubbleSize', label: 'Bubble Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'foam', label: 'Foam', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'bathers', label: 'Bathers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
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

/** Corners of a star, or of a gear or a flower with few steps */
const starOf = (points: number, outer: number, inner: number, x = 0, y = 0, turn = -Math.PI / 2): Dot[] => Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? inner : outer, turn + (i / points) * Math.PI, x, y));

// ── People ─────────

type Mood = 'smile' | 'laugh' | 'sleep' | 'snore' | 'happy' | 'open' | 'calm' | 'sour' | 'wink' | 'puff';

interface Head {
  skin: string;
  hair: string;
  /** 0 short, 1 bun, 2 long, 3 plaits, 4 curls, 5 bob, 6 bald, 7 side parting, 8 topknot of curls */
  style: number;
  /** 0 none, 1 moustache, 2 full */
  beard: number;
  specs: boolean;
}

/** Hair behind, face, hair in front. The head has a radius of one, `face` turns it from -1 to 1. */
function drawHead(pen: Pen, { skin, hair, style, beard, specs }: Head, face: number, mood: Mood = 'smile', hat?: (pen: Pen) => void) {
  const { look } = pen;
  const way = face < 0 ? -1 : 1;
  const side = Math.abs(face) > 0.4;
  if (style === 1) pen.ball(hair, -face * 0.5, -1.18, 0.46, 0.42);
  if (style === 8) for (const [x, y, r] of [[-0.42, -1.2, 0.42], [0.42, -1.2, 0.42], [0, -1.42, 0.46]]) pen.ball(hair, x - face * 0.3, y, r);
  if (style === 3) for (const s of side ? [-way] : [-1, 1]) {
    pen.limb(hair, [[s * 0.8, 0], [s * 1.2, 0.5], [s * 1.16, 1.3]], [0.32, 0.28, 0.14]);
    pen.ball(look.pale, s * 1.17, 1.02, 0.2, 0.13, 0, 0.05);
  }
  if (style === 2) pen.blob(hair, [[0, -1.1], [1.06, -0.6], [1.18, 0.5], [1.08, 1.4], [0, 1.2], [-1.08, 1.4], [-1.18, 0.5], [-1.06, -0.6]]);
  if (style === 5) pen.blob(hair, [[0, -1.1], [1.08, -0.6], [1.22, 0.2], [1.02, 0.78], [-1.02, 0.78], [-1.22, 0.2], [-1.08, -0.6]]);
  if (style === 4) for (let i = 0; i < 11; i++) pen.ball(hair, ...polar(0.94, i * 0.4 + 2.72, -face * 0.06, -0.14), 0.38, 0.38, 0, pen.rim * 0.8);
  for (const s of [-1, 1]) if (!side || s !== way) pen.ball(skin, s * 0.96 - face * 0.16, 0.1, 0.17, 0.22);
  pen.blob(skin, [[0, -1], [0.78, -0.68], [0.96, 0.06], [0.68, 0.74], [0, 1.02], [-0.68, 0.74], [-0.96, 0.06], [-0.78, -0.68]]);
  const s = face * 0.32;
  if (style === 6) for (const k of [-1, 1]) pen.blob(hair, [[k * 0.86, -0.4], [k * 1.12, 0], [k * 1, 0.36], [k * 0.8, 0.1]]);
  else pen.form(hair, (c) => {
    c.moveTo(-1.02, 0.1);
    c.bezierCurveTo(-1.22, -1.4, 1.22, -1.4, 1.02, 0.1);
    if (style === 7) {
      c.quadraticCurveTo(0.94, -0.36, 0.72, -0.46);
      c.quadraticCurveTo(0, -0.3, -0.4 + s, -0.74);
      c.quadraticCurveTo(-0.86, -0.4, -1.02, 0.1);
    } else if (style === 5 || style === 3) {
      c.quadraticCurveTo(0.94, -0.34, 0.66 + s * 0.6, -0.4);
      c.quadraticCurveTo(s, -0.28, -0.66 + s * 0.6, -0.4);
      c.quadraticCurveTo(-0.94, -0.34, -1.02, 0.1);
    } else {
      c.quadraticCurveTo(0.9, -0.36, 0.42 + s, -0.52);
      c.quadraticCurveTo(-0.5 + s, -0.58, -0.8 + s * 0.6, -0.26);
      c.quadraticCurveTo(-0.94, -0.12, -1.02, 0.1);
    }
  });
  const line = distinct(skin, [look.ink, look.pale], 55);
  const blush = lerpColor(skin, look.single ? look.ink : near(look, 6, 0.5), 0.24);
  const [a, b] = [s - 0.35 * (face > 0 ? 1 : 1 - Math.abs(face) * 0.3), s + 0.35 * (face < 0 ? 1 : 1 - Math.abs(face) * 0.3)];
  for (const [i, x] of [a, b].entries()) {
    pen.disc(blush, x + (i ? 0.2 : -0.2) * (1 - Math.abs(face) * 0.5), 0.36, mood === 'puff' ? 0.24 : 0.17, mood === 'puff' ? 0.2 : 0.12);
    if (mood === 'sleep' || mood === 'snore') pen.arc(line, 0.09, x, -0.04, 0.15, 0.1 * Math.PI, 0.9 * Math.PI);
    else if (mood === 'laugh' || mood === 'happy' || (mood === 'wink' && i)) pen.arc(line, 0.09, x, 0.1, 0.15, 1.1 * Math.PI, 1.9 * Math.PI);
    else pen.disc(line, x, 0.02, 0.1, 0.13);
    if (specs) pen.form(withAlpha(near(look, 200, 0.75), 0.45), (c) => c.ellipse(x, 0.04, 0.26, 0.26, 0, 0, TAU), 0.09, line);
  }
  if (specs) pen.line(line, 0.08, [a + 0.24, 0.02], [b - 0.24, 0.02]);
  pen.disc(lerpColor(skin, look.ink, 0.2), s * 1.35, 0.22, 0.1, 0.075);
  const y = beard ? 0.7 : 0.56;
  if (beard === 2) {
    pen.blob(hair, [[-0.96, 0.16], [-0.66, 0.5], [s, 0.36], [0.66, 0.5], [0.96, 0.16], [0.84, 0.94], [s, 1.4], [-0.84, 0.94]]);
    pen.disc(skin, s, 0.68, 0.3, 0.17);
  }
  if (beard === 1) for (const k of [-1, 1]) pen.limb(hair, [[s + k * 0.05, 0.4], [s + k * 0.34, 0.46], [s + k * 0.6, 0.26]], [0.12, 0.12, 0.04], 0.05);
  if (mood === 'open' || mood === 'snore') pen.disc(line, s, y + 0.02, 0.14, 0.16);
  else if (mood === 'laugh') pen.form(line, (c) => {
    c.moveTo(s - 0.28, y - 0.1);
    c.quadraticCurveTo(s, y - 0.02, s + 0.28, y - 0.1);
    c.quadraticCurveTo(s, y + 0.42, s - 0.28, y - 0.1);
  }, 0);
  else if (mood === 'sour') pen.arc(line, 0.09, s, y + 0.2, 0.2, 1.2 * Math.PI, 1.8 * Math.PI);
  else if (mood === 'calm' || mood === 'puff') pen.line(line, 0.09, [s - 0.14, y], [s + 0.14, y]);
  else if (mood === 'sleep') pen.arc(line, 0.08, s, y - 0.12, 0.16, 0.2 * Math.PI, 0.8 * Math.PI);
  else pen.arc(line, 0.09, s, y - 0.2, 0.26, 0.16 * Math.PI, 0.84 * Math.PI);
  hat?.(pen);
}

const bathCap = (color: string, trim: string) => (pen: Pen) => {
  const dome: Trace = (c) => {
    c.moveTo(-1.08, -0.2);
    c.bezierCurveTo(-1.3, -1.6, 1.3, -1.6, 1.08, -0.2);
    c.quadraticCurveTo(0, -0.62, -1.08, -0.2);
  };
  pen.form(color, dome);
  pen.clip(dome, () => {
    for (const [x, y] of [[-0.62, -0.72], [-0.2, -1.02], [0.24, -0.7], [0.62, -0.98], [-0.86, -0.4], [0.84, -0.46]]) pen.disc(trim, x, y, 0.13);
  });
  for (let i = 0; i < 7; i++) pen.ball(trim, mix(-1.02, 1.02, i / 6), -0.22 - 0.24 * Math.sin((i / 6) * Math.PI), 0.17, 0.14, 0, pen.rim * 0.8);
};
const towelTurban = (color: string, trim: string) => (pen: Pen) => {
  pen.blob(color, [[-1.1, -0.3], [-1.24, -0.94], [-0.66, -1.6], [0.2, -1.86], [0.96, -1.5], [1.2, -0.86], [1.06, -0.28], [0.1, -0.6]]);
  pen.curve(trim, 0.09, [[-0.98, -0.44], [-0.2, -0.98], [0.5, -1.72]]);
  pen.curve(trim, 0.09, [[1, -0.42], [0.44, -0.8], [-0.24, -0.98]]);
  pen.curve(deep(pen.look, color, 0.3), 0.05, [[-1.04, -0.9], [-0.5, -1.2], [0.06, -1.74]]);
};
const strawHat = (color: string, band: string) => (pen: Pen) => {
  pen.ball(color, 0, -0.55, 1.72, 0.36);
  pen.form(color, (c) => {
    c.moveTo(-0.86, -0.6);
    c.bezierCurveTo(-0.84, -1.6, 0.8, -1.6, 0.86, -0.6);
    c.quadraticCurveTo(0, -0.42, -0.86, -0.6);
  });
  pen.stroke(band, 0.17, (c) => {
    c.moveTo(-0.84, -0.7);
    c.quadraticCurveTo(0, -0.52, 0.84, -0.7);
  });
};
const headScarf = (color: string, trim: string) => (pen: Pen) => {
  pen.blob(color, [[-0.9, -0.2], [-1.56, -0.06], [-1.5, 0.3], [-1.12, 0.1], [-1.24, 0.66], [-0.92, 0.6]]);
  pen.form(color, (c) => {
    c.moveTo(1.06, 0.1);
    c.bezierCurveTo(1.26, -1.46, -1.26, -1.46, -1.06, 0.1);
    c.quadraticCurveTo(-0.8, -0.56, 0, -0.6);
    c.quadraticCurveTo(0.8, -0.56, 1.06, 0.1);
  });
  for (const [x, y] of [[-0.6, -0.76], [0, -0.92], [0.6, -0.76], [-0.92, -0.34], [0.92, -0.34]]) pen.disc(trim, x, y, 0.1);
};
interface Wear extends Head {
  top: string;
  low: string;
  trim: string;
  shoe: string;
  /** A colour for hats and things, easy to tell from the hair */
  extra: string;
  /** 0 plain, 1 stripes, 2 dots, 3 a band, 4 diamonds, 5 an apron in the trim colour */
  cloth: number;
  legs: 'trousers' | 'shorts' | 'skirt';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
}

/** Clothes for one person. They stand out from the skin and from what lies behind. */
function wearOf(look: Look, rand: Rand, behind: string, colors: readonly string[] = look.brights): Wear {
  const { ink, pale } = look;
  const own = rolls(rand, 15);
  const skin = pick(look.skins, own[0]);
  const clear = (color: string) => contrastRatio(color, behind) >= 1.3;
  const shown = [...colors.slice(Math.floor(own[1] * colors.length)), ...colors, pale, ink].filter(clear);
  const pool = shown.length > 0 ? shown : [clear(pale) ? pale : ink];
  const top = distinct(skin, [...pool, pale, ink], 85);
  const low = distinct(top, [...pool.slice(Math.floor(own[2] * 3)), clear(ink) ? lerpColor(ink, pale, 0.12) : pale, pale, ink], 85);
  const hair = distinct(skin, [own[3] < 0.12 ? lerpColor(ink, pale, 0.72) : pick(look.hairs, own[4]), ...look.hairs, ink], 60);
  return {
    skin,
    hair,
    top,
    low,
    trim: distinct(top, [pick(colors, own[5]), pale, ink], 85),
    shoe: distinct(behind, [distinct(low, [ink, pick(colors, own[6]), pale], 60), ink, pale], 60),
    extra: distinct(hair, [pick(colors, own[7]), ...colors, pale], 85),
    style: Math.floor(own[8] * 9),
    beard: own[13] < 0.12 ? 1 : own[13] < 0.24 ? 2 : 0,
    specs: own[14] < 0.16,
    cloth: Math.floor(own[9] * 5),
    legs: own[10] < 0.3 ? 'skirt' : own[10] < 0.45 ? 'shorts' : 'trousers',
    sleeve: own[11] < 0.4 ? 0.45 : 0.95,
    build: 0.9 + own[12] ** 2 * 0.45,
    child: false,
  };
}

/** A palm, with fingers when it is large enough to show them */
function drawHand(pen: Pen, skin: string, [x, y]: Dot, turn: number, side: number, r = 0.031) {
  if (pen.pixel * r < 6) {
    pen.ball(skin, x, y, r);
    return;
  }
  pen.at(x, y, r, (p) => {
    for (const k of [-0.6, -0.2, 0.2, 0.6]) p.limb(skin, [[0.3, k * 0.9], [1.35 - Math.abs(k) * 0.3, k * 1.15]], [0.28, 0.24]);
    p.limb(skin, [[0, side * 0.5], [0.55, side * 1.25]], [0.3, 0.24]);
    p.disc(skin, 0.1, 0, 0.92, 0.88);
    p.arc(deep(pen.look, skin, 0.72), 0.12, 0.1, 0, 0.92, Math.PI * 0.62, Math.PI * 1.38);
  }, turn, false, 0.16);
}

// ── Foam ─────────

interface Bubble {
  x: number;
  y: number;
  r: number;
  /** Large ones hold a scene and have a number. */
  serial: number | null;
  tint: number;
}

/**
 * The room that a bubble has between its neighbours, as in real foam: straight walls where
 * two of them press together. `film` is the free space on this side of a wall.
 */
function cellOf(own: Bubble, others: readonly Bubble[], film: number): Dot[] {
  let cell = ringOf(18, (t) => polar(own.r * 1.16 - film, t * TAU, own.x, own.y));
  for (const other of others) {
    if (other === own) continue;
    const [dx, dy] = [other.x - own.x, other.y - own.y];
    const far = Math.hypot(dx, dy);
    if (far > (own.r + other.r) * 1.2 || far < 1e-6) continue;
    const wall = (far * far + own.r * own.r - other.r * other.r) / (2 * far) - film;
    const depth = ([x, y]: Dot) => ((x - own.x) * dx + (y - own.y) * dy) / far - wall;
    const next: Dot[] = [];
    for (const [i, a] of cell.entries()) {
      const b = cell[(i + 1) % cell.length];
      const [da, db] = [depth(a), depth(b)];
      if (da <= 0) next.push(a);
      if (da > 0 !== db > 0) next.push(between(a, b, da / (da - db)));
    }
    cell = next;
    if (cell.length < 3) return [];
  }
  return cell;
}
/** Walls with round corners */
const traceCell = (cell: readonly Dot[], round: number): Trace => (c) => {
  for (const [i, corner] of cell.entries()) {
    const [before, after] = [cell[(i + cell.length - 1) % cell.length], cell[(i + 1) % cell.length]];
    const start = (to: Dot) => between(corner, to, Math.min(0.5, round / Math.max(1e-6, Math.hypot(to[0] - corner[0], to[1] - corner[1]))));
    c.lineTo(...start(before));
    c.quadraticCurveTo(...corner, ...start(after));
  }
  c.closePath();
};

// ── Bathers ─────────

interface Bath {
  foam: string;
  edge: string;
  water: string;
  yellow: string;
  red: string;
  wood: string;
  dark: string;
  green: string;
  grey: string;
  pink: string;
  blue: string;
  white: string;
  line: string;
  wear: (child?: boolean) => Wear;
}

/** A heap of foam with its top at y */
function heap(pen: Pen, b: Bath, y: number, seed: number, from = -0.8, to = 0.8) {
  const n = 11;
  const balls = Array.from({ length: n }, (_, i) => {
    const wave = Math.sin(i * 2.4 + seed * 9);
    return [mix(from, to, i / (n - 1)), y + 0.07 + wave * 0.028, 0.1 + 0.035 * Math.sin(i * 4.1 + seed * 5)] as const;
  });
  for (const [x, by, r] of balls) pen.ball(b.foam, x, by, r, r, 0, 0.024, b.edge);
  pen.form(b.foam, (c) => {
    for (const [x, by, r] of balls) {
      c.moveTo(x + r, by);
      c.arc(x, by, r, 0, TAU);
    }
    c.rect(from, y + 0.08, to - from, 0.9);
  }, 0);
  for (let i = 0; i < 16; i++) {
    const [x, by] = [from + ((i * 0.618 + seed) % 1) * (to - from), y + 0.1 + ((i * 0.37 + seed * 3) % 1) * 0.4];
    pen.stroke(b.edge, 0.013, (c) => c.arc(x, by, 0.025 + (i % 4) * 0.013, 2.6, 5.6));
  }
}

/** Head and neck. All the rest is under the foam. */
const bather = (pen: Pen, wear: Wear, x: number, y: number, size: number, face: number, mood: Mood, hat?: (pen: Pen) => void, nod = 0) => pen.at(x, y, size, (p) => {
  p.limb(wear.skin, [[0, 0.5], [0, 2.4]], [0.46, 0.62]);
  drawHead(p, wear, face, mood, hat);
}, nod, false, 0.1);

/** An arm that comes out of the foam */
function armUp(pen: Pen, wear: Wear, from: Dot, to: Dot, held?: (pen: Pen) => void, bend = 0.06) {
  const middle: Dot = [(from[0] + to[0]) / 2 + bend, (from[1] + to[1]) / 2 + 0.03];
  pen.limb(wear.skin, [from, middle, to], [0.05, 0.043, 0.034]);
  if (held) pen.at(to[0], to[1], 1, held);
  drawHand(pen, wear.skin, to, Math.atan2(to[1] - middle[1], to[0] - middle[0]), bend > 0 ? 1 : -1, 0.052);
}

const foamHat = (b: Bath) => (pen: Pen) => {
  for (const [x, y, r] of [[-0.66, -0.7, 0.42], [0.66, -0.7, 0.42], [0, -0.86, 0.5], [-0.36, -1.24, 0.42], [0.36, -1.24, 0.4], [0.02, -1.62, 0.36]]) pen.ball(b.foam, x, y, r, r, 0, 0.1, b.edge);
};
const duck = (pen: Pen, b: Bath, x: number, y: number, size: number, mirror = false) => pen.at(x, y, size, (p) => {
  p.form(b.yellow, (c) => {
    c.moveTo(-0.62, -0.42);
    c.bezierCurveTo(-0.66, 0.24, 0.5, 0.3, 0.5, -0.24);
    c.bezierCurveTo(0.2, -0.36, -0.2, -0.1, -0.62, -0.42);
  }, 0.1, b.line);
  p.ball(b.yellow, 0.24, -0.6, 0.34, 0.33, 0, 0.1, b.line);
  p.poly(b.red, [[0.52, -0.68], [0.88, -0.54], [0.52, -0.42]], 0.08, b.line);
  p.disc(b.line, 0.34, -0.68, 0.07);
}, 0, mirror);

type Scene = (pen: Pen, b: Bath, level: number) => void;
/** The foam starts at `level`. */
const SCENES: readonly Scene[] = [
  (p, b, y) => { // The violinist stays in tune
    const [a, second] = [b.wear(), b.wear(true)];
    bather(p, { ...second, beard: 0 }, 0.4, y - 0.1, 0.13, -0.4, 'happy', foamHat(b));
    bather(p, a, -0.14, y - 0.3, 0.19, 0.35, 'sleep', undefined, 0.24);
    p.at(0.06, y - 0.12, 0.42, (v) => {
      v.limb(b.dark, [[0.3, 0], [0.86, 0]], [0.04, 0.035], 0.05, b.line);
      v.ball(b.dark, 0.9, -0.03, 0.07, 0.07, 0, 0.04, b.line);
      v.blob(b.wood, [[-0.42, 0], [-0.32, -0.2], [-0.1, -0.12], [0.08, -0.17], [0.3, -0.12], [0.36, 0], [0.3, 0.12], [0.08, 0.17], [-0.1, 0.12], [-0.32, 0.2]], 0.05, b.line);
      for (const k of [-0.03, 0.03]) v.line(b.white, 0.018, [-0.26, k], [0.8, k]);
    }, 0.12);
    armUp(p, a, [0.32, y + 0.1], [0.36, y - 0.09]);
    armUp(p, a, [-0.34, y + 0.08], [-0.24, y - 0.16], (h) => {
      h.line(b.line, 0.036, [-0.1, 0.12], [0.44, -0.24]);
      h.line(b.wood, 0.02, [-0.1, 0.12], [0.44, -0.24]);
    }, -0.08);
  },
  (p, b, y) => { // Nobody told them about the hippo
    bather(p, { ...b.wear(), beard: 0 }, -0.44, y - 0.12, 0.14, 0.6, 'open', bathCap(b.red, b.white));
    p.at(0.14, y - 0.14, 0.34, (h) => {
      for (const s of [-1, 1]) {
        h.ball(b.grey, s * 0.52, -0.82, 0.2, 0.22, 0, 0.07, b.line);
        h.disc(b.pink, s * 0.52, -0.8, 0.1, 0.12);
      }
      h.blob(b.grey, [[0, -0.98], [0.56, -0.74], [0.62, -0.24], [0.96, 0.2], [0.86, 0.66], [0, 0.82], [-0.86, 0.66], [-0.96, 0.2], [-0.62, -0.24], [-0.56, -0.74]], 0.07, b.line);
      h.disc(lerpColor(b.grey, b.pink, 0.45), 0, 0.26, 0.74, 0.36);
      for (const s of [-1, 1]) {
        h.disc(b.line, s * 0.3, 0.06, 0.1, 0.075);
        h.arc(b.line, 0.07, s * 0.34, -0.42, 0.13, 1.1 * Math.PI, 1.9 * Math.PI);
        h.box(b.white, s * 0.34 - 0.09, 0.42, 0.18, 0.16, 0.04, 0.05, b.line);
      }
      h.arc(b.line, 0.06, 0, 0.1, 0.62, 0.2 * Math.PI, 0.8 * Math.PI);
    });
    duck(p, b, 0.14, y - 0.48, 0.17);
  },
  (p, b, y) => { // A beard of foam looks back
    const a = { ...b.wear(), beard: 0 };
    bather(p, a, -0.2, y - 0.37, 0.18, 0.2, 'happy', undefined, -0.06);
    for (const [x, dy, r] of [[-0.36, -0.24, 0.08], [-0.2, -0.17, 0.1], [-0.05, -0.23, 0.08], [0.04, -0.14, 0.12], [0.18, -0.25, 0.12], [0.32, -0.28, 0.13], [0.44, -0.18, 0.12], [0.24, -0.1, 0.14], [0.06, 0.02, 0.14], [-0.14, -0.02, 0.13], [0.42, 0.0, 0.13]]) p.ball(b.foam, x, y + dy, r, r, 0, 0.022, b.edge);
    p.disc(b.foam, 0.16, y - 0.1, 0.24, 0.11);
    p.at(0.46, y - 0.34, 0.13, (s) => {
      for (const k of [-1, 1]) s.ball(b.dark, k * 0.72, -0.2, 0.36, 0.17, k * 0.4, 0.1, b.line);
      s.blob(b.dark, [[0, -0.72], [0.5, -0.5], [0.42, 0.4], [0, 0.8], [-0.42, 0.4], [-0.5, -0.5]], 0.1, b.line);
      for (const [x, dy] of [[-0.36, -0.66], [0.36, -0.66], [0, -0.86]]) s.ball(b.foam, x, dy, 0.34, 0.3, 0, 0.1, b.edge);
      for (const k of [-1, 1]) {
        s.disc(b.white, k * 0.22, -0.1, 0.13);
        s.disc(b.line, k * 0.2, -0.08, 0.07);
      }
      s.arc(b.white, 0.08, 0, 0.3, 0.16, 0.2 * Math.PI, 0.8 * Math.PI);
    });
  },
  (p, b, y) => { // A rubber boot goes to sea
    bather(p, { ...b.wear(true), beard: 0 }, -0.36, y - 0.16, 0.16, 0.6, 'laugh');
    bather(p, b.wear(), 0.46, y - 0.12, 0.13, -0.6, 'smile', bathCap(b.blue, b.white));
    p.at(0.06, y + 0.04, 0.44, (s) => {
      s.limb(b.line, [[-0.2, -0.3], [-0.2, -0.96]], [0.022, 0.018], 0);
      s.poly(b.white, [[-0.17, -0.94], [0.26, -0.56], [-0.17, -0.5]], 0.05, b.line);
      s.form(b.green, (c) => {
        c.moveTo(-0.42, -0.52);
        c.lineTo(-0.04, -0.52);
        c.bezierCurveTo(-0.04, -0.2, 0.06, -0.24, 0.28, -0.2);
        c.bezierCurveTo(0.58, -0.14, 0.56, 0.1, 0.5, 0.14);
        c.lineTo(-0.42, 0.14);
        c.closePath();
      }, 0.05, b.line);
      s.box(b.yellow, -0.45, -0.57, 0.44, 0.1, 0.04, 0.05, b.line);
    });
    duck(p, b, 0.16, y - 0.1, 0.12);
  },
  (p, b, y) => { // A good book, far from the splashing
    const a = b.wear();
    bather(p, { ...a, specs: true }, -0.16, y - 0.34, 0.18, 0.2, 'calm', towelTurban(b.pink, b.white));
    p.poly(b.red, [[-0.36, y - 0.13], [-0.08, y - 0.08], [0.2, y - 0.13], [0.2, y + 0.18], [-0.36, y + 0.18]], 0.022, b.line);
    p.poly(b.white, [[-0.1, y - 0.045], [-0.06, y - 0.045], [-0.06, y + 0.2], [-0.1, y + 0.2]], 0);
    p.poly(b.yellow, starOf(5, 0.06, 0.028, 0.07, y + 0.01), 0);
    for (const [x, turn] of [[-0.37, 0], [0.21, Math.PI]] as const) drawHand(p, a.skin, [x, y + 0.03], turn, x < 0 ? 1 : -1, 0.05);
    // Knees
    for (const [x, r] of [[0.38, 0.1], [0.53, 0.09]]) p.limb(a.skin, [[x, y - 0.06], [x + 0.02, y + 0.3]], [r, r * 0.9]);
  },
  (p, b, y) => { // The octopus is the best at backs
    const a = b.wear();
    p.at(-0.2, y - 0.26, 0.24, (o) => {
      o.blob(b.pink, [[0, -0.98], [0.66, -0.7], [0.78, 0], [0.5, 0.7], [-0.5, 0.7], [-0.78, 0], [-0.66, -0.7]], 0.09, b.line);
      for (const s of [-1, 1]) {
        o.ball(b.white, s * 0.28, -0.08, 0.2, 0.22, 0, 0.06, b.line);
        o.disc(b.line, s * 0.28 + 0.06, -0.04, 0.1);
      }
      o.arc(b.line, 0.08, 0, 0.2, 0.2, 0.15 * Math.PI, 0.85 * Math.PI);
    });
    bather(p, a, 0.34, y - 0.18, 0.17, -0.2, 'laugh', foamHat(b));
    const arms: Dot[][] = [[[-0.36, y + 0.1], [-0.58, y - 0.1], [-0.5, y - 0.36]], [[-0.02, y + 0.08], [0.06, y - 0.2], [0.0, y - 0.44]], [[0.02, y + 0.12], [0.14, y - 0.06], [0.2, y - 0.02]]];
    for (const [i, arm] of arms.entries()) {
      p.limb(b.pink, arm, [0.055, 0.045, 0.028], 0.02, b.line);
      const [x, ty] = arm[2];
      if (i === 0) p.at(x, ty, 0.13, (t) => {
        t.box(b.wood, -0.7, -0.5, 1.4, 0.4, 0.15, 0.14, b.line);
        for (let k = 0; k < 6; k++) t.line(b.white, 0.12, [-0.55 + k * 0.22, -0.55], [-0.55 + k * 0.22, -0.92]);
      });
      if (i === 1) p.box(b.yellow, x - 0.08, ty - 0.09, 0.19, 0.12, 0.03, 0.02, b.line);
    }
  },
  (p, b, y) => { // Under water there is more to see
    const a = b.wear();
    bather(p, { ...a, specs: false, beard: 0 }, 0.02, y - 0.22, 0.2, 0.1, 'calm');
    p.box(b.red, -0.2, y - 0.31, 0.44, 0.17, 0.08, 0.022, b.line);
    p.box(lerpColor(b.water, b.white, 0.4), -0.16, y - 0.28, 0.36, 0.11, 0.05, 0);
    for (const x of [-0.05, 0.1]) p.disc(b.line, x, y - 0.22, 0.02);
    p.limb(b.yellow, [[0.06, y - 0.08], [0.26, y - 0.06], [0.3, y - 0.24], [0.3, y - 0.5]], [0.026, 0.026, 0.026, 0.026], 0.02, b.line);
    p.at(-0.42, y - 0.06, 0.19, (f) => { // It wonders as well
      f.poly(b.blue, [[-0.5, 0], [-0.95, -0.36], [-0.86, 0.3]], 0.1, b.line);
      f.ball(b.blue, 0, 0, 0.62, 0.42, 0, 0.1, b.line);
      f.disc(b.white, 0.28, -0.1, 0.14);
      f.disc(b.line, 0.32, -0.1, 0.07);
    }, -0.5);
  },
  (p, b, y) => { // Brushing takes a crocodile some time
    bather(p, b.wear(), -0.44, y - 0.18, 0.14, 0.5, 'happy', bathCap(b.yellow, b.white));
    p.at(0.12, y - 0.1, 0.5, (c0) => {
      c0.blob(b.green, [[-0.42, 0.3], [-0.42, -0.3], [-0.24, -0.5], [-0.02, -0.34], [0.5, -0.3], [0.8, -0.32], [0.86, -0.18], [0.5, -0.1], [0.0, -0.04], [0.1, 0.3]], 0.045, b.line);
      c0.blob(b.green, [[-0.2, 0.06], [0.2, 0.06], [0.76, 0.02], [0.78, 0.13], [0.3, 0.24], [-0.2, 0.3]], 0.045, b.line);
      for (let i = 0; i < 6; i++) {
        c0.poly(b.white, [[0.1 + i * 0.12, -0.11 - i * 0.012], [0.2 + i * 0.12, -0.12 - i * 0.012], [0.15 + i * 0.12, -0.02 - i * 0.01]], 0.018, b.line);
        c0.poly(b.white, [[0.06 + i * 0.12, 0.07 - i * 0.006], [0.16 + i * 0.12, 0.065 - i * 0.006], [0.11 + i * 0.12, -0.02]], 0.018, b.line);
      }
      c0.ball(b.white, -0.2, -0.42, 0.1, 0.1, 0, 0.035, b.line);
      c0.disc(b.line, -0.17, -0.42, 0.05);
      c0.disc(b.line, 0.74, -0.27, 0.025);
    });
    p.limb(b.red, [[0.12, y - 0.1], [0.44, y - 0.36], [0.56, y - 0.46]], [0.02, 0.02, 0.022], 0.02, b.line);
    p.at(0.18, y - 0.16, 1, (t) => t.box(b.white, -0.07, -0.05, 0.17, 0.08, 0.02, 0.018, b.line), -0.66);
  },
  (p, b, y) => { // Tea is served at the water line
    const [a, c0] = [b.wear(), b.wear()];
    bather(p, a, -0.34, y - 0.24, 0.17, 0.5, 'smile', strawHat(b.yellow, b.red));
    bather(p, c0, 0.38, y - 0.24, 0.16, -0.5, 'laugh', headScarf(b.blue, b.white));
    p.box(b.wood, -0.2, y + 0.0, 0.42, 0.06, 0.02, 0.02, b.line);
    p.at(0.0, y, 0.2, (t) => {
      t.stroke(b.line, 0.2, (c) => c.arc(-0.42, -0.4, 0.22, 1.6, 4.8));
      t.limb(b.red, [[0.3, -0.3], [0.56, -0.44], [0.66, -0.7]], [0.12, 0.09, 0.07], 0.09, b.line);
      t.ball(b.red, 0, -0.36, 0.44, 0.38, 0, 0.09, b.line);
      t.ball(b.red, 0, -0.8, 0.1, 0.1, 0, 0.08, b.line);
      for (const x of [-0.2, 0.02, 0.24]) t.disc(b.white, x, -0.34, 0.07);
    });
    armUp(p, c0, [0.5, y + 0.12], [0.52, y - 0.12], (h) => h.form(b.white, (c) => {
      c.moveTo(-0.07, -0.1);
      c.lineTo(0.07, -0.1);
      c.quadraticCurveTo(0.06, 0, 0, 0);
      c.quadraticCurveTo(-0.06, 0, -0.07, -0.1);
    }, 0.02, b.line));
  },
  (p, b, y) => { // Crowns of foam, and a splash
    const [a, c0, d] = [b.wear(true), b.wear(true), b.wear(true)];
    bather(p, { ...a, beard: 0 }, -0.38, y - 0.14, 0.14, 0.4, 'laugh', foamHat(b));
    bather(p, { ...c0, beard: 0 }, 0.02, y - 0.2, 0.15, 0, 'happy', foamHat(b));
    bather(p, { ...d, beard: 0 }, 0.4, y - 0.12, 0.13, -0.4, 'laugh');
    armUp(p, d, [0.54, y + 0.1], [0.56, y - 0.2], undefined, 0.02);
    for (const [x, dy, r] of [[-0.18, -0.42, 0.028], [0.24, -0.4, 0.034], [0.32, -0.5, 0.022], [-0.24, -0.52, 0.02]]) p.ball(b.water, x, y + dy, r, r * 1.3, 0, 0.012, b.line);
  },
  (p, b, y) => { // Asleep under the hat, one foot out
    const a = b.wear();
    p.limb(a.skin, [[0.36, y + 0.2], [0.4, y - 0.08], [0.4, y - 0.18]], [0.075, 0.06, 0.055]);
    p.blob(a.skin, [[0.34, y - 0.2], [0.33, y - 0.42], [0.41, y - 0.47], [0.49, y - 0.4], [0.47, y - 0.18]]);
    for (const [x, r] of [[0.35, 0.03], [0.4, 0.026], [0.445, 0.023], [0.48, 0.02]]) p.ball(a.skin, x, y - 0.47 + (x - 0.35) * 0.4, r, r);
    bather(p, a, -0.22, y - 0.2, 0.18, 0.1, 'snore', strawHat(b.yellow, b.blue), -0.18);
    p.ball(lerpColor(b.water, b.white, 0.5), 0.08, y - 0.2, 0.09, 0.09, 0, 0.016, b.line);
    p.arc(b.white, 0.018, 0.08, y - 0.2, 0.055, 3.3, 4.6);
  },
  (p, b, y) => { // A penguin finds the water too warm
    const a = b.wear();
    bather(p, a, 0.36, y - 0.2, 0.16, -0.5, 'puff', towelTurban(b.blue, b.white));
    p.at(-0.2, y - 0.14, 0.26, (n) => {
      n.blob(b.dark, [[0, -1.24], [0.5, -0.94], [0.56, -0.3], [0.8, 0.6], [-0.8, 0.6], [-0.56, -0.3], [-0.5, -0.94]], 0.08, b.line);
      n.blob(b.white, [[0, -0.76], [0.26, -0.92], [0.4, -0.62], [0.26, -0.3], [0.46, 0.7], [-0.46, 0.7], [-0.26, -0.3], [-0.4, -0.62], [-0.26, -0.92]], 0);
      for (const s of [-1, 1]) n.disc(b.line, s * 0.2, -0.66, 0.07);
      n.poly(b.yellow, [[-0.14, -0.54], [0.14, -0.54], [0, -0.32]], 0.05, b.line);
      n.limb(b.dark, [[0.5, 0.1], [0.92, -0.1], [1.02, -0.5]], [0.16, 0.14, 0.07], 0.07, b.line);
      n.limb(b.red, [[-0.52, -0.16], [0, -0.06], [0.52, -0.16]], [0.12, 0.13, 0.12], 0.06, b.line);
    });
  },
];

/** Bubbles without a bather still hold what the bath needs. */
const THINGS: readonly Scene[] = [
  (p, b, y) => duck(p, b, -0.04, y + 0.03, 0.42),
  (p, b, y) => { // A sponge
    p.at(0, y - 0.06, 1, (s) => {
      s.box(b.yellow, -0.27, -0.17, 0.54, 0.3, 0.07, 0.024, b.line);
      for (const [x, dy, r] of [[-0.17, -0.08, 0.034], [-0.03, 0.0, 0.04], [0.12, -0.09, 0.03], [0.19, 0.03, 0.026], [-0.15, 0.06, 0.022]]) s.disc(lerpColor(b.yellow, b.wood, 0.55), x, dy, r);
    }, -0.16);
  },
  (p, b, y) => { // A ship
    p.limb(b.wood, [[0, y], [0, y - 0.46]], [0.018, 0.015], 0.018, b.line);
    p.poly(b.white, [[0.03, y - 0.44], [0.27, y - 0.1], [0.03, y - 0.1]], 0.022, b.line);
    p.poly(b.pink, [[-0.03, y - 0.38], [-0.22, y - 0.1], [-0.03, y - 0.1]], 0.022, b.line);
    p.poly(b.red, [[-0.32, y - 0.05], [0.34, y - 0.05], [0.24, y + 0.14], [-0.22, y + 0.14]], 0.024, b.line);
  },
];

// scheme-mode: semantic — bg tints the wall of tiles, foregrounds for the bubbles, caps and things
export const bubbleBathCrowd: PatternGenerator = {
  name: 'bubble-bath-crowd',
  displayName: 'Bubble Bath Crowd',
  description:
    'A bath house has drowned in foam. Heads, hats and knees look out of large and tiny bubbles: a violinist plays on, a beard turns into a sheep, a rubber boot sails past and somebody finds a hippo in the tub.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const foam = getParam(options, paramDefs, 'foam');
    const bathers = getParam(options, paramDefs, 'bathers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.285 * getParam(options, paramDefs, 'bubbleSize'), 50);
    const [slideX, slideY, firstScene, sceneStep, firstTint, firstGap] = rolls(forkRand(rand), 6);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.44, 1.13];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];

    const line = lerpColor(ink, look.brights[0], 0.05);
    const tone = (hue: number, level: number, mono: number) => (single ? lerpColor(ink, pale, mono) : near(look, hue, level));
    const white = lerpColor(pale, tone(210, 0.9, 1), 0.06);
    const water = tone(200, 0.62, 0.62);
    const base: Omit<Bath, 'wear'> = {
      foam: white,
      edge: lerpColor(water, white, 0.25),
      water,
      yellow: tone(48, 0.82, 0.86),
      red: tone(6, 0.48, 0.36),
      wood: tone(28, 0.5, 0.46),
      dark: lerpColor(ink, pale, 0.16),
      green: tone(135, 0.5, 0.42),
      grey: lerpColor(lerpColor(ink, pale, 0.56), tone(280, 0.5, 0.5), 0.25),
      pink: tone(345, 0.66, 0.7),
      blue: tone(215, 0.46, 0.3),
      white,
      line,
    };
    const caps = look.brights.map((color) => toned(look, color, 0.5));
    // The wall changes its colour from bubble to bubble
    const walls = (single ? [0.5, 0.36, 0.62, 0.44] : [205, 345, 160, 45, 230]).map((hue, i) => {
      if (single) return lerpColor(ink, pale, night ? hue * 0.7 : hue);
      return night ? toned(look, lerpColor(bg, near(look, hue, 0.4), 0.6), 0.27 + (i % 2) * 0.07) : toned(look, near(look, hue, 0.62), 0.58 + (i % 2) * 0.1);
    });
    const film = 0.014 + foam * 0.014;

    // Large bubbles on a loose grid, small ones wherever three of them meet
    const rows = new Map<string, Bubble[]>();
    const [r0, r1] = [Math.floor((-halfY - offY) / down) - 2, Math.ceil((halfY - offY) / down) + 2];
    const colsOf = (row: number) => {
      const shift = offX + wrap(row, 2) * across * 0.5;
      return [shift, Math.floor((-halfX - shift) / across) - 2, Math.ceil((halfX - shift) / across) + 2] as const;
    };
    for (let row = r0; row <= r1; row++) {
      const [shift, c0, c1] = colsOf(row);
      for (let col = c0; col <= c1; col++) {
        const own = rolls(cellAt(row, col), 44);
        const [x, y] = [shift + col * across, offY + row * down];
        const list: Bubble[] = [{ x: x + (own[0] - 0.5) * 0.14, y: y + (own[1] - 0.5) * 0.1, r: 0.62 - foam * 0.08 + own[2] * 0.2, serial: col + row * 5, tint: own[3] }];
        let k = 4;
        const small = (px: number, py: number, r: number) => {
          list.push({ x: x + px + (own[k] - 0.5) * 0.12, y: y + py + (own[k + 1] - 0.5) * 0.12, r: r * (0.7 + own[k + 2] * 0.6) * (0.8 + foam * 0.5), serial: null, tint: own[k + 1] });
          k += 3;
        };
        for (const s of [-1, 1]) {
          const [cx, cy] = [across / 2, s * down * 0.36];
          small(cx, cy, 0.2);
          small(cx - 0.2, cy + s * 0.13, 0.11);
          small(cx + 0.2, cy + s * 0.1, 0.12);
          small(cx + 0.04, cy - s * 0.24, 0.12);
        }
        small(across / 2, 0, 0.1);
        small(across * 0.27, down * 0.5, 0.11);
        small(-across * 0.27, down * 0.52, 0.1);
        small(across * 0.4, down * 0.12, 0.06);
        rows.set(`${row},${col}`, list);
      }
    }
    pen.flat(base.edge, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const turn = pick([1, 5, 7, 11], sceneStep);
    for (let row = r0 + 1; row < r1; row++) {
      const [, c0, c1] = colsOf(row);
      for (let col = c0 + 1; col < c1; col++) {
        const near2: Bubble[] = [];
        for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) near2.push(...(rows.get(`${row + j},${col + i}`) ?? []));
        for (const own of rows.get(`${row},${col}`)!) {
          if (Math.abs(own.x) > halfX + own.r * 1.2 || Math.abs(own.y) > halfY + own.r * 1.2) continue;
          const outer = cellOf(own, near2, 0.007);
          if (outer.length < 3) continue;
          pen.form(white, traceCell(outer, own.r * (own.serial === null ? 0.7 : 0.34)), 0);
          const inner = cellOf(own, near2, 0.007 + film + (own.serial === null ? 0 : 0.012));
          if (inner.length < 3) continue;
          const shape = traceCell(inner, own.r * (own.serial === null ? 0.8 : 0.34));
          const { x, y, r } = own;
          if (own.serial === null) {
            const tint = lerpColor(walls[Math.floor(own.tint * walls.length)], own.tint < 0.4 ? white : water, night ? 0.45 : 0.6);
            pen.form(tint, shape, 0.012, base.edge);
            // The seed may lie outside its own cell, so the light sits around the middle of the walls
            const [mx, my] = [0, 1].map((k) => inner.reduce((sum, corner) => sum + corner[k], 0) / inner.length);
            const room = Math.min(...inner.map(([cx, cy]) => Math.hypot(cx - mx, cy - my)));
            pen.arc(white, room * 0.16, mx, my, room * 0.56, Math.PI * 1.02, Math.PI * 1.46);
            continue;
          }
          const wall = walls[wrap(own.serial * 2 + Math.floor(firstTint * walls.length), walls.length)];
          pen.form(wall, shape, 0.02, base.edge);
          const crowd = crowdAt(row, col);
          pen.clip(shape, () => {
            // Tiles behind all of them, on one grid
            pen.stroke(lerpColor(wall, night ? pale : white, night ? 0.16 : 0.36), 0.018, (c) => {
              for (let gx = Math.ceil((x - r) / 0.2) * 0.2; gx < x + r; gx += 0.2) {
                c.moveTo(gx, y - r);
                c.lineTo(gx, y + r);
              }
              for (let gy = Math.ceil((y - r) / 0.2) * 0.2; gy < y + r; gy += 0.2) {
                c.moveTo(x - r, gy);
                c.lineTo(x + r, gy);
              }
            });
            const level = 0.38 - foam * 0.14;
            const here = wrap(own.serial! * 0.618 + firstGap, 1) < bathers;
            const bath: Bath = {
              ...base,
              wear: (child = false) => {
                const wear = wearOf(look, crowd, wall, caps);
                return { ...wear, child, beard: child ? 0 : wear.beard };
              },
            };
            pen.at(x, y, r * 1.62, (p) => {
              heap(p, bath, level - 0.1, own.tint + 0.4);
              if (here) SCENES[wrap(own.serial! * turn + Math.floor(firstScene * 12), 12)](p, bath, level);
              else THINGS[wrap(own.serial!, 3)](p, bath, level);
              heap(p, bath, level, own.tint);
            }, 0, own.tint < 0.5);
          });
          // One light on every bubble
          pen.arc(withAlpha(white, 0.9), 0.034, x, y, r * 0.82, Math.PI * 1.1, Math.PI * 1.3);
          pen.disc(withAlpha(white, 0.9), ...polar(r * 0.82, Math.PI * 1.36, x, y), 0.02);
        }
      }
    }
    ctx.restore();
  },
};
