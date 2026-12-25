import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bellSize', label: 'Bell Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'swinging', label: 'Swinging', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'ringers', label: 'Ringers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.85 },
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


// ── Bells ─────────

const bellPath = (c: Ctx) => {
  c.moveTo(-0.5, 1);
  c.bezierCurveTo(-0.4, 0.86, -0.32, 0.72, -0.3, 0.46);
  c.bezierCurveTo(-0.29, 0.28, -0.24, 0.19, 0, 0.18);
  c.bezierCurveTo(0.24, 0.19, 0.29, 0.28, 0.3, 0.46);
  c.bezierCurveTo(0.32, 0.72, 0.4, 0.86, 0.5, 1);
  c.quadraticCurveTo(0, 1.09, -0.5, 1);
};

interface BellLook {
  bronze: string;
  band: string;
  /** Split, with a riveted patch */
  cracked: boolean;
  leaves: number;
}

/** A bell that hangs from (0, 0); its mouth is one unit below. */
function drawBell(pen: Pen, { bronze, band, cracked, leaves }: BellLook, clapper: number) {
  const { look, pixel } = pen;
  const dark = deep(look, bronze, 0.45);
  const shine = light(look, bronze, 0.6);
  pen.line(dark, 0.05, [0, 0.8], [Math.sin(clapper) * 0.4, 1.12]);
  pen.ball(deep(look, bronze, 0.6), Math.sin(clapper) * 0.4, 1.13, 0.085, 0.095);
  for (const x of [-0.09, 0.09]) pen.ball(dark, x, 0.13, 0.055, 0.09);
  pen.form(bronze, bellPath);
  pen.clip(bellPath, () => {
    pen.form(withAlpha(dark, 0.8), (c) => {
      c.moveTo(0.16, 0.1);
      c.bezierCurveTo(0.2, 0.5, 0.2, 0.8, 0.3, 1.1);
      c.lineTo(0.6, 1.1);
      c.lineTo(0.6, 0.1);
      c.closePath();
    }, 0);
    pen.form(withAlpha(shine, 0.85), (c) => {
      c.moveTo(-0.19, 0.24);
      c.bezierCurveTo(-0.23, 0.55, -0.24, 0.72, -0.33, 0.94);
      c.lineTo(-0.23, 0.96);
      c.bezierCurveTo(-0.15, 0.74, -0.14, 0.55, -0.11, 0.22);
      c.closePath();
    }, 0);
    // Raised rings and a wreath of leaves
    const ring = (y: number, w: number, color: string) => pen.stroke(color, w, (c) => {
      c.moveTo(-0.6, y - 0.05);
      c.quadraticCurveTo(0, y + 0.06, 0.6, y - 0.05);
    });
    ring(0.9, 0.022, dark);
    ring(0.32, 0.022, dark);
    if (pixel > 26) {
      ring(0.445, 0.115, band);
      if (pixel > 60) {
        const on = distinct(band, [bronze, look.ink, look.pale], 60);
        for (let i = -3; i <= 3; i++) {
          const [x, y] = [i * 0.092, 0.452 - Math.abs(i) * 0.005];
          if (leaves === 0) for (const s of [-1, 1]) pen.disc(on, x + s * 0.014, y + s * 0.018, 0.034, 0.013, s * 0.7);
          else if (leaves === 1) pen.facet(on, [x - 0.036, y], [x, y - 0.034], [x + 0.036, y], [x, y + 0.034]);
          else pen.arc(on, 0.014, x, y + (i % 2 ? 0.02 : -0.02), 0.032, i % 2 ? Math.PI : 0, i % 2 ? TAU : Math.PI);
        }
      }
      ring(0.51, 0.018, dark);
      ring(0.385, 0.018, dark);
    }
  });
  if (cracked) {
    pen.line(deep(look, bronze, 0.85), 0.032, [0.12, 1.03], [0.07, 0.88], [0.14, 0.78], [0.05, 0.66], [0.1, 0.56]);
    pen.at(0.085, 0.72, 1, (patch) => {
      patch.box(light(look, bronze, 0.72), -0.11, -0.075, 0.22, 0.15, 0.025);
      for (const x of [-0.075, 0.075]) for (const y of [-0.043, 0.043]) patch.disc(dark, x, y, 0.017);
    }, 0.22);
  }
}

/** The wooden headstock and its big spoked wheel, both turning about (0, 0) */
function drawWheel(pen: Pen, wood: string, r: number) {
  const dark = deep(pen.look, wood, 0.35);
  pen.stroke(deep(pen.look, wood, 0.72), 0.085, (c) => c.arc(0, 0, r, 0, TAU));
  pen.stroke(wood, 0.055, (c) => c.arc(0, 0, r, 0, TAU));
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI + 0.4;
    pen.line(dark, 0.04, [Math.cos(a) * r, Math.sin(a) * r], [-Math.cos(a) * r, -Math.sin(a) * r]);
  }
}
const drawStock = (pen: Pen, wood: string, metal: string) => {
  pen.box(wood, -0.24, -0.11, 0.48, 0.22, [0.09, 0.09, 0.02, 0.02]);
  for (const x of [-0.14, 0.1]) pen.flat(metal, x, -0.11, 0.045, 0.24);
  pen.ball(metal, 0, 0, 0.05);
};

// ── Birds ─────────

