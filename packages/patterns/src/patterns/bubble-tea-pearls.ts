import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cupSize', label: 'Cup Size', min: 0.8, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'pearls', label: 'Pearls (few to many)', min: 0.25, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'layers', label: 'Layers of Tea', min: 2, max: 5, step: 1, defaultValue: 4 },
  granularityParam({ min: 0.8 }),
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

// ── Cups ─────────

interface Bar {
  look: Look;
  line: string;
  /** Strong colours, never empty */
  paints: string[];
  cream: string;
  gold: string;
  red: string;
  green: string;
  ice: string;
  /** Tapioca as it comes out of the pot */
  dark: string;
}

/** Keeps a colour of the palette as it is, unless it is very dark or very pale */
function vivid(look: Look, color: string): string {
  const level = Math.log(lightness(color) / lightness(look.ink)) / Math.max(0.05, Math.log(lightness(look.pale) / lightness(look.ink)));
  return level < 0.34 ? toned(look, color, 0.36) : level > 0.76 ? toned(look, color, 0.7) : color;
}

const smooth = (t: number) => {
  const s = Math.max(0, Math.min(1, t));
  return s * s * (3 - 2 * s);
};

type Lid = 'animal' | 'film' | 'ring' | 'cork' | 'cap';

interface Cup {
  high: number;
  lid: Lid;
  /** Half the width at a height above the counter */
  half(h: number): number;
  handle?: boolean;
  /** Has no lower corners */
  round?: boolean;
  /** The bottle has the form of a sitting bear */
  bear?: boolean;
}

const CUPS: readonly Cup[] = [
  { high: 1.1, lid: 'animal', half: (h) => mix(0.255, 0.35, h / 1.1) },
  { high: 0.98, lid: 'ring', handle: true, half: (h) => mix(0.335, 0.25, smooth((h - 0.76) / 0.16)) },
  { high: 1.12, lid: 'film', half: (h) => mix(0.27, 0.34, h / 1.12) },
  { high: 1.16, lid: 'cap', bear: true, round: true, half: (h) => Math.max(0.17, Math.sqrt(Math.max(0, 0.36 ** 2 - ((h - 0.31) * 1.08) ** 2)), Math.sqrt(Math.max(0, 0.285 ** 2 - (h - 0.88) ** 2))) },
  { high: 1.1, lid: 'animal', half: () => 0.305 },
  { high: 1.14, lid: 'cork', round: true, half: (h) => Math.max(0.14, Math.sqrt(Math.max(0, 0.39 ** 2 - (h - 0.37) ** 2))) },
  { high: 1.16, lid: 'cork', half: (h) => mix(0.3, 0.145, smooth((h - 0.62) / 0.28)) },
];

/** Half the width inside, with round lower corners */
function room(cup: Cup, h: number): number {
  const corner = 0.07;
  const cut = h < corner && !cup.round ? corner * (1 - Math.sqrt(1 - (1 - Math.max(0, h) / corner) ** 2)) : 0;
  return cup.half(h) - cut;
}

function traceCup(c: Ctx, cup: Cup, inset = 0, to = cup.high) {
  const steps = 40;
  const at = (i: number) => inset + (i / steps) ** 1.8 * (to - inset);
  for (let i = 0; i <= steps; i++) c.lineTo(room(cup, at(i)) - inset, -at(i));
  for (let i = steps; i >= 0; i--) c.lineTo(-room(cup, at(i)) + inset, -at(i));
  c.closePath();
}

// ── Pearls ─────────

type Face = 'none' | 'calm' | 'glad' | 'oh';

/** A ball of tapioca with a light spot, and sometimes a very small face */
function pearl(pen: Pen, bar: Bar, x: number, y: number, r: number, color: string, face: Face = 'none') {
  const { look } = bar;
  const clear = distinct(color, [look.pale, look.ink], 90);
  pen.ball(color, x, y, r, r, 0, Math.min(0.018, r * 0.3));
  pen.stroke(lerpColor(color, look.pale, 0.22), r * 0.16, (c) => c.arc(x, y, r * 0.74, 0.25, 1.7));
  pen.disc(withAlpha(look.pale, 0.88), x - r * 0.38, y - r * 0.46, r * 0.24, r * 0.15, -0.6);
  if (face === 'none' || r * pen.pixel < 7) return;
  for (const s of [-1, 1]) {
    if (face === 'oh') pen.disc(clear, x + s * r * 0.34, y - r * 0.02, r * 0.09, r * 0.11);
    else pen.arc(clear, r * 0.11, x + s * r * 0.34, y + (face === 'glad' ? r * 0.06 : -r * 0.06), r * 0.15, face === 'glad' ? Math.PI : 0, face === 'glad' ? TAU : Math.PI);
    pen.disc(withAlpha(bar.red, 0.75), x + s * r * 0.58, y + r * 0.24, r * 0.13, r * 0.08);
  }
  if (face === 'oh') pen.disc(clear, x, y + r * 0.36, r * 0.1, r * 0.13);
  else pen.arc(clear, r * 0.11, x, y + r * 0.2, r * 0.15, 0.2, Math.PI - 0.2);
}

