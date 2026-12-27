import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'wheelSize', label: 'Wheel Size', min: 0.85, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'planetDesigns', label: 'Planet Designs', min: 3, max: 9, step: 1, defaultValue: 9 },
  { type: 'slider', key: 'riders', label: 'Riders', min: 0.6, max: 1, step: 0.05, defaultValue: 1 },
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

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** The strong tones of a picture, with a grey step for each when there is one colour only */
interface Tones {
  line: string;
  white: string;
  red: string;
  gold: string;
  blue: string;
  green: string;
  plum: string;
  coral: string;
  bright: readonly string[];
}
function tonesOf(look: Look): Tones {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const [red, gold, blue, green, plum, coral] = single
    ? [by(0.45), by(0.86), by(0.3), by(0.6), by(0.38), by(0.74)]
    : [near(look, 4, 0.5), near(look, 44, 0.7), near(look, 210, 0.42), near(look, 155, 0.48), near(look, 300, 0.44), near(look, 18, 0.66)];
  return {
    line: lerpColor(ink, single ? ink : near(look, 230, 0.2), 0.25),
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.45),
    red, gold, blue, green, plum, coral,
    bright: [red, gold, blue, coral, green, plum],
  };
}
const starDots = (x: number, y: number, r: number, points = 5, inner = 0.45, turn = 0): Dot[] => Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, (i / points) * Math.PI - Math.PI / 2 + turn, x, y));

/** A small friendly face for things: eyes, cheeks and a mouth around (x, y) */
function thingFace(pen: Pen, on: string, x: number, y: number, size: number, mood: 'smile' | 'laugh' | 'sleep' | 'open' | 'wink' | 'cross' = 'smile') {
  const { look } = pen;
  const line = distinct(on, [look.ink, look.pale], 90);
  for (const s of [-1, 1]) {
    const ex = x + s * size * 0.42;
    if (mood === 'laugh') pen.arc(line, size * 0.11, ex, y + size * 0.08, size * 0.15, Math.PI * 1.1, TAU - 0.3);
    else if (mood === 'sleep') pen.arc(line, size * 0.11, ex, y - size * 0.06, size * 0.15, 0.3, Math.PI - 0.3);
    else if (mood === 'wink' && s > 0) pen.line(line, size * 0.11, [ex - size * 0.14, y], [ex + size * 0.14, y - size * 0.03]);
    else pen.disc(line, ex, y, size * 0.11, size * 0.14);
    if (mood === 'cross') pen.line(line, size * 0.1, [ex - s * size * 0.2, y - size * 0.18], [ex + s * size * 0.16, y - size * 0.32]);
    pen.disc(withAlpha(look.single ? look.ink : near(look, 5, 0.6), look.single ? 0.2 : 0.55), x + s * size * 0.72, y + size * 0.26, size * 0.15, size * 0.1);
  }
  if (mood === 'laugh') pen.form(line, (c) => {
    c.moveTo(x - size * 0.2, y + size * 0.2);
    c.quadraticCurveTo(x, y + size * 0.26, x + size * 0.2, y + size * 0.2);
    c.quadraticCurveTo(x, y + size * 0.62, x - size * 0.2, y + size * 0.2);
  }, 0);
  else if (mood === 'open') pen.disc(line, x, y + size * 0.34, size * 0.11, size * 0.14);
  else if (mood === 'cross') pen.arc(line, size * 0.1, x, y + size * 0.48, size * 0.16, Math.PI * 1.2, Math.PI * 1.8);
  else pen.arc(line, size * 0.1, x, y + size * 0.14, size * 0.18, 0.2 * Math.PI, 0.8 * Math.PI);
}

// ── Planets with a radius of one ─────────

type Face = Parameters<typeof thingFace>[5];

