import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';


const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'mastSize', label: 'Mast Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'reach', label: 'Reach', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'listeners', label: 'Listeners', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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
  if (pixel < 90) return;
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


// ── What the stations send: small pictures about one unit wide around (0, 0) ─────────

type Icon = (pen: Pen, a: string, b: string) => void;
const steelOf = ({ pale, ink }: Look) => lerpColor(pale, ink, 0.3);
const on = (r: number, turn: number, x = 0, y = 0): Dot => [x + Math.cos(turn) * r, y + Math.sin(turn) * r];

const ICONS: Readonly<Record<'notes' | 'note' | 'ball' | 'whistle' | 'shower' | 'sun' | 'castle' | 'dragon' | 'cake' | 'pot' | 'boat' | 'fish' | 'moon', Icon>> = {
  notes: (pen, a) => {
    pen.poly(a, [[-0.22, -0.38], [0.34, -0.48], [0.34, -0.32], [-0.22, -0.22]]);
    pen.limb(a, [[-0.2, -0.3], [-0.2, 0.26]], [0.028, 0.028]);
    pen.limb(a, [[0.32, -0.4], [0.32, 0.16]], [0.028, 0.028]);
    pen.ball(a, -0.3, 0.28, 0.15, 0.11, -0.35);
    pen.ball(a, 0.22, 0.18, 0.15, 0.11, -0.35);
  },
  note: (pen, a) => {
    pen.limb(a, [[0.0, -0.42], [0.0, 0.26]], [0.034, 0.034]);
    pen.limb(a, [[0.0, -0.4], [0.2, -0.22], [0.24, 0.0]], [0.08, 0.06, 0.02]);
    pen.ball(a, -0.12, 0.28, 0.18, 0.13, -0.35);
  },
  ball: (pen, a, b) => {
    pen.ball(pen.look.pale, 0, 0, 0.44);
    pen.poly(a, Array.from({ length: 5 }, (_, i) => on(0.16, (i / 5) * TAU - Math.PI / 2)), 0);
    for (let i = 0; i < 5; i++) {
      const turn = (i / 5) * TAU - Math.PI / 2;
      pen.line(a, 0.04, on(0.16, turn), on(0.3, turn));
      pen.poly(i % 2 ? a : b, [on(0.3, turn), on(0.4, turn - 0.32), on(0.43, turn), on(0.4, turn + 0.32)], 0);
    }
  },
  whistle: (pen, a, b) => {
    pen.poly(a, [[-0.1, -0.24], [0.44, -0.24], [0.44, -0.02], [0.1, -0.02]]);
    pen.ball(a, -0.12, 0.02, 0.27);
    pen.ball(b, -0.12, 0.02, 0.11);
    pen.curve(b, 0.05, [[-0.32, -0.16], [-0.46, -0.3], [-0.3, -0.42]]);
  },
  shower: (pen, a, b) => {
    pen.ball(b, 0.16, -0.18, 0.2);
    for (let i = 0; i < 7; i++) pen.line(b, 0.045, on(0.26, i * 0.52 - 2.4, 0.16, -0.18), on(0.34, i * 0.52 - 2.4, 0.16, -0.18));
    pen.form(pen.look.pale, (c) => {
      c.moveTo(-0.36, 0.14);
      c.arc(-0.28, 0.0, 0.14, Math.PI * 0.6, Math.PI * 1.5);
      c.arc(-0.06, -0.1, 0.19, Math.PI * 1.1, Math.PI * 1.85);
      c.arc(0.22, 0.02, 0.13, Math.PI * 1.4, Math.PI * 0.5);
      c.closePath();
    });
    for (const [x, y] of [[-0.24, 0.26], [-0.02, 0.32], [0.18, 0.25]]) pen.limb(a, [[x + 0.04, y - 0.06], [x - 0.02, y + 0.1]], [0.018, 0.04], 0);
  },
  sun: (pen, _, b) => {
    for (let i = 0; i < 10; i++) pen.poly(b, [on(0.24, (i - 0.4) * 0.628), on(0.47, i * 0.628), on(0.24, (i + 0.4) * 0.628)], 0);
    pen.ball(b, 0, 0, 0.27);
    for (const s of [-1, 1]) pen.disc(pen.look.ink, s * 0.09, -0.03, 0.028, 0.036);
    pen.arc(pen.look.ink, 0.03, 0, 0.02, 0.12, 0.4, Math.PI - 0.4);
  },
  castle: (pen, a, b) => {
    const wall = light(pen.look, a, 0.35);
    pen.box(wall, -0.3, -0.06, 0.6, 0.42);
    for (const [x, y, w] of [[-0.34, -0.14, 0.2], [0.34, -0.14, 0.2], [0, -0.26, 0.24]]) {
      pen.box(wall, x - w / 2, y, w, 0.36 - y);
      pen.poly(b, [[x - w * 0.68, y], [x, y - 0.24], [x + w * 0.68, y]]);
      pen.box(pen.look.ink, x - 0.025, y + 0.08, 0.05, 0.1, [0.025, 0.025, 0, 0], 0);
    }
    pen.box(deep(pen.look, a, 0.5), -0.075, 0.16, 0.15, 0.2, [0.075, 0.075, 0, 0]);
  },
  dragon: (pen, a, b) => {
    pen.poly(b, [[-0.02, -0.02], [-0.2, -0.44], [0.0, -0.32], [0.12, -0.42], [0.12, -0.04]]);
    pen.limb(a, [[0.18, -0.3], [0.2, -0.06], [0.04, 0.12], [-0.16, 0.16], [-0.3, 0.32], [-0.46, 0.18]], [0.07, 0.09, 0.16, 0.13, 0.055, 0.02]);
    for (const x of [-0.1, 0.1]) pen.limb(a, [[x, 0.18], [x + 0.03, 0.36]], [0.06, 0.05]);
    pen.blob(a, [[0.12, -0.42], [0.24, -0.46], [0.46, -0.33], [0.45, -0.25], [0.24, -0.24], [0.12, -0.3]]);
    pen.poly(b, [[0.48, -0.28], [0.62, -0.38], [0.58, -0.27], [0.66, -0.2], [0.5, -0.24]], 0);
    pen.disc(pen.look.ink, 0.25, -0.37, 0.026);
  },
  cake: (pen, a, b) => {
    pen.box(pen.look.pale, -0.4, 0.26, 0.8, 0.07, 0.03);
    pen.box(b, -0.32, -0.02, 0.64, 0.28, 0.03);
    pen.form(a, (c) => {
      c.moveTo(-0.34, 0.04);
      c.lineTo(-0.34, -0.1);
      c.quadraticCurveTo(-0.34, -0.15, -0.28, -0.15);
      c.lineTo(0.28, -0.15);
      c.quadraticCurveTo(0.34, -0.15, 0.34, -0.1);
      c.lineTo(0.34, 0.04);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.255 - i * 0.17, 0.17, 0.17 - i * 0.17, 0.04);
    });
    for (const x of [-0.18, 0, 0.18]) {
      pen.box(pen.look.pale, x - 0.022, -0.3, 0.044, 0.15);
      pen.disc(b, x, -0.36, 0.035, 0.055);
    }
  },
  pot: (pen, a, b) => {
    for (const x of [-0.12, 0.08]) pen.curve(b, 0.045, [[x, -0.24], [x + 0.07, -0.33], [x, -0.42], [x + 0.06, -0.5]]);
    for (const s of [-1, 1]) pen.arc(a, 0.06, s * 0.33, 0.06, 0.09, 0, TAU);
    pen.box(a, -0.32, -0.08, 0.64, 0.4, [0, 0, 0.12, 0.12]);
    pen.box(light(pen.look, a, 0.35), -0.36, -0.15, 0.72, 0.09, 0.04);
    pen.ball(b, 0, -0.18, 0.05);
  },
  boat: (pen, a, b) => {
    pen.poly(pen.look.pale, [[0.02, -0.46], [0.02, 0.08], [0.38, 0.08]]);
    pen.poly(b, [[-0.04, -0.34], [-0.04, 0.08], [-0.3, 0.08]]);
    pen.poly(a, [[-0.42, 0.13], [0.44, 0.13], [0.28, 0.34], [-0.28, 0.34]]);
    pen.curve(b, 0.045, [[-0.46, 0.42], [-0.3, 0.36], [-0.14, 0.42], [0.02, 0.36], [0.18, 0.42], [0.34, 0.36], [0.48, 0.42]]);
  },
  fish: (pen, a, b) => {
    pen.poly(a, [[0.18, 0], [0.46, -0.24], [0.4, 0], [0.46, 0.24]]);
    pen.blob(a, [[-0.44, 0.02], [-0.2, -0.22], [0.1, -0.17], [0.28, 0], [0.1, 0.18], [-0.2, 0.23]]);
    pen.poly(b, [[-0.12, -0.2], [0.02, -0.36], [0.12, -0.17]]);
    pen.arc(b, 0.04, -0.3, 0.01, 0.2, -0.8, 0.8);
    pen.disc(pen.look.ink, -0.27, -0.05, 0.035);
  },
  moon: (pen, a, b) => {
    pen.form(b, (c) => {
      c.arc(0, 0, 0.42, 0.75, 5.1);
      c.quadraticCurveTo(-0.22, -0.08, 0.31, 0.29);
      c.closePath();
    });
    pen.poly(a, [[-0.36, -0.3], [-0.02, -0.5], [0.3, -0.44], [0.44, -0.12], [0.24, -0.27], [0.1, -0.32]]);
    pen.ball(pen.look.pale, 0.44, -0.08, 0.075);
    pen.arc(pen.look.ink, 0.025, -0.22, 0.02, 0.05, 0.2, 2.9);
  },
};
/** What is on: each station sends pictures of one kind, from its own hue */
const STATIONS: readonly { hue: number; other: number; icons: readonly (keyof typeof ICONS)[] }[] = [
  { hue: 330, other: 42, icons: ['notes', 'note'] },
  { hue: 150, other: 8, icons: ['ball', 'whistle'] },
  { hue: 210, other: 45, icons: ['shower', 'sun'] },
  { hue: 285, other: 20, icons: ['dragon', 'castle'] },
  { hue: 12, other: 42, icons: ['cake', 'pot'] },
  { hue: 190, other: 12, icons: ['boat', 'fish'] },
  { hue: 250, other: 48, icons: ['moon', 'castle'] },
];

