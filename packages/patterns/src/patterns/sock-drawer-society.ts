import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sockSize', label: 'Sock Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'patterns', label: 'Pattern Size (fine to bold)', min: 0.7, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'society', label: 'Society (asleep to lively)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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
  ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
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

// ── Woven, printed and painted patterns. The caller clips them to a shape. ─────────

type Motif = (c: Ctx, x: number, y: number, r: number, i: number, j: number) => void;
const rhomb: Motif = (c, x, y, r) => {
  c.moveTo(x, y - r);
  c.lineTo(x + r * 0.8, y);
  c.lineTo(x, y + r);
  c.lineTo(x - r * 0.8, y);
  c.closePath();
};
const spot: Motif = (c, x, y, r) => {
  c.moveTo(x + r, y);
  c.arc(x, y, r, 0, TAU);
};
const MOTIFS: Record<string, Motif> = {
  dots: (c, x, y, r) => spot(c, x, y, r * 0.62, 0, 0),
  diamonds: rhomb,
  checks: (c, x, y, r, i, j) => {
    if (wrap(i + j, 2) === 0) c.rect(x - r, y - r, r * 2, r * 2);
  },
  triangles: (c, x, y, r) => {
    c.moveTo(x, y - r * 0.8);
    c.lineTo(x + r * 0.86, y + r * 0.72);
    c.lineTo(x - r * 0.86, y + r * 0.72);
    c.closePath();
  },
  stars: (c, x, y, r) => {
    for (let k = 0; k < 16; k++) {
      const [a, q] = [(k / 16) * TAU - Math.PI / 2, k % 2 ? r * 0.44 : r * 0.96];
      if (k) c.lineTo(x + Math.cos(a) * q, y + Math.sin(a) * q);
      else c.moveTo(x + Math.cos(a) * q, y + Math.sin(a) * q);
    }
    c.closePath();
  },
  flowers: (c, x, y, r) => {
    for (let k = 0; k < 5; k++) spot(c, x + Math.cos((k / 5) * TAU - 1.57) * r * 0.56, y + Math.sin((k / 5) * TAU - 1.57) * r * 0.56, r * 0.36, 0, 0);
  },
  hearts: (c, x, y, r) => {
    c.moveTo(x, y + r * 0.8);
    c.bezierCurveTo(x - r * 1.5, y - r * 0.3, x - r * 0.6, y - r * 1.1, x, y - r * 0.35);
    c.bezierCurveTo(x + r * 0.6, y - r * 1.1, x + r * 1.5, y - r * 0.3, x, y + r * 0.8);
  },
  leaves: (c, x, y, r, i) => {
    const s = wrap(i, 2) ? 1 : -1;
    c.moveTo(x - r * 0.7 * s, y + r * 0.8);
    c.quadraticCurveTo(x - r * 0.9 * s, y - r * 0.6, x + r * 0.7 * s, y - r * 0.8);
    c.quadraticCurveTo(x + r * 0.9 * s, y + r * 0.6, x - r * 0.7 * s, y + r * 0.8);
  },
};
const WEAVES = ['bands', 'dots', 'zigzag', 'diamonds', 'stripes', 'checks', 'waves', 'stars', 'scales', 'triangles', 'slant', 'flowers', 'tartan', 'rings', 'nordic', 'hearts', 'argyle', 'leaves'] as const;
type Weave = (typeof WEAVES)[number];