function planet(pen: Pen, design: number, base: string, second: string, third: string, mood: Face, ring = '') {
  const { look } = pen;
  const round = (c: Ctx) => c.arc(0, 0, 1, 0, TAU);
  const hoop = (from: number, to: number) => {
    pen.stroke(deep(look, ring, 0.7), 0.42, (c) => c.ellipse(0, 0.1, 1.75, 0.5, -0.16, from, to));
    pen.stroke(ring, 0.3, (c) => c.ellipse(0, 0.1, 1.75, 0.5, -0.16, from, to));
    pen.stroke(second, 0.08, (c) => c.ellipse(0, 0.1, 1.75, 0.5, -0.16, from, to));
  };
  if (ring) hoop(Math.PI, TAU);
  pen.form(base, round);
  pen.clip(round, () => {
    const way = wrap(design, 9);
    if (way === 0) {
      for (const [y, h, c] of [[-0.95, 0.26, second], [-0.5, 0.16, third], [0.42, 0.24, second], [0.78, 0.12, third]] as const) pen.flat(c, -1, y, 2, h);
    } else if (way === 1) {
      for (const [x, y, r] of [[-0.6, -0.55, 0.24], [0.3, -0.75, 0.18], [0.75, 0.1, 0.2], [-0.72, 0.4, 0.17], [0.3, 0.75, 0.24]] as const) {
        pen.disc(second, x, y, r);
        pen.disc(third, x + r * 0.2, y + r * 0.2, r * 0.6);
      }
    } else if (way === 2) {
      pen.stroke(second, 0.26, (c) => {
        for (let i = 0; i <= 30; i++) c.lineTo(...polar(1.15 - i * 0.028, i * 0.34));
      });
    } else if (way === 3) {
      pen.blob(second, [[-1.1, -0.5], [-0.5, -0.9], [-0.1, -0.55], [-0.4, -0.3], [-0.65, 0.05], [-1, 0.1]], 0);
      pen.blob(second, [[0.35, -0.9], [1.1, -0.6], [1, 0.1], [0.66, -0.2]], 0);
      pen.blob(second, [[-0.3, 0.7], [0.3, 0.55], [0.75, 0.7], [0.2, 1.1], [-0.3, 1]], 0);
      pen.disc(third, 0, -1.02, 0.5, 0.2);
    } else if (way === 4) {
      for (let i = 0; i < 14; i++) pen.disc(i % 3 ? second : third, ...polar(i < 5 ? 0.42 : 0.86, i < 5 ? i * 1.257 : i * 0.698), 0.13);
    } else if (way === 5) {
      for (const [y, c] of [[-0.62, second], [0.66, third]] as const) pen.stroke(c, 0.2, (q) => {
        for (let i = 0; i <= 10; i++) q.lineTo(-1.1 + i * 0.22, y + (i % 2 ? 0.14 : -0.14));
      });
    } else if (way === 6) {
      for (let i = 0; i < 10; i += 2) pen.facet(second, [0, 0], polar(1.4, (i / 10) * TAU + 0.2), polar(1.4, ((i + 1) / 10) * TAU + 0.2));
      pen.disc(base, 0, 0.05, 0.62);
    } else if (way === 7) {
      for (const [x, y, r] of [[-0.62, -0.5, 0.28], [0.6, -0.56, 0.22], [0.02, 0.74, 0.24], [0.8, 0.4, 0.16], [-0.8, 0.38, 0.16]] as const) pen.facet(second, ...starDots(x, y, r));
    } else {
      for (const [r, c] of [[0.94, second], [0.74, third]] as const) pen.arc(c, 0.12, 0, 0, r, 0, TAU);
    }
    pen.disc(withAlpha(look.ink, 0.14), 1.05, 0.55, 0.62, 1.2, 0.5);
  });
  thingFace(pen, base, 0, 0.02, 0.8, mood);
  if (ring) hoop(-0.1, Math.PI + 0.1);
}

// ── The animals, about half a unit wide, looking to the right ─────────