function drawPigeon(pen: Pen, color: string, flying: boolean) {
  const { look } = pen;
  const wing = deep(look, color, 0.3);
  if (flying) pen.form(wing, (c) => {
    c.moveTo(-0.2, -0.1);
    c.quadraticCurveTo(-0.3, -0.7, -0.75, -0.85);
    c.quadraticCurveTo(-0.3, -0.75, 0.2, -0.14);
    c.closePath();
  });
  pen.form(color, (c) => {
    c.moveTo(-0.85, 0.06);
    c.quadraticCurveTo(-0.4, -0.1, -0.1, -0.26);
    c.quadraticCurveTo(0.18, -0.34, 0.3, -0.5);
    c.bezierCurveTo(0.42, -0.72, 0.72, -0.56, 0.62, -0.32);
    c.bezierCurveTo(0.6, 0.1, 0.2, 0.3, -0.2, 0.2);
    c.quadraticCurveTo(-0.5, 0.16, -0.85, 0.06);
  });
  if (flying) pen.form(wing, (c) => {
    c.moveTo(-0.22, -0.02);
    c.quadraticCurveTo(-0.1, -0.7, 0.2, -1.05);
    c.quadraticCurveTo(0.32, -0.5, 0.22, 0);
    c.closePath();
  });
  else {
    pen.form(wing, (c) => {
      c.moveTo(0.2, -0.18);
      c.bezierCurveTo(0, 0.2, -0.3, 0.12, -0.7, 0.08);
      c.quadraticCurveTo(-0.3, -0.24, 0.2, -0.18);
    });
    for (const x of [-0.02, 0.12]) pen.line(near(look, 12, 0.5), 0.045, [x, 0.2], [x, 0.38], [x + 0.07, 0.38]);
  }
  pen.facet(near(look, 40, 0.65), [0.62, -0.5], [0.82, -0.42], [0.62, -0.37]);
  pen.disc(contrastingColor(color, [look.ink, look.pale]), 0.52, -0.48, 0.045);
}

// ── Ringers on their ropes. The rope hangs at x = 0.16. ─────────

interface Pull extends Stance {
  /** How far above the floor */
  lift: number;
  /** The upper hand: the rope is tight above it and loose below */
  grip: number;
  turn?: number;
  /** Hangs by one foot */
  tangled?: boolean;
}
const ROPE = 0.16;
const PULLS: readonly Pull[] = [
  // Pulls down to the chest
  { hip: [-0.1, -0.42], neck: [0, -0.76], legs: [[[-0.18, -0.22], [-0.24, -0.036]], [[0.06, -0.24], [0.02, -0.036]]], arms: [[[0.08, -0.6], [0.16, -0.54]], [[0.1, -0.56], [0.16, -0.46]]], face: 1, lift: 0, grip: -0.54 },
  // Reaches up on tiptoe
  { hip: [0.02, -0.52], neck: [0.04, -0.86], legs: [[[-0.01, -0.3], [-0.06, -0.09]], [[0.05, -0.3], [0.04, -0.09]]], arms: [[[0.08, -1.04], [0.16, -1.2]], [[0.14, -1.0], [0.16, -1.12]]], face: 1, feet: [0.7, 0.7], lift: 0, grip: -1.2 },
  // Flies up, legs behind
  { hip: [-0.02, -0.5], neck: [0.06, -0.83], legs: [[[-0.17, -0.38], [-0.36, -0.34]], [[-0.1, -0.29], [-0.28, -0.18]]], arms: [[[0.1, -1.02], [0.16, -1.17]], [[0.17, -0.98], [0.16, -1.09]]], face: 1, feet: [1.5, 1.4], swing: -0.16, lift: 0.36, grip: -1.17 },
  // Flies up, legs kicked out in front
  { hip: [0.0, -0.5], neck: [-0.02, -0.84], legs: [[[0.2, -0.54], [0.4, -0.46]], [[0.2, -0.42], [0.38, -0.26]]], arms: [[[0.06, -1.0], [0.16, -1.15]], [[0.11, -0.95], [0.16, -1.06]]], face: 1, feet: [-0.9, -0.5], swing: 0.16, lift: 0.3, grip: -1.15 },
  // Hangs upside down, tangled
  { hip: [0.03, -0.5], neck: [0.0, -0.83], legs: [[[0.1, -0.28], [0.16, -0.06]], [[-0.14, -0.36], [0.0, -0.2]]], arms: [[[-0.13, -0.98], [-0.2, -1.15]], [[0.12, -1.0], [0.1, -1.18]]], face: 1, turn: Math.PI, lift: 1.1, grip: -0.1, tangled: true },
  // Leans far back
  { hip: [-0.3, -0.35], neck: [-0.42, -0.66], legs: [[[-0.1, -0.31], [0.02, -0.05]], [[-0.14, -0.2], [-0.06, -0.036]]], arms: [[[-0.2, -0.7], [0.14, -0.74]], [[-0.2, -0.62], [0.15, -0.64]]], face: 1, feet: [-0.6, -0.2], lift: 0, grip: -0.74 },
  // Sits in a loop of the rope
  { hip: [0.08, -0.42], neck: [0.06, -0.76], legs: [[[0.28, -0.44], [0.36, -0.22]], [[0.3, -0.38], [0.44, -0.2]]], arms: [[[0.13, -0.82], [0.16, -0.98]], [[0.2, -0.78], [0.16, -0.88]]], face: 1, swing: 0.1, lift: 0.26, grip: -0.98 },
  // Climbs
  { hip: [0.02, -0.52], neck: [0.05, -0.86], legs: [[[0.24, -0.52], [0.13, -0.32]], [[0.22, -0.42], [0.15, -0.22]]], arms: [[[0.19, -0.92], [0.16, -1.08]], [[0.24, -0.76], [0.16, -0.88]]], face: 1, feet: [0.8, 0.8], swing: 0.06, lift: 0.22, grip: -1.08 },
  // Crouches at the end of the pull
  { hip: [-0.08, -0.29], neck: [0.05, -0.6], legs: [[[0.1, -0.29], [-0.03, -0.036]], [[-0.24, -0.2], [-0.27, -0.036]]], arms: [[[0.13, -0.44], [0.16, -0.32]], [[0.09, -0.38], [0.16, -0.24]]], face: 1, lift: 0, grip: -0.32 },
];