// ── Masts one unit tall; they send from (0, -1) ─────────

/** Two legs with braces between them */
function drawLattice(pen: Pen, color: string, other: string, from: number, to: number, wide: number, narrow: number, floors: number) {
  const { look } = pen;
  for (let i = 0; i < floors; i++) {
    const [t0, t1] = [i / floors, (i + 1) / floors];
    const [y0, y1] = [mix(from, to, t0), mix(from, to, t1)];
    const [w0, w1] = [mix(wide, narrow, t0 ** 0.7), mix(wide, narrow, t1 ** 0.7)];
    const paint = i % 2 ? other : color;
    const rim = deep(look, paint, 0.66);
    for (const [tone, width] of [[rim, 0.03], [paint, 0.018]] as const) pen.stroke(tone, width, (c) => {
      for (const s of [-1, 1]) {
        c.moveTo(s * w0, y0);
        c.lineTo(s * w1, y1);
        c.moveTo(s * w0, y0);
        c.lineTo(-s * w1, y1);
      }
      c.moveTo(-w1, y1);
      c.lineTo(w1, y1);
    });
  }
}
const MASTS: readonly ((pen: Pen, color: string, other: string, hut: string) => void)[] = [
  // Broad feet and a slender top
  (pen, color, other) => {
    drawLattice(pen, color, other, 0, -0.84, 0.17, 0.022, 7);
    for (const [y, w] of [[-0.36, 0.11], [-0.6, 0.075]]) pen.box(steelOf(pen.look), -w, y - 0.012, w * 2, 0.024, 0.006);
    pen.limb(color, [[0, -0.84], [0, -0.98]], [0.012, 0.007]);
    for (const y of [-0.88, -0.93]) pen.line(pen.look.ink, 0.012, [-0.045, y], [0.045, y]);
  },
  // Slim, held up by its ropes
  (pen, color, other) => {
    drawLattice(pen, color, other, 0, -0.9, 0.05, 0.036, 9);
    pen.limb(color, [[0, -0.9], [0, -0.99]], [0.012, 0.007]);
    pen.poly(steelOf(pen.look), [[-0.07, 0], [0.07, 0], [0.04, -0.05], [-0.04, -0.05]]);
  },
  // With arms and a dish
  (pen, color, other, hut) => {
    drawLattice(pen, color, other, 0, -0.86, 0.12, 0.03, 6);
    for (const [y, w] of [[-0.8, 0.1], [-0.64, 0.14]]) {
      pen.line(deep(pen.look, color, 0.66), 0.03, [-w, y], [w, y]);
      pen.line(color, 0.018, [-w, y], [w, y]);
      for (const s of [-1, 1]) pen.limb(pen.look.ink, [[s * w, y], [s * w, y - 0.07]], [0.007, 0.007], 0);
    }
    pen.at(0.09, -0.45, 1, (dish) => {
      dish.form(light(pen.look, hut, 0.5), (c) => {
        c.moveTo(-0.02, -0.09);
        c.quadraticCurveTo(-0.075, 0, -0.02, 0.09);
        c.quadraticCurveTo(0.04, 0.0, -0.02, -0.09);
      });
      dish.line(pen.look.ink, 0.01, [-0.01, 0], [0.07, 0]);
      dish.disc(color, 0.07, 0, 0.018);
    }, -0.35);
    pen.limb(color, [[0, -0.86], [0, -0.98]], [0.012, 0.007]);
  },
];