const MOUNTS = 3;
function mount(pen: Pen, kind: number, coat: string, trim: string, saddle: string, { line, gold, white }: Tones) {
  const { look } = pen;
  if (kind === 0) {
    // A horse
    pen.limb(trim, [[-0.2, -0.24], [-0.3, -0.2], [-0.32, -0.06]], [0.035, 0.045, 0.012]);
    for (const [x, a, b] of [[-0.13, -0.19, -0.13], [0.12, 0.2, 0.17]] as const) pen.limb(deep(look, coat, 0.15), [[x, -0.16], [a, -0.09], [b, 0]], [0.035, 0.026, 0.024]);
    pen.blob(coat, [[-0.22, -0.26], [-0.05, -0.23], [0.13, -0.28], [0.18, -0.18], [0.08, -0.1], [-0.12, -0.09], [-0.22, -0.15]]);
    pen.limb(coat, [[0.12, -0.2], [0.2, -0.34], [0.24, -0.4]], [0.08, 0.058, 0.05]);
    pen.blob(coat, [[0.2, -0.46], [0.28, -0.44], [0.38, -0.33], [0.35, -0.28], [0.27, -0.31], [0.2, -0.36]]);
    pen.facet(coat, [0.2, -0.43], [0.21, -0.53], [0.26, -0.45]);
    pen.limb(trim, [[0.22, -0.46], [0.13, -0.38], [0.08, -0.26]], [0.03, 0.042, 0.02]);
    pen.disc(line, 0.27, -0.39, 0.016);
    for (const [x, a, b] of [[-0.1, -0.08, -0.15], [0.13, 0.25, 0.2]] as const) pen.limb(coat, [[x, -0.14], [a, -0.08], [b, 0.0]], [0.04, 0.03, 0.026]);
  } else if (kind === 1) {
    // A swan
    pen.blob(coat, [[-0.32, -0.3], [-0.2, -0.2], [0.02, -0.2], [0.2, -0.22], [0.22, -0.1], [0.08, -0.01], [-0.14, -0.02], [-0.27, -0.12]]);
    pen.limb(coat, [[0.16, -0.14], [0.27, -0.26], [0.17, -0.38], [0.25, -0.47]], [0.06, 0.044, 0.036, 0.045]);
    pen.blob(gold, [[0.28, -0.49], [0.38, -0.44], [0.28, -0.42]], 0.01);
    pen.disc(line, 0.255, -0.48, 0.016);
    pen.blob(trim, [[0.1, -0.16], [-0.06, -0.19], [-0.26, -0.24], [-0.18, -0.1], [-0.02, -0.06]]);
  } else {
    // A fish
    pen.poly(trim, [[-0.2, -0.16], [-0.36, -0.3], [-0.31, -0.15], [-0.36, -0.02]]);
    pen.blob(coat, [[-0.24, -0.16], [-0.06, -0.26], [0.16, -0.27], [0.33, -0.15], [0.18, -0.03], [-0.06, -0.04]]);
    pen.facet(trim, [0.0, -0.12], [-0.12, -0.02], [-0.02, -0.03]);
    pen.disc(white, 0.2, -0.17, 0.036);
    pen.disc(line, 0.21, -0.17, 0.018);
    pen.arc(line, 0.012, 0.27, -0.13, 0.04, 0.6, 2.2);
  }
  pen.limb(saddle, [[-0.1, -0.24], [0, -0.22], [0.09, -0.24]], [0.03, 0.034, 0.03]);
}

const RISE = 1.2;

