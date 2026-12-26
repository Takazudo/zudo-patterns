import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'currentForce', label: 'Current Force', min: 0.2, max: 1.4, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'leafSize', label: 'Leaf Size', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'swimmers', label: 'Swimmers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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

type Trace = (c: Ctx) => void;
type Tone3 = readonly [string, string, string];
type Kind = 'lost' | 'held' | 'otter' | 'post' | 'fish' | 'octopus' | 'turtle' | 'snail' | 'crab';
const KINDS: readonly Kind[] = ['otter', 'fish', 'lost', 'post', 'turtle', 'held', 'fish', 'octopus', 'snail', 'crab'];

/** A sea horse looking to the right, about one high, its middle at the origin */
function seaHorse(pen: Pen, [base, mark, second]: Tone3, lost: boolean) {
  const { look } = pen;
  const eye = distinct(base, [look.ink, look.pale], 90);
  // Fin on the back
  pen.poly(second, [[-0.12, -0.12], [-0.34, -0.2], [-0.28, -0.08], [-0.36, 0], [-0.26, 0.05], [-0.28, 0.14], [-0.1, 0.12]]);
  pen.limb(base, lost ? [[0.02, 0.1], [0.08, 0.32], [-0.04, 0.5], [-0.24, 0.52], [-0.34, 0.4]] : [[0.02, 0.1], [0.04, 0.34], [-0.1, 0.5], [-0.24, 0.4], [-0.16, 0.28], [-0.06, 0.34]], lost ? [0.13, 0.08, 0.055, 0.04, 0.02] : [0.13, 0.08, 0.06, 0.045, 0.035, 0.02]);
  const body: Trace = (c) => traceSmooth(c, [[-0.1, -0.36], [0.06, -0.3], [0.16, -0.12], [0.2, 0.06], [0.1, 0.24], [-0.08, 0.2], [-0.14, 0], [-0.12, -0.18]]);
  pen.form(base, body);
  pen.clip(body, () => {
    for (let i = 0; i < 6; i++) pen.line(mark, 0.036, [0.02, -0.2 + i * 0.08], [0.3, -0.23 + i * 0.08]);
  });
  // Head, snout and crown
  for (const [x, y] of [[-0.16, -0.62], [-0.06, -0.68], [0.05, -0.66]]) pen.limb(mark, [[x * 0.6 - 0.01, -0.5], [x, y]], [0.035, 0.022]);
  pen.limb(base, [[0.02, -0.42], [0.2, -0.38], [0.33, -0.33]], [0.12, 0.055, 0.05]);
  pen.ball(base, -0.01, -0.43, 0.14);
  pen.disc(base, 0.1, -0.4, 0.07);
  if (lost) {
    pen.ball(look.pale, 0.03, -0.46, 0.06);
    pen.disc(look.ink, 0.045, -0.45, 0.03);
    for (const [x, y] of [[0.24, -0.02], [0.2, 0.1]]) pen.limb(second, [[0.12, y], [x + 0.08, y - 0.1]], [0.03, 0.02]);
  } else pen.arc(eye, 0.026, 0.02, -0.44, 0.045, Math.PI, TAU);
  pen.disc(withAlpha(look.single ? look.ink : near(look, 5, 0.5), 0.5), 0.02, -0.355, 0.04, 0.028);
}