/** A rope with a woolly striped grip, from (x, top) to the hands and a loose tail below */
function drawRope(pen: Pen, x: number, top: number, grip: number, end: number, color: string, wool: string) {
  const thick = 0.0072;
  const tail = Math.min(end - 0.004, grip + 0.1);
  pen.stroke(deep(pen.look, color, 0.6), thick * 1.9, (c) => {
    c.moveTo(x, top);
    c.lineTo(x, tail);
  });
  pen.stroke(color, thick, (c) => {
    c.moveTo(x, top);
    c.lineTo(x, tail);
    c.bezierCurveTo(x + 0.004, tail + 0.03, x - 0.02, end + 0.01, x - 0.035, end - 0.006);
  });
  const long = 0.085;
  const from = Math.max(top + 0.012, grip - long * 0.75);
  pen.box(wool, x - 0.0105, from, 0.021, long, 0.0105, 0.003);
  for (let i = 0; i < 4; i++) pen.facet(pen.look.pale, [x - 0.0105, from + 0.016 + i * 0.019], [x + 0.0105, from + 0.008 + i * 0.019], [x + 0.0105, from + 0.0165 + i * 0.019], [x - 0.0105, from + 0.0245 + i * 0.019]);
}

// ── Towers. The ground is y = 0, one unit is the short side of the picture. ─────────

interface Hung {
  /** Pivot, relative to the middle of the bell chamber's floor */
  x: number;
  y: number;
  size: number;
  /** Rings by a rope from the room below */
  roped: boolean;
  nest?: boolean;
}
/** Sets of bells: x and y in units of the chamber's half width and height */
const PEALS: readonly { wide: number; bells: readonly Hung[] }[] = [
  { wide: 0.5, bells: [{ x: 0, y: 0.95, size: 0.82, roped: true }] },
  { wide: 0.54, bells: [{ x: -0.46, y: 0.93, size: 0.62, roped: true }, { x: 0.46, y: 0.97, size: 0.22, roped: false }, { x: 0.46, y: 0.62, size: 0.5, roped: true }] },
  { wide: 0.52, bells: [{ x: -0.64, y: 0.95, size: 0.27, roped: false }, { x: 0, y: 0.95, size: 0.3, roped: false }, { x: 0.64, y: 0.95, size: 0.27, roped: false }, { x: -0.42, y: 0.56, size: 0.46, roped: true }, { x: 0.42, y: 0.56, size: 0.46, roped: true }] },
  { wide: 0.56, bells: [{ x: -0.54, y: 0.42, size: 0.44, roped: false, nest: true }, { x: 0.36, y: 0.94, size: 0.72, roped: true }] },
  { wide: 0.6, bells: [{ x: -0.64, y: 0.93, size: 0.5, roped: true }, { x: 0.02, y: 0.8, size: 0.6, roped: true }, { x: 0.68, y: 0.93, size: 0.5, roped: true }] },
];
const CHAMBER = 0.35;
const ROOM = 0.31;
const PLINTH = 0.085;
const BEAM = 0.026;

interface Tower {
  peal: number;
  roof: number;
  stone: string;
  tiles: string;
  inside: string;
  wood: string;
  accent: string;
  rope: string;
  bellSize: number;
  swinging: number;
  bronzes: readonly string[];
  bands: readonly string[];
  crew: (i: number) => { pull: number; wear: Wear; mirror: boolean } | undefined;
  own: Rand;
  pigeon: string;
}

