import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'canopySize', label: 'Canopy Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'clothDesigns', label: 'Cloth Designs', min: 3, max: 14, step: 1, defaultValue: 14 },
  { type: 'slider', key: 'jumpers', label: 'Jumpers', min: 0.6, max: 1, step: 0.05, defaultValue: 0.95 },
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

/** Fur colours for an animal, taken from the palette */
function furOfKind(look: Look, paints: Paints, kind: Beast, roll: number): Fur {
  const { orange, grey, brown, cream, white, green, blue, wood, pink, line, gold, red, teal } = paints;
  const k = Math.floor(roll * 3);
  const choose = (...list: string[]) => list[k % list.length];
  if (kind === 'fox') return { kind, fur: orange, soft: white, dark: line };
  if (kind === 'frog') return { kind, fur: choose(green, teal), soft: lerpColor(green, white, 0.6), dark: line };
  if (kind === 'sheep') return { kind, fur: white, soft: cream, dark: lerpColor(look.ink, look.pale, 0.24) };
  if (kind === 'pig') return { kind, fur: pink, soft: pink, dark: lerpColor(pink, line, 0.2) };
  if (kind === 'bird') return { kind, fur: choose(blue, red, gold), soft: cream, dark: choose(teal, orange, brown) };
  if (kind === 'owl') return { kind, fur: choose(brown, grey, wood), soft: cream, dark: line };
  if (kind === 'mouse') return { kind, fur: choose(lerpColor(grey, white, 0.2), wood), soft: white, dark: grey };
  if (kind === 'squirrel') return { kind, fur: choose(orange, lerpColor(orange, brown, 0.55), lerpColor(orange, red, 0.4)), soft: cream, dark: brown };
  if (kind === 'dog') return { kind, fur: choose(cream, wood, white), soft: white, dark: choose(brown, brown, line) };
  if (kind === 'hare') return { kind, fur: choose(cream, wood, lerpColor(grey, white, 0.4)), soft: white, dark: brown };
  if (kind === 'goat') return { kind, fur: choose(white, wood, cream), soft: cream, dark: brown };
  return { kind, fur: choose(wood, brown, lerpColor(brown, wood, 0.5)), soft: cream, dark: brown };
}

type Job = 'hang' | 'wave' | 'fast' | 'wait' | 'nervous' | 'eat';

/** A squirrel with a helmet, hands at -0.62, feet at 0, half a unit wide */
function squirrel(pen: Pen, paints: Paints, fur: Fur, helmet: string, belt: string, job: Job) {
  const { look } = pen;
  const { teal, line, wood, brown, white } = paints;
  // The tail is as large as the rest
  const tail: readonly Dot[] = job === 'fast'
    ? [[0.08, -0.12], [0.2, -0.36], [0.2, -0.66], [0.34, -0.92]]
    : [[0.08, -0.08], [0.3, -0.1], [0.4, -0.34], [0.3, -0.54], [0.42, -0.62]];
  pen.limb(fur.fur, tail, [0.05, 0.1, 0.13, 0.12, 0.05]);
  pen.limb(light(look, fur.fur, 0.35), tail.slice(1), [0.03, 0.055, 0.05, 0.02], 0);
  const sits = job === 'wait' || job === 'nervous' || job === 'eat';
  for (const s of [-1, 1]) {
    pen.limb(fur.fur, sits ? [[s * 0.08, -0.08], [s * 0.15, -0.03]] : [[s * 0.07, -0.12], [s * 0.1, 0.02 + (s > 0 ? 0.03 : 0)]], [0.055, 0.04]);
    pen.ball(fur.dark, s * (sits ? 0.15 : 0.12), sits ? -0.015 : 0.035, 0.06, 0.03);
  }
  pen.blob(fur.fur, [[0, -0.4], [0.12, -0.32], [0.16, -0.14], [0.08, -0.02], [-0.08, -0.02], [-0.16, -0.14], [-0.12, -0.32]]);
  pen.disc(fur.soft, 0, -0.16, 0.085, 0.13);
  if (!sits) for (const s of [-1, 1]) pen.line(belt, 0.03, [s * 0.1, -0.32], [s * 0.02, -0.04]);
  const hands: readonly Dot[] = job === 'wave' ? [[-0.17, -0.66], [0.29, -0.46]] : job === 'nervous' ? [[-0.06, -0.22], [0.06, -0.22]] : job === 'eat' ? [[-0.04, -0.24], [0.05, -0.24]] : job === 'wait' ? [[-0.15, -0.14], [0.15, -0.14]] : [[-0.17, -0.66], [0.17, -0.66]];
  pen.at(0, -0.46, 0.145, (p) => {
    beastHead(p, fur, job === 'fast' ? 'open' : job === 'nervous' ? 'sad' : job === 'wave' || job === 'eat' ? 'happy' : 'awake', paints);
    p.form(helmet, (c) => {
      c.moveTo(-1.02, -0.3);
      c.bezierCurveTo(-1.02, -1.4, 1.02, -1.4, 1.02, -0.3);
      c.quadraticCurveTo(0, -0.62, -1.02, -0.3);
    });
    p.line(light(look, helmet, 0.6), 0.14, [-0.5, -0.86], [-0.1, -1.02]);
    // Goggles pushed up
    for (const s of [-1, 1]) p.ball(lerpColor(teal, white, 0.2), s * 0.3, -0.56, 0.24, 0.17, 0, 0.1);
    for (const s of [-1, 1]) p.line(line, 0.09, [s * 1, -0.3], [s * 0.5, 0.86]);
  }, job === 'nervous' ? 0.1 : 0, false, 0.1);
  hands.forEach((hand, i) => {
    const s = i ? 1 : -1;
    pen.limb(fur.fur, [[s * 0.1, -0.31], [s * 0.17, (hand[1] - 0.31) / 2 + (sits ? 0.05 : 0)], hand], [0.035, 0.032, 0.036]);
  });
  if (job === 'eat') {
    pen.ball(wood, 0, -0.27, 0.055, 0.065);
    pen.form(brown, (c) => c.ellipse(0, -0.3, 0.065, 0.035, 0, Math.PI, TAU));
  }
}