// scheme-mode: semantic — bg tints the night sky, foregrounds for roofs, planets and animals
export const planetMerryGoRound: PatternGenerator = {
  name: 'planet-merry-go-round',
  displayName: 'Planet Merry Go Round',
  description:
    'Going round and round alone was dull, so the planets take the merry go round. Saturn needs two seats, a comet has not paid, the moon wants to go again, and the sun turns the handle.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const wheelSize = getParam(options, paramDefs, 'wheelSize');
    const designs = getParam(options, paramDefs, 'planetDesigns');
    const riders = getParam(options, paramDefs, 'riders');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const tones = tonesOf(look);
    const { line, white, red, gold, blue, green, plum, coral, bright } = tones;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity') / wheelSize, 0.272, 74);
    const own = forkRand(rand);
    const [slideX, slideY, firstColor, firstGuest, firstDesign, turning] = rolls(own, 6);
    const designDeck = deckOf(own, 9);
    const cellAt = forkPlaces(rand);
    const { pen, hx, hy } = openScene(options, ctx, look, unit, 0.013);
    const by = (level: number) => lerpColor(ink, pale, level);

    const [colW, rowH] = [2.66, 2.0];
    const [offX, offY] = [(slideX - 0.5) * colW * 0.7, (slideY - 0.5) * 0.5 + 0.62];
    const sky = single ? by(0.12) : toned(look, blue, 0.13);
    const haze = lerpColor(sky, single ? pale : plum, 0.16);
    pen.flat(sky, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);

    const spots: { x: number; y: number; row: number; col: number }[] = [];
    for (const row of repeats(offY, rowH, hy, 2)) {
      const slide = offX + (wrap(row, 2) - 0.5) * 0.66;
      for (const col of repeats(slide, colW, hx, 2)) spots.push({ x: slide + col * colW, y: offY + row * rowH, row, col });
    }

    // Paths of light around each wheel, then stars
    for (const { x, y } of spots) for (const r of [1.32, 1.62]) pen.arc(haze, 0.02, x, y - 0.5, r, 0, TAU);
    for (const { x, y, row, col } of spots) {
      const night = cellAt(row, col, 40);
      for (let i = 0; i < 11; i++) {
        const [a, b, c] = rolls(night, 3);
        const [sx, sy] = [x + ((i % 4) + a) * (colW / 4) - colW / 2, y - 1.5 + (Math.floor(i / 4) + b) * (rowH / 3)];
        const r = 0.045 + c * c * 0.085;
        if (i % 3) pen.disc(lerpColor(gold, pale, 0.4), sx, sy, r * 0.4);
        else pen.facet(gold, ...starDots(sx, sy, r, 4, 0.34, c));
      }
    }

    for (const { x, y, row, col } of spots) {
      const place = col + row * 2;
      const roll = rolls(cellAt(row, col), 6);
      const shade = wrap(place * 2 + row + Math.floor(firstColor * 6), 6);
      const main = bright[shade];
      const second = distinct(main, [white, gold, line], 100);
      const third = distinct(main, [bright[wrap(shade + 2, 6)], gold, white], 80);

      pen.at(x, y, 1, (p) => {
        // ── Platform ─────────
        const [rx, ry] = [1.06, 0.4];
        const side = (c: Ctx) => {
          c.ellipse(0, 0.03, rx, ry, 0, 0, Math.PI);
          c.lineTo(-rx, -0.12);
          c.lineTo(rx, -0.12);
          c.closePath();
        };
        p.form(deep(look, main, 0.25), (c) => c.ellipse(0, 0.06, rx * 1.04, ry * 1.06, 0, 0, TAU));
        p.form(main, side);
        for (let i = 0; i <= 14; i++) {
          const a = Math.PI * ((i + 0.5) / 15);
          p.ball(i % 2 ? gold : white, Math.cos(a) * rx * 0.995, -0.045 + Math.sin(a) * ry, 0.036, 0.036, 0, 0.01);
        }
        const ringTones = [second, main, third, second, main];
        for (const [i, k] of [1, 0.84, 0.62, 0.46, 0.3].entries()) p.ball(ringTones[i], 0, -0.12, rx * k, ry * k, 0, i ? 0 : undefined);

        // ── Riders, the far ones first ─────────
        const seats = Array.from({ length: 8 }, (_, i) => ({ i, a: Math.PI / 2 + ((i > 4 ? i - 8 : i) / 8) * TAU })).sort((a, b) => Math.sin(a.a) - Math.sin(b.a));
        const saturn = wrap(place, 2) === 0;
        const post = (px: number, py: number) => p.line(gold, 0.03, [px, py], [px, py - RISE + 0.08]);
        let middle = false;
        for (const { i, a } of seats) {
          if (!middle && Math.sin(a) > -0.1) {
            middle = true;
            // The post in the middle, with mirrors
            p.box(third, -0.2, -1.12, 0.4, 1.0, 0.02);
            for (const mx of [-0.1, 0.1]) p.box(lerpColor(blue, white, 0.7), mx - 0.065, -0.9, 0.13, 0.5, 0.065, 0.01);
          }
          const mine = rolls(cellAt(row, col, i + 1), 5);
          const [px, py] = [Math.cos(a) * rx * 0.76, -0.12 + Math.sin(a) * ry * 0.72];
          const back = Math.sin(a) < -0.3;
          const lift = 0.03 + mine[0] * 0.09;
          const at = place * 3 + i;
          const coat = distinct(i % 2 ? second : third, [[white, coral, gold, white, lerpColor(blue, white, 0.45)][wrap(at, 5)], white, coral, blue], 60);
          const kind = wrap(i + place, MOUNTS);
          if (i === 0 && saturn) {
            // Two seats, please
            for (const s of [-0.21, 0.2]) {
              post(px + s, py);
              p.at(px + s, py - 0.06, 0.86, (m) => mount(m, s < 0 ? 0 : 1, s < 0 ? white : lerpColor(white, coral, 0.35), s < 0 ? red : blue, gold, tones));
            }
            const skin = distinct(main, [gold, coral, white], 70);
            p.at(px, py - 0.44, 0.22, (m) => planet(m, 0, skin, lerpColor(skin, white, 0.45), deep(look, skin, 0.25), 'laugh', distinct(skin, [coral, white, blue], 70)), 0, false, 0.055);
            continue;
          }
          post(px, py);
          p.at(px, py - lift, 0.88, (m) => mount(m, kind, coat, distinct(coat, [bright[wrap(at, 6)], white, red], 70), distinct(coat, [red, gold, blue], 80), tones), 0, back);
          if (mine[1] > riders) continue;
          const design = designDeck[wrap(at + Math.floor(firstDesign * 9), 9)] % designs;
          const tone = [blue, coral, green, gold, white, red, plum][wrap(at * 3 + design, 7)];
          const planetTone = distinct(coat, [tone, gold, white], 60);
          p.at(px, py - lift - 0.36, 0.175, (m) => planet(m, design, planetTone, distinct(planetTone, [bright[wrap(at + 3, 6)], white, line], 80), distinct(planetTone, [white, gold, line], 90), pick(['smile', 'laugh', 'open', 'smile', 'sleep'] as const, mine[2])), (mine[3] - 0.5) * 0.3, false, 0.07);
        }

        // ── Roof ─────────
        const [qx, qy, edge, tip] = [1.1, 0.3, -RISE - 0.05, -RISE - 0.48];
        const rim = (k: number): Dot => [Math.cos(k) * qx, edge + Math.sin(k) * qy];
        p.form(main, (c) => {
          c.ellipse(0, edge, qx, qy, 0, -0.12, Math.PI + 0.12);
          c.quadraticCurveTo(-0.4, edge - 0.17, 0, tip);
          c.quadraticCurveTo(0.4, edge - 0.17, ...rim(-0.12));
          c.closePath();
        });
        for (let i = 0; i < 9; i += 2) {
          const [a, b] = [Math.PI * 1.04 - (i / 9) * Math.PI * 1.08, Math.PI * 1.04 - ((i + 1) / 9) * Math.PI * 1.08];
          const [d, e] = [rim(a), rim(b)];
          p.form(second, (c) => {
            c.moveTo(0, tip);
            c.quadraticCurveTo(d[0] * 0.38, edge - 0.17 + Math.max(0, Math.sin(a)) * 0.14, ...d);
            c.lineTo(...rim((a + b) / 2));
            c.lineTo(...e);
            c.quadraticCurveTo(e[0] * 0.38, edge - 0.17 + Math.max(0, Math.sin(b)) * 0.14, 0, tip);
          }, 0);
        }
        // Scallops and lamps along the edge
        for (let i = 0; i < 14; i++) {
          const [a, b] = [(i / 14) * Math.PI, ((i + 1) / 14) * Math.PI];
          const [d, e] = [rim(a), rim(b)];
          p.form(i % 2 ? third : second, (c) => {
            c.moveTo(d[0], d[1] - 0.02);
            c.lineTo(d[0], d[1] + 0.07);
            c.quadraticCurveTo((d[0] + e[0]) / 2, (d[1] + e[1]) / 2 + 0.18, e[0], e[1] + 0.07);
            c.lineTo(e[0], e[1] - 0.02);
            c.closePath();
          }, 0.01);
        }
        for (let i = 0; i <= 14; i++) p.ball(i % 2 ? white : gold, ...rim((i / 14) * Math.PI), 0.034, 0.034, 0, 0.01);
        p.ball(gold, 0, tip - 0.03, 0.065);
        p.poly(red, [[0, tip - 0.09], [0, tip - 0.24], [0.17 * (roll[0] < 0.5 ? -1 : 1), tip - 0.18]]);
      });
    }

    // ── Beside the wheels ─────────
    for (const { x, y, row, col } of spots) {
      const place = col + row * 2;
      const guest = wrap(place + Math.floor(firstGuest * 3), 3);
      pen.at(x + colW / 2, y, 1, (p) => {
        if (guest === 0) {
          // The sun turns the handle
          const turn = turning * TAU + place;
          p.line(gold, 0.05, [-0.34, 0.02], [-0.1, 0.02]);
          const grip = polar(0.15, turn, -0.1, 0.02);
          for (let i = 0; i < 12; i++) p.limb(i % 2 ? gold : coral, [polar(0.25, (i / 12) * TAU, 0.16, -0.22), polar(0.36, (i / 12) * TAU, 0.16, -0.22)], [0.05, 0.008]);
          p.ball(gold, 0.16, -0.22, 0.26);
          thingFace(p, gold, 0.14, -0.23, 0.22, 'laugh');
          p.ball(red, -0.1, 0.02, 0.05);
          p.line(line, 0.045, [-0.1, 0.02], grip);
          for (const s of [0, 1]) p.limb(coral, [[-0.02 + s * 0.08, -0.1 + s * 0.03], [0.0 + s * 0.03, 0.02], grip], [0.03, 0.028, 0.03]);
          p.ball(white, ...grip, 0.045);
          for (const s of [-0.07, 0.09]) {
            p.limb(coral, [[0.16 + s, 0.03], [0.16 + s, 0.2]], [0.028, 0.026]);
            p.ball(red, 0.18 + s, 0.21, 0.06, 0.036);
          }
        } else if (guest === 1) {
          // The moon wants to go again
          const silver = lerpColor(white, blue, 0.14);
          for (const s of [-0.08, 0.08]) {
            p.limb(silver, [[s, 0.02], [s, 0.2]], [0.028, 0.026]);
            p.ball(blue, s - 0.02, 0.21, 0.06, 0.036);
          }
          p.at(0, -0.18, 0.25, (m) => planet(m, 1, silver, lerpColor(silver, ink, 0.18), lerpColor(silver, ink, 0.3), 'open'), 0, false, 0.05);
          p.limb(silver, [[-0.2, -0.24], [-0.36, -0.36], [-0.36, -0.56]], [0.03, 0.028, 0.03]);
          p.poly(red, [[-0.46, -0.7], [-0.28, -0.72], [-0.27, -0.58], [-0.45, -0.56]]);
          p.facet(gold, ...starDots(-0.365, -0.64, 0.05));
          p.limb(silver, [[0.2, -0.2], [0.32, -0.08], [0.22, 0.02]], [0.03, 0.028, 0.03]);
          p.limb(plum, [[-0.18, -0.38], [0.02, -0.46], [0.2, -0.37]], [0.05, 0.06, 0.05]);
          p.limb(plum, [[0.04, -0.46], [0.2, -0.62], [0.36, -0.5]], [0.13, 0.08, 0.02]);
          p.ball(white, 0.37, -0.48, 0.05);
        } else {
          // The comet has not paid, and the ticket star knows it
          for (const [i, tone] of [coral, gold, white].entries()) p.limb(tone, [[0.02, -0.46], [0.18, -0.62 + i * 0.04], [0.44 - i * 0.07, -0.86 + i * 0.08]], [0.16 - i * 0.045, 0.1 - i * 0.03, 0.01]);
          p.ball(coral, -0.03, -0.43, 0.18);
          thingFace(p, coral, -0.04, -0.44, 0.17, 'open');
          p.at(0.02, 0.0, 1, (q) => {
            for (const s of [-0.06, 0.06]) q.limb(line, [[s, 0.08], [s, 0.21]], [0.022, 0.03]);
            q.poly(gold, starDots(0, -0.02, 0.21, 5, 0.6));
            thingFace(q, gold, 0, 0.0, 0.13, 'cross');
            q.box(red, -0.09, -0.24, 0.18, 0.08, 0.02);
            q.limb(red, [[-0.11, -0.16], [0.11, -0.16]], [0.016, 0.016]);
            q.limb(gold, [[-0.13, 0.0], [-0.24, -0.04], [-0.27, -0.15]], [0.026, 0.024, 0.028]);
            q.poly(white, [[-0.35, -0.24], [-0.21, -0.27], [-0.19, -0.17], [-0.33, -0.14]]);
          });
        }
      });
    }
    ctx.restore();
  },
};
