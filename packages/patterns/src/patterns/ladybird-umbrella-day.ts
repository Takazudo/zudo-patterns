import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'beetleSize', label: 'Beetle Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'spotCounts', label: 'Spot Counts', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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

/** One open wing case, half of the umbrella. The hinge is above the head at 0, -0.62. */
const traceCase = (s: number) => (c: Ctx) => {
  c.moveTo(s * 0.012, -1.02);
  c.bezierCurveTo(s * 0.34, -1.06, s * 0.55, -0.84, s * 0.57, -0.56);
  c.quadraticCurveTo(s * 0.48, -0.66, s * 0.385, -0.575);
  c.quadraticCurveTo(s * 0.29, -0.69, s * 0.2, -0.6);
  c.quadraticCurveTo(s * 0.1, -0.72, s * 0.012, -0.66);
  c.closePath();
};

/** Places for the dots on one wing case, the best first */
const DOTS: readonly Dot[] = [[0.2, -0.84], [0.4, -0.72], [0.09, -0.95], [0.12, -0.72], [0.33, -0.9], [0.29, -0.7], [0.48, -0.66], [0.21, -0.985]];

type Print = 'dots' | 'rings' | 'hearts' | 'checks' | 'stripes' | 'flowers' | 'stars';

function wingCase(pen: Pen, s: number, print: Print, base: string, mark: string, spots: number) {
  const { look } = pen;
  const trace = traceCase(s);
  pen.form(base, trace);
  pen.clip(trace, () => {
    const box: Box = s < 0 ? [-0.6, -1.06, 0, -0.5] : [0, -1.06, 0.6, -0.5];
    if (print === 'checks') clothFill(pen, 1, box, 0.13, base, mark, mark);
    else if (print === 'stripes') {
      for (let i = 0; i < 4; i++) pen.form(mark, (c) => {
        const [a, b] = [0.02 + i * 0.16, 0.1 + i * 0.16];
        c.moveTo(s * a * 0.4, -1.1);
        c.quadraticCurveTo(s * a * 1.1, -0.9, s * a, -0.5);
        c.lineTo(s * b, -0.5);
        c.quadraticCurveTo(s * b * 1.1, -0.9, s * b * 0.4, -1.1);
      }, 0);
    } else for (const [x, y] of DOTS.slice(0, spots)) {
      const r = spots > 5 ? 0.05 : 0.066;
      if (print === 'dots') pen.disc(mark, s * x, y, r);
      else if (print === 'rings') {
        pen.disc(mark, s * x, y, r * 1.1);
        pen.disc(base, s * x, y, r * 0.55);
      } else if (print === 'hearts') pen.form(mark, (c) => {
        c.moveTo(s * x, y + r * 1.1);
        c.bezierCurveTo(s * x - r * 2, y - r * 0.2, s * x - r * 0.8, y - r * 1.5, s * x, y - r * 0.4);
        c.bezierCurveTo(s * x + r * 0.8, y - r * 1.5, s * x + r * 2, y - r * 0.2, s * x, y + r * 1.1);
      }, 0);
      else {
        for (let i = 0; i < 5; i++) pen.disc(mark, ...polar(r * 0.62, i * 1.257 - 1.57, s * x, y), r * (print === 'flowers' ? 0.5 : 0.34));
        pen.disc(print === 'flowers' ? base : mark, s * x, y, r * 0.4);
      }
    }
    // Shade under the rim, light on top
    pen.stroke(withAlpha(look.ink, 0.18), 0.05, traceCase(s));
  });
  pen.curve(withAlpha(look.pale, 0.55), 0.018, [[s * 0.22, -0.985], [s * 0.38, -0.92], [s * 0.48, -0.81]]);
}

interface Beetle {
  print: Print;
  base: string;
  mark: string;
  left: number;
  right: number;
  boots: string;
  scarf: string;
  hat: 'none' | 'top' | 'bow' | 'lorgnette';
  feel: 'smile' | 'happy' | 'proud' | 'count';
  /** Where its hands are */
  hands: readonly [Dot, Dot];
}