function drawTower(pen: Pen, tower: Tower) {
  const { look } = pen;
  const { stone, inside, wood, accent, rope, bellSize, swinging, own, tiles, pigeon } = tower;
  const { wide, bells } = PEALS[tower.peal];
  const half = wide / 2;
  const wall = 0.034;
  const room = -PLINTH;
  const loft = room - ROOM - BEAM;
  const eaves = loft - CHAMBER;
  const inner = half - wall;
  const [ladderRoll, vaneRoll, catRoll, windowRoll, benchRoll] = rolls(own, 5);
  const shadeStone = deep(look, stone, 0.22);

  // Walls, cut open
  pen.poly(stone, [[-half - 0.012, 0], [-half, room], [-half, eaves], [half, eaves], [half, room], [half + 0.012, 0]], 0.006);
  if (pen.pixel > 170) for (let i = 0; i < 17; i++) for (const side of [-1, 1]) {
    const y = room - i * 0.042;
    pen.line(shadeStone, 0.0032, [side * half * 0.998, y], [side * inner, y]);
    if (i % 2) pen.line(shadeStone, 0.0032, [side * (half - wall * 0.5), y], [side * (half - wall * 0.5), y - 0.042]);
  }
  pen.box(inside, -inner, loft - CHAMBER + 0.014, inner * 2, CHAMBER - 0.014, 0, 0.005);
  pen.box(light(look, inside, look.night ? 0.05 : 0.12), -inner, room - ROOM, inner * 2, ROOM, 0, 0.005);
  // Openings in the far wall let the sky in
  const glow = light(look, inside, look.night ? 0.13 : 0.3);
  for (const s of wide > 0.52 ? [-0.5, 0.5] : [0]) pen.form(glow, (c) => {
    const w = wide > 0.52 ? 0.075 : 0.11;
    c.moveTo(s * inner - w, loft - 0.02);
    c.lineTo(s * inner - w, loft - CHAMBER * 0.62);
    c.arc(s * inner, loft - CHAMBER * 0.62, w, Math.PI, TAU);
    c.lineTo(s * inner + w, loft - 0.02);
    c.closePath();
  }, 0);
  const window = (windowRoll < 0.5 ? -1 : 1) * inner * 0.3;
  pen.box(stone, window - 0.036, room - ROOM * 0.86, 0.072, 0.1, [0.036, 0.036, 0, 0], 0.004);
  pen.box(near(look, 48, look.night ? 0.8 : 0.9), window - 0.025, room - ROOM * 0.86 + 0.011, 0.05, 0.08, [0.025, 0.025, 0, 0], 0.004);
  pen.line(stone, 0.006, [window, room - ROOM * 0.85], [window, room - ROOM * 0.86 + 0.09]);

  // Ladder through a hatch in the floor
  const lx = (ladderRoll < 0.5 ? -1 : 1) * (inner - 0.038);
  const ladder = light(look, wood, 0.3);
  for (const s of [-0.017, 0.017]) pen.line(ladder, 0.007, [lx + s, room], [lx + s * 0.9, loft - 0.055]);
  for (let i = 0; i < 12; i++) pen.line(ladder, 0.0055, [lx - 0.017, room - 0.018 - i * 0.031], [lx + 0.017, room - 0.018 - i * 0.031]);

  // The frame that carries the bells
  const timber = (a: Dot, b: Dot, w = 0.02) => {
    pen.line(deep(look, wood, 0.7), w + 0.007, a, b);
    pen.line(wood, w, a, b);
  };
  const levels = [...new Set(bells.map((bell) => bell.y))];
  for (const x of [-0.94, 0.94]) timber([x * inner, loft - 0.008], [x * inner, eaves + 0.03]);
  for (const y of levels) {
    timber([-inner * 0.96, loft - y * CHAMBER], [inner * 0.96, loft - y * CHAMBER], 0.016);
    for (const s of [-1, 1]) timber([s * inner * 0.94, loft - y * CHAMBER + 0.07], [s * (inner * 0.94 - 0.06), loft - y * CHAMBER], 0.011);
  }

  // Ropes first, then wheels, then bells
  const roped = bells.filter((bell) => bell.roped);
  const hung = bells.map((bell, i) => {
    const [amount, phase, crackRoll, bandRoll, leafRoll, bronzeRoll] = rolls(own, 6);
    const cracked = !bell.nest && crackRoll < 0.2;
    const moving = !bell.nest && !cracked && (bell.roped || amount < swinging);
    const swing = moving ? (i % 2 ? -1 : 1) * (0.25 + phase * 0.75) * swinging * (bell.size > 0.6 ? 0.62 : 0.95) : 0;
    const size = Math.min(bell.size * bellSize * CHAMBER, inner * 1.55, CHAMBER * bell.y * 0.92);
    return { ...bell, size, swing, moving, cracked, px: bell.x * inner * (1 - size * 0.22), py: loft - bell.y * CHAMBER, bandRoll, leafRoll, bronzeRoll };
  });
  const spread = inner * 2 * (roped.length > 1 ? 0.66 : 0);
  const spots = roped.map((_, i) => (roped.length > 1 ? (i / (roped.length - 1) - 0.5) * spread : 0) - Math.sign(lx) * 0.02);
  if (roped.length === 1) spots.push(spots[0] + 0.1, spots[0] - 0.1);
  const pulleys = roped.length === 1 ? [spots[1], spots[2]] : spots;
  const ringing = hung.filter((bell) => bell.roped);
  for (const [i, x] of pulleys.entries()) {
    const bell = ringing[Math.min(i, ringing.length - 1)];
    const rim = bell.size * 0.6;
    const side = pulleys.length === 2 && ringing.length === 1 ? (i ? -1 : 1) : Math.sign(x - bell.px) || 1;
    pen.line(rope, 0.0065, [bell.px + side * rim, bell.py], [x, loft + BEAM * 0.5]);
  }
  pen.clip((c) => c.rect(-inner, eaves, inner * 2, CHAMBER), () => {
    for (const bell of hung) if (bell.size > 0.1) pen.at(bell.px, bell.py, bell.size, (wheel) => drawWheel(wheel, light(look, wood, 0.18), 0.6), bell.swing, false, 0.022);
  });
  for (const bell of hung) {
    const tone = pick(tower.bronzes, bell.bronzeRoll);
    const skin: BellLook = { bronze: tone, band: distinct(tone, [pick(tower.bands, bell.bandRoll), ...tower.bands, look.pale], 80), cracked: bell.cracked, leaves: Math.floor(bell.leafRoll * 3) };
    const rim = Math.max(0.018, 0.0032 / bell.size);
    if (bell.nest) {
      // This one was left standing on its head, and somebody moved in
      pen.at(bell.px, bell.py + bell.size * 0.16, bell.size, (still) => {
        still.at(0, 0.08, 1, (turned) => drawBell(turned, skin, 0), Math.PI);
        const straw = near(look, 42, 0.72);
        for (let k = 0; k < 13; k++) still.line(k % 2 ? straw : deep(look, straw, 0.3), 0.034, [-0.5 + k * 0.066, -0.84 - (k % 3) * 0.035], [-0.3 + k * 0.066, -0.98 + ((k * 2) % 3) * 0.05]);
        still.at(0.05, -1.13, 0.5, (bird) => drawPigeon(bird, pigeon, false), 0, false, 0.05);
        still.ball(look.pale, -0.32, -1.0, 0.07, 0.09, 0.2);
        still.ball(look.pale, -0.2, -0.99, 0.065, 0.085, -0.2);
      }, 0, false, rim);
    } else {
      pen.at(bell.px, bell.py, bell.size, (one) => {
        drawBell(one, skin, bell.moving ? -bell.swing * 0.9 : 0);
        drawStock(one, wood, lerpColor(look.pale, look.ink, 0.3));
      }, bell.swing, false, rim);
      if (bell.moving && Math.abs(bell.swing) > 0.12) {
        // Sound from the mouth of the bell
        const way = -Math.sign(bell.swing);
        const [mx, my] = [bell.px + Math.sin(-bell.swing) * bell.size, bell.py + Math.cos(bell.swing) * bell.size];
        for (const k of [0, 1, 2]) {
          const r = bell.size * (0.62 + k * 0.13);
          const middle = way > 0 ? 0.35 : Math.PI - 0.35;
          pen.arc(near(look, 48, 0.86), 0.0055, mx - way * bell.size * 0.1, my - bell.size * 0.05, r, middle - 0.3 - k * 0.06, middle + 0.3 + k * 0.06);
        }
      }
    }
  }
  pen.box(wood, -half + 0.008, loft, wide - 0.016, BEAM, 0.003, 0.004);
  for (const x of pulleys) pen.ball(deep(look, wood, 0.55), x, loft + BEAM * 0.5, 0.011, undefined, 0, 0.002);

  // The ringing room: a lamp, a bench with a cat, a spare coil on its hook
  const lamp = -Math.sign(lx) * inner * 0.8;
  pen.line(look.ink, 0.004, [lamp, room - ROOM], [lamp, room - ROOM + 0.05]);
  pen.disc(withAlpha(near(look, 48, 0.9), 0.16), lamp, room - ROOM + 0.07, 0.062);
  pen.box(near(look, 48, 0.9), lamp - 0.014, room - ROOM + 0.052, 0.028, 0.036, 0.007, 0.0035);
  pen.box(look.ink, lamp - 0.017, room - ROOM + 0.046, 0.034, 0.009, 0.003, 0);
  const bench = -Math.sign(lx) * inner * 0.72;
  pen.box(wood, bench - 0.05, room - 0.045, 0.1, 0.012, 0.003, 0.003);
  for (const s of [-1, 1]) pen.box(wood, bench + s * 0.038 - 0.005, room - 0.034, 0.01, 0.034, 0, 0.003);
  if (benchRoll < 0.55) pen.at(bench, room - 0.045, 0.075, (cat) => {
    const fur = distinct(inside, benchRoll < 0.28 ? [look.pale] : [near(look, 24, 0.66)], 60);
    cat.limb(fur, [[-0.3, -0.12], [-0.62, 0.02], [-0.58, 0.34]], [0.07, 0.06, 0.04], 0.05);
    cat.ball(fur, 0, -0.24, 0.42, 0.25, 0, 0.05);
    cat.poly(fur, [[0.2, -0.5], [0.22, -0.82], [0.4, -0.66]], 0.05);
    cat.poly(fur, [[0.62, -0.5], [0.62, -0.82], [0.44, -0.66]], 0.05);
    cat.ball(fur, 0.42, -0.48, 0.23, 0.2, 0, 0.05);
    for (const s of [-1, 1]) cat.arc(look.ink, 0.035, 0.42 + s * 0.09, -0.5, 0.05, 0.2, Math.PI - 0.2);
  }, 0, benchRoll * 9 % 1 < 0.5);
  else {
    pen.box(accent, bench - 0.03, room - 0.069, 0.02, 0.024, 0.003, 0.003);
    pen.box(look.pale, bench + 0.004, room - 0.057, 0.034, 0.012, 0.003, 0.003);
  }
  for (const [a, b] of [[0.021, 0.028], [0.014, 0.019]]) pen.stroke(deep(look, rope, 0.12), 0.0065, (c) => c.ellipse(-window * 1.15, room - ROOM + 0.085, a, b, 0, 0, TAU));

  for (const [i, x] of pulleys.entries()) {
    const who = tower.crew(i);
    const small = 0.25;
    if (!who) {
      drawRope(pen, x, loft + BEAM, room - 0.13, room, rope, accent);
      continue;
    }
    const pull = PULLS[who.pull];
    const lift = pull.lift * (pull.tangled ? 1 : 0.62) * small;
    const hand = pull.tangled ? room - lift + 0.06 * small : room - lift + pull.grip * small;
    drawRope(pen, x, loft + BEAM, hand, room, rope, accent);
    pen.disc(withAlpha(look.ink, 0.3), x - (who.mirror ? -1 : 1) * 0.03, room - 0.002, 0.05, 0.006);
    const side = who.mirror ? 1 : -1;
    pen.at(x + (pull.turn ? -1 : 1) * side * ROPE * small, room - lift, small, (body) => {
      if (pull.tangled) body.at(0, 0, 1, (turned) => drawPerson(turned, { ...who.wear, skirt: false }, pull), Math.PI);
      else drawPerson(body, who.wear, pull);
      if (pull.tangled) body.stroke(rope, 0.034, (c) => c.ellipse(-0.16, 0.08, 0.06, 0.04, 0, 0, TAU));
    }, 0, who.mirror, 0.018);
  }

  // Plinth with the door
  pen.poly(shadeStone, [[-half - 0.026, 0], [-half - 0.014, room], [half + 0.014, room], [half + 0.026, 0]], 0.005);
  pen.box(stone, -half - 0.02, room - 0.004, wide + 0.04, 0.02, 0.004, 0.004);
  const dx = -Math.sign(lx) * half * 0.36;
  pen.box(accent, dx - 0.03, -0.062, 0.06, 0.062, [0.03, 0.03, 0, 0], 0.004);
  pen.disc(look.ink, dx + 0.015, -0.026, 0.0045);
  if (pen.pixel > 170) for (let i = 0; i < 5; i++) {
    const x = -half + 0.04 + i * (wide - 0.08) / 4;
    if (Math.abs(x - dx) > 0.055) pen.line(deep(look, stone, 0.45), 0.0035, [x - 0.02, -0.03 - (i % 2) * 0.018], [x + 0.02, -0.03 - (i % 2) * 0.018]);
  }
  drawRoof(pen, tower.roof, half, eaves, tiles, stone, accent, vaneRoll);
  if (catRoll < 0.7) pen.at((catRoll - 0.35) * wide, eaves - 0.028, 0.034, (bird) => drawPigeon(bird, pigeon, false), 0, catRoll < 0.35, 0.06);
}

