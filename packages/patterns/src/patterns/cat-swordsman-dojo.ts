import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'catSize', label: 'Cat Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'training', label: 'Training (calm to wild)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'dojo', label: 'Dojo Boards (narrow to wide)', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}
type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

// ── Animals dressed like people. The head has a radius of one. ─────────

type BeastKind = 'cat' | 'mouse' | 'hedgehog' | 'badger' | 'mole' | 'fox' | 'owl' | 'rabbit' | 'bear' | 'frog' | 'bat' | 'sheep';

interface Coat {
  base: string;
  /** Stripes, prickles, the back of the head */
  mark: string;
  belly: string;
  pink: string;
}

/** `turn` moves the face to one side, from -1 to 1. */
function beastHead(pen: Pen, kind: BeastKind, { base, mark, belly, pink }: Coat, turn = 0, mood: Mood = 'smile') {
  const { look } = pen;
  const s = turn * 0.3;
  const both = (draw: (side: number) => void) => [-1, 1].forEach(draw);
  const eyeAt = (side: number): Dot => [s + side * 0.42, -0.06];
  const eyes = (behind: string, size = 0.13, lift = 0) => both((side) => {
    const [x, y] = eyeAt(side);
    const tone = distinct(behind, [look.ink, look.pale], 90);
    if (mood === 'shut' || mood === 'sleep' || mood === 'laugh') {
      const up = mood === 'laugh';
      pen.arc(tone, 0.11, x, y + lift + (up ? 0.08 : -0.06), 0.17, up ? Math.PI + 0.2 : 0.2, up ? TAU - 0.2 : Math.PI - 0.2);
    } else {
      pen.disc(tone, x, y + lift, size, size * 1.25);
      pen.disc(distinct(tone, [look.pale, look.ink], 90), x + size * 0.3, y + lift - size * 0.45, size * 0.36);
    }
  });
  const mouth = (behind: string, y: number, w = 0.17) => {
    const tone = distinct(behind, [look.ink, look.pale], 90);
    if (mood === 'open' || mood === 'laugh') pen.form(tone, (c) => {
      c.moveTo(s * 1.3 - w * 1.2, y);
      c.quadraticCurveTo(s * 1.3, y + 0.06, s * 1.3 + w * 1.2, y);
      c.quadraticCurveTo(s * 1.3, y + w * 2.8, s * 1.3 - w * 1.2, y);
    }, 0);
    else both((side) => pen.arc(tone, 0.085, s * 1.3 + side * w * 0.8, y - 0.02, w * 0.8, 0.1, Math.PI - 0.1));
  };
  const nose = (color: string, y: number, r = 0.14) => pen.ball(color, s * 1.4, y, r, r * 0.76, 0, 0);
  const whiskers = (behind: string) => both((side) => {
    for (const k of [-0.1, 0.12]) pen.line(distinct(behind, [look.ink, look.pale], 90), 0.05, [s + side * 0.62, 0.42 + k * 0.6], [s + side * 1.22, 0.38 + k * 1.8]);
  });
  const skull = (color: string, rx = 1, ry = 0.94) => pen.blob(color, [[0, -ry], [rx * 0.76, -ry * 0.68], [rx, 0.1], [rx * 0.66, 0.78], [0, 0.98], [-rx * 0.66, 0.78], [-rx, 0.1], [-rx * 0.76, -ry * 0.68]]);
  if (kind === 'cat' || kind === 'fox') {
    const tall = kind === 'fox' ? 1.66 : 1.42;
    both((side) => {
      pen.blob(base, [[side * 0.94, -0.1], [side * 0.92, -tall * 0.8], [side * 0.8, -tall], [side * 0.5, -tall * 0.76], [side * 0.14, -0.7]]);
      pen.facet(kind === 'fox' ? mark : pink, [side * 0.82, -0.5], [side * 0.78, -tall + 0.24], [side * 0.36, -0.76]);
    });
    skull(base);
    if (kind === 'fox') both((side) => pen.blob(belly, [[s * 1.3, 0.34], [s + side * 0.5, 0.2], [side * 0.96, 0.24], [side * 0.62, 0.78], [s * 0.6, 0.95]], 0));
    else {
      for (const k of [-1, 0, 1]) pen.line(mark, 0.12, [s * 0.6 + k * 0.24, -0.84], [s * 0.8 + k * 0.17, -0.5]);
      both((side) => pen.line(mark, 0.12, [side * 0.92, 0.16], [side * 0.66, 0.2]));
      pen.disc(belly, s * 1.2, 0.5, 0.42, 0.32);
    }
    eyes(base);
    nose(kind === 'fox' ? look.ink : pink, 0.32, kind === 'fox' ? 0.17 : 0.12);
    mouth(belly, 0.5);
    if (kind === 'cat') whiskers(base);
  } else if (kind === 'mouse') {
    both((side) => {
      pen.ball(base, side * 0.86, -0.82, 0.62);
      pen.disc(pink, side * 0.86, -0.78, 0.38);
    });
    pen.blob(base, [[0, -0.86], [0.76, -0.56], [0.92, 0.1], [0.5 + s, 0.72], [s * 1.4, 0.98], [-0.5 + s, 0.72], [-0.92, 0.1], [-0.76, -0.56]]);
    pen.disc(belly, s * 1.3, 0.6, 0.36, 0.3);
    eyes(base);
    nose(pink, 0.44, 0.17);
    mouth(belly, 0.62, 0.13);
    whiskers(base);
  } else if (kind === 'hedgehog') {
    pen.form(mark, (c) => {
      for (let i = 0; i <= 30; i++) c.lineTo(...polar(i % 2 ? 1.5 : 1.16, Math.PI * (0.78 + (i / 30) * 1.44), 0, 0));
      c.closePath();
    });
    both((side) => pen.ball(base, side * 0.74, -0.5, 0.24));
    pen.blob(base, [[0, -0.42], [0.5, -0.66], [0.88, -0.1], [0.72, 0.56], [s * 0.8, 0.96], [-0.72, 0.56], [-0.88, -0.1], [-0.5, -0.66]]);
    eyes(base);
    both((side) => pen.disc(pink, s + side * 0.56, 0.34, 0.15, 0.1));
    nose(look.ink, 0.38, 0.19);
    mouth(base, 0.6, 0.14);
  } else if (kind === 'badger') {
    both((side) => {
      pen.ball(mark, side * 0.78, -0.72, 0.32);
      pen.disc(belly, side * 0.78, -0.7, 0.15);
    });
    skull(base);
    both((side) => pen.blob(mark, [[side * 0.3 + s * 0.4, -0.92], [side * 0.72, -0.6], [side * 0.72 + s * 0.8, 0], [side * 0.3 + s * 1.2, 0.46], [side * 0.2 + s, -0.1]], 0));
    eyes(mark, 0.11);
    nose(look.ink, 0.5, 0.2);
    mouth(base, 0.68);
  } else if (kind === 'mole') {
    skull(base, 0.96);
    pen.blob(belly, [[s * 0.8 - 0.3, 0.06], [s * 0.8 + 0.3, 0.06], [s * 1.3 + 0.36, 0.5], [s * 1.2, 0.8], [s * 1.3 - 0.36, 0.5]]);
    pen.ball(pink, s * 1.8, 0.24, 0.3, 0.24);
    eyes(base, 0.09, -0.14);
    mouth(belly, 0.56, 0.12);
  } else if (kind === 'owl') {
    both((side) => pen.blob(base, [[side * 0.3, -0.8], [side * 0.86, -1.4], [side * 1, -0.3]]));
    skull(base, 1.04, 0.96);
    both((side) => pen.ball(belly, s + side * 0.42, -0.02, 0.47, 0.5, 0, 0.07));
    eyes(belly, 0.2);
    pen.poly(look.single ? look.pale : near(look, 42, 0.72), [[s * 1.3 - 0.17, 0.16], [s * 1.3 + 0.17, 0.16], [s * 1.4, 0.56]], 0.07);
    for (const k of [-0.36, 0, 0.36]) pen.arc(mark, 0.08, k + s * 0.5, 0.66, 0.14, 0.2, Math.PI - 0.2);
  } else if (kind === 'rabbit') {
    both((side) => {
      pen.limb(base, [[side * 0.36, -0.6], [side * 0.5, -1.4], [side * 0.66, -2.05]], [0.24, 0.32, 0.2]);
      pen.limb(pink, [[side * 0.4, -0.9], [side * 0.5, -1.4], [side * 0.63, -1.9]], [0.1, 0.15, 0.08], 0);
    });
    skull(base, 0.92);
    pen.disc(belly, s * 1.2, 0.5, 0.4, 0.3);
    eyes(base);
    nose(pink, 0.32, 0.13);
    mouth(belly, 0.48);
  } else if (kind === 'bear') {
    both((side) => {
      pen.ball(base, side * 0.76, -0.76, 0.38);
      pen.disc(belly, side * 0.76, -0.74, 0.2);
    });
    skull(base, 1.02);
    pen.ball(belly, s * 1.2, 0.42, 0.46, 0.36, 0, 0);
    eyes(base);
    nose(look.ink, 0.28, 0.18);
    mouth(belly, 0.5, 0.14);
  } else if (kind === 'frog') {
    both((side) => pen.ball(base, side * 0.56, -0.7, 0.4));
    pen.blob(base, [[0, -0.6], [0.7, -0.5], [1.18, 0.2], [0.7, 0.8], [0, 0.92], [-0.7, 0.8], [-1.18, 0.2], [-0.7, -0.5]]);
    both((side) => {
      const lid = mood === 'shut' || mood === 'sleep';
      pen.disc(lid ? mark : look.pale, side * 0.56 + s * 0.2, -0.72, 0.25);
      if (!lid) pen.disc(look.ink, side * 0.56 + s * 0.5, -0.72, 0.13);
    });
    if (mood === 'open' || mood === 'laugh') pen.form(distinct(base, [look.ink, look.pale], 90), (c) => {
      c.moveTo(-0.74, 0.16);
      c.quadraticCurveTo(0, 0.4, 0.74, 0.16);
      c.quadraticCurveTo(0, 1.16, -0.74, 0.16);
    }, 0);
    else pen.arc(distinct(base, [look.ink, look.pale], 90), 0.1, 0, -0.22, 0.8, 0.2 * Math.PI, 0.8 * Math.PI);
  } else if (kind === 'bat') {
    both((side) => {
      pen.blob(base, [[side * 0.2, -0.7], [side * 0.74, -1.56], [side * 1.16, -1.5], [side * 1.1, -0.5], [side * 0.8, 0]]);
      pen.blob(belly, [[side * 0.5, -0.7], [side * 0.82, -1.26], [side * 0.98, -1.2], [side * 0.88, -0.5]], 0);
    });
    skull(base, 0.92, 0.84);
    eyes(base);
    pen.ball(belly, s * 1.3, 0.34, 0.26, 0.2, 0, 0.06);
    mouth(base, 0.56, 0.16);
    if (mood !== 'shut' && mood !== 'sleep') both((side) => pen.facet(look.pale, [s * 1.3 + side * 0.08, 0.58], [s * 1.3 + side * 0.22, 0.58], [s * 1.3 + side * 0.15, 0.78]));
  } else {
    for (const side of [-1, 1]) pen.limb(base, [[side * 0.7, -0.1], [side * 1.4, 0.16]], [0.2, 0.17]);
    pen.blob(base, [[0, -0.7], [0.7, -0.4], [0.66, 0.4], [0.4 + s, 0.94], [-0.4 + s, 0.94], [-0.66, 0.4], [-0.7, -0.4]]);
    for (let i = 0; i < 7; i++) pen.ball(mark, ...polar(0.76, Math.PI * (1.02 + i * 0.16), 0, -0.3), 0.32);
    pen.disc(mark, 0, -0.7, 0.62, 0.4);
    eyes(base);
    nose(belly, 0.5, 0.16);
    mouth(base, 0.68, 0.14);
  }
}