function smallFace(pen: Pen, line: string, pink: string, feel: Beetle['feel'], turn = 0) {
  for (const s of [-1, 1]) {
    if (feel === 'happy' || feel === 'proud') pen.arc(line, 0.13, s * 0.36 + turn, feel === 'happy' ? 0.02 : -0.16, 0.2, feel === 'happy' ? Math.PI * 1.1 : 0.3, feel === 'happy' ? Math.PI * 1.9 : Math.PI - 0.3);
    else pen.disc(line, s * 0.36 + turn, feel === 'count' ? -0.18 : -0.06, 0.13, 0.17);
    pen.disc(pink, s * 0.66 + turn * 0.5, 0.26, 0.17, 0.12);
  }
  if (feel === 'count') pen.disc(line, turn, 0.42, 0.12, 0.13);
  else pen.arc(line, 0.12, turn, 0.18, 0.26, 0.4, Math.PI - 0.4);
}

function boot(pen: Pen, color: string, x: number, y: number, size: number, toe: number) {
  pen.at(x, y, size, (p) => {
    p.form(color, (c) => {
      c.moveTo(-0.34, -1);
      c.lineTo(0.34, -1);
      c.lineTo(0.36, -0.44);
      c.quadraticCurveTo(0.94, -0.4, 0.9, 0);
      c.lineTo(-0.38, 0);
      c.closePath();
    });
    p.flat(light(p.look, color, 0.45), -0.32, -0.94, 0.64, 0.2);
  }, 0, toe < 0, 0.12);
}

function drawBeetle(pen: Pen, { pink, cream, white, gold }: Paints, shell: string, beetle: Beetle) {
  const { look } = pen;
  const { print, base, mark, left, right, boots, scarf, hat, feel, hands } = beetle;
  // Thin wings hang below the cases like a lining
  for (const s of [-1, 1]) pen.ball(withAlpha(white, 0.42), s * 0.3, -0.5, 0.27, 0.13, s * 0.34, 0.01);
  for (const s of [-1, 1]) {
    pen.limb(shell, [[s * 0.07, -0.2], [s * 0.1, -0.06]], [0.034, 0.03]);
    boot(pen, boots, s * 0.1, 0, 0.1, s);
  }
  for (const s of [-1, 1]) pen.limb(shell, [[s * 0.13, -0.24], [s * 0.22, -0.2], [s * 0.15, -0.14]], [0.022, 0.02, 0.022]);
  const belly: readonly Dot[] = [[0, -0.46], [0.13, -0.38], [0.17, -0.24], [0.1, -0.12], [0, -0.1], [-0.1, -0.12], [-0.17, -0.24], [-0.13, -0.38]];
  pen.blob(shell, belly);
  pen.clip((c) => traceSmooth(c, belly), () => {
    for (const y of [-0.34, -0.26, -0.18]) pen.flat(light(look, shell, 0.36), -0.09, y, 0.18, 0.035, 0.017);
  });
  hands.forEach((hand, i) => pen.limb(shell, [[(i ? 1 : -1) * 0.12, -0.37], [(i ? 1 : -1) * 0.12 * 0.6 + hand[0] * 0.55, (hand[1] - 0.37) / 2 + 0.05], hand], [0.026, 0.024, 0.028]));
  for (const s of [-1, 1]) {
    pen.curve(shell, 0.018, [[s * 0.06, -0.63], [s * 0.13, -0.7], [s * 0.2, -0.68]]);
  }
  wingCase(pen, -1, print, base, mark, left);
  wingCase(pen, 1, print, base, mark, right);
  pen.limb(shell, [[0, -0.64], [0, -1.05]], [0.018, 0.018]);
  pen.ball(shell, 0, -1.06, 0.03);
  for (const s of [-1, 1]) {
    pen.curve(shell, 0.017, [[s * 0.05, -0.62], [s * 0.1, -0.7], [s * 0.18, -0.71]]);
    pen.disc(shell, s * 0.18, -0.71, 0.018);
  }
  pen.ball(shell, 0, -0.54, 0.145, 0.135);
  pen.ball(cream, 0, -0.52, 0.112, 0.1, 0, 0.01);
  pen.at(0, -0.525, 0.11, (p) => smallFace(p, look.ink, pink, feel));
  pen.blob(scarf, [[-0.12, -0.44], [0, -0.41], [0.12, -0.44], [0.11, -0.385], [0, -0.36], [-0.11, -0.385]]);
  if (hat === 'bow') for (const s of [-1, 1]) pen.poly(scarf, [[0, -0.4], [s * 0.1, -0.45], [s * 0.1, -0.33]]);
  if (hat === 'top') pen.at(0.02, -0.64, 0.12, (p) => {
    p.box(scarf, -0.6, -1.1, 1.2, 1.1, 0.1);
    p.flat(gold, -0.6, -0.34, 1.2, 0.2);
    p.box(scarf, -1, -0.12, 2, 0.2, 0.1);
  }, 0.06, false, 0.1);
  if (hat === 'lorgnette') {
    pen.arc(gold, 0.018, 0.042, -0.535, 0.036, 0, TAU);
    pen.line(gold, 0.016, [0.07, -0.51], [0.16, -0.4]);
  }
}