function drawRoof(pen: Pen, kind: number, half: number, eaves: number, tiles: string, stone: string, accent: string, vane: number) {
  const { look } = pen;
  const over = half + 0.028;
  const rows = (path: (c: Ctx) => void, high: number, bend: number) => pen.clip(path, () => {
    const tone = deep(look, tiles, 0.3);
    const [step, w] = [0.032, 0.042];
    if (step * pen.pixel < 6) return;
    for (let y = 0, r = 0; y < high; y += step, r++) for (let x = -over - (r % 2) * w * 0.5; x < over + w; x += w) pen.stroke(tone, 0.004, (c) => c.arc(x, eaves - y - step * 0.6 + bend * Math.abs(x / over), w / 2, 0.15, Math.PI - 0.15));
  });
  let tip = eaves - 0.2;
  if (kind === 1) {
    // Battlements
    tip = eaves - 0.02;
    pen.box(stone, -half - 0.02, eaves - 0.03, half * 2 + 0.04, 0.044, 0.004, 0.005);
    const teeth = 6;
    for (let i = 0; i < teeth; i++) pen.box(stone, mix(-half - 0.02, half + 0.02 - 0.044, i / (teeth - 1)), eaves - 0.066, 0.044, 0.04, 0.003, 0.005);
    const flag = distinct(tiles, [accent, look.pale], 90);
    pen.line(look.ink, 0.006, [0, eaves - 0.03], [0, eaves - 0.2]);
    pen.form(tiles, (c) => {
      c.moveTo(0.003, eaves - 0.197);
      c.bezierCurveTo(0.05, eaves - 0.225, 0.08, eaves - 0.17, 0.135, eaves - 0.196);
      c.lineTo(0.11, eaves - 0.162);
      c.lineTo(0.135, eaves - 0.13);
      c.bezierCurveTo(0.08, eaves - 0.105, 0.05, eaves - 0.16, 0.003, eaves - 0.128);
      c.closePath();
    }, 0.004);
    for (const x of [0.02, 0.055]) pen.facet(flag, [x, eaves - 0.201 + x * 0.12], [x + 0.016, eaves - 0.199 + x * 0.12], [x + 0.032, eaves - 0.13], [x + 0.016, eaves - 0.131]);
    return;
  }
  if (kind === 2) {
    // Stepped gable
    tip = eaves - 0.185;
    const steps = 5;
    const outline: Dot[] = [];
    for (let i = 0; i < steps; i++) {
      const [x, y] = [mix(half + 0.01, 0.05, i / (steps - 1)), eaves - i * 0.037];
      outline.push([x, y], [x, y - 0.037]);
    }
    pen.poly(stone, [...outline, ...outline.map(([x, y]): Dot => [-x, y]).reverse()], 0.006);
    pen.ball(deep(look, stone, 0.6), 0, eaves - 0.09, 0.032, undefined, 0, 0.004);
    for (const x of [-0.011, 0.011]) pen.line(stone, 0.005, [x, eaves - 0.119], [x, eaves - 0.061]);
    for (let i = 0; i < steps; i++) for (const s of [-1, 1]) {
      const x = mix(half + 0.01, 0.05, i / (steps - 1));
      pen.box(tiles, s * x - 0.02, eaves - (i + 1) * 0.037 - 0.008, 0.04, 0.011, 0.003, 0.003);
    }
  } else {
    // Steep, bell-cast or low tiled roofs
    const high = [0.235, 0, 0, 0.17, 0.2][kind];
    tip = eaves - high;
    const path = (c: Ctx) => {
      c.moveTo(-over, eaves + 0.006);
      if (kind === 0) {
        c.quadraticCurveTo(-half * 0.55, eaves - 0.05, 0, tip);
        c.quadraticCurveTo(half * 0.55, eaves - 0.05, over, eaves + 0.006);
      } else if (kind === 3) {
        c.lineTo(-half * 0.42, tip);
        c.lineTo(half * 0.42, tip);
        c.lineTo(over, eaves + 0.006);
      } else {
        c.bezierCurveTo(-half * 0.9, eaves - 0.09, -half * 0.5, eaves - 0.06, -half * 0.44, tip + 0.03);
        c.lineTo(half * 0.44, tip + 0.03);
        c.bezierCurveTo(half * 0.5, eaves - 0.06, half * 0.9, eaves - 0.09, over, eaves + 0.006);
      }
      c.closePath();
    };
    pen.form(tiles, path, 0.006);
    rows(path, high, 0);
    if (kind === 4) {
      pen.box(stone, -half * 0.44, tip - 0.005, half * 0.88, 0.036, 0.003, 0.004);
      pen.poly(tiles, [[-half * 0.52, tip], [0, tip - 0.06], [half * 0.52, tip]], 0.005);
      tip -= 0.055;
    }
    pen.box(stone, -over, eaves - 0.004, over * 2, 0.018, 0.006, 0.004);
  }
  // Weather vane
  const metal = look.night ? look.pale : look.ink;
  pen.line(metal, 0.006, [0, tip], [0, tip - 0.05]);
  // The animal stands on the arrow, so the vane does not read as a cross
  pen.line(metal, 0.006, [-0.042, tip - 0.05], [0.042, tip - 0.05]);
  pen.facet(metal, [0.04, tip - 0.062], [0.066, tip - 0.05], [0.04, tip - 0.038]);
  pen.facet(metal, [-0.034, tip - 0.05], [-0.056, tip - 0.062], [-0.056, tip - 0.038]);
  pen.at(0, tip - 0.067, 0.05, (sign) => {
    if (vane < 0.5) {
      // Rooster
      sign.form(accent, (c) => {
        c.moveTo(-0.55, -0.42);
        c.quadraticCurveTo(-0.2, 0.0, 0.12, -0.12);
        c.quadraticCurveTo(0.2, -0.5, 0.42, -0.52);
        c.lineTo(0.64, -0.38);
        c.lineTo(0.46, -0.3);
        c.quadraticCurveTo(0.44, 0.3, 0, 0.3);
        c.quadraticCurveTo(-0.5, 0.26, -0.55, -0.42);
      }, 0.07);
      sign.disc(metal, 0.36, -0.58, 0.09);
    } else {
      // Fish
      sign.form(accent, (c) => {
        c.moveTo(0.6, 0);
        c.quadraticCurveTo(0.1, -0.5, -0.4, -0.02);
        c.lineTo(-0.72, -0.28);
        c.lineTo(-0.66, 0.26);
        c.lineTo(-0.4, 0.02);
        c.quadraticCurveTo(0.1, 0.46, 0.6, 0);
      }, 0.07);
      sign.disc(metal, 0.34, -0.06, 0.06);
    }
  }, 0, vane * 4 % 1 < 0.5);
}

