import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stoneSize', label: 'Stone Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dotColours', label: 'Dot Colours', min: 1, max: 7, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.5, max: 1, step: 0.05, defaultValue: 0.95 },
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
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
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

// ── Paints ─────────

/** Named tones. A palette with one colour gets steps between dark and light instead. */
interface Paints {
  red: string;
  orange: string;
  coral: string;
  gold: string;
  lime: string;
  green: string;
  teal: string;
  blue: string;
  plum: string;
  pink: string;
  brown: string;
  wood: string;
  cream: string;
  white: string;
  grey: string;
  line: string;
  /** Strong tones for clothes and paint, next to each other always different */
  gay: readonly string[];
}

function paintsOf(look: Look): Paints {
  const { ink, pale, single } = look;
  const tone = (hue: number, level: number, alone: number) => (single ? lerpColor(ink, pale, alone) : near(look, hue, level));
  const white = single ? pale : lerpColor(pale, '#ffffff', 0.45);
  const [red, gold, blue, green, plum, coral, teal] = [tone(4, 0.5, 0.42), tone(44, 0.72, 0.82), tone(212, 0.4, 0.3), tone(140, 0.46, 0.55), tone(300, 0.42, 0.36), tone(18, 0.66, 0.7), tone(180, 0.56, 0.62)];
  return {
    red,
    orange: tone(22, 0.62, 0.66),
    coral,
    gold,
    lime: tone(80, 0.7, 0.78),
    green,
    teal,
    blue,
    plum,
    pink: tone(350, 0.72, 0.74),
    brown: tone(22, 0.34, 0.3),
    wood: tone(32, 0.56, 0.58),
    cream: single ? lerpColor(ink, pale, 0.92) : lerpColor(near(look, 42, 0.88), pale, 0.5),
    white,
    grey: lerpColor(ink, pale, 0.52),
    line: single ? ink : lerpColor(ink, near(look, 20, 0.2), 0.3),
    gay: [red, gold, blue, coral, green, white, plum, teal],
  };
}
type Box = readonly [number, number, number, number];