/** A pearl with arms and legs. The hands and feet are given in radii. */
function somebody(pen: Pen, bar: Bar, x: number, y: number, r: number, color: string, hands: readonly Dot[], feet: readonly Dot[], face: Face = 'glad') {
  const limb = (from: Dot, to: Dot, bow: number) => {
    const middle: Dot = [(from[0] + to[0]) / 2 + bow, (from[1] + to[1]) / 2 + Math.abs(bow) * 0.4];
    pen.curve(color, r * 0.26, [[x + from[0] * r, y + from[1] * r], [x + middle[0] * r, y + middle[1] * r], [x + to[0] * r, y + to[1] * r]]);
  };
  for (const [i, foot] of feet.entries()) limb([i ? 0.35 : -0.35, 0.75], foot, 0);
  for (const [i, hand] of hands.entries()) limb([i ? 0.85 : -0.85, 0.1], hand, i ? 0.12 : -0.12);
  pearl(pen, bar, x, y, r, color, face);
}

function jelly(pen: Pen, bar: Bar, x: number, y: number, s: number, color: string, turn: number) {
  const { look } = bar;
  pen.at(x, y, s, (p) => {
    const clear = lerpColor(color, look.pale, 0.2);
    p.poly(withAlpha(deep(look, clear, 0.6), 0.9), [[-0.55, -0.32], [0, -0.62], [0.55, -0.32], [0.55, 0.34], [0, 0.62], [-0.55, 0.34]], 0.1);
    p.facet(lerpColor(clear, look.pale, 0.45), [-0.55, -0.32], [0, -0.62], [0.55, -0.32], [0, -0.02]);
    p.facet(clear, [-0.55, -0.32], [0, -0.02], [0, 0.62], [-0.55, 0.34]);
    p.facet(deep(look, clear, 0.16), [0.55, -0.32], [0, -0.02], [0, 0.62], [0.55, 0.34]);
    p.line(withAlpha(look.pale, 0.9), 0.07, [-0.42, -0.14], [-0.42, 0.16]);
  }, turn);
}

/** An ice cube in the form of a bear */
function iceBear(pen: Pen, bar: Bar, x: number, y: number, s: number, turn: number) {
  const { look, ice } = bar;
  const clear = lerpColor(ice, look.pale, 0.55);
  const edge = deep(look, ice, 0.35);
  pen.at(x, y, s, (p) => {
    const parts = (tone: string, more: number) => {
      for (const side of [-1, 1]) {
        p.disc(tone, side * 0.27, -0.78, 0.13 + more);
        p.disc(tone, side * 0.34, -0.12, 0.13 + more, 0.18 + more, side * 0.7);
        p.disc(tone, side * 0.24, 0.42, 0.17 + more, 0.14 + more);
      }
      p.disc(tone, 0, 0.08, 0.36 + more, 0.42 + more);
      p.disc(tone, 0, -0.52, 0.37 + more, 0.32 + more);
    };
    parts(edge, 0.06);
    parts(clear, 0);
    p.disc(look.pale, 0, 0.14, 0.2, 0.24);
    p.disc(look.pale, 0, -0.42, 0.15, 0.11);
    p.disc(edge, 0, -0.47, 0.06, 0.04);
    for (const side of [-1, 1]) p.arc(edge, 0.045, side * 0.18, -0.58, 0.055, 0, Math.PI);
    p.line(withAlpha(look.pale, 0.95), 0.06, [-0.27, -0.62], [-0.24, -0.72]);
  }, turn);
}

function citrus(pen: Pen, bar: Bar, x: number, y: number, r: number, color: string, turn: number) {
  const { look } = bar;
  pen.ball(color, x, y, r, r, 0, 0.016);
  pen.disc(lerpColor(color, look.pale, 0.75), x, y, r * 0.86);
  for (let i = 0; i < 8; i++) {
    const a = turn + (i / 8) * TAU;
    pen.facet(lerpColor(color, look.pale, 0.2), polar(r * 0.14, a, x, y), polar(r * 0.74, a - 0.29, x, y), polar(r * 0.8, a, x, y), polar(r * 0.74, a + 0.29, x, y));
  }
}

function parasol(pen: Pen, bar: Bar, x: number, y: number, s: number, color: string, turn: number) {
  pen.at(x, y, s, (p) => {
    p.line(bar.line, 0.07, [0, 0], [0, -0.75]);
    const dome = (c: Ctx) => {
      c.moveTo(-0.7, -0.5);
      c.quadraticCurveTo(-0.5, -0.98, 0, -1.02);
      c.quadraticCurveTo(0.5, -0.98, 0.7, -0.5);
      c.quadraticCurveTo(0.35, -0.66, 0, -0.5);
      c.quadraticCurveTo(-0.35, -0.66, -0.7, -0.5);
    };
    p.form(color, dome, 0.07);
    p.clip(dome, () => {
      p.facet(bar.cream, [0, -1.05], [-0.34, -0.45], [0, -0.45]);
      p.facet(bar.cream, [0, -1.05], [0.36, -0.45], [0.72, -0.45]);
    });
  }, turn);
}

