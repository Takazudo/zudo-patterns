import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'meshSize', label: 'Mesh Size', min: 0.75, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tears', label: 'Tears', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'harbourLife', label: 'Harbour Life', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Motifs shrink more slowly than the control grows, so they stay readable at its
 * far end. The backing scale is folded in here, so the oversample law is `none`.
 */
const zoomOf = (granularity: number, options: PatternOptions) => (granularity > 1 ? granularity ** 0.68 : granularity) * getOversampleScale(options);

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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86', '#6d4430'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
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

const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

/** How far two colours are from each other, 0 to 441 */
function apart(a: string, b: string): number {
  const [[r, g, b1], [r2, g2, b2]] = [hexToRgb(a), hexToRgb(b)];
  return Math.hypot(r - r2, g - g2, b1 - b2);
}

/** The first colour that is easy to tell from `base`, by hue or by brightness */
function distinct(base: string, candidates: readonly string[], far = 105): string {
  return candidates.find((color) => apart(base, color) >= far) ?? contrastingColor(base, candidates);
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
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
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
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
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
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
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

// ── People, one unit tall, their feet at y = 0 ─────────

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  /** Trousers, or a skirt whose hem swings */
  skirt: boolean;
  /** Which hair, 0 to 7 */
  style: number;
}

interface Stance {
  hip: Dot;
  neck: Dot;
  /** Knee and ankle: the leg behind, then the leg in front */
  legs: readonly [readonly [Dot, Dot], readonly [Dot, Dot]];
  /** Elbow and hand: the arm behind, then the arm in front */
  arms: readonly [readonly [Dot, Dot], readonly [Dot, Dot]];
  /** Where the face looks: -1 left, 1 right, 0 to us */
  face: number;
  /** How far the skirt swings, and how wide it opens */
  swing?: number;
  flare?: number;
  /** Turns of the two feet; 0 points where the face looks */
  feet?: readonly [number, number];
}

function drawHead(pen: Pen, { skin, hair, style }: Wear, face: number) {
  const { look, pixel } = pen;
  const long = style === 2 || style === 5;
  if (long) {
    const drop = style === 2 ? 0.17 : 0.1;
    for (const side of [-1, 1]) pen.form(hair, (c) => {
      c.moveTo(side * 0.03, -0.06);
      c.lineTo(side * 0.074, -0.03);
      c.bezierCurveTo(side * 0.105, drop * 0.5, side * 0.075, drop * 0.8, side * 0.1, drop);
      c.quadraticCurveTo(side * 0.05, drop * 1.12, side * 0.034, drop * 0.72);
      c.closePath();
    });
  }
  if (style === 3) pen.ball(hair, -face * 0.045, -0.1, 0.038);
  if (style === 6) pen.limb(hair, [[-face * 0.06, -0.03], [-face * 0.12, 0.0], [-face * 0.13, 0.09]], [0.03, 0.034, 0.012]);
  if (style === 4) for (let i = 0; i < 9; i++) pen.ball(hair, Math.cos(i * 0.52 + 2.6) * 0.07, -0.02 + Math.sin(i * 0.52 + 2.6) * 0.075, 0.032);
  pen.ball(skin, 0, 0, 0.066, 0.075);
  if (style === 7) {
    // A beard and a bare crown
    pen.form(hair, (c) => {
      c.moveTo(-0.066, 0.0);
      c.bezierCurveTo(-0.07, 0.12, 0.07, 0.12, 0.066, 0.0);
      c.quadraticCurveTo(face * 0.02, 0.05, -0.066, 0.0);
    });
  } else {
    pen.form(hair, (c) => {
      c.moveTo(-0.07, 0.012 + face * 0.014);
      c.bezierCurveTo(-0.09, -0.105, 0.09, -0.105, 0.07, 0.012 - face * 0.014);
      c.quadraticCurveTo(0.045, -0.036, face * 0.03, -0.034);
      c.quadraticCurveTo(-0.04, -0.03, -0.07, 0.012 + face * 0.014);
    });
  }
  if (pixel < 42) return;
  const fx = face * 0.02;
  for (const side of [-1, 1]) {
    pen.disc(look.ink, fx + side * 0.024, 0.005, 0.0075, 0.0095);
    pen.disc(near(look, 8, 0.6), fx + side * 0.04, 0.026, 0.011, 0.008);
  }
  if (style !== 7) pen.arc(look.ink, 0.0075, fx, 0.026, 0.018, 0.12 * Math.PI, 0.88 * Math.PI);
}

function drawPerson(pen: Pen, wear: Wear, stance: Stance, extra?: { head?: (pen: Pen) => void; torso?: (pen: Pen) => void }) {
  const { skin, top, low, trim, shoe, skirt } = wear;
  const { hip, neck, legs, arms, face, swing = 0, flare = 0.15, feet = [0, 0] } = stance;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  /** A place on the torso: along the spine from neck (0) to hip (1), and across it */
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const way = face < 0 ? -1 : 1;
  const arm = (i: 0 | 1) => {
    const shoulder = at(0.1, (i ? 1 : -1) * (face ? 0.045 * way : 0.075));
    const [elbow, hand] = arms[i];
    pen.limb(skin, [shoulder, elbow, hand], [0.03, 0.025, 0.017]);
    pen.ball(skin, hand[0], hand[1], 0.023, 0.023, 0, pen.rim * 0.7);
    pen.limb(top, [shoulder, elbow, between(elbow, hand, 0.55)], [0.037, 0.032, 0.028]);
  };
  const leg = (i: 0 | 1) => {
    const [knee, ankle] = legs[i];
    const root = at(0.98, (i ? 1 : -1) * 0.03);
    if (skirt) pen.limb(skin, [root, knee, ankle], [0.048, 0.034, 0.021]);
    else pen.limb(low, [root, knee, between(knee, ankle, 0.93)], [0.055, 0.044, 0.034]);
    pen.at(ankle[0], ankle[1], 1, (foot) => foot.form(shoe, (c) => {
      c.moveTo(-0.026, -0.022);
      c.lineTo(0.022, -0.022);
      c.quadraticCurveTo(0.05, 0.004, 0.088, 0.014);
      c.quadraticCurveTo(0.1, 0.034, 0.08, 0.036);
      c.lineTo(-0.03, 0.036);
      c.closePath();
    }), feet[i], way < 0);
  };
  arm(0);
  leg(0);
  leg(1);
  if (skirt) {
    const [a, b] = [at(0.62, -0.064), at(0.62, 0.064)];
    const drop = 0.27;
    const hem = (t: number): Dot => [hip[0] + swing * 0.8 + (t - 0.5) * 2 * flare, hip[1] + drop - Math.abs(swing) * 0.22 * (0.5 + (t - 0.5) * Math.sign(swing || 1)) + Math.sin(t * Math.PI * 5) * 0.012];
    pen.form(low, (c) => {
      c.moveTo(...a);
      c.quadraticCurveTo(hip[0] - 0.09, hip[1] + 0.02, ...hem(0));
      for (let i = 1; i <= 10; i++) c.lineTo(...hem(i / 10));
      c.quadraticCurveTo(hip[0] + 0.09, hip[1] + 0.02, ...b);
      c.closePath();
    });
    pen.curve(trim, 0.016, Array.from({ length: 11 }, (_, i): Dot => between(hem(i / 10), hip, 0.12)));
    if (pen.pixel > 130) for (const t of [0.22, 0.5, 0.78]) pen.line(deep(pen.look, low, 0.3), 0.007, between(hem(t), hip, 0.2), between(hem(t), hip, 0.72));
  }
  pen.limb(skin, [at(0.05, 0), [neck[0] + face * 0.006, neck[1] - 0.035]], [0.026, 0.024]);
  pen.blob(top, [at(0, -0.035), at(0.07, -0.082), at(0.35, -0.076), at(0.66, -0.058), at(1.02, -0.07), at(1.08, 0), at(1.02, 0.07), at(0.66, 0.058), at(0.35, 0.076), at(0.07, 0.082), at(0, 0.035), at(0.03, 0)]);
  if (!skirt) pen.line(trim, 0.014, at(0.98, -0.066), at(0.98, 0.066));
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  if (extra?.torso) pen.at(neck[0], neck[1], 1, extra.torso, axis);
  pen.at(neck[0] + face * 0.012, neck[1] - 0.092, 1, (head) => {
    drawHead(head, wear, face);
    extra?.head?.(head);
  }, axis * 0.6);
  arm(1);
}