function acorn(pen: Pen, { wood, brown }: Paints) {
  pen.blob(wood, [[-0.42, -0.3], [0.42, -0.3], [0.4, 0.24], [0, 0.72], [-0.4, 0.24]]);
  pen.disc(light(pen.look, wood, 0.4), -0.18, 0.06, 0.09, 0.18, 0.2);
  pen.form(brown, (c) => {
    c.moveTo(-0.52, -0.2);
    c.bezierCurveTo(-0.5, -0.8, 0.5, -0.8, 0.52, -0.2);
    c.quadraticCurveTo(0, -0.06, -0.52, -0.2);
  });
  pen.line(brown, 0.12, [0, -0.62], [0.06, -0.84]);
}

/** A handkerchief full of air. Its rim is at y = 0, it is one wide; strings meet at (0, low). */
function canopy(pen: Pen, design: number, [base, mark, second]: readonly [string, string, string], string: string, low: number, hands: number) {
  const { look } = pen;
  for (const x of [-0.46, -0.16, 0.16, 0.46]) pen.line(string, 0.018, [x, 0], [Math.sign(x) * hands, low]);
  // The dark inside
  pen.ball(deep(look, base, 0.55), 0, 0, 0.49, 0.075);
  const dome = (c: Ctx) => {
    c.moveTo(-0.5, 0);
    c.bezierCurveTo(-0.54, -0.6, 0.54, -0.6, 0.5, 0);
    for (const x of [0.33, 0, -0.33]) c.quadraticCurveTo(x, -0.12, x - 0.167, -0.012 + Math.abs(x) * 0.02);
    c.closePath();
  };
  pen.form(base, dome);
  pen.clip(dome, () => {
    clothFill(pen, design, [-0.52, -0.5, 0.52, 0.06], design === 1 || design === 9 ? 0.135 : design === 3 || design === 10 ? 0.2 : 0.17, base, mark, second);
    // A hem, and seams that make it round
    pen.stroke(distinct(base, [second, mark], 80), 0.055, dome);
    for (const x of [-0.24, 0.24]) pen.stroke(withAlpha(look.ink, 0.22), 0.014, (c) => {
      c.moveTo(x * 0.3, -0.5);
      c.quadraticCurveTo(x * 1.05, -0.3, x * 0.7, 0);
    });
    pen.facet(withAlpha(look.ink, 0.13), [0.24, -0.5], [0.6, -0.5], [0.6, 0.1], [0.36, 0.1], [0.38, -0.2]);
  });
  pen.form(withAlpha(look.pale, 0), dome, 0.012, deep(look, base, 0.72));
  // Knots at the corners
  for (const s of [-1, 1]) {
    pen.poly(base, [[s * 0.49, -0.02], [s * 0.6, -0.1], [s * 0.57, 0.03]]);
    pen.poly(base, [[s * 0.49, -0.02], [s * 0.56, 0.09], [s * 0.47, 0.08]]);
    pen.ball(mark, s * 0.49, -0.01, 0.027);
  }
}