/** Fills a box with a bold design; `size` is one repeat. Use it inside a clip. */
function clothFill(pen: Pen, design: number, [x0, y0, x1, y1]: Box, size: number, base: string, mark: string, second: string) {
  const { ctx } = pen;
  pen.flat(base, x0, y0, x1 - x0, y1 - y0);
  const [c0, c1, r0, r1] = [Math.floor(x0 / size), Math.ceil(x1 / size), Math.floor(y0 / size), Math.ceil(y1 / size)];
  const paint = (color: string, trace: (x: number, y: number, odd: boolean) => void) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) trace(c * size, r * size, wrap(r + c, 2) === 1);
    ctx.fill();
  };
  const spot = (x: number, y: number, r: number) => {
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  };
  const rhomb = (x: number, y: number, w: number, h: number) => {
    ctx.moveTo(x, y - h);
    ctx.lineTo(x + w, y);
    ctx.lineTo(x, y + h);
    ctx.lineTo(x - w, y);
    ctx.closePath();
  };
  const bands = (color: string, from: number, high: number, trace: (y: number) => void) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = high * size;
    ctx.lineJoin = 'miter';
    ctx.lineCap = 'butt';
    ctx.beginPath();
    for (let r = r0 - 1; r <= r1; r++) trace((r + from) * size);
    ctx.stroke();
  };
  const s = size;
  if (design === 0) {
    paint(mark, (x) => ctx.rect(x, y0, s * 0.5, y1 - y0));
    paint(second, (x) => ctx.rect(x + s * 0.68, y0, s * 0.12, y1 - y0));
  } else if (design === 1) paint(mark, (x, y, odd) => odd && ctx.rect(x, y, s, s));
  else if (design === 2) paint(mark, (x, y) => spot(x + (wrap(Math.round(y / s), 2) ? s * 0.5 : 0), y, s * 0.3));
  else if (design === 3) {
    for (const [color, from] of [[mark, 0.2], [second, 0.7]] as const) bands(color, from, 0.24, (y) => {
      for (let c = c0 * 2; c <= c1 * 2 + 1; c++) ctx[c === c0 * 2 ? 'moveTo' : 'lineTo']((c * s) / 2, y + (wrap(c, 2) ? s * 0.4 : 0));
    });
  } else if (design === 4) {
    paint(mark, (x, y, odd) => odd && rhomb(x, y, s, s));
    paint(second, (x, y, odd) => odd && rhomb(x, y, s * 0.4, s * 0.4));
  } else if (design === 5) {
    paint(mark, (x, y, odd) => {
      if (odd) for (let i = 0; i < 5; i++) spot(...polar(s * 0.34, i * 1.257, x, y), s * 0.27);
    });
    paint(second, (x, y, odd) => spot(x, y, odd ? s * 0.22 : s * 0.12));
  } else if (design === 6) {
    paint(mark, (_x, y) => ctx.rect(x0, y, x1 - x0, s * 0.45));
    paint(second, (_x, y) => ctx.rect(x0, y + s * 0.64, x1 - x0, s * 0.14));
  } else if (design === 7) {
    for (const [color, r] of [[mark, 0.5], [base, 0.36], [second, 0.2]] as const) paint(color, (x, y) => {
      const left = x + (wrap(Math.round(y / s), 2) ? s * 0.5 : 0);
      ctx.moveTo(left + s * r, y);
      ctx.arc(left, y, s * r, 0, Math.PI);
    });
  } else if (design === 8) {
    paint(withAlpha(mark, 0.6), (x) => ctx.rect(x, y0, s * 0.45, y1 - y0));
    paint(withAlpha(mark, 0.6), (_x, y) => ctx.rect(x0, y, x1 - x0, s * 0.45));
    paint(second, (x) => ctx.rect(x + s * 0.68, y0, s * 0.1, y1 - y0));
    paint(second, (_x, y) => ctx.rect(x0, y + s * 0.68, x1 - x0, s * 0.1));
  } else if (design === 9) {
    paint(mark, (x, y) => {
      ctx.moveTo(x, y + s * 0.92);
      ctx.lineTo(x + s * 0.5, y + s * 0.1);
      ctx.lineTo(x + s, y + s * 0.92);
      ctx.closePath();
    });
    paint(second, (x, y) => spot(x + s * 0.5, y + s * 0.68, s * 0.13));
  } else if (design === 10) {
    for (const [color, from, high] of [[mark, 0.25, 0.3], [second, 0.72, 0.12]] as const) bands(color, from, high, (y) => {
      ctx.moveTo(c0 * s, y);
      for (let c = c0; c <= c1; c++) ctx.bezierCurveTo((c + 0.3) * s, y - s * 0.36, (c + 0.7) * s, y + s * 0.36, (c + 1) * s, y);
    });
  } else if (design === 11) {
    for (const [color, r] of [[mark, 0.62], [base, 0.44], [second, 0.26]] as const) paint(color, (x, y, odd) => odd && spot(x, y, s * r));
  } else if (design === 12) {
    paint(mark, (x, y, odd) => {
      if (!odd) return;
      for (const side of [-1, 1]) {
        ctx.moveTo(x, y + s * 0.5);
        ctx.quadraticCurveTo(x + side * s * 0.7, y + s * 0.3, x + side * s * 0.6, y - s * 0.5);
        ctx.quadraticCurveTo(x + side * s * 0.05, y - s * 0.3, x, y + s * 0.5);
      }
    });
    paint(second, (x, y, odd) => spot(x, y - (odd ? s * 0.45 : 0), s * 0.14));
  } else {
    paint(mark, (x, y, odd) => {
      if (!odd) return;
      ctx.moveTo(x, y + s * 0.55);
      ctx.bezierCurveTo(x - s, y - s * 0.1, x - s * 0.4, y - s * 0.7, x, y - s * 0.22);
      ctx.bezierCurveTo(x + s * 0.4, y - s * 0.7, x + s, y - s * 0.1, x, y + s * 0.55);
    });
    paint(second, (x, y, odd) => !odd && spot(x, y, s * 0.13));
  }
}

/** Base, mark and second colour of the k-th cloth */
function clothTones({ gay, white, line }: Paints, k: number, shift: number): readonly [string, string, string] {
  const at = (i: number) => gay[wrap(i, gay.length)];
  const base = at(k + shift);
  const mark = distinct(base, [at(k * 3 + shift + 1), at(k + shift + 2), white, line], 100);
  return [base, mark, distinct(mark, [at(k * 5 + shift + 3), white, line], 90)];
}

