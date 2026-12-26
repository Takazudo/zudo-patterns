import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cellSize', label: 'Cell Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lureKinds', label: 'Lure Kinds', min: 4, max: 15, step: 1, defaultValue: 15 },
  { type: 'slider', key: 'shoppers', label: 'Shoppers', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Paint = string | CanvasGradient;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

/** The item at any place of an endless row, also before its start */
const ring = <T,>(list: readonly T[], index: number): T => list[wrapIndex(index, list.length)];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];

/** Counts through the repeats of a row that can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.floor((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.ceil((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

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
    skins: warm ? ['#f2c6a4', '#8f5c40', '#d9a07a', '#6f4532', '#c98c61', '#f0b994', '#a86f4c'] : tones([0.98, 0.7, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#a85f30', '#d9a24e', '#26211f'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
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

/** Ink or paper, whichever shows on a colour */
const inkOn = (look: Look, color: string) => distinct(color, [look.ink, look.pale], 95);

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
    readonly rim = 0.012,
  ) {}
  /** The same drawing plane moved, turned and scaled. Small things get a slightly thinner rim. */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim / size ** 0.75) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim * 2, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.74) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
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
    if (rim > 0) paint(deep(look, color, 0.74), Math.max(rim, 0.6 / pixel));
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

// ── Goods. Each fills a compartment of about ±0.4. ─────────

interface Goods {
  pen: Pen;
  /** Three colours that stand on the tray, and a pale one */
  a: string;
  b: string;
  c: string;
  white: string;
  steel: string;
}

/** Round hook without a barb, hung from a ring */
function hook(pen: Pen, color: string, x: number, y: number, s: number) {
  pen.line(color, 0.036 * s, [x, y - 0.16 * s], [x, y + 0.06 * s]);
  pen.arc(color, 0.036 * s, x - 0.09 * s, y + 0.06 * s, 0.09 * s, 0, Math.PI);
  pen.line(color, 0.036 * s, [x - 0.18 * s, y + 0.06 * s], [x - 0.18 * s, y]);
}

const eye = (pen: Pen, x: number, y: number, r: number) => {
  pen.ball(pen.look.pale, x, y, r);
  pen.disc(pen.look.ink, x + r * 0.15, y, r * 0.55);
};