// ── Nets: cords run crosswise from knot to knot over a hanging cloth ─────────

interface Hole {
  /** Middle and radius, counted in knots */
  i: number;
  j: number;
  ri: number;
  rj: number;
  /** How much of it is closed again, from below, 0 to 1 */
  done: number;
}

interface Net {
  /** From the upper left corner (0, 0) to the lower right one (1, 1) */
  at: (u: number, v: number) => Dot;
  /** Whether the cloth turns away here */
  shaded: (u: number) => boolean;
  cols: number;
  rows: number;
  color: string;
  dark: string;
  fresh: string;
  float: string;
  holes: readonly Hole[];
  /** Any number, for the loose ends */
  roll: number;
}

function hangingNet(x: number, y: number, wide: number, high: number, sag: number, folds: number, phase: number) {
  const k = TAU * folds;
  return {
    at: (u: number, v: number): Dot => [
      x + wide * (u + (0.62 * Math.sin(k * u + phase) * (0.35 + 0.65 * v)) / k),
      y + sag * 4 * u * (1 - u) + v * high * (1 + 0.06 * Math.cos(k * u + phase)) + 0.004 * Math.sin(u * 31 + phase),
    ],
    shaded: (u: number) => Math.cos(k * u + phase) < -0.15,
  };
}

const meets = (hole: Hole, i: number, j: number) => ((i - hole.i) / hole.ri) ** 2 + ((j - hole.j) / hole.rj) ** 2 < 1;
const isClosed = (hole: Hole, j: number) => (j - hole.j) / hole.rj > 1 - hole.done * 2;

function drawNet(pen: Pen, { at, shaded, cols, rows, color, dark, fresh, float, holes, roll }: Net, thick: number, floats: boolean) {
  const { look } = pen;
  const cords: [Dot, Dot][][] = [[], [], []];
  const loose: [Dot, Dot, Dot][] = [];
  const knots: Dot[][] = [[], [], []];
  const place = (i: number, j: number) => at(i / cols, j / rows);
  for (let j = 0; j <= rows; j++) for (let i = j & 1; i <= cols; i += 2) {
    const here = place(i, j);
    const own = holes.find((hole) => meets(hole, i, j));
    if (!own) knots[shaded(i / cols) ? 1 : 0].push(here);
    else if (isClosed(own, j)) knots[2].push(here);
    if (j === rows) continue;
    for (const s of [-1, 1]) {
      if (i + s < 0 || i + s > cols) continue;
      const next = place(i + s, j + 1);
      const hole = holes.find((one) => meets(one, i + s / 2, j + 0.5));
      if (!hole) cords[shaded((i + s / 2) / cols) ? 1 : 0].push([here, next]);
      else if (isClosed(hole, j + 0.5)) cords[2].push([here, next]);
      else {
        // Torn cords end in the air
        const top = !own;
        const under = !holes.some((one) => meets(one, i + s, j + 1));
        const chance = (i * 0.618 + j * 0.414 + roll * 7 + s * 0.2 + 9) % 1;
        if ((top || under) && chance < 0.8) {
          const [a, b] = top ? [here, next] : [next, here];
          const long = 0.35 + chance * 0.4;
          const tip = between(a, b, long);
          const size = Math.hypot(b[0] - a[0], b[1] - a[1]);
          loose.push([a, [tip[0], tip[1] - size * 0.1], [tip[0] + (chance - 0.4) * size * 0.9, tip[1] + size * (top ? 0.45 : 0.3)]]);
        }
      }
    }
  }
  const trace = (list: readonly [Dot, Dot][]) => (c: Ctx) => {
    for (const [a, b] of list) {
      c.moveTo(...a);
      c.lineTo(...b);
    }
  };
  pen.stroke(dark, thick, trace(cords[1]));
  pen.stroke(color, thick, trace(cords[0]));
  pen.stroke(color, thick, (c) => {
    for (const [a, b, d] of loose) {
      c.moveTo(...a);
      c.quadraticCurveTo(...b, ...d);
    }
  });
  pen.stroke(fresh, thick * 1.6, trace(cords[2]));
  const r = thick * 1.25;
  for (const [i, shade] of [dark, color, fresh].entries()) pen.form(shade, (c) => {
    for (const [x, y] of knots[[1, 0, 2][i]]) {
      c.moveTo(x + r, y);
      c.ellipse(x, y, i === 2 ? r * 1.2 : r, r * 1.15, 0, 0, TAU);
    }
  }, 0);
  // Ropes along the edges, corks above and leads below
  const edge = (along: (t: number) => Dot, wide: number) => {
    const points = Array.from({ length: 33 }, (_, i) => along(i / 32));
    pen.curve(deep(look, dark, 0.45), wide * 1.7, points);
    pen.curve(light(look, color, look.night ? 0.3 : 0.25), wide, points);
  };
  edge((t) => at(0, t), thick * 1.2);
  edge((t) => at(1, t), thick * 1.2);
  edge((t) => at(t, 1), thick * 1.4);
  const weights = Math.round(cols / 2.4);
  for (let i = 0; i <= weights; i++) pen.disc(deep(look, dark, 0.6), ...at(i / weights, 1), thick * 2.1, thick * 1.7);
  edge((t) => at(t, 0), thick * 1.8);
  if (!floats) return;
  const corks = Math.max(5, Math.round(cols / 3.6));
  for (let i = 0; i < corks; i++) {
    const [x, y] = at((i + 0.5) / corks, 0);
    pen.ball(float, x, y, 0.0165, 0.0115, 0, 0.0035);
    pen.disc(light(look, float, 0.5), x - 0.004, y - 0.004, 0.006, 0.0025);
  }
}