/** Places of the dots for each number, in halves of a square */
const DOTS: readonly (readonly Dot[])[] = [
  [],
  [[0, 0]],
  [[-0.5, -0.5], [0.5, 0.5]],
  [[-0.56, -0.56], [0, 0], [0.56, 0.56]],
  [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]],
  [[-0.56, -0.56], [0.56, -0.56], [0, 0], [-0.56, 0.56], [0.56, 0.56]],
  [[-0.5, -0.62], [0.5, -0.62], [-0.5, 0], [0.5, 0], [-0.5, 0.62], [0.5, 0.62]],
];

type Role = 'guest' | 'loud' | 'blank' | 'left' | 'right' | 'small' | 'away';

interface Stone {
  body: string;
  dots: (n: number) => string;
  top: number;
  low: number;
  role: Role;
  roll: number;
  drink: string;
}

const WIDE = 0.6;
const HALF = 0.29;

/** A domino, about 1.5 high, standing on y = 0. Its face sits between the two numbers. */
function domino(pen: Pen, { body, dots, top, low, role, roll, drink }: Stone, paints: Paints) {
  const { look } = pen;
  const { red, line, white, gold, pink } = paints;
  const dark = distinct(body, [line, white], 110);
  const limb = distinct(body, [lerpColor(body, look.ink, 0.45), white], 40);
  const lean = role === 'left' ? 0.045 : role === 'right' ? -0.045 : role === 'loud' ? Math.sin(roll * 9) * 0.06 : (roll - 0.5) * 0.08;
  pen.at(0, 0, 1, (p) => {
    const arm = (s: number, elbow0: Dot, hand: Dot) => {
      p.limb(limb, [[s * 0.25, -0.62], elbow0, hand], [0.036, 0.034, 0.03]);
      p.ball(limb, hand[0], hand[1], 0.05);
    };
    if (role === 'loud') {
      arm(-1, [-0.36, -0.86], [-0.34, -1.16]);
      arm(1, [0.36, -0.86], [0.33, -1.14]);
      p.at(0.33, -1.2, 1, (q) => {
        q.form(drink, (c) => {
          c.moveTo(-0.07, -0.16);
          c.lineTo(0.07, -0.16);
          c.quadraticCurveTo(0.06, -0.02, 0, 0);
          c.quadraticCurveTo(-0.06, -0.02, -0.07, -0.16);
        });
        for (const [x, y] of [[-0.1, -0.24], [0.04, -0.27], [0.12, -0.2]]) q.disc(drink, x, y, 0.024);
      }, 0.3);
    }
    // The stone has a side, so it looks thick
    p.box(lerpColor(body, look.ink, 0.3), -HALF + 0.04, -1.5 + 0.03, HALF * 2, 1.5, 0.1);
    p.box(body, -HALF, -1.5, HALF * 2, 1.5, 0.1);
    for (const [n, y] of [[top, -1.2], [low, -0.32]] as const) for (const [x, v] of DOTS[n]) p.ball(dots(n), x * 0.27, y + v * 0.27, n === 6 ? 0.062 : 0.074, undefined, 0, 0.012);
    const y = -0.76;
    p.line(withAlpha(dark, 0.4), 0.018, [-HALF + 0.03, -0.92], [HALF - 0.03, -0.92]);
    p.line(withAlpha(dark, 0.4), 0.018, [-HALF + 0.03, -0.6], [HALF - 0.03, -0.6]);
    const cheek = lerpColor(body, look.single ? look.ink : red, role === 'left' || role === 'right' ? 0.6 : 0.3);
    const shut = role === 'loud' || role === 'left' || role === 'right' || roll > 0.7;
    const gaze = role === 'guest' ? (roll * 5 % 1 - 0.5) * 0.05 : 0;
    for (const s of [-1, 1]) {
      p.disc(cheek, s * 0.2, y + 0.06, role === 'left' || role === 'right' ? 0.066 : 0.045, role === 'left' || role === 'right' ? 0.05 : 0.035);
      if (shut) p.arc(dark, 0.024, s * 0.11, y, 0.04, Math.PI, TAU);
      else {
        p.disc(dark, s * 0.11 + gaze, y - 0.01, 0.03, 0.04);
        if (role === 'blank') p.line(dark, 0.02, [s * 0.07, y - 0.075], [s * 0.15, y - 0.07]);
      }
    }
    if (role === 'loud') {
      p.ball(look.ink, 0, y + 0.07, 0.075, 0.066);
      p.disc(pink, 0, y + 0.105, 0.045, 0.026);
    } else if (role === 'blank') p.line(dark, 0.022, [-0.04, y + 0.07], [0.04, y + 0.07]);
    else if (roll < 0.2) p.disc(dark, 0, y + 0.07, 0.026, 0.03);
    else p.arc(dark, 0.022, 0, y + 0.035, 0.05, 0.2, Math.PI - 0.2);
    // Napkins, bows and hats
    if (role === 'guest' || role === 'small') {
      if (roll < 0.3) {
        p.poly(red, [[-0.12, -0.6], [0, -0.55], [-0.12, -0.49]]);
        p.poly(red, [[0.12, -0.6], [0, -0.55], [0.12, -0.49]]);
      } else if (roll < 0.5) p.limb(gold, [[-0.18, -1.5], [0, -1.57], [0.18, -1.5]], [0.03, 0.07, 0.03]);
      else if (roll < 0.66) {
        p.box(line, -0.14, -1.76, 0.28, 0.24, 0.02);
        p.box(line, -0.23, -1.55, 0.46, 0.05, 0.02);
        p.flat(red, -0.135, -1.61, 0.27, 0.05);
      }
    }
    if (role === 'left') arm(1, [0.32, -0.5], [0.34, -0.42]);
    if (role === 'right') arm(-1, [-0.32, -0.5], [-0.34, -0.42]);
  }, lean);
}