// ── The listeners; people are one unit tall, every scene stands on y = 0 ─────────

interface Show {
  /** The picture that arrives */
  picture: (pen: Pen) => void;
  hue: string;
  wear: Wear;
  other: Wear;
  wall: string;
  roof: string;
  radio: string;
  wood: string;
}

/** An old wireless with a round top, one unit wide on (0, 0) */
function drawWireless(pen: Pen, color: string, glow: string) {
  const { look } = pen;
  pen.box(color, -0.5, -0.82, 1, 0.82, [0.42, 0.42, 0.05, 0.05]);
  pen.box(light(look, color, 0.6), -0.36, -0.72, 0.72, 0.4, [0.3, 0.3, 0.03, 0.03], 0.03);
  for (let i = -2; i <= 2; i++) pen.line(deep(look, color, 0.4), 0.045, [i * 0.12, -0.36], [i * 0.12, -0.66 + Math.abs(i) * 0.06]);
  pen.box(glow, -0.2, -0.26, 0.4, 0.13, 0.03, 0.03);
  for (const s of [-1, 1]) pen.ball(look.pale, s * 0.35, -0.16, 0.08);
}
/** A speech bubble whose tail points at (0, 0); the picture floats in it */
function drawSound(pen: Pen, { picture, hue }: Show, size = 0.3, tall = 0.42) {
  const { look } = pen;
  for (const s of [-1, 1]) for (const k of [0, 1]) pen.arc(hue, 0.02, 0, -0.04, 0.12 + k * 0.07, s > 0 ? -0.5 : Math.PI - 0.1, s > 0 ? 0.1 : Math.PI + 0.5);
  pen.form(look.pale, (c) => {
    c.moveTo(-0.05, -tall + size * 0.8);
    c.lineTo(0, -0.03);
    c.lineTo(0.05, -tall + size * 0.8);
    c.closePath();
  });
  pen.ball(look.pale, 0, -tall, size * 0.92, size * 0.86);
  pen.poly(look.pale, [[-0.045, -tall + size * 0.72], [0.045, -tall + size * 0.72], [0.02, -tall + size * 0.98], [-0.02, -tall + size * 0.98]], 0);
  pen.at(0, -tall, size * 1.28, picture, 0, false, 0.05);
}
const STAND: Stance = {
  hip: [0, -0.48],
  neck: [0.01, -0.79],
  legs: [[[-0.03, -0.26], [-0.05, -0.036]], [[0.05, -0.26], [0.05, -0.036]]],
  arms: [[[-0.12, -0.64], [-0.1, -0.5]], [[0.13, -0.64], [0.1, -0.5]]],
  face: 1,
};
const SIT: Stance = {
  hip: [0, -0.36],
  neck: [-0.02, -0.67],
  legs: [[[0.2, -0.36], [0.18, -0.036]], [[0.23, -0.33], [0.24, -0.036]]],
  arms: [[[0.05, -0.5], [0.18, -0.46]], [[0.08, -0.5], [0.22, -0.42]]],
  face: 1,
};
/** A house with an open front, 1.6 wide */
function drawRoom(pen: Pen, { wall, roof, wood }: Show, tall = 1.12) {
  const { look } = pen;
  const inside = light(look, near(look, 42, 0.8), 0.45);
  pen.box(roof, 0.36, -tall - 0.5, 0.16, 0.4);
  pen.box(wall, -0.8, -tall, 1.6, tall);
  pen.box(inside, -0.71, -tall + 0.06, 1.42, tall - 0.1, 0.02);
  pen.flat(wood, -0.71, -0.07, 1.42, 0.05);
  for (let i = 0; i < 9; i++) pen.flat(withAlpha(wall, 0.35), -0.66 + i * 0.16, -tall + 0.07, 0.05, tall - 0.15);
  pen.poly(roof, [[-0.96, -tall + 0.02], [0, -tall - 0.52], [0.96, -tall + 0.02]]);
  for (let i = 1; i < 4; i++) pen.line(deep(look, roof, 0.3), 0.018, [-0.96 + i * 0.24 + 0.05, -tall + 0.02 - i * 0.13], [0.96 - i * 0.24 - 0.05, -tall + 0.02 - i * 0.13]);
}
function drawTable(pen: Pen, wood: string, x: number, wide = 0.34, tall = 0.36) {
  for (const s of [-1, 1]) pen.limb(wood, [[x + s * wide * 0.38, -tall], [x + s * wide * 0.42, 0]], [0.018, 0.015]);
  pen.box(wood, x - wide / 2, -tall - 0.03, wide, 0.045, 0.01);
}
function drawWheelCar(pen: Pen, x: number, r: number, hub: string) {
  pen.ball(pen.look.ink, x, -r, r);
  pen.ball(hub, x, -r, r * 0.52);
}