const GOODS: readonly ((g: Goods) => void)[] = [
  // A wobbler, painted like a fish that would like to be eaten
  ({ pen, a, b, white, steel }) => {
    hook(pen, steel, -0.02, 0.28, 0.9);
    hook(pen, steel, 0.3, 0.2, 0.9);
    pen.poly(b, [[0.3, 0], [0.44, -0.16], [0.42, 0.14]]);
    const body = (c: Ctx) => c.ellipse(-0.02, 0, 0.36, 0.17, 0, 0, TAU);
    pen.form(a, body);
    pen.clip(body, () => {
      pen.flat(white, -0.5, 0.06, 1, 0.2);
      for (let i = 0; i < 4; i++) pen.line(b, 0.045, [-0.08 + i * 0.12, -0.2], [-0.14 + i * 0.12, 0.05]);
    });
    eye(pen, -0.24, -0.03, 0.06);
  },
  // Feathers, tied with a red thread
  ({ pen, a, b, c, steel }) => {
    hook(pen, steel, 0.1, 0.28, 1.1);
    for (const [color, angle] of [[a, -0.55], [b, 0.55], [c, 0]] as const) pen.at(0, 0.18, 1, (p) => {
      p.blob(color, [[-0.02, 0], [-0.13, -0.24], [-0.05, -0.54], [0.07, -0.5], [0.12, -0.22], [0.03, 0]]);
      p.curve(light(p.look, color, 0.4), 0.02, [[0, -0.02], [0, -0.24], [0.01, -0.46]]);
    }, angle);
    pen.box(b, -0.06, 0.12, 0.12, 0.12, 0.03);
  },
  // Cork and bobber
  ({ pen, a, white, c }) => {
    pen.line(c, 0.04, [0, -0.44], [0, 0.42]);
    const body = (k: Ctx) => k.arc(0, 0, 0.27, 0, TAU);
    pen.form(white, body);
    pen.clip(body, () => {
      pen.flat(a, -0.4, -0.4, 0.8, 0.36);
      pen.flat(pen.look.ink, -0.4, -0.055, 0.8, 0.04);
    });
    pen.ball(light(pen.look, a, 0.55), -0.1, -0.14, 0.05, 0.035, -0.6);
  },
  // A reel
  ({ pen, a, b, steel }) => {
    pen.limb(steel, [[0, 0], [0.24, 0.2], [0.34, 0.12]], [0.06, 0.05]);
    pen.ball(b, 0.36, 0.1, 0.08);
    pen.ball(a, 0, 0, 0.32);
    pen.ball(steel, 0, 0, 0.23);
    for (let i = 0; i < 6; i++) pen.disc(deep(pen.look, a, 0.4), ...polar(0.145, (i / 6) * TAU), 0.042);
    pen.ball(b, 0, 0, 0.07);
  },
  // Spinner: a blade like a spoon
  ({ pen, a, b, steel }) => {
    hook(pen, steel, 0.09, 0.3, 1);
    pen.line(steel, 0.03, [0, -0.42], [0, 0.2]);
    pen.blob(a, [[0, -0.4], [0.18, -0.18], [0.16, 0.06], [0, 0.18], [-0.16, 0.06], [-0.18, -0.18]]);
    pen.line(b, 0.055, [-0.1, 0.02], [0.1, -0.14]);
    pen.line(b, 0.055, [-0.12, -0.12], [0.06, -0.26]);
    pen.ball(b, 0, 0.2, 0.065);
  },
  // Jelly worms, in order of size
  ({ pen, a, b, c }) => {
    [a, b, c].forEach((color, i) => {
      const x = -0.25 + i * 0.25;
      const h = 0.34 - i * 0.05;
      pen.limb(color, [[x, -h], [x + 0.08, -h * 0.4], [x - 0.06, h * 0.3], [x + 0.05, h]], [0.13, 0.12, 0.1, 0.07]);
      for (const t of [-0.5, 0.1]) pen.line(light(pen.look, color, 0.4), 0.02, [x - 0.03, h * t], [x + 0.05, h * t]);
    });
  },
  // Beads on a thread
  ({ pen, a, b, c, white }) => {
    pen.arc(white, 0.02, 0, 0, 0.27, 0, TAU);
    for (let i = 0; i < 9; i++) pen.ball([a, b, c][i % 3], ...polar(0.27, (i / 9) * TAU), 0.088);
  },
  // Line on a card
  ({ pen, a, b, white }) => {
    pen.box(a, -0.3, -0.34, 0.6, 0.68, 0.05);
    pen.box(white, -0.19, -0.38, 0.38, 0.76, 0.03);
    for (let i = 0; i < 6; i++) pen.line(b, 0.045, [-0.19, -0.25 + i * 0.1], [0.19, -0.21 + i * 0.1]);
  },
  // A frog that is no frog
  ({ pen, a, b, steel }) => {
    hook(pen, steel, 0.09, 0.34, 0.9);
    for (const s of [-1, 1]) {
      pen.limb(a, [[s * 0.16, 0.1], [s * 0.36, 0.06], [s * 0.26, 0.32]], [0.1, 0.08, 0.05]);
      pen.limb(a, [[s * 0.14, -0.08], [s * 0.34, -0.12]], [0.07, 0.05]);
    }
    pen.blob(a, [[0, -0.3], [0.2, -0.18], [0.21, 0.1], [0, 0.25], [-0.21, 0.1], [-0.2, -0.18]]);
    for (const [x, y] of [[-0.07, 0.06], [0.08, 0.0], [0.0, 0.16]]) pen.disc(b, x, y, 0.04);
    for (const s of [-1, 1]) eye(pen, s * 0.12, -0.24, 0.07);
  },
  // Lead drops
  ({ pen, steel, a }) => {
    for (const [x, y, s] of [[-0.2, 0.02, 1.1], [0.14, -0.16, 0.8], [0.16, 0.24, 0.66]]) pen.at(x, y, s, (p) => {
      p.arc(a, 0.03, 0, -0.24, 0.05, 0, TAU);
      p.blob(steel, [[0, -0.22], [0.1, 0], [0.13, 0.14], [0, 0.24], [-0.13, 0.14], [-0.1, 0]]);
      p.ball(light(p.look, steel, 0.5), -0.05, 0.1, 0.025, 0.05);
    });
  },
  // A slim float with rings
  ({ pen, a, b, white }) => pen.at(0, 0, 1, (p) => {
    p.line(p.look.pale, 0.035, [0, -0.46], [0, 0.46]);
    const body = (k: Ctx) => k.ellipse(0, 0.02, 0.13, 0.32, 0, 0, TAU);
    p.form(white, body);
    p.clip(body, () => {
      p.flat(a, -0.2, -0.4, 0.4, 0.24);
      p.flat(b, -0.2, -0.06, 0.4, 0.1);
      p.flat(a, -0.2, 0.14, 0.4, 0.3);
    });
  }, 0.7),
  // Corks
  ({ pen, a }) => {
    const cork = near(pen.look, 32, 0.6);
    for (const [x, y, r] of [[-0.18, -0.14, 0.2], [0.2, -0.1, -0.3], [0.0, 0.22, 1.3]]) pen.at(x, y, 1, (p) => {
      p.poly(cork, [[-0.1, -0.16], [0.1, -0.16], [0.13, 0.16], [-0.13, 0.16]]);
      p.flat(a, -0.115, -0.03, 0.23, 0.06);
      for (const [q, z] of [[-0.05, -0.09], [0.05, 0.09]]) p.disc(deep(p.look, cork, 0.3), q, z, 0.018);
    }, r);
  },
  // A dragonfly tied from thread
  ({ pen, a, b, white }) => {
    for (const s of [-1, 1]) for (const [y, t] of [[-0.12, -0.2], [0.0, 0.2]]) pen.ball(white, s * 0.23, y + t * 0.2, 0.21, 0.075, s * t);
    pen.limb(a, [[0, -0.14], [0, 0.4]], [0.14, 0.06]);
    for (let i = 0; i < 4; i++) pen.line(b, 0.03, [-0.045 + i * 0.007, 0.04 + i * 0.09], [0.045 - i * 0.007, 0.04 + i * 0.09]);
    pen.ball(b, 0, -0.24, 0.1);
  },
  // A tin of putty with a star of drops
  ({ pen, a, b, white }) => {
    pen.ball(a, 0, 0, 0.33);
    pen.ball(white, 0, 0, 0.25);
    for (let i = 0; i < 5; i++) pen.at(0, 0, 1, (p) => p.ball(b, 0, -0.13, 0.05, 0.085), (i / 5) * TAU);
    pen.disc(a, 0, 0, 0.05);
  },
  // Snail shells
  ({ pen, a, b, c }) => {
    [[-0.18, -0.16, a], [0.2, 0.0, b], [-0.12, 0.23, c]].forEach(([x, y, color], i) => pen.at(x as number, y as number, 1 - i * 0.1, (p) => {
      p.ball(color as string, 0, 0, 0.18);
      p.curve(light(p.look, color as string, 0.55), 0.035, [[0.15, 0.03], [0.0, 0.12], [-0.1, 0.0], [0.0, -0.09], [0.06, 0.0], [0.0, 0.03]]);
    }));
  },
];