/** Fills an area with one of the patterns. `step` is the size of one repeat. */
function weave(pen: Pen, kind: Weave, mark: string, second: string, [x0, y0, x1, y1]: readonly [number, number, number, number], wanted: number) {
  const { ctx, pixel } = pen;
  const step = Math.max(wanted, 5 / pixel);
  const [i0, i1, j0, j1] = [Math.floor(x0 / step) - 1, Math.ceil(x1 / step) + 1, Math.floor(y0 / step) - 1, Math.ceil(y1 / step) + 1];
  const grid = (motif: Motif, color: string, size = 0.5, brick = true) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) motif(ctx, (i + (brick && wrap(j, 2) ? 0.5 : 0)) * step, j * step, step * size, i, j);
    ctx.fill();
  };
  const rows = (color: string, width: number, trace: (c: Ctx, y: number, j: number) => void) => pen.stroke(color, width, (c) => {
    for (let j = j0; j <= j1; j++) trace(c, j * step, j);
  });
  const zig = (lift: number, half = 0.5) => (c: Ctx, y: number) => {
    for (let i = i0; i <= i1; i++) {
      const [px, py] = [i * step, y + (wrap(i, 2) ? lift : -lift) * step];
      if (i === i0) c.moveTo(px * half * 2, py);
      else c.lineTo(px * half * 2, py);
    }
  };
  if (kind === 'bands') for (let j = j0; j <= j1; j++) pen.flat(wrap(j, 3) === 2 ? second : mark, x0, j * step, x1 - x0, step * (wrap(j, 3) === 2 ? 0.24 : 0.5));
  else if (kind === 'stripes') for (let i = i0; i <= i1; i++) pen.flat(wrap(i, 3) === 2 ? second : mark, i * step, y0, step * (wrap(i, 3) === 2 ? 0.24 : 0.5), y1 - y0);
  else if (kind === 'zigzag') rows(mark, step * 0.36, zig(0.3));
  else if (kind === 'waves') rows(mark, step * 0.34, (c, y) => {
    c.moveTo(i0 * step, y);
    for (let i = i0; i <= i1; i++) c.quadraticCurveTo((i + 0.5) * step, y + (wrap(i, 2) ? 0.6 : -0.6) * step, (i + 1) * step, y);
  });
  else if (kind === 'scales') rows(mark, step * 0.17, (c, y, j) => {
    for (let i = i0; i <= i1; i++) {
      const x = (i + (wrap(j, 2) ? 0.5 : 0)) * step;
      c.moveTo(x + step * 0.5, y);
      c.arc(x, y, step * 0.5, 0, Math.PI);
    }
  });
  else if (kind === 'slant') pen.stroke(mark, step * 0.4, (c) => {
    const h = y1 - y0;
    for (let i = i0 - Math.ceil(h / step); i <= i1; i++) {
      c.moveTo(i * step, y0);
      c.lineTo(i * step + h, y1);
    }
  });
  else if (kind === 'tartan') {
    for (let i = i0; i <= i1; i++) pen.flat(withAlpha(mark, 0.55), i * step * 1.4, y0, step * 0.6, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(withAlpha(mark, 0.55), x0, j * step * 1.4, x1 - x0, step * 0.6);
    for (let i = i0; i <= i1; i++) pen.flat(second, i * step * 1.4 + step * 0.95, y0, step * 0.12, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(second, x0, j * step * 1.4 + step * 0.95, x1 - x0, step * 0.12);
  } else if (kind === 'rings') {
    grid(MOTIFS.dots, mark, 0.7);
    grid(MOTIFS.dots, second, 0.34);
  } else if (kind === 'nordic') for (let j = j0; j <= j1; j++) {
    const y = j * step;
    const row = wrap(j, 4);
    if (row === 0) pen.flat(mark, x0, y - step * 0.16, x1 - x0, step * 0.32);
    else {
      ctx.fillStyle = row === 2 ? second : mark;
      ctx.beginPath();
      for (let i = i0; i <= i1; i++) (row === 2 ? rhomb : MOTIFS.triangles)(ctx, i * step, y, step * (row === 2 ? 0.46 : 0.4), i, j);
      ctx.fill();
    }
  } else if (kind === 'argyle') {
    ctx.fillStyle = mark;
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (wrap(i + j, 2) === 0) rhomb(ctx, i * step, j * step * 1.25, step * 1.25, i, j);
    ctx.fill();
    pen.stroke(second, step * 0.09, (c) => {
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (wrap(i + j, 2) === 0) rhomb(c, i * step, j * step * 1.25 + step * 1.25, step * 1.25, i, j);
    });
  } else {
    grid(MOTIFS[kind], mark, 0.5, kind !== 'checks');
    if (kind === 'flowers') grid(MOTIFS.dots, second, 0.22);
  }
}

// ── Socks. One unit is the height of a tall one; the sole stands on y = 0 and the toe points to the right. ─────────

interface Knit {
  base: string;
  mark: string;
  second: string;
  /** Heel, toe and cuff */
  trim: string;
  kind: Weave;
  step: number;
}
type SockMood = 'mourn' | 'calm' | 'talk' | 'sleep' | 'hot' | 'glad';

interface Sock {
  knit: Knit;
  mood?: SockMood;
  /** Where the hands are: the far one first */
  hands?: readonly [Dot, Dot];
  /** Thick wool with a turned-over cuff */
  woolly?: boolean;
  /** How far the top leans */
  lean?: number;
  extra?: (pen: Pen, head: Dot) => void;
}

function button(pen: Pen, x: number, y: number, r: number, color: string, dark: string) {
  pen.ball(color, x, y, r, r, 0, r * 0.34);
  if (pen.pixel * r > 3) for (const [dx, dy] of [[-0.3, -0.3], [0.3, 0.3], [0.3, -0.3], [-0.3, 0.3]] as const) pen.disc(dark, x + dx * r, y + dy * r, r * 0.17);
  else pen.disc(dark, x, y, r * 0.42);
}

function drawSock(pen: Pen, { knit, mood = 'calm', hands, woolly = false, lean = 0, extra }: Sock) {
  const { look } = pen;
  const { base, mark, second, trim, kind, step } = knit;
  const w = woolly ? 0.24 : 0.185;
  const at = (x: number, y: number): Dot => [x + lean * (-y) ** 1.6, y];
  const shape = (c: Ctx) => {
    c.moveTo(...at(-w, -0.96));
    c.quadraticCurveTo(...at(0, -1.0), ...at(w, -0.96));
    c.bezierCurveTo(...at(w * 0.92, -0.7), ...at(w * 0.86, -0.5), w * 1.0, -0.36);
    c.bezierCurveTo(w * 1.2, -0.27, 0.44, -0.3, 0.55, -0.2);
    c.bezierCurveTo(0.66, -0.08, 0.6, 0, 0.47, 0);
    c.lineTo(-0.06, 0);
    c.bezierCurveTo(-0.24, 0, -0.27, -0.14, -w * 1.02, -0.32);
    c.bezierCurveTo(...at(-w * 0.86, -0.5), ...at(-w * 0.94, -0.7), ...at(-w, -0.96));
    c.closePath();
  };
  const arm = (hand: Dot, far: boolean) => {
    const from = at(far ? w * 0.7 : -w * 0.3, -0.5);
    pen.limb(distinct(base, [trim, look.ink], 60), [from, [(from[0] + hand[0]) / 2, Math.max(from[1], hand[1]) + 0.03], hand], [0.026, 0.024, 0.024]);
    pen.ball(trim, hand[0], hand[1], 0.05, 0.045);
  };
  if (hands) arm(hands[0], true);
  pen.form(base, shape);
  pen.clip(shape, () => {
    weave(pen, kind, mark, second, [-0.32, -1, 0.68, 0.02], step);
    // Heel, toe and a soft fold in the ankle
    pen.ball(trim, -0.19, -0.03, 0.2, 0.19, 0, 0.016);
    pen.ball(trim, 0.6, -0.08, 0.17, 0.24, 0, 0.016);
    pen.form(withAlpha(look.ink, 0.17), (c) => {
      c.moveTo(-0.4, 0.1);
      c.quadraticCurveTo(0.2, -0.1, 0.7, -0.05);
      c.lineTo(0.7, 0.1);
    }, 0);
    pen.curve(withAlpha(look.ink, 0.3), 0.016, [[w * 1.1, -0.34], [w * 0.6, -0.3], [w * 0.2, -0.32]]);
  });
  const [cl, cr] = [at(-w * 1.1, -0.98), at(w * 1.1, -0.98)];
  const cuffHigh = woolly ? 0.22 : 0.15;
  const cuff = (c: Ctx) => {
    c.moveTo(cl[0], cl[1]);
    c.quadraticCurveTo((cl[0] + cr[0]) / 2, cl[1] - 0.045, cr[0], cr[1]);
    c.lineTo(...at(w * 1.08, -0.98 + cuffHigh));
    c.quadraticCurveTo(at(0, -0.98 + cuffHigh)[0], -0.98 + cuffHigh + 0.035, ...at(-w * 1.08, -0.98 + cuffHigh));
    c.closePath();
  };
  pen.form(trim, cuff);
  pen.clip(cuff, () => {
    for (let i = -3; i <= 3; i++) pen.line(deep(look, trim, 0.32), 0.014, at(i * w * 0.3, -1.03), at(i * w * 0.3, -0.98 + cuffHigh));
  });

  // The face sits on a plain patch, so that no pattern hides it
  const [fx, fy] = at(w * 0.12, woolly ? -0.6 : -0.66);
  const plain = lerpColor(base, look.pale, 0.12);
  pen.disc(plain, fx, fy + 0.02, w * 0.82, 0.13);
  const line = distinct(plain, [look.ink, look.pale], 90);
  // No white rounds on a dark face: dark socks get buttons of brass
  const white = contrastRatio(plain, look.ink) < 3.2 ? near(look, 42, 0.62) : distinct(plain, [look.pale, lerpColor(look.ink, look.pale, 0.2)], 60);
  for (const side of [-1, 1]) {
    const ex = fx + side * 0.066 + 0.01;
    if (mood === 'sleep' || mood === 'glad' || mood === 'mourn') pen.arc(line, 0.019, ex, fy - (mood === 'glad' ? 0 : 0.03), 0.034, mood === 'glad' ? Math.PI + 0.2 : 0.2, mood === 'glad' ? TAU - 0.2 : Math.PI - 0.2);
    else button(pen, ex, fy - 0.02, 0.045, white, line);
  }
  if (mood === 'talk' || mood === 'glad' || mood === 'mourn') pen.disc(line, fx + 0.01, fy + 0.085, 0.034, mood === 'talk' ? 0.036 : 0.026);
  else if (mood === 'hot') pen.curve(line, 0.018, [[fx - 0.05, fy + 0.09], [fx - 0.015, fy + 0.07], [fx + 0.02, fy + 0.09], [fx + 0.055, fy + 0.07]]);
  else pen.arc(line, 0.018, fx + 0.01, fy + 0.045, 0.045, 0.4, Math.PI - 0.4);
  extra?.(pen, at(0, -1));
  if (hands) arm(hands[1], false);
}

/** A pair rolled into a ball, resting on y = 0 with a radius of one */
function rolledPair(pen: Pen, knit: Knit, asleep: boolean) {
  const { look } = pen;
  pen.ball(knit.base, 0, -0.92, 1.05, 0.94);
  pen.clip((c) => c.ellipse(0, -0.92, 1.05, 0.94, 0, 0, TAU), () => {
    weave(pen, knit.kind, knit.mark, knit.second, [-1.1, -1.9, 1.1, 0.1], knit.step * 4);
    pen.form(withAlpha(look.ink, 0.17), (c) => {
      c.moveTo(-1.2, -0.5);
      c.quadraticCurveTo(0.2, 0, 1.2, -0.9);
      c.lineTo(1.2, 0.2);
      c.lineTo(-1.2, 0.2);
    }, 0);
    pen.form(knit.trim, (c) => {
      c.moveTo(-1.2, -1.42);
      c.quadraticCurveTo(0, -0.95, 1.2, -1.5);
      c.lineTo(1.2, -2.2);
      c.lineTo(-1.2, -2.2);
    });
    for (let i = -4; i <= 4; i++) pen.curve(deep(look, knit.trim, 0.32), 0.06, [[i * 0.12, -1.95], [i * 0.19, -1.5], [i * 0.24, -1.2]]);
  });
  if (!asleep) return;
  const plain = lerpColor(knit.base, look.pale, 0.12);
  const line = distinct(plain, [look.ink, look.pale], 90);
  pen.disc(plain, 0.05, -0.7, 0.5, 0.38);
  for (const side of [-1, 1]) pen.arc(line, 0.08, 0.05 + side * 0.24, -0.82, 0.13, 0.2, Math.PI - 0.2);
  pen.arc(line, 0.07, 0.05, -0.62, 0.12, 0.3, Math.PI - 0.3);
}

/** A sock folded in half, half a unit wide, on y = 0 */
function foldedSock(pen: Pen, knit: Knit, w: number, h: number) {
  const trace = (c: Ctx) => c.roundRect(-w / 2, -h, w, h, [h * 0.42, h * 0.5, h * 0.5, h * 0.2]);
  pen.form(knit.base, trace);
  pen.clip(trace, () => {
    weave(pen, knit.kind, knit.mark, knit.second, [-w / 2, -h, w / 2, 0], knit.step * 0.8);
    pen.box(knit.trim, -w / 2, -h, w * 0.2, h, 0, 0.012);
    pen.form(withAlpha(pen.look.ink, 0.18), (c) => c.rect(-w / 2, -h * 0.26, w, h * 0.3), 0);
  });
}

/** He eats wool at night, but by day he is polite */
function mothButler(pen: Pen, wing: string, body: string, cup: string) {
  const { look } = pen;
  const mark = distinct(wing, [lerpColor(wing, look.pale, 0.7), look.ink], 60);
  for (const [x, y, rx, ry, turn] of [[-0.24, -0.5, 0.27, 0.17, 0.5], [0.12, -0.52, 0.27, 0.16, -0.62], [-0.2, -0.27, 0.18, 0.11, -0.3], [0.13, -0.28, 0.16, 0.1, 0.3]] as const) {
    pen.ball(wing, x, y, rx, ry, turn);
    pen.ball(mark, x * 1.1, y, 0.06, 0.05, turn, 0);
  }
  pen.limb(body, [[-0.03, -0.12], [-0.04, -0.34], [-0.02, -0.58]], [0.05, 0.08, 0.06]);
  for (const y of [-0.2, -0.29, -0.38]) pen.line(mark, 0.022, [-0.1, y], [0.03, y]);
  for (const dx of [-0.05, 0.02]) pen.line(look.ink, 0.02, [dx, -0.13], [dx + 0.01, 0]);
  pen.ball(body, -0.01, -0.66, 0.1, 0.09);
  for (const side of [-1, 1]) pen.curve(look.ink, 0.018, [[-0.01, -0.73], [side * 0.08, -0.84], [side * 0.17, -0.84]]);
  const face = distinct(body, [look.pale, look.ink], 90);
  for (const x of [-0.03, 0.05]) pen.disc(face, x, -0.67, 0.017, 0.022);
  pen.poly(look.pale, [[-0.02, -0.56], [0.06, -0.6], [0.06, -0.5]], 0.01);
  pen.poly(look.pale, [[-0.02, -0.56], [-0.1, -0.6], [-0.1, -0.5]], 0.01);
  pen.limb(body, [[0.03, -0.46], [0.18, -0.4], [0.3, -0.46]], [0.022, 0.02, 0.018]);
  pen.box(lerpColor(look.ink, look.pale, 0.72), 0.16, -0.5, 0.36, 0.03, 0.015);
  for (const x of [0.24, 0.42]) thimble(pen, x, -0.5, 0.07, cup);
}

/** A cup out of the sewing box, with steam */
function thimble(pen: Pen, x: number, y: number, r: number, color: string) {
  const { look } = pen;
  pen.poly(color, [[x - r, y - r * 1.5], [x + r, y - r * 1.5], [x + r * 0.7, y], [x - r * 0.7, y]]);
  pen.disc(deep(look, color, 0.5), x, y - r * 1.45, r * 0.8, r * 0.2);
  pen.curve(withAlpha(look.pale, 0.7), r * 0.24, [[x, y - r * 2], [x + r * 0.4, y - r * 2.6], [x - r * 0.1, y - r * 3.2], [x + r * 0.2, y - r * 3.8]]);
}

type Scene = 'meeting' | 'bed' | 'twins' | 'wool' | 'story' | 'tea' | 'letter' | 'ladder' | 'packed' | 'dance';
const SCENES: readonly Scene[] = ['meeting', 'packed', 'tea', 'twins', 'story', 'bed', 'wool', 'letter', 'ladder', 'dance'];
const [ACROSS, DOWN] = [1.62, 0.98];

// scheme-mode: semantic — wood toned from a brown of the palette, foregrounds for the wool
export const sockDrawerSociety: PatternGenerator = {
  name: 'sock-drawer-society',
  displayName: 'Sock Drawer Society',
  description:
    'In the sock drawer they live in pairs, and the single ones hold meetings: a widow in stripes speaks, twins are not twins, a woollen one is too warm for everyone, one comes back from the washing machine with a story, and a moth serves tea.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const sockSize = getParam(options, paramDefs, 'sockSize');
    const patterns = getParam(options, paramDefs, 'patterns');
    const society = getParam(options, paramDefs, 'society');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37, 125);
    const seed = rolls(forkRand(rand), 9);
    const placeAt = forkPlaces(rand);
    const knitAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(seed[0] - 0.5) * ACROSS, 0.36 + (seed[1] - 0.5) * 0.3];
    const reach = halfX + 0.2;

    const brown = single ? toned(look, brights[0], 0.5) : lerpColor(near(look, 28, 0.5), near(look, 40, 0.5), 0.4);
    const wood = toned(look, brown, night ? 0.4 : 0.64);
    const grain = lerpColor(wood, ink, 0.24);
    const plank = toned(look, brown, night ? 0.5 : 0.76);
    const paperTone = night ? toned(look, lerpColor(bg, brown, 0.25), 0.14) : lerpColor(bg, brown, 0.16);
    const wools = single
      ? [0.86, 0.3, 0.62, 0.16, 0.74].map((level) => toned(look, brights[0], level))
      : [...brights.map((color) => toned(look, color, night ? 0.6 : 0.5)), ...brights.map((color) => toned(look, color, night ? 0.8 : 0.8)), lerpColor(pale, '#ffffff', 0.2)];
    const kindShift = Math.floor(seed[2] * WEAVES.length);
    const knitOf = (row: number, col: number, k: number): Knit => {
      const own = rolls(knitAt(row, col, k), 5);
      const base = wools[wrap(Math.floor(own[0] * wools.length), wools.length)];
      const mark = distinct(base, [pick(wools, own[1]), pick(wools, own[2]), ...wools, pale, ink], 120);
      const second = distinct(mark, [distinct(base, [pick(wools, own[3]), pale, ink], 100), pale, ink], 60);
      return { base, mark, second, trim: distinct(base, [pick(wools, own[4]), mark, pale, ink], 80), kind: WEAVES[wrap(col * 5 + row * 3 + k * 7 + kindShift, WEAVES.length)], step: 0.135 * patterns };
    };
    const black: Knit = { base: lerpColor(ink, pale, night ? 0.2 : 0.06), mark: pale, second: pale, trim: lerpColor(ink, pale, night ? 0.2 : 0.06), kind: 'bands', step: 0.13 * patterns };
    const red = single ? toned(look, brights[0], 0.4) : near(look, 4, 0.5);
    const water = single ? toned(look, brights[0], 0.7) : near(look, 205, 0.7);
    const gold = near(look, 45, 0.76);
    const thread = distinct(paperTone, [red, ink, pale], 100);

    const sceneShift = Math.floor(seed[3] * SCENES.length);
    const [order, stride] = [pick([1, 3, 7, 9], seed[4]), pick([2, 4, 5, 6], seed[5])];

    for (let row = Math.floor((-halfY - offY) / DOWN) - 1; row <= Math.ceil((halfY - offY) / DOWN) + 1; row++) {
      const y = offY + row * DOWN;
      if (y - DOWN > halfY || y + 0.3 < -halfY) continue;
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      const wallAt = (i: number) => shift + (i - 0.5) * ACROSS + (placeAt(row, i, 1)() - 0.5) * 0.16;
      const top = y - DOWN + 0.2;
      const [first, last] = [Math.floor((-halfX - shift) / ACROSS) - 1, Math.ceil((halfX - shift) / ACROSS) + 1];

      for (let col = first; col <= last; col++) {
        const [x0, x1] = [wallAt(col) + 0.035, wallAt(col + 1) - 0.035];
        if (x1 < -halfX - 0.1 || x0 > halfX + 0.1) continue;
        const own = rolls(placeAt(row, col), 14);
        // The lining of the drawer
        const lining = lerpColor(paperTone, wools[wrap(col * 2 + row, wools.length)], single ? 0.06 : 0.16);
        pen.flat(lining, x0 - 0.05, top, x1 - x0 + 0.1, y - top + 0.1);
        pen.clip((c) => c.rect(x0 - 0.05, top, x1 - x0 + 0.1, y - top + 0.1), () => {
          weave(pen, pick(['dots', 'flowers', 'diamonds', 'stripes', 'leaves'] as const, own[0]), lerpColor(lining, night ? pale : ink, 0.07), lining, [x0, top, x1, y], 0.16 * patterns);
          pen.flat(withAlpha(ink, night ? 0.42 : 0.22), x0 - 0.05, top, x1 - x0 + 0.1, 0.07);
          pen.flat(withAlpha(ink, night ? 0.3 : 0.14), x0 - 0.05, top, 0.1, 1);
        });

        const middle = (x0 + x1) / 2;
        const s = 0.6 * sockSize;
        const floor = y + 0.015;
        const lively = own[1] < society;
        const scene = lively ? SCENES[wrap(col * order + row * stride + sceneShift, SCENES.length)] : 'packed';
        const turned = own[2] < 0.5;
        const sock = (x: number, size: number, k: number, more: Partial<Sock> = {}, toLeft = false, lift = 0, turn = 0) => {
          pen.disc(withAlpha(ink, 0.24), x + (toLeft ? -0.08 : 0.08), floor + 0.004 - lift, 0.27 * size, 0.022);
          pen.at(x, floor - lift, s * size, (p) => drawSock(p, { knit: knitOf(row, col, k), lean: (own[3 + (k % 4)] - 0.5) * 0.12, ...more }), turn, toLeft, 0.026);
        };
        pen.at(middle, 0, 1, () => undefined);
        ctx.save();
        ctx.translate(middle, 0);
        if (turned) ctx.scale(-1, 1);
        const box = (color: string, x: number, w: number, h: number, r = 0.012) => pen.box(color, x, floor - h, w, h, r);
        if (scene === 'meeting') {
          // A widow in stripes speaks from a matchbox
          box(plank, -0.62, 0.38, 0.15);
          box(red, -0.59, 0.32, 0.06, 0);
          sock(-0.44, 0.92, 0, { knit: black, mood: 'mourn', hands: [[0.44, -0.72], [0.36, -0.36]], extra: (p, [hx, hy]) => {
            p.form(withAlpha(ink, night ? 0.75 : 0.62), (c) => {
              c.moveTo(hx - 0.26, hy + 0.02);
              c.quadraticCurveTo(hx, hy - 0.16, hx + 0.24, hy + 0.02);
              c.quadraticCurveTo(hx + 0.34, hy + 0.22, hx + 0.22, hy + 0.26);
              c.quadraticCurveTo(hx, hy + 0.2, hx - 0.18, hy + 0.24);
              c.quadraticCurveTo(hx - 0.36, hy + 0.5, hx - 0.42, hy + 0.62);
              c.quadraticCurveTo(hx - 0.4, hy + 0.2, hx - 0.26, hy + 0.02);
            }, 0.02);
            for (const [dx, dy] of [[-0.05, 0], [0.05, 0.01], [0, -0.05]] as const) p.ball(red, hx + dx, hy + dy, 0.05, 0.05, 0, 0.018);
          } }, false, 0.15);
          for (const [i, x] of [0.06, 0.34, 0.6].entries()) sock(x, 0.72 - i * 0.03 + own[4 + i] * 0.12, i + 1, i === 1 ? { hands: [[-0.1, -0.72], [0.3, -0.4]] } : { mood: i === 2 ? 'glad' : 'calm' }, true);
        } else if (scene === 'bed') {
          box(plank, -0.62, 1.2, 0.2, 0.02);
          for (const [i, x] of [-0.3, 0.16].entries()) {
            pen.box(pale, x - 0.2, floor - 0.32, 0.4, 0.14, 0.06);
            pen.at(x, floor + 0.06, s * 0.98, (p) => drawSock(p, { knit: knitOf(row, col, 0), mood: 'sleep', lean: i ? -0.05 : 0.05 }), i ? -0.07 : 0.07, i > 0, 0.026);
          }
          const quilt = knitOf(row, col, 3);
          const cover = (c: Ctx) => {
            c.moveTo(-0.6, floor - 0.24);
            c.quadraticCurveTo(-0.3, floor - 0.35, -0.06, floor - 0.28);
            c.quadraticCurveTo(0.2, floor - 0.36, 0.56, floor - 0.24);
            c.lineTo(0.57, floor - 0.03);
            c.lineTo(-0.61, floor - 0.03);
            c.closePath();
          };
          pen.form(quilt.base, cover);
          pen.clip(cover, () => weave(pen, 'checks', quilt.mark, quilt.second, [-0.62, floor - 0.4, 0.6, floor], 0.1 * patterns));
          box(plank, -0.65, 0.05, 0.42, 0.02);
          box(plank, 0.56, 0.05, 0.42, 0.02);
        } else if (scene === 'twins') {
          const same = knitOf(row, col, 0);
          const wrong = { ...same, mark: distinct(same.mark, [distinct(same.base, [red, gold, ink, pale], 100), ink, pale], 90) };
          const other = WEAVES[wrap(WEAVES.indexOf(same.kind) + 1, WEAVES.length)];
          sock(-0.32, 1.02, 0, { knit: same, hands: [[0.38, -0.5], [0.3, -0.34]], lean: 0 });
          sock(0.32, 1.02, 0, { knit: { ...wrong, kind: other }, hands: [[0.38, -0.5], [0.3, -0.34]], lean: 0, mood: 'talk' }, true);
          for (const k of [0, 1, 2]) pen.line(thread, 0.016, [-0.05 + k * 0.05, floor - 0.62 - (k === 1 ? 0.03 : 0)], [-0.07 + k * 0.07, floor - 0.7 - (k === 1 ? 0.04 : 0)]);
        } else if (scene === 'wool') {
          const warm: Knit = { ...knitOf(row, col, 0), base: red, mark: lerpColor(red, pale, 0.75), second: gold, trim: pale, kind: 'nordic', step: 0.12 * patterns };
          for (const [i, x] of [-0.42, -0.26, 0.28, 0.44].entries()) pen.curve(withAlpha(gold, 0.95), 0.02, [[x, floor - 0.36], [x + 0.04, floor - 0.44], [x - 0.02, floor - 0.52], [x + 0.03, floor - (i % 2 ? 0.62 : 0.68)]]);
          sock(-0.02, 1.08, 0, { knit: warm, woolly: true, mood: 'glad', hands: [[0.4, -0.62], [-0.36, -0.6]] });
          sock(-0.56, 0.72, 1, { mood: 'hot', hands: [[0.26, -0.6], [-0.3, -0.62]], lean: -0.1, extra: (p, [hx, hy]) => p.form(water, (c) => {
            c.moveTo(hx + 0.28, hy + 0.12);
            c.quadraticCurveTo(hx + 0.38, hy + 0.3, hx + 0.28, hy + 0.31);
            c.quadraticCurveTo(hx + 0.18, hy + 0.3, hx + 0.28, hy + 0.12);
          }) });
          sock(0.62, 0.74, 2, { mood: 'hot', lean: -0.1 }, true);
        } else if (scene === 'story') {
          // Back from the wash, smaller than before
          for (const [i, [bx, r]] of ([[-0.62, 0.09], [-0.5, 0.12], [-0.33, 0.1], [-0.18, 0.07]] as const).entries()) pen.ball(lerpColor(pale, water, i % 2 ? 0.2 : 0.05), bx, floor - r * 0.7, r, r, 0, 0.01);
          sock(-0.4, 0.78, 0, { mood: 'glad', hands: [[0.42, -0.86], [-0.34, -0.8]] });
          for (const [bx, by, r] of [[-0.58, 0.5, 0.04], [-0.26, 0.62, 0.055], [-0.5, 0.64, 0.028], [-0.12, 0.5, 0.032]] as const) {
            pen.ball(withAlpha(water, 0.55), bx, floor - by, r, r, 0, 0);
            pen.arc(lerpColor(water, pale, 0.6), 0.01, bx, floor - by, r, 0, TAU);
          }
          sock(0.22, 0.86, 1, { mood: 'talk', hands: [[0.1, -0.62], [0.24, -0.42]] }, true);
          sock(0.54, 0.98, 2, {}, true);
        } else if (scene === 'tea') {
          pen.ball(gold, 0, floor - 0.2, 0.24, 0.05);
          pen.box(plank, -0.035, floor - 0.18, 0.07, 0.17, 0.01);
          for (const [bx, by] of [[-0.05, -0.012], [0.05, -0.012], [-0.05, 0.014], [0.05, 0.014]] as const) pen.disc(deep(look, gold, 0.6), bx, floor - 0.2 + by, 0.016, 0.008);
          for (const x of [-0.13, 0.13]) thimble(pen, x, floor - 0.22, 0.045, water);
          sock(-0.45, 0.92, 0, { hands: [[0.44, -0.44], [0.3, -0.3]] });
          sock(0.36, 0.84, 1, { mood: 'glad', hands: [[0.32, -0.46], [0.24, -0.3]] }, true);
          pen.at(0.66, floor, 0.62, (p) => mothButler(p, lerpColor(brown, pale, 0.5), lerpColor(ink, brown, 0.4), pale), 0, true, 0.02);
        } else if (scene === 'letter') {
          sock(-0.34, 0.98, 0, { hands: [[0.52, -0.52], [0.4, -0.42]], mood: 'calm' });
          pen.at(0.03, floor - 0.34, 1, (p) => {
            p.box(pale, -0.1, -0.13, 0.22, 0.26, 0.01);
            p.form(red, (c) => MOTIFS.hearts(c, 0.01, -0.04, 0.05, 0, 0), 0);
            for (const ly of [0.045, 0.08]) p.curve(lerpColor(pale, ink, 0.5), 0.01, [[-0.06, ly], [-0.02, ly - 0.012], [0.03, ly + 0.008], [0.07, ly]]);
          }, -0.14);
          for (const [i, k] of [2, 3, 4].entries()) pen.at(0.46, floor - i * 0.12, 1, (p) => foldedSock(p, knitOf(row, col, k), 0.44 - i * 0.03, 0.125), 0, i === 1);
          pen.at(0.44, floor - 0.36, 0.125, (p) => rolledPair(p, knitOf(row, col, 5), true), 0, false, 0.1);
        } else if (scene === 'ladder') {
          const ladderTop = top - 0.02;
          for (const lx of [0.02, 0.22]) pen.curve(thread, 0.018, [[lx, ladderTop], [lx + 0.015, (ladderTop + floor) / 2], [lx, floor]]);
          for (let ly = floor - 0.08; ly > ladderTop; ly -= 0.1) pen.line(thread, 0.016, [0.01, ly], [0.235, ly]);
          sock(0.06, 0.74, 0, { hands: [[0.24, -0.96], [0.2, -0.78]], mood: 'glad', lean: 0.06 }, false, 0.2);
          sock(-0.42, 0.96, 1, { hands: [[0.34, -0.74], [-0.3, -0.5]], mood: 'talk' });
          pen.at(0.56, floor, 0.17, (p) => rolledPair(p, knitOf(row, col, 2), true), 0, false, 0.08);
        } else if (scene === 'dance') {
          sock(-0.26, 0.98, 0, { hands: [[0.4, -0.62], [-0.34, -0.78]], mood: 'glad', lean: 0.1 }, false, 0.02, -0.08);
          sock(0.24, 0.94, 0, { hands: [[0.34, -0.62], [-0.36, -0.8]], mood: 'glad', lean: 0.1 }, true, 0.05, 0.1);
          for (const [nx, ny] of [[-0.6, 0.52], [0.58, 0.58], [0.02, 0.7]] as const) {
            pen.ball(thread, nx, floor - ny, 0.026, 0.02, -0.3, 0);
            pen.line(thread, 0.014, [nx + 0.022, floor - ny], [nx + 0.03, floor - ny - 0.1]);
          }
        } else {
          // Rolled, folded and packed ones, some asleep
          for (const [i, x] of [-0.58, -0.3].entries()) pen.at(x, floor, 0.145, (p) => rolledPair(p, knitOf(row, col, i), i === 0), 0, false, 0.09);
          pen.at(-0.44, floor - 0.25, 0.145, (p) => rolledPair(p, knitOf(row, col, 2), true), 0.1, false, 0.09);
          for (const i of [0, 1, 2, 3]) pen.at(0.08, floor - i * 0.125, 1, (p) => foldedSock(p, knitOf(row, col, 3 + i), 0.46 - (i % 2) * 0.03, 0.13), 0, i % 2 === 1);
          sock(0.5, 1.02, 8, { mood: own[9] < 0.5 ? 'sleep' : 'calm', lean: 0.06 });
        }
        ctx.restore();
      }

      // ── The wooden walls, and the front of the drawer with its knobs
      for (let i = first; i <= last + 1; i++) {
        const x = wallAt(i);
        pen.box(plank, x - 0.045, top - 0.02, 0.09, y - top + 0.06, 0);
        pen.flat(lerpColor(plank, ink, 0.2), x + 0.018, top - 0.02, 0.027, y - top + 0.06);
      }
      pen.box(plank, -reach, y, reach * 2, 0.035, 0);
      pen.box(wood, -reach, y + 0.035, reach * 2, 0.165, 0);
      pen.stroke(grain, 0.009, (c) => {
        for (let i = Math.floor((-reach - shift) / 0.4); i * 0.4 + shift < reach; i++) {
          const [a, b] = rolls(placeAt(row, i, 5), 2);
          const [gx, gy] = [shift + i * 0.4 + a * 0.2, y + 0.07 + b * 0.09];
          c.moveTo(gx, gy);
          c.quadraticCurveTo(gx + 0.16, gy + (a - 0.5) * 0.05, gx + 0.34, gy);
        }
      });
      for (let i = first; i <= last; i++) {
        const x = (wallAt(i) + wallAt(i + 1)) / 2;
        for (const dx of [-0.36, 0.36]) {
          pen.disc(withAlpha(ink, 0.3), x + dx + 0.015, y + 0.135, 0.05);
          pen.ball(gold, x + dx, y + 0.118, 0.046);
          pen.disc(lerpColor(gold, pale, 0.65), x + dx - 0.014, y + 0.104, 0.015);
        }
      }
    }
    ctx.restore();
  },
};