const DOWN = 2.3;
/** Seats from one corner of the table to the next */
const BLOCK = 5;
const STEP = 0.42;

// scheme-mode: semantic — bg tints the dining room, all foreground colours are stones and cloth
export const dominoFamilyDinner: PatternGenerator = {
  name: 'domino-family-dinner',
  displayName: 'Domino Family Dinner',
  description:
    'The dominoes are invited for dinner and sit by number. The double six is loud, the blank one says nothing all evening, two ends match and blush, and a small one has been put on a cushion.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stoneSize = getParam(options, paramDefs, 'stoneSize');
    const dotColours = Math.round(getParam(options, paramDefs, 'dotColours'));
    const guests = getParam(options, paramDefs, 'guests');

    const look = lookOf(bg, fgColors);
    const { night, single, ink, pale } = look;
    const paints = paintsOf(look);
    const { red, gold, green, blue, teal, orange, plum, white, line, wood, cream, pink } = paints;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.23, 66) * stoneSize;
    const [slideX, slideY, first, firstTone] = rolls(forkRand(rand), 4);
    const seatAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const room = single ? lerpColor(bg, night ? pale : ink, 0.24) : lerpColor(near(look, 160, night ? 0.2 : 0.42), bg, night ? 0.24 : 0.12);
    const leaf = lerpColor(room, night ? pale : white, 0.14);
    pen.flat(room, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    // Wallpaper
    pen.form(leaf, (c) => {
      for (let i = Math.floor(-halfX / 0.45); i * 0.45 < halfX + 0.45; i++) for (let k = Math.floor(-halfY / 0.5); k * 0.5 < halfY + 0.5; k++) {
        const [x, y] = [(i + wrap(k, 2) * 0.5) * 0.45, k * 0.5];
        c.moveTo(x, y - 0.13);
        c.quadraticCurveTo(x + 0.13, y, x, y + 0.13);
        c.quadraticCurveTo(x - 0.13, y, x, y - 0.13);
      }
    }, 0);
    const [offX, offY] = [(slideX - 0.5) * WIDE * 4, (slideY - 0.5) * DOWN];
    const colours = [red, blue, gold, green, plum, orange, teal];
    const tones = [white, line, cream, red, white, blue, gold, line, white, green];

    for (let row = Math.floor((-halfY - offY) / DOWN); row * DOWN + offY - DOWN - 0.6 < halfY; row++) {
      const base = row * DOWN + offY;
      const shift = offX + row * 1.13;
      const [c0, c1] = [Math.floor((-halfX - shift) / WIDE) - 1, Math.ceil((halfX - shift) / WIDE) + 1];
      const [b0, b1] = [Math.floor(c0 / BLOCK) - 1, Math.floor(c1 / BLOCK) + 1];
      /** Height of the table: it winds, one part up, one part down */
      const level = (block: number) => base - 0.52 - (wrap(block + row, 2) ? STEP : 0);
      const cloth = distinct(room, [clothTones(paints, row * 3, Math.floor(firstTone * 8))[0], white, line], 60);
      const mark = distinct(cloth, [white, gold, line], 90);
      const start = row * 11 + Math.floor(first * 80);

      for (let block = b0; block <= b1; block++) {
        const top = level(block);
        const left = shift + block * BLOCK * WIDE;
        // Chairs, then the family
        const seats = Array.from({ length: BLOCK }, (_, k) => k);
        const loud = (k: number) => Number(wrap(block * BLOCK + k + start, 13) === 3);
        // The loud one needs room for its arms
        for (const k of seats.sort((a, b) => loud(a) - loud(b))) {
          const col = block * BLOCK + k;
          if (col < c0 || col > c1) continue;
          const [roll, come, size, tone] = rolls(seatAt(row, col), 4);
          const x = left + (k + 0.5) * WIDE;
          const seat = wrap(col + start, 13);
          const role: Role = seat === 3 ? 'loud' : seat === 6 ? 'blank' : seat === 8 ? 'left' : seat === 9 ? 'right' : seat === 11 ? 'small' : seat !== 7 && seat !== 10 && come > guests ? 'away' : 'guest';
          pen.box(lerpColor(wood, ink, 0.2), x - 0.24, top - 0.94, 0.48, 0.94, [0.2, 0.2, 0, 0]);
          pen.box(lerpColor(room, ink, 0.2), x - 0.17, top - 0.86, 0.34, 0.8, [0.14, 0.14, 0, 0], 0);
          for (const dx of [-0.07, 0.07]) pen.line(lerpColor(wood, ink, 0.2), 0.03, [x + dx, top - 0.86], [x + dx, top]);
          if (role === 'away') continue;
          const [n, m] = [wrap(col * 2 + start + Math.floor(roll * 3), 7), wrap(col + start * 3, 7)];
          const pair = wrap(Math.floor((col + start) / 13) + row, 5) + 1;
          const body = role === 'blank' ? white : role === 'loud' ? distinct(room, [red, line], 50) : distinct(room, [tones[wrap(col * 3 + row + Math.floor(tone * 2), tones.length)], white, line], 60);
          const stone: Stone = {
            body,
            dots: (number) => distinct(body, [colours[wrap(number, dotColours)], contrastRatio(body, ink) > contrastRatio(body, pale) ? line : white], 95),
            top: role === 'loud' ? 6 : role === 'blank' ? 0 : role === 'right' ? wrap(pair + 2, 7) : n,
            low: role === 'loud' ? 6 : role === 'blank' ? 0 : role === 'left' || role === 'right' ? pair : m,
            role, roll, drink: gold,
          };
          if (role === 'small') {
            for (const [k2, color] of [red, gold].entries()) pen.at(x, top - 0.02 - k2 * 0.15, 1, (p) => {
              p.blob(distinct(room, [color, white], 40), [[-0.29, 0.02], [-0.25, -0.13], [0.25, -0.13], [0.29, 0.02], [0, 0.04]]);
              for (const s of [-1, 1]) p.disc(gold, s * 0.29, -0.05, 0.035);
            });
            pen.at(x, top - 0.28, 0.68, (p) => domino(p, stone, paints), 0, false, 0.02);
          } else pen.at(x + (role === 'left' ? -0.03 : role === 'right' ? 0.03 : 0), top + 0.1, 0.95 + size * 0.1, (p) => domino(p, stone, paints));
          if (role === 'left') pen.blob(red, [[x + 0.3, top - 1.5], [x + 0.16, top - 1.64], [x + 0.23, top - 1.74], [x + 0.3, top - 1.68], [x + 0.37, top - 1.74], [x + 0.44, top - 1.64]]);
          if (role === 'loud') for (const s of [-1, 1]) for (const a of [-0.3, 0.1]) {
            const [px, py] = polar(0.42, s > 0 ? a : Math.PI - a, x, top - 0.72);
            const [qx, qy] = polar(0.52, s > 0 ? a : Math.PI - a, x, top - 0.72);
            pen.line(gold, 0.03, [px, py], [qx, qy]);
          }
        }
      }
      // The table goes round its corners like a chain of dominoes
      for (let block = b0; block <= b1; block++) {
        const top = level(block);
        const left = shift + block * BLOCK * WIDE;
        const long = BLOCK * WIDE;
        const low = wrap(block + row, 2) === 0;
        // Shoes under the table
        for (let k = 0; k < BLOCK; k++) {
          const x = left + (k + 0.5) * WIDE;
          const floor = top + 0.52;
          const [swing, tone] = rolls(seatAt(row, block * BLOCK + k, 2), 2);
          for (const s of [-1, 1]) {
            pen.line(lerpColor(room, ink, 0.6), 0.034, [x + s * 0.08, top + 0.3], [x + s * 0.09 + (swing - 0.5) * 0.06, floor - 0.05]);
            pen.ball(distinct(room, [pick(colours, tone), white, line], 60), x + s * 0.12 + (swing - 0.5) * 0.06, floor - 0.04, 0.085, 0.046);
          }
        }
        const hem = 0.33;
        const drape = (c: Ctx) => {
          c.moveTo(left, top);
          c.lineTo(left + long, top);
          c.lineTo(left + long, top + hem);
          for (let k = BLOCK * 2 - 1; k >= 0; k--) c.quadraticCurveTo(left + (k + 0.5) * WIDE * 0.5, top + hem + 0.1, left + k * WIDE * 0.5, top + hem);
          c.closePath();
        };
        pen.form(lerpColor(cloth, ink, 0.1), drape);
        pen.clip(drape, () => {
          clothFill(pen, [8, 0, 1, 2, 4][wrap(row, 5)], [left, top, left + long, top + 0.5], 0.17, lerpColor(cloth, ink, 0.1), mark, lerpColor(cloth, gold, 0.5));
          for (let k = 0; k < BLOCK * 2; k++) pen.flat(withAlpha(ink, 0.13), left + k * WIDE * 0.5, top, 0.05, 0.6);
          pen.line(mark, 0.03, [left, top + hem - 0.03], [left + long, top + hem - 0.03]);
        });
        pen.box(cloth, left - (low ? 0 : 0.07), top - 0.15, long + (low ? 0 : 0.14), 0.19, 0.05);
        if (low) for (const x of [left, left + long]) pen.box(cloth, x - 0.07, top - STEP - 0.15, 0.14, STEP + 0.19, 0.04);
        // Plates, soup, candles
        for (let k = 0; k < BLOCK; k++) {
          const x = left + (k + 0.5) * WIDE;
          const [what, tone] = rolls(seatAt(row, block * BLOCK + k, 3), 2);
          const y = top - 0.08;
          const plate = distinct(cloth, [white, pink, line], 50);
          pen.ball(plate, x, y, 0.19, 0.055);
          if (what < 0.4) {
            pen.form(distinct(cloth, [pick(colours, tone), white], 50), (c) => {
              c.moveTo(x - 0.14, y - 0.08);
              c.lineTo(x + 0.14, y - 0.08);
              c.quadraticCurveTo(x + 0.11, y + 0.04, x, y + 0.04);
              c.quadraticCurveTo(x - 0.11, y + 0.04, x - 0.14, y - 0.08);
            });
            pen.ball(orange, x, y - 0.08, 0.14, 0.035);
          } else if (what < 0.7) {
            pen.blob(paints.brown, [[x - 0.12, y], [x - 0.08, y - 0.12], [x + 0.06, y - 0.13], [x + 0.12, y]]);
            pen.limb(white, [[x + 0.1, y - 0.06], [x + 0.18, y - 0.13]], [0.02, 0.024]);
          } else for (const [dx, dy, color] of [[-0.06, 0, green], [0.06, 0, red], [0, -0.05, gold]] as const) pen.ball(color, x + dx, y - 0.03 + dy, 0.055);
          if (k % 2 === 1) {
            const cx = left + (k + 1) * WIDE;
            pen.box(distinct(cloth, [white, line], 50), cx - 0.026, y - 0.27, 0.052, 0.27);
            pen.ball(gold, cx, y, 0.07, 0.026);
            pen.disc(withAlpha(gold, 0.3), cx, y - 0.34, 0.12);
            pen.blob(gold, [[cx, y - 0.43], [cx + 0.036, y - 0.33], [cx, y - 0.28], [cx - 0.036, y - 0.33]]);
          }
        }
      }
    }
    ctx.restore();
  },
};
