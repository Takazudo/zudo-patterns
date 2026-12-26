import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'foldSize', label: 'Fold Size', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'clothDesigns', label: 'Cloth Designs', min: 3, max: 14, step: 1, defaultValue: 14 },
  { type: 'slider', key: 'lizards', label: 'Lizards', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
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

// ── Cloth ─────────

const CLOTHS = 14;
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

// ── Animals ─────────

type Beast = 'dog' | 'fox' | 'hare' | 'bear' | 'mouse' | 'owl' | 'squirrel' | 'deer' | 'bird' | 'frog' | 'sheep' | 'goat' | 'pig' | 'cat' | 'otter';
type Feel = 'awake' | 'happy' | 'sleep' | 'open' | 'sad' | 'cross';

interface Fur {
  kind: Beast;
  fur: string;
  /** Muzzle, belly and cheeks */
  soft: string;
  /** Ears, marks, horns */
  dark: string;
}

/** The head of an animal from the front, radius one */
function beastHead(pen: Pen, { kind, fur, soft, dark }: Fur, feel: Feel, { pink, gold, line }: Paints) {
  const { look } = pen;
  const both = (draw: (s: number) => void) => [-1, 1].forEach(draw);
  if (kind === 'hare') both((s) => pen.at(s * 0.36, -0.7, 1, (p) => {
    p.ball(fur, 0, -0.7, 0.26, 0.85);
    p.disc(pink, 0, -0.64, 0.12, 0.6);
  }, s * 0.16));
  else if (kind === 'bear' || kind === 'otter') both((s) => {
    const r = kind === 'bear' ? 0.34 : 0.22;
    pen.ball(fur, s * 0.74, -0.68, r);
    pen.disc(dark, s * 0.74, -0.66, r * 0.55);
  });
  else if (kind === 'mouse') both((s) => {
    pen.ball(fur, s * 0.84, -0.72, 0.56);
    pen.disc(pink, s * 0.84, -0.7, 0.36);
  });
  else if (kind === 'fox' || kind === 'cat') both((s) => {
    pen.poly(fur, [[s * 0.18, -0.72], [s * 0.84, -1.44], [s * 1, -0.2]]);
    pen.facet(kind === 'fox' ? dark : pink, [s * 0.46, -0.84], [s * 0.78, -1.2], [s * 0.84, -0.6]);
  });
  else if (kind === 'squirrel') both((s) => {
    pen.blob(fur, [[s * 0.3, -0.7], [s * 0.62, -1.62], [s * 0.88, -0.5]]);
    pen.limb(dark, [[s * 0.6, -1.3], [s * 0.7, -1.68]], [0.09, 0.02], 0);
  });
  else if (kind === 'deer' || kind === 'goat' || kind === 'sheep') both((s) => {
    pen.at(s * 0.8, -0.34, 1, (p) => {
      p.ball(kind === 'sheep' ? dark : fur, s * 0.4, 0, 0.46, 0.2);
      p.disc(pink, s * 0.42, 0.02, 0.28, 0.09);
    }, s * (kind === 'deer' ? -0.35 : 0.25));
    if (kind === 'goat') pen.limb(dark, [[s * 0.3, -0.8], [s * 0.5, -1.4], [s * 0.86, -1.6]], [0.17, 0.12, 0.03]);
  });
  else if (kind === 'owl') both((s) => pen.poly(fur, [[s * 0.2, -0.8], [s * 0.86, -1.3], [s * 0.96, -0.3]]));
  else if (kind === 'pig') both((s) => pen.poly(dark, [[s * 0.3, -0.8], [s * 0.96, -1.1], [s * 0.86, -0.4]]));
  else if (kind === 'frog') both((s) => pen.ball(fur, s * 0.52, -0.7, 0.36));
  else if (kind === 'bird') for (const [x, y] of [[-0.24, -1.4], [0.04, -1.5], [0.3, -1.36]]) pen.limb(dark, [[0, -0.8], [x, y]], [0.12, 0.05]);

  const narrow = kind === 'deer' || kind === 'goat';
  const skull: Dot[] = narrow
    ? [[0, -0.94], [0.66, -0.74], [0.76, -0.1], [0.56, 0.6], [0.44, 1.08], [0, 1.24], [-0.44, 1.08], [-0.56, 0.6], [-0.76, -0.1], [-0.66, -0.74]]
    : kind === 'fox' || kind === 'mouse'
      ? [[0, -0.86], [0.66, -0.74], [1.02, -0.14], [0.74, 0.46], [0.2, 0.96], [-0.2, 0.96], [-0.74, 0.46], [-1.02, -0.14], [-0.66, -0.74]]
      : kind === 'frog'
        ? [[0, -0.6], [0.8, -0.56], [1.16, 0.1], [0.8, 0.72], [0, 0.88], [-0.8, 0.72], [-1.16, 0.1], [-0.8, -0.56]]
        : [[0, -0.94], [0.66, -0.78], [1, -0.16], [0.94, 0.42], [0.58, 0.84], [0, 0.96], [-0.58, 0.84], [-0.94, 0.42], [-1, -0.16], [-0.66, -0.78]];
  const trace = (c: Ctx) => traceSmooth(c, skull);
  const face = kind === 'sheep' ? dark : fur;
  pen.form(face, trace);
  pen.clip(trace, () => {
    if (kind === 'fox') both((s) => pen.blob(soft, [[0, 0.3], [s * 0.5, 0.06], [s * 1.2, 0.2], [s * 0.6, 1.2], [0, 1.2]], 0));
    else if (kind === 'owl') both((s) => pen.disc(soft, s * 0.42, -0.06, 0.52, 0.56));
    else if (kind === 'bird') pen.disc(soft, 0, 0.8, 0.8, 0.6);
    else if (kind === 'frog') pen.disc(soft, 0, 0.9, 0.9, 0.44);
    else if (kind === 'dog') {
      pen.disc(dark, 0.5, -0.24, 0.44, 0.48);
      pen.disc(soft, 0, 0.5, 0.5, 0.5);
      pen.facet(soft, [-0.12, -1], [0.12, -1], [0.24, 0.4], [-0.24, 0.4]);
    } else if (kind === 'squirrel') both((s) => pen.disc(soft, s * 0.34, 0.46, 0.46, 0.38));
    else if (narrow) pen.disc(soft, 0, 0.96, 0.5, 0.42);
    else if (kind !== 'sheep' && kind !== 'pig') pen.disc(soft, 0, 0.44, 0.5, 0.42);
  });
  if (kind === 'sheep') for (const [x, y, r] of [[-0.6, -0.66, 0.34], [-0.22, -0.9, 0.38], [0.24, -0.9, 0.38], [0.62, -0.66, 0.34], [0, -0.62, 0.3]]) pen.ball(fur, x, y, r);
  if (kind === 'dog') both((s) => pen.limb(dark, [[s * 0.66, -0.74], [s * 1.12, -0.42], [s * 1.16, 0.3]], [0.18, 0.28, 0.2]));

  // Eyes
  const mark = distinct(face, [look.ink, look.pale], 90);
  const [ex, ey] = kind === 'frog' ? [0.52, -0.74] : narrow ? [0.4, -0.12] : [0.42, -0.1];
  both((s) => {
    const x = s * ex;
    if (kind === 'owl' && feel !== 'sleep' && feel !== 'happy') {
      pen.ball(gold, x, ey, 0.3, 0.3, 0, 0.06);
      pen.disc(look.ink, x, ey, 0.16);
      pen.disc(look.pale, x - 0.06, ey - 0.07, 0.06);
    } else if (feel === 'happy' || feel === 'sleep') pen.arc(kind === 'owl' ? distinct(soft, [look.ink, look.pale]) : mark, 0.12, x, ey + (feel === 'happy' ? 0.08 : -0.08), 0.19, feel === 'happy' ? Math.PI * 1.1 : Math.PI * 0.1, feel === 'happy' ? Math.PI * 1.9 : Math.PI * 0.9);
    else {
      pen.disc(mark, x, ey, 0.14, 0.18);
      pen.disc(face, x - 0.05, ey - 0.07, 0.05);
    }
    if (feel === 'sad' || feel === 'cross') pen.line(mark, 0.1, [s * (ex - 0.22), ey - (feel === 'sad' ? 0.42 : 0.24)], [s * (ex + 0.2), ey - (feel === 'sad' ? 0.26 : 0.42)]);
    if (kind !== 'owl' && kind !== 'sheep' && !narrow) pen.disc(lerpColor(face, pink, 0.6), s * 0.72, 0.28, 0.16, 0.11);
  });
  // Nose and mouth
  if (kind === 'owl' || kind === 'bird') {
    pen.poly(gold, [[-0.2, 0.08], [0, -0.04], [0.2, 0.08], [0, 0.48]]);
    if (feel === 'open') pen.poly(gold, [[-0.14, 0.5], [0.14, 0.5], [0, 0.72]]);
    return;
  }
  const low = narrow ? 0.86 : kind === 'fox' || kind === 'mouse' ? 0.62 : kind === 'frog' ? 0.1 : 0.3;
  const under = kind === 'sheep' || kind === 'pig' ? face : soft;
  const lip = distinct(under, [line, look.ink, look.pale], 90);
  if (kind === 'pig') {
    pen.ball(pink, 0, 0.3, 0.38, 0.28);
    both((s) => pen.disc(lip, s * 0.13, 0.3, 0.06, 0.09));
  } else if (kind !== 'frog') pen.disc(kind === 'hare' ? pink : lip, 0, low, kind === 'dog' || kind === 'bear' || kind === 'deer' ? 0.23 : 0.16, 0.13);
  const my = kind === 'frog' ? 0.3 : low + (kind === 'pig' ? 0.38 : 0.14);
  if (feel === 'open') {
    pen.disc(look.ink, 0, my + 0.16, 0.2, 0.2);
    pen.disc(pink, 0, my + 0.26, 0.12, 0.09);
  } else if (feel === 'sad' || feel === 'cross') pen.arc(lip, 0.08, 0, my + 0.28, 0.2, Math.PI * 1.15, Math.PI * 1.85);
  else if (kind === 'frog') pen.arc(mark, 0.09, 0, -0.16, 0.72, 0.18 * Math.PI, 0.82 * Math.PI);
  else pen.curve(lip, 0.08, [[-0.26, my + 0.08], [-0.13, my + 0.16], [0, my], [0.13, my + 0.16], [0.26, my + 0.08]]);
  if (kind === 'hare' || kind === 'squirrel' || kind === 'mouse') pen.box(look.pale, -0.1, my + 0.14, 0.2, 0.18, 0.04, 0.04);
  if (kind === 'goat') pen.limb(soft, [[0, 1.16], [0.04, 1.66]], [0.2, 0.03]);
  if (kind === 'cat' || kind === 'mouse' || kind === 'otter') both((s) => {
    for (const k of [-1, 1]) pen.line(lip, 0.035, [s * 0.46, 0.5 + k * 0.07], [s * 1.12, 0.46 + k * 0.17]);
  });
}

/** Adds a limb to the current path, always in the same direction, so that parts can overlap */
function traceLimb(c: Ctx, points: readonly Dot[], widths: readonly number[], steps: number) {
  const spots = sampleLimb(points, widths, steps);
  const last = spots.length - 1;
  const heading = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  const at = (i: number, side: number): Dot => [spots[i][0] + Math.sin(heading[i]) * spots[i][2] * side, spots[i][1] - Math.cos(heading[i]) * spots[i][2] * side];
  c.moveTo(...at(0, 1));
  for (let i = 1; i <= last; i++) c.lineTo(...at(i, 1));
  c.arc(spots[last][0], spots[last][1], spots[last][2], heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
  for (let i = last; i >= 0; i--) c.lineTo(...at(i, -1));
  c.arc(spots[0][0], spots[0][1], spots[0][2], heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
  c.closePath();
}

interface Climb {
  /** From the neck to the tip of the tail */
  spine: readonly Dot[];
  feet: readonly [Dot, Dot, Dot, Dot];
}

/** Climbing up; the neck is near (0, -0.3), the lizard is about one long */
const CLIMBS: readonly Climb[] = [
  { spine: [[0, -0.3], [0.04, -0.12], [-0.02, 0.1], [0.05, 0.32], [0.2, 0.44], [0.3, 0.32], [0.2, 0.24]], feet: [[-0.22, -0.4], [0.24, -0.16], [-0.24, 0.02], [0.18, 0.24]] },
  { spine: [[0, -0.3], [-0.05, -0.12], [0.02, 0.1], [-0.06, 0.32], [0.04, 0.52], [-0.08, 0.66]], feet: [[-0.25, -0.16], [0.2, -0.42], [-0.18, 0.24], [0.24, 0.04]] },
  { spine: [[0, -0.3], [0.06, -0.1], [0.02, 0.1], [-0.12, 0.28], [-0.28, 0.3], [-0.34, 0.16], [-0.24, 0.1]], feet: [[-0.2, -0.34], [0.26, -0.3], [-0.2, 0.1], [0.2, 0.2]] },
];

function traceGecko(c: Ctx, { spine, feet }: Climb, steps: number) {
  const n = spine.length;
  traceLimb(c, spine, Array.from({ length: n }, (_, i) => [0.075, 0.105, 0.1, 0.062, 0.045, 0.03, 0.014][Math.min(i, 6)]), steps);
  feet.forEach((foot, i) => {
    const side = i % 2 ? 1 : -1;
    const root = i < 2 ? between(spine[0], spine[1], 0.55) : spine[2];
    const knee: Dot = [(root[0] + foot[0]) / 2 + side * 0.03, (root[1] + foot[1]) / 2 + (i < 2 ? 0.06 : -0.05)];
    traceLimb(c, [root, knee, foot], [0.045, 0.036, 0.026], Math.min(steps, 4));
    const aim = Math.atan2(foot[1] - knee[1], foot[0] - knee[0]);
    if (steps < 3) {
      c.moveTo(foot[0] + 0.06, foot[1]);
      c.arc(foot[0], foot[1], 0.06, 0, TAU);
      return;
    }
    for (const turn of [-1, -0.35, 0.35, 1]) {
      const toe = polar(0.062, aim + turn, foot[0], foot[1]);
      traceLimb(c, [foot, toe], [0.014, 0.014], 1);
      c.moveTo(toe[0] + 0.022, toe[1]);
      c.arc(toe[0], toe[1], 0.022, 0, TAU);
    }
  });
  // The head
  const [hx, hy] = spine[0];
  c.moveTo(hx + 0.13, hy - 0.1);
  c.ellipse(hx, hy - 0.1, 0.125, 0.135, 0, 0, TAU);
  for (const s of [-1, 1]) {
    c.moveTo(hx + s * 0.095 + 0.055, hy - 0.16);
    c.arc(hx + s * 0.095, hy - 0.16, 0.055, 0, TAU);
  }
}

type Humour = 'wide' | 'sly' | 'sleep' | 'love' | 'hidden';

function geckoFace(pen: Pen, [hx, hy]: Dot, skin: string, { gold, white, pink, line }: Paints, humour: Humour, look: Look) {
  const mark = distinct(skin, [line, white], 100);
  for (const s of [-1, 1]) {
    const [x, y] = [hx + s * 0.092, hy - 0.16];
    if (humour === 'sleep' || humour === 'hidden') pen.arc(mark, 0.016, x, y - 0.01, 0.032, 0.2, Math.PI - 0.2);
    else {
      pen.ball(distinct(skin, [gold, white], 60), x, y, 0.045, 0.045, 0, 0.012);
      pen.disc(look.ink, x + (humour === 'sly' ? 0.014 : 0), y, 0.013, 0.032);
      if (humour === 'sly') pen.line(mark, 0.018, [x - 0.045, y - 0.03], [x + 0.045, y - 0.03]);
    }
  }
  pen.arc(mark, 0.015, hx, hy - 0.11, 0.075, 0.35, Math.PI - 0.35);
  for (const s of [-1, 1]) pen.disc(mark, hx + s * 0.02, hy - 0.2, 0.007);
  if (humour === 'love') for (const [x, y, r] of [[0.2, -0.32, 0.05], [0.32, -0.46, 0.036]]) pen.form(pink, (c) => {
    c.moveTo(hx + x, hy + y + r);
    c.bezierCurveTo(hx + x - r * 2, hy + y - r * 0.2, hx + x - r * 0.8, hy + y - r * 1.5, hx + x, hy + y - r * 0.4);
    c.bezierCurveTo(hx + x + r * 0.8, hy + y - r * 1.5, hx + x + r * 2, hy + y - r * 0.2, hx + x, hy + y + r);
  }, 0.01);
}

const [HIGH, DOWN] = [1.62, 1.98];
type Tone3 = readonly [string, string, string];

/** A curtain that hangs from y = 0.06, and a way to paint any part of the same cloth in other tones */
class Curtain {
  constructor(readonly pen: Pen, readonly w: number, readonly folds: number, readonly design: number, readonly size: number) {}
  paint(tones: Tone3, [x0, y0, x1, y1]: Box, shade: boolean) {
    const { pen, w, folds, design, size } = this;
    const { ctx, look } = pen;
    const half = w / folds / 2;
    for (let i = 0; i < folds * 2; i++) {
      const [a, b] = [i * half, (i + 1) * half];
      if (b < x0 || a > x1) continue;
      ctx.save();
      ctx.beginPath();
      ctx.rect(a - 0.002, y0, half + 0.004, y1 - y0);
      ctx.clip();
      // The cloth goes up and down over the folds
      const slope = i % 2 ? -0.34 : 0.34;
      ctx.transform(1, slope, 0, 1, 0, -slope * (i % 2 ? b : a));
      const pad = half * 0.36;
      if (design < 0) pen.flat(tones[0], a - 0.01, y0 - pad, half + 0.02, y1 - y0 + pad * 2);
      else clothFill(pen, design, [a - 0.01, y0 - pad, b + 0.01, y1 + pad], size, ...tones);
      ctx.restore();
      if (shade) {
        const dark = i % 2 ? b : a;
        pen.facet(withAlpha(look.ink, 0.2), [dark, y0], [dark + (i % 2 ? -1 : 1) * half * 0.62, y0], [dark + (i % 2 ? -1 : 1) * half * 0.42, y1], [dark, y1]);
        if (pen.pixel < 62) continue;
        const lit = i % 2 ? a : b;
        pen.facet(withAlpha(look.pale, 0.13), [lit, y0], [lit + (i % 2 ? 1 : -1) * half * 0.4, y0], [lit + (i % 2 ? 1 : -1) * half * 0.26, y1], [lit, y1]);
      }
    }
  }
  hem(c: Ctx) {
    const { w, folds } = this;
    c.moveTo(0, 0.06);
    c.lineTo(w, 0.06);
    c.lineTo(w, HIGH);
    for (let i = folds * 2 - 1; i >= 0; i--) c.lineTo((i * w) / folds / 2, HIGH + (i % 2 ? 0.035 : 0));
    c.closePath();
  }
}

// scheme-mode: semantic — bg tints the wall, foregrounds the cloth and with it the skin of the lizards
export const curtainRailLizards: PatternGenerator = {
  name: 'curtain-rail-lizards',
  displayName: 'Curtain Rail Lizards',
  description:
    'The lizards live on the curtains and choose their skin by the cloth. One matches its flowers so well that nobody ever finds it, one has fallen for a tassel, and the plain curtain is empty, or is it?',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const foldSize = getParam(options, paramDefs, 'foldSize');
    const clothDesigns = Math.round(getParam(options, paramDefs, 'clothDesigns'));
    const lizards = getParam(options, paramDefs, 'lizards');

    const look = lookOf(bg, fgColors);
    const { night, single, ink, pale } = look;
    const paints = paintsOf(look);
    const { red, gold, blue, white, line, wood, brown, cream, plum, coral } = paints;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.31, 80);
    const [slideX, slideY, first, firstCloth] = rolls(forkRand(rand), 4);
    const bayAt = forkPlaces(rand);
    const lizardAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    const wall = night ? lerpColor(bg, single ? pale : near(look, 250, 0.4), 0.2) : single ? by(0.86) : lerpColor(near(look, 30, 0.8), bg, 0.5);
    const floor = single ? by(0.36) : toned(look, brown, 0.32);
    const sky = single ? by(0.2) : toned(look, lerpColor(blue, plum, 0.4), 0.24);
    const wide = 0.84;
    // Three curtains, a window, three curtains, a window
    const bay = wide * 3 + 0.72;
    const [offX, offY] = [(slideX - 0.5) * bay, (slideY - 0.5) * DOWN];

    for (let row = Math.floor((-halfY - offY) / DOWN) - 1; row * DOWN + offY < halfY; row++) {
      const top = row * DOWN + offY;
      if (top + DOWN < -halfY) continue;
      pen.flat(wall, -halfX - 0.1, top - 0.14, halfX * 2 + 0.2, DOWN + 0.02);
      const shift = offX + row * 1.31;
      const from = Math.floor((-halfX - shift) / bay) - 1;
      const until = Math.ceil((halfX - shift) / bay);
      for (let col = from; col <= until; col++) {
        const left = shift + col * bay;
        const own = rolls(bayAt(row, col), 6);
        // ── The window ─────────
        pen.at(left + wide * 3, top, 1, (p) => {
          p.box(white, -0.02, 0.1, 0.76, 1.12, [0.36, 0.36, 0.02, 0.02]);
          const pane = (c: Ctx) => c.roundRect(0.04, 0.16, 0.64, 1.02, [0.32, 0.32, 0.01, 0.01]);
          p.form(sky, pane, 0.008);
          p.clip(pane, () => {
            p.disc(lerpColor(sky, coral, 0.4), 0.36, 1.3, 0.7, 0.46);
            p.disc(lerpColor(sky, coral, 0.75), 0.36, 1.36, 0.6, 0.34);
            p.disc(cream, 0.2 + own[0] * 0.3, 0.42, 0.09);
            for (let i = 0; i < 4; i++) {
              const h = 0.2 + wrap(i * 3 + Math.floor(own[1] * 9), 4) * 0.08;
              p.flat(lerpColor(sky, ink, 0.45), i * 0.18, 1.2 - h, 0.17, h);
              for (let k = 0; k < 2; k++) if (wrap(i + k + Math.floor(own[2] * 7), 3)) p.flat(gold, i * 0.18 + 0.045 + (k % 2) * 0.055, 1.24 - h + k * 0.08, 0.034, 0.045);
            }
          });
          p.line(white, 0.035, [0.36, 0.16], [0.36, 1.18]);
          p.line(white, 0.035, [0.04, 0.68], [0.68, 0.68]);
          p.box(white, -0.08, 1.2, 0.88, 0.08, 0.02);
          // Somebody has been watching the cloth for hours
          if (own[3] < 0.62) p.at(0.32 + own[4] * 0.1, 1.2, 0.46, (q) => {
            const coat = lerpColor(ink, wood, own[5]);
            q.limb(coat, [[0.16, -0.06], [0.42, 0.02], [0.4, 0.3]], [0.055, 0.05, 0.04]);
            q.blob(coat, [[-0.14, -0.6], [0.14, -0.6], [0.26, -0.24], [0.24, 0], [-0.24, 0], [-0.26, -0.24]]);
            q.at(0, -0.72, 0.25, (h) => beastHead(h, { kind: 'cat', fur: coat, soft: cream, dark: ink }, 'awake', paints), 0, false, 0.09);
            for (const s of [-1, 1]) q.ball(coat, s * 0.09, -0.02, 0.08, 0.05);
          }, 0, false, 0.026);
        });
        pen.flat(floor, left - 0.01, top + 1.7, bay + 0.02, DOWN - 1.7 - 0.12);
      }
      pen.box(white, -halfX - 0.2, top + 1.64, halfX * 2 + 0.4, 0.09);

      // ── The curtains ─────────
      for (let col = from; col <= until; col++) for (let k = 0; k < 3; k++) {
        const x = shift + col * bay + k * wide - 0.04;
        if (x + wide + 0.4 < -halfX || x - 0.4 > halfX) continue;
        const serial = col * 3 + k + row * 5 + Math.floor(first * 60);
        const plain = wrap(serial, 11) === 6;
        const design = plain ? -1 : wrap(serial + Math.floor(firstCloth * CLOTHS), clothDesigns);
        const given = clothTones(paints, serial, Math.floor(firstCloth * 8));
        const base = distinct(wall, [given[0], red, blue, gold, line], 45);
        const mark = distinct(base, [given[1], given[2], white, line], 90);
        const tones: Tone3 = [base, mark, distinct(mark, [given[2], white, line], 80)];
        const w = wide + 0.08;
        const small = unit < 62;
        const folds = Math.max(2, Math.round((small ? 3 : 4) / foldSize));
        pen.at(x, top, 1, (p) => {
          const curtain = new Curtain(p, w, folds, design, [0.2, 0.2, 0.24, 0.3, 0.2, 0.2, 0.3, 0.26, 0.3, 0.26, 0.3, 0.22, 0.21, 0.21][Math.max(0, design)]);
          p.form(base, (c) => curtain.hem(c));
          p.clip((c) => curtain.hem(c), () => {
            curtain.paint(tones, [0, 0, w, HIGH + 0.06], true);
            p.flat(withAlpha(ink, 0.14), 0, 0, w, 0.1);
            p.flat(tones[2], 0, HIGH - 0.08, w, 0.05);
          });

          // ── Who lives here ─────────
          for (const spot of [0, 1]) {
            const mine = rolls(lizardAt(row, col, k, spot), 7);
            const hidden = plain ? spot === 0 : spot === 0 && wrap(serial, 5) === 2;
            if (plain && spot === 1) continue;
            if (!hidden && mine[0] > (spot ? lizards * 0.86 : lizards)) continue;
            if (top + (spot ? 0.6 : 0) > halfY || top + (spot ? 1.9 : 1.1) < -halfY) continue;
            const pose = CLIMBS[Math.floor(mine[1] * 3)];
            const size = hidden ? 0.8 : 0.64 + mine[2] * 0.12;
            const cx = 0.3 + mine[3] * (w - 0.6);
            const cy = spot ? 1.21 + mine[4] * 0.05 : 0.47 + mine[4] * 0.05;
            const turn = (mine[5] - 0.5) * 1.5 + (mine[6] < 0.18 ? Math.PI : 0);
            const steps = p.pixel * size > 90 ? 6 : small ? 2 : 3;
            const place = (draw: () => void) => {
              ctx.save();
              ctx.translate(cx, cy);
              ctx.rotate(turn);
              ctx.scale(size, size);
              draw();
              ctx.restore();
            };
            // Another tone, else the same cloth
            const lift = lightness(base) > lightness(by(0.5)) ? line : white;
            const skin: Tone3 = hidden
              ? [lerpColor(tones[0], lift, 0.07), lerpColor(tones[1], tones[0], 0.08), tones[2]]
              : [lerpColor(tones[0], lift, 0.34), lerpColor(tones[1], tones[0], 0.05), tones[2]];
            const edge = hidden ? lerpColor(base, line, 0.34) : lerpColor(line, base, 0.12);
            ctx.save();
            ctx.beginPath();
            place(() => traceGecko(ctx, pose, steps));
            // The path stays, the scale of the pen is the curtain's again
            if (!hidden) {
              ctx.strokeStyle = withAlpha(white, 0.85);
              ctx.lineWidth = Math.max(0.055, 3 / p.pixel);
              ctx.lineJoin = 'round';
              ctx.stroke();
            }
            ctx.strokeStyle = edge;
            ctx.lineWidth = Math.max(hidden ? 0.012 : 0.028, 1.4 / p.pixel);
            ctx.stroke();
            ctx.clip();
            const far = size * 0.8;
            curtain.paint(skin, [cx - far, cy - far, cx + far, cy + far], false);
            ctx.restore();
            place(() => {
              const face = new Pen(ctx, look, p.pixel * size, 0.012);
              geckoFace(face, pose.spine[0], skin[0], paints, hidden ? 'hidden' : wrap(serial + spot, 9) === 4 ? 'love' : (['wide', 'sly', 'wide', 'sleep'] as const)[wrap(serial + spot * 2, 4)], look);
            });
          }
          // Rings
          for (let i = 0; i <= folds; i++) p.arc(gold, 0.022, (i * w) / folds + (i === 0 ? 0.03 : i === folds ? -0.03 : 0), 0.035, 0.045, 0, TAU);
          // A tassel on a cord at the seam
          if (wrap(serial, 4) === 1) p.at(w - 0.02, 0.05, 1, (q) => {
            const silk = distinct(base, [gold, red, white], 90);
            q.curve(silk, 0.024, [[0, 0], [0.05, 0.3], [0.01, 0.62]]);
            q.ball(silk, 0.01, 0.66, 0.05);
            q.poly(silk, [[-0.035, 0.7], [0.055, 0.7], [0.085, 0.94], [-0.065, 0.94]]);
            for (const t of [-0.03, 0.01, 0.05]) q.line(deep(look, silk, 0.35), 0.01, [t * 0.6 + 0.004, 0.75], [t, 0.92]);
            q.box(deep(look, silk, 0.25), -0.035, 0.7, 0.09, 0.035, 0.01);
          });
        });
      }
      // The rail
      const rail = single ? by(0.12) : toned(look, brown, 0.24);
      pen.box(rail, -halfX - 0.3, top - 0.03, halfX * 2 + 0.6, 0.055, 0.02);
      for (let col = from; col <= until; col++) pen.ball(gold, shift + col * bay + wide * 3 + 0.36, top, 0.055);
    }
    ctx.restore();
  },
};