/** What somebody finds in the middle of a cup: the pen stands on the pile of pearls, `wide` is the half width there. */
const SCENES: readonly ((pen: Pen, bar: Bar, wide: number, color: string, jam: string) => void)[] = [
  // A tower with a flag on top
  (pen, bar, wide, color) => {
    const r = Math.min(0.05, wide * 0.2);
    const base = -wide * 0.32;
    for (const [i, y] of [0, 1, 2, 3].entries()) for (let k = 0; k < 4 - i; k++) {
      const x = base + (k - (3 - i) / 2) * r * 2.04;
      somebody(pen, bar, x, -r * 1.6 - y * r * 1.95, r, color, i === 3 ? [[-1.5, -0.9], [1.4, -1.2]] : [[-1.3, 0.6], [1.3, 0.6]], [[-0.4, 1.5], [0.4, 1.5]], i === 3 ? 'glad' : (k + i) % 2 ? 'calm' : 'oh');
    }
    pen.line(bar.line, 0.016, [base + r * 1.4, -r * 8], [base + r * 1.4, -r * 10.6]);
    pen.poly(bar.red, [[base + r * 1.4, -r * 10.6], [base + r * 3.4, -r * 9.8], [base + r * 1.4, -r * 9]], 0.014);
  },
  // On a raft of jelly
  (pen, bar, wide, color, jam) => {
    for (const [i, x] of [-0.42, 0, 0.42].entries()) jelly(pen, bar, x * wide - 0.03, -0.23 + (i % 2) * 0.012, 0.13, jam, 0.05);
    somebody(pen, bar, -wide * 0.42, -0.36, 0.055, color, [[-1.4, 0.7], [1.6, 0.6]], [[-0.5, 1.4], [0.9, 1.2]], 'calm');
    pen.line(bar.line, 0.018, [-wide * 0.42 + 0.09, -0.4], [-wide * 0.42 + 0.16, -0.18]);
    pen.disc(bar.gold, -wide * 0.42 + 0.17, -0.165, 0.03, 0.02, 1.2);
    somebody(pen, bar, wide * 0.24, -0.37, 0.06, color, [[-1.5, -0.8], [1.5, -0.9]], [[-0.5, 1.4], [0.5, 1.4]], 'glad');
  },
  // Swimmers with a ring
  (pen, bar, wide, color, jam) => {
    for (const [i, [x, y, t]] of [[-0.42, -0.36, 0.2], [0.34, -0.2, -0.25], [-0.3, -0.12, 0.1]].entries()) pen.at(x * wide, y, 1, (p) => {
      if (i === 2) {
        somebody(p, bar, 0, 0, 0.052, color, [[-1.7, -0.5], [1.8, -0.3]], [[-1.2, 1.3], [-0.6, 1.6]], 'calm');
        return;
      }
      somebody(p, bar, 0, -0.03, 0.058, color, [[-1.6, 0.3], [1.5, -1.1]], [[-0.4, 1.7], [0.4, 1.6]], i ? 'oh' : 'glad');
      const ring = i ? bar.gold : jam;
      p.stroke(deep(bar.look, ring, 0.7), 0.052, (c) => c.ellipse(0, 0.012, 0.082, 0.035, 0, -0.25, Math.PI + 0.25));
      p.stroke(ring, 0.034, (c) => c.ellipse(0, 0.012, 0.082, 0.035, 0, -0.25, Math.PI + 0.25));
      for (const a of [0.5, 1.2, 1.94, 2.64]) p.disc(bar.cream, Math.cos(a) * 0.082, 0.012 + Math.sin(a) * 0.035, 0.012);
    }, t);
  },
  // Ice bears give lessons
  (pen, bar, wide, color) => {
    iceBear(pen, bar, -wide * 0.36, -0.25, 0.2, -0.08);
    somebody(pen, bar, wide * 0.3, -0.12, 0.052, color, [[-1.4, -0.9], [1.5, -0.6]], [[-0.4, 1.5], [0.4, 1.5]], 'glad');
    somebody(pen, bar, wide * 0.42, -0.34, 0.046, color, [[-1.5, -0.8], [1.5, -0.8]], [[-0.8, 1.4], [0.8, 1.4]], 'calm');
  },
  // They queue on the steps to the straw
  (pen, bar, wide, color, jam) => {
    for (let i = 0; i < 4; i++) {
      const [x, y] = [-wide * 0.72 + i * wide * 0.3, -0.05 - i * 0.075];
      jelly(pen, bar, x, y - 0.01, 0.125, i % 2 ? bar.green : jam, 0);
      somebody(pen, bar, x + 0.005, y - 0.135, 0.043, color, i === 3 ? [[-1.4, 0.5], [1.5, -1]] : [[-1.3, 0.6], [1.3, 0.5]], [[-0.4, 1.5], [0.4, 1.5]], i === 3 ? 'glad' : i % 2 ? 'calm' : 'oh');
    }
  },
  // A slice of fruit as a trampoline
  (pen, bar, wide, color, jam) => {
    citrus(pen, bar, -wide * 0.3, -0.16, 0.13, bar.gold, 0.2);
    citrus(pen, bar, wide * 0.42, -0.3, 0.085, jam, 0.5);
    somebody(pen, bar, -wide * 0.32, -0.39, 0.056, color, [[-1.4, -1.2], [1.4, -1.2]], [[-0.9, 1.3], [0.9, 1.3]], 'glad');
    somebody(pen, bar, wide * 0.42, -0.11, 0.046, color, [[-1.4, 0.4], [1.3, -0.9]], [[-0.4, 1.5], [0.4, 1.5]], 'oh');
  },
];