// ── Guests, standing on y = 0 ─────────

function ant(pen: Pen, tone: string, boots: string, { cream, gold, pink }: Paints, holds: 'crumb' | 'bag' | 'wave') {
  const { look } = pen;
  for (const x of [-0.16, 0.02, 0.15]) {
    pen.limb(tone, [[x * 0.6, -0.17], [x, -0.05]], [0.018, 0.016]);
    boot(pen, boots, x, 0, 0.055, 1);
  }
  pen.ball(tone, -0.17, -0.2, 0.13, 0.095, 0.3);
  pen.ball(tone, 0, -0.24, 0.075, 0.07);
  pen.limb(tone, [[0.03, -0.26], [0.13, -0.24], [0.21, holds === 'wave' ? -0.46 : -0.31]], [0.018, 0.017, 0.02]);
  if (holds === 'crumb') pen.blob(gold, [[0.17, -0.34], [0.2, -0.45], [0.31, -0.46], [0.35, -0.36], [0.27, -0.29]]);
  if (holds === 'bag') pen.box(boots, 0.15, -0.31, 0.14, 0.13, 0.02);
  for (const x of [0.02, 0.12]) pen.curve(tone, 0.015, [[x, -0.46], [x + 0.02, -0.56], [x + 0.08, -0.58]]);
  pen.ball(tone, 0.07, -0.37, 0.105, 0.1);
  pen.ball(cream, 0.09, -0.355, 0.075, 0.07, 0, 0.008);
  pen.at(0.09, -0.36, 0.078, (p) => smallFace(p, look.ink, pink, 'smile', 0.1));
}

function worm(pen: Pen, tone: string, leaf: string, { pink }: Paints) {
  const { look } = pen;
  const path: readonly Dot[] = [[-0.34, -0.04], [-0.18, -0.06], [-0.02, -0.04], [0.06, -0.16], [0.02, -0.32]];
  pen.limb(tone, path, [0.03, 0.055, 0.065, 0.065, 0.07]);
  for (const [x, y, turn] of [[-0.2, -0.06, 0], [-0.1, -0.055, 0], [0.055, -0.14, 1.4]] as const) pen.at(x, y, 1, (p) => p.line(deep(look, tone, 0.22), 0.012, [0, -0.045], [0, 0.045]), turn);
  pen.ball(tone, 0.02, -0.36, 0.1, 0.1);
  pen.at(0.03, -0.36, 0.09, (p) => smallFace(p, look.ink, lerpColor(pink, tone, 0.4), 'happy', 0.1));
  pen.line(deep(look, leaf, 0.3), 0.022, [0.1, -0.2], [0.14, -0.6]);
  pen.at(0.12, -0.6, 1, (p) => {
    p.form(leaf, (c) => {
      c.moveTo(-0.36, 0.08);
      c.quadraticCurveTo(-0.1, -0.2, 0.34, -0.02);
      c.quadraticCurveTo(0.1, 0.02, -0.02, 0.06);
      c.quadraticCurveTo(-0.2, 0.02, -0.36, 0.08);
    });
    p.curve(light(look, leaf, 0.4), 0.014, [[-0.28, 0.03], [0, -0.04], [0.27, -0.03]]);
  }, 0.08);
}