/** A sock has little to offer as a parachute */
function sockCanopy(pen: Pen, base: string, mark: string, string: string, low: number, hands: number) {
  for (const x of [-0.14, 0.14]) pen.line(string, 0.018, [x, 0], [Math.sign(x) * hands, low]);
  const sock = (c: Ctx) => {
    c.moveTo(-0.17, 0);
    c.lineTo(-0.16, -0.34);
    c.bezierCurveTo(-0.18, -0.6, 0, -0.64, 0.14, -0.58);
    c.lineTo(0.38, -0.5);
    c.bezierCurveTo(0.54, -0.42, 0.46, -0.22, 0.32, -0.26);
    c.quadraticCurveTo(0.2, -0.3, 0.17, -0.22);
    c.lineTo(0.17, 0);
    c.closePath();
  };
  pen.form(base, sock);
  pen.clip(sock, () => {
    for (let i = 0; i < 4; i++) pen.flat(mark, -0.3, -0.16 - i * 0.12, 0.47, 0.06);
    pen.disc(mark, 0.44, -0.36, 0.13, 0.2);
    pen.disc(mark, -0.12, -0.6, 0.12);
  });
  pen.box(mark, -0.2, -0.07, 0.4, 0.09, 0.03);
}

function owlJudge(pen: Pen, look: Look, paints: Paints, sign: string, happy: boolean) {
  const { white, line, gold } = paints;
  const fur = furOfKind(look, paints, 'owl', 0.1);
  pen.blob(fur.fur, [[0, -0.6], [0.2, -0.44], [0.23, -0.16], [0.1, 0], [-0.1, 0], [-0.23, -0.16], [-0.2, -0.44]]);
  for (let r = 0; r < 3; r++) for (let i = -1; i < 2; i++) pen.arc(light(look, fur.fur, 0.45), 0.018, i * 0.09 + (r % 2) * 0.045 - 0.02, -0.3 + r * 0.09, 0.036, 0, Math.PI);
  for (const s of [-1, 1]) pen.ball(gold, s * 0.07, 0, 0.045, 0.028);
  pen.at(0, -0.56, 0.2, (p) => beastHead(p, fur, 'awake', paints), 0, false, 0.08);
  // The verdict is a face on a paddle
  pen.line(paints.wood, 0.035, [0.24, -0.24], [0.33, -0.56]);
  pen.ball(sign, 0.36, -0.7, 0.17);
  pen.disc(white, 0.36, -0.7, 0.125);
  for (const s of [-1, 1]) pen.disc(line, 0.36 + s * 0.045, -0.73, 0.018);
  pen.arc(line, 0.02, 0.36, happy ? -0.7 : -0.63, 0.05, happy ? 0.3 : Math.PI + 0.3, happy ? Math.PI - 0.3 : TAU - 0.3);
  pen.limb(deep(look, fur.fur, 0.2), [[0.16, -0.38], [0.26, -0.24], [0.27, -0.3]], [0.07, 0.06, 0.03]);
  pen.limb(deep(look, fur.fur, 0.2), [[-0.18, -0.38], [-0.24, -0.2], [-0.16, -0.08]], [0.06, 0.07, 0.03]);
}

function traceLeaf(c: Ctx) {
  c.moveTo(0, 1);
  c.bezierCurveTo(-0.9, 0.5, -0.7, -0.5, 0, -1);
  c.bezierCurveTo(0.7, -0.5, 0.9, 0.5, 0, 1);
}

const JOBS: readonly Job[] = ['hang', 'wave', 'hang', 'fast', 'wave', 'hang'];