// ── A cup with everything in it ─────────

interface Drink {
  colors: readonly string[];
  tea: string;
  pearls: string;
  /** Between 0 and 1: how full of pearls */
  many: number;
  layers: number;
  lid: string;
  animal: number;
  straw: string;
  /** Fixed rolls, the same whatever the controls say */
  luck: readonly number[];
  scene: number;
  jam: boolean;
}

/** The wide straw, seen through, with the pearls on their way up. Lengths are measured from the lower end. */
function straw(pen: Pen, bar: Bar, drink: Drink, long: number, from: number, inside: boolean) {
  const { look } = bar;
  const w = drink.jam ? 0.088 : 0.066;
  const top = -long;
  pen.flat(withAlpha(lerpColor(drink.straw, look.pale, 0.55), inside ? 0.5 : 0.92), -w, top, w * 2, long - from);
  const step = 0.052 / Math.max(0.3, drink.many) + 0.06;
  const [first] = [drink.luck[0] * step];
  for (let i = 0; i * step < long; i++) {
    const h = first + i * step;
    if (h < from - 0.03 || h > long - 0.05) continue;
    if (drink.jam) {
      for (const s of [-1, 1]) pearl(pen, bar, s * 0.041, -h - (s > 0 ? 0.035 : 0), 0.042, drink.pearls, (i + (s > 0 ? 1 : 0)) % 3 ? 'none' : 'oh');
    } else pearl(pen, bar, (i % 2 ? 1 : -1) * 0.008, -h, 0.05, drink.pearls, i % 3 === 1 ? 'calm' : 'none');
  }
  for (const s of [-1, 1]) {
    pen.line(deep(look, drink.straw, 0.6), 0.03, [s * w, -from], [s * w, top]);
    pen.line(drink.straw, 0.017, [s * w, -from], [s * w, top]);
  }
  pen.line(withAlpha(look.pale, 0.75), 0.014, [-w * 0.62, -from - 0.02], [-w * 0.62, top + 0.03]);
  if (inside) return;
  // Bands round the straw, and its open end
  for (const h of [0.1, 0.16]) pen.flat(drink.straw, -w, top + h, w * 2, 0.03);
  pen.stroke(deep(look, drink.straw, 0.6), 0.034, (c) => c.ellipse(0, top, w, 0.02, 0, 0, TAU));
  pen.stroke(drink.straw, 0.02, (c) => c.ellipse(0, top, w, 0.02, 0, 0, TAU));
}