function snail(pen: Pen, tone: string, shell: string, { cream, pink }: Paints) {
  const { look } = pen;
  pen.blob(tone, [[-0.34, 0], [-0.2, -0.08], [0.14, -0.08], [0.18, -0.24], [0.3, -0.28], [0.34, -0.12], [0.26, 0]]);
  pen.ball(shell, -0.05, -0.23, 0.19, 0.18);
  pen.curve(cream, 0.032, [[0.09, -0.16], [-0.05, -0.1], [-0.16, -0.22], [-0.05, -0.34], [0.05, -0.24], [-0.03, -0.18], [-0.07, -0.24]]);
  for (const x of [0.2, 0.3]) {
    pen.line(tone, 0.02, [x, -0.28], [x + 0.03, -0.42]);
    pen.disc(look.ink, x + 0.03, -0.43, 0.024);
  }
  pen.arc(look.ink, 0.014, 0.27, -0.2, 0.04, 0.2, 2.4);
  pen.disc(pink, 0.22, -0.18, 0.025, 0.018);
}

const PRINTS: readonly Print[] = ['dots', 'dots', 'rings', 'dots', 'checks', 'hearts', 'dots', 'stripes', 'flowers', 'dots', 'stars'];
const DOWN = 1.42;

// scheme-mode: semantic — bg tints the rainy sky, foregrounds the wing cases, the greens the streets
export const ladybirdUmbrellaDay: PatternGenerator = {
  name: 'ladybird-umbrella-day',
  displayName: 'Ladybird Umbrella Day',
  description:
    'It rains, and the ladybirds open their backs as umbrellas. An ant pays its place with a crumb, one is spotted all wrong and very elegant, a worm holds its own leaf, and two stand close and count the dots.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const beetleSize = getParam(options, paramDefs, 'beetleSize');
    const spotCounts = getParam(options, paramDefs, 'spotCounts');
    const guests = getParam(options, paramDefs, 'guests');

    const look = lookOf(bg, fgColors);
    const { night, single, ink, pale } = look;
    const paints = paintsOf(look);
    const { red, coral, orange, gold, green, teal, blue, plum, pink, white, cream, line, lime, brown } = paints;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.265, 66);
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const slotAt = forkPlaces(rand);
    const dropAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const sky = night ? lerpColor(bg, single ? pale : near(look, 215, 0.4), 0.2) : single ? lerpColor(bg, ink, 0.1) : lerpColor(near(look, 205, 0.76), bg, 0.5);
    const shell = single ? lerpColor(ink, pale, night ? 0.24 : 0.06) : lerpColor(ink, night ? pale : line, night ? 0.2 : 0.5);
    const cases: readonly (readonly [string, string])[] = [[red, line], [gold, line], [shell, red], [white, red], [coral, white], [red, white], [blue, gold], [orange, line], [lerpColor(red, line, 0.4), gold], [teal, white], [plum, pink], [cream, blue]];
    const [offX, offY] = [(slideX - 0.5) * 3, (slideY - 0.5) * DOWN];

    const firstRow = Math.floor((-halfY - offY - 0.4) / DOWN);
    const other = lerpColor(sky, night ? pale : single ? ink : near(look, 160, 0.5), 0.12);
    const hazeOf = (row: number) => (wrap(row, 2) ? sky : other);
    for (let row = firstRow; row * DOWN + offY - 1.5 < halfY; row++) pen.flat(hazeOf(row), -halfX - 0.1, row * DOWN + offY - DOWN + 0.2, halfX * 2 + 0.2, DOWN + 0.02);
    for (let row = firstRow; row * DOWN + offY - 1.5 < halfY; row++) {
      const ground = row * DOWN + offY;
      const haze = hazeOf(row);
      // Far leaves stand like trees at the back of the street
      const far = lerpColor(haze, single ? (night ? pale : ink) : green, 0.2);
      for (let i = Math.floor((-halfX - offX) / 0.9) - 1; i * 0.9 + offX < halfX + 0.9; i++) {
        const [high, lean] = rolls(slotAt(row, i, 7), 2);
        pen.at(i * 0.9 + offX + lean * 0.4, ground + 0.1, 1, (p) => {
          const top = -0.75 - high * 0.5;
          p.form(far, (c) => {
            c.moveTo(0, 0);
            c.bezierCurveTo(-0.5, -0.3, -0.34, top + 0.1, 0.06, top);
            c.bezierCurveTo(0.4, top + 0.2, 0.44, -0.3, 0, 0);
          }, 0);
          p.line(haze, 0.022, [0, -0.02], [0.05, top + 0.12]);
          for (let k = 1; k < 5; k++) for (const s of [-1, 1]) p.line(haze, 0.014, [0.01 * k, (top * k) / 5.6], [0.01 * k + s * 0.17, (top * k) / 5.6 - 0.13]);
        }, (lean - 0.5) * 0.3);
      }
      // Rain falls behind the beetles, a few large drops
      const water = distinct(haze, [lerpColor(white, near(look, 205, 0.6), 0.45), white, ink], 40);
      for (let i = Math.floor((-halfX - offX) / 0.52) - 1; i * 0.52 + offX < halfX + 0.5; i++) {
        const [u, v, big] = rolls(dropAt(row, i), 3);
        pen.at(i * 0.52 + offX + u * 0.4, ground - 0.2 - v * 1.1, 0.045 + big * 0.03, (p) => p.form(water, (c) => {
          c.moveTo(0, -1.7);
          c.bezierCurveTo(0.3, -0.7, 0.9, -0.3, 0.9, 0.2);
          c.arc(0, 0.2, 0.9, 0, Math.PI);
          c.bezierCurveTo(-0.9, -0.3, -0.3, -0.7, 0, -1.7);
        }, 0), 0.18);
      }
      // The street is a row of long leaves
      const leafTone = toned(look, single ? green : wrap(row, 2) ? green : near(look, 100, 0.5), night ? 0.42 : 0.48);
      const long = 4.2;
      const from = offX * 1.3 + wrap(row, 2) * long * 0.5;
      for (let i = Math.floor((-halfX - from) / long) - 1; i * long + from < halfX; i++) pen.at(i * long + from, ground, 1, (p) => {
        const tone = lerpColor(leafTone, wrap(i, 2) ? pale : ink, 0.07);
        const blade = (c: Ctx) => {
          c.moveTo(-0.3, 0.12);
          c.bezierCurveTo(0.3, -0.1, 0.9, -0.05, 2, -0.03);
          c.bezierCurveTo(3.2, -0.05, 3.7, -0.06, long + 0.1, 0.14);
          c.bezierCurveTo(3.8, 0.4, 3.1, 0.36, 2, 0.37);
          c.bezierCurveTo(0.9, 0.38, 0.2, 0.36, -0.3, 0.12);
        };
        p.form(tone, blade);
        const vein = lerpColor(tone, pale, 0.34);
        p.clip(blade, () => {
          p.curve(vein, 0.035, [[-0.3, 0.12], [1, 0.15], [2.6, 0.14], [long + 0.1, 0.14]]);
          for (let k = 0; k < 9; k++) for (const s of [-1, 1]) p.curve(vein, 0.018, [[0.2 + k * 0.42, 0.14], [0.42 + k * 0.42, 0.14 + s * 0.08], [0.56 + k * 0.42, 0.14 + s * 0.24]]);
        });
      });

      // The walkers
      const step = 1.2 * beetleSize;
      for (let i = Math.floor((-halfX - offX) / step) - 1; i * step + offX < halfX + step; i++) {
        const own = rolls(slotAt(row, i), 12);
        const serial = i * 5 + row * 7 + Math.floor(first * 40);
        const scene = wrap(i + row * 2 + Math.floor(first * 6), 6);
        const x = i * step + offX + (wrap(row, 2) ? step * 0.5 : 0) + (own[0] - 0.5) * 0.1;
        const size = beetleSize * (0.86 + own[1] * 0.16);
        const [base, dots] = cases[wrap(serial, cases.length)];
        const mark = distinct(base, [dots, line, white, ink, pale], 90);
        const many = Math.max(1, Math.min(8, Math.round(1 + spotCounts * 4.4 + own[2] * 2.4)));
        const wrong = scene === 3;
        const pair = scene === 1;
        const boots = distinct(leafTone, [paints.gay[wrap(serial + 3, 8)], gold, white], 80);
        const beetle: Beetle = {
          print: wrong ? 'dots' : PRINTS[wrap(serial * 3 + Math.floor(own[3] * 3), PRINTS.length)],
          base,
          mark,
          left: many,
          right: wrong ? Math.max(1, many > 3 ? 1 : many + 4) : many,
          boots,
          scarf: distinct(shell, [paints.gay[wrap(serial + 5, 8)], gold, white], 90),
          hat: wrong ? 'lorgnette' : own[4] < 0.25 ? 'bow' : 'none',
          feel: wrong ? 'proud' : pair ? 'count' : own[5] < 0.4 ? 'happy' : 'smile',
          hands: pair ? [[-0.24, -0.3], [0.3, -0.56]] : wrong ? [[-0.19, -0.26], [0.16, -0.4]] : scene === 0 ? [[-0.2, -0.28], [0.27, -0.36]] : own[6] < 0.5 ? [[-0.3, -0.5], [0.21, -0.28]] : [[-0.21, -0.3], [0.3, -0.42]],
        };
        pen.disc(withAlpha(ink, 0.2), x, ground + 0.045, 0.3 * size, 0.03);
        pen.at(x, ground + 0.04, size, (p) => drawBeetle(p, paints, shell, beetle), (own[7] - 0.5) * 0.1, false, 0.014);
        if (own[8] > guests) continue;
        const gx = x + step * 0.42;
        const antTone = distinct(haze, [lerpColor(brown, ink, 0.2), red, pale], 80);
        const low = ground + 0.1;
        if (scene === 0) pen.at(gx, low, 0.92, (p) => ant(p, antTone, boots, paints, 'crumb'), 0, true);
        else if (scene === 1) {
          // The second one counts along, a small beetle on tiptoe
          const [b2, d2] = cases[wrap(serial + 4, cases.length)];
          pen.at(gx + 0.06, low, 0.58, (p) => drawBeetle(p, paints, shell, { ...beetle, print: 'dots', base: b2, mark: distinct(b2, [d2, line, white], 90), hat: 'none', left: 2, right: 2, hands: [[-0.32, -0.6], [0.2, -0.28]] }), -0.06, false, 0.02);
        } else if (scene === 2) pen.at(gx, low, 0.95, (p) => worm(p, distinct(haze, [pink, coral, line], 60), distinct(haze, [lime, green, gold, line], 70), paints), 0, own[9] < 0.5);
        else if (scene === 4) pen.at(gx, low, 0.9, (p) => snail(p, distinct(haze, [lerpColor(orange, cream, 0.45), brown], 50), distinct(haze, [paints.gay[wrap(serial, 8)], red, line], 90), paints), 0, own[9] < 0.5);
        else if (scene === 5) for (const [k, dx] of [[0, -0.12], [1, 0.16]] as const) pen.at(gx + dx, low + k * 0.02, 0.7, (p) => ant(p, antTone, paints.gay[wrap(serial + k, 8)], paints, k ? 'wave' : 'bag'));
        else pen.at(gx, low, 0.78, (p) => ant(p, antTone, boots, paints, 'wave'), 0, true);
      }
      // Puddles on the street
      for (let i = Math.floor((-halfX - offX) / 2.3) - 1; i * 2.3 + offX < halfX + 1; i++) {
        const [u, w] = rolls(dropAt(row, i, 3), 2);
        const x = i * 2.3 + offX + u * 1.2;
        pen.disc(lerpColor(water, leafTone, 0.25), x, ground + 0.22, 0.2 + w * 0.14, 0.05);
        pen.stroke(lerpColor(water, white, 0.5), 0.012, (c) => c.ellipse(x, ground + 0.22, 0.1, 0.022, 0, 0, TAU));
      }
    }
    ctx.restore();
  },
};