// ── The stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Strong colours, or tones when the palette has one colour only */
  colors: string[];
  halfX: number;
  halfY: number;
}

/** Fills the ground and puts the origin into the middle. The pattern calls `ctx.restore()` at its end. */
function openStage(ctx: Ctx, options: PatternOptions, granularity: number, share: number, smallest: number, rim: number): Stage {
  const { bg, fgColors } = setupPatternRender(ctx, options);
  const look = lookOf(bg, fgColors);
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), look, colors: look.brights, halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

// ── Cats that fence with bamboo ─────────

interface Fur extends Coat {
  /** 0 stripes, 1 plain, 2 patches, 3 dark face, 4 white face, 5 one patch over the eye */
  marks: number;
  second: string;
}

function fursOf(look: Look): Fur[] {
  const { ink, pale, single } = look;
  const grey = (level: number) => lerpColor(ink, pale, level);
  const hue = (at: number, level: number, blend = 0) => (single ? grey(level) : lerpColor(near(look, at, level), grey(level), blend));
  const pink = single ? grey(0.5) : near(look, 6, 0.66);
  const fur = (base: string, mark: string, belly: string, marks: number, second = mark): Fur => ({ base, mark, belly, pink, marks, second });
  return [
    fur(hue(28, 0.62), hue(16, 0.4), pale, 0),
    fur(grey(0.2), grey(0.2), grey(0.34), 1),
    fur(grey(0.96), grey(0.96), pale, 2, hue(24, 0.54)),
    fur(grey(0.56), grey(0.28), grey(0.86), 0),
    fur(lerpColor(hue(38, 0.84), pale, 0.4), lerpColor(hue(38, 0.84), pale, 0.4), hue(24, 0.3, 0.3), 3, hue(24, 0.3, 0.3)),
    fur(grey(0.24), grey(0.24), pale, 4, pale),
    fur(grey(0.95), grey(0.95), pale, 5, grey(0.26)),
    fur(hue(24, 0.4, 0.25), hue(20, 0.24, 0.2), hue(34, 0.74, 0.2), 0),
    fur(hue(220, 0.48, 0.65), hue(220, 0.48, 0.65), grey(0.8), 1),
  ];
}