function fish(pen: Pen, [base, mark, second]: Tone3, design: number, paints: Paints, post: boolean) {
  const { look } = pen;
  const { white, red, gold, line, wood, blue } = paints;
  pen.blob(second, [[-0.34, 0], [-0.62, -0.26], [-0.54, 0], [-0.62, 0.26]]);
  pen.blob(second, [[-0.16, -0.2], [-0.02, -0.4], [0.2, -0.34], [0.16, -0.18]]);
  const body: Trace = (c) => traceSmooth(c, [[-0.4, 0], [-0.16, -0.24], [0.18, -0.25], [0.44, -0.04], [0.42, 0.08], [0.18, 0.24], [-0.16, 0.22]]);
  pen.form(base, body);
  pen.clip(body, () => {
    if (design === 0) for (const x of [-0.24, -0.06, 0.1]) pen.limb(mark, [[x, -0.3], [x + 0.05, 0], [x, 0.3]], [0.04, 0.05, 0.04], 0);
    else if (design === 1) for (let i = 0; i < 9; i++) pen.disc(mark, -0.28 + (i % 5) * 0.11, -0.14 + Math.floor(i / 5) * 0.2 + (i % 2) * 0.07, 0.035);
    else if (design === 2) for (const y of [-0.13, 0.02, 0.16]) pen.limb(mark, [[-0.4, y], [0.14, y * 1.1]], [0.03, 0.036], 0);
    else for (let i = 0; i < 12; i++) pen.arc(mark, 0.026, -0.28 + (i % 4) * 0.13 + (Math.floor(i / 4) % 2) * 0.06, -0.14 + Math.floor(i / 4) * 0.13, 0.055, -1.4, 1.4);
    pen.disc(lerpColor(base, look.pale, 0.4), 0.34, 0.02, 0.17, 0.3);
  });
  pen.limb(second, [[0.02, 0.04], [-0.12, 0.14], [-0.2, 0.12]], [0.05, 0.06, 0.015]);
  pen.ball(white, 0.27, -0.06, 0.07);
  pen.disc(look.ink, 0.29, -0.05, 0.036);
  pen.arc(look.ink, 0.022, 0.38, 0.05, 0.05, 0.4, Math.PI - 0.2);
  if (!post) return;
  // Cap, bag and letters of the post, with great dignity
  pen.line(look.ink, 0.03, [0.02, -0.24], [-0.1, 0.02], [-0.06, 0.24]);
  pen.at(-0.02, 0.26, 1, (p) => {
    for (const [x, a] of [[-0.09, -0.2], [0.03, 0.06], [0.13, 0.3]]) p.at(x, -0.06, 1, (q) => {
      q.box(white, -0.08, -0.12, 0.16, 0.14, 0.01);
      q.line(lerpColor(white, line, 0.6), 0.014, [-0.08, -0.12], [0, -0.04], [0.08, -0.12]);
    }, a);
    p.box(wood, -0.19, -0.05, 0.4, 0.21, [0.02, 0.02, 0.06, 0.06]);
    p.box(lerpColor(wood, look.ink, 0.25), -0.19, -0.06, 0.4, 0.1, [0.02, 0.02, 0.06, 0.06]);
    p.disc(gold, 0.01, 0.04, 0.025);
  });
  const cap = distinct(base, [blue, red, line], 60);
  pen.at(0.21, -0.23, 1, (p) => {
    p.blob(cap, [[-0.17, 0.02], [-0.19, -0.13], [0, -0.2], [0.17, -0.12], [0.16, 0.02]]);
    p.limb(line, [[-0.14, 0.02], [0.14, 0.03], [0.27, 0.07]], [0.03, 0.034, 0.018]);
    p.disc(gold, 0.04, -0.08, 0.034);
  }, 0.24);
  pen.limb(line, [[0.36, -0.005], [0.4, 0.02], [0.45, -0.01]], [0.01, 0.022, 0.006], 0);
}

