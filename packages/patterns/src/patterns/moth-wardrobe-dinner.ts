import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'garmentSize', label: 'Garment Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'clothDesigns', label: 'Cloth Designs', min: 3, max: 14, step: 1, defaultValue: 14 },
  { type: 'slider', key: 'diners', label: 'Diners', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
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

type Tone3 = readonly [string, string, string];
type Trace = (c: Ctx) => void;
type Garment = 'coat' | 'jumper' | 'dress' | 'shirt' | 'jacket' | 'pinafore';
const WARDROBE: readonly Garment[] = ['coat', 'dress', 'jumper', 'jacket', 'pinafore', 'coat', 'jumper', 'shirt', 'dress', 'jacket'];

/** Outlines of one half, from the neck along the sleeve down to the hem */
const HALVES: Record<Garment, readonly Dot[]> = {
  coat: [[0.09, 0], [0.33, 0.09], [0.45, 0.3], [0.52, 1.0], [0.38, 1.03], [0.33, 0.56], [0.36, 1.52], [0, 1.55]],
  jumper: [[0.1, 0], [0.32, 0.08], [0.46, 0.34], [0.53, 0.9], [0.4, 0.93], [0.33, 0.52], [0.34, 1.05], [0, 1.08]],
  dress: [[0.12, 0], [0.24, 0.02], [0.34, 0.3], [0.24, 0.34], [0.22, 0.62], [0.47, 1.46], [0, 1.54]],
  shirt: [[0.08, 0], [0.31, 0.07], [0.45, 0.34], [0.5, 0.94], [0.39, 0.96], [0.32, 0.5], [0.33, 1.13], [0, 1.2]],
  jacket: [[0.09, 0], [0.33, 0.07], [0.45, 0.3], [0.51, 0.92], [0.38, 0.95], [0.32, 0.54], [0.36, 1.0], [0, 1.02]],
  pinafore: [[0.13, 0], [0.2, 0], [0.19, 0.36], [0.24, 0.62], [0.42, 1.26], [0, 1.32]],
};

function outline(kind: Garment): Trace {
  const half = HALVES[kind];
  const flip = [...half].reverse().map(([x, y]): Dot => [-x, y]);
  return (c) => {
    for (const [x, y] of [...half, ...flip]) c.lineTo(x, y);
    c.closePath();
  };
}

function garment(pen: Pen, kind: Garment, design: number, [base, mark, second]: Tone3, behind: string, bites: readonly number[], paints: Paints) {
  const { look, pixel } = pen;
  const { wood, gold, white, line } = paints;
  const metal = look.single ? white : gold;
  const dark = lerpColor(base, look.ink, 0.42);
  // Hanger
  pen.stroke(metal, 0.028, (c) => {
    c.moveTo(0, -0.02);
    c.lineTo(0, -0.12);
    c.arc(0.035, -0.17, 0.05, Math.PI * 0.75, Math.PI * 2.1);
  });
  pen.limb(lerpColor(wood, look.ink, 0.1), [[-0.3, 0.1], [0, -0.03], [0.3, 0.1]], [0.026, 0.034, 0.026]);
  const shape = outline(kind);
  // Inside of the back, seen through the collar
  pen.poly(dark, [[-0.15, 0.01], [0.15, 0.01], [0.1, 0.14], [-0.1, 0.14]]);
  pen.form(base, shape, 0.05, lerpColor(base, look.ink, 0.6));
  const plain = kind === 'shirt';
  pen.clip(shape, () => {
    if (!plain) clothFill(pen, design, [-0.56, -0.02, 0.56, 1.58], 0.2, base, mark, second);
    // Folds
    for (const [x, w] of [[-0.2, 0.05], [0.06, 0.04], [0.23, 0.05]]) pen.facet(withAlpha(look.ink, 0.12), [x, 0.5], [x + w * 0.4, 0.5], [x + w, 1.6], [x - w * 0.6, 1.6]);
    if (kind === 'coat' || kind === 'jumper' || kind === 'jacket' || kind === 'shirt') for (const s of [-1, 1]) {
      pen.line(dark, 0.022, [s * 0.33, 0.24], [s * 0.325, 0.56], [s * 0.37, 1.1]);
      pen.facet(plain ? lerpColor(base, look.ink, 0.16) : distinct(base, [second, white, line], 60), [s * 0.36, kind === 'coat' ? 0.93 : 0.83], [s * 0.6, kind === 'coat' ? 0.9 : 0.8], [s * 0.6, 1.1], [s * 0.36, 1.1]);
    }
    if (kind === 'jumper') pen.flat(distinct(base, [second, white, line], 60), -0.34, 0.97, 0.68, 0.2);
    if (kind === 'dress' || kind === 'pinafore') pen.flat(distinct(mark, [second, white, line], 60), -0.3, 0.56, 0.6, 0.08);
    if (kind === 'dress') pen.stroke(distinct(base, [second, white, line], 60), 0.07, (c) => {
      c.moveTo(-0.5, 1.4);
      c.quadraticCurveTo(0, 1.52, 0.5, 1.4);
    });
    // Neck
    pen.facet(dark, [-0.09, -0.01], [0.09, -0.01], [0.055, 0.1], [0, 0.15], [-0.055, 0.1]);
  });
  const contrast = distinct(base, [second, white, line], 70);
  if (kind === 'coat' || kind === 'jacket') {
    for (const s of [-1, 1]) {
      pen.poly(contrast, [[s * 0.09, -0.01], [s * 0.2, 0.09], [s * 0.15, 0.22], [s * 0.18, 0.27], [0, 0.56], [0, 0.42]]);
      pen.box(contrast, s * 0.21 - 0.08, kind === 'coat' ? 1.0 : 0.72, 0.16, 0.05, 0.01);
    }
    pen.line(dark, 0.02, [0, 0.55], [0, kind === 'coat' ? 1.55 : 1.02]);
    for (let y = 0.63; y < (kind === 'coat' ? 1.4 : 0.95); y += 0.19) for (const x of kind === 'coat' ? [-0.07, 0.07] : [0.05]) pen.ball(metal, x, y, 0.03);
  } else if (kind === 'shirt') {
    for (const s of [-1, 1]) pen.poly(white, [[0, 0.13], [s * 0.1, -0.02], [s * 0.18, 0.12], [s * 0.09, 0.22]]);
    pen.line(dark, 0.016, [0, 0.14], [0, 1.19]);
    for (let y = 0.27; y < 1.1; y += 0.18) pen.disc(line, 0, y, 0.018);
  } else if (kind === 'jumper') pen.curve(contrast, 0.055, [[-0.11, 0.01], [0, 0.16], [0.11, 0.01]]);
  else if (kind === 'pinafore') for (const s of [-1, 1]) pen.ball(metal, s * 0.15, 0.07, 0.032);
  // Neat bites, always from the hem and the sides
  if (pixel < 24) return;
  const low = Math.max(...HALVES[kind].map(([, y]) => y));
  for (const [i, roll] of bites.entries()) {
    const s = i % 2 ? 1 : -1;
    const [x, y] = i < 2 ? [s * (0.08 + roll * 0.2), low - 0.02] : [s * (0.1 + roll * 0.14), 0.62 + roll * 0.3 + (i % 3) * 0.1];
    const r = 0.05 + roll * 0.025;
    const bite: Trace = (c) => {
      const spots: Dot[] = i < 2 ? [[-1.2, 0.2], [-0.5, -0.9], [0.5, -0.9], [1.2, 0.2], [0, 0.4]] : [[-0.7, 0], [0.1, -0.6], [0.7, 0.2], [0, 0.6]];
      for (const [dx, dy] of spots) {
        c.moveTo(x + dx * r + r, y + dy * r);
        c.arc(x + dx * r, y + dy * r, r, 0, TAU);
      }
    };
    pen.clip(shape, () => {
      pen.stroke(lerpColor(base, look.ink, 0.6), 0.03, bite);
      pen.form(behind, bite, 0);
    });
    if (i < 2) pen.clip((c) => c.rect(-0.6, low - 0.03, 1.2, 0.058), () => pen.form(behind, bite, 0));
  }
}

type Meal = 'cloth' | 'soup' | 'return' | 'linen' | 'toast' | 'guard';

/** An elegant moth from the front, about one wide, its feet on y = 0 */
function moth(pen: Pen, [wing, spot, trim]: Tone3, furry: string, meal: Meal, paints: Paints, beat: number, bite: Tone3) {
  const { look } = pen;
  const { white, red, gold, line, grey, green, blue } = paints;
  const dark = lerpColor(wing, look.ink, 0.4);
  const metal = look.single ? white : lerpColor(grey, white, 0.4);
  for (const s of [-1, 1]) pen.at(s * 0.06, -0.36, 1, (p) => {
    p.blob(lerpColor(wing, look.ink, 0.14), [[0, 0.02], [0.3, 0.02], [0.42, 0.2], [0.34, 0.4], [0.14, 0.36]]);
    p.ball(trim, 0.27, 0.2, 0.07);
    const upper: Trace = (c) => traceSmooth(c, [[0, 0.06], [0.1, -0.16], [0.42, -0.42], [0.6, -0.4], [0.58, -0.12], [0.42, 0.1], [0.16, 0.14]]);
    p.form(wing, upper);
    p.clip(upper, () => {
      p.curve(trim, 0.06, [[0.46, -0.46], [0.5, -0.12], [0.36, 0.16]]);
      p.curve(dark, 0.03, [[0.18, -0.3], [0.22, -0.02], [0.18, 0.2]]);
    });
    // Large eyes on the wings
    p.ball(spot, 0.34, -0.16, 0.115, 0.115, 0, 0.012);
    p.disc(look.ink, 0.34, -0.16, 0.07);
    p.disc(white, 0.315, -0.19, 0.024);
  }, s * -beat, s < 0);
  // Legs, furry body and collar
  for (const s of [-1, 1]) pen.line(look.ink, 0.024, [s * 0.05, -0.14], [s * 0.09, 0]);
  pen.blob(furry, [[0, -0.48], [0.12, -0.36], [0.1, -0.14], [0, -0.04], [-0.1, -0.14], [-0.12, -0.36]]);
  for (const y of [-0.2, -0.12]) pen.line(lerpColor(furry, look.ink, 0.35), 0.02, [-0.07, y], [0.07, y]);
  const tool = (s: number, hand: Dot, draw: () => void) => {
    draw();
    pen.line(look.ink, 0.026, [s * 0.09, -0.34], [s * 0.2, -0.24], hand);
    pen.disc(look.ink, hand[0], hand[1], 0.022);
  };
  const plate = (x: number, y: number) => {
    pen.ball(white, x, y, 0.17, 0.045);
    pen.line(lerpColor(white, line, 0.4), 0.01, [x - 0.1, y - 0.005], [x + 0.1, y - 0.005]);
  };
  // Napkin
  pen.poly(white, [[-0.12, -0.43], [0.12, -0.43], [0.09, -0.3], [0, -0.17], [-0.09, -0.3]]);
  if (meal === 'cloth' || meal === 'soup') {
    tool(-1, [-0.25, -0.3], () => {
      pen.line(metal, 0.022, [-0.25, -0.16], [-0.25, -0.5]);
      pen.line(metal, 0.016, [-0.29, -0.6], [-0.29, -0.5], [-0.21, -0.5], [-0.21, -0.6]);
      pen.line(metal, 0.016, [-0.25, -0.5], [-0.25, -0.6]);
      pen.poly(bite[0], [[-0.34, -0.58], [-0.2, -0.7], [-0.15, -0.56]]);
      pen.disc(bite[1], -0.24, -0.61, 0.026);
    });
    tool(1, [0.25, -0.3], () => pen.limb(metal, [[0.25, -0.14], [0.25, -0.34], [0.26, -0.56]], [0.012, 0.014, 0.03], 0.008));
  } else if (meal === 'return') {
    // This button is not done
    tool(-1, [-0.13, -0.12], () => undefined);
    tool(1, [0.32, -0.36], () => {
      plate(0.35, -0.4);
      pen.ball(red, 0.35, -0.48, 0.085, 0.075);
      for (const [dx, dy] of [[-0.024, -0.02], [0.024, -0.02], [-0.024, 0.02], [0.024, 0.02]]) pen.disc(look.ink, 0.35 + dx, -0.48 + dy, 0.011);
    });
  } else if (meal === 'linen') {
    // On a diet, with a tape around the waist
    pen.line(gold, 0.04, [-0.11, -0.2], [0, -0.17], [0.11, -0.2]);
    pen.line(gold, 0.036, [0.09, -0.2], [0.17, -0.04], [0.13, 0.08]);
    tool(-1, [-0.24, -0.3], () => {
      plate(-0.29, -0.33);
      pen.poly(white, [[-0.35, -0.36], [-0.27, -0.42], [-0.23, -0.35]]);
      pen.disc(green, -0.33, -0.38, 0.03);
    });
  } else if (meal === 'toast') tool(1, [0.27, -0.42], () => {
    pen.line(metal, 0.016, [0.27, -0.42], [0.27, -0.54]);
    pen.form(look.single ? spot : red, (c) => {
      c.moveTo(0.19, -0.7);
      c.lineTo(0.35, -0.7);
      c.quadraticCurveTo(0.34, -0.55, 0.27, -0.54);
      c.quadraticCurveTo(0.2, -0.55, 0.19, -0.7);
    });
  });
  // Head with combs for feelers
  pen.at(0, -0.55, 0.15, (h) => {
    for (const s of [-1, 1]) {
      h.curve(look.ink, 0.13, [[s * 0.3, -0.7], [s * 0.7, -1.7], [s * 1.7, -2.1]]);
      for (let i = 0; i < 5; i++) {
        const x = 0.5 + i * 0.26;
        h.line(look.ink, 0.08, [s * x, -1.25 - i * 0.18], [s * (x - 0.34), -1.6 - i * 0.2]);
        h.line(look.ink, 0.08, [s * x, -1.25 - i * 0.18], [s * (x + 0.36), -1.2 - i * 0.12]);
      }
    }
    h.blob(furry, [[-1.1, 0.5], [-1.05, -0.4], [-0.5, -0.95], [0.5, -0.95], [1.05, -0.4], [1.1, 0.5], [0.5, 0.95], [-0.5, 0.95]]);
    const eye = distinct(furry, [look.ink, white], 90);
    for (const s of [-1, 1]) {
      if (meal === 'toast' || meal === 'soup') h.arc(eye, 0.15, s * 0.46, 0.02, 0.24, Math.PI, TAU);
      else {
        h.disc(eye, s * 0.46, -0.05, 0.27, 0.33);
        h.disc(eye === white ? look.ink : white, s * 0.46 + 0.08, -0.17, 0.1);
      }
      h.disc(withAlpha(red, 0.4), s * 0.78, 0.4, 0.2, 0.14);
    }
    if (meal === 'guard') h.disc(eye, 0, 0.52, 0.15, 0.18);
    else if (meal === 'return') h.arc(eye, 0.13, 0, 0.72, 0.24, Math.PI * 1.15, Math.PI * 1.85);
    else h.arc(eye, 0.13, 0, 0.32, 0.26, 0.2, Math.PI - 0.2);
    if (meal === 'guard') {
      h.form(blue, (c) => {
        c.moveTo(-1.2, -0.36);
        c.bezierCurveTo(-1.1, -1.7, 1.1, -1.7, 1.2, -0.36);
        c.closePath();
      });
      h.box(blue, -1.34, -0.5, 2.68, 0.24, 0.1);
    } else if (meal === 'return' || meal === 'toast') {
      h.box(line, -0.44, -2, 0.88, 1.1, 0.06);
      h.box(line, -0.85, -1.02, 1.7, 0.2, 0.08);
      h.flat(red, -0.43, -1.26, 0.86, 0.2);
    }
  }, 0, false, 0.09);
}

const WIDE = 1.14;
const DOWN = 2.36;
const DOOR = 6;

// scheme-mode: semantic — bg tints the wood, all foreground colours are clothes and wings
export const mothWardrobeDinner: PatternGenerator = {
  name: 'moth-wardrobe-dinner',
  displayName: 'Moth Wardrobe Dinner',
  description:
    'In the wardrobe the moths are served a winter coat in four courses. The scarf is the starter, a button has been sent back, one is on a diet and takes linen, and a bag of lavender is treated like a bomb.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const garmentSize = getParam(options, paramDefs, 'garmentSize');
    const clothDesigns = Math.round(getParam(options, paramDefs, 'clothDesigns'));
    const diners = getParam(options, paramDefs, 'diners');

    const look = lookOf(bg, fgColors);
    const { night, single, ink, pale } = look;
    const paints = paintsOf(look);
    const { red, gold, white, line, wood, plum, cream, gay, green } = paints;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.292, 92) * garmentSize;
    const [slideX, slideY, first, firstCloth] = rolls(forkRand(rand), 4);
    const spotAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(slideX - 0.5) * WIDE * DOOR, (slideY - 0.5) * DOWN];
    const back = single ? lerpColor(ink, pale, night ? 0.16 : 0.2) : lerpColor(ink, near(look, 26, 0.24), night ? 0.42 : 0.62);
    const timber = single ? lerpColor(ink, pale, 0.44) : lerpColor(toned(look, wood, night ? 0.32 : 0.48), bg, 0.1);
    const metal = single ? pale : gold;
    const [x0, long] = [-halfX - 0.1, halfX * 2 + 0.2];
    pen.flat(back, x0, -halfY - 0.1, long, halfY * 2 + 0.2);

    for (let row = Math.floor((-halfY - offY) / DOWN); row * DOWN + offY - DOWN < halfY; row++) {
      const floor = row * DOWN + offY;
      const shift = offX + row * WIDE * 2.5;
      const rail = floor - DOWN + 0.46;
      for (let i = Math.floor((x0 - shift) / 0.38); i * 0.38 + shift < halfX + 0.3; i++) pen.line(lerpColor(back, ink, 0.5), 0.014, [i * 0.38 + shift, rail - 0.2], [i * 0.38 + shift, floor]);
      // Candle light
      for (let i = Math.floor((x0 - shift) / (WIDE * 2)) - 1; i * WIDE * 2 + shift < halfX + 1; i++) {
        const x = (i * 2 + 1) * WIDE + shift;
        for (const r of [0.75, 0.48]) pen.disc(withAlpha(metal, 0.12), x, floor - 0.45, r);
      }
      pen.line(ink, 0.075, [x0, rail - 0.06], [x0 + long, rail - 0.06]);
      pen.line(metal, 0.05, [x0, rail - 0.065], [x0 + long, rail - 0.065]);
      const [c0, c1] = [Math.floor((x0 - shift) / WIDE) - 1, Math.ceil((halfX - shift) / WIDE) + 1];
      const look2 = (col: number) => {
        const serial = col * 3 + row * 7 + Math.floor(first * 40);
        const kind = WARDROBE[wrap(serial, WARDROBE.length)];
        const [raw, mark, second] = clothTones(paints, col * 5 + row * 3, Math.floor(firstCloth * 8));
        const base = kind === 'shirt' ? distinct(back, [cream, white], 60) : distinct(back, [raw, white, red], 70);
        return { serial, kind, tones: [base, distinct(base, [mark, white, line], 90), distinct(mark, [second, white, line], 80)] as Tone3 };
      };
      for (let col = c0; col <= c1; col++) {
        const { serial, kind, tones } = look2(col);
        const own = rolls(spotAt(row, col), 6);
        const x = shift + (col + 0.5) * WIDE;
        pen.at(x, rail + 0.13, 1, (p) => garment(p, kind, wrap(serial + Math.floor(own[5] * 3), clothDesigns), tones, back, own.slice(0, 4), paints), (own[4] - 0.5) * 0.07);
      }
      // Wood below, with drawers
      pen.box(timber, x0, floor - 0.12, long, 0.16, 0);
      pen.flat(lerpColor(timber, white, 0.3), x0, floor - 0.12, long, 0.03);
      pen.flat(lerpColor(timber, ink, 0.24), x0, floor + 0.04, long, 0.36);
      for (let i = Math.floor((x0 - shift) / WIDE) - 1; i * WIDE + shift < halfX + 1; i++) {
        pen.line(lerpColor(timber, ink, 0.55), 0.016, [i * WIDE + shift, floor + 0.05], [i * WIDE + shift, floor + 0.33]);
        pen.ball(metal, (i + 0.5) * WIDE + shift, floor + 0.18, 0.034);
      }
      // Posts between the wardrobes, with a door left open
      for (let i = Math.floor((x0 - shift) / WIDE / DOOR) - 1; i * DOOR * WIDE + shift < halfX + 1; i++) {
        const x = i * DOOR * WIDE + shift;
        pen.box(timber, x - 0.09, rail - 0.24, 0.18, floor - rail + 0.14, 0);
        pen.line(lerpColor(timber, ink, 0.3), 0.014, [x, rail - 0.2], [x, floor - 0.14]);
        pen.box(metal, x - 0.035, floor - 1.1, 0.07, 0.16, 0.03);
      }

      const wingOf = (roll: number, k: number): readonly [Tone3, string] => {
        const wing = distinct(back, [[cream, wood, white, gold, gay[wrap(k, 8)]][Math.floor(roll * 5)], white], 90);
        return [[wing, distinct(wing, [gay[wrap(k * 3, 8)], red, line], 60), distinct(wing, [plum, line, white], 60)], distinct(wing, [lerpColor(wing, white, 0.6), wood, lerpColor(wing, ink, 0.4)], 30)];
      };
      for (let col = c0; col <= c1; col++) {
        const { serial, kind, tones } = look2(col);
        const x = shift + (col + 0.5) * WIDE;
        const own = rolls(spotAt(row, col, 1), 8);
        const lap = wrap(serial, 4);
        // On the clothes
        const seat: Dot = kind === 'pinafore' ? [0.1, 0.98] : kind === 'dress' ? [-0.12, 1.0] : [own[0] < 0.5 ? -0.24 : 0.24, 0.8];
        if (own[1] < diners) {
          const [wings, furry] = wingOf(own[2], serial);
          const meal: Meal = kind === 'shirt' ? 'linen' : (['cloth', 'soup', 'return', 'toast'] as const)[lap];
          pen.at(x + seat[0], rail + 0.13 + seat[1], 0.62 + own[3] * 0.08, (p) => moth(p, wings, furry, meal, paints, own[4] * 0.3, tones), (own[5] - 0.5) * 0.3);
        }
        if (own[6] < diners * 0.55) {
          // On the rail, waiting for a table
          const [wings, furry] = wingOf(own[3], serial + 2);
          pen.at(shift + (col + 1) * WIDE, rail - 0.05, 0.44, (p) => moth(p, wings, furry, 'toast', paints, own[5] * 0.3, tones), 0, false, 0.022);
        }
        if (wrap(serial, 7) === 3) {
          // Lavender: nobody move
          const lx = x + WIDE * 0.5;
          pen.at(lx, floor - 0.12, 1, (p) => {
            const bag = single ? lerpColor(ink, pale, 0.7) : plum;
            for (let k = 0; k < 5; k++) {
              p.line(green, 0.02, [0, -0.3], [-0.12 + k * 0.06, -0.5]);
              for (const v of [0, 0.05, 0.1]) p.disc(lerpColor(bag, white, 0.45), -0.12 + k * 0.06, -0.5 - v, 0.032);
            }
            p.blob(bag, [[-0.05, -0.32], [0.05, -0.32], [0.2, -0.16], [0.16, 0], [-0.16, 0], [-0.2, -0.16]]);
            for (const [dx, dy] of [[-0.09, -0.16], [0.02, -0.08], [0.1, -0.17]]) p.disc(distinct(bag, [white, ink], 60), dx, dy, 0.024);
            p.limb(red, [[-0.08, -0.31], [0, -0.33], [0.08, -0.31]], [0.026, 0.03, 0.026]);
            for (const s of [-1, 1]) {
              p.line(ink, 0.05, [s * 0.36, 0], [s * 0.36, -0.3]);
              p.line(white, 0.03, [s * 0.36, 0], [s * 0.36, -0.3]);
            }
            for (let k = 0; k < 8; k++) p.flat(k % 2 ? red : white, -0.36 + k * 0.09, -0.26, 0.09, 0.055);
          });
          for (const s of [-1, 1]) {
            const [wings, furry] = wingOf(s > 0 ? own[2] : own[3], serial + s);
            pen.at(lx + s * 0.58, floor - 0.12, 0.52, (p) => moth(p, wings, furry, 'guard', paints, 0.1, tones), -s * 0.06, false, 0.017);
          }
        } else if (wrap(serial, 7) === 6) {
          // The starter: a scarf like a noodle, for two
          const tx = x + WIDE * 0.5;
          const [raw, mark] = clothTones(paints, serial + 2, 1);
          const scarf = distinct(back, [raw, white], 80);
          pen.at(tx, floor - 0.12, 1, (p) => {
            for (const s of [-1, 1]) {
              const [wings, furry] = wingOf(s > 0 ? own[4] : own[7], serial + s * 3);
              p.at(s * 0.42, 0, 0.54, (q) => moth(q, wings, furry, 'soup', paints, 0.14, [scarf, mark, white]), 0, false, 0.017);
            }
            p.box(white, -0.24, -0.24, 0.48, 0.05, 0.02);
            p.poly(white, [[-0.22, -0.2], [0.22, -0.2], [0.17, 0], [-0.17, 0]]);
            p.limb(scarf, [[-0.17, -0.27], [-0.06, -0.33], [0.02, -0.26], [0.1, -0.33], [0.18, -0.27], [0.27, -0.12]], [0.04, 0.045, 0.045, 0.045, 0.045, 0.045]);
            for (const [dx, dy] of [[-0.1, -0.31], [0.05, -0.29], [0.14, -0.31], [0.24, -0.18]]) p.line(distinct(scarf, [mark, white, line], 80), 0.022, [dx - 0.015, dy - 0.03], [dx + 0.015, dy + 0.03]);
            p.box(white, -0.018, -0.52, 0.036, 0.2, 0);
            p.blob(metal, [[0, -0.66], [0.035, -0.57], [0, -0.52], [-0.035, -0.57]]);
          });
        }
      }
    }
    ctx.restore();
  },
};