interface Robe {
  jacket: string;
  trousers: string;
  belt: string;
  trim: string;
  /** Ornament of the trousers: 0 pleats, 1 waves, 2 checks, 3 stripes, 4 dots, 5 arrows */
  cloth: number;
}

function catHead(pen: Pen, fur: Fur, turn: number, mood: Mood, old = false) {
  if (fur.marks === 1 || fur.marks > 2 || fur.marks === 2) {
    const { base, second, marks } = fur;
    beastHead(pen, 'cat', fur, turn, mood);
    const s = turn * 0.3;
    if (marks === 2) {
      pen.blob(second, [[-0.86, -0.2], [-0.62, -0.76], [-0.1, -0.86], [-0.2, -0.42], [-0.5, -0.2]], 0);
      pen.disc(pen.look.ink, 0.62, -0.62, 0.16, 0.12);
    }
    if (marks === 3) pen.blob(second, [[s * 1.3 - 0.4, 0.2], [s * 1.3 + 0.4, 0.2], [s * 1.2 + 0.34, 0.68], [s, 0.86], [s * 1.2 - 0.34, 0.68]], 0);
    if (marks === 4) pen.blob(second, [[s * 1.2, -0.3], [s * 1.2 + 0.3, 0.2], [s + 0.5, 0.6], [s * 0.6, 0.92], [s - 0.5, 0.6], [s * 1.2 - 0.3, 0.2]], 0);
    if (marks > 2 && marks < 5) {
      const tone = marks === 3 ? pen.look.pale : pen.look.ink;
      pen.disc(fur.pink, s * 1.4, 0.32, 0.13, 0.1);
      for (const side of [-1, 1]) pen.arc(tone, 0.085, s * 1.3 + side * 0.14, 0.46, 0.14, 0.1, Math.PI - 0.1);
    }
    if (marks === 5) {
      pen.blob(second, [[s + 0.12, -0.3], [s + 0.44, -0.44], [s + 0.72, -0.1], [s + 0.44, 0.2], [s + 0.14, 0.06]], 0);
      const eye = distinct(second, [pen.look.pale, base], 90);
      if (mood === 'smile' || mood === 'open') pen.disc(eye, s + 0.42, -0.06, 0.12, 0.15);
      else pen.arc(eye, 0.11, s + 0.42, mood === 'laugh' ? 0.02 : -0.12, 0.17, mood === 'laugh' ? Math.PI + 0.2 : 0.2, mood === 'laugh' ? TAU - 0.2 : Math.PI - 0.2);
    }
  } else beastHead(pen, 'cat', fur, turn, mood);
  if (old) {
    // White brows and a beard that has seen many winters
    for (const side of [-1, 1]) pen.limb(pen.look.pale, [[turn * 0.3 + side * 0.2, -0.36], [turn * 0.3 + side * 0.66, -0.42], [turn * 0.3 + side * 1.02, -0.1]], [0.09, 0.13, 0.04]);
    pen.blob(pen.look.pale, [[turn * 0.4 - 0.34, 0.66], [turn * 0.4 + 0.34, 0.66], [turn * 0.4 + 0.24, 1.3], [turn * 0.4, 1.8], [turn * 0.4 - 0.24, 1.3]]);
  }
}