function otter(pen: Pen, paints: Paints, leaf: Tone3, roll: number) {
  const { look } = pen;
  const { pink } = paints;
  const fur = furOfKind(look, paints, 'otter', roll);
  // Asleep on its back, feet up
  pen.limb(fur.fur, [[-0.42, 0.06], [-0.7, 0.12], [-0.86, 0.02]], [0.09, 0.07, 0.03]);
  pen.blob(fur.fur, [[-0.5, 0], [-0.3, -0.18], [0.1, -0.2], [0.34, -0.1], [0.34, 0.12], [0.06, 0.2], [-0.3, 0.17]]);
  pen.disc(fur.soft, -0.05, -0.08, 0.28, 0.08);
  for (const x of [-0.44, -0.34]) pen.limb(fur.fur, [[x, -0.08], [x - 0.05, -0.25]], [0.05, 0.055]);
  pen.at(0.46, -0.07, 0.235, (h) => beastHead(h, fur, 'sleep', paints), 0.35, false, 0.09);
  for (const x of [0.05, 0.17]) pen.limb(fur.fur, [[x + 0.06, -0.06], [x, -0.18], [x - 0.07, -0.13]], [0.05, 0.045, 0.045]);
  // Wrapped for the night
  for (const x of [-0.26, -0.06]) pen.limb(leaf[0], [[x - 0.12, 0.28], [x - 0.04, 0.02], [x + 0.05, -0.22], [x + 0.16, -0.32]], [0.03, 0.075, 0.07, 0.015]);
  for (const x of [-0.26, -0.06]) pen.curve(leaf[1], 0.022, [[x - 0.09, 0.22], [x - 0.02, 0], [x + 0.06, -0.22]]);
  pen.disc(withAlpha(pink, 0.6), 0.3, 0.02, 0.05, 0.035);
}