function animalLid(pen: Pen, bar: Bar, cup: Cup, color: string, kind: number) {
  const { look, line, cream } = bar;
  const w = cup.half(cup.high) + 0.022;
  const inner = lerpColor(color, look.pale, 0.55);
  pen.at(0, -cup.high, 1, (p) => {
    // Bear, cat, rabbit, frog, panda
    if (kind === 0 || kind === 4) for (const s of [-1, 1]) {
      const ear = kind === 4 ? line : color;
      p.ball(ear, s * 0.21, -0.23, 0.085, 0.085, 0, 0.022);
      p.disc(kind === 4 ? ear : inner, s * 0.21, -0.225, 0.045);
    }
    if (kind === 1) for (const s of [-1, 1]) {
      p.poly(color, [[s * 0.09, -0.2], [s * 0.25, -0.38], [s * 0.31, -0.13]], 0.022);
      p.facet(inner, [s * 0.15, -0.2], [s * 0.235, -0.31], [s * 0.27, -0.16]);
    }
    if (kind === 2) for (const s of [-1, 1]) {
      p.limb(color, [[s * 0.15, -0.17], [s * 0.2, -0.34], [s * (s > 0 ? 0.3 : 0.2), -0.47]], [0.055, 0.066, 0.038], 0.022);
      p.limb(inner, [[s * 0.16, -0.2], [s * 0.2, -0.33], [s * (s > 0 ? 0.27 : 0.2), -0.42]], [0.022, 0.03, 0.016], 0);
    }
    const dome = (c: Ctx) => {
      c.moveTo(-w, 0);
      c.bezierCurveTo(-w * 0.98, -0.32, w * 0.98, -0.32, w, 0);
      c.closePath();
    };
    p.form(color, dome, 0.024);
    p.clip(dome, () => {
      p.disc(withAlpha(look.pale, 0.55), -w * 0.5, -0.16, 0.07, 0.022, -0.5);
      if (kind === 4) for (const s of [-1, 1]) p.disc(line, s * 0.125, -0.115, 0.05, 0.042, s * 0.5);
    });
    if (kind === 3) for (const s of [-1, 1]) {
      p.ball(color, s * 0.17, -0.23, 0.075, 0.075, 0, 0.022);
      p.disc(cream, s * 0.17, -0.235, 0.046);
      p.disc(line, s * 0.17, -0.225, 0.022);
    }
    const feature = distinct(color, [line, cream], 80);
    if (kind !== 3) for (const s of [-1, 1]) p.arc(kind === 4 ? cream : feature, 0.014, s * 0.125, -0.115, 0.026, 0, Math.PI);
    if (kind === 3) p.arc(feature, 0.014, 0, -0.13, 0.09, 0.3, Math.PI - 0.3);
    else {
      p.disc(kind === 2 ? bar.red : feature, 0, -0.085, 0.022, 0.015);
      for (const s of [-1, 1]) p.arc(feature, 0.011, s * 0.018, -0.07, 0.018, 0.3, Math.PI - 0.3);
      if (kind === 1) for (const s of [-1, 1]) for (const k of [0, 1]) p.line(feature, 0.009, [s * 0.19, -0.075 + k * 0.022], [s * 0.26, -0.085 + k * 0.035]);
    }
    for (const s of [-1, 1]) p.disc(withAlpha(bar.red, 0.55), s * 0.185, -0.07, 0.026, 0.016);
    p.box(lerpColor(color, look.pale, 0.2), -w - 0.022, -0.028, w * 2 + 0.044, 0.056, 0.028, 0.022);
  });
}