const LISTENERS: readonly ((pen: Pen, show: Show) => void)[] = [
  // An armchair and some knitting
  (pen, show) => {
    drawRoom(pen, show);
    pen.blob(show.radio, [[-0.68, -0.08], [-0.7, -0.62], [-0.56, -0.74], [-0.42, -0.62], [-0.4, -0.3], [-0.08, -0.3], [-0.06, -0.08]]);
    pen.at(-0.38, 0, 0.9, (one) => drawPerson(one, { ...show.wear, style: 3 }, { ...SIT, arms: [[[0.06, -0.5], [0.2, -0.5]], [[0.1, -0.48], [0.24, -0.48]]] }));
    pen.blob(show.hue, [[-0.2, -0.46], [-0.08, -0.46], [-0.04, -0.26], [-0.14, -0.2], [-0.24, -0.26]]);
    for (const s of [-1, 1]) pen.line(pen.look.ink, 0.014, [-0.14 + s * 0.02, -0.42], [-0.14 + s * 0.12, -0.56]);
    drawTable(pen, show.wood, 0.42);
    pen.at(0.42, -0.38, 0.3, (one) => drawWireless(one, show.radio, show.hue), 0, false, 0.04);
    pen.at(0.42, -0.6, 1, (one) => drawSound(one, show, 0.2, 0.28));
  },
  // A kitchen: the cook sings into the spoon
  (pen, show) => {
    drawRoom(pen, show);
    const steel = steelOf(pen.look);
    pen.box(steel, 0.16, -0.46, 0.5, 0.43, 0.02);
    pen.box(pen.look.ink, 0.24, -0.32, 0.34, 0.2, 0.02, 0);
    pen.box(near(pen.look, 32, 0.7), 0.27, -0.24, 0.28, 0.1, 0.02, 0);
    pen.box(show.roof, 0.26, -0.62, 0.3, 0.16, [0.02, 0.02, 0.05, 0.05]);
    pen.at(-0.08, 0, 0.94, (one) => {
      drawPerson(one, show.wear, { ...STAND, arms: [[[0.12, -0.62], [0.3, -0.66]], [[0.12, -0.62], [0.16, -0.76]]] });
      one.limb(show.wood, [[0.17, -0.74], [0.13, -0.92]], [0.014, 0.014]);
      one.ball(show.wood, 0.125, -0.94, 0.035, 0.045);
    });
    pen.box(show.wood, -0.7, -0.52, 0.36, 0.035, 0.01);
    pen.at(-0.52, -0.52, 0.28, (one) => drawWireless(one, show.radio, show.hue), 0, false, 0.04);
    pen.at(-0.5, -0.74, 1, (one) => drawSound(one, show, 0.18, 0.2));
  },
  // Under one blanket, long after bedtime
  (pen, show) => {
    drawRoom(pen, { ...show, wall: deep(pen.look, show.wall, 0.12) });
    pen.box(show.wood, -0.66, -0.62, 0.08, 0.6, 0.02);
    pen.box(show.wood, 0.36, -0.42, 0.07, 0.4, 0.02);
    pen.box(pen.look.pale, -0.6, -0.42, 0.42, 0.16, 0.07);
    for (const [x, wear] of [[-0.45, show.wear], [-0.24, show.other]] as const) pen.at(x, -0.46, 1.1, (one) => drawHead(one, { ...wear, style: wear.style === 7 ? 0 : wear.style }, 1));
    pen.blob(show.radio, [[-0.6, -0.36], [-0.36, -0.42], [-0.1, -0.38], [0.2, -0.4], [0.4, -0.34], [0.42, -0.08], [-0.1, -0.05], [-0.6, -0.08]]);
    for (let i = 0; i < 5; i++) pen.ball(show.hue, -0.44 + i * 0.18, -0.22 + (i % 2) * 0.06, 0.045);
    pen.at(0.18, -0.38, 0.27, (one) => drawWireless(one, show.wood, show.hue), 0.05, false, 0.04);
    pen.at(0.2, -0.58, 1, (one) => drawSound(one, show, 0.2, 0.28));
  },
  // A taxi
  (pen, show) => {
    const { look } = pen;
    const body = near(look, 46, 0.72);
    pen.line(look.ink, 0.018, [-0.5, -0.66], [-0.62, -1.06]);
    pen.form(body, (c) => {
      c.moveTo(-0.92, -0.16);
      c.quadraticCurveTo(-0.96, -0.44, -0.7, -0.46);
      c.lineTo(-0.52, -0.5);
      c.quadraticCurveTo(-0.4, -0.88, -0.2, -0.9);
      c.lineTo(0.24, -0.9);
      c.quadraticCurveTo(0.42, -0.88, 0.54, -0.52);
      c.quadraticCurveTo(0.92, -0.46, 0.94, -0.16);
      c.closePath();
    });
    const glass = light(look, near(look, 205, 0.7), 0.4);
    pen.poly(glass, [[-0.42, -0.52], [-0.28, -0.8], [-0.02, -0.8], [-0.02, -0.52]]);
    pen.poly(glass, [[0.06, -0.52], [0.06, -0.8], [0.26, -0.8], [0.42, -0.52]]);
    pen.clip((c) => c.rect(-0.02, -0.82, 0.5, 0.3), () => {
      pen.blob(show.wear.top, [[0.06, -0.48], [0.1, -0.6], [0.26, -0.6], [0.3, -0.48]]);
      pen.at(0.19, -0.67, 0.95, (one) => drawHead(one, show.wear, 1));
    });
    for (let i = 0; i < 12; i++) for (const row of [0, 1]) if ((i + row) % 2) pen.flat(look.ink, -0.9 + i * 0.15, -0.42 + row * 0.06, 0.15, 0.06);
    pen.box(show.hue, -0.12, -0.99, 0.24, 0.09, 0.03);
    for (const x of [-0.54, 0.54]) drawWheelCar(pen, x, 0.19, look.pale);
    pen.ball(look.pale, 0.86, -0.32, 0.05, 0.07);
    pen.at(-0.24, -0.78, 1, (one) => drawSound(one, show, 0.24, 0.52));
  },
  // The keeper of a lighthouse
  (pen, show) => {
    const { look } = pen;
    pen.poly(look.pale, [[-0.4, 0], [-0.26, -1.06], [0.26, -1.06], [0.4, 0]]);
    for (const k of [0.1, 0.5]) pen.poly(show.roof, [[-0.4 + k * 0.14, -k * 1.06], [-0.4 + (k + 0.2) * 0.14, -(k + 0.2) * 1.06], [0.4 - (k + 0.2) * 0.14, -(k + 0.2) * 1.06], [0.4 - k * 0.14, -k * 1.06]]);
    pen.box(deep(look, show.wood, 0.3), -0.09, -0.24, 0.18, 0.24, [0.09, 0.09, 0, 0]);
    pen.facet(withAlpha(near(look, 48, 0.86), 0.5), [0.1, -1.34], [1.2, -1.62], [1.2, -1.1]);
    pen.box(light(look, near(look, 48, 0.86), 0.3), -0.16, -1.46, 0.32, 0.32);
    pen.poly(show.roof, [[-0.24, -1.46], [0, -1.68], [0.24, -1.46]]);
    pen.box(look.ink, -0.5, -1.1, 1, 0.05, 0.01);
    pen.at(-0.36, -1.1, 0.52, (one) => drawPerson(one, { ...show.wear, style: 7 }, STAND), 0, false, 0.02);
    pen.at(0.35, -1.1, 0.24, (one) => drawWireless(one, show.radio, show.hue), 0, false, 0.04);
    for (let i = 0; i <= 8; i++) pen.line(look.ink, 0.014, [-0.48 + i * 0.12, -1.1], [-0.48 + i * 0.12, -1.24]);
    pen.line(look.ink, 0.018, [-0.5, -1.24], [0.5, -1.24]);
    pen.at(0.36, -1.28, 1, (one) => drawSound(one, show, 0.24, 0.36));
  },
  // A tent and a fire
  (pen, show) => {
    const { look } = pen;
    pen.poly(show.roof, [[-0.94, 0], [-0.46, -0.86], [0.02, 0]]);
    pen.poly(deep(look, show.roof, 0.5), [[-0.66, 0], [-0.46, -0.7], [-0.26, 0]]);
    pen.poly(light(look, show.roof, 0.3), [[-0.26, 0], [-0.46, -0.7], [-0.14, 0]]);
    pen.at(0.18, 0, 0.92, (one) => drawPerson(one, show.wear, { ...SIT, hip: [0, -0.2], neck: [-0.03, -0.51], legs: [[[0.17, -0.3], [0.24, -0.036]], [[0.2, -0.27], [0.3, -0.036]]], arms: [[[0.06, -0.34], [0.2, -0.36]], [[0.1, -0.34], [0.24, -0.3]]] }));
    pen.limb(show.wood, [[0.08, -0.05], [0.36, -0.05]], [0.05, 0.05]);
    pen.limb(show.wood, [[0.62, -0.03], [0.86, -0.08]], [0.03, 0.03]);
    pen.limb(show.wood, [[0.64, -0.08], [0.88, -0.02]], [0.03, 0.03]);
    pen.blob(near(look, 24, 0.6), [[0.64, -0.08], [0.66, -0.26], [0.74, -0.42], [0.8, -0.28], [0.88, -0.22], [0.86, -0.07]]);
    pen.blob(near(look, 46, 0.8), [[0.7, -0.08], [0.72, -0.18], [0.77, -0.27], [0.82, -0.16], [0.81, -0.08]], 0);
    pen.at(-0.1, 0, 0.32, (one) => drawWireless(one, show.radio, show.hue), 0, false, 0.04);
    pen.at(-0.1, -0.3, 1, (one) => drawSound(one, show, 0.24, 0.6));
  },
  // On the tractor
  (pen, show) => {
    const { look } = pen;
    pen.box(show.radio, 0.0, -0.6, 0.72, 0.36, 0.06);
    pen.limb(look.ink, [[0.5, -0.58], [0.5, -0.92]], [0.03, 0.03]);
    pen.box(show.radio, -0.52, -0.5, 0.6, 0.24, 0.04);
    for (const x of [-0.5, 0.04]) pen.limb(look.ink, [[x, -0.5], [x + 0.02, -1.24]], [0.018, 0.018], 0);
    pen.at(-0.32, -0.16, 0.88, (one) => drawPerson(one, show.wear, { ...SIT, arms: [[[0.1, -0.52], [0.24, -0.48]], [[0.12, -0.5], [0.28, -0.46]]] }));
    pen.line(look.ink, 0.03, [0.0, -0.46], [-0.06, -0.64]);
    pen.poly(show.roof, [[-0.62, -1.22], [-0.54, -1.32], [0.14, -1.32], [0.2, -1.22]]);
    for (let i = 0; i < 4; i++) pen.line(deep(look, show.radio, 0.4), 0.02, [0.36 + i * 0.07, -0.52], [0.36 + i * 0.07, -0.34]);
    drawWheelCar(pen, -0.4, 0.34, show.hue);
    drawWheelCar(pen, 0.52, 0.2, show.hue);
    pen.at(0.26, -0.6, 0.26, (one) => drawWireless(one, show.wood, show.hue), 0, false, 0.04);
    pen.at(0.26, -0.82, 1, (one) => drawSound(one, show, 0.24, 0.46));
  },
  // A cow with headphones
  (pen, show) => {
    const { look } = pen;
    const hide = look.pale;
    const spot = distinct(hide, [deep(look, near(look, 24, 0.36), 0.2), look.ink], 90);
    for (const x of [-0.42, -0.26, 0.08, 0.24]) pen.limb(hide, [[x, -0.34], [x, -0.05]], [0.06, 0.045]);
    for (const x of [-0.42, -0.26, 0.08, 0.24]) pen.box(look.ink, x - 0.05, -0.06, 0.1, 0.06, 0.015, 0);
    pen.limb(hide, [[-0.52, -0.62], [-0.64, -0.46], [-0.6, -0.26]], [0.025, 0.02, 0.018]);
    pen.ball(spot, -0.6, -0.23, 0.04, 0.06);
    pen.blob(hide, [[-0.54, -0.6], [-0.3, -0.7], [0.1, -0.68], [0.34, -0.62], [0.34, -0.34], [0.1, -0.28], [-0.4, -0.28], [-0.54, -0.4]]);
    pen.ball(near(look, 350, 0.66), -0.26, -0.27, 0.11, 0.07);
    pen.disc(spot, -0.32, -0.55, 0.13, 0.1, 0.3);
    pen.disc(spot, 0.06, -0.48, 0.12, 0.1, -0.4);
    pen.at(0.42, -0.78, 1, (head) => {
      for (const s of [-1, 1]) head.limb(near(look, 44, 0.8), [[s * 0.08, -0.14], [s * 0.15, -0.25]], [0.03, 0.012]);
      head.blob(hide, [[-0.13, -0.12], [0.13, -0.12], [0.12, 0.08], [0.1, 0.2], [-0.1, 0.2], [-0.12, 0.08]]);
      head.ball(near(look, 350, 0.72), 0, 0.17, 0.13, 0.085);
      for (const s of [-1, 1]) {
        head.disc(look.ink, s * 0.045, 0.16, 0.016, 0.024);
        head.disc(look.ink, s * 0.065, -0.01, 0.018, 0.026);
      }
      head.arc(show.hue, 0.04, 0, -0.06, 0.17, Math.PI, TAU);
      for (const s of [-1, 1]) head.ball(show.radio, s * 0.17, -0.02, 0.055, 0.085);
    });
    pen.curve(look.ink, 0.014, [[0.58, -0.72], [0.68, -0.4], [0.74, -0.2]]);
    pen.at(0.78, 0, 0.32, (one) => drawWireless(one, show.radio, show.hue), 0, false, 0.04);
    pen.at(0.78, -0.28, 1, (one) => drawSound(one, show, 0.24, 0.62));
  },
  // Friends on a bench, up in arms
  (pen, show) => {
    pen.box(show.wood, -0.78, -0.34, 1.1, 0.05, 0.015);
    for (const x of [-0.7, 0.22]) pen.limb(show.wood, [[x, -0.3], [x, 0]], [0.025, 0.025]);
    [show.wear, { ...show.other, skirt: false }].forEach((wear, i) => pen.at(-0.52 + i * 0.44, 0, 0.94, (one) => drawPerson(one, wear, { ...SIT, neck: [0, -0.67], legs: [[[0.08, -0.34], [0.06, -0.036]], [[0.13, -0.32], [0.14, -0.036]]], arms: [[[-0.16, -0.72], [-0.18, -0.92]], [[0.16, -0.72], [0.2, -0.92]]], face: 1 }, {
      torso: (chest) => {
        chest.limb(show.hue, [[-0.05, 0.02], [0.05, 0.03]], [0.03, 0.03]);
        chest.limb(show.hue, [[0.03, 0.03], [0.07, 0.17]], [0.028, 0.03]);
      },
    })));
    drawTable(pen, show.wood, 0.62, 0.34, 0.3);
    pen.at(0.62, -0.32, 0.32, (one) => drawWireless(one, show.radio, show.hue), 0, false, 0.04);
    pen.at(0.62, -0.58, 1, (one) => drawSound(one, show, 0.24, 0.38));
  },
  // They dance around the table
  (pen, show) => {
    drawRoom(pen, show, 1.16);
    pen.at(-0.16, -0.05, 0.92, (one) => {
      one.at(0.18, 0, 1, (partner) => drawPerson(partner, show.other, { ...STAND, neck: [0.02, -0.79], legs: [[[0.02, -0.26], [0.1, -0.06]], [[-0.06, -0.26], [-0.04, -0.036]]], arms: [[[-0.1, -0.68], [-0.2, -0.62]], [[0.14, -0.74], [0.26, -0.86]]], face: -1, swing: 0.05 }));
      one.at(-0.16, 0, 1, (partner) => drawPerson(partner, show.wear, { ...STAND, neck: [-0.02, -0.79], legs: [[[-0.05, -0.26], [-0.14, -0.06]], [[0.05, -0.26], [0.04, -0.036]]], arms: [[[-0.16, -0.74], [-0.26, -0.86]], [[0.1, -0.68], [0.2, -0.6]]], face: 1, swing: -0.05 }));
    });
    drawTable(pen, show.wood, 0.54, 0.28, 0.4);
    pen.at(0.54, -0.42, 0.27, (one) => drawWireless(one, show.radio, show.hue), 0, false, 0.04);
    pen.at(0.52, -0.62, 1, (one) => drawSound(one, show, 0.18, 0.26));
  },
  // A bear in its cave
  (pen, show) => {
    const { look } = pen;
    const rock = steelOf(look);
    const fur = near(look, 26, 0.42);
    pen.blob(rock, [[-0.96, 0.02], [-0.86, -0.6], [-0.5, -1.0], [0, -1.12], [0.52, -0.96], [0.86, -0.56], [0.96, 0.02], [0, 0.04]]);
    for (const [x, y] of [[-0.62, -0.84], [0.64, -0.78], [0.1, -1.03]]) pen.curve(deep(look, rock, 0.3), 0.025, [[x - 0.1, y + 0.06], [x, y], [x + 0.1, y + 0.04]]);
    pen.form(deep(look, near(look, 280, 0.3), 0.4), (c) => {
      c.moveTo(-0.72, 0);
      c.bezierCurveTo(-0.74, -1.02, 0.74, -1.02, 0.72, 0);
      c.closePath();
    });
    pen.blob(fur, [[-0.6, -0.02], [-0.62, -0.34], [-0.42, -0.56], [-0.16, -0.5], [-0.02, -0.26], [0.02, -0.02]]);
    pen.ball(light(look, fur, 0.4), -0.28, -0.2, 0.17, 0.18);
    pen.at(-0.3, -0.62, 1, (head) => {
      for (const s of [-1, 1]) head.ball(fur, s * 0.14, -0.13, 0.07);
      head.ball(fur, 0, 0, 0.19, 0.17);
      head.ball(light(look, fur, 0.5), 0.03, 0.06, 0.09, 0.07);
      head.disc(look.ink, 0.04, 0.03, 0.03, 0.022);
      for (const s of [-1, 1]) head.arc(look.ink, 0.018, 0.02 + s * 0.08, -0.03, 0.028, Math.PI, TAU);
    });
    pen.limb(fur, [[-0.16, -0.36], [0.04, -0.3], [0.18, -0.26]], [0.08, 0.07, 0.06]);
    pen.at(0.38, 0, 0.34, (one) => drawWireless(one, show.radio, show.hue), 0, false, 0.04);
    pen.at(0.36, -0.28, 1, (one) => drawSound(one, show, 0.2, 0.3));
  },
  // Through the window of a caravan
  (pen, show) => {
    const { look } = pen;
    pen.box(show.wall, -0.78, -0.92, 1.5, 0.76, [0.3, 0.22, 0.08, 0.08]);
    pen.flat(show.hue, -0.77, -0.42, 1.48, 0.09);
    pen.line(look.ink, 0.03, [0.72, -0.2], [0.96, -0.12]);
    drawWheelCar(pen, -0.1, 0.18, look.pale);
    const glass = light(look, near(look, 42, 0.86), 0.4);
    pen.box(glass, -0.62, -0.8, 0.62, 0.34, 0.05);
    pen.clip((c) => c.roundRect(-0.62, -0.8, 0.62, 0.34, 0.05), () => {
      pen.blob(show.wear.top, [[-0.56, -0.44], [-0.5, -0.56], [-0.34, -0.56], [-0.28, -0.44]]);
      pen.at(-0.42, -0.63, 0.95, (one) => drawHead(one, show.wear, 1));
      pen.at(-0.14, -0.455, 0.22, (one) => drawWireless(one, show.radio, show.hue), 0, false, 0.05);
    });
    pen.box(show.roof, 0.18, -0.78, 0.32, 0.6, 0.04);
    pen.box(glass, 0.24, -0.7, 0.2, 0.2, 0.03);
    pen.at(-0.14, -0.66, 1, (one) => drawSound(one, show, 0.24, 0.54));
  },
];