// ── Customers. Heads to the right, the body about 1.1 long. ─────────

type Mouth = 'smile' | 'open' | 'sour';

interface Swimmer {
  color: string;
  mark: string;
  belly: string;
  fin: string;
  /** 0 round, 1 long, 2 high, 3 a pike */
  shape: number;
  /** 0 bands, 1 dots, 2 scales, 3 a mask, 4 plain halves */
  print: number;
  mouth?: Mouth;
  look?: number;
}

const SHAPES: readonly (readonly [number, number])[] = [[0.5, 0.33], [0.62, 0.24], [0.42, 0.4], [0.86, 0.21]];

function swimmer(pen: Pen, { color, mark, belly, fin, shape, print, mouth = 'smile', look = 0.15 }: Swimmer, over?: (pen: Pen, a: number, b: number) => void) {
  const [a, b] = SHAPES[shape];
  pen.blob(fin, [[-a * 0.84, 0], [-a - 0.3, -b * 0.86], [-a - 0.18, 0], [-a - 0.3, b * 0.86]]);
  pen.blob(fin, shape === 3 ? [[-a * 0.75, -b * 0.4], [-a * 0.72, -b * 1.8], [-a * 0.4, -b * 0.7]] : [[-a * 0.6, -b * 0.6], [-a * 0.3, -b * 1.5], [a * 0.2, -b * 1.3], [a * 0.35, -b * 0.7]]);
  pen.blob(fin, [[-a * 0.3, b * 0.7], [-a * 0.42, b * 1.4], [a * 0.1, b * 0.85]]);
  const body = (c: Ctx) => {
    if (shape === 3) traceSmooth(c, [[a * 1.12, -0.02], [a * 0.7, -b * 0.6], [a * 0.2, -b], [-a * 0.5, -b * 0.8], [-a, -b * 0.3], [-a, b * 0.3], [-a * 0.5, b * 0.8], [a * 0.2, b], [a * 0.72, b * 0.66], [a * 1.1, b * 0.36]]);
    else c.ellipse(0, 0, a, b, 0, 0, TAU);
  };
  pen.form(color, body);
  pen.clip(body, () => {
    pen.ball(belly, a * 0.1, b * 1.05, a, b * 0.62);
    if (print === 0) for (let i = 0; i < 4; i++) pen.line(mark, a * 0.13, [-a * 0.7 + i * a * 0.32, -b * 1.1], [-a * 0.76 + i * a * 0.32, b * 0.35]);
    else if (print === 1) for (let i = 0; i < 9; i++) pen.disc(mark, -a * 0.72 + (i % 5) * a * 0.27 + (i > 4 ? a * 0.13 : 0), -b * 0.5 + (i > 4 ? b * 0.5 : 0), 0.05);
    else if (print === 2) for (let j = 0; j < 3; j++) for (let i = 0; i < 5; i++) pen.arc(mark, 0.03, -a * 0.75 + i * a * 0.26 + (j % 2) * a * 0.13, -b * 0.6 + j * b * 0.42, a * 0.13, -1.4, 1.4);
    else if (print === 3) pen.flat(mark, a * 0.2, -b * 1.2, a * 0.36, b * 2.4);
    else pen.flat(mark, -a * 1.2, -b * 1.2, a * 2.4, b * 0.82);
  });
  over?.(pen, a, b);
  const ex = a * (shape === 3 ? 0.62 : 0.56);
  const ey = -b * (shape === 3 ? 0.24 : 0.2);
  pen.ball(pen.look.pale, ex, ey, 0.088);
  pen.disc(pen.look.ink, ex + Math.cos(look) * 0.032, ey + Math.sin(look) * 0.032, 0.05);
  const dark = inkOn(pen.look, belly);
  if (mouth === 'open') pen.ball(dark, a * 0.86, b * 0.26, 0.05, 0.062);
  else if (mouth === 'sour') pen.arc(dark, 0.03, a * 0.76, b * 0.5, 0.08, 1.15 * Math.PI, 1.8 * Math.PI);
  else pen.arc(dark, 0.03, a * 0.74, b * 0.12, 0.1, 0.25 * Math.PI, 0.85 * Math.PI);
}