/** A piece of net that covers a shape, for laps, shoulders and arms */
function netPatch(pen: Pen, color: string, back: string, shape: readonly Dot[], step: number, thick: number) {
  pen.blob(back, shape, 0.008);
  const xs = shape.map(([x]) => x);
  const ys = shape.map(([, y]) => y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  pen.clip((c) => traceSmooth(c, shape), () => pen.stroke(color, thick, (c) => {
    const high = y1 - y0;
    for (let x = x0 - high; x < x1 + high; x += step) {
      c.moveTo(x, y0);
      c.quadraticCurveTo(x + high * 0.6, (y0 + y1) / 2, x + high, y1);
      c.moveTo(x, y0);
      c.quadraticCurveTo(x - high * 0.4, (y0 + y1) / 2, x - high, y1);
    }
  }));
  pen.stroke(deep(pen.look, color, 0.3), thick * 1.6, (c) => traceSmooth(c, shape));
}

// ── People of the harbour, one unit tall, their feet at y = 0 ─────────

interface Mate {
  pen: Pen;
  wear: Wear;
  net: string;
  fresh: string;
  ground: string;
  a: string;
  b: string;
  roll: number;
}

const legsAt = (x = 0): Stance['legs'] => [[[x - 0.035, -0.26], [x - 0.045, -0.036]], [[x + 0.045, -0.26], [x + 0.05, -0.036]]];

function fingers(pen: Pen, skin: string, x: number, y: number, turn: number) {
  pen.at(x, y, 1, (one) => {
    for (let i = 0; i < 4; i++) one.limb(skin, [[0, (i - 1.5) * 0.011], [0.034, (i - 1.5) * 0.014]], [0.0068, 0.006], 0.004);
    one.ball(skin, -0.004, 0, 0.02, 0.022, 0, 0.004);
    one.limb(skin, [[0.0, -0.016], [0.02, -0.035]], [0.0075, 0.0065], 0.004);
  }, turn);
}

/** Striped jumpers, bibs and oilskins; woollen hats and headscarves */
function drawMate({ pen, wear, a, b, roll }: Mate, stance: Stance) {
  const { look } = pen;
  const kind = Math.floor(roll * 4);
  const hat = Math.floor(((roll * 13) % 1) * 4);
  drawPerson(pen, wear, stance, {
    torso: (one) => {
      if (kind === 0) for (let i = 0; i < 5; i++) one.line(wear.trim, 0.014, [-0.062 + (i === 4 ? 0.006 : 0), 0.05 + i * 0.052], [0.062 - (i === 4 ? 0.006 : 0), 0.05 + i * 0.052]);
      else if (kind === 1) {
        one.box(wear.low, -0.042, 0.11, 0.084, 0.21, 0.012, 0.008);
        for (const s of [-1, 1]) one.line(wear.low, 0.018, [s * 0.034, 0.12], [s * 0.05, 0.01]);
      } else if (kind === 2) {
        one.line(deep(look, wear.top, 0.45), 0.01, [0, 0.02], [0, 0.31]);
        for (const y of [0.08, 0.15, 0.22]) one.disc(wear.trim, 0.012, y, 0.008);
      } else {
        for (let i = 0; i < 4; i++) one.line(deep(look, wear.top, 0.28), 0.01, [-0.045 + i * 0.03, 0.04], [-0.045 + i * 0.03, 0.28]);
        one.line(wear.trim, 0.024, [-0.035, 0.0], [0.035, 0.0]);
      }
    },
    head: (one) => {
      const cloth = distinct(wear.hair, [a, b, look.pale], 90);
      if (hat === 0) {
        one.form(cloth, (c) => {
          c.moveTo(-0.076, -0.03);
          c.bezierCurveTo(-0.085, -0.125, 0.085, -0.125, 0.076, -0.03);
          c.closePath();
        });
        one.box(light(look, cloth, 0.35), -0.08, -0.05, 0.16, 0.034, 0.014, 0.008);
      } else if (hat === 1) {
        one.form(cloth, (c) => {
          c.moveTo(-0.078, 0.01);
          c.bezierCurveTo(-0.1, -0.12, 0.1, -0.12, 0.078, 0.01);
          c.quadraticCurveTo(0, -0.075, -0.078, 0.01);
        });
        one.poly(cloth, [[-stance.face * 0.07, 0.0], [-stance.face * 0.13, 0.04], [-stance.face * 0.085, 0.05]]);
        for (let i = 0; i < 4; i++) one.disc(wear.trim, -0.045 + i * 0.03, -0.062 - Math.sin(i + 0.7) * 0.012, 0.007);
      } else if (hat === 2) {
        one.form(cloth, (c) => {
          c.moveTo(-0.115 - (stance.face < 0 ? 0 : 0.03), -0.012);
          c.quadraticCurveTo(-0.07, -0.05, -0.065, -0.07);
          c.bezierCurveTo(-0.05, -0.13, 0.05, -0.13, 0.065, -0.07);
          c.quadraticCurveTo(0.07, -0.05, 0.105, -0.028);
          c.quadraticCurveTo(0, -0.052, -0.115 - (stance.face < 0 ? 0 : 0.03), -0.012);
        });
      }
    },
  });
}

/** The flat wooden needle that carries the cord */
function drawNeedle(pen: Pen, cord: string, x: number, y: number, turn: number) {
  const wood = near(pen.look, 34, 0.62);
  pen.at(x, y, 1, (one) => {
    one.form(wood, (c) => {
      c.moveTo(0.085, 0);
      c.quadraticCurveTo(0.05, -0.02, 0.0, -0.019);
      c.lineTo(-0.07, -0.019);
      c.lineTo(-0.056, 0);
      c.lineTo(-0.07, 0.019);
      c.lineTo(0.0, 0.019);
      c.quadraticCurveTo(0.05, 0.02, 0.085, 0);
    }, 0.007);
    for (const k of [-0.05, -0.036, -0.022, -0.008]) one.line(cord, 0.009, [k, -0.021], [k, 0.021]);
    one.line(cord, 0.008, [0.0, 0], [0.045, 0]);
  }, turn);
}

/** An arm that reaches `hand` with a bent elbow */
const reach = (shoulder: Dot, hand: Dot, bend = 0.05): readonly [Dot, Dot] => {
  const middle = between(shoulder, hand, 0.5);
  return [[middle[0] + bend * 0.4, middle[1] + bend], hand];
};

/** Mends a hole; `spot` is the place in the net where the needle works */
const MENDERS: readonly ((mate: Mate, spot: Dot) => void)[] = [
  // Sits on a crate
  (mate, spot) => {
    const { pen, wear, fresh } = mate;
    const wood = near(pen.look, 32, 0.5);
    pen.box(wood, -0.2, -0.33, 0.3, 0.33, 0.01);
    for (const y of [-0.22, -0.11]) pen.line(deep(pen.look, wood, 0.45), 0.012, [-0.2, y], [0.1, y]);
    const [x, y] = spot;
    const hand: Dot = [x - 0.03, y + 0.03];
    drawMate(mate, { hip: [-0.05, -0.38], neck: [-0.02, -0.69], legs: [[[0.13, -0.36], [0.16, -0.036]], [[0.17, -0.34], [0.24, -0.036]]], arms: [reach([0.02, -0.65], [x - 0.07, y + 0.12]), reach([0.02, -0.65], hand)], face: 1 });
    pen.curve(fresh, 0.011, [[x + 0.02, y - 0.02], [x + 0.06, y - 0.09], [x + 0.01, y - 0.12]]);
    drawNeedle(pen, fresh, x + 0.01, y, -0.6);
    fingers(pen, wear.skin, hand[0], hand[1], -0.5);
    fingers(pen, wear.skin, x - 0.07, y + 0.12, -0.9);
  },
  // Stands and looks closely
  (mate, spot) => {
    const { pen, wear, fresh } = mate;
    const [x, y] = spot;
    drawMate(mate, { hip: [-0.02, -0.48], neck: [0.02, -0.78], legs: legsAt(-0.02), arms: [reach([0.05, -0.74], [x - 0.05, y + 0.11]), reach([0.05, -0.74], [x - 0.02, y + 0.02])], face: 1 });
    pen.curve(fresh, 0.011, [[x + 0.03, y - 0.03], [x + 0.1, y - 0.04], [x + 0.08, y - 0.12]]);
    drawNeedle(pen, fresh, x + 0.02, y, -0.75);
    fingers(pen, wear.skin, x - 0.02, y + 0.02, -0.6);
    fingers(pen, wear.skin, x - 0.05, y + 0.11, -0.7);
  },
  // Has the rest of the net on the lap
  (mate, spot) => {
    const { pen, wear, fresh, net, ground } = mate;
    const [x, y] = spot;
    pen.ball(near(pen.look, 32, 0.42), -0.06, -0.17, 0.17, 0.17);
    pen.ball(near(pen.look, 32, 0.6), -0.06, -0.31, 0.17, 0.05);
    drawMate(mate, { hip: [-0.05, -0.38], neck: [-0.03, -0.69], legs: [[[0.12, -0.36], [0.12, -0.036]], [[0.17, -0.34], [0.22, -0.036]]], arms: [reach([0.02, -0.65], [0.12, -0.46]), reach([0.02, -0.65], [x - 0.03, y + 0.03])], face: 1 });
    netPatch(pen, net, lerpColor(ground, net, 0.18), [[-0.06, -0.42], [0.1, -0.47], [0.24, -0.4], [0.34, -0.16], [0.42, 0.0], [0.2, 0.03], [0.04, 0.0], [0.02, -0.22]], 0.045, 0.011);
    pen.curve(fresh, 0.011, [[x + 0.02, y - 0.02], [x + 0.08, y - 0.07], [x + 0.02, y - 0.12]]);
    drawNeedle(pen, fresh, x + 0.01, y, -0.5);
    fingers(pen, wear.skin, x - 0.03, y + 0.03, -0.5);
    fingers(pen, wear.skin, 0.13, -0.46, 0.2);
  },
];

/** A gull one unit long that looks to the left */
function drawGull(pen: Pen, fly = false) {
  const { look } = pen;
  const [white, grey] = [look.night ? look.pale : light(look, look.pale, 0.5), toned(look, near(look, 215, 0.6), 0.6)];
  const beak = near(look, 44, 0.65);
  if (fly) {
    pen.limb(white, [[-0.36, 0], [0.1, 0.03], [0.44, 0.0]], [0.09, 0.1, 0.03]);
    for (const s of [0, 1]) pen.poly(s ? grey : deep(look, grey, 0.2), s ? [[-0.14, -0.02], [0.02, -0.44], [0.4, -0.62], [0.16, -0.02]] : [[-0.08, 0.0], [-0.24, -0.4], [-0.54, -0.56], [-0.26, -0.02]]);
    pen.poly(look.ink, [[0.24, -0.54], [0.4, -0.62], [0.32, -0.42]], 0);
    pen.poly(beak, [[-0.43, -0.04], [-0.6, 0.02], [-0.43, 0.05]]);
    pen.disc(look.ink, -0.36, -0.02, 0.024);
    return;
  }
  for (const x of [-0.02, 0.1]) pen.line(beak, 0.03, [x, -0.2], [x, 0], [x - 0.07, 0]);
  pen.blob(white, [[-0.34, -0.72], [-0.22, -0.82], [-0.1, -0.7], [-0.04, -0.52], [0.2, -0.42], [0.42, -0.3], [0.2, -0.18], [-0.1, -0.2], [-0.26, -0.4]]);
  pen.blob(grey, [[-0.12, -0.46], [0.08, -0.5], [0.34, -0.36], [0.56, -0.26], [0.24, -0.22], [-0.04, -0.28]]);
  pen.poly(look.ink, [[0.36, -0.33], [0.62, -0.24], [0.36, -0.25]], 0.02);
  pen.poly(beak, [[-0.33, -0.76], [-0.52, -0.68], [-0.32, -0.65]]);
  pen.disc(look.ink, -0.22, -0.72, 0.03);
}

/** A sitting cat one unit high that looks up to the right */
function drawCat(pen: Pen, fur: string, patch: string) {
  const { look } = pen;
  pen.limb(fur, [[-0.2, -0.06], [-0.44, -0.04], [-0.5, -0.24], [-0.4, -0.36]], [0.06, 0.055, 0.05, 0.035]);
  pen.blob(fur, [[-0.28, 0], [-0.3, -0.24], [-0.14, -0.52], [0.06, -0.6], [0.18, -0.4], [0.18, -0.1], [0.24, 0]]);
  for (const y of [-0.46, -0.34, -0.22]) pen.limb(patch, [[-0.2 + (y + 0.46) * -0.3, y], [-0.04, y + 0.03]], [0.035, 0.012], 0);
  for (const x of [0.06, 0.18]) pen.limb(fur, [[x, -0.34], [x + 0.02, -0.04]], [0.06, 0.05]);
  pen.at(0.1, -0.7, 1, (head) => {
    for (const s of [-1, 1]) head.poly(fur, [[s * 0.18, -0.02], [s * 0.17, -0.28], [s * 0.03, -0.14]]);
    head.ball(fur, 0, 0, 0.2, 0.17);
    head.facet(patch, [-0.05, -0.165], [0.05, -0.165], [0, -0.05]);
    for (const s of [-1, 1]) head.disc(look.ink, 0.04 + s * 0.075, -0.03, 0.022, 0.032);
    head.disc(near(look, 8, 0.6), 0.05, 0.035, 0.022, 0.016);
  }, -0.25);
}

function drawFish(pen: Pen, color: string) {
  pen.poly(deep(pen.look, color, 0.2), [[0.3, 0], [0.52, -0.16], [0.46, 0], [0.52, 0.16]]);
  pen.blob(color, [[-0.5, 0], [-0.24, -0.15], [0.12, -0.12], [0.34, 0], [0.12, 0.12], [-0.24, 0.15]]);
  pen.disc(pen.look.pale, -0.34, -0.03, 0.045);
  pen.disc(pen.look.ink, -0.35, -0.03, 0.024);
  pen.arc(deep(pen.look, color, 0.4), 0.025, -0.3, 0, 0.1, -1, 1);
}

/** Things on the quay, one unit is as tall as a person */
const QUAY: readonly ((mate: Mate) => void)[] = [
  // A basket of fish with a cat that has all the time in the world
  ({ pen, a, b, ground }) => {
    const { look } = pen;
    const cane = near(look, 34, 0.6);
    for (const [i, [x, y, turn]] of [[-0.14, -0.21, -0.7], [-0.02, -0.23, -1.3], [0.08, -0.2, -2.0], [-0.06, -0.19, -2.5]].entries()) pen.at(x, y, 0.22, (fish) => drawFish(fish, i % 2 ? toned(look, a, 0.6) : near(look, 210, 0.65)), turn, false, 0.03);
    pen.poly(cane, [[-0.2, -0.17], [0.16, -0.17], [0.12, 0], [-0.16, 0]]);
    for (let i = 0; i < 3; i++) pen.line(deep(look, cane, 0.35), 0.01, [-0.19 + i * 0.012, -0.13 + i * 0.045], [0.15 - i * 0.012, -0.13 + i * 0.045]);
    pen.box(light(look, cane, 0.25), -0.215, -0.19, 0.39, 0.032, 0.014);
    const fur = distinct(ground, [near(look, 28, 0.55), look.ink, b], 80);
    pen.at(-0.4, 0, 0.3, (cat) => drawCat(cat, fur, distinct(fur, [near(look, 24, 0.35), look.pale], 60)), 0, false, 0.032);
  },
  // Coiled rope and glass floats
  ({ pen, a, b, net }) => {
    const { look } = pen;
    const rope = near(look, 42, 0.68);
    for (let i = 0; i < 4; i++) {
      pen.ball(rope, 0, -0.035 - i * 0.042, 0.19 - i * 0.008, 0.055);
      pen.stroke(deep(look, rope, 0.4), 0.009, (c) => {
        for (let k = 0; k < 9; k++) {
          const x = (k / 8 - 0.5) * 0.33;
          c.moveTo(x, -0.01 - i * 0.042);
          c.lineTo(x + 0.02, -0.035 - i * 0.042);
        }
      });
    }
    pen.disc(deep(look, rope, 0.55), 0, -0.165, 0.09, 0.022);
    for (const [x, y, r, color] of [[0.3, -0.12, 0.12, a], [-0.27, -0.09, 0.09, b]] as const) drawFloat(pen, x, y, r, color, net);
  },
  // A child winds cord while a second cat helps
  ({ pen, wear, fresh, ground, b, roll }) => {
    const { look } = pen;
    pen.at(0.06, 0, 0.7, (kid) => drawPerson(kid, { ...wear, style: Math.floor(roll * 6) }, { hip: [0, -0.46], neck: [0, -0.76], legs: legsAt(), arms: [[[-0.14, -0.62], [-0.08, -0.5]], [[0.14, -0.62], [0.1, -0.5]]], face: -1 }));
    pen.ball(fresh, 0.06, -0.37, 0.07);
    for (const turn of [0.4, 1.4, 2.4]) pen.stroke(deep(look, fresh, 0.35), 0.008, (c) => c.ellipse(0.06, -0.37, 0.065, 0.026, turn, 0, TAU));
    pen.curve(fresh, 0.011, [[0.0, -0.35], [-0.14, -0.2], [-0.2, -0.02], [-0.32, -0.01], [-0.36, -0.1]]);
    const fur = distinct(ground, [look.pale, near(look, 28, 0.55), b], 60);
    pen.at(-0.42, 0, 0.27, (cat) => drawCat(cat, fur, distinct(fur, [near(look, 28, 0.45), look.ink], 60)), 0, false, 0.034);
  },
  // Crabs; one of them cuts a cord
  ({ pen, a, fresh }) => {
    const { look } = pen;
    for (const [x, y, size] of [[-0.14, -0.06, 1], [0.2, -0.04, 0.7]]) pen.at(x, y, size, (crab) => {
      const shell = distinct(look.pale, [near(look, 12, 0.5), a], 80);
      for (const s of [-1, 1]) {
        for (let i = 0; i < 3; i++) crab.limb(shell, [[s * 0.07, -0.03 + i * 0.015], [s * (0.14 + i * 0.006), -0.045 + i * 0.03], [s * (0.155 + i * 0.004), 0.05]], [0.013, 0.01, 0.005], 0.006);
        crab.limb(shell, [[s * 0.08, -0.06], [s * 0.15, -0.09], [s * 0.13, -0.15]], [0.016, 0.014, 0.014]);
        crab.form(shell, (c) => {
          c.moveTo(s * 0.13, -0.14);
          c.quadraticCurveTo(s * 0.21, -0.19, s * 0.13, -0.245);
          c.lineTo(s * 0.135, -0.19);
          c.lineTo(s * 0.09, -0.225);
          c.quadraticCurveTo(s * 0.07, -0.165, s * 0.13, -0.14);
        });
        crab.line(look.ink, 0.01, [s * 0.03, -0.08], [s * 0.035, -0.125]);
        crab.ball(look.pale, s * 0.035, -0.13, 0.016, 0.016, 0, 0.006);
        crab.disc(look.ink, s * 0.035, -0.13, 0.008);
      }
      crab.ball(shell, 0, -0.04, 0.11, 0.065);
      crab.arc(look.ink, 0.008, 0, -0.045, 0.035, 0.3, Math.PI - 0.3);
    });
    pen.curve(fresh, 0.011, [[-0.03, -0.24], [0.02, -0.3], [0.1, -0.2], [0.06, -0.08]]);
    pen.curve(fresh, 0.011, [[0.1, -0.02], [0.3, -0.12], [0.42, -0.04]]);
  },
  // Somebody carries a whole net home
  (mate) => {
    const { pen, wear, net, a, ground } = mate;
    drawMate(mate, { hip: [0, -0.48], neck: [0.03, -0.78], legs: [[[-0.05, -0.27], [-0.13, -0.06]], [[0.08, -0.27], [0.1, -0.036]]], arms: [[[-0.1, -0.64], [-0.13, -0.52]], [[0.13, -0.66], [0.06, -0.83]]], face: 1 });
    netPatch(pen, net, lerpColor(ground, net, 0.3), [[0.07, -0.88], [-0.1, -0.92], [-0.27, -0.78], [-0.34, -0.46], [-0.24, -0.28], [-0.14, -0.4], [-0.1, -0.62], [0.04, -0.74]], 0.045, 0.011);
    for (const [x, y] of [[-0.25, -0.76], [-0.32, -0.55], [-0.28, -0.36], [-0.12, -0.86]]) pen.ball(a, x, y, 0.036, 0.026, x * 6);
    fingers(pen, wear.skin, 0.06, -0.82, -2.2);
  },
  // An old dog sleeps on a heap of rope
  ({ pen, a, ground }) => {
    const { look } = pen;
    const fur = distinct(ground, [near(look, 28, 0.62), look.ink, look.pale], 70);
    pen.ball(near(look, 42, 0.62), 0, -0.05, 0.32, 0.055);
    pen.limb(fur, [[-0.24, -0.12], [-0.36, -0.08], [-0.4, -0.13]], [0.03, 0.026, 0.015]);
    pen.blob(fur, [[-0.28, -0.08], [-0.2, -0.24], [0.02, -0.26], [0.2, -0.2], [0.22, -0.07], [0, -0.05]]);
    pen.limb(fur, [[0.1, -0.09], [0.3, -0.06]], [0.035, 0.03]);
    pen.blob(fur, [[0.12, -0.24], [0.24, -0.27], [0.36, -0.16], [0.38, -0.1], [0.22, -0.08], [0.12, -0.14]]);
    pen.blob(deep(look, fur, 0.4), [[0.14, -0.25], [0.07, -0.16], [0.12, -0.08], [0.2, -0.16]]);
    pen.arc(look.ink, 0.011, 0.26, -0.17, 0.022, 0.2, Math.PI - 0.2);
    pen.disc(look.ink, 0.375, -0.135, 0.018);
    pen.line(a, 0.022, [0.1, -0.24], [0.13, -0.08]);
    for (const [i, r] of [0.012, 0.018, 0.026].entries()) pen.ball(look.pale, 0.42 + i * 0.05, -0.26 - i * 0.07, r, r, 0, 0.008);
  },
];

/** A glass float in its own little net */
function drawFloat(pen: Pen, x: number, y: number, r: number, color: string, net: string) {
  const { look } = pen;
  pen.ball(color, x, y, r);
  pen.clip((c) => c.arc(x, y, r, 0, TAU), () => {
    pen.disc(light(look, color, 0.28), x - r * 0.2, y - r * 0.22, r * 0.72);
    pen.stroke(net, Math.max(0.008, r * 0.07), (c) => {
      for (const k of [-0.7, 0, 0.7]) {
        c.moveTo(x + k * r - r, y - r);
        c.quadraticCurveTo(x + k * r * 1.5, y, x + k * r + r, y + r);
        c.moveTo(x + k * r + r, y - r);
        c.quadraticCurveTo(x + k * r * 1.5, y, x + k * r - r, y + r);
      }
    });
  });
  pen.disc(light(look, color, 0.8), x - r * 0.4, y - r * 0.45, r * 0.16, r * 0.1, -0.7);
}

/** In the water before the quay; y = 0 is the surface, one unit is as tall as a person */
const WATER: readonly ((mate: Mate & { sea: string }) => void)[] = [
  // The mermaid, in a warm jumper, brings one net back
  (mate) => {
    const { pen, wear, net, a, b, sea } = mate;
    const { look } = pen;
    const scales = distinct(sea, [near(look, 160, 0.5), a, look.pale], 70);
    pen.limb(scales, [[0.14, 0.1], [0.36, 0.02], [0.44, -0.16]], [0.09, 0.075, 0.03]);
    pen.blob(scales, [[0.44, -0.12], [0.34, -0.26], [0.3, -0.38], [0.43, -0.31], [0.49, -0.24], [0.58, -0.33], [0.66, -0.34], [0.58, -0.2], [0.47, -0.1]]);
    for (let i = 0; i < 4; i++) pen.arc(deep(look, scales, 0.35), 0.009, 0.24 + i * 0.045, 0.04 - i * 0.025, 0.035, -0.6, 1.9);
    // Long hair with a shell in it
    pen.blob(wear.hair, [[-0.07, -0.5], [0.0, -0.56], [0.075, -0.5], [0.11, -0.32], [0.14, -0.1], [0.06, -0.16], [-0.06, -0.14], [-0.15, -0.08], [-0.12, -0.3]]);
    pen.blob(wear.top, [[-0.08, -0.34], [0, -0.36], [0.08, -0.34], [0.07, -0.14], [0.085, 0.1], [-0.085, 0.1], [-0.07, -0.14]]);
    for (let i = 0; i < 5; i++) pen.line(wear.trim, 0.014, [-0.066, -0.28 + i * 0.06], [0.066, -0.28 + i * 0.06]);
    pen.limb(wear.skin, [[0, -0.34], [0, -0.38]], [0.026, 0.024]);
    pen.at(0, -0.44, 1, (head) => {
      drawHead(head, { ...wear, style: 0 }, -1);
      head.ball(b, 0.05, -0.05, 0.022);
      for (const k of [-0.6, 0, 0.6]) head.line(look.pale, 0.006, [0.05, -0.035], [0.05 + k * 0.016, -0.068]);
    });
    // Hands lift the net onto the quay
    netPatch(pen, net, lerpColor(sea, net, 0.25), [[-0.46, -0.62], [-0.2, -0.56], [-0.13, -0.42], [-0.2, -0.2], [-0.28, 0.06], [-0.42, 0.05], [-0.46, -0.2], [-0.56, -0.44]], 0.045, 0.011);
    for (const [x, y] of [[-0.46, -0.6], [-0.53, -0.42], [-0.46, -0.22]]) pen.ball(a, x, y, 0.034, 0.025, 1.2);
    for (const [shoulder, hand] of [[[-0.05, -0.3], [-0.2, -0.24]], [[0.05, -0.3], [-0.17, -0.44]]] as const) {
      const elbow: Dot = [mix(shoulder[0], hand[0], 0.5), mix(shoulder[1], hand[1], 0.5) + 0.05];
      pen.limb(wear.skin, [shoulder, elbow, hand], [0.028, 0.024, 0.017]);
      pen.limb(wear.top, [shoulder, elbow, between(elbow, hand, 0.4)], [0.035, 0.03, 0.026]);
      fingers(pen, wear.skin, hand[0], hand[1], Math.PI + 0.3);
    }
  },
  // A rowing boat with an oar and a cat for a captain
  ({ pen, a, b, sea }) => {
    const { look } = pen;
    const hull = distinct(sea, [a, b, look.pale], 90);
    const fur = distinct(hull, [near(look, 28, 0.6), look.pale, look.ink], 80);
    pen.at(0.16, -0.09, 0.3, (cat) => drawCat(cat, fur, distinct(fur, [near(look, 24, 0.4), look.pale], 60)), 0, true, 0.032);
    pen.form(hull, (c) => {
      c.moveTo(-0.44, -0.2);
      c.quadraticCurveTo(0, -0.08, 0.42, -0.17);
      c.quadraticCurveTo(0.36, 0.06, 0.24, 0.09);
      c.lineTo(-0.24, 0.09);
      c.quadraticCurveTo(-0.38, 0.0, -0.44, -0.2);
    });
    pen.curve(distinct(hull, [look.pale, look.ink], 90), 0.022, [[-0.42, -0.155], [0, -0.05], [0.4, -0.125]]);
    pen.line(near(look, 34, 0.5), 0.022, [-0.2, -0.22], [0.02, 0.05]);
    pen.limb(near(look, 34, 0.62), [[0.0, 0.02], [0.06, 0.1]], [0.026, 0.034]);
  },
  // A small cutter
  ({ pen, a, b, sea }) => {
    const { look } = pen;
    const hull = distinct(sea, [b, a, look.pale], 90);
    pen.line(near(look, 32, 0.4), 0.022, [0.06, -0.12], [0.06, -0.62]);
    pen.line(look.ink, 0.008, [0.06, -0.6], [-0.34, -0.16]);
    pen.line(look.ink, 0.008, [0.06, -0.6], [0.38, -0.16]);
    for (let i = 0; i < 5; i++) pen.poly([a, look.pale, b][i % 3], [between([0.06, -0.6], [-0.34, -0.16], 0.12 + i * 0.17), between([0.06, -0.6], [-0.34, -0.16], 0.24 + i * 0.17), [0.0 - i * 0.075, -0.44 + i * 0.075]], 0.006);
    pen.box(look.pale, 0.1, -0.34, 0.18, 0.2, 0.015);
    pen.flat(near(look, 205, 0.45), 0.13, -0.3, 0.05, 0.06, 0.01);
    pen.flat(near(look, 205, 0.45), 0.2, -0.3, 0.05, 0.06, 0.01);
    pen.form(hull, (c) => {
      c.moveTo(-0.46, -0.24);
      c.quadraticCurveTo(-0.1, -0.12, 0.4, -0.17);
      c.lineTo(0.34, 0.09);
      c.lineTo(-0.26, 0.09);
      c.quadraticCurveTo(-0.4, -0.02, -0.46, -0.24);
    });
    pen.line(distinct(hull, [look.pale, look.ink], 90), 0.02, [-0.36, -0.03], [0.36, -0.03]);
  },
  // A seal and a buoy
  ({ pen, a, sea }) => {
    const { look } = pen;
    const coat = distinct(sea, [near(look, 215, 0.36), look.ink, look.pale], 60);
    pen.blob(coat, [[-0.2, 0.09], [-0.19, -0.12], [-0.1, -0.24], [0.02, -0.24], [0.08, -0.12], [0.1, 0.09]]);
    pen.blob(light(look, coat, 0.4), [[-0.13, -0.09], [-0.06, -0.13], [0.01, -0.09], [-0.01, -0.05], [-0.11, -0.05]], 0.006);
    pen.disc(look.ink, -0.06, -0.115, 0.018, 0.013);
    for (const s of [-1, 1]) {
      pen.disc(look.ink, -0.06 + s * 0.055, -0.165, 0.014);
      pen.disc(look.pale, -0.064 + s * 0.055, -0.17, 0.005);
      for (const k of [0, 0.02]) pen.line(light(look, coat, 0.7), 0.006, [-0.06 + s * 0.05, -0.085 + k], [-0.06 + s * 0.12, -0.095 + k * 1.6]);
    }
    pen.poly(a, [[0.24, 0.09], [0.28, -0.16], [0.36, -0.16], [0.4, 0.09]]);
    pen.poly(look.pale, [[0.262, -0.05], [0.378, -0.05], [0.388, 0.02], [0.252, 0.02]], 0.006);
    pen.line(look.ink, 0.014, [0.32, -0.16], [0.32, -0.26]);
    pen.ball(a, 0.32, -0.28, 0.028);
  },
];

// scheme-mode: semantic — bg tints the sky, foregrounds for nets, houses, clothes and water
export const netMenderHarbour: PatternGenerator = {
  name: 'net-mender-harbour',
  displayName: 'Net Mender Harbour',
  description:
    'Fishing nets hang in folds between the posts of a harbour quay, knot by knot, with torn holes that menders close with fresh cord and wooden needles, among cork floats, gulls, patient cats, crabs, boats and a mermaid who brings one net back.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const meshSize = getParam(options, paramDefs, 'meshSize');
    const tears = getParam(options, paramDefs, 'tears');
    const harbourLife = getParam(options, paramDefs, 'harbourLife');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = Math.min(width, height) / granularity;
    const [slideX, slideY, firstNet, firstSky, firstQuay, firstWater] = rolls(forkRand(rand), 6);
    const netAt = forkPlaces(rand);
    const holeAt = forkPlaces(rand);
    const quayAt = forkPlaces(rand);
    const waterAt = forkPlaces(rand);
    const townAt = forkPlaces(rand);
    const wrap = (value: number, count: number) => ((value % count) + count) % count;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0035);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = look.single ? [look.brights[1], look.brights[0], look.brights[2]] : look.brights;
    const down = 0.95;
    const span = 0.7;
    const offY = -0.45 + (slideY - 0.5) * 0.16;
    const person = 0.4;
    const mesh = Math.max(0.0225 * meshSize, 5.6 / unit);
    const thick = Math.max(0.0041, 1.15 / unit) * Math.min(1.25, meshSize ** 0.5);

    const wearFrom = (roll: number, ground: string): Wear => {
      const at = (k: number) => (roll * 97 + k * 0.377) % 1;
      const skin = pick(look.skins, at(1));
      const turn = Math.floor(at(2) * colors.length);
      const cloth = [...colors.slice(turn), ...colors.slice(0, turn), pale, ink];
      const top = distinct(skin, [...cloth.filter((color) => apart(ground, color) >= 90), pale, ink], 95);
      return { skin, hair: pick(look.hairs, at(3)), top, low: distinct(top, [pick([near(look, 220, 0.3), deep(look, colors[turn], 0.5), ink], at(4)), ink, pale], 70), trim: distinct(top, [pale, ink], 90), shoe: distinct(ground, [ink, near(look, 40, 0.5)], 60), skirt: at(5) < 0.35, style: Math.floor(at(6) * 8) };
    };

    // From below, so that the waves of each row lap over the sky of the next
    for (let row = Math.ceil((halfY - offY) / down); row >= Math.floor((-halfY - offY) / down) - 1; row--) {
      const top = offY + row * down;
      if (top > halfY + 0.02 || top + down + 0.05 < -halfY) continue;
      const hue = colors[wrap(row + Math.floor(firstSky * 7), colors.length)];
      const sky = look.single ? lerpColor(bg, look.night ? pale : ink, look.night ? 0.07 : 0.08) : look.night ? toned(look, lerpColor(bg, hue, 0.35), 0.14) : lerpColor(bg, hue, 0.16);
      const shift = (slideX - 0.5) * span + wrap(row, 2) * span * 0.5;
      const floor = top + 0.62;
      const wall = top + 0.765;
      const water = top + 0.86;
      const sea = look.single ? lerpColor(bg, look.night ? pale : ink, look.night ? 0.3 : 0.45) : toned(look, near(look, 205, 0.45), look.night ? 0.32 : 0.5);
      const stone = look.single ? lerpColor(bg, look.night ? pale : ink, look.night ? 0.2 : 0.24) : toned(look, lerpColor(near(look, 36, 0.6), sky, 0.35), look.night ? 0.3 : 0.68);

      // The old town behind the nets stays quiet
      pen.flat(sky, -halfX, top - 0.04, halfX * 2, down);
      const far = lerpColor(sky, look.night ? pale : hue, look.night ? 0.07 : 0.17);
      const farther = lerpColor(sky, look.night ? pale : hue, look.night ? 0.035 : 0.08);
      const plot = 0.115;
      pen.form(farther, (c) => {
        c.moveTo(-halfX, floor);
        for (let x = -halfX; x <= halfX + 0.05; x += 0.05) c.lineTo(x, top + 0.34 + 0.05 * Math.sin((x - shift) * 3.1 + row) + 0.03 * Math.sin((x - shift) * 7.3 + row * 2));
        c.lineTo(halfX, floor);
      }, 0);
      for (let col = Math.floor((-halfX - shift) / plot) - 1; col * plot + shift < halfX; col++) {
        const [tall, kind, windows] = rolls(townAt(row, col), 3);
        const x = col * plot + shift;
        const y = floor - 0.12 - tall * 0.13;
        pen.form(far, (c) => {
          c.rect(x + 0.003, y, plot - 0.006, floor - y);
          c.moveTo(x - 0.004, y);
          if (kind < 0.55) c.lineTo(x + plot / 2, y - 0.055);
          else {
            c.lineTo(x + plot * 0.25, y);
            c.lineTo(x + plot * 0.25, y - 0.035);
            c.quadraticCurveTo(x + plot * 0.5, y - 0.085, x + plot * 0.75, y - 0.035);
            c.lineTo(x + plot * 0.75, y);
          }
          c.lineTo(x + plot + 0.004, y);
          c.closePath();
        }, 0);
        pen.form(sky, (c) => {
          for (let j = 0; y + 0.03 + j * 0.05 < floor - 0.02; j++) for (let i = 0; i < 2; i++) if ((windows * 7 + i * 0.4 + j * 0.3) % 1 < 0.75) c.rect(x + 0.024 + i * 0.045, y + 0.02 + j * 0.05, 0.02, 0.027);
        }, 0);
      }

      // Quay: planks or slabs, then a wall with rings and weed
      pen.flat(stone, -halfX, floor, halfX * 2, wall - floor);
      const slab = span / 4;
      pen.stroke(deep(look, stone, 0.2), 0.0035, (c) => {
        for (const [j, y] of [0.03, 0.078].entries()) {
          c.moveTo(-halfX, floor + y);
          c.lineTo(halfX, floor + y);
          for (let i = Math.floor((-halfX - shift) / slab) - 1; i * slab + shift < halfX; i++) {
            const x = (i + (j ? 0.5 : 0)) * slab + shift;
            c.moveTo(x, floor + y);
            c.lineTo(x + x * 0.02, floor + (j ? wall - floor : 0.078));
          }
        }
      });
      const front = deep(look, stone, look.night ? 0.35 : 0.42);
      pen.flat(front, -halfX, wall, halfX * 2, 0.12);
      pen.flat(light(look, stone, 0.3), -halfX, wall - 0.002, halfX * 2, 0.016);
      pen.stroke(deep(look, front, 0.35), 0.0035, (c) => {
        c.moveTo(-halfX, wall + 0.056);
        c.lineTo(halfX, wall + 0.056);
        for (let i = Math.floor((-halfX - shift) / 0.1) - 1; i * 0.1 + shift < halfX; i++) for (const j of [0, 1]) {
          c.moveTo((i + j * 0.5) * 0.1 + shift, wall + 0.014 + j * 0.042);
          c.lineTo((i + j * 0.5) * 0.1 + shift, wall + 0.056 + j * 0.05);
        }
      });
      const weed = near(look, 130, look.night ? 0.4 : 0.34);
      for (let i = Math.floor((-halfX - shift) / 0.14) - 1; i * 0.14 + shift < halfX; i++) {
        const x = (i + 0.3 + 0.3 * Math.sin(i * 2.7)) * 0.14 + shift;
        pen.limb(weed, [[x, water + 0.01], [x + 0.008, water - 0.03 - 0.015 * Math.sin(i * 4.1)]], [0.011, 0.004], 0.002);
      }

      const [from, to] = [Math.floor((-halfX - shift) / span) - 1, Math.ceil((halfX - shift) / span) + 1];
      const wood = near(look, 30, look.night ? 0.42 : 0.36);
      const strong = (color: string) => distinct(sky, look.night ? [light(look, color, 0.12), pale] : [deep(look, color, 0.28), ink], 120);
      const spans = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        const [phase, foldRoll, sag, second, kindRoll, wearRoll, mirror, gull, floatRoll, back] = rolls(netAt(row, col), 10);
        const serial = col + row * 3;
        const a = colors[wrap(serial + Math.floor(firstNet * 7), colors.length)];
        const b = colors[wrap(serial + 1 + Math.floor(firstNet * 7) + Math.floor(second * 2), colors.length)];
        return { col, phase, foldRoll, sag, kindRoll, wearRoll, flip: mirror > 0.5, gull, floatRoll, back, serial, a, b, x: shift + col * span };
      });
      const rope = top + 0.178;

      // A second net hangs behind the first, over the same rope
      for (const { x, phase, sag, back, b, foldRoll } of spans) {
        const [wide, high] = [span * (0.34 + back * 0.1), 0.25 + foldRoll * 0.12];
        const color = lerpColor(strong(b), sky, 0.42);
        const cloth = hangingNet(x - wide * (0.36 + back * 0.28), rope + 0.012, wide, high, 0.012 + sag * 0.01, 2.5, phase * 6);
        drawNet(pen, { ...cloth, cols: Math.round(wide / mesh), rows: Math.max(4, Math.round(high / mesh / 1.25)), color, dark: lerpColor(color, sky, 0.3), fresh: color, float: color, holes: [], roll: phase }, thick * 0.85, false);
      }
      // Posts
      for (const { x, gull } of spans) {
        const y = top + 0.13;
        pen.box(wood, x - 0.017, y, 0.034, floor + 0.05 - y, 0.008);
        pen.flat(light(look, wood, 0.25), x - 0.012, y + 0.01, 0.007, floor + 0.03 - y, 0.003);
        pen.box(near(look, 42, 0.68), x - 0.022, rope - 0.014, 0.044, 0.03, 0.01);
        for (const k of [-0.004, 0.006]) pen.line(deep(look, near(look, 42, 0.68), 0.4), 0.003, [x - 0.02, rope + k], [x + 0.02, rope + k + 0.004]);
        if (gull < 0.35 + harbourLife * 0.4) pen.at(x, y + 0.002, 0.105, (one) => drawGull(one), 0, gull * 97 % 1 > 0.5, 0.03);
        else if (gull < 0.4 + harbourLife * 0.6) pen.at(x + span * (0.3 + ((gull * 31) % 1) * 0.4), top + 0.085, 0.1, (one) => drawGull(one, true), 0, gull * 97 % 1 > 0.5, 0.03);
      }

      // The nets in front, each with the hole that somebody works on
      for (const { x, col, phase, foldRoll, sag, kindRoll, wearRoll, flip, serial, a, b, floatRoll } of spans) {
        const [wide, high] = [span * 1.04, 0.4 + foldRoll * 0.05];
        const cloth = hangingNet(x - span * 0.02, rope, wide, high, 0.03 + sag * 0.035, 3 + Math.floor(foldRoll * 2) * 0.5, phase * TAU);
        const [cols, rows] = [Math.round(wide / mesh / 2) * 2, Math.max(6, Math.round(high / mesh / 1.25))];
        const color = strong(a);
        const fresh = distinct(color, [...[b, ...colors].filter((one) => apart(sky, one) >= 120), look.night ? pale : ink], 110);
        const kind = wrap(serial + Math.floor(kindRoll * 2), MENDERS.length);
        const [hu, hv, size, u2, v2, u3, v3] = rolls(holeAt(row, col), 7);
        const middle = 0.5 + (flip ? -1 : 1) * (0.07 + hu * 0.06);
        const r = (0.074 + 0.016 * size) * (0.84 + tears * 0.36);
        const hole = (u: number, v: number, radius: number, done: number): Hole => ({ i: u * cols, j: v * rows, ri: (radius / wide) * cols, rj: ((radius * 0.9) / high) * rows, done });
        const holes = [hole(middle, (kind === 1 ? 0.52 : 0.6) + hv * 0.06, r, 0.4)];
        if (tears > 0.15 + v2 * 0.3) holes.push(hole(flip ? 0.72 + u2 * 0.06 : 0.22 + u2 * 0.06, 0.26 + v2 * 0.1, r * (0.45 + tears * 0.5), 0));
        if (tears > 0.55 + v3 * 0.35) holes.push(hole(flip ? 0.24 + u3 * 0.06 : 0.7 + u3 * 0.06, 0.2 + v3 * 0.08, r * (0.4 + tears * 0.45), 0));
        drawNet(pen, { ...cloth, cols, rows, color, dark: lerpColor(color, sky, 0.3), fresh, float: distinct(color, [b, ...colors, pale], 80), holes, roll: phase }, thick, true);

        // Who mends it
        const mended = cloth.at(middle + ((flip ? 1 : -1) * r * 0.5) / wide, holes[0].j / rows);
        const base: Dot = [mended[0] + (flip ? 1 : -1) * 0.128, floor + 0.07];
        const wear = wearFrom(wearRoll, sky);
        pen.at(...base, person, (one) => {
          one.disc(withAlpha(ink, look.night ? 0.34 : 0.17), 0.03, 0.02, 0.24, 0.035);
          MENDERS[kind]({ pen: one, wear, net: color, fresh, ground: stone, a: distinct(wear.top, [b, ...colors], 90), b: a, roll: wearRoll }, [(Math.abs(mended[0] - base[0]) + 0.004) / person, (mended[1] - base[1]) / person]);
        }, 0, flip, 0.009);
        if (floatRoll < 0.55) {
          // Glass floats hang from the post
          const y = rope + 0.1 + floatRoll * 0.08;
          pen.line(near(look, 42, 0.6), 0.005, [x + 0.012, rope], [x + 0.028, y - 0.03]);
          drawFloat(pen, x + 0.03, y, 0.034, distinct(sky, [b, a, ...colors], 90), near(look, 42, 0.68));
        }
      }

      // Between the menders
      const place = span / 2;
      for (let col = Math.floor((-halfX - shift) / place) - 1; col * place + shift < halfX + place; col++) {
        const [there, kind, dx, wearRoll, flip, c1, c2] = rolls(quayAt(row, col), 7);
        if (wrap(col, 2) === 1 || there > 0.25 + harbourLife * 0.8) continue;
        const wear = wearFrom(wearRoll, stone);
        pen.at(shift + col * place + (dx - 0.5) * 0.05, floor + 0.105, person * 0.88, (one) => {
          one.disc(withAlpha(ink, look.night ? 0.3 : 0.15), 0, 0.01, 0.3, 0.03);
          QUAY[wrap(col / 2 + row * 2 + Math.floor(firstQuay * QUAY.length) + Math.floor(kind * 2), QUAY.length)]({ pen: one, wear, net: strong(pick(colors, c1)), fresh: distinct(stone, [pick(colors, c2), ...colors, ink], 90), ground: stone, a: distinct(stone, [pick(colors, c2), ...colors, ink], 80), b: distinct(stone, [pick(colors, c1), pale, ink], 70), roll: wearRoll });
        }, 0, flip > 0.5, 0.01);
      }

      // Water
      const crest = (y: number, high: number, color: string, step: number, slide: number) => pen.form(color, (c) => {
        c.moveTo(-halfX - step, y + down);
        for (let i = Math.floor((-halfX - slide) / step) - 1; i * step + slide < halfX + step; i++) {
          const x = i * step + slide;
          c.lineTo(x, y);
          c.quadraticCurveTo(x + step / 2, y + high * 2, x + step, y);
        }
        c.lineTo(halfX + step * 2, y + down);
        c.closePath();
      }, 0);
      ctx.save();
      ctx.beginPath();
      // The lower edge is a scalloped line of foam
      const foam = 0.07;
      const last = top + down + 0.028;
      ctx.moveTo(-halfX - foam, top - 0.2);
      ctx.lineTo(-halfX - foam, last);
      for (let i = Math.floor((-halfX - shift) / foam) - 1; i * foam + shift < halfX + foam; i++) ctx.quadraticCurveTo((i + 0.5) * foam + shift, last + 0.036, (i + 1) * foam + shift, last);
      ctx.lineTo(halfX + foam * 2, top - 0.2);
      ctx.closePath();
      ctx.clip();
      crest(water, 0.006, light(look, sea, 0.35), 0.05, shift);
      crest(water + 0.012, 0.006, sea, 0.05, shift);
      const pool = span * 0.72;
      for (let col = Math.floor((-halfX - shift) / pool) - 1; col * pool + shift < halfX + pool; col++) {
        const [there, dx, wearRoll, flip, c1, c2] = rolls(waterAt(row, col), 6);
        if (there > 0.35 + harbourLife * 0.7) continue;
        const wear = wearFrom(wearRoll, sea);
        const kind = wrap(col * 3 + row * 2 + Math.floor(firstWater * WATER.length), WATER.length);
        pen.at(shift + (col + 0.5 + (dx - 0.5) * 0.2) * pool, water + 0.052, person * 0.88, (one) => WATER[kind]({ pen: one, wear, sea, net: distinct(sea, [pale, ink], 90), fresh: pale, ground: sea, a: distinct(sea, [pick(colors, c1), ...colors, pale], 80), b: distinct(sea, [pick(colors, c2), pale, ...colors], 70), roll: wearRoll }), 0, flip > 0.5, 0.01);
      }
      crest(water + 0.066, 0.008, light(look, sea, 0.4), 0.0875, shift + 0.03);
      crest(water + 0.077, 0.008, deep(look, sea, 0.14), 0.0875, shift + 0.03);
      crest(top + down + 0.012, 0.011, light(look, sea, 0.75), foam, shift);
      ctx.restore();
    }
    ctx.restore();
  },
};