/** Small things on the hills: a tree, a bush, a fence, sheep */
function drawGrowth(pen: Pen, kind: number, leaf: string, trunk: string) {
  const { look } = pen;
  if (kind === 0) {
    pen.limb(trunk, [[0, 0], [0, -0.4]], [0.06, 0.05]);
    for (const [y, w] of [[-0.24, 0.32], [-0.5, 0.26], [-0.74, 0.18]]) pen.poly(leaf, [[-w, y], [0, y - 0.38], [w, y]]);
  } else if (kind === 1) {
    pen.limb(trunk, [[0, 0], [0, -0.5]], [0.06, 0.05]);
    pen.blob(leaf, [[-0.3, -0.5], [-0.24, -0.84], [0.02, -1.0], [0.27, -0.82], [0.3, -0.5], [0, -0.38]]);
    pen.curve(light(look, leaf, 0.3), 0.04, [[-0.16, -0.62], [-0.1, -0.8], [0.04, -0.86]]);
  } else if (kind === 2) {
    for (const x of [-0.4, 0, 0.4]) pen.poly(trunk, [[x - 0.05, 0], [x - 0.05, -0.4], [x, -0.48], [x + 0.05, -0.4], [x + 0.05, 0]]);
    for (const y of [-0.32, -0.14]) pen.box(trunk, -0.5, y, 1, 0.07);
  } else {
    pen.blob(look.pale, Array.from({ length: 10 }, (_, i) => on(i % 2 ? 0.3 : 0.24, (i / 10) * TAU, 0, -0.34)));
    for (const x of [-0.12, 0.12]) pen.line(look.ink, 0.05, [x, -0.1], [x, 0]);
    pen.ball(look.ink, 0.3, -0.42, 0.1, 0.13, 0.4, 0);
  }
}