function bubbleTea(pen: Pen, bar: Bar, cup: Cup, drink: Drink) {
  const { look, line, cream, gold } = bar;
  const { luck, layers, colors } = drink;
  const { high } = cup;
  const fill = high * (cup.lid === 'cork' ? 0.84 : 0.9);
  const lean = cup.lid === 'cork' || cup.bear ? 0.0 : 0.07 + luck[1] * 0.04;
  const side = luck[2] < 0.5 ? -1 : 1;
  const foot: Dot = [cup.lid === 'cork' || cup.bear ? 0 : side * 0.07, -0.05];
  const long = high + (cup.lid === 'animal' ? 0.5 : 0.4);
  const inStraw = (draw: (p: Pen) => void) => pen.at(foot[0], foot[1], 1, draw, side * lean);

  pen.disc(withAlpha(look.ink, 0.25), 0.05, 0.012, cup.half(0.05) + 0.14, 0.045);
  if (cup.bear) for (const s of [-1, 1]) {
    pen.ball(lerpColor(bar.ice, look.pale, 0.5), s * 0.23, -1.08, 0.1, 0.1, 0, 0.026);
    pen.disc(drink.tea, s * 0.23, -1.075, 0.055);
    pen.ball(lerpColor(bar.ice, look.pale, 0.5), s * 0.35, -0.42, 0.075, 0.12, s * 0.6, 0.026);
  }
  if (cup.handle) {
    pen.stroke(line, 0.105, (c) => c.ellipse(0.33, -0.46, 0.17, 0.2, 0, -Math.PI / 2, Math.PI / 2));
    pen.stroke(lerpColor(bar.ice, look.pale, 0.5), 0.062, (c) => c.ellipse(0.33, -0.46, 0.17, 0.2, 0, -Math.PI / 2, Math.PI / 2));
  }
  // Above the lid, behind it
  inStraw((p) => {
    if (luck[3] < 0.75) somebody(p, bar, 0, -long - 0.03, 0.052, drink.pearls, [[-1.7, -0.9], [1.6, -1.1]], [], drink.jam ? 'oh' : 'glad');
    straw(p, bar, drink, long, high * 0.88, false);
  });

  const glass = (c: Ctx) => traceCup(c, cup);
  pen.form(lerpColor(bar.ice, look.pale, 0.62), glass, 0.034);
  const inner = (c: Ctx) => traceCup(c, cup, 0.022);
  pen.clip(inner, () => {
    // Layers from the top down, each with a border that moves and a band where they mix
    const foam = cup.lid !== 'cork' && !cup.bear;
    const top = -fill;
    const bottomOf = (i: number) => top + (foam ? 0.12 : 0) + ((fill - (foam ? 0.12 : 0)) * i) / layers;
    const wave = (c: Ctx, y: number, i: number, lift: number) => {
      c.moveTo(-0.5, y);
      for (let k = 0; k <= 16; k++) {
        const x = -0.45 + (k / 16) * 0.9;
        c.lineTo(x, y + lift + 0.016 * Math.sin(x * 9 + luck[4] * TAU + i * 2) + 0.009 * Math.sin(x * 21 + i));
      }
      c.lineTo(0.5, 0.1);
      c.lineTo(-0.5, 0.1);
      c.closePath();
    };
    for (let i = 0; i < layers; i++) {
      const color = colors[i];
      const above = i ? colors[i - 1] : color;
      const y = i ? bottomOf(i) : top + (foam ? 0.08 : 0);
      if (i) for (const [lift, by] of [[-0.035, 0.33], [-0.012, 0.66]] as const) pen.form(lerpColor(above, color, by), (c) => wave(c, y, i, lift), 0);
      pen.form(color, (c) => wave(c, y, i, 0.014), 0);
      if (i) pen.stroke(withAlpha(look.pale, 0.45), 0.012, (c) => wave(c, y, i, 0.014));
      // Small currents sink from one layer into the next
      if (i) for (let k = 0; k < 4; k++) {
        const x = -0.27 + ((k * 0.16 + luck[5 + (i % 3)] * 0.3) % 0.56);
        const bend = ((k + i) % 2 ? 1 : -1) * 0.045;
        const deepest = 0.075 + ((k * 2 + i) % 3) * 0.04;
        pen.limb(lerpColor(above, color, 0.12), [[x, y - 0.015], [x + bend * 0.3, y + deepest * 0.5], [x + bend, y + deepest], [x + bend * 1.9, y + deepest * 0.86], [x + bend * 1.5, y + deepest * 0.62]], [0.034, 0.017, 0.015, 0.012, 0.004], 0);
      }
    }
    for (let i = 0; i < 9; i++) pen.arc(withAlpha(look.pale, 0.7), 0.01, -0.26 + ((i * 0.137 + luck[6]) % 0.52), -0.3 - ((i * 0.213 + luck[7]) % 1) * (fill - 0.4), 0.012 + (i % 3) * 0.006, 0, TAU);

    // Fruit, jelly and ice float near the top
    const sky = foam ? top + 0.22 : -high * 0.56;
    const near2 = room(cup, -sky);
    const kind = Math.floor(luck[8] * 3);
    if (cup.bear) pen.ball(withAlpha(gold, 0.9), -side * 0.24, -0.5, 0.03, 0.03, 0, 0.012);
    else if (kind === 0) iceBear(pen, bar, -side * near2 * 0.5, sky + 0.1, Math.min(0.17, near2 * 0.6), side * 0.2);
    else if (kind === 1) for (const [x, y, t] of [[-0.55, 0.05, 0.3], [-0.12, 0.14, -0.2], [-0.6, 0.22, 0.1]]) jelly(pen, bar, side * x * near2, sky + y, Math.min(0.12, near2 * 0.5), y > 0.1 ? gold : drink.lid, t);
    else citrus(pen, bar, -side * near2 * 0.55, sky + 0.08, Math.min(0.12, near2 * 0.5), gold, luck[9] * 3);

    // The straw inside
    inStraw((p) => straw(p, bar, drink, high * 0.94, 0, true));

    // The pile at the bottom
    const pile = 1 + Math.round(drink.many * 2.6);
    for (let j = 0; j < 4; j++) for (let i = -4; i <= 4; i++) {
      const roll = (luck[10] * 7.3 + (i + 5) * 0.618 + j * 0.377) % 1;
      if (j >= pile || (j === pile - 1 && roll < 0.45)) continue;
      const r = [0.036, 0.048, 0.056][Math.floor(roll * 3)];
      const [x, y] = [(i + (j % 2) * 0.5) * 0.093 + (roll - 0.5) * 0.02, -0.065 - j * 0.076];
      if (Math.abs(x) + r > room(cup, -y) - 0.02) continue;
      pearl(pen, bar, x, y, r, drink.pearls, roll > 0.82 ? 'calm' : 'none');
    }
    const middle = cup.lid === 'cork' || cup.bear ? 0 : -side * 0.07;
    pen.at(middle, -0.03 - pile * 0.076, 1, (p) => SCENES[drink.scene](p, bar, room(cup, 0.45) - 0.03 - Math.abs(middle), drink.pearls, drink.lid), 0, side > 0);

    if (foam) {
      pen.form(cream, (c) => {
        c.moveTo(-0.5, top - 0.02);
        for (let k = 0; k < 7; k++) c.quadraticCurveTo(-0.44 + k * 0.14, top - 0.09, -0.37 + k * 0.14, top - 0.02);
        c.lineTo(0.5, top + 0.1);
        for (let k = 0; k < 6; k++) c.quadraticCurveTo(0.42 - k * 0.166, top + 0.12 + (k % 2) * 0.05, 0.334 - k * 0.166, top + 0.08);
        c.closePath();
      }, 0.014);
      for (let i = 0; i < 8; i++) pen.disc(deep(look, cream, 0.16), -0.3 + i * 0.085, top + 0.02 + (i % 3) * 0.02, 0.01 + (i % 2) * 0.006);
    }
    // Shade on the right and light on the left of the glass
    pen.facet(withAlpha(look.ink, 0.1), [room(cup, 0.2) * 0.8, 0], [0.5, 0], [0.5, -high], [room(cup, high * 0.9) * 0.82, -high]);
  });
  const glint = (h: number, share: number): Dot => [-room(cup, h) * share, -h];
  pen.curve(withAlpha(look.pale, 0.8), 0.03, [0.3, 0.42, 0.56, 0.68].map((t) => glint(t * high, 0.84)));
  pen.curve(withAlpha(look.pale, 0.8), 0.03, [glint(0.74 * high, 0.84), glint(0.78 * high, 0.84)]);
  if (cup.bear) {
    // The face of the bear is pressed into the glass
    const face = lerpColor(line, look.pale, 0.1);
    pen.ball(withAlpha(look.pale, 0.75), 0, -0.82, 0.1, 0.075, 0, 0.014);
    pen.disc(face, 0, -0.85, 0.034, 0.022);
    pen.arc(face, 0.012, 0, -0.835, 0.035, 0.4, Math.PI - 0.4);
    for (const s of [-1, 1]) pen.disc(face, s * 0.125, -0.92, 0.018, 0.022);
  }

  const wide = cup.half(high);
  if (cup.lid === 'animal') animalLid(pen, bar, cup, drink.lid, drink.animal);
  else if (cup.lid === 'film') {
    // A printed film, pulled tight
    pen.box(drink.lid, -wide - 0.03, -high - 0.035, wide * 2 + 0.06, 0.075, 0.02, 0.026);
    for (let i = 0; i < 9; i++) pen.disc(i % 2 ? cream : lerpColor(drink.lid, look.pale, 0.5), -wide + 0.02 + (i / 8) * (wide * 2 - 0.04), -high + 0.003, 0.018);
  } else if (cup.lid === 'ring') {
    pen.box(gold, -wide - 0.035, -high - 0.05, wide * 2 + 0.07, 0.13, 0.025, 0.026);
    for (let i = 0; i < 8; i++) pen.line(deep(look, gold, 0.35), 0.012, [-wide + 0.02 + i * wide * 0.27, -high - 0.02], [-wide + 0.02 + i * wide * 0.27, -high + 0.05]);
  } else {
    pen.box(cup.bear ? drink.lid : lerpColor(gold, line, 0.25), -wide - 0.012, -high - 0.05, wide * 2 + 0.024, 0.11, 0.025, 0.026);
  }
}