/** The arm of a fish is its fin */
const fin = (pen: Pen, color: string, from: Dot, to: Dot) => pen.limb(color, [from, elbow(from, to, 0.2, 0.2, 1), to], [0.09, 0.08, 0.1]);

function bag(pen: Pen, color: string, trim: string, x: number, y: number, s = 1) {
  pen.at(x, y, s, (p) => {
    p.arc(p.look.pale, 0.03, 0, 0.02, 0.09, Math.PI, TAU);
    p.box(color, -0.16, 0.02, 0.32, 0.32, 0.03);
    p.poly(trim, [[-0.09, 0.18], [0.02, 0.1], [0.02, 0.26]], 0.004);
    p.ball(trim, 0.03, 0.18, 0.075, 0.05);
  });
}

interface Shop {
  pen: Pen;
  goods: Goods;
  fish: (n: number, change?: Partial<Swimmer>) => Swimmer;
  tone: (n: number) => string;
  wood: string;
}

/** Stripes over a counter of wood */
function counter(pen: Pen, wood: string, x: number, y: number, w: number, a: string, b: string) {
  pen.box(wood, x, y, w, 0.34, 0.03);
  const n = Math.round(w / 0.16);
  for (let i = 0; i < n; i++) pen.flat(i % 2 ? a : b, x + (i * w) / n, y + 0.1, w / n, 0.2);
  pen.box(light(pen.look, wood, 0.3), x - 0.05, y - 0.03, w + 0.1, 0.09, 0.02);
}