interface Stance {
  hip: Dot;
  neck: Dot;
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** Direction of the sword, or none */
  sword?: number;
  nod?: number;
  mood: Mood;
  turn?: number;
  /** The head comes before the arms, and the elbows bend this way */
  headFirst?: boolean;
  elbows?: 1 | -1;
}
const FIGHT = {
  lunge: { hip: [-0.06, -0.38], neck: [0.1, -0.66], hands: [[0.31, -0.62], [0.36, -0.58]], feet: [[-0.42, 0], [0.3, 0]], sword: -0.3, mood: 'open' },
  guard: { hip: [0, -0.42], neck: [0.03, -0.73], hands: [[0.2, -0.52], [0.25, -0.49]], feet: [[-0.2, 0], [0.2, 0]], sword: -0.95, mood: 'smile' },
  high: { hip: [0, -0.42], neck: [0, -0.73], hands: [[0.0, -1.16], [0.07, -1.17]], feet: [[-0.28, 0], [0.24, 0]], sword: -2.6, mood: 'open', headFirst: true },
  jump: { hip: [-0.05, -0.62], neck: [0.06, -0.9], hands: [[0.26, -1.02], [0.31, -0.98]], feet: [[-0.36, -0.34], [0.2, -0.26]], sword: -0.7, mood: 'laugh' },
  nap: { hip: [0, -0.42], neck: [0.05, -0.72], hands: [[0.18, -0.44], [0.22, -0.42]], feet: [[-0.15, 0], [0.15, 0]], sword: 0.75, nod: 0.34, mood: 'sleep' },
  wipe: { hip: [-0.22, -0.36], neck: [0.18, -0.34], hands: [[0.34, -0.03], [0.4, -0.02]], feet: [[-0.46, 0], [-0.3, 0]], nod: -0.85, mood: 'laugh', headFirst: true, elbows: -1 },
  tickled: { hip: [-0.02, -0.12], neck: [-0.18, -0.4], hands: [[-0.42, -0.06], [0.02, -0.52]], feet: [[0.32, -0.12], [0.34, -0.02]], nod: 0.1, mood: 'laugh' },
  feather: { hip: [0, -0.4], neck: [0.05, -0.7], hands: [[-0.1, -0.46], [0.3, -0.62]], feet: [[-0.16, 0], [0.16, 0]], mood: 'laugh' },
  kneel: { hip: [-0.02, -0.12], neck: [0, -0.46], hands: [[0.12, -0.12], [0.16, -0.1]], feet: [[-0.2, 0], [0.2, 0]], nod: 0.16, mood: 'sleep', turn: 0.2 },
  bow: { hip: [-0.18, -0.16], neck: [0.16, -0.3], hands: [[0.3, -0.03], [0.34, -0.02]], feet: [[-0.3, 0], [0.06, 0]], nod: -0.2, mood: 'shut', headFirst: true, elbows: -1 },
} satisfies Record<string, Stance>;

function bamboo(pen: Pen, cane: string, band: string, angle: number, x: number, y: number) {
  pen.at(x, y, 1, (p) => {
    p.box(band, -0.16, -0.021, 0.2, 0.042, 0.012);
    p.box(cane, 0.05, -0.019, 0.7, 0.038, [0, 0.018, 0.018, 0]);
    p.ball(band, 0.05, 0, 0.018, 0.06);
    p.line(deep(p.look, cane, 0.35), 0.008, [0.08, 0.004], [0.73, 0.004]);
    for (const at of [0.3, 0.52]) p.flat(band, at, -0.02, 0.02, 0.04);
    p.box(p.look.pale, 0.7, -0.02, 0.05, 0.04, [0, 0.018, 0.018, 0]);
  }, angle);
}