// scheme-mode: semantic — bg tints the sky, warm tones for the autumn, all colours for the handkerchiefs
export const squirrelParachuteDay: PatternGenerator = {
  name: 'squirrel-parachute-day',
  displayName: 'Squirrel Parachute Day',
  description:
    'The squirrels test parachutes made of handkerchiefs. One is a sock and falls faster, a nut has its own, the owl judges the landing with a paddle, and a nervous one has been sitting on the branch since Tuesday.',
  paramDefs,

  generate(ctx, options) {
    const { width: fullWidth, height: fullHeight, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const canopySize = getParam(options, paramDefs, 'canopySize');
    const clothDesigns = Math.round(getParam(options, paramDefs, 'clothDesigns'));
    const jumpers = getParam(options, paramDefs, 'jumpers');

    const look = lookOf(bg, fgColors);
    const { night, single, ink, pale } = look;
    const paints = paintsOf(look);
    const { red, orange, gold, brown, blue, coral, line, white, gay } = paints;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.215, 64);
    const [slideX, slideY, first, firstCloth] = rolls(forkRand(rand), 4);
    const placeAt = forkPlaces(rand);
    const treeAt = forkPlaces(rand);

    const { width, height } = enterVisibleFrame(ctx, options);
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    const sky = night ? lerpColor(bg, single ? pale : near(look, 220, 0.4), 0.22) : single ? lerpColor(bg, ink, 0.07) : lerpColor(near(look, 200, 0.8), bg, 0.42);
    const [fullX, fullY] = [fullWidth / 2 / unit, fullHeight / 2 / unit];
    pen.flat(sky, -fullX - 0.1, -fullY - 0.1, fullX * 2 + 0.2, fullY * 2 + 0.2);
    // Calm clouds
    const cloud = lerpColor(sky, night ? pale : white, night ? 0.1 : 0.55);
    const [offX, offY] = [(slideX - 0.5) * 1.2, (slideY - 0.5) * 1.2];
    for (let r = Math.floor(-halfY / 1.7) - 1; r * 1.7 < halfY + 1; r++) for (let c = Math.floor(-halfX / 2.9) - 1; c * 2.9 < halfX + 1; c++) {
      const [u, v] = rolls(treeAt(r, c, 5), 2);
      const [x, y] = [c * 2.9 + u * 1.4 + wrap(r, 2) * 1.4, r * 1.7 + v * 0.7];
      pen.form(cloud, (k) => {
        k.moveTo(x - 0.8, y);
        k.bezierCurveTo(x - 0.9, y - 0.3, x - 0.5, y - 0.36, x - 0.42, y - 0.24);
        k.bezierCurveTo(x - 0.3, y - 0.62, x + 0.22, y - 0.56, x + 0.24, y - 0.28);
        k.bezierCurveTo(x + 0.46, y - 0.42, x + 0.8, y - 0.24, x + 0.76, y);
        k.closePath();
      }, 0);
    }

    // ── The wood below, from far to near ─────────
    const crowns = single ? [by(0.62), by(0.4), by(0.72), by(0.52)] : [orange, gold, red, coral, lerpColor(orange, brown, 0.4), lerpColor(gold, brown, 0.25)];
    const trunk = single ? by(0.16) : toned(look, brown, 0.22);
    const deepness = Math.min(1.35, halfY * 0.75);
    for (const [k, dy, big, mist] of [[0, -deepness, 0.42, 0.62], [1, -deepness * 0.62, 0.52, 0.34], [2, -deepness * 0.18, 0.64, 0.06]] as const) {
      const step = big * 1.18;
      for (let i = Math.floor((-halfX - offX) / step) - 1; i * step + offX < halfX + 1; i++) {
        const [u, v, tone, tall] = rolls(treeAt(k, i), 4);
        const x = i * step + offX * (1 + k) + u * step * 0.4;
        const y = halfY + dy + v * 0.16;
        const color = lerpColor(crowns[wrap(i * 2 + k + Math.floor(tone * 2) + Math.floor(first * 9), crowns.length)], sky, mist);
        pen.limb(lerpColor(trunk, sky, mist), [[x, y + big * 0.2], [x, y + big * 3.4]], [big * 0.08, big * 0.13], 0);
        pen.at(x, y, big * (0.9 + tall * 0.24), (p) => {
          const slim = tall < 0.36;
          p.blob(color, slim
            ? [[0, -1.7], [0.34, -1.1], [0.5, -0.3], [0.46, 0.4], [0.16, 0.72], [-0.16, 0.72], [-0.46, 0.4], [-0.5, -0.3], [-0.34, -1.1]]
            : [[0, -1.05], [0.5, -0.86], [0.78, -0.36], [0.92, 0.14], [0.66, 0.6], [0.2, 0.7], [-0.3, 0.72], [-0.72, 0.5], [-0.9, 0.04], [-0.72, -0.46], [-0.46, -0.88]], k === 2 ? 0.02 : 0);
          // The trunk forks inside the crown
          const wood = lerpColor(lerpColor(trunk, color, 0.25), sky, mist);
          p.limb(wood, [[0, 1.2], [0, slim ? -1.1 : -0.55]], [0.1, 0.02], 0);
          for (const [side, at2] of [[-1, 0.3], [1, 0.06], [-1, -0.2]] as const) p.limb(wood, [[0, at2 + 0.1], [side * (slim ? 0.24 : 0.46), at2 - 0.34]], [0.05, 0.015], 0);
          const spot = lerpColor(color, k === 2 ? pale : sky, 0.32);
          for (const [vx, vy, turn] of slim ? [[-0.2, -0.7, 0.4], [0.24, -0.3, -0.5], [-0.28, 0.2, 0.6], [0.2, 0.34, 0]] : [[-0.42, -0.5, 0.6], [0.24, -0.72, -0.4], [0.58, -0.1, 1], [-0.62, 0.12, -0.7], [0.34, 0.4, 0.4], [-0.28, 0.42, -1]]) p.at(vx, vy, 0.12, (q) => q.form(spot, traceLeaf, 0), turn);
        });
      }
    }

    // ── Leaves fall too ─────────
    for (let r = Math.floor(-halfY / 0.62) - 1; r * 0.62 < halfY; r++) for (let c = Math.floor(-halfX / 0.9) - 1; c * 0.9 < halfX; c++) {
      const [u, v, turn, tone, size] = rolls(placeAt(r, c, 9), 5);
      if (size < 0.3) continue;
      pen.at(c * 0.9 + u * 0.8, r * 0.62 + v * 0.5, 0.035 + size * 0.035, (p) => {
        const color = crowns[Math.floor(tone * crowns.length)];
        p.form(color, traceLeaf, 0.18);
        p.line(lerpColor(color, line, 0.5), 0.12, [0, -0.6], [0, 1.4]);
      }, turn * TAU);
    }

    // ── In the air ─────────
    const gap = 1.25;
    const reach = Math.min(1.75, halfX * 0.62);
    const highest = -halfY + 0.95 + slideY * 0.5;
    const isRight = (i: number) => wrap(i + (slideX < 0.5 ? 1 : 0), 2) === 1;
    /** Whether a branch with its guests is in the way */
    const taken = (x: number, y: number) => {
      const i = Math.round((y + 0.6 - highest) / gap);
      return [i - 1, i, i + 1].some((k) => {
        const at = highest + k * gap;
        return k >= 0 && y - 0.4 < at + 0.1 && y + 0.95 > at - 0.62 && (isRight(k) ? x > halfX - reach - 0.3 : x < -halfX + reach + 0.3);
      });
    };
    const [across, down] = [1.06 * canopySize, 1.62 * canopySize];
    const rope = distinct(sky, [line, white], 110);
    for (let col = Math.floor((-halfX - offX) / across) - 1; col * across + offX - 0.7 < halfX; col++) {
      const lift = wrap(col, 2) * down * 0.5 + offY;
      for (let row = Math.floor((-halfY - lift) / down) - 1; row * down + lift - 0.6 < halfY; row++) {
        const own = rolls(placeAt(row, col), 9);
        const serial = col * 5 + row * 3 + Math.floor(first * 60);
        if (own[0] > jumpers) continue;
        const kind = wrap(col + row * 3 + Math.floor(first * 7), 7);
        const [x, y] = [col * across + offX + (own[1] - 0.5) * 0.16, row * down + lift + (own[2] - 0.5) * 0.2];
        if (taken(x, y)) continue;
        const design = wrap(serial + Math.floor(firstCloth * CLOTHS), clothDesigns);
        const tones = clothTones(paints, serial, Math.floor(firstCloth * 8));
        const cloth: readonly [string, string, string] = [distinct(sky, [tones[0], ...gay], 45), tones[1], tones[2]];
        const fur = furOfKind(look, paints, 'squirrel', own[3]);
        const helmet = distinct(fur.fur, [gay[wrap(serial + 2, 8)], blue, white], 90);
        const sway = (own[4] - 0.5) * 0.24;
        pen.at(x, y, canopySize * (0.9 + own[5] * 0.12), (p) => {
          if (kind === 3) {
            // Speed lines above the sock
            for (const [lx, l] of [[-0.24, 0.3], [0, 0.42], [0.24, 0.26]]) p.line(withAlpha(rope, 0.6), 0.02, [lx, -0.72], [lx, -0.72 - l]);
            sockCanopy(p, cloth[0], distinct(cloth[0], [cloth[1], white, line], 90), rope, 0.3, 0.17);
            p.at(0, 0.96, 1, (q) => squirrel(q, paints, fur, helmet, line, 'fast'), 0, own[6] < 0.5);
          } else if (kind === 5) {
            p.at(0, 0.06, 0.72, (q) => canopy(q, design, cloth, rope, 0.62, 0.05));
            p.at(0, 0.64, 0.2, (q) => acorn(q, paints), sway, false, 0.07);
          } else {
            canopy(p, design, cloth, rope, 0.3, 0.17);
            p.at(0, 0.96, 1, (q) => squirrel(q, paints, fur, helmet, line, JOBS[wrap(serial, 6)] === 'wave' ? 'wave' : 'hang'), 0, own[6] < 0.5);
          }
        }, sway);
      }
    }

    // ── Branches enter from the sides ─────────
    for (let i = 0, y = highest; y < halfY + 0.4; i++, y += gap) {
      const own = rolls(placeAt(i, 777), 6);
      const right = isRight(i);
      ctx.save();
      ctx.translate(right ? halfX : -halfX, y);
      if (right) ctx.scale(-1, 1);
      const bark = single ? by(0.24) : toned(look, brown, 0.3);
      const twig = lerpColor(bark, pale, 0.18);
      pen.limb(bark, [[-0.3, 0.12], [reach * 0.5, 0.03], [reach, -0.1]], [0.13, 0.075, 0.03]);
      pen.limb(bark, [[reach * 0.62, 0], [reach * 0.8, 0.16], [reach * 0.94, 0.2]], [0.04, 0.03, 0.014]);
      pen.curve(twig, 0.02, [[-0.1, 0.08], [reach * 0.36, 0.03], [reach * 0.6, 0]]);
      for (const [k, [u, v, turn]] of [[1, -0.14, 1.5], [0.95, 0.22, 2], [0.8, 0.2, 2.8], [0.98, -0.06, 0.8], [0.7, 0.1, 3.3]].entries()) pen.at(reach * u, v, 0.1, (p) => {
        const color = crowns[wrap(k + i + Math.floor(own[0] * 5), crowns.length)];
        p.at(0, -1, 1, (q) => q.form(color, traceLeaf));
        p.line(lerpColor(color, line, 0.4), 0.09, [0, 0], [0, -1.6]);
      }, turn, false, 0.12);
      const judge = i % 3 === 1;
      const spots = judge ? [0.3] : [0.24, 0.62];
      spots.forEach((u, k) => {
        const fur = furOfKind(look, paints, 'squirrel', own[2 + k]);
        const helmet = distinct(fur.fur, [gay[wrap(i * 3 + k * 2, 8)], blue, white], 90);
        const foot = 0.03 - u * 0.12;
        if (judge) pen.at(reach * u, foot, 1, (p) => owlJudge(p, look, paints, distinct(sky, [red, gold, line], 90), own[4] < 0.55));
        else if (k === 0) {
          // Sweat, and a cloth that is still folded
          pen.at(reach * u, foot, 0.94, (p) => {
            squirrel(p, paints, fur, helmet, line, i % 3 === 0 ? 'nervous' : 'eat');
            if (i % 3 === 0) for (const [sx, sy] of [[-0.24, -0.56], [-0.28, -0.4]]) p.ball(lerpColor(white, blue, 0.25), sx, sy, 0.026, 0.04, 0, 0.008);
          }, 0, true);
        } else pen.at(reach * u, foot, 0.9, (p) => squirrel(p, paints, fur, helmet, line, 'wait'), 0, own[5] < 0.5);
      });
      ctx.restore();
    }
    ctx.restore();
  },
};