// scheme-mode: semantic — bg for the sky, foregrounds for bronze, tiles, hills and clothes
export const bellTowerRingers: PatternGenerator = {
  name: 'bell-tower-ringers',
  displayName: 'Bell Tower Ringers',
  description:
    'Bell towers with their walls cut away: great bronze bells swing on wooden wheels, small ones hang in rows, one is cracked and one holds a nest, while ringers pull, climb and fly up on their ropes. Pigeons, ladders, roofs.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const bellSize = getParam(options, paramDefs, 'bellSize');
    const swinging = getParam(options, paramDefs, 'swinging');
    const ringers = getParam(options, paramDefs, 'ringers');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = Math.min(width, height) / granularity;
    const [slideX, slideY, firstPeal, firstRoof, firstHill, firstPull] = rolls(forkRand(rand), 6);
    const towerAt = forkPlaces(rand);
    const crewAt = forkPlaces(rand);
    const skyAt = forkPlaces(rand);
    const wrap = (value: number, count: number) => ((value % count) + count) % count;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.005);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [0.69, 0.93];
    const [offX, offY] = [(slideX - 0.5) * across, 0.465 + (slideY - 0.5) * 0.04];
    const colors = look.single ? [look.brights[0], ink, look.brights[1]] : look.brights;
    const reach = halfX + 0.1;

    const sky = look.single ? bg : lerpColor(bg, nearestHue(colors, 205), look.night ? 0.16 : 0.24);
    pen.flat(sky, -reach, -halfY - 0.1, reach * 2, halfY * 2 + 0.2);
    const bronze = near(look, 38, look.night ? 0.66 : 0.6);
    const patina = near(look, 165, look.night ? 0.62 : 0.56);
    const bronzes = look.single ? [toned(look, look.brights[0], 0.66), toned(look, look.brights[0], 0.8)] : [bronze, bronze, near(look, 22, 0.56), patina];
    const wood = look.single ? toned(look, look.brights[0], 0.42) : near(look, 26, look.night ? 0.42 : 0.4);
    const rope = near(look, 42, 0.86);

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY + 1.1 - offY) / down); row++) {
      const ground = offY + row * down;
      if (ground - 1.1 > halfY || ground < -halfY - 0.3 - down) continue;
      const hue = colors[wrap(row + Math.floor(firstHill * 7), colors.length)];
      const hill = look.single ? lerpColor(bg, look.night ? pale : ink, 0.1 + wrap(row, 2) * 0.07) : look.night ? toned(look, lerpColor(bg, hue, 0.32), 0.24) : lerpColor(bg, hue, 0.36 + wrap(row, 2) * 0.05);
      const crest = (x: number) => Math.sin(x * 2.6 + row * 2.3) * 0.022 + Math.sin(x * 6.1 + row) * 0.006;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];

      // Clouds and birds beside the roofs
      const cloud = light(look, row === 0 ? sky : lerpColor(sky, hill, 0.4), look.night ? 0.12 : 0.6);
      for (let col = from; col <= to; col++) {
        const [there, dy, size, bird, by, turn] = rolls(skyAt(row, col), 6);
        const x = shift + (col + 0.5) * across;
        if (there < 0.75) for (const [dx, up, r] of [[-0.075, 0, 0.032], [-0.025, -0.022, 0.045], [0.035, -0.012, 0.038], [0.085, 0.004, 0.026]]) {
          pen.disc(cloud, x + dx * (0.8 + size * 0.5), ground - 0.86 + dy * 0.24 + up, r * (0.8 + size * 0.5));
        }
        for (const k of [0, 1]) if (bird > 0.3 * (k + 1)) pen.at(x + (turn - 0.5) * 0.07 + k * 0.05, ground - 0.54 - by * 0.2 - k * 0.09, 0.042, (pigeon) => drawPigeon(pigeon, k ? pale : lerpColor(pale, ink, 0.35), true), (turn - 0.5) * 0.5, turn < 0.5, 0.06);
      }

      const steps = Math.ceil(reach / 0.05);
      pen.form(hill, (c) => {
        c.moveTo(-reach, ground + down);
        for (let i = -steps; i <= steps; i++) c.lineTo(i * 0.05, ground - 0.075 + crest(i * 0.05));
        c.lineTo(reach, ground + down);
        c.closePath();
      }, 0);
      for (const dy of [0.06, 0.12]) pen.stroke(lerpColor(hill, look.night ? pale : ink, 0.12), 0.005, (c) => {
        for (let i = -steps; i <= steps; i++) c.lineTo(i * 0.05, ground + dy + crest(i * 0.05));
      });

      // Houses and trees between the towers
      for (let col = from; col <= to; col++) for (const k of [0, 1]) {
        const [sort, dx, size, wallRoll, roofRoll] = rolls(skyAt(row, col, k + 1), 5);
        const x = shift + (col + 0.42 + k * 0.17 + (dx - 0.5) * 0.05) * across;
        const y = ground + crest(x) - 0.028 + k * 0.012;
        if (sort < 0.36) pen.at(x, y, 0.13 + size * 0.05, (tree) => {
          const green = toned(look, near(look, 130, 0.5), look.night ? 0.44 : 0.5);
          tree.line(wood, 0.1, [0, 0], [0, -0.6]);
          tree.ball(green, 0, -0.78, 0.36, 0.48, 0, 0.035);
          for (const [a, b] of [[-0.12, -0.95], [0.12, -0.75], [-0.05, -0.56]]) tree.arc(deep(look, green, 0.3), 0.035, a, b, 0.09, 0.2, 2.6);
        });
        else pen.at(x, y, 0.15 + size * 0.04, (house) => {
          const wall = light(look, distinct(hill, [pick(colors, wallRoll), ...colors], 60), 0.55);
          const roof = distinct(hill, [pick(colors, roofRoll), ...colors, ink], 80);
          house.box(wall, -0.36, -0.52, 0.72, 0.55, 0, 0.03);
          house.poly(roof, [[-0.48, -0.5], [-0.05, -0.96], [0.05, -0.96], [0.48, -0.5]], 0.03);
          house.box(near(look, 48, 0.85), -0.24, -0.4, 0.17, 0.19, 0.02, 0.025);
          house.box(deep(look, roof, 0.25), 0.05, -0.36, 0.2, 0.39, [0.1, 0.1, 0, 0], 0.025);
        });
      }

      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        if (Math.abs(x) > halfX + 0.36) continue;
        const own = towerAt(row, col);
        const [stoneRoll, tileRoll, insideRoll, accentRoll] = rolls(own, 4);
        const inner = forkRand(own);
        const serial = col + row * 2;
        const stone = look.single ? lerpColor(pale, ink, 0.12) : lerpColor(lerpColor(pale, ink, look.night ? 0.24 : 0.1), pick(colors, stoneRoll), 0.14);
        const tiles = distinct(row === 0 ? sky : hill, [pick(colors, tileRoll), ...colors, ink], 100);
        const inside = look.single ? lerpColor(ink, pale, look.night ? 0.02 : 0.08) : toned(look, pick(colors, insideRoll), look.night ? 0.17 : 0.16);
        const accent = distinct(inside, [pick(withoutColor(colors, tiles), accentRoll), ...colors, pale], 110);
        const ropes = PEALS[wrap(serial * 2 + Math.floor(firstPeal * 5), 5)];
        pen.at(x, ground + crest(x) + 0.012, 1, (tower) => drawTower(tower, {
          peal: PEALS.indexOf(ropes),
          roof: wrap(serial + Math.floor(firstRoof * 5), 5),
          stone,
          tiles,
          inside,
          wood: distinct(inside, [wood, light(look, wood, 0.3)], 40),
          accent,
          rope,
          bellSize,
          swinging,
          bronzes,
          bands: look.single ? [pale, ink] : colors,
          own: inner,
          pigeon: lerpColor(pale, ink, 0.24),
          crew: (i) => {
            const [topRoll, lowRoll, skinRoll, hairRoll, style, skirtRoll, mirror] = rolls(crewAt(row, col, i), 7);
            if (wrap(serial * 3 + i * 2 + Math.floor(firstPull * 7), 7) / 7 > ringers) return undefined;
            const room = light(look, inside, look.night ? 0.05 : 0.12);
            const skin = distinct(room, [pick(look.skins, skinRoll), ...look.skins], 60);
            const clear = (list: string[], least: number) => (list.some((color) => contrastRatio(color, room) > least) ? list.filter((color) => contrastRatio(color, room) > least) : list);
            const top = distinct(skin, clear([pick(colors, topRoll), ...colors, ink], 1.7), 80);
            const low = distinct(top, clear([pick(colors, lowRoll), ...colors, pale], 1.5), 70);
            return {
              pull: wrap(serial * 3 + i * 2 + Math.floor(firstPull * PULLS.length), PULLS.length),
              mirror: mirror < 0.5,
              wear: { skin, hair: distinct(room, [pick(look.hairs, hairRoll), ...look.hairs.slice(3), light(look, look.hairs[1] ?? ink, 0.3)], 45), top, low, trim: distinct(top, [pale, rope], 70), shoe: distinct(room, [accent, pale], 80), skirt: skirtRoll < 0.35, style: Math.floor(style * 8) },
            };
          },
        }));
      }
    }
    ctx.restore();
  },
};