// scheme-mode: semantic — bg for the sky, foregrounds for masts, waves, houses and pictures
export const radioMastWaves: PatternGenerator = {
  name: 'radio-mast-waves',
  displayName: 'Radio Mast Waves',
  description:
    'Radio masts on hills send rings that cross and make bright interference. Music, football, weather and fairy tales ride on the waves and reach the right listeners: a kitchen, a taxi, a lighthouse, a tent, a cow with headphones.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const mastSize = getParam(options, paramDefs, 'mastSize');
    const reach = getParam(options, paramDefs, 'reach');
    const listeners = getParam(options, paramDefs, 'listeners');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = Math.min(width, height) / granularity;
    const [slideX, slideY, firstStation, firstListener, firstMast, skyRoll, hillRoll] = rolls(forkRand(rand), 7);
    const mastAt = forkPlaces(rand);
    const homeAt = forkPlaces(rand);
    const growthAt = forkPlaces(rand);
    const wrap = (value: number, count: number) => ((value % count) + count) % count;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.004);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const tall = 0.42 * mastSize;
    const [across, down] = [0.68, tall + 0.1];
    const [offX, offY] = [(slideX - 0.5) * across, 0.36 + (slideY - 0.5) * 0.1];
    const colors = look.single ? [look.brights[0], ink, look.brights[1]] : look.brights;
    const range = 0.24 + reach * 0.42;

    interface Mast {
      row: number;
      col: number;
      x: number;
      y: number;
      top: Dot;
      station: (typeof STATIONS)[number];
      hue: string;
      other: string;
    }
    const ridge = (row: number, x: number) => offY + row * down + Math.sin(x * 4.1 + row * 2.3 + hillRoll * 6) * 0.022 + Math.sin(x * 9.3 - row * 1.7) * 0.007;
    const masts: Mast[] = [];
    const edge = range + 0.1;
    for (let row = Math.floor((-halfY - offY - edge) / down); row <= Math.ceil((halfY - offY + tall + edge) / down); row++) {
      const shift = offX + wrap(row, 2) * across * 0.5;
      for (let col = Math.floor((-halfX - shift - edge) / across); col <= Math.ceil((halfX - shift + edge) / across); col++) {
        const x = shift + col * across;
        const y = ridge(row, x) + 0.01;
        const station = STATIONS[wrap(col * 2 + row * 3 + Math.floor(firstStation * STATIONS.length), STATIONS.length)];
        const plain = look.single ? pick(colors, wrap(col + row, 3) / 3) : nearestHue(colors, station.hue);
        masts.push({ row, col, x, y, top: [x, y - tall], station, hue: toned(look, plain, look.night ? 0.62 : 0.42), other: look.single ? look.brights[2] : near(look, station.other, 0.74) });
      }
    }

    // Sky, then one hill behind the other
    const tint = pick(colors, skyRoll);
    const sky = look.single ? lerpColor(bg, look.night ? pale : ink, 0.12) : look.night ? toned(look, lerpColor(bg, tint, 0.3), 0.2) : lerpColor(bg, tint, 0.34);
    pen.flat(sky, -halfX, -halfY, halfX * 2, halfY * 2);
    const rows = [...new Set(masts.map(({ row }) => row))];
    const hillFor = (row: number) => {
      const step = wrap(row + Math.floor(skyRoll * 4), 4);
      const base = look.single ? look.brights[step % 2] : nearestHue(colors, [150, 210, 95, 320][step]);
      return look.night ? toned(look, lerpColor(bg, base, 0.55), 0.2 + (step % 2) * 0.05) : light(look, toned(look, base, 0.62), 0.3 + (step % 2) * 0.1);
    };
    for (const row of rows) {
      const depth = down + 0.05;
      const hill = hillFor(row);
      const first = Math.floor(-halfX / 0.05) - 1;
      const steps = Math.ceil((halfX * 2) / 0.05) + 3;
      pen.form(hill, (c) => {
        for (let i = 0; i <= steps; i++) c.lineTo((first + i) * 0.05, ridge(row, (first + i) * 0.05));
        for (let i = steps; i >= 0; i--) c.lineTo((first + i) * 0.05, ridge(row, (first + i) * 0.05) + depth);
        c.closePath();
      }, 0);
      pen.stroke(light(look, hill, look.night ? 0.2 : 0.5), 0.007, (c) => {
        for (let i = 0; i <= steps; i++) c.lineTo((first + i) * 0.05, ridge(row, (first + i) * 0.05));
      });
    }

    // Every ring turns what lies under it over: two sets of rings make a chequer where they cross
    const wave = 0.034;
    const count = Math.max(2, Math.round(range / wave / 2) * 2);
    const zones = 3;
    for (const { top, hue } of masts) pen.disc(withAlpha(hue, look.night ? 0.2 : 0.16), ...top, range * 0.62);
    for (let zone = 0; zone < zones; zone++) {
      const [from, to] = [Math.round((count * zone) / zones / 2) * 2, Math.round((count * (zone + 1)) / zones / 2) * 2];
      ctx.beginPath();
      for (const { top: [x, y] } of masts) for (let k = from; k < to; k++) {
        const r = (k + 0.7) * wave;
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, TAU);
      }
      ctx.fillStyle = withAlpha(pale, (look.night ? [0.34, 0.23, 0.13] : [0.66, 0.48, 0.3])[zone]);
      ctx.fill('evenodd');
    }

    // Trees and sheep, then masts and homes, row after row
    for (const row of rows) {
      const own = masts.filter((mast) => mast.row === row);
      const hill = hillFor(row);
      for (const { col, x } of own) for (let k = 0; k < 4; k++) {
        const [dx, kind, size] = rolls(growthAt(row, col, k), 3);
        const gx = x + (k + dx) * across * 0.25;
        const type = Math.floor(kind * 4.4) % 4;
        const leaf = distinct(hill, [look.single ? look.brights[1] : near(look, 145, look.night ? 0.5 : 0.36), look.night ? pale : ink], 50);
        pen.at(gx, ridge(row, gx) + 0.02 + k * 0.012, 0.05 + size * 0.03, (one) => drawGrowth(one, type, leaf, near(look, 24, 0.42)), 0, false, 0.05);
      }
      for (const { col, x, y, hue } of own) {
        const [kindRoll, hutRoll, ropeRoll, bird] = rolls(mastAt(row, col), 4);
        const kind = wrap(col + row + Math.floor(firstMast * 3 + kindRoll * 1.4), MASTS.length);
        const wood = near(look, 24, 0.44);
        pen.at(x, y, tall, (mast) => {
          const rope = look.night ? light(look, sky, 0.5) : deep(look, sky, 0.5);
          for (const s of [-1, 1]) for (const [h, far] of [[-0.86, 0.46], [-0.56, 0.36]]) {
            mast.line(rope, 0.0085, [0, h], [s * (far + ropeRoll * 0.05), 0.0]);
            for (const t of [0.4, 0.7]) mast.disc(ink, ...between([0, h], [s * (far + ropeRoll * 0.05), 0], t), 0.012);
          }
          // The hut at its foot
          const hut = distinct(hill, [pick(colors, hutRoll), pale, ...colors], 80);
          mast.box(hut, 0.16, -0.13, 0.2, 0.14, 0.01);
          mast.poly(distinct(hut, [hue, ink], 60), [[0.13, -0.12], [0.18, -0.2], [0.34, -0.2], [0.39, -0.12]]);
          mast.box(deep(look, hut, 0.5), 0.2, -0.085, 0.05, 0.095);
          mast.box(near(look, 46, 0.86), 0.28, -0.09, 0.05, 0.045);
          MASTS[kind](mast, hue, kind === 2 ? hue : pale, hut);
          if (bird < 0.6) for (const [bx, by] of [[-0.12, -0.63], [-0.18, -0.52]]) mast.at(bx, by, 0.05, (one) => {
            one.blob(ink, [[-0.5, 0], [-0.1, -0.5], [0.3, -0.75], [0.7, -0.5], [0.3, 0], [-0.1, 0.12]], 0);
            one.poly(near(look, 44, 0.7), [[0.6, -0.62], [1, -0.5], [0.62, -0.4]], 0);
          });
          // The light on top flashes
          mast.disc(withAlpha(near(look, 46, 0.86), 0.45), 0, -1, 0.085);
          mast.ball(near(look, 6, 0.5), 0, -1, 0.032);
          mast.box(wood, -0.05, -0.012, 0.1, 0.03, 0.01);
        }, 0, false, 0.009);
      }
      for (const mast of own) {
        const { col, x } = mast;
        const [there, fromRoll, topRoll, lowRoll, skinRoll, hairRoll, wallRoll, roofRoll, radioRoll, mirrorRoll, otherRoll] = rolls(homeAt(row, col), 11);
        if (there > listeners * 1.1) continue;
        const middle = x + across / 2;
        const right = masts.find((one) => one.row === row && one.col === col + 1);
        const source = fromRoll < 0.5 && right ? right : mast;
        const kind = wrap(col * 5 + row * 3 + Math.floor(firstListener * LISTENERS.length), LISTENERS.length);
        const { icons } = source.station;
        const draw = (k: number) => (one: Pen) => ICONS[icons[k % icons.length]](one, source.hue, source.other);
        const shirt = distinct(pale, [pick(colors, topRoll), ...colors], 80);
        const wearOf = (a: string, b: number, c: number, d: number): Wear => ({ skin: pick(look.skins, c), hair: pick(look.hairs, d), top: a, low: distinct(a, [toned(look, pick(colors, b), 0.36), ink, ...colors], 80), trim: pale, shoe: ink, skirt: b < 0.45, style: Math.floor(d * 7.9) });
        const wall = distinct(hill, [light(look, pick(colors, wallRoll), 0.45), ...colors], 60);
        const show: Show = {
          picture: draw(0),
          hue: source.hue,
          wear: wearOf(shirt, lowRoll, skinRoll, hairRoll),
          other: wearOf(distinct(shirt, [pick(colors, otherRoll), ...colors, pale], 90), 1 - lowRoll, otherRoll, 1 - hairRoll),
          wall,
          roof: distinct(wall, [pick(colors, roofRoll), ...colors, ink], 90),
          radio: distinct(look.single ? pale : light(look, near(look, 42, 0.8), 0.45), [pick(colors, radioRoll), ...colors, ink], 90),
          wood: near(look, 24, 0.42),
        };
        const foot = ridge(row, middle) + 0.05;
        // Pictures ride from the mast to this home, larger as they come near
        const goal: Dot = [middle, foot - 0.3];
        const side = Math.sign(middle - source.x);
        for (const k of [0, 1, 2]) {
          const t = 0.3 + k * 0.3;
          const [px, py] = between(source.top, goal, t);
          const r = 0.03 + k * 0.006;
          const lift = -Math.sin(t * Math.PI) * 0.045 * (1 + k * 0.2);
          pen.disc(withAlpha(source.hue, 0.9), px, py + lift, r * 1.22);
          pen.disc(pale, px, py + lift, r * 1.06);
          pen.at(px, py + lift, r * 1.62, draw(k), side * 0.12, false, 0.06);
        }
        pen.disc(withAlpha(ink, look.night ? 0.3 : 0.14), middle, foot, 0.17, 0.018);
        pen.at(middle, foot, 0.165, (home) => LISTENERS[kind](home, show), 0, mirrorRoll < 0.5, 0.024);
      }
    }
    ctx.restore();
  },
};