/** A cat in jacket and wide trousers, one unit tall, standing on y = 0 */
function drawFencer(pen: Pen, stance: Stance, fur: Fur, robe: Robe, cane: string, extra: { old?: boolean; child?: boolean; held?: (pen: Pen) => void } = {}) {
  const { look } = pen;
  const { hip, neck, hands, feet, sword, nod = 0, mood, turn = 0.6, headFirst = false, elbows = 1 } = stance;
  const { jacket, trousers, belt, trim, cloth } = robe;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const axis = -Math.atan2(ux, uy);
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + Math.cos(axis) * across, neck[1] + uy * along + Math.sin(axis) * across];
  // Tail
  const [tx, ty] = at(1, -0.06);
  const tail: Dot[] = [[tx, ty], [tx - 0.22, ty + 0.02], [tx - 0.34, ty - 0.14], [tx - 0.28, ty - 0.32]];
  pen.limb(fur.marks === 3 || fur.marks === 2 ? fur.second : fur.base, tail, [0.04, 0.042, 0.044, 0.03]);
  const arm = (i: 0 | 1) => {
    const start = at(0.16, i ? 0.03 : -0.02);
    const joint = elbow(start, hands[i], 0.19, 0.18, elbows);
    const tone = i ? jacket : deep(look, jacket, 0.18);
    pen.limb(fur.base, [joint, hands[i]], [0.036, 0.034]);
    pen.limb(tone, [start, joint, between(joint, hands[i], 0.5)], [0.055, 0.066, 0.082]);
    pen.ball(fur.marks === 4 ? look.pale : fur.base, hands[i][0], hands[i][1], 0.044);
  };
  arm(0);
  // Wide trousers
  for (const i of [0, 1] as const) {
    const [fx, fy] = feet[i];
    const lean = Math.atan2(fx - hip[0], fy - hip[1]);
    const [wx, wy] = [Math.cos(lean) * 0.115, -Math.sin(lean) * 0.115];
    const hem = between(hip, [fx, fy], 0.88);
    const side = i ? 1 : -1;
    const leg: Dot[] = [at(0.82, -0.085), [hem[0] - wx, hem[1] - wy], [hem[0] + wx, hem[1] + wy], at(0.82, 0.085)];
    pen.blob(fur.marks === 4 || fur.marks === 5 ? look.pale : fur.base, [[fx - 0.05, fy - 0.07], [fx + 0.05, fy - 0.07], [fx + 0.11, fy - 0.01], [fx + 0.06, fy + 0.012], [fx - 0.05, fy + 0.01]]);
    const tone = i ? trousers : deep(look, trousers, 0.18);
    const trace = (c: Ctx) => {
      c.moveTo(...leg[0]);
      c.quadraticCurveTo(leg[0][0] * 0.4 + leg[1][0] * 0.6 - side * 0.01, leg[0][1] * 0.6 + leg[1][1] * 0.4, ...leg[1]);
      c.quadraticCurveTo(hem[0] + Math.sin(lean) * 0.05, hem[1] + Math.cos(lean) * 0.05, ...leg[2]);
      c.quadraticCurveTo(leg[3][0] * 0.4 + leg[2][0] * 0.6 + side * 0.01, leg[3][1] * 0.6 + leg[2][1] * 0.4, ...leg[3]);
      c.closePath();
    };
    pen.form(tone, trace);
    if (pen.pixel > 40) pen.clip(trace, () => {
      const place = (u: number, v: number): Dot => between(between(leg[0], leg[1], v), between(leg[3], leg[2], v), u);
      if (cloth === 0) for (const u of [0.28, 0.5, 0.72]) pen.line(deep(look, tone, 0.4), 0.012, place(u, 0), place(u, 1.1));
      if (cloth === 1) for (const v of [0.35, 0.6, 0.85]) pen.curve(trim, 0.018, [place(-0.1, v), place(0.16, v - 0.07), place(0.4, v + 0.03), place(0.66, v - 0.06), place(1.1, v + 0.02)]);
      if (cloth === 2) for (let k = 0; k < 20; k++) if ((Math.floor(k / 4) + k) % 2) pen.facet(trim, place((k % 4) / 4, Math.floor(k / 4) / 5), place((k % 4) / 4 + 0.25, Math.floor(k / 4) / 5), place((k % 4) / 4 + 0.25, Math.floor(k / 4) / 5 + 0.2), place((k % 4) / 4, Math.floor(k / 4) / 5 + 0.2));
      if (cloth === 3) for (const u of [0.15, 0.4, 0.65, 0.9]) pen.line(trim, 0.024, place(u, 0), place(u, 1.1));
      if (cloth === 4) for (let k = 0; k < 15; k++) pen.disc(trim, ...place(0.18 + (k % 3) * 0.3 + (Math.floor(k / 3) % 2) * 0.12, 0.1 + Math.floor(k / 3) * 0.2), 0.017);
      if (cloth === 5) for (const v of [0.2, 0.45, 0.7, 0.95]) pen.line(trim, 0.018, place(0, v - 0.1), place(0.5, v), place(1, v - 0.1));
    });
  }
  // Jacket with a crossed collar and a belt
  pen.blob(jacket, [at(0, -0.05), at(0.16, -0.11), at(0.6, -0.1), at(0.98, -0.1), at(1.02, 0), at(0.98, 0.1), at(0.6, 0.1), at(0.16, 0.105), at(0, 0.05)]);
  pen.line(trim, 0.026, at(0.0, -0.04), at(0.5, 0.05));
  pen.line(trim, 0.026, at(0.0, 0.05), at(0.46, 0));
  pen.limb(belt, [at(0.8, -0.092), at(0.83, 0), at(0.8, 0.092)], [0.03, 0.032, 0.03]);
  pen.limb(belt, [at(0.84, 0.05), at(1.08, 0.1)], [0.018, 0.02]);
  if (sword !== undefined) bamboo(pen, cane, belt, sword, (hands[0][0] + hands[1][0]) / 2, (hands[0][1] + hands[1][1]) / 2);
  if (headFirst) arm(1);
  const size = extra.child ? 0.19 : 0.165;
  const lean = axis * 0.7 + nod;
  pen.at(neck[0] + Math.sin(lean) * size * 0.95, neck[1] - Math.cos(lean) * size * 0.95, size, (head) => catHead(head, fur, turn, mood, extra.old), lean, false, 0.13);
  if (extra.held) pen.at(hands[1][0], hands[1][1], 1, extra.held);
  if (!headFirst) arm(1);
}