// scheme-mode: semantic — bg tints the water, all foreground colours are kelp and animals
export const kelpForestCurrents: PatternGenerator = {
  name: 'kelp-forest-currents',
  displayName: 'Kelp Forest Currents',
  description:
    'In the kelp forest all lean the same way when the current comes. A sea horse forgot to hold on, an otter is wrapped for the night, and a fish with the post swims against it with great dignity.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const currentForce = getParam(options, paramDefs, 'currentForce');
    const leafSize = getParam(options, paramDefs, 'leafSize');
    const swimmers = getParam(options, paramDefs, 'swimmers');

    const look = lookOf(bg, fgColors);
    const { night, single, ink, pale } = look;
    const paints = paintsOf(look);
    const { red, orange, gold, green, lime, teal, plum, white, line, coral, pink, wood } = paints;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.236, 62);
    const [slideX, slideY, first, phase] = rolls(forkRand(rand), 4);
    const spotAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const water = single ? lerpColor(bg, night ? pale : ink, 0.12) : lerpColor(near(look, 195, night ? 0.2 : 0.6), bg, 0.14);
    pen.flat(water, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    // Light falls in from above, against the lean of the kelp
    for (let i = Math.floor((-halfX - halfY) / 1.9) - 1; i * 1.9 < halfX + halfY + 1; i++) {
      const x = (i + slideX) * 1.9;
      const end = halfY + 0.1;
      pen.facet(withAlpha(night ? pale : white, night ? 0.08 : 0.26), [x + end * 0.4, -end], [x + end * 0.4 + 0.75, -end], [x - end * 0.4 + 0.75, end], [x - end * 0.4, end]);
    }

    /** The current: how far everything at this place is pushed to the right */
    const push = (x: number, y: number) => currentForce * (0.62 * Math.sin(y * 0.72 + phase * TAU + x * 0.13) + 0.2 * Math.sin(y * 1.55 + x * 0.32 + phase * 9) - y * 0.16);
    const GAP = 1.06;
    const lean = (x: number, y: number) => Math.atan2(0.2, push(x, y - 0.1) - push(x, y + 0.1)) - Math.PI / 2;
    const tones: Tone3[] = [];
    for (const [a, b] of [[green, lime], [gold, orange], [teal, green], [plum, pink], [lime, green]]) {
      const base = distinct(water, [a, b, line, white], 45);
      tones.push([base, lerpColor(base, ink, 0.34), distinct(base, [b, white, line], 45)]);
    }
    const reach = halfY * 0.16 * currentForce + currentForce * 0.85 + 1;
    const [k0, k1] = [Math.floor((-halfX - reach) / GAP) - 1, Math.ceil((halfX + reach) / GAP) + 1];
    const step = unit > 60 ? 0.14 : 0.26;
    const far = Math.ceil((halfY + 0.8) / step) * step;

    /** One long plant from the ground to the light */
    const plant = (k: number, layer: number, wide: number, dim: number, leaves: boolean) => {
      const own = rolls(spotAt(layer, k), 4);
      const root = (k + 0.5 + (own[0] - 0.5) * 0.3 + slideX) * GAP;
      const raw = tones[wrap(k * 2 + layer + Math.floor(first * 5), 5)];
      const [base, dark, mark] = raw.map((tone) => (dim > 0 ? lerpColor(tone, water, dim) : tone));
      const w = wide * (0.85 + own[1] * 0.3);
      const at = (y: number, off = 0): Dot => [root + push(root, y) + off, y];
      if (leaves) for (let i = Math.floor(-far / 0.5); i * 0.5 < far; i++) {
        // All of them stream the same way
        const y = (i + own[2]) * 0.5;
        const [x] = at(y);
        if (Math.abs(x) > halfX + 1.2) continue;
        const side = wrap(i, 3) === 0 ? -1 : 1;
        const size = leafSize * (0.62 + wrap(i * 3 + k, 4) * 0.08);
        const swing = 0.16 * Math.sin(y * 2 + k) - currentForce * 0.24;
        pen.at(x, y, size, (p) => {
          const blade: Trace = (c) => traceSmooth(c, side > 0 ? [[0, 0.06], [0.24, -0.02], [0.5, -0.04], [0.78, -0.2], [1.08, -0.2], [0.82, 0], [0.58, 0.12], [0.3, 0.16]] : [[0, 0.06], [-0.16, -0.1], [-0.14, -0.34], [0.02, -0.56], [0.24, -0.72], [0.14, -0.46], [0.12, -0.2]]);
          p.form(lerpColor(base, dark, side > 0 ? 0 : 0.4), blade);
          p.curve(mark, 0.03, side > 0 ? [[0.1, 0.07], [0.5, 0.03], [0.9, -0.14]] : [[-0.02, -0.06], [-0.03, -0.3], [0.12, -0.52]]);
          p.ball(mark, side > 0 ? 0.05 : 0, 0.05, 0.075);
        }, swing, false, 0.02);
      }
      const ribbon: Trace = (c) => {
        for (let y = -far; y <= far; y += step) c.lineTo(...at(y, -w - 0.045 * Math.sin(y * 7 + k)));
        for (let y = far; y >= -far; y -= step) c.lineTo(...at(y, w + 0.045 * Math.sin(y * 7 + k + 1.6)));
        c.closePath();
      };
      pen.form(base, ribbon);
      pen.stroke(dark, w * 0.3, (c) => {
        for (let y = -far; y <= far; y += step) c.lineTo(...at(y, w * 0.34));
      });
      pen.stroke(mark, 0.034, (c) => {
        for (let y = -far; y <= far; y += step) c.lineTo(...at(y, -w * 0.38));
      });
    };
    for (let k = k0; k <= k1; k++) plant(k + 0.5, 1, 0.1, night ? 0.66 : 0.6, false);
    for (let k = k0; k <= k1; k++) plant(k, 2, 0.15, 0, true);

    // Those who live here
    const [WIDE, DOWN] = [1.44, 1.14];
    for (let row = Math.floor(-halfY / DOWN - slideY) - 1; (row + slideY) * DOWN < halfY + DOWN; row++) for (let col = Math.floor(-halfX / WIDE) - 2; col * WIDE < halfX + WIDE * 1.6; col++) {
      const own = rolls(spotAt(3, col, row), 7);
      const kind = KINDS[wrap(col * 3 + row * 4 + Math.floor(first * 30), KINDS.length)];
      if (own[0] > swimmers && kind !== 'post') continue;
      let x = (col + wrap(row, 2) * 0.5 + (own[1] - 0.5) * 0.24 + slideX) * WIDE;
      const y = (row + 0.5 + (own[2] - 0.5) * 0.26 + slideY) * DOWN;
      if (kind === 'held' || kind === 'snail' || kind === 'octopus') {
        // They hold on to the nearest plant
        const k = Math.round((x - push(x, y)) / GAP - slideX - 0.5);
        const root = (k + 0.5 + (rolls(spotAt(2, k), 1)[0] - 0.5) * 0.3 + slideX) * GAP;
        x = root + push(root, y);
      }
      if (Math.abs(x) > halfX + 0.9 || Math.abs(y) > halfY + 0.9) continue;
      const slope = lean(x, y);
      const drift = slope * 0.4;
      const pool = [coral, gold, red, white, orange, pink, plum, teal];
      const base = distinct(water, [pool[Math.floor(own[3] * 8)], white, red, line], 75);
      const skin: Tone3 = [base, distinct(base, [pool[wrap(Math.floor(own[3] * 8) + 3, 8)], white, line], 80), distinct(base, [pool[wrap(Math.floor(own[3] * 8) + 5, 8)], white, line], 50)];
      const leafy = tones[wrap(Math.floor(own[4] * 5), 5)];
      if (kind === 'otter') pen.at(x, y, 1, (p) => otter(p, paints, leafy, own[4]), drift - 0.08);
      else if (kind === 'post') pen.at(x, y, 0.98, (p) => fish(p, skin, 3, paints, true), 0.05, true);
      else if (kind === 'fish') for (const [dx, dy, size] of [[-0.24, 0.1, 0.72], [0.34, -0.22, 0.56]]) pen.at(x + dx, y + dy, size, (p) => fish(p, skin, Math.floor(own[5] * 4), paints, false), drift - 0.12);
      else if (kind === 'lost') {
        pen.at(x, y, 0.94, (p) => seaHorse(p, skin, true), 1.15 + own[5] * 0.5);
        for (const [dx, dy] of [[-0.62, 0.2], [-0.7, 0.02], [-0.6, -0.16]]) pen.curve(withAlpha(white, 0.8), 0.03, [[x + dx, y + dy], [x + dx + 0.12, y + dy - 0.04], [x + dx + 0.24, y + dy]]);
      } else if (kind === 'held') pen.at(x + 0.14, y - 0.34, 0.9, (p) => seaHorse(p, skin, false), slope * 0.6);
      else if (kind === 'turtle') pen.at(x, y, 1, (p) => {
        const flesh = distinct(water, [lime, gold, white], 60);
        const shell = distinct(flesh, [wood, green, line], 60);
        for (const pts of [[[0.16, 0.08], [0.24, 0.32], [0.08, 0.44]], [[-0.24, 0.08], [-0.36, 0.24], [-0.46, 0.24]], [[0.2, -0.1], [0.12, -0.36], [-0.04, -0.4]]] as const) p.limb(flesh, pts, [0.09, 0.09, 0.03]);
        p.ball(flesh, 0.46, -0.06, 0.15, 0.125);
        const dome: Trace = (c) => traceSmooth(c, [[-0.42, 0.08], [-0.24, -0.2], [0.06, -0.26], [0.32, -0.08], [0.3, 0.1], [-0.06, 0.17]]);
        p.form(shell, dome);
        p.clip(dome, () => clothFill(p, 4, [-0.44, -0.3, 0.36, 0.2], 0.16, shell, distinct(shell, [gold, white, line], 50), flesh));
        p.disc(ink, 0.5, -0.08, 0.027);
        p.arc(ink, 0.02, 0.5, -0.02, 0.05, 0.3, 2);
      }, drift - 0.14);
      else if (kind === 'octopus') pen.at(x, y, 1, (p) => {
        for (let i = 0; i < 6; i++) {
          const s = i < 3 ? -1 : 1;
          const n = i % 3;
          p.limb(skin[0], [[s * 0.08, 0.02], [s * (0.2 + n * 0.1), 0.16 + n * 0.02], [s * (0.24 + n * 0.09), 0.36 - n * 0.09], [s * (0.1 + n * 0.12), 0.42 - n * 0.1]], [0.065, 0.055, 0.045, 0.02]);
        }
        p.blob(skin[0], [[-0.21, 0.08], [-0.27, -0.2], [-0.12, -0.42], [0.12, -0.42], [0.27, -0.2], [0.21, 0.08], [0, 0.13]]);
        for (const [dx, dy, r] of [[-0.12, -0.3, 0.04], [0.06, -0.34, 0.03], [0.15, -0.24, 0.036]]) p.disc(skin[1], dx, dy, r);
        for (const s of [-1, 1]) {
          p.ball(white, s * 0.1, -0.1, 0.066);
          p.disc(ink, s * 0.1 + 0.02, -0.09, 0.034);
        }
        p.arc(ink, 0.022, 0, -0.01, 0.045, 0.2, Math.PI - 0.2);
      }, slope * 0.5);
      else if (kind === 'snail') pen.at(x, y, 0.8, (p) => {
        p.limb(skin[2], [[-0.34, 0.2], [0, 0.18], [0.28, 0.14], [0.36, -0.06]], [0.03, 0.09, 0.09, 0.08]);
        for (const dx of [0.33, 0.43]) {
          p.line(skin[2], 0.04, [dx, -0.08], [dx + 0.03, -0.28]);
          p.ball(white, dx + 0.03, -0.3, 0.05);
          p.disc(ink, dx + 0.04, -0.3, 0.024);
        }
        p.ball(skin[0], -0.04, -0.08, 0.28);
        p.stroke(skin[1], 0.045, (c) => {
          for (let i = 0; i <= 20; i++) c.lineTo(...polar(0.02 + i * 0.0105, i * 0.55, -0.04, -0.08));
        });
      }, slope - Math.PI / 2 + 0.2);
      else pen.at(x, y, 0.95, (p) => {
        // A crab hangs on with both hands
        p.curve(leafy[0], 0.07, [[-0.6, 0.06], [-0.2, -0.33], [0.2, -0.3], [0.64, -0.5]]);
        for (const s of [-1, 1]) {
          for (let i = 0; i < 3; i++) p.line(skin[0], 0.036, [s * 0.18, 0.06 + i * 0.03], [s * (0.36 - i * 0.03), 0.06 + i * 0.09], [s * (0.4 - i * 0.05), 0.2 + i * 0.07]);
          p.limb(skin[0], [[s * 0.2, 0], [s * 0.34, -0.12], [s * 0.26, -0.28]], [0.04, 0.04, 0.04]);
          p.ball(skin[0], s * 0.25, -0.33, 0.1, 0.08, s * 0.5);
          p.line(skin[0], 0.035, [s * 0.08, -0.08], [s * 0.09, -0.2]);
          p.ball(white, s * 0.09, -0.22, 0.054);
          p.disc(ink, s * 0.09 + 0.012, -0.215, 0.026);
        }
        p.ball(skin[0], 0, 0.05, 0.26, 0.17);
        for (const dx of [-0.12, 0, 0.12]) p.disc(skin[1], dx, 0.13, 0.026);
        p.arc(ink, 0.022, 0, 0.02, 0.05, 0.2, Math.PI - 0.2);
      }, drift);
      // Large bubbles, but few
      if (own[6] < 0.42) for (const [dx, dy, r] of [[0.66, -0.4, 0.09], [0.78, -0.6, 0.055]]) {
        pen.disc(withAlpha(white, 0.28), x + dx, y + dy, r);
        pen.arc(lerpColor(water, white, 0.75), 0.022, x + dx, y + dy, r, 0, TAU);
        pen.arc(white, 0.022, x + dx, y + dy, r * 0.6, -2.6, -1.7);
      }
    }
    ctx.restore();
  },
};