// scheme-mode: semantic — bg mixed into the counters, foregrounds for tea, lids and straws
export const bubbleTeaPearls: PatternGenerator = {
  name: 'bubble-tea-pearls',
  displayName: 'Bubble Tea Pearls',
  description:
    'Tall cups of layered bubble tea seen from the side, where the tapioca pearls live: they swim, build a tower, float on jelly, queue for the wide straw and wave from its top, below lids with ears of bears, cats and rabbits.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cupSize = getParam(options, paramDefs, 'cupSize');
    const many = getParam(options, paramDefs, 'pearls');
    const layers = Math.round(getParam(options, paramDefs, 'layers'));

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.47, 96);
    const [slideX, slideY, firstCup, cupStep, firstDrink, firstScene] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [0.98, 1.86];
    const [offX, offY] = [(slideX - 0.5) * across, 0.72 + (slideY - 0.5) * 0.24];
    const line = lerpColor(ink, pale, night ? 0.02 : 0.05);
    const tone = (level: number) => toned(look, look.brights[0], level);
    const paints = single ? [look.brights[1], look.brights[0], look.brights[2]] : look.brights.map((color) => vivid(look, color));
    const hue = (degrees: number, level: number, plain: number) => (single ? tone(plain) : near(look, degrees, level));
    const bar: Bar = {
      look,
      line,
      paints,
      cream: lerpColor(pale, near(look, 44, 0.85), single ? 0 : 0.18),
      gold: hue(46, 0.7, 0.66),
      red: hue(6, 0.5, 0.4),
      green: hue(130, 0.54, 0.5),
      ice: single ? lerpColor(ink, pale, 0.8) : lerpColor(near(look, 205, 0.7), pale, 0.4),
      dark: single ? lerpColor(ink, pale, 0.08) : toned(look, near(look, 24, 0.3), 0.13),
    };
    const { cream } = bar;
    const soft = (degrees: number, level: number, plain: number) => (single ? tone(plain) : lerpColor(near(look, degrees, level * 0.94), cream, 0.08));
    // From the top down: matcha and strawberry, brown sugar, taro, mango, blue flower tea, peach, cocoa and mint
    const drinks: readonly (readonly string[])[] = [
      [soft(120, 0.62, 0.6), cream, soft(355, 0.72, 0.76), soft(5, 0.58, 0.5), soft(20, 0.7, 0.8)],
      [cream, soft(36, 0.76, 0.8), soft(34, 0.62, 0.62), soft(28, 0.48, 0.46), soft(40, 0.7, 0.72)],
      [soft(290, 0.76, 0.82), soft(285, 0.62, 0.6), cream, soft(280, 0.5, 0.44), soft(310, 0.7, 0.74)],
      [soft(48, 0.82, 0.86), soft(44, 0.7, 0.68), soft(20, 0.66, 0.54), cream, soft(48, 0.74, 0.76)],
      [soft(330, 0.76, 0.8), soft(265, 0.66, 0.62), soft(210, 0.56, 0.44), soft(190, 0.72, 0.74), cream],
      [cream, soft(12, 0.74, 0.78), soft(42, 0.74, 0.62), soft(8, 0.6, 0.48), soft(140, 0.72, 0.76)],
      [soft(150, 0.76, 0.82), cream, soft(26, 0.5, 0.44), soft(150, 0.6, 0.62), soft(30, 0.68, 0.76)],
    ];
    const cols = [Math.floor((-halfX - offX) / across - 0.5), Math.ceil((halfX - offX) / across + 0.5)];
    const stride = pick([2, 3, 4, 5], cupStep);

    // Counters of one colour each, half a step lower in every other column
    const cells: { x: number; y: number; col: number; row: number; wall: string }[] = [];
    for (let col = cols[0]; col <= cols[1]; col++) {
      const shift = offY + wrap(col, 2) * down * 0.5;
      for (let row = Math.floor((-halfY - shift) / down); row <= Math.ceil((halfY - shift) / down + 0.25); row++) {
        const index = wrap(col * 2 + row * 3 + Math.floor(firstDrink * paints.length), paints.length);
        cells.push({ x: offX + col * across, y: shift + row * down, col, row, wall: single ? lerpColor(tone(night ? 0.2 : 0.84), bg, 0.25 + 0.2 * wrap(col + row, 3)) : lerpColor(toned(look, paints[index], night ? 0.22 : 0.74), bg, 0.3) });
      }
    }
    for (const { x, y, wall, col, row } of cells) {
      const left = x - across / 2;
      pen.flat(wall, left, y - down + 0.1, across + 0.01, down);
      // Rays of light behind the cup
      const [turn] = rolls(placeAt(col, row, 2), 1);
      pen.clip((c) => c.rect(left, y - down + 0.1, across, down - 0.14), () => {
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * TAU + turn;
          pen.facet(lerpColor(wall, look.pale, night ? 0.05 : 0.2), [x, y - 0.8], polar(2, a, x, y - 0.8), polar(2, a + 0.26, x, y - 0.8));
        }
      });
      pen.box(deep(look, wall, night ? 0.4 : 0.22), left, y - 0.045, across, 0.15, 0, 0.018);
      pen.line(lerpColor(wall, look.pale, 0.3), 0.014, [left + 0.01, y - 0.028], [left + across - 0.01, y - 0.028]);
    }
    for (const { x, y, col, row } of cells) {
      const luck = rolls(placeAt(col, row, 1), 20);
      const serial = col * stride + row * 3;
      const cup = CUPS[wrap(serial + Math.floor(firstCup * CUPS.length), CUPS.length)];
      const colors = drinks[wrap(col * 3 + row * 2 + Math.floor(firstDrink * drinks.length), drinks.length)];
      const lowest = colors[layers - 1];
      const drink: Drink = {
        colors,
        tea: colors[0],
        pearls: distinct(lowest, [luck[11] < 0.72 ? bar.dark : pick([bar.red, bar.gold, bar.green], luck[12]), bar.dark, cream], 120),
        many,
        layers,
        lid: pick(paints, luck[13]),
        animal: wrap(serial + Math.floor(luck[14] * 5), 5),
        straw: distinct(pick(paints, luck[13]), [pick(paints, luck[15]), ...paints, cream], 70),
        luck,
        scene: wrap(col + row * 2 + Math.floor(firstScene * SCENES.length), SCENES.length),
        jam: luck[16] < 0.34,
      };
      // Escaped pearls roll about on the counter
      for (let i = 0; i < 4; i++) if (luck[17 + (i % 3)] < many) pearl(pen, bar, x + (i < 2 ? -1 : 1) * (0.36 + ((luck[i] * 0.5 + i * 0.05) % 0.12)), y - 0.045 - 0.026, 0.026 + (i % 2) * 0.01, drink.pearls);
      pen.at(x, y - 0.02, cupSize, (p) => bubbleTea(p, bar, cup, drink), 0, false, 0.02);
      // One jumped off and sails down below a parasol
      const [there, dx, dy, tint, swing] = rolls(placeAt(col, row, 3), 5);
      if (there < 0.2 + many * 0.5) {
        const s = dx < 0.5 ? -1 : 1;
        pen.at(x + s * (0.36 + (dx % 0.5) * 0.12), y - 1.38 - dy * 0.16, 1, (p) => {
          parasol(p, bar, 0, 0, 0.17, pick(paints, tint), 0);
          somebody(p, bar, 0, 0.06, 0.05, bar.dark, [[-0.3, -1.6], [0.3, -1.6]], [[-0.6, 1.5], [0.5, 1.5]], 'glad');
        }, (swing - 0.5) * 0.5);
      }
    }
    ctx.restore();
  },
};