/** Wedges that run towards one point, as in a comic */
function speed(pen: Pen, color: string, x: number, y: number, r0: number, r1: number, count: number, seed: number, flat = 0.7) {
  pen.form(color, (c) => {
    for (let k = 0; k < count; k++) {
      const a = ((k + 0.5 * Math.sin(k * 5.1 + seed)) / count) * TAU;
      const near0 = r0 * (1 + 0.3 * Math.sin(k * 3.7 + seed * 2));
      const w = 0.018 + 0.016 * Math.sin(k * 2.3 + seed);
      const p = (r: number, b: number): Dot => [x + Math.cos(b) * r, y + Math.sin(b) * r * flat];
      c.moveTo(...p(near0, a));
      c.lineTo(...p(r1, a - w));
      c.lineTo(...p(r1, a + w));
      c.closePath();
    }
  }, 0);
}

// scheme-mode: semantic
export const catSwordsmanDojo: PatternGenerator = {
  name: 'cat-swordsman-dojo',
  displayName: 'Cat Swordsman Dojo',
  description:
    'Cats practise with bamboo swords in a wooden hall. One strikes at a fly, one has fallen asleep in its stance, nobody has seen the master awake, a kitten wins with a feather, a fish is the prize, and afterwards all of them wipe the floor on four paws.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const catSize = getParam(options, paramDefs, 'catSize');
    const training = getParam(options, paramDefs, 'training');
    const dojo = getParam(options, paramDefs, 'dojo');
    const { pen, look, colors, halfX, halfY } = openStage(ctx, options, getParam(options, paramDefs, 'granularity'), 0.52, 132, 0.012);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, firstHue, firstScene] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const catAt = forkPlaces(rand);

    const line = ink;
    const [wide, high] = [1.95, 1.3];
    const [offX, offY] = [(slideX - 0.5) * wide, 0.42 + (slideY - 0.5) * 0.36];
    const grey = (level: number) => lerpColor(ink, pale, level);
    const reach = halfX + 0.1;
    const furs = fursOf(look);
    const wood = single ? grey(night ? 0.36 : 0.62) : lerpColor(near(look, 28, night ? 0.36 : 0.56), ink, 0.04);
    const beam = single ? grey(0.22) : lerpColor(near(look, 24, 0.3), ink, 0.2);
    const paper = single ? grey(night ? 0.78 : 0.96) : lerpColor(pale, near(look, 44, 0.8), night ? 0.3 : 0.12);
    const mat = single ? grey(night ? 0.5 : 0.8) : lerpColor(near(look, 70, night ? 0.5 : 0.72), pale, night ? 0.04 : 0.2);
    const red = single ? grey(0.4) : near(look, 6, 0.46);
    const gold = single ? grey(0.8) : near(look, 44, 0.76);
    const cane = single ? grey(0.86) : lerpColor(near(look, 46, 0.8), pale, 0.3);
    const dusk = single ? grey(night ? 0.24 : 0.7) : toned(look, near(look, 205, 0.5), night ? 0.3 : 0.7);
    const pine = single ? grey(0.3) : near(look, 150, 0.32);

    for (let row = Math.floor((-halfY - offY) / high) - 1; row <= Math.ceil((halfY - offY) / high) + 1; row++) {
      const base = offY + row * high;
      if (base - high > halfY || base + 0.6 < -halfY) continue;
      const shift = offX + wrap(row, 2) * wide * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / wide - 0.6), Math.ceil((halfX - shift) / wide + 0.6)];
      const [ceil, foot, front] = [base - 0.86, base, base + 0.44];
      const boards = wrap(row + Math.floor(firstHue * 2), 2) === 0;

      // The floor: boards or mats, seen from above at a slant
      const ground = boards ? wood : mat;
      pen.flat(ground, -reach, foot - 0.02, reach * 2, 0.48);
      const lean = 0.34;
      if (boards) {
        const w = 0.26 * dojo;
        for (let i = Math.floor((-reach - 0.6 - shift) / w); i * w + shift < reach + 0.6; i++) {
          const x = shift + i * w;
          if (wrap(i, 3) === 0) pen.facet(lerpColor(ground, pale, 0.13), [x, foot], [x + w, foot], [x + w - lean, front], [x - lean, front]);
          if (wrap(i, 3) === 1) pen.facet(lerpColor(ground, ink, 0.09), [x, foot], [x + w, foot], [x + w - lean, front], [x - lean, front]);
          pen.line(lerpColor(ground, ink, 0.45), 0.009, [x, foot], [x - lean, front]);
        }
      } else {
        const w = 0.8 * dojo;
        for (let i = Math.floor((-reach - 0.6 - shift) / w); i * w + shift < reach + 0.6; i++) for (const j of [0, 1]) {
          const [y0, y1] = [foot + j * 0.21, foot + (j + 1) * 0.21 + j * 0.02];
          const at = (u: number, y: number): Dot => [shift + (i + j * 0.5 + u) * w - ((y - foot) / 0.44) * lean, y];
          if (wrap(i + j, 2)) pen.facet(lerpColor(ground, ink, 0.08), at(0, y0), at(1, y0), at(1, y1), at(0, y1));
          for (const u of [0, 1]) pen.line(single ? grey(0.35) : pine, 0.02, at(u, y0), at(u, y1));
          pen.line(lerpColor(ground, ink, 0.3), 0.007, at(0, y1), at(1, y1));
          for (const v of [0.05, 0.1, 0.15]) pen.line(lerpColor(ground, pale, 0.35), 0.005, at(0.05, y0 + v), at(0.95, y0 + v));
        }
      }

      for (let col = from; col <= to; col++) {
        const own = rolls(cellAt(row, col), 20);
        pen.at(shift + col * wide, base, 1, (scene) => {
          // Paper doors in frames, one of them open to the pines
          scene.flat(beam, -wide / 2 - 0.01, -0.88, wide + 0.02, 0.87);
          const doors = 5;
          const w = wide / doors;
          const open = Math.floor(own[0] * 5);
          for (let d = 0; d < doors; d++) {
            const x = -wide / 2 + d * w;
            if (d === open) {
              const view = (c: Ctx) => c.rect(x + 0.025, -0.76, w - 0.05, 0.72);
              scene.form(dusk, view, 0.01);
              scene.clip(view, () => {
                scene.disc(lerpColor(dusk, pale, 0.7), x + w * 0.66, -0.6, 0.085);
                scene.blob(lerpColor(dusk, pine, 0.35), [[x - 0.1, -0.1], [x + w * 0.3, -0.36], [x + w * 0.6, -0.24], [x + w + 0.1, -0.34], [x + w + 0.1, 0.1], [x - 0.1, 0.1]], 0);
                scene.limb(beam, [[x + w * 0.3, 0], [x + w * 0.42, -0.24], [x + w * 0.28, -0.42], [x + w * 0.44, -0.58]], [0.03, 0.024, 0.02, 0.012]);
                for (const [px, py, r] of [[0.3, -0.4, 0.13], [0.62, -0.3, 0.12], [0.44, -0.58, 0.12], [0.16, -0.26, 0.09]]) scene.blob(pine, [[x + px * w - r, py + 0.02], [x + px * w - r * 0.6, py - r * 0.36], [x + px * w, py - r * 0.5], [x + px * w + r * 0.6, py - r * 0.36], [x + px * w + r, py + 0.02]]);
              });
            } else {
              scene.box(paper, x + 0.025, -0.76, w - 0.05, 0.6, 0, 0.01);
              scene.box(lerpColor(beam, wood, 0.6), x + 0.025, -0.15, w - 0.05, 0.12, 0, 0.01);
              for (const u of [1 / 3, 2 / 3]) scene.line(beam, 0.011, [x + 0.025 + u * (w - 0.05), -0.76], [x + 0.025 + u * (w - 0.05), -0.16]);
              for (const v of [0.25, 0.5, 0.75]) scene.line(beam, 0.011, [x + 0.025, -0.76 + v * 0.6], [x + w - 0.025, -0.76 + v * 0.6]);
            }
          }
          scene.box(lerpColor(beam, wood, 0.3), -wide / 2 - 0.02, -0.82, wide + 0.04, 0.06, 0, 0.01);
          scene.line(line, 0.014, [-wide / 2, -0.015], [wide / 2, -0.015]);
        });
      }

      for (let col = from; col <= to; col++) {
        const own = rolls(cellAt(row, col, 1), 24);
        const scene = wrap(col + row * 2 + Math.floor(firstScene * 3), 3);
        const serial = col * 5 + row * 3 + Math.floor(firstHue * 9);
        const dye = (k: number, level: number) => (single ? grey(level) : toned(look, colors[wrap(serial + k, colors.length)], level));
        const cat = (k: number, x: number, y: number, tall: number, stance: Stance, mirror = false, extra: { old?: boolean; child?: boolean; held?: (pen: Pen) => void } = {}) => {
          const [a, b, d] = rolls(catAt(row, col, k), 3);
          const fur = furs[wrap(serial + k * 2, furs.length)];
          const jacket = distinct(fur.base, [dye(k, 0.46), dye(k + 1, 0.5), lerpColor(pale, gold, 0.2), ink], 85);
          const trousers = distinct(jacket, [a < 0.4 ? grey(0.22) : dye(k + 2, 0.34), dye(k + 3, 0.6), grey(0.24), pale], 80);
          const robe: Robe = { jacket, trousers, belt: distinct(jacket, [distinct(trousers, [gold, red, pale], 80), gold, pale, ink], 80), trim: distinct(trousers, [distinct(jacket, [pale, gold], 80), pale, gold, ink], 80), cloth: Math.floor(b * 6) };
          pen.disc(withAlpha(ink, 0.2), shift + col * wide + x, base + y, tall * 0.36, tall * 0.05);
          pen.at(shift + col * wide + x, base + y, tall * catSize, (p) => drawFencer(p, stance, fur, { ...robe, cloth: d < 0.2 ? 0 : robe.cloth }, cane, extra), 0, mirror, 0.027);
        };
        const X = shift + col * wide;
        /** Lines of speed on the wall behind; the slider decides how many and how long */
        const burst = (x: number, y: number, r: number, k: number) => {
          pen.clip((c) => c.rect(X - wide / 2, ceil + 0.1, wide, -ceil + base - 0.12), () => speed(pen, single ? grey(night ? 0.95 : 0.1) : lerpColor(ink, near(look, 230, 0.2), 0.3), X + x, base + y, r * (1.5 - training * 0.5), r * 2.2, Math.round(16 + training * 40), own[k] * 9));
        };
        if (scene === 0) {
          // Two swords meet
          burst(-0.34, -0.42, 0.52, 0);
          cat(0, -0.72, 0.07, 0.66, own[1] < 0.5 ? FIGHT.lunge : FIGHT.guard);
          cat(1, 0.04, 0.07, 0.66, own[2] < 0.5 ? FIGHT.lunge : FIGHT.high, true);
          pen.form(gold, (c) => {
            for (let k = 0; k < 16; k++) c.lineTo(...polar(k % 2 ? 0.045 : 0.105, (k / 16) * TAU, X - 0.34, base - 0.44));
            c.closePath();
          }, 0.012);
          // One strikes at a fly
          cat(2, 0.62, 0.3, 0.64, training > 0.55 ? FIGHT.jump : FIGHT.lunge);
          pen.at(X + 1.02, base - 0.46 + own[3] * 0.06, 0.09, (p) => {
            for (const side of [-1, 1]) p.ball(withAlpha(pale, 0.9), side * 0.4, -0.3, 0.42, 0.22, side * -0.5);
            p.ball(ink, 0, 0, 0.3, 0.24);
          }, 0, false, 0.08);
          pen.stroke(line, 0.009, (c) => {
            for (let k = 0; k < 7; k++) c.arc(X + 0.92 - k * 0.03, base - 0.42 + Math.sin(k) * 0.05, 0.003, 0, TAU);
          });
          cat(3, -0.32, 0.37, 0.5, FIGHT.bow, own[4] < 0.5);
        } else if (scene === 1) {
          // The master on a cushion, and the prize
          pen.box(lerpColor(wood, ink, 0.24), X - 0.93, base - 0.02, 0.78, 0.12, 0.01);
          pen.box(red, X - 0.76, base - 0.065, 0.42, 0.06, 0.03);
          cat(4, -0.55, -0.05, 0.68, FIGHT.kneel, false, { old: true });
          for (const [k, r] of [0.022, 0.034, 0.05].entries()) pen.ball(pale, X - 0.36 + k * 0.06, base - 0.5 - k * 0.09, r, r, 0, 0.01);
          pen.at(X - 0.02, base + 0.09, 0.36, (p) => {
            p.box(beam, -0.4, -0.36, 0.8, 0.09, 0.02);
            for (const x of [-0.3, 0.22]) p.box(beam, x, -0.28, 0.08, 0.28, 0);
            p.blob(red, [[-0.42, -0.36], [-0.34, -0.5], [0.34, -0.5], [0.42, -0.36]]);
            const scale = single ? grey(0.6) : near(look, 200, 0.56);
            p.blob(scale, [[-0.4, -0.62], [-0.56, -0.8], [-0.5, -0.62], [-0.58, -0.46]]);
            p.blob(scale, [[0.46, -0.62], [0.2, -0.8], [-0.14, -0.78], [-0.42, -0.62], [-0.14, -0.48], [0.2, -0.48]]);
            p.disc(pale, 0.28, -0.67, 0.055);
            p.disc(ink, 0.29, -0.67, 0.03);
            for (const x of [-0.16, -0.02, 0.12]) p.arc(deep(look, scale, 0.4), 0.025, x, -0.63, 0.08, -1.1, 1.1);
            p.poly(gold, [[-0.02, -0.5], [0.08, -0.5], [0.12, -0.24], [0.02, -0.3], [-0.08, -0.24]]);
          }, 0, false, 0.034);
          // Asleep in the stance
          cat(5, 0.47, 0.14, 0.68, FIGHT.nap);
          pen.ball(withAlpha(pale, 0.7), X + 0.8, base - 0.39, 0.045, 0.05, 0, 0.01);
          cat(6, 0.86, 0.34, 0.6, own[5] < 0.5 ? FIGHT.guard : FIGHT.high, true);
          cat(7, -0.3, 0.38, 0.56, FIGHT.lunge, own[6] < 0.5);
        } else {
          // The kitten wins with a feather
          burst(-0.52, -0.3, 0.46, 7);
          cat(8, -0.7, 0.11, 0.8, FIGHT.tickled);
          cat(9, -0.22, 0.12, 0.42, FIGHT.feather, true, {
            child: true,
            held: (q) => {
              q.limb(pale, [[0.02, 0], [0.24, -0.12], [0.5, -0.14]], [0.02, 0.07, 0.015]);
              q.line(ink, 0.012, [-0.02, 0.02], [0.44, -0.13]);
            },
          });
          // Afterwards all wipe the floor
          for (const [k, x] of [0.32, 0.86].entries()) {
            cat(10 + k, x, 0.13 + k * 0.03, 0.56, FIGHT.wipe, false);
            pen.box(k ? red : pale, X + x + 0.13, base + 0.1 + k * 0.03, 0.17, 0.035, 0.01, 0.01);
          }
          cat(12, 0.5, 0.39, 0.56, FIGHT.wipe, true);
          pen.box(gold, X + 0.2, base + 0.36, 0.17, 0.035, 0.01, 0.01);
        }
      }
      // The edge of the storey below
      pen.box(beam, -reach, front - 0.005, reach * 2, 0.03, 0, 0.01);
    }
    ctx.restore();
  },
};