const SCENES: readonly ((shop: Shop) => void)[] = [
  // The worm works at the till and is very polite
  ({ pen, fish, tone, wood }) => {
    swimmer(pen, fish(0, { shape: 0, look: 0.4 }));
    pen.at(1.0, 0.1, 1, (p) => {
      const pink = near(p.look, 350, 0.66);
      p.limb(pink, [[0.18, 0.22], [0.24, -0.1], [0.1, -0.3], [0.12, -0.5]], [0.19, 0.18, 0.18, 0.19]);
      for (const y of [-0.02, -0.18]) p.line(deep(p.look, pink, 0.25), 0.022, [0.1, y - 0.03], [0.26, y]);
      p.ball(pink, 0.1, -0.52, 0.13);
      p.form(tone(1), (c) => {
        c.arc(0.1, -0.56, 0.14, Math.PI, TAU);
        c.lineTo(-0.12, -0.54);
        c.closePath();
      });
      for (const x of [0.02, 0.13]) p.disc(p.look.ink, x, -0.5, 0.022);
      p.arc(p.look.ink, 0.022, 0.07, -0.47, 0.05, 0.2 * Math.PI, 0.8 * Math.PI);
      counter(p, wood, -0.42, 0.08, 0.9, tone(2), p.look.pale);
      p.box(tone(3), -0.36, -0.14, 0.34, 0.2, 0.03);
      p.poly(tone(3), [[-0.32, -0.14], [-0.28, -0.3], [-0.1, -0.3], [-0.06, -0.14]]);
      p.box(p.look.pale, -0.27, -0.27, 0.16, 0.08, 0.01);
      for (let i = 0; i < 3; i++) p.disc(p.look.pale, -0.28 + i * 0.09, -0.05, 0.028);
    });
  },
  // This lure is sold as jewellery. She takes it
  ({ pen, fish, tone, goods }) => {
    const lady = fish(0, { shape: 2, look: -0.1 });
    swimmer(pen, lady, (p) => {
      for (let i = 0; i < 6; i++) p.ball(goods.white, 0.16 - i * i * 0.004, -0.33 + i * 0.13, 0.05);
      p.at(0.14, 0.42, 0.5, (q) => GOODS[4]({ ...goods, pen: q }));
    });
    pen.ball(tone(2), 0.24, -0.44, 0.34, 0.07, 0.35);
    pen.blob(tone(2), [[0.06, -0.5], [0.12, -0.72], [0.36, -0.68], [0.42, -0.4]]);
    pen.at(0.98, 0.04, 1, (p) => {
      p.line(goods.steel, 0.045, [0, 0.2], [0, 0.42]);
      p.box(goods.steel, -0.16, 0.4, 0.32, 0.06, 0.02);
      p.ball(tone(3), 0, -0.08, 0.27, 0.35);
      p.ball(lerpColor(near(p.look, 200, 0.76), p.look.pale, 0.45), 0, -0.08, 0.2, 0.28);
      p.at(0, -0.04, 0.3, (q) => swimmer(q, lady), 0, true);
    });
  },
  // The pike tries on feathers: does it make him look dangerous?
  ({ pen, fish, tone, goods }) => {
    swimmer(pen, fish(0, { shape: 3, print: 1, mouth: 'smile' }), (p) => {
      for (let i = 0; i < 6; i++) p.at(0.2 + i * 0.045, -0.14, 1, (q) => {
        q.blob([tone(1), tone(2), tone(3)][i % 3], [[-0.04, 0.02], [-0.1, -0.24], [-0.02, -0.5], [0.08, -0.44], [0.09, -0.2], [0.04, 0.02]]);
        q.disc(goods.white, 0, -0.38, 0.035);
      }, -0.95 + i * 0.28);
      p.line(tone(2), 0.07, [0.14, -0.17], [0.54, -0.15]);
      p.line(goods.white, 0.02, [0.16, -0.17], [0.52, -0.15]);
    });
    bag(pen, tone(3), goods.white, -0.12, 0.17, 0.9);
  },
  // The hooks are kept behind glass, and quite right
  ({ pen, fish, goods, tone }) => {
    swimmer(pen, fish(0, { shape: 0, mouth: 'open', look: 0 }));
    pen.at(0.98, 0, 1, (p) => {
      p.box(tone(2), -0.38, -0.46, 0.76, 0.96, 0.05);
      p.flat(lerpColor(near(p.look, 200, 0.78), p.look.pale, 0.4), -0.31, -0.39, 0.62, 0.72);
      for (const [x, y] of [[-0.12, -0.14], [0.18, -0.14], [-0.12, 0.2], [0.18, 0.2]]) hook(p, p.look.ink, x, y, 0.95);
      p.poly(withAlpha('#ffffff', 0.4), [[-0.31, 0.1], [0.05, -0.39], [0.2, -0.39], [-0.31, 0.32]], 0);
      p.box(tone(3), -0.09, 0.32, 0.18, 0.15, 0.02);
      p.arc(goods.steel, 0.035, 0, 0.32, 0.06, Math.PI, TAU);
    });
  },
  // Mother with shopping, and three who want everything
  ({ pen, fish, tone, goods }) => {
    pen.at(0.28, -0.1, 1, (p) => {
      swimmer(p, fish(0, { shape: 0 }));
      fin(p, fish(0).fin, [0.1, 0.12], [0.26, 0.26]);
      bag(p, tone(1), goods.white, 0.28, 0.26, 0.85);
    });
    for (const [i, x, y] of [[0, -0.66, -0.3], [1, -0.82, 0.12], [2, -0.4, 0.36]]) pen.at(x, y, 0.42, (p) => swimmer(p, fish(i + 1, { shape: [0, 2, 1][i], mouth: i === 1 ? 'open' : 'smile' })));
  },
  // A wobbler looks very much like a cousin
  ({ pen, fish, goods }) => {
    pen.at(-0.4, 0, 1, (p) => swimmer(p, fish(0, { shape: 1, mouth: 'open' })));
    pen.at(0.82, 0.02, 1.15, (p) => {
      p.line(goods.white, 0.025, [-0.36, 0], [-0.44, -0.7]);
      GOODS[0]({ ...goods, pen: p });
    });
  },
  // Too many bags is not possible
  ({ pen, fish, tone, goods }) => {
    swimmer(pen, fish(0, { shape: 1 }), (p) => {
      for (const x of [-0.34, -0.02, 0.28]) p.line(goods.white, 0.03, [x, -0.2], [x, 0.22]);
    });
    [-0.34, -0.02, 0.28].forEach((x, i) => bag(pen, tone(i + 1), goods.white, x, 0.16, 0.9));
  },
  // Two of them want the last bobber
  ({ pen, fish, goods }) => {
    pen.at(-0.78, 0, 0.9, (p) => swimmer(p, fish(0, { shape: 0, mouth: 'sour' })));
    pen.at(0.78, 0, 0.9, (p) => swimmer(p, fish(1, { shape: 2, mouth: 'sour' })), 0, true);
    pen.at(0.02, 0.04, 0.85, (p) => GOODS[2]({ ...goods, pen: p }));
  },
];

