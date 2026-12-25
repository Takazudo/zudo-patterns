import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'tinSize', label: 'Tin Size', type: 'slider', min: 0.85, max: 1.25, step: 0.01, defaultValue: 1 },
  { key: 'crowding', label: 'Crowding', type: 'slider', min: 0, max: 1, step: 0.01, defaultValue: 0.6 },
  { key: 'bedtime', label: 'Bedtime', type: 'slider', min: 0, max: 1, step: 0.01, defaultValue: 0.5 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (x: number, y: number, r: number, angle: number): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Motifs shrink more slowly than the control grows, so they stay readable at its
 * far end. The backing scale is folded in here, so the oversample law is `none`.
 */
const zoomOf = (granularity: number, options: PatternOptions) => (granularity > 1 ? granularity ** 0.68 : granularity) * getOversampleScale(options);

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.25);
  const single = strong.every((color) => color === ink || color === pale);
  return {
    bg,
    ink,
    pale,
    brights: single ? [0.62, 0.34, 0.8].map((by) => lerpColor(ink, pale, by)) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
  };
}
const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp01(Math.log(lightness(color) / lightness(ink)) / span);
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}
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
    /** Draws everything in this one colour, for shadows */
    readonly flatColor?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.1 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
    ctx.fill();
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), 0);
  }
  /** Many small discs of one colour */
  dots(color: string, r: number, spots: readonly Dot[]) {
    this.form(
      color,
      (ctx) => {
        for (const [x, y] of spots) {
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, TAU);
        }
      },
      0,
    );
  }
  facet(color: string, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 70 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const trace = (more: number) => {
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
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = deep(look, color, 0.72);
      trace(Math.max(rim, 1.1 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const point of points) ctx.lineTo(...point);
    });
  }
  /** Many short lines of one colour */
  lines(color: string, width: number, list: readonly (readonly [Dot, Dot])[]) {
    this.stroke(color, width, (ctx) => {
      for (const [from, to] of list) {
        ctx.moveTo(...from);
        ctx.lineTo(...to);
      }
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
    ctx.strokeStyle = this.flatColor ?? color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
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
interface Paint {
  metal: string;
  sheet: string;
  backs: readonly string[];
  belly: string;
  cloths: readonly string[];
  gold: string;
  red: string;
  leaf: string;
  wood: string;
  glow: string;
}

type Trace = (ctx: Ctx) => void;

// ── Sardines. The snout is the origin, the body hangs down, one unit is its width. ─────────

const EYE: Dot = [-0.09, 0.5];

function drawBook(pen: Pen, cover: string, paper: string) {
  pen.poly(cover, [[-0.62, -0.3], [0, -0.22], [0.62, -0.3], [0.62, 0.34], [0, 0.42], [-0.62, 0.34]], 0.05);
  for (const s of [-1, 1]) {
    pen.facet(paper, [0, -0.17], [s * 0.54, -0.25], [s * 0.54, 0.26], [0, 0.35]);
    pen.lines(withAlpha(pen.look.ink, 0.5), 0.03, [0, 1, 2].map((k): [Dot, Dot] => [[s * 0.12, -0.05 + k * 0.12], [s * 0.42, -0.09 + k * 0.12]]));
  }
}

function drawPlush(pen: Pen, color: string) {
  const { look } = pen;
  for (const k of [-1.5, -0.5, 0.5, 1.5]) pen.limb(color, [[k * 0.1, 0.05], [k * 0.17, 0.26], [k * 0.24, 0.32]], [0.07, 0.06, 0.05], 0.04);
  pen.ball(color, 0, -0.06, 0.26, 0.24, 0, 0.045);
  pen.dots(look.ink, 0.035, [[-0.09, -0.04], [0.09, -0.04]]);
  pen.arc(look.ink, 0.03, 0, 0.0, 0.07, 0.4, 2.74);
}

function drawMug(pen: Pen, color: string, steam: string) {
  pen.arc(color, 0.07, 0.26, 0.02, 0.12, -1.5, 1.5);
  pen.box(color, -0.24, -0.2, 0.48, 0.44, [0.03, 0.03, 0.12, 0.12], 0.045);
  pen.flat(light(pen.look, color, 0.5), -0.24, -0.04, 0.48, 0.08);
  for (const x of [-0.1, 0.1]) pen.curve(steam, 0.045, [[x, -0.28], [x + 0.06, -0.38], [x - 0.04, -0.48], [x + 0.03, -0.6]]);
}

/** Sleepers use the first six acts, those who are still up the others. */
const ASLEEP = 6;
const ACTS = 14;

function drawSardine(pen: Pen, paint: Paint, length: number, act: number, tone: number, cloth: string) {
  const { look } = pen;
  const back = paint.backs[tone % paint.backs.length];
  const body: Trace = (c) => {
    traceSmooth(c, [[-0.03, 0], [0.13, 0.04], [0.36, 0.34], [0.48, 0.8], [0.5, 1.4], [0.42, length * 0.62], [0.17, length - 0.72], [0.12, length - 0.55]], false);
    c.quadraticCurveTo(0.3, length - 0.3, 0.46, length);
    c.quadraticCurveTo(0.16, length - 0.05, 0, length - 0.28);
    c.quadraticCurveTo(-0.16, length - 0.05, -0.46, length);
    c.quadraticCurveTo(-0.3, length - 0.3, -0.12, length - 0.55);
    traceSmooth(c, [[-0.12, length - 0.55], [-0.17, length - 0.72], [-0.42, length * 0.62], [-0.5, 1.4], [-0.48, 0.8], [-0.34, 0.32], [-0.13, 0.04], [-0.03, 0]], false);
  };
  pen.form(paint.belly, (c) => {
    c.moveTo(-0.03, 0);
    body(c);
  }, 0.05);
  pen.clip(body, () => {
    pen.blob(back, [[-0.12, -0.1], [0.02, 0.2], [0.14, 0.6], [0.13, 1.3], [0.1, length * 0.7], [0.02, length + 0.1], [0.7, length + 0.1], [0.7, -0.1]], 0);
    pen.blob(light(look, back, 0.2), [[0.24, 0.3], [0.34, 0.8], [0.32, 1.5], [0.4, 1.5], [0.44, 0.8]], 0);
    pen.dots(deep(look, back, 0.45), 0.05, [0, 1, 2, 3, 4].map((k): Dot => [0.1 - k * 0.012, 1.12 + k * 0.26]));
    pen.lines(withAlpha(back, 0.55), 0.03, [0, 1, 2, 3].flatMap((k): [Dot, Dot][] => [[[-0.2, 1.2 + k * 0.3], [-0.12, 1.3 + k * 0.3]], [[-0.34, 1.35 + k * 0.3], [-0.26, 1.45 + k * 0.3]]]));
  });
  pen.arc(deep(look, back, 0.4), 0.045, -0.42, 0.72, 0.56, -0.35, 0.75);

  const [ex, ey] = EYE;
  const asleep = act < ASLEEP;
  const angry = act === 9;
  if (asleep) {
    pen.disc(light(look, back, 0.45), ex, ey, 0.17);
    pen.arc(look.ink, 0.05, ex, ey - 0.03, 0.13, 0.25, 2.9);
  } else {
    pen.ball(look.pale, ex, ey, 0.17, 0.17, 0, 0.045);
    pen.disc(look.ink, ex - (angry ? 0.05 : 0), ey + (act === 6 ? 0.06 : 0.01), act === 10 ? 0.06 : 0.095);
    pen.disc(look.pale, ex + 0.03, ey - 0.03, 0.03);
  }
  pen.disc(withAlpha(paint.red, 0.55), -0.2, 0.75, 0.085, 0.06);
  // The mouth sits at the snout, on the side of the belly
  if (angry || act === 3) pen.blob(paint.red, [[-0.05, 0.06], [-0.22, 0.2], [-0.25, 0.32], [-0.1, 0.26]], 0.04);
  else pen.curve(deep(look, back, 0.5), 0.04, [[-0.05, 0.1], [-0.13, 0.24], [-0.23, 0.27]]);
  if (angry) pen.line(look.ink, 0.06, [ex - 0.2, ey - 0.1], [ex + 0.12, ey - 0.24]);

  if (act === 0 || act === 3) {
    // A nightcap over the forehead, its tip hangs behind
    pen.blob(cloth, [[-0.02, -0.06], [0.34, -0.1], [0.62, 0.22], [0.66, 0.62], [0.52, 0.44], [0.42, 0.56], [0.18, 0.22]], 0.045);
    pen.limb(look.pale, [[-0.05, -0.02], [0.2, 0.22], [0.42, 0.62]], [0.065, 0.07, 0.065], 0.04);
    pen.ball(look.pale, 0.65, 0.68, 0.1, 0.1, 0, 0.04);
  } else if (act === 1) {
    // Sleeping mask
    pen.limb(cloth, [[-0.33, 0.4], [ex, ey - 0.02], [0.44, 0.62]], [0.05, 0.2, 0.05], 0.045);
    pen.arc(look.pale, 0.04, ex, ey - 0.05, 0.11, 0.3, 2.84);
  } else if (act === 5) {
    // Rollers in what would be hair
    for (const [x, y] of [[0.16, 0.12], [0.34, 0.36], [0.44, 0.66]] as const) {
      pen.ball(cloth, x, y, 0.12, 0.09, 0.9, 0.04);
      pen.line(look.pale, 0.03, [x - 0.04, y - 0.05], [x + 0.04, y + 0.05]);
    }
  } else if (act === 6) {
    pen.arc(paint.gold, 0.045, ex, ey, 0.21, 0, TAU);
    pen.line(paint.gold, 0.045, [ex + 0.2, ey + 0.04], [0.42, ey + 0.2]);
  } else if (act === 10) {
    // Headphones
    pen.curve(cloth, 0.08, [[-0.04, 0.8], [0.3, 0.42], [0.2, 0.0]]);
    pen.ball(cloth, 0.17, 0.72, 0.17, 0.2, 0.3, 0.045);
  }
}

/** What a fish has with it on top of the blanket */
function drawLuggage(pen: Pen, paint: Paint, act: number, tone: number, cloth: string) {
  const { look } = pen;
  const back = paint.backs[tone % paint.backs.length];
  const fin = (points: readonly Dot[]) => pen.limb(light(look, back, 0.25), points, [0.09, 0.1, 0.07], 0.045);
  const y = 1.42;
  if (act === 3) {
    const glass = light(look, near(look, 205, 0.8), 0.6);
    pen.disc(look.ink, -0.32, -0.08, 0.265);
    pen.disc(glass, -0.32, -0.08, 0.225);
    pen.disc(look.pale, -0.39, -0.16, 0.06);
  } else if (act === 2) {
    pen.at(-0.03, y - 0.05, 1.15, (at) => drawPlush(at, cloth));
    fin([[0.38, y - 0.2], [0.24, y + 0.06], [-0.02, y + 0.08]]);
  } else if (act === 4) {
    // Hot water bottle
    pen.box(cloth, -0.27, y - 0.2, 0.54, 0.66, 0.16, 0.045);
    pen.box(cloth, -0.09, y - 0.34, 0.18, 0.17, 0.03, 0.045);
    pen.lines(light(look, cloth, 0.5), 0.04, [0, 1, 2].map((k): [Dot, Dot] => [[-0.15, y + k * 0.13], [0.15, y + k * 0.13]]));
    fin([[0.38, y - 0.14], [0.24, y + 0.1], [0.04, y + 0.1]]);
  } else if (act === 6) {
    pen.at(-0.02, y - 0.1, 1, (at) => drawBook(at, cloth, look.pale));
    for (const s of [-1, 1]) pen.ball(light(look, back, 0.25), s * 0.55, y + 0.02, 0.12, 0.09, s * 0.6, 0.045);
  } else if (act === 7) {
    pen.at(-0.05, y - 0.12, 0.95, (at) => drawMug(at, cloth, withAlpha(look.pale, 0.9)));
    fin([[0.4, y - 0.1], [0.26, y + 0.08], [0.08, y + 0.02]]);
  } else if (act === 8) {
    // Knitting
    pen.blob(cloth, [[-0.42, y - 0.02], [0.3, y - 0.05], [0.34, y + 0.5], [0.1, y + 0.42], [-0.12, y + 0.52], [-0.4, y + 0.44]], 0.045);
    pen.lines(light(look, cloth, 0.5), 0.035, [0, 1, 2].map((k): [Dot, Dot] => [[-0.34, y + 0.1 + k * 0.12], [0.26, y + 0.08 + k * 0.12]]));
    pen.lines(paint.gold, 0.055, [[[-0.5, y - 0.2], [0.2, y + 0.02]], [[0.4, y - 0.24], [-0.2, y + 0.02]]]);
    fin([[0.44, y - 0.06], [0.36, y + 0.05], [0.26, y + 0.02]]);
  } else if (act === 11) {
    // Candle
    pen.ball(paint.gold, 0, y + 0.22, 0.27, 0.1, 0, 0.045);
    pen.box(look.pale, -0.08, y - 0.18, 0.16, 0.4, 0.03, 0.04);
    pen.blob(paint.gold, [[0, y - 0.5], [0.09, y - 0.3], [0, y - 0.2], [-0.09, y - 0.3]], 0.03);
    fin([[0.42, y], [0.3, y + 0.2], [0.14, y + 0.2]]);
  } else if (act === 12) {
    // Alarm clock
    for (const s of [-1, 1]) pen.ball(paint.gold, s * 0.17, y - 0.22, 0.1, 0.08, s * 0.7, 0.04);
    pen.ball(cloth, 0, y, 0.27, 0.27, 0, 0.045);
    pen.disc(look.pale, 0, y, 0.19);
    pen.line(look.ink, 0.045, [0, y - 0.12], [0, y], [0.09, y + 0.05]);
  } else if (act === 9) {
    // Both fins on the hips
    fin([[-0.38, y - 0.24], [-0.56, y - 0.02], [-0.3, y + 0.12]]);
    fin([[0.38, y - 0.24], [0.56, y - 0.02], [0.3, y + 0.12]]);
  } else fin([[-0.34, y - 0.2], [-0.18, y + 0.04], [0.06, y + 0.02]]);
}

// ── Tins ─────────

interface Tin {
  /** Half width and half height, the heads lie at the top */
  a: number;
  b: number;
  /** 2 is round, higher is squarer */
  square: number;
  color: string;
  second: string;
  emboss: number;
  pattern: number;
  layout: 'row' | 'ring' | 'mixed';
  sleepers: number;
  start: number;
  key: number;
}

function outlineOf({ a, b, square }: Tin, inset: number, count = 72): Dot[] {
  const fine = Array.from({ length: 180 }, (_, i): Dot => {
    const [c, s] = [Math.cos((i / 180) * TAU), Math.sin((i / 180) * TAU)];
    return [Math.sign(c) * Math.abs(c) ** (2 / square) * (a - inset), Math.sign(s) * Math.abs(s) ** (2 / square) * (b - inset)];
  });
  // Even steps along the rim
  const steps = fine.map((p, i) => Math.hypot(p[0] - fine[(i + 1) % 180][0], p[1] - fine[(i + 1) % 180][1]));
  const total = steps.reduce((sum, step) => sum + step, 0);
  const result: Dot[] = [];
  let [i, walked] = [0, 0];
  for (let k = 0; k < count; k++) {
    const goal = (k / count) * total;
    while (walked + steps[i] < goal) walked += steps[i++];
    result.push(between(fine[i], fine[(i + 1) % 180], (goal - walked) / Math.max(1e-6, steps[i])));
  }
  return result;
}

const traceTin = (points: readonly Dot[]): Trace => (c) => {
  for (const point of points) c.lineTo(...point);
  c.closePath();
};

function drawEmboss(pen: Pen, tin: Tin) {
  const { look } = pen;
  const shine = light(look, tin.color, 0.45);
  const dent = deep(look, tin.color, 0.4);
  const outer = outlineOf(tin, 0.025);
  const inner = outlineOf(tin, 0.095);
  if (tin.emboss === 0) {
    const mid = outlineOf(tin, 0.06, 40);
    pen.dots(dent, 0.027, mid.map(([x, y]) => [x + 0.006, y + 0.008]));
    pen.dots(shine, 0.021, mid);
  } else if (tin.emboss === 1) {
    pen.lines(shine, 0.018, outer.map((p, i): [Dot, Dot] => [p, inner[(i + 1) % inner.length]]));
  } else if (tin.emboss === 2) {
    pen.curve(shine, 0.02, Array.from({ length: 72 }, (_, i) => between(outer[i], inner[i], i % 4 < 2 ? 0.2 : 0.85)), true);
  } else {
    pen.lines(shine, 0.017, outer.flatMap((p, i): [Dot, Dot][] => (i % 2 ? [[p, inner[(i + 1) % 72]], [inner[(i + 1) % 72], outer[(i + 2) % 72]]] : [])));
    pen.dots(tin.second, 0.018, outer.filter((_, i) => i % 6 === 3).map((p, i) => between(p, inner[(i * 6 + 3) % 72], 0.35)));
  }
}

function drawBlanket(pen: Pen, tin: Tin, paint: Paint, top: number, bottom: number) {
  const { look } = pen;
  const { a, color, second, pattern, layout } = tin;
  const base = color;
  const print = distinct(base, [light(look, second, 0.25), look.pale, look.ink], 80);
  const reach = a + 0.1;
  const middle = (top + bottom) / 2;
  if (layout === 'ring') {
    const r = bottom;
    pen.ball(base, 0, 0, r, r, 0, 0.022);
    if (pattern % 2) for (let i = 0; i < 8; i++) pen.at(0, 0, 1, (leaf) => leaf.ball(print, r * 0.52, 0, r * 0.32, r * 0.13, 0, 0), i * (TAU / 8));
    else for (const by of [0.78, 0.46]) {
      pen.dots(print, r * 0.075, Array.from({ length: Math.round(by * 18) }, (_, i) => polar(0, 0, r * by, (i / Math.round(by * 18)) * TAU)));
      pen.arc(print, 0.02, 0, 0, r * (by - 0.16), 0, TAU);
    }
    pen.disc(second, 0, 0, r * 0.17);
    pen.arc(look.pale, 0.05, 0, 0, r - 0.035, 0, TAU);
    return;
  }
  pen.form(base, (c) => c.rect(-reach, top, reach * 2, bottom - top), 0.022);
  pen.clip((c) => c.rect(-reach, top, reach * 2, bottom - top), () => {
    if (pattern === 0) for (let x = -reach; x < reach; x += 0.22) pen.flat(print, x, top, 0.09, bottom - top);
    else if (pattern === 1) {
      for (let j = 0; top + j * 0.17 < bottom; j++) for (let i = 0; -reach + i * 0.17 < reach; i++) if ((i + j) % 2) pen.flat(print, -reach + i * 0.17, top + j * 0.17, 0.17, 0.17);
    } else if (pattern === 2) {
      // Patchwork
      const colors = [base, ...paint.cloths];
      for (let j = 0; top + j * 0.27 < bottom; j++) {
        for (let i = 0; -reach + i * 0.27 < reach; i++) {
          const [x, y] = [-reach + i * 0.27, top + j * 0.27];
          pen.box(colors[(i * 2 + j * 3 + tin.start) % colors.length], x, y, 0.27, 0.27, 0, 0.012);
          if ((i + j) % 2) pen.disc(look.pale, x + 0.135, y + 0.135, 0.045);
        }
      }
    } else if (pattern === 3) {
      const spots: Dot[] = [];
      for (let j = 0; top + j * 0.15 < bottom + 0.1; j++) for (let x = -reach + (j % 2) * 0.1; x < reach; x += 0.2) spots.push([x, top + 0.12 + j * 0.15]);
      pen.dots(print, 0.042, spots);
    } else for (let y = top + 0.14; y < bottom; y += 0.15) pen.curve(print, 0.035, Array.from({ length: Math.ceil(reach * 2 / 0.11) + 1 }, (_, i): Dot => [-reach + i * 0.11, y + (i % 2 ? 0.035 : -0.035)]));
    pen.disc(withAlpha(look.ink, 0.1), 0, bottom + 0.05, reach, (bottom - middle) * 0.5);
  });
}

function drawTin(pen: Pen, tin: Tin, paint: Paint, acts: (index: number) => { act: number; tone: number; cloth: string }) {
  const { look } = pen;
  const { a, b, layout, sleepers } = tin;
  const lit = layout === 'row' && a > 1.2;
  pen.form(tin.color, traceTin(outlineOf(tin, 0)), 0.03);
  drawEmboss(pen, tin);
  pen.form(paint.metal, traceTin(outlineOf(tin, 0.108)), 0.022);
  pen.form(light(look, paint.metal, 0.55), traceTin(outlineOf(tin, 0.126)), 0);
  const inside = outlineOf(tin, 0.152);
  pen.form(deep(look, paint.metal, 0.45), traceTin(inside), 0.02);
  const floor = outlineOf(tin, 0.172);
  const [w, h] = [a - 0.172, b - 0.172];
  pen.clip(traceTin(inside), () => {
    pen.form(paint.sheet, traceTin(floor.map(([x, y]): Dot => [x, y + 0.035])), 0);
    if (layout === 'ring') {
      const width = Math.min(0.42, (h * 2.5) / sleepers);
      const each = Array.from({ length: sleepers }, (_, i) => (i / sleepers) * TAU + tin.start * 0.4);
      for (const [i, turn] of each.entries()) {
        const { act, tone, cloth } = acts(i);
        pen.at(0, 0, 1, (bed) => {
          bed.box(light(look, i % 2 ? tin.second : tin.color, 0.72), -width * 0.56, -h * 0.97, width * 1.12, width * 0.9, 0.07, 0.018);
          bed.at(0, -h * 0.92, width, (fish) => drawSardine(fish, paint, 3, act, tone, cloth), 0, i % 2 === 0, 0.045);
        }, turn);
      }
      drawBlanket(pen, tin, paint, 0, h * 0.92 - width * 1.12);
      for (const [i, turn] of each.entries()) {
        const { act, tone, cloth } = acts(i);
        pen.at(0, 0, 1, (bed) => bed.at(0, -h * 0.92, width, (fish) => drawLuggage(fish, paint, act, tone, cloth), 0, i % 2 === 0, 0.045), turn);
      }
      return;
    }
    const mixed = layout === 'mixed';
    const step = (w * 2) / sleepers;
    const width = Math.min(0.52, step * 0.98);
    /** How far a head lies from the straight edge in a rounded tin */
    const curve = (x: number) => h * (1 - Math.max(0, 1 - (Math.abs(x) / w) ** tin.square) ** (1 / tin.square));
    const spots = Array.from({ length: sleepers }, (_, i) => {
      const x = -w + (i + 0.5) * step;
      const down = mixed && i % 2 === 1;
      const y = -h + 0.06 + curve(Math.max(0, Math.abs(x) - width * 0.2)) * 0.95;
      return { x, y, down, length: mixed ? (h * 1.72) / width : Math.min((h * 2 - 0.36) / width, (h - 0.28 - y) / width), ...acts(i) };
    });
    const pillow = (down: boolean) => {
      for (const [i, spot] of spots.entries()) {
        if (spot.down !== down) continue;
        const y = spot.y - 0.035;
        const wide = mixed ? step * 1.5 : step * 0.96;
        pen.box(light(look, i % 2 ? tin.second : tin.color, 0.74), spot.x - wide / 2, down ? -y - 0.42 : y, wide, 0.42, 0.09, 0.018);
        for (const s of [-1, 1]) pen.line(withAlpha(look.ink, 0.25), 0.012, [spot.x + s * wide * 0.4, (down ? -1 : 1) * (y + 0.07)], [spot.x + s * wide * 0.3, (down ? -1 : 1) * (y + 0.13)]);
      }
    };
    pillow(false);
    if (mixed) pillow(true);
    const place = (spot: (typeof spots)[number], i: number, draw: (pen: Pen) => void) => pen.at(spot.x, spot.down ? -spot.y : spot.y, width, draw, spot.down ? Math.PI : 0, spot.act === 9 ? i % 2 === 1 : (tin.start + i) % 3 === 0, 0.045);
    for (const [i, spot] of spots.entries()) place(spot, i, (fish) => drawSardine(fish, paint, spot.length, spot.act, spot.tone, spot.cloth));
    const neck = -h + 0.06 + width * 1.28;
    const [top, bottom] = mixed ? [neck + 0.04, -neck - 0.04] : [neck, h - 0.45];
    drawBlanket(pen, tin, paint, top, bottom);
    // Everyone makes a bump
    for (const [i, { x }] of spots.entries()) {
      if (i) pen.curve(withAlpha(look.ink, 0.3), 0.022, [[x - step / 2, top + 0.13], [x - step / 2 + 0.012, (top + bottom) / 2], [x - step / 2, bottom - 0.02]]);
      pen.limb(withAlpha(look.pale, 0.16), [[x - width * 0.16, top + 0.2], [x - width * 0.18, bottom - 0.14]], [width * 0.07, width * 0.05], 0);
    }
    pen.box(look.pale, -a, top - 0.045, a * 2, 0.13, 0.05, 0.02);
    if (mixed) pen.box(look.pale, -a, bottom - 0.085, a * 2, 0.13, 0.05, 0.02);
    for (const [i, spot] of spots.entries()) place(spot, i, (fish) => drawLuggage(fish, paint, spot.act, spot.tone, spot.cloth));
    // Two who quarrel, over their heads
    for (const [i, spot] of spots.entries()) if (spot.act === 9) pen.at(spot.x + (i % 2 ? -1 : 1) * step * 0.45, (spot.down ? -1 : 1) * (spot.y + 0.13), 0.16, (cross) => {
      cross.stroke(paint.red, 0.17, (c) => {
        for (let k = 0; k < 4; k++) {
          const [x0, y0] = polar(0, 0, 0.35, k * 1.571 + 0.4);
          const [x1, y1] = polar(0, 0, 0.85, k * 1.571 + 0.4);
          c.moveTo(x0, y0);
          c.lineTo(x1, y1);
        }
      });
    });
  });
  if (layout !== 'row') return;
  // The lid is rolled up over the foot of the bed, with its key still in it
  const y = b - 0.17;
  const half = a * (tin.square > 3 ? 0.9 : 0.66);
  pen.flat(withAlpha(look.ink, 0.25), -half, y + 0.07, half * 2, 0.12, 0.05);
  pen.box(light(look, tin.color, 0.12), -half, y - 0.12, half * 2, 0.24, 0.07, 0.026);
  pen.flat(light(look, tin.color, 0.55), -half + 0.05, y - 0.075, half * 2 - 0.1, 0.045, 0.02);
  pen.flat(deep(look, tin.color, 0.3), -half + 0.03, y + 0.06, half * 2 - 0.06, 0.04, 0.02);
  for (const k of [-0.5, 0, 0.5]) pen.at(k * half * 1.1, y - 0.005, 0.06, (sun) => {
    sun.lines(tin.second, 0.3, Array.from({ length: 4 }, (_, i): [Dot, Dot] => [polar(0, 0, 1.1, i * 0.785), polar(0, 0, -1.1, i * 0.785)]));
    sun.disc(tin.second, 0, 0, 0.7);
  });
  if (tin.key > 0.35) pen.at(tin.key > 0.68 ? half - 0.02 : -half + 0.02, y, 1, (key) => {
    key.line(deep(look, paint.metal, 0.7), 0.075, [-0.18, 0], [0.12, 0]);
    key.line(paint.metal, 0.045, [-0.18, 0], [0.12, 0]);
    key.arc(deep(look, paint.metal, 0.7), 0.085, 0.22, 0, 0.1, 0, TAU);
    key.arc(light(look, paint.metal, 0.3), 0.05, 0.22, 0, 0.1, 0, TAU);
  }, 0, tin.key <= 0.68);
  if (lit && tin.start % 3 === 0) {
    // One lamp for two
    const x = tin.start % 2 ? -w * 0.5 : w * 0.5;
    pen.disc(withAlpha(paint.glow, 0.24), x, -h * 0.55, 0.62, 0.52);
    pen.disc(withAlpha(paint.glow, 0.24), x, -h * 0.55, 0.42, 0.36);
    pen.curve(deep(look, paint.metal, 0.6), 0.035, [[x - 0.05, -b + 0.06], [x - 0.02, -b - 0.1], [x, -b + 0.12]]);
    pen.poly(paint.gold, [[x - 0.09, -b + 0.1], [x + 0.09, -b + 0.1], [x + 0.19, -b + 0.29], [x - 0.19, -b + 0.29]], 0.024);
    pen.disc(look.pale, x, -b + 0.3, 0.07, 0.04);
  }
}

// ── What lies between the tins ─────────

function drawLemon(pen: Pen, paint: Paint) {
  const { look } = pen;
  pen.ball(paint.gold, 0, 0, 0.36, 0.36, 0, 0.028);
  pen.disc(look.pale, 0, 0, 0.3);
  for (let k = 0; k < 8; k++) pen.at(0, 0, 1, (piece) => piece.blob(lerpColor(paint.gold, look.pale, 0.25), [[0.05, 0], [0.24, -0.08], [0.27, 0], [0.24, 0.08]], 0), k * 0.785);
}

function drawParsley(pen: Pen, paint: Paint) {
  pen.curve(deep(pen.look, paint.leaf, 0.2), 0.035, [[-0.3, 0.32], [-0.1, 0.08], [0.02, -0.12]]);
  for (const [x, y, r] of [[-0.12, -0.12, 0.13], [0.16, -0.02, 0.13], [0.05, -0.26, 0.14], [-0.22, 0.1, 0.09]]) pen.form(paint.leaf, (c) => {
    for (let k = 0; k <= 16; k++) c.lineTo(...polar(x, y, r * (k % 2 ? 0.72 : 1.15), (k / 16) * TAU));
    c.closePath();
  }, 0.022);
}

function drawOlives(pen: Pen, paint: Paint) {
  const olive = lerpColor(paint.leaf, paint.gold, 0.35);
  pen.line(paint.wood, 0.04, [-0.38, 0.26], [0.38, -0.28]);
  for (const [x, y] of [[-0.18, 0.13], [0.1, -0.08]] as const) {
    pen.ball(olive, x, y, 0.16, 0.13, -0.6, 0.026);
    pen.disc(paint.red, x + 0.09, y - 0.07, 0.045);
    pen.disc(light(pen.look, olive, 0.6), x - 0.05, y - 0.04, 0.03);
  }
}

function drawSlippers(pen: Pen, paint: Paint, color: string) {
  for (const [x, turn] of [[-0.16, -0.15], [0.17, 0.2]] as const) pen.at(x, 0, 1, (shoe) => {
    shoe.blob(light(pen.look, color, 0.6), [[-0.11, 0.3], [-0.13, -0.05], [0, -0.3], [0.13, -0.05], [0.11, 0.3], [0, 0.35]], 0.028);
    shoe.blob(color, [[-0.13, 0.02], [-0.12, -0.18], [0, -0.32], [0.12, -0.18], [0.13, 0.02], [0, 0.07]], 0.028);
    shoe.disc(paint.gold, 0, -0.12, 0.05);
  }, turn);
}

function drawKey(pen: Pen, paint: Paint) {
  const { look } = pen;
  const metal = light(look, paint.metal, 0.2);
  for (const [color, more] of [[deep(look, metal, 0.7), 0.035], [metal, 0]] as const) {
    pen.arc(color, 0.075 + more, 0, -0.24, 0.13, 0, TAU);
    pen.line(color, 0.075 + more, [0, -0.1], [0, 0.38]);
    pen.line(color, 0.075 + more, [0, 0.38], [0.09, 0.38]);
  }
}

/** A sardine that walks in its sleep, upright on its tail */
function drawSleepwalker(pen: Pen, paint: Paint, cloth: string) {
  pen.disc(withAlpha(pen.look.ink, 0.18), 0.02, 0.86, 0.3, 0.07);
  pen.at(0, -0.82, 0.5, (fish) => {
    drawSardine(fish, paint, 3.4, 0, 0, cloth);
    fish.blob(light(fish.look, cloth, 0.5), [[-0.52, 1.08], [0, 1.0], [0.52, 1.08], [0.62, 2.5], [0, 2.62], [-0.62, 2.5]], 0.045);
    fish.dots(cloth, 0.07, [[-0.3, 1.5], [0.02, 1.4], [0.3, 1.6], [-0.2, 2.0], [0.12, 1.9], [0.38, 2.2], [-0.36, 2.3], [0, 2.4]]);
    for (const y of [1.3, 1.5]) fish.limb(light(fish.look, paint.backs[0], 0.25), [[-0.1, y], [-0.6, y - 0.06], [-0.95, y - 0.02]], [0.1, 0.1, 0.09], 0.045);
  });
}

/** Seen from above, stretched out beside the tins, with one paw over the rim */
function drawCat(pen: Pen, paint: Paint, fur: string) {
  const { look } = pen;
  const mark = deep(look, fur, 0.42);
  const soft = light(look, fur, 0.75);
  pen.disc(withAlpha(look.ink, 0.2), 0.12, 0.2, 1.7, 0.68);
  pen.limb(fur, [[1.2, 0.2], [1.72, 0.3], [1.86, -0.2], [1.55, -0.55], [1.25, -0.72]], [0.15, 0.15, 0.14, 0.13, 0.12], 0.035);
  for (const [x, y, t] of [[1.66, 0.28, 0.6], [1.84, -0.06, 0.1], [1.72, -0.4, -0.9]]) pen.at(x, y, 1, (ring) => ring.flat(mark, -0.14, -0.04, 0.28, 0.08, 0.03), t);
  pen.limb(fur, [[0.9, 0.42], [0.62, 0.78], [0.2, 0.82]], [0.28, 0.17, 0.13], 0.035);
  pen.blob(fur, [[-0.85, -0.3], [-0.3, -0.6], [0.5, -0.62], [1.2, -0.5], [1.5, 0.0], [1.25, 0.52], [0.5, 0.58], [-0.3, 0.52], [-0.85, 0.35]], 0.035);
  for (let i = 0; i < 6; i++) {
    const x = -0.3 + i * 0.27;
    pen.limb(mark, [[x, -0.57], [x + 0.08, -0.25], [x + 0.03, 0.05]], [0.055, 0.05, 0.015], 0);
    pen.limb(mark, [[x + 0.1, 0.5], [x + 0.12, 0.32], [x + 0.08, 0.2]], [0.045, 0.035, 0.012], 0);
  }
  pen.curve(withAlpha(look.ink, 0.4), 0.03, [[0.72, 0.46], [0.66, 0.2], [0.86, -0.04], [1.12, -0.06]]);
  // Paws, one of them over a rim
  pen.limb(fur, [[-0.72, 0.3], [-1.05, 0.66], [-1.5, 0.85]], [0.19, 0.16, 0.15], 0.035);
  pen.limb(fur, [[-0.7, -0.25], [-1.2, -0.62], [-1.75, -0.72], [-2.16, -0.62]], [0.19, 0.16, 0.15, 0.16], 0.035);
  for (const [x, y] of [[-1.55, 0.86], [-2.2, -0.61]]) {
    pen.ball(soft, x, y, 0.19, 0.17, 0, 0.032);
    pen.lines(look.ink, 0.024, [-1, 1].map((s): [Dot, Dot] => [[x - 0.17, y + s * 0.055], [x - 0.08, y + s * 0.05]]));
  }
  pen.at(-1.0, -0.02, 1, (head) => {
    for (const s of [-1, 1]) {
      head.poly(fur, [[s * 0.42, -0.1], [s * 0.4, -0.62], [s * 0.05, -0.36]], 0.035);
      head.facet(light(look, paint.red, 0.45), [s * 0.35, -0.2], [s * 0.35, -0.48], [s * 0.15, -0.33]);
    }
    head.blob(fur, [[0, -0.4], [0.34, -0.3], [0.5, 0.02], [0.34, 0.32], [0, 0.4], [-0.34, 0.32], [-0.5, 0.02], [-0.34, -0.3]], 0.035);
    for (const k of [-1, 0, 1]) head.limb(mark, [[k * 0.1, -0.37], [k * 0.08, -0.18]], [0.035, 0.015], 0);
    for (const s of [-1, 1]) {
      head.lines(mark, 0.04, [[[s * 0.46, 0.0], [s * 0.34, 0.03]], [[s * 0.44, 0.14], [s * 0.33, 0.13]]]);
      head.disc(soft, s * 0.075, 0.18, 0.12, 0.1);
      head.ball(paint.gold, s * 0.2, -0.03, 0.11, 0.12, 0, 0.03);
      // Its eyes are on the fish
      head.disc(look.ink, s * 0.2 - 0.03, 0.0, 0.055, 0.095);
      head.disc(look.pale, s * 0.2, -0.05, 0.025);
      head.lines(withAlpha(look.ink, 0.7), 0.014, [0, 1, 2].map((k): [Dot, Dot] => [[s * 0.2, 0.16 + k * 0.035], [s * 0.66, 0.08 + k * 0.1]]));
    }
    head.poly(paint.red, [[-0.05, 0.09], [0.05, 0.09], [0, 0.15]], 0.024);
    head.curve(look.ink, 0.026, [[-0.12, 0.2], [-0.05, 0.24], [0, 0.17], [0.05, 0.24], [0.12, 0.2]]);
    head.blob(paint.red, [[-0.03, 0.24], [0.06, 0.23], [0.06, 0.32], [0, 0.34]], 0.02);
  }, -0.12);
}

/** A block of the table, filled with rectangles that touch each other */
const BLOCK_W = 7;
const BLOCK_H = 4;
interface Slot {
  x: number;
  y: number;
  w: number;
  h: number;
  cat?: boolean;
}

function fillBlock(rand: Rand, cat: boolean): Slot[] {
  const taken = Array.from({ length: BLOCK_H }, () => new Array<boolean>(BLOCK_W).fill(false));
  const slots: Slot[] = [];
  const free = (x: number, y: number, w: number, h: number) => {
    if (x + w > BLOCK_W || y + h > BLOCK_H) return false;
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) if (taken[j][i]) return false;
    return true;
  };
  const take = (slot: Slot) => {
    for (let j = slot.y; j < slot.y + slot.h; j++) for (let i = slot.x; i < slot.x + slot.w; i++) taken[j][i] = true;
    slots.push(slot);
  };
  const [catX, catY] = rolls(rand, 2);
  if (cat) take({ x: catX < 0.5 ? 0 : 3, y: catY < 0.5 ? 0 : 2, w: 4, h: 2, cat: true });
  const shapes: readonly Dot[] = [[3, 2], [2, 3], [2, 2], [3, 2], [2, 2], [2, 1], [1, 2], [1, 1]];
  for (let y = 0; y < BLOCK_H; y++) {
    for (let x = 0; x < BLOCK_W; x++) {
      const first = Math.floor(rand() * 5);
      if (taken[y][x]) continue;
      const order = [...shapes.slice(first), ...shapes.slice(0, first)].sort((a, b) => Number(b[0] * b[1] > 2) - Number(a[0] * a[1] > 2));
      const [w, h] = order.find(([sw, sh]) => free(x, y, sw, sh)) ?? [1, 1];
      take({ x, y, w, h });
    }
  }
  return slots;
}

// scheme-mode: categorical — each tin, blanket and night cap takes its own strong palette colour; metal and fish stay silver between ink and paper
export const sardineTinBeds: PatternGenerator = {
  name: 'sardine-tin-beds',
  displayName: 'Sardine Tin Beds',
  description:
    'Bedtime in sardine tins: oval, round and square tins with rolled lids stand rim to rim on a tablecloth, and the sardines in them lie under quilts to read, knit, snore, quarrel and share a lamp while a cat looks on.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const tinSize = getParam(options, paramDefs, 'tinSize');
    const crowding = getParam(options, paramDefs, 'crowding');
    const bedtime = getParam(options, paramDefs, 'bedtime');

    const look = lookOf(bg, fgColors);
    const { brights, single, night } = look;
    const unit = (Math.min(width, height) / granularity) * 0.205 * tinSize;
    const inPicture = pictureTest(options, { unit });
    const place = forkPlaces(rand);
    const [tableRoll, startX, startY, slopeRoll, hueRoll] = rolls(forkRand(rand), 5);

    const table = single ? look.brights[0] : pick(brights, tableRoll);
    const ground = toned(look, table, night ? 0.2 : 0.86);
    const brown = single ? brights[1] : lerpColor(nearestHue(brights, 38), nearestHue(brights, 14), 0.42);
    const blue = single ? brights[0] : nearestHue(brights, 212);
    const metal = lerpColor(toned(look, blue, 0.74), look.pale, 0.3);
    const cloths = brights.map((color) => toned(look, color, single ? lightness(color) / lightness(look.pale) * 0.7 : 0.52));
    const paint: Paint = {
      metal,
      sheet: light(look, toned(look, blue, 0.86), 0.5),
      backs: [toned(look, blue, 0.34), toned(look, blue, 0.46), toned(look, lerpColor(blue, near(look, 150, 0.4), 0.5), 0.4)],
      belly: lerpColor(metal, look.pale, 0.62),
      cloths,
      gold: near(look, 46, 0.76),
      red: near(look, 8, single ? 0.42 : 0.56),
      leaf: near(look, 125, 0.48),
      wood: toned(look, brown, 0.55),
      glow: light(look, near(look, 46, 0.84), 0.3),
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.rotate((slopeRoll - 0.5) * 0.36);
    const pen = new Pen(ctx, look, unit, 0.026);

    // ── Tablecloth with a woven check
    const reach = Math.hypot(width, height) / 2 / unit + 1;
    pen.flat(ground, -reach, -reach, reach * 2, reach * 2);
    const check = withAlpha(night ? light(look, ground, 0.3) : toned(look, table, 0.6), night ? 0.3 : 0.4);
    const weave = 0.5;
    for (let i = -Math.ceil(reach / weave); i <= reach / weave; i++) {
      pen.flat(check, i * weave + startX, -reach, weave / 2, reach * 2);
      pen.flat(check, -reach, i * weave + startY, reach * 2, weave / 2);
    }

    // ── Blocks of tins. Every other row of blocks is pushed along, so no straight lane runs through.
    const blocks = Math.ceil(reach / BLOCK_H) + 2;
    const across = Math.ceil(reach / BLOCK_W) + 2;
    const list: { slot: Slot; x: number; y: number; own: Rand }[] = [];
    for (let j = -blocks; j <= blocks; j++) {
      const push = place(0, j)() * BLOCK_W;
      for (let i = -across; i <= across; i++) {
        const origin: Dot = j === 0 ? [i * BLOCK_W - 2.4 - startX * 2, -1.2 - startY * 1.6] : [i * BLOCK_W + push, j * BLOCK_H - 1.2 - startY * 1.6];
        const [stray] = rolls(place(1, i, j), 1);
        const slots = fillBlock(place(2, i, j), (i === 0 && j === 0) || (stray < 0.3 && (i + j) % 2 === 0));
        for (const [k, slot] of slots.entries()) list.push({ slot, x: origin[0] + slot.x + slot.w / 2, y: origin[1] + slot.y + slot.h / 2, own: place(3 + k, i, j) });
      }
    }
    // The cat comes last, its paw lies over a neighbour
    list.sort((p, q) => Number(p.slot.cat ?? false) - Number(q.slot.cat ?? false));
    const turnOf = (slopeRoll - 0.5) * 0.36;
    for (const { slot, x, y, own } of list) {
      const [px, py] = [x * Math.cos(turnOf) - y * Math.sin(turnOf), x * Math.sin(turnOf) + y * Math.cos(turnOf)];
      if (!inPicture(px, py, Math.hypot(slot.w, slot.h) / 2 + (slot.cat ? 0.7 : 0.2))) continue;
      const [turnRoll, colorRoll, secondRoll, shapeRoll, patternRoll, embossRoll, startRoll, keyRoll, tilt, crowdRoll] = rolls(own, 10);
      if (slot.cat) {
        const furs = [toned(look, lerpColor(paint.gold, paint.red, 0.45), 0.62), toned(look, brown, 0.4), light(look, metal, 0.2)];
        pen.at(x, y, 0.98, (cat) => drawCat(cat, paint, pick(furs, colorRoll)), (tilt - 0.5) * 0.12, (hueRoll * 7) % 1 < 0.5 !== turnRoll < 0.5, 0.032);
        continue;
      }
      const color = pick(cloths, (colorRoll + hueRoll) % 1);
      const second = distinct(color, [pick(cloths, secondRoll), ...cloths, look.pale, look.ink], 90);
      const area = slot.w * slot.h;
      const jitter = (tilt - 0.5) * 0.07;
      if (area === 1) {
        const kind = Math.floor(shapeRoll * 6);
        if (kind !== 5) pen.disc(withAlpha(look.ink, 0.14), x + 0.04, y + 0.07, 0.36, 0.34);
        pen.at(x, y, 1, (item) => {
          if (kind === 0) drawLemon(item, paint);
          else if (kind === 1) drawParsley(item, paint);
          else if (kind === 2) drawOlives(item, paint);
          else if (kind === 3) drawSlippers(item, paint, color);
          else if (kind === 4) drawKey(item, paint);
          else drawTin(item, { a: 0.46, b: 0.46, square: 2, color, second, emboss: 1, pattern: 3, layout: 'mixed', sleepers: 1, start: Math.floor(startRoll * 24), key: 0 }, paint, () => ({ act: 2, tone: 1, cloth: second }));
        }, kind === 5 ? 0 : turnRoll * TAU);
        continue;
      }
      if (area === 2 && shapeRoll < 0.42) {
        const lying = slot.w === 2;
        if (shapeRoll < 0.2) pen.at(x, y, 1, (fish) => drawSleepwalker(fish, paint, color), lying ? -0.35 : jitter, turnRoll < 0.5);
        else for (const s of [-1, 1]) {
          const [ix, iy] = [x + (lying ? s * 0.48 : 0), y + (lying ? 0 : s * 0.48)];
          pen.disc(withAlpha(look.ink, 0.14), ix + 0.04, iy + 0.07, 0.38, 0.36);
          pen.at(ix, iy, 1.08, (item) => {
            if (s < 0) drawLemon(item, paint);
            else if (patternRoll < 0.5) drawParsley(item, paint);
            else drawOlives(item, paint);
          }, turnRoll * TAU);
        }
        continue;
      }
      // The heads can lie on any side: quarter turns that fit the place
      const long = area === 6;
      const upright = slot.h > slot.w;
      const quarter = long ? (upright ? 1 : 0) + (turnRoll < 0.5 ? 0 : 2) : area === 2 ? (upright ? 0 : 1) + (turnRoll < 0.5 ? 0 : 2) : Math.floor(turnRoll * 4);
      const gap = 0.035;
      const [a, b] = long ? [1.5 - gap, 1 - gap] : area === 2 ? [0.5 - gap, 1 - gap] : [1 - gap, 1 - gap];
      const ring = area === 4 && shapeRoll < 0.5;
      const tin: Tin = {
        a,
        b,
        square: ring ? 2 : area === 4 ? (shapeRoll < 0.82 ? 6 : 2.8) : shapeRoll < 0.5 ? 2.7 : 6,
        color,
        second,
        emboss: Math.floor(embossRoll * 4),
        pattern: Math.floor(patternRoll * 5),
        layout: ring ? 'ring' : area === 4 && shapeRoll > 0.64 ? 'mixed' : 'row',
        sleepers: 1,
        start: Math.floor(startRoll * 24),
        key: keyRoll,
      };
      const more = crowding + (crowdRoll - 0.5) * 0.3;
      tin.sleepers = ring ? Math.round(mix(4, 7.4, more)) : long ? Math.round(mix(3, 6.4, more)) : area === 2 ? (more > 0.55 ? 2 : 1) : Math.round(mix(2, 4.6, more));
      const acts = (i: number) => {
        const [sleep, which, tone, cloth] = rolls(place(20 + i, Math.round(x * 8), Math.round(y * 8)), 4);
        const asleep = sleep < bedtime;
        const act = asleep ? (tin.start + i * 5) % ASLEEP : ASLEEP + ((tin.start + i * 3 + Math.floor(which * 2)) % (ACTS - ASLEEP));
        return { act, tone: Math.floor(tone * 3), cloth: distinct(color, [pick(cloths, cloth), ...cloths, look.pale], 80) };
      };
      const turn = quarter * (Math.PI / 2) + jitter;
      pen.at(x + 0.05, y + 0.07, 1, (shade) => shade.form(withAlpha(look.ink, 0.2), traceTin(outlineOf(tin, -0.01)), 0), turn);
      pen.at(x, y, 1, (spot) => drawTin(spot, tin, paint, acts), turn);
    }
    ctx.restore();
  },
};