/** The shelf edges of the open box */
const TRAY = 1.18;
const LANE = 1.36;

// scheme-mode: semantic — bg tints the water and the lining, foregrounds the lures and the fish, the box stays dark wood
export const tackleBoxFish: PatternGenerator = {
  name: 'tackle-box-fish',
  displayName: 'Tackle Box Fish',
  description:
    'The fish have opened a shop in the tackle box and sell the bait back: a worm works at the till, one lure is sold as jewellery, a pike tries on feathers, and the hooks are kept behind glass.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const lureKinds = getParam(options, paramDefs, 'lureKinds');
    const shoppers = getParam(options, paramDefs, 'shoppers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.235, 60);
    const [slideX, slideY, first, stride, hue, firstGoods] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const lureAt = forkPlaces(rand);
    const grainAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0105);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    const wood = single ? by(0.26) : near(look, 22, 0.25);
    const rim = single ? by(0.42) : near(look, 26, 0.4);
    const inside = single ? by(0.14) : lerpColor(near(look, 24, 0.16), bg, 0.08);
    const water = single ? by(0.36) : lerpColor(near(look, 196, 0.36), bg, 0.1);
    const colors = Array.from({ length: Math.max(5, brights.length) }, (_, i) => toned(look, ring(brights, i + Math.floor(hue * brights.length)), single ? [0.9, 0.66, 0.78][i % 3] : [0.66, 0.58, 0.74][i % 3]));
    const steel = single ? by(0.72) : lerpColor(near(look, 210, 0.7), pale, 0.3);
    const white = lerpColor(pale, '#ffffff', 0.3);
    const HIGH = TRAY + LANE;
    const WIDE = 2.75;
    const cell = 0.98 * cellSize;
    const hop = pick([3, 5], stride);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];
    pen.flat(water, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (const row of repeats(offY, HIGH, halfY, HIGH)) {
      const top = offY + row * HIGH;
      if (top > halfY + 0.2 || top + HIGH < -halfY - 0.2) continue;
      // The open space between two trays: water over the boards of the box
      const lane = top + TRAY;
      for (let i = 0; i < 3; i++) {
        const [a, b] = rolls(grainAt(row, i), 2);
        const y = lane + 0.24 + i * 0.44;
        for (const x of repeats(offX + a * 1.4, 1.4, halfX, 1.4).map((n) => offX + a * 1.4 + n * 1.4)) pen.curve(lerpColor(water, pale, 0.13), 0.03, [[x, y], [x + 0.2, y - 0.05], [x + 0.45, y + 0.03], [x + 0.65 + b * 0.2, y]]);
      }
      pen.flat(withAlpha(ink, 0.3), -halfX - 0.1, lane, halfX * 2 + 0.2, 0.12);
    }
    for (const row of repeats(offY, HIGH, halfY, HIGH)) {
      const top = offY + row * HIGH;
      if (top > halfY + 0.2 || top + TRAY < -halfY - 0.2) continue;
      pen.box(wood, -halfX - 0.3, top, halfX * 2 + 0.6, TRAY, 0.02);
      pen.flat(rim, -halfX - 0.3, top + 0.015, halfX * 2 + 0.6, 0.055);
      pen.flat(rim, -halfX - 0.3, top + TRAY - 0.07, halfX * 2 + 0.6, 0.055);
      const shift = offX * 0.7 + wrapIndex(row, 2) * cell * 0.5;
      for (const col of repeats(shift, cell, halfX, cell)) {
        const x = shift + col * cell;
        const [turn, tint, flip] = rolls(lureAt(row, col), 3);
        const hole = (c: Ctx) => c.roundRect(x - cell / 2 + 0.05, top + 0.12, cell - 0.1, TRAY - 0.24, 0.07);
        const lining = wrapIndex(col + row, 3) === 0 ? lerpColor(inside, ring(colors, col + row), single ? 0.1 : 0.22) : inside;
        pen.form(lining, hole);
        pen.flat(withAlpha('#000000', 0.22), x - cell / 2 + 0.06, top + 0.13, cell - 0.12, 0.07);
        const own = Math.floor(tint * 5);
        const safe = (n: number) => distinct(lining, [ring(colors, own + n), ring(colors, own + n + 1), white], 90);
        pen.at(x, top + TRAY / 2 + 0.02, Math.min(1.12, 0.98 * cellSize + 0.1), (p) => GOODS[wrapIndex(col * 4 + row * 7 + Math.floor(firstGoods * 15), 15) % lureKinds]({
          pen: p, a: safe(0), b: safe(1), c: safe(2), white, steel,
        }), (turn - 0.5) * 0.3, flip < 0.5);
      }
    }
    for (const row of repeats(offY, HIGH, halfY, HIGH)) {
      const middle = offY + row * HIGH + TRAY + LANE / 2;
      if (middle - 1 > halfY || middle + 1 < -halfY) continue;
      const shift = offX + wrapIndex(row, 2) * WIDE * 0.5;
      for (const col of repeats(shift, WIDE, halfX, WIDE * 0.7)) {
        const [here, flip, tint, up, printRoll] = rolls(placeAt(row, col), 5);
        if (here >= shoppers) continue;
        const serial = wrapIndex(col + row * hop + Math.floor(first * SCENES.length), SCENES.length);
        const own = Math.floor(tint * 6);
        const tone = (n: number) => distinct(water, [ring(colors, own + n), ring(colors, own + n + 1), ring(colors, own + n + 2), white], 80);
        const mirrored = flip < 0.5;
        const centre = [0.36, 0.3, 0, 0.36, 0, 0, 0, 0][serial];
        pen.at(shift + col * WIDE + (mirrored ? centre : -centre), middle + (up - 0.5) * 0.1 - 0.02, 1.12, (p) => SCENES[serial]({
          pen: p,
          tone,
          wood: rim,
          goods: { pen: p, a: tone(1), b: tone(2), c: tone(3), white, steel },
          fish: (n, change = {}) => {
            const color = tone(n);
            return {
              color,
              mark: distinct(color, [tone(n + 2), tone(n + 1), deep(look, color, 0.4)], 60),
              belly: lerpColor(color, white, 0.62),
              fin: distinct(color, [tone(n + 1), tone(n + 2), light(look, color, 0.4)], 50),
              shape: 0,
              print: Math.floor(printRoll * 5 + n * 2) % 5,
              ...change,
            };
          },
        }), 0, mirrored);
      }
    }
    ctx.restore();
  },
};
