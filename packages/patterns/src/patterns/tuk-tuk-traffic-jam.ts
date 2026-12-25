import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'vehicleSize', label: 'Vehicle Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crowding', label: 'Crowding', min: 0.4, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'cargo', label: 'Cargo', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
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
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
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
  return candidates.find((color) => distance(color) >= far) ?? (candidates.length ? contrastingColor(base, candidates) : base);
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

// ── A small stage: the street seen from a slant. One unit is the length of a three-wheeler. ─────────

/** Forwards, to the right of the driver, upwards */
type Space = readonly [number, number, number];
/** How far one unit on the street and one unit of height reach on the picture */
const [GROUND, RISE] = [0.74, 0.7];

interface Strip {
  /** The corners of the profile between which this sheet runs, over roof or bonnet */
  from: number;
  to: number;
  color: string;
  /** Ornament on the longest of its edges: x runs across the vehicle, y along the edge */
  draw?: (pen: Pen, long: number) => void;
}

class Stage {
  readonly cos: number;
  readonly sin: number;
  constructor(readonly pen: Pen, turn: number) {
    this.cos = Math.cos(turn);
    this.sin = Math.sin(turn);
  }
  flat([f, s, z]: Space): Dot {
    return [f * this.cos - s * this.sin, (f * this.sin + s * this.cos) * GROUND - z * RISE];
  }
  /** Above zero when a sheet with this normal looks at us */
  facing([f, s, z]: Space) {
    return (f * this.sin + s * this.cos) * RISE + z * GROUND;
  }
  /** The light comes from the upper left. */
  dark([f, s, z]: Space) {
    const glow = (f * this.cos - s * this.sin) * -0.5 + (f * this.sin + s * this.cos) * 0.22 + z * 0.84;
    return Math.max(0, Math.min(0.34, 0.26 - glow * 0.4));
  }
  /** Draws on a flat sheet in space. */
  plane(origin: Space, a: Space, b: Space, draw: (pen: Pen) => void) {
    const { ctx, look, pixel, rim } = this.pen;
    const zero = this.flat([0, 0, 0]);
    const vector = (v: Space): Dot => {
      const [x, y] = this.flat(v);
      return [x - zero[0], y - zero[1]];
    };
    ctx.save();
    ctx.transform(...vector(a), ...vector(b), ...this.flat(origin));
    draw(new Pen(ctx, look, pixel, rim));
    ctx.restore();
  }
  /** A body with one outline (forwards, up) that goes over the back, the roof and the front */
  prism(profile: readonly Dot[], half: number, color: string, strips: readonly Strip[], side?: (pen: Pen) => void) {
    const { pen } = this;
    const { look } = pen;
    const normal = (i: number): Space => {
      const [a, b] = [profile[i], profile[i + 1]];
      const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return [-(b[1] - a[1]) / long, 0, (b[0] - a[0]) / long];
    };
    // From behind, bonnet and windscreen lie behind the roof.
    for (const strip of this.sin < 0 ? [...strips].reverse() : strips) {
      const seen = Array.from({ length: strip.to - strip.from }, (_, k) => strip.from + k).filter((i) => this.facing(normal(i)) > 0.01);
      if (!seen.length) continue;
      const corners = [...seen, seen[seen.length - 1] + 1].map((i) => profile[i]);
      const main = seen.reduce((best, i) => (Math.hypot(profile[i + 1][0] - profile[i][0], profile[i + 1][1] - profile[i][1]) > Math.hypot(profile[best + 1][0] - profile[best][0], profile[best + 1][1] - profile[best][1]) ? i : best), seen[0]);
      const dark = this.dark(normal(main));
      const outline = [...corners.map(([f, z]) => this.flat([f, -half, z])), ...corners.reverse().map(([f, z]) => this.flat([f, half, z]))];
      pen.poly(deep(look, strip.color, dark), outline);
      if (strip.draw) {
        const [a, b] = [profile[main], profile[main + 1]];
        const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
        this.plane([a[0], 0, a[1]], [0, 1, 0], [(b[0] - a[0]) / long, 0, (b[1] - a[1]) / long], (sheet) => strip.draw?.(sheet, long));
        if (dark > 0.05) pen.poly(withAlpha(look.ink, dark * 0.7), outline, 0);
      }
    }
    for (const which of [-1, 1]) {
      if (this.facing([0, which, 0]) <= 0.01) continue;
      const outline = profile.map(([f, z]) => this.flat([f, which * half, z]));
      pen.poly(color, outline);
      if (side) this.plane([0, which * half, 0], [1, 0, 0], [0, 0, -1], side);
      const dark = this.dark([0, which, 0]);
      if (dark > 0.02) pen.poly(withAlpha(look.ink, dark * 0.8), outline, 0);
    }
  }
  box(from: Space, to: Space, color: string, top = color) {
    const half = (to[1] - from[1]) / 2;
    const middle = (to[1] + from[1]) / 2;
    this.pen.at(...this.shift([0, middle, 0]), 1, (pen) => {
      const stage = Object.assign(Object.create(Stage.prototype) as Stage, this, { pen });
      stage.prism([[from[0], from[2]], [from[0], to[2]], [to[0], to[2]], [to[0], from[2]]], half, color, [{ from: 0, to: 1, color }, { from: 1, to: 2, color: top }, { from: 2, to: 3, color }]);
    });
  }
  private shift(by: Space): Dot {
    const [x, y] = this.flat(by);
    return [x, y];
  }
  /** A wheel that stands in the direction of the drive */
  wheel(f: number, s: number, r: number, hub: string) {
    const { look } = this.pen;
    this.plane([f, s, r], [1, 0, 0], [0, 0, 1], (pen) => {
      pen.ball(lerpColor(look.ink, look.pale, 0.08), 0, 0, r);
      pen.ball(hub, 0, 0, r * 0.52, undefined, 0, 0.008);
      pen.disc(look.ink, 0, 0, r * 0.16);
    });
  }
}

/** Wheels that show below a body when it comes towards us or drives away */
const drawTyres = (stage: Stage, spots: readonly Dot[], r: number) => {
  if (Math.abs(stage.cos) > 0.75) return;
  const tyre = lerpColor(stage.pen.look.ink, stage.pen.look.pale, 0.08);
  for (const [f, s] of [...spots].sort((p, q) => p[0] * stage.sin + p[1] * stage.cos - (q[0] * stage.sin + q[1] * stage.cos))) stage.box([f - r * 0.8, s - 0.036, 0], [f + r * 0.8, s + 0.036, r * 1.5], tyre);
};
/** One wheel in the middle, as on a scooter */
const drawWheel = (stage: Stage, f: number, r: number) => {
  if (Math.abs(stage.cos) < 0.4) drawTyres(stage, [[f, 0]], r);
  else stage.wheel(f, 0, r, stage.pen.look.pale);
};

interface Folk {
  skin: string;
  hair: string;
  top: string;
  low: string;
}

/** A head of radius r, seen from the front, the side or behind. `toward` is 1 when it looks at us. */
function drawFace(pen: Pen, x: number, y: number, r: number, { skin, hair }: Folk, toward: number, across: number, hat?: string) {
  const { look } = pen;
  pen.at(x, y, r, (head) => {
    if (toward < -0.3) head.ball(hair, 0, 0, 1, 1.06);
    else {
      head.ball(skin, 0, 0, 0.96, 1.08);
      const way = Math.abs(across) < 0.4 ? 0 : Math.sign(across);
      head.form(hair, (c) => {
        c.moveTo(-1 + (way > 0 ? -0.04 : 0), way > 0 ? 0.55 : 0.05);
        c.bezierCurveTo(-1.25, -1.5, 1.25, -1.5, 1, way < 0 ? 0.55 : 0.05);
        c.quadraticCurveTo(way < 0 ? 0.55 : 0.6, -0.45, way * 0.4, -0.5);
        c.quadraticCurveTo(way > 0 ? -0.5 : -0.6, -0.45, -1, way > 0 ? 0.55 : 0.05);
        c.closePath();
      });
      if (r * pen.pixel > 7) {
        for (const side of [-1, 1]) if (side * way >= 0 || !way) head.disc(look.ink, way * 0.35 + side * 0.33, 0.12, 0.13, 0.16);
        head.arc(look.ink, 0.12, way * 0.4, 0.42, 0.26, 0.2, Math.PI - 0.2);
      }
    }
    if (hat) {
      head.form(hat, (c) => {
        c.moveTo(-1.12, -0.18);
        c.bezierCurveTo(-1.2, -1.6, 1.2, -1.6, 1.12, -0.18);
        c.quadraticCurveTo(0, -0.62, -1.12, -0.18);
      });
    }
  }, 0, false, 0.2);
}

/** Somebody who sits on a vehicle at `seat`, with hands and feet somewhere on it */
function drawRider(stage: Stage, seat: Space, folk: Folk, tall: number, hands?: readonly Space[], feet?: readonly Space[], hat?: string) {
  const { pen, sin, cos } = stage;
  const [f, s, z] = seat;
  const at = (df: number, ds: number, dz: number) => stage.flat([f + df, s + ds, z + dz * tall]);
  feet?.forEach((foot) => {
    const side = Math.sign(foot[1] - s) || 1;
    const knee = stage.flat([mix(f, foot[0], 0.85), s + side * 0.1 * tall, mix(foot[2], z, 0.85)]);
    pen.limb(folk.low, [at(0, side * 0.03, 0.02), knee, stage.flat(foot)], [0.04 * tall, 0.034 * tall, 0.026 * tall]);
    pen.ball(pen.look.ink, ...stage.flat(foot), 0.036 * tall, 0.024 * tall, 0, 0);
  });
  const arm = (hand: Space) => {
    const side = Math.sign(hand[1] - s) || 1;
    pen.limb(folk.top, [at(0, side * 0.06 * tall, 0.22), stage.flat([mix(f, hand[0], 0.5), s + side * 0.1 * tall, mix(z + 0.2 * tall, hand[2], 0.55)]), stage.flat(hand)], [0.032 * tall, 0.027 * tall, 0.02 * tall]);
    pen.ball(folk.skin, ...stage.flat(hand), 0.021 * tall, undefined, 0, 0.008);
  };
  // Arms that reach away from us go behind the back.
  if (hands && sin < 0) hands.forEach(arm);
  pen.limb(folk.top, [at(-0.01, 0, 0.02), at(0.0, 0, 0.14), at(0.015, 0, 0.25)], [0.074 * tall, 0.072 * tall, 0.056 * tall]);
  if (hands && sin >= 0) hands.forEach(arm);
  const [x, y] = at(0.03, 0, 0.385);
  drawFace(pen, x, y, 0.064 * tall, folk, sin, cos, hat);
}

// ── The traffic ─────────

interface Trim {
  body: string;
  second: string;
  third: string;
  glass: string;
  seat: string;
  own: Rand;
  cargo: number;
  folk: () => Folk;
}

const petals = (pen: Pen, x: number, y: number, r: number, color: string, heart: string, n = 8) => {
  for (let i = 0; i < n; i++) pen.disc(color, x + Math.cos((i / n) * TAU) * r * 0.62, y + Math.sin((i / n) * TAU) * r * 0.62, r * 0.34);
  pen.disc(heart, x, y, r * 0.4);
};
/** Bands of ornament on doors and walls; x from `left` to `right`, `top` is the upper edge */
function drawBand(pen: Pen, kind: number, left: number, right: number, top: number, high: number, a: string, b: string) {
  const n = Math.max(3, Math.round((right - left) / (high * 1.25)));
  const step = (right - left) / n;
  for (let i = 0; i < n; i++) {
    const x = left + (i + 0.5) * step;
    const y = top + high / 2;
    if (kind === 0) pen.facet(i % 2 ? b : a, [x - step / 2, top + high], [x, top], [x + step / 2, top + high]);
    else if (kind === 1) petals(pen, x, y, high * 0.56, i % 2 ? b : a, i % 2 ? a : b, 6);
    else if (kind === 2) {
      pen.facet(a, [x - step * 0.46, y], [x, top], [x + step * 0.46, y], [x, top + high]);
      pen.disc(b, x, y, high * 0.17);
    } else if (kind === 3) {
      pen.form(i % 2 ? b : a, (c) => c.arc(x, top, step / 2, 0, Math.PI), 0);
      pen.disc(i % 2 ? a : b, x, top + high * 0.16, high * 0.12);
    } else for (const [k, color] of [a, b].entries()) pen.facet(color, [x - step / 2 + k * step * 0.5, top], [x - step * 0.25 + k * step * 0.5, top], [x + k * step * 0.5, top + high], [x - step * 0.25 + k * step * 0.5, top + high]);
  }
}
/** Round ornaments for roofs, one unit wide */
function drawRound(pen: Pen, kind: number, a: string, b: string) {
  if (kind === 0) {
    petals(pen, 0, 0, 0.5, a, b, 10);
    petals(pen, 0, 0, 0.22, b, a, 6);
  } else if (kind === 1) {
    for (let i = 0; i < 12; i++) pen.facet(i % 2 ? b : a, [0, 0], [Math.cos((i * TAU) / 12) * 0.5, Math.sin((i * TAU) / 12) * 0.5], [Math.cos(((i + 1) * TAU) / 12) * 0.5, Math.sin(((i + 1) * TAU) / 12) * 0.5]);
    pen.disc(a, 0, 0, 0.17);
  } else if (kind === 2) for (const [r, color] of [[0.5, a], [0.37, b], [0.24, a], [0.11, b]] as const) pen.disc(color, 0, 0, r);
  else {
    for (let i = 0; i < 8; i++) pen.at(0, 0, 1, (leaf) => {
      leaf.disc(a, 0.31, 0, 0.2, 0.095);
      leaf.disc(b, 0.33, 0, 0.1, 0.04);
    }, (i * TAU) / 8);
    pen.disc(b, 0, 0, 0.12);
  }
}
const pile = (stage: Stage, trim: Trim, from: number, to: number, half: number, z: number, count: number) => {
  // Bundles, cases and baskets tied down on a roof
  const list = Array.from({ length: 6 }, (_, i) => ({ i, roll: rolls(trim.own, 5) })).slice(0, count);
  const placed = list.map(({ i, roll }) => ({ roll, f: mix(from, to, (i + 0.5) / Math.max(1, count)), s: (roll[0] - 0.5) * half * 0.7 }));
  placed.sort((p, q) => p.f * stage.sin + p.s * stage.cos - (q.f * stage.sin + q.s * stage.cos));
  const step = (to - from) / Math.max(1, count);
  for (const { roll, f, s } of placed) {
    const color = pick([trim.second, trim.third, trim.seat, trim.body], roll[1]);
    const [long, wide, high] = [Math.min(0.3, step * 0.86), half * mix(0.75, 1.15, roll[2]), mix(0.1, 0.2, roll[3])];
    if (roll[4] < 0.55) {
      stage.box([f - long / 2, s - wide / 2, z], [f + long / 2, s + wide / 2, z + high], color, light(stage.pen.look, color, 0.22));
      stage.pen.line(stage.pen.look.ink, 0.012, stage.flat([f, s - wide / 2, z]), stage.flat([f, s - wide / 2, z + high]), stage.flat([f, s + wide / 2, z + high]), stage.flat([f, s + wide / 2, z]));
    } else {
      // A sack with its neck tied
      const [x, y] = stage.flat([f, s, z]);
      const [w, h] = [Math.min(0.15, long * 0.5), high * 1.25];
      stage.pen.form(color, (c) => {
        c.moveTo(x - w * 0.3, y - h);
        c.bezierCurveTo(x - w * 1.3, y - h * 0.8, x - w * 1.3, y + 0.03, x - w * 0.5, y + 0.03);
        c.lineTo(x + w * 0.5, y + 0.03);
        c.bezierCurveTo(x + w * 1.3, y + 0.03, x + w * 1.3, y - h * 0.8, x + w * 0.3, y - h);
        c.lineTo(x + w * 0.55, y - h - 0.06);
        c.lineTo(x - w * 0.55, y - h - 0.06);
        c.closePath();
      });
      stage.pen.line(stage.pen.look.ink, 0.02, [x - w * 0.34, y - h], [x + w * 0.34, y - h]);
      for (const k of [-0.4, 0.3]) stage.pen.line(deep(stage.pen.look, color, 0.3), 0.012, [x + k * w * 0.5, y - h * 0.8], [x + k * w, y - h * 0.45]);
    }
  }
};
/** What a windscreen shows: the driver and a garland */
const screen = (trim: Trim, wide: number, driver: Folk) => (pen: Pen, long: number) => {
  pen.box(trim.glass, -wide / 2, long * 0.14, wide, long * 0.72, 0.03, 0.014);
  pen.clip((c) => c.rect(-wide / 2, long * 0.14, wide, long * 0.72), () => {
    pen.ball(driver.top, wide * 0.17, long * 0.98, 0.1, 0.11);
    drawFace(pen, wide * 0.17, long * 0.58, 0.066, driver, 1, 0);
    for (let i = 0; i < 9; i++) pen.disc(i % 2 ? trim.second : trim.third, (i / 8 - 0.5) * wide, long * 0.18 + Math.sin((i / 8) * Math.PI) * long * 0.12, 0.02);
  });
  pen.facet(withAlpha(pen.look.pale, 0.35), [-wide * 0.42, long * 0.82], [-wide * 0.3, long * 0.82], [-wide * 0.12, long * 0.2], [-wide * 0.24, long * 0.2]);
};
const lamps = (trim: Trim, gap: number) => (pen: Pen, long: number) => {
  for (const x of gap ? [-gap, gap] : [0]) {
    pen.ball(pen.look.pale, x, long * 0.4, 0.052, 0.052, 0, 0.016);
    pen.disc(near(pen.look, 48, 0.86), x, long * 0.4, 0.03);
  }
  for (let i = 0; i < 7; i++) pen.disc(i % 2 ? trim.second : trim.third, (i / 6 - 0.5) * (gap ? gap * 1.3 : 0.34), long * 0.72 + Math.sin((i / 6) * Math.PI) * long * 0.14, 0.021);
};

const TUK: readonly Dot[] = [[-0.5, 0.09], [-0.53, 0.35], [-0.48, 0.6], [-0.35, 0.67], [0.12, 0.67], [0.19, 0.63], [0.27, 0.34], [0.28, 0.12]];
const BUS: readonly Dot[] = [[-0.95, 0.12], [-0.95, 0.75], [-0.89, 0.8], [0.8, 0.8], [0.87, 0.75], [0.93, 0.42], [0.97, 0.38], [0.97, 0.12]];

type Vehicle = (stage: Stage, trim: Trim) => void;

const tukTuk: Vehicle = (stage, trim) => {
  const { body, second, third, glass, seat, own, cargo, folk } = trim;
  const { ink, pale } = stage.pen.look;
  const [band, round, load, load2, guests] = rolls(own, 5);
  const people = [folk(), folk(), folk()];
  const [kind, badge] = [Math.floor(band * 5), Math.floor(round * 4)];
  const cabin = () => {
    drawTyres(stage, [[-0.3, -0.2], [-0.3, 0.2]], 0.1);
    stage.prism(TUK, 0.25, body, [
      { from: 0, to: 1, color: body, draw: (pen, long) => drawBand(pen, kind, -0.2, 0.2, long * 0.3, long * 0.42, second, third) },
      { from: 1, to: 2, color: second, draw: (pen, long) => pen.box(glass, -0.13, long * 0.2, 0.26, long * 0.5, 0.05, 0.014) },
      { from: 2, to: 5, color: second, draw: (pen, long) => {
        pen.at(0, long * 0.5, Math.min(0.36, long * 0.9), (top) => drawRound(top, badge, body, third));
        for (const x of [-0.215, 0.215]) for (let i = 0; i < 9; i++) pen.disc(i % 2 ? third : pale, x, (long * (i + 0.5)) / 9, 0.016);
      } },
      { from: 5, to: 6, color: second, draw: screen(trim, 0.4, people[0]) },
      { from: 6, to: 7, color: body, draw: (pen, long) => {
        for (const x of [-0.17, 0.17]) pen.disc(third, x, long * 0.4, 0.034);
      } },
    ], (pen) => {
      pen.poly(second, [[-0.53, -0.35], [-0.48, -0.6], [-0.35, -0.67], [0.12, -0.67], [0.19, -0.63], [0.268, -0.35]], 0);
      // Open sides: the driver behind the bar, the guests on their bench
      const guestDoor = (c: Ctx) => c.roundRect(-0.38, -0.59, 0.37, 0.27, [0.07, 0.03, 0.02, 0.02]);
      const driverDoor = (c: Ctx) => {
        c.moveTo(0.035, -0.59);
        for (const [x, y] of [[0.155, -0.59], [0.23, -0.32], [0.235, -0.17], [0.035, -0.17]]) c.lineTo(x, y);
        c.closePath();
      };
      const inside = lerpColor(ink, seat, 0.22);
      pen.form(inside, guestDoor, 0.016);
      pen.form(inside, driverDoor, 0.016);
      pen.clip(guestDoor, () => {
        pen.box(seat, -0.38, -0.44, 0.07, 0.14, 0.03);
        const crew = guests < 0.4 ? [-0.22] : [-0.29, -0.13];
        crew.forEach((x, i) => {
          pen.ball(people[i + 1].top, x, -0.3, 0.08, 0.11);
          drawFace(pen, x + 0.01, -0.46, 0.064, people[i + 1], 0.4, 1);
        });
      });
      pen.clip(driverDoor, () => {
        pen.limb(people[0].low, [[0.05, -0.27], [0.15, -0.27], [0.16, -0.17]], [0.04, 0.036, 0.03]);
        pen.ball(people[0].top, 0.07, -0.35, 0.062, 0.12);
        pen.limb(people[0].top, [[0.07, -0.4], [0.13, -0.33], [0.2, -0.36]], [0.028, 0.024, 0.02]);
        drawFace(pen, 0.09, -0.49, 0.062, people[0], 0.4, 1);
      });
      pen.line(pale, 0.014, [-0.5, -0.31], [0.0, -0.31]);
      drawBand(pen, kind, -0.13, 0.25, -0.155, 0.055, second, third);
      drawBand(pen, kind, -0.14, 0.01, -0.29, 0.11, second, third);
      pen.form(ink, (c) => c.arc(-0.31, -0.1, 0.13, Math.PI, TAU), 0);
    });
    if (Math.abs(stage.cos) > 0.08) stage.wheel(-0.31, stage.cos > 0 ? 0.255 : -0.255, 0.1, pale);
    if (load < cargo * 0.75) pile(stage, trim, -0.36, 0.12, 0.2, 0.67, 1 + Math.round(load2 * 2 * cargo));
  };
  const nose = () => {
    drawWheel(stage, 0.42, 0.105);
    stage.prism([[0.2, 0.17], [0.24, 0.33], [0.34, 0.32], [0.49, 0.24], [0.54, 0.15], [0.47, 0.19], [0.37, 0.19]], 0.1, body, [
      { from: 1, to: 2, color: body },
      { from: 2, to: 3, color: second },
      { from: 3, to: 4, color: second },
    ], (pen) => pen.line(third, 0.022, [0.27, -0.27], [0.35, -0.26], [0.46, -0.21]));
    if (stage.sin > -0.3) {
      const [x, y] = stage.flat([0.4, 0, 0.32]);
      stage.pen.ball(pale, x, y, 0.066, undefined, 0, 0.018);
      stage.pen.disc(near(stage.pen.look, 48, 0.86), x + stage.cos * 0.012, y + 0.006, 0.04);
    }
  };
  if (stage.sin >= 0) {
    cabin();
    nose();
  } else {
    nose();
    cabin();
  }
};

const bus: Vehicle = (stage, trim) => {
  const { body, second, third, glass, own, cargo, folk } = trim;
  const { ink, pale } = stage.pen.look;
  const [bandA, bandB, load] = rolls(own, 3);
  const people = Array.from({ length: 8 }, folk);
  const [kind, other] = [Math.floor(bandA * 5), Math.floor(bandB * 5)];
  drawTyres(stage, [[-0.6, -0.23], [-0.6, 0.23], [0.62, -0.23], [0.62, 0.23]], 0.12);
  stage.prism(BUS, 0.29, body, [
    { from: 0, to: 1, color: body, draw: (pen, long) => {
      pen.box(glass, -0.2, long * 0.64, 0.4, long * 0.24, 0.03, 0.016);
      pen.at(0, long * 0.36, 0.3, (sign) => drawRound(sign, kind % 4, second, third));
      for (const x of [-0.23, 0.23]) pen.disc(near(pen.look, 5, 0.5), x, long * 0.16, 0.035);
    } },
    { from: 1, to: 4, color: light(stage.pen.look, body, 0.3), draw: (pen, long) => {
      for (let i = 0; i < 12; i++) pen.line(deep(pen.look, body, 0.12), 0.014, [-0.24, long * (i + 0.5) / 12], [0.24, long * (i + 0.5) / 12]);
      for (const x of [-0.24, 0.24]) pen.line(ink, 0.018, [x, long * 0.02], [x, long * 0.98]);
    } },
    { from: 4, to: 5, color: second, draw: screen(trim, 0.5, people[7]) },
    { from: 5, to: 6, color: body },
    { from: 6, to: 7, color: body, draw: lamps(trim, 0.2) },
  ], (pen) => {
    pen.flat(second, -0.95, -0.735, 1.82, 0.04);
    for (let i = 0; i < 7; i++) {
      const x = -0.9 + i * 0.236;
      pen.box(glass, x, -0.675, 0.196, 0.2, 0.03, 0.014);
      pen.clip((c) => c.rect(x, -0.675, 0.196, 0.2), () => {
        pen.ball(people[i].top, x + 0.1, -0.44, 0.08, 0.1);
        drawFace(pen, x + 0.1, -0.572, 0.058, people[i], 0.4, 1);
      });
    }
    pen.flat(third, -0.95, -0.455, 1.89, 0.022);
    pen.flat(second, -0.95, -0.425, 1.92, 0.155);
    drawBand(pen, kind, -0.94, 0.94, -0.412, 0.128, body, third);
    drawBand(pen, other, -0.4, 0.42, -0.245, 0.095, second, third);
    for (const x of [-0.6, 0.62]) pen.form(ink, (c) => c.arc(x, -0.12, 0.15, Math.PI, TAU), 0);
  });
  for (const f of [-0.6, 0.62]) if (Math.abs(stage.cos) > 0.08) stage.wheel(f, stage.cos > 0 ? 0.295 : -0.295, 0.125, pale);
  // Luggage in one half of the roof, people in the other
  const [towards, away] = stage.sin > 0 ? [0.42, -0.45] : [-0.45, 0.42];
  const riders = () => {
    const spots: Space[] = [[towards - 0.16, -0.1, 0.8], [towards + 0.16, 0.08, 0.8]];
    spots.sort((p, q) => p[0] * stage.sin + p[1] * stage.cos - (q[0] * stage.sin + q[1] * stage.cos));
    for (const [i, spot] of spots.entries()) if (load < cargo + 0.2) drawRider(stage, spot, people[i + 3], 0.95, [[spot[0] + 0.12, spot[1] - 0.1, 0.84], [spot[0] + 0.12, spot[1] + 0.1, 0.84]], [[spot[0] + 0.2, spot[1] - 0.06, 0.81], [spot[0] + 0.2, spot[1] + 0.06, 0.81]]);
  };
  pile(stage, trim, away - 0.36, away + 0.36, 0.24, 0.8, Math.round(mix(1, 4, cargo)));
  riders();
};

const truck: Vehicle = (stage, trim) => {
  const { body, second, third, glass, own, cargo, folk } = trim;
  const { look } = stage.pen;
  const [bandA, bandB, what, high] = rolls(own, 4);
  const driver = folk();
  const [kind, other] = [Math.floor(bandA * 5), Math.floor(bandB * 5)];
  const bed = () => {
    const wheels = () => {
      for (const f of [-0.62, -0.34]) if (Math.abs(stage.cos) > 0.08) stage.wheel(f, stage.cos > 0 ? 0.285 : -0.285, 0.12, look.pale);
    };
    drawTyres(stage, [[-0.62, -0.22], [-0.62, 0.22], [-0.34, -0.22], [-0.34, 0.22]], 0.12);
    stage.prism([[-0.92, 0.14], [-0.92, 0.58], [0.36, 0.58], [0.36, 0.14]], 0.28, second, [
      { from: 0, to: 1, color: second, draw: (pen, long) => {
        pen.at(0, long * 0.52, 0.34, (sign) => drawRound(sign, other % 4, body, third));
        for (const x of [-0.22, 0.22]) pen.disc(near(pen.look, 5, 0.5), x, long * 0.12, 0.035);
      } },
      { from: 1, to: 2, color: deep(look, second, 0.4) },
      { from: 2, to: 3, color: second },
    ], (pen) => {
      for (let i = 0; i < 4; i++) {
        const x = -0.89 + i * 0.311;
        pen.box(i % 2 ? body : third, x, -0.54, 0.285, 0.24, 0.02, 0.012);
        pen.at(x + 0.1425, -0.42, 0.21, (sign) => drawRound(sign, (kind + i) % 4, i % 2 ? third : look.pale, second));
      }
      drawBand(pen, kind, -0.9, 0.34, -0.275, 0.09, look.pale, third);
      pen.form(look.ink, (c) => c.roundRect(-0.78, -0.25, 0.6, 0.12, [0.08, 0.08, 0, 0]), 0);
    });
    wheels();
    // Its load: hay, or a mountain of fruit
    const top = 0.58;
    const full = 0.5 + cargo * 0.5;
    if (what < 0.5) {
      const hay = near(look, 47, 0.74);
      const heap = [-0.68, -0.3, 0.1].map((f) => stage.flat([f, 0, top + 0.12 * full]));
      for (const [x, y] of heap.sort((p, q) => p[1] - q[1])) {
        stage.pen.blob(hay, Array.from({ length: 18 }, (_, i): Dot => [x + Math.cos((i / 18) * TAU) * (i % 2 ? 0.34 : 0.3), y + Math.sin((i / 18) * TAU) * (i % 2 ? 0.25 : 0.21) * full]));
        for (let i = 0; i < 12; i++) {
          const [turn, r] = [i * 2.4, Math.sqrt((i + 0.5) / 12) * 0.25];
          const [dx, dy] = [Math.cos(turn) * r, Math.sin(turn) * r * 0.7 * full];
          stage.pen.line(i % 3 ? deep(look, hay, 0.28) : light(look, hay, 0.4), 0.014, [x + dx - 0.045, y + dy + 0.02 * Math.cos(i)], [x + dx + 0.045, y + dy - 0.02 * Math.cos(i)]);
        }
      }
    } else {
      const fruit = pick([near(look, 28, 0.6), near(look, 8, 0.5), near(look, 130, 0.5)], high);
      const spots: Space[] = [];
      for (let layer = 0; layer < 3; layer++) for (let i = 0; i < 6 - layer; i++) for (let j = 0; j < 3 - layer; j++) spots.push([-0.78 + layer * 0.1 + i * 0.2, (j - (2 - layer) / 2) * 0.17, top + 0.03 + layer * 0.11 * full]);
      spots.sort((p, q) => p[2] - q[2] || p[0] * stage.sin + p[1] * stage.cos - (q[0] * stage.sin + q[1] * stage.cos));
      for (const spot of spots) {
        const [x, y] = stage.flat(spot);
        stage.pen.ball(fruit, x, y, 0.1, 0.092);
        stage.pen.disc(light(look, fruit, 0.5), x - 0.03, y - 0.035, 0.024, 0.017, -0.6);
      }
    }
  };
  const cab = () => {
    drawTyres(stage, [[0.68, -0.21], [0.68, 0.21]], 0.12);
    stage.prism([[0.4, 0.14], [0.4, 0.8], [0.76, 0.82], [0.86, 0.44], [0.93, 0.4], [0.93, 0.14]], 0.27, body, [
      { from: 0, to: 1, color: body },
      { from: 1, to: 2, color: third, draw: (pen, long) => pen.at(0, long * 0.5, 0.3, (sign) => drawRound(sign, (kind + 1) % 4, body, second)) },
      { from: 2, to: 3, color: body, draw: screen(trim, 0.46, driver) },
      { from: 3, to: 4, color: second },
      { from: 4, to: 5, color: second, draw: lamps(trim, 0.18) },
    ], (pen) => {
      pen.box(glass, 0.47, -0.74, 0.3, 0.27, [0.04, 0.05, 0.02, 0.02], 0.014);
      pen.clip((c) => c.rect(0.47, -0.74, 0.3, 0.27), () => {
        pen.ball(driver.top, 0.62, -0.46, 0.085, 0.11);
        drawFace(pen, 0.63, -0.605, 0.064, driver, 0.4, 1);
      });
      drawBand(pen, other, 0.43, 0.88, -0.42, 0.12, second, third);
      pen.form(look.ink, (c) => c.arc(0.68, -0.13, 0.15, Math.PI, TAU), 0);
    });
    if (Math.abs(stage.cos) > 0.08) stage.wheel(0.68, stage.cos > 0 ? 0.275 : -0.275, 0.12, look.pale);
  };
  if (stage.sin >= 0) {
    bed();
    cab();
  } else {
    cab();
    bed();
  }
};

const car: Vehicle = (stage, trim) => {
  const { body, second, third, glass, own, cargo, folk } = trim;
  const { look } = stage.pen;
  const [round, load] = rolls(own, 2);
  const people = [folk(), folk()];
  drawTyres(stage, [[-0.33, -0.18], [-0.33, 0.18], [0.33, -0.18], [0.33, 0.18]], 0.1);
  stage.prism([[-0.52, 0.12], [-0.55, 0.24], [-0.46, 0.35], [0.4, 0.35], [0.53, 0.27], [0.54, 0.12]], 0.235, body, [
    { from: 0, to: 1, color: body },
    { from: 1, to: 3, color: body, draw: (pen, long) => { if (long < 0.3) for (const x of [-0.18, 0.18]) pen.disc(near(pen.look, 5, 0.5), x, long * 0.4, 0.03); } },
    { from: 3, to: 4, color: body },
    { from: 4, to: 5, color: body, draw: lamps(trim, 0.16) },
  ], (pen) => {
    pen.flat(second, -0.53, -0.27, 1.06, 0.05);
    for (const x of [-0.33, 0.33]) pen.form(look.ink, (c) => c.arc(x, -0.12, 0.125, Math.PI, TAU), 0);
    pen.line(look.pale, 0.014, [-0.02, -0.3], [0.04, -0.3]);
  });
  for (const f of [-0.33, 0.33]) if (Math.abs(stage.cos) > 0.08) stage.wheel(f, stage.cos > 0 ? 0.24 : -0.24, 0.1, look.pale);
  stage.prism([[-0.38, 0.35], [-0.27, 0.54], [0.1, 0.55], [0.25, 0.35]], 0.21, body, [
    { from: 0, to: 1, color: body, draw: (pen, long) => pen.box(glass, -0.16, long * 0.2, 0.32, long * 0.6, 0.03, 0.014) },
    { from: 1, to: 2, color: second, draw: (pen, long) => pen.at(0, long * 0.5, 0.3, (top) => drawRound(top, Math.floor(round * 4), body, third)) },
    { from: 2, to: 3, color: body, draw: screen(trim, 0.36, people[0]) },
  ], (pen) => {
    for (const [i, points] of ([[[-0.32, -0.375], [-0.24, -0.51], [-0.09, -0.515], [-0.09, -0.375]], [[-0.06, -0.375], [-0.06, -0.515], [0.08, -0.52], [0.19, -0.375]]] as const).entries()) {
      pen.poly(glass, points, 0.014);
      drawFace(pen, i ? 0.04 : -0.17, -0.435, 0.052, people[i], 0.4, 1);
    }
  });
  if (load < cargo * 0.8) pile(stage, trim, -0.26, 0.1, 0.18, 0.55, 1 + Math.round(cargo));
};

const scooter: Vehicle = (stage, trim) => {
  const { body, second, third, own, folk } = trim;
  const { look } = stage.pen;
  const [count, hat] = rolls(own, 2);
  const people = Array.from({ length: 4 }, folk);
  const front = () => {
    drawWheel(stage, 0.34, 0.1);
    stage.prism([[0.17, 0.13], [0.27, 0.46], [0.33, 0.47], [0.35, 0.16]], 0.085, body, [{ from: 0, to: 1, color: second }, { from: 1, to: 2, color: body }, { from: 2, to: 3, color: body, draw: lamps(trim, 0) }]);
    stage.pen.line(look.ink, 0.028, stage.flat([0.27, -0.16, 0.5]), stage.flat([0.29, 0, 0.49]), stage.flat([0.27, 0.16, 0.5]));
  };
  const back = () => {
    drawWheel(stage, -0.28, 0.1);
    stage.prism([[-0.4, 0.14], [-0.43, 0.29], [-0.06, 0.33], [0.0, 0.14]], 0.085, body, [{ from: 0, to: 1, color: body }, { from: 1, to: 2, color: third }, { from: 2, to: 3, color: second }], (pen) => drawBand(pen, 2, -0.38, -0.05, -0.27, 0.1, second, third));
    stage.box([-0.02, -0.08, 0.12], [0.2, 0.08, 0.16], second);
  };
  // The whole family: a child in front, father, a child, mother
  const seats: { f: number; tall: number; hands: Space[]; feet: Space[]; who: number }[] = [
    { f: 0.1, tall: 0.62, hands: [[0.27, -0.09, 0.5], [0.27, 0.09, 0.5]], feet: [[0.14, -0.05, 0.17], [0.14, 0.05, 0.17]], who: 0 },
    { f: -0.06, tall: 1, hands: [[0.27, -0.15, 0.5], [0.27, 0.15, 0.5]], feet: [[0.08, -0.1, 0.16], [0.08, 0.1, 0.16]], who: 1 },
    { f: -0.2, tall: 0.62, hands: [[-0.1, -0.09, 0.45], [-0.1, 0.09, 0.45]], feet: [[-0.14, -0.13, 0.22], [-0.14, 0.13, 0.22]], who: 2 },
    { f: -0.33, tall: 0.94, hands: [[-0.18, -0.12, 0.46], [-0.18, 0.12, 0.46]], feet: [[-0.24, -0.13, 0.16], [-0.24, 0.13, 0.16]], who: 3 },
  ].filter(({ who }) => who < 2 || count < (who === 2 ? 0.55 : 0.8)) as never;
  const family = () => {
    for (const { f, tall, hands, feet, who } of stage.sin >= 0 ? [...seats].reverse() : seats) drawRider(stage, [f, 0, 0.33], people[who], tall, hands, feet, who === 1 && hat < 0.7 ? third : undefined);
  };
  if (stage.sin >= 0) {
    back();
    family();
    front();
  } else {
    front();
    back();
    family();
  }
};

const bicycle: Vehicle = (stage, trim) => {
  const { body, second, third, own, cargo, folk } = trim;
  const { look } = stage.pen;
  const [towerRoll, sort] = rolls(own, 2);
  const man = folk();
  const wheel = (f: number) => stage.plane([f, 0, 0.15], [1, 0, 0], [0, 0, 1], (pen) => {
    pen.arc(look.ink, 0.032, 0, 0, 0.14, 0, TAU);
    pen.stroke(lerpColor(look.ink, look.pale, 0.4), 0.007, (c) => {
      for (let i = 0; i < 6; i++) {
        c.moveTo(Math.cos((i * Math.PI) / 6) * 0.13, Math.sin((i * Math.PI) / 6) * 0.13);
        c.lineTo(-Math.cos((i * Math.PI) / 6) * 0.13, -Math.sin((i * Math.PI) / 6) * 0.13);
      }
    });
  });
  const frame = () => {
    wheel(-0.28);
    wheel(0.3);
    const p = (f: number, z: number) => stage.flat([f, 0, z]);
    stage.pen.line(look.ink, 0.042, p(-0.28, 0.15), p(-0.08, 0.4), p(0.22, 0.4), p(0.0, 0.15), p(-0.28, 0.15));
    stage.pen.line(body, 0.026, p(-0.28, 0.15), p(-0.08, 0.4), p(0.22, 0.4), p(0.0, 0.15), p(-0.28, 0.15));
    stage.pen.line(body, 0.026, p(0.3, 0.15), p(0.21, 0.5));
    stage.pen.line(look.ink, 0.026, stage.flat([0.17, -0.13, 0.52]), p(0.21, 0.51), stage.flat([0.17, 0.13, 0.52]));
  };
  const tower = () => {
    const n = 2 + Math.round(cargo * 3 + towerRoll);
    for (let i = 0; i < n; i++) {
      const [x, y] = stage.flat([-0.32 + Math.sin(i * 1.3 + towerRoll * 6) * 0.02, 0, 0.32 + i * 0.135]);
      const cane = [near(look, 38, 0.66), second, third, near(look, 28, 0.56)][(i + Math.floor(towerRoll * 4)) % 4];
      const w = 0.19 - (i / n) * 0.03;
      stage.pen.form(cane, (c) => {
        c.moveTo(x - w * 0.86, y);
        c.lineTo(x - w, y - 0.1);
        c.lineTo(x + w, y - 0.1);
        c.lineTo(x + w * 0.86, y);
        c.ellipse(x, y, w * 0.86, 0.045, 0, 0, Math.PI);
        c.closePath();
      });
      for (const k of [-0.6, -0.2, 0.2, 0.6]) stage.pen.line(deep(look, cane, 0.35), 0.01, [x + k * w * 0.9, y + 0.03 - Math.abs(k) * 0.02], [x + k * w, y - 0.07]);
      stage.pen.curve(deep(look, cane, 0.35), 0.01, [[x - w * 0.9, y - 0.035], [x, y + 0.005], [x + w * 0.9, y - 0.035]]);
      stage.pen.ball(light(look, cane, 0.3), x, y - 0.1, w, 0.05);
      if (i === n - 1) for (let k = 0; k < 7; k++) stage.pen.ball(sort < 0.5 ? near(look, 28, 0.6) : k % 2 ? second : third, x + (k - 3) * w * 0.24, y - 0.125 - (k % 2) * 0.03, 0.036, undefined, 0, 0.01);
    }
  };
  const ride = () => drawRider(stage, [-0.08, 0, 0.42], man, 1, [[0.17, -0.12, 0.53], [0.17, 0.12, 0.53]], [[0.03, -0.08, 0.08], [0.0, 0.08, 0.2]], sort < 0.4 ? second : undefined);
  frame();
  if (stage.sin >= 0) {
    tower();
    ride();
  } else {
    ride();
    tower();
  }
};

const flowerCart: Vehicle = (stage, trim) => {
  const { body, second, third, own, folk } = trim;
  const { look } = stage.pen;
  const seller = folk();
  const [band, hues] = rolls(own, 2);
  const cart = () => {
    stage.prism([[-0.28, 0.16], [-0.3, 0.34], [0.38, 0.34], [0.36, 0.16]], 0.22, body, [
      { from: 0, to: 1, color: body, draw: (pen, long) => drawBand(pen, Math.floor(band * 5), -0.2, 0.2, long * 0.2, long * 0.6, second, third) },
      { from: 1, to: 2, color: deep(look, body, 0.3) },
      { from: 2, to: 3, color: body, draw: (pen, long) => drawBand(pen, Math.floor(band * 5), -0.2, 0.2, long * 0.2, long * 0.6, second, third) },
    ], (pen) => drawBand(pen, Math.floor(band * 5), -0.28, 0.36, -0.31, 0.12, second, third));
    if (Math.abs(stage.cos) > 0.08) stage.wheel(0.04, stage.cos > 0 ? 0.23 : -0.23, 0.13, look.pale);
    const spots: Space[] = [];
    for (let i = 0; i < 6; i++) for (let j = 0; j < 4; j++) spots.push([-0.22 + i * 0.105, -0.165 + j * 0.11, 0.37 + 0.09 * (1 - Math.abs(i - 2.5) / 3) * (1 - Math.abs(j - 1.5) / 2.4)]);
    spots.sort((p, q) => p[0] * stage.sin + p[1] * stage.cos - (q[0] * stage.sin + q[1] * stage.cos));
    const kinds = [near(look, 28, 0.62), near(look, 48, 0.8), near(look, 340, 0.6), look.pale];
    spots.forEach((spot, k) => {
      const [x, y] = stage.flat(spot);
      const color = kinds[(Math.round((spot[0] + 0.22) / 0.21) + Math.floor(hues * 4)) % 4];
      stage.pen.ball(color, x, y, 0.066, 0.058, 0, 0.014);
      stage.pen.disc(deep(look, color, 0.25), x, y - 0.006, 0.026, 0.02);
      if (k % 5 === 0) stage.pen.disc(near(look, 130, 0.42), x + 0.055, y + 0.03, 0.03, 0.017, 0.4);
    });
    for (const s of [-0.16, 0.16]) stage.pen.line(look.ink, 0.024, stage.flat([-0.28, s, 0.32]), stage.flat([-0.46, s, 0.38]));
  };
  const person = () => drawRider(stage, [-0.58, 0, 0.3], seller, 1.02, [[-0.46, -0.15, 0.39], [-0.46, 0.15, 0.39]], [[-0.62, -0.06, 0.01], [-0.54, 0.06, 0.01]]);
  if (stage.sin >= 0) {
    person();
    cart();
  } else {
    cart();
    person();
  }
};

/** Seen from the side, one unit long, with its feet at y = 0 */
function drawCow(pen: Pen, coat: string, a: string, b: string, lying: boolean) {
  const { look } = pen;
  const down = lying ? 0.24 : 0;
  const spot = deep(look, coat, 0.35);
  if (lying) for (const x of [-0.2, 0.16]) pen.limb(coat, [[x, -0.12], [x + 0.14, -0.04], [x - 0.02, -0.03]], [0.06, 0.04, 0.03]);
  else for (const [x, far] of [[-0.3, 1], [0.24, 1], [-0.22, 0], [0.32, 0]]) {
    pen.limb(far ? deep(look, coat, 0.2) : coat, [[x, -0.3], [x + 0.01, -0.14], [x, -0.03]], [0.062, 0.036, 0.034]);
    pen.box(look.ink, x - 0.036, -0.04, 0.078, 0.04, 0.01, 0);
  }
  pen.curve(coat, 0.03, [[-0.42, -0.5 + down], [-0.54, -0.36 + down], [-0.5, -0.18 + down]]);
  pen.ball(look.ink, -0.5, -0.16 + down, 0.032, 0.05, 0, 0);
  pen.blob(coat, [[-0.44, -0.5 + down], [-0.2, -0.54 + down], [0.1, -0.54 + down], [0.24, -0.66 + down], [0.36, -0.52 + down], [0.4, -0.34 + down], [0.24, -0.22 + down], [-0.1, -0.2 + down], [-0.38, -0.24 + down]]);
  pen.blob(spot, [[-0.24, -0.5 + down], [-0.06, -0.48 + down], [-0.08, -0.34 + down], [-0.26, -0.36 + down]], 0);
  pen.limb(coat, [[0.34, -0.46 + down], [0.48, -0.6 + down]], [0.11, 0.08]);
  for (let i = 0; i < 6; i++) pen.ball(i % 2 ? a : b, 0.31 + i * 0.026, -0.62 + down + i * 0.062, 0.034, undefined, 0, 0.012);
  for (const side of [-1, 1]) {
    pen.limb(side < 0 ? a : b, [[0.52, -0.74 + down], [0.5 + side * 0.08, -0.84 + down], [0.53 + side * 0.06, -0.95 + down]], [0.026, 0.024, 0.006]);
    pen.limb(spot, [[0.52 + side * 0.08, -0.7 + down], [0.52 + side * 0.17, -0.68 + down]], [0.03, 0.02]);
  }
  pen.blob(coat, [[0.43, -0.72 + down], [0.6, -0.74 + down], [0.64, -0.6 + down], [0.68, -0.48 + down], [0.6, -0.42 + down], [0.5, -0.46 + down]]);
  pen.ball(light(look, coat, 0.5), 0.63, -0.47 + down, 0.065, 0.05);
  for (const [x, y] of [[0.52, -0.64], [0.61, -0.64]]) pen.disc(look.ink, x, y + down, 0.018, 0.022);
  pen.disc(near(look, 5, 0.5), 0.565, -0.71 + down, 0.022);
}
function drawDog(pen: Pen, coat: string, patch: string) {
  for (const x of [-0.24, -0.14, 0.16, 0.26]) pen.limb(coat, [[x, -0.24], [x, -0.03]], [0.045, 0.035]);
  pen.limb(coat, [[-0.3, -0.36], [-0.46, -0.5], [-0.42, -0.66]], [0.045, 0.035, 0.02]);
  pen.limb(coat, [[-0.24, -0.32], [0.22, -0.34]], [0.13, 0.13]);
  pen.disc(patch, -0.1, -0.36, 0.1, 0.075);
  pen.ball(coat, 0.34, -0.54, 0.14, 0.125);
  pen.ball(coat, 0.46, -0.49, 0.085, 0.065);
  pen.disc(pen.look.ink, 0.53, -0.51, 0.027);
  pen.disc(pen.look.ink, 0.38, -0.57, 0.02);
  pen.limb(patch, [[0.27, -0.62], [0.2, -0.5]], [0.045, 0.03]);
}
function drawHen(pen: Pen, coat: string) {
  for (const x of [-0.05, 0.12]) pen.line(near(pen.look, 28, 0.5), 0.07, [x, -0.3], [x, 0], [x + 0.14, 0]);
  pen.form(coat, (c) => {
    c.moveTo(-0.6, -0.9);
    c.quadraticCurveTo(-0.2, -0.5, 0.2, -0.95);
    c.bezierCurveTo(0.3, -1.25, 0.6, -1.15, 0.52, -0.85);
    c.bezierCurveTo(0.5, -0.3, 0.2, -0.2, 0, -0.2);
    c.bezierCurveTo(-0.4, -0.2, -0.6, -0.5, -0.6, -0.9);
  });
  pen.facet(near(pen.look, 5, 0.5), [0.24, -1.1], [0.3, -1.32], [0.4, -1.18], [0.5, -1.3], [0.5, -1.05]);
  pen.facet(near(pen.look, 40, 0.7), [0.54, -0.98], [0.74, -0.9], [0.53, -0.84]);
  pen.disc(pen.look.ink, 0.42, -0.98, 0.05);
}

/** Room on the street that everything takes, and how high it is */
const KINDS = [
  { long: 1.98, wide: 0.64, tall: 0.95, often: 6 },
  { long: 1.98, wide: 0.64, tall: 0.95, often: 0 },
  { long: 1.12, wide: 0.54, tall: 0.72, often: 20 },
  { long: 1.12, wide: 0.54, tall: 0.56, often: 0 },
  { long: 0.88, wide: 0.36, tall: 0.5, often: 15 },
  { long: 0.88, wide: 0.36, tall: 0.5, often: 0 },
  { long: 1.0, wide: 0.5, tall: 0.4, often: 5 },
  { long: 0.72, wide: 0.3, tall: 0.3, often: 5 },
  { long: 0.24, wide: 0.24, tall: 0.3, often: 17 },
  { long: 0.36, wide: 0.18, tall: 0.1, often: 8 },
  { long: 0.17, wide: 0.13, tall: 0.05, often: 14 },
] as const;
const VEHICLES: readonly Vehicle[] = [bus, truck, tukTuk, car, scooter, bicycle, flowerCart];
/** The jam repeats after this many units of street, in other colours */
const [TILE_X, TILE_Y] = [7.4, 5.6];

interface Slot {
  kind: number;
  x: number;
  y: number;
  turn: number;
}

/** Two turned rectangles, with a gap between them */
function collide(a: Slot, b: Slot, gap: number, shiftA = 0, shiftB = 0): boolean {
  let [dx, dy] = [b.x - a.x, b.y - shiftB - a.y + shiftA];
  dx -= Math.round(dx / TILE_X) * TILE_X;
  dy -= Math.round(dy / TILE_Y) * TILE_Y;
  const [p, q] = [KINDS[a.kind], KINDS[b.kind]];
  if (Math.hypot(dx, dy) > (Math.hypot(p.long, p.wide) + Math.hypot(q.long, q.wide)) / 2 + gap) return false;
  for (const turn of [a.turn, a.turn + Math.PI / 2, b.turn, b.turn + Math.PI / 2]) {
    const [ux, uy] = [Math.cos(turn), Math.sin(turn)];
    const reach = (s: Slot, { long, wide }: { long: number; wide: number }) => (Math.abs(Math.cos(s.turn) * ux + Math.sin(s.turn) * uy) * long + Math.abs(-Math.sin(s.turn) * ux + Math.cos(s.turn) * uy) * wide) / 2;
    if (Math.abs(dx * ux + dy * uy) >= reach(a, p) + reach(b, q) + gap) return false;
  }
  return true;
}

function packJam(rand: Rand, crowding: number): Slot[] {
  const placed: Slot[] = [];
  KINDS.forEach(({ often, tall }, kind) => {
    const small = kind > 6;
    for (let n = 0; n < often; n++) {
      let best: Slot | undefined;
      let bestScore = -1;
      const wanted = rand() < 0.45 + crowding * 0.6;
      for (let trial = 0, valid = 0; trial < (small ? 70 : 240) && valid < 8; trial++) {
        const [x, y, dir, wobble] = rolls(rand, 4);
        const slot: Slot = { kind, x: x * TILE_X, y: y * TILE_Y, turn: small ? 0 : Math.floor(dir * 12) * (Math.PI / 6) + (wobble - 0.5) * 0.3 };
        // Nobody stands where a high neighbour would hide them.
        if (placed.some((other) => collide(slot, other, 0.05) || collide(slot, other, 0, 0, KINDS[other.kind].tall * 0.36) || collide(slot, other, 0, tall * 0.36, 0))) continue;
        valid++;
        const score = placed.reduce((sum, other) => sum + Number(collide(slot, other, 0.16)), 0);
        if (score > bestScore) [best, bestScore] = [slot, score];
      }
      if (best && wanted) placed.push(best);
    }
  });
  return placed;
}

// scheme-mode: background tints the street, vehicles, clothes and loads take turns through the palette
export const tukTukTrafficJam: PatternGenerator = {
  name: 'tuk-tuk-traffic-jam',
  displayName: 'Tuk-tuk Traffic Jam',
  description:
    'A happy Indian traffic jam seen from a slant: three-wheelers, painted buses and trucks, scooters with whole families, bicycles with towers of baskets, flower carts, garlanded cows, dogs and horns that send out waves, every vehicle with its own ornament.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const vehicleSize = getParam(options, paramDefs, 'vehicleSize');
    const crowding = getParam(options, paramDefs, 'crowding');
    const cargo = getParam(options, paramDefs, 'cargo');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = (Math.min(width, height) * 0.3 * vehicleSize) / granularity;
    const slots = packJam(forkRand(rand), crowding);
    const plan = forkRand(rand);
    const [slideX, slideY] = rolls(plan, 2);
    const paintAt = forkPlaces(rand);
    const streetAt = forkPlaces(rand);
    const colors = look.single ? [ink, look.brights[1], look.brights[0], pale] : look.brights;
    const warm = look.single ? look.brights[0] : nearestHue(look.brights, 35);
    const street = look.single ? lerpColor(pale, ink, look.night ? 0.66 : 0.14) : look.night ? toned(look, lerpColor(bg, warm, 0.22), 0.26) : lerpColor(lerpColor(bg, warm, 0.2), ink, 0.07);
    const worn = lerpColor(street, look.night ? pale : ink, 0.08);
    const glass = look.single ? lerpColor(pale, ink, 0.2) : toned(look, nearestHue(look.brights, 205), look.night ? 0.62 : 0.78);

    ctx.fillStyle = street;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.017);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // Tyre marks, pebbles and leaves
    for (let row = Math.floor(-halfY / 0.42) - 1; row <= halfY / 0.42 + 1; row++) {
      for (let i = Math.floor(-halfX / 0.42) - 1; i <= halfX / 0.42 + 1; i++) {
        const [there, dx, dy, turn, size] = rolls(streetAt(row, i), 5);
        const [x, y] = [(i + dx) * 0.42, (row + dy) * 0.42];
        if (there < 0.24) pen.at(x, y, 0.3 + size * 0.3, (mark) => {
          for (const off of [-0.18, 0.18]) for (let k = 0; k < 7; k++) mark.line(worn, 0.05, [-0.6 + k * 0.2, off - 0.04], [-0.52 + k * 0.2, off + 0.04]);
        }, (turn - 0.5) * 2.4);
        else if (there < 0.7) pen.disc(lerpColor(street, there < 0.5 ? ink : pale, 0.2), x, y, 0.014 + size * 0.016, 0.01 + size * 0.012);
        else if (there < 0.78) petals(pen, x, y, 0.045, near(look, 28, 0.62), near(look, 48, 0.82), 5);
      }
    }

    // Everything that can be seen, in all repeats of the jam
    interface Seen extends Slot {
      own: Rand;
    }
    const seen: Seen[] = [];
    const high = (halfY + 1.4) / GROUND;
    for (let ty = Math.floor((-high - slideY * TILE_Y) / TILE_Y) - 1; ty <= Math.ceil(high / TILE_Y); ty++) {
      for (let tx = Math.floor((-halfX - 1.2 - slideX * TILE_X) / TILE_X) - 1; tx <= Math.ceil((halfX + 1.2) / TILE_X); tx++) {
        slots.forEach((slot, i) => {
          const [x, y] = [slot.x + (tx + slideX) * TILE_X, slot.y + (ty + slideY) * TILE_Y];
          const reach = KINDS[slot.kind].long / 2 + 0.1;
          if (Math.abs(x) > halfX + reach || (y + reach) * GROUND < -halfY || (y - reach) * GROUND - 1.1 > halfY) return;
          const own = paintAt(ty, tx * 200 + i);
          const [swap, back] = rolls(own, 2);
          // Vehicles of one size change places and directions from repeat to repeat.
          const kind = slot.kind === 0 ? Number(swap < 0.45) : slot.kind === 2 ? 2 + Number(swap < 0.2) : slot.kind === 4 ? 4 + Number(swap < 0.42) : slot.kind;
          seen.push({ kind, x, y, turn: slot.turn + (back < 0.5 ? Math.PI : 0), own });
        });
      }
    }
    // Who stands in front? Of two neighbours, the one that is nearer to us where they share a column of the picture.
    const reachX = ({ kind, turn }: Slot) => (Math.abs(Math.cos(turn)) * KINDS[kind].long + Math.abs(Math.sin(turn)) * KINDS[kind].wide) / 2;
    const lineAt = (s: Slot, x: number) => {
      const slope = Math.abs(Math.cos(s.turn)) > 0.35 ? Math.tan(s.turn) : 0;
      return s.y + slope * Math.max(-reachX(s), Math.min(reachX(s), x - s.x));
    };
    seen.sort((a, b) => a.y - b.y);
    const before = seen.map(() => 0);
    const after: number[][] = seen.map(() => []);
    for (let i = 0; i < seen.length; i++) {
      for (let j = i + 1; j < seen.length && seen[j].y - seen[i].y < 2.6; j++) {
        const [a, b] = [seen[i], seen[j]];
        const [left, right] = [Math.max(a.x - reachX(a), b.x - reachX(b)), Math.min(a.x + reachX(a), b.x + reachX(b))];
        if (right < left) continue;
        const x = (left + right) / 2;
        const [first, then] = lineAt(a, x) <= lineAt(b, x) ? [i, j] : [j, i];
        after[first].push(then);
        before[then]++;
      }
    }
    const order: number[] = [];
    const waiting = new Set(seen.keys());
    while (waiting.size) {
      let next = -1;
      for (const i of waiting) if (!before[i]) {
        next = i;
        break;
      }
      if (next < 0) next = waiting.values().next().value as number;
      waiting.delete(next);
      order.push(next);
      for (const j of after[next]) before[j]--;
    }

    const shade = withAlpha(ink, look.night ? 0.42 : 0.2);
    ctx.fillStyle = shade;
    ctx.beginPath();
    for (const { kind, x, y, turn } of seen) {
      const { long, wide } = KINDS[kind];
      if (kind > 6) {
        ctx.moveTo(x + 0.05 + long * 0.55, y * GROUND + 0.05);
        ctx.ellipse(x + 0.05, y * GROUND + 0.05, long * 0.55, wide * 0.3 + 0.02, 0, 0, TAU);
        continue;
      }
      const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
      [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([a, b], i) => {
        const [f, s] = [(a * long) / 2.08, (b * wide) / 2];
        const point: Dot = [x + f * cos - s * sin + 0.07, (y + f * sin + s * cos) * GROUND + 0.035];
        if (i) ctx.lineTo(...point);
        else ctx.moveTo(...point);
      });
      ctx.closePath();
    }
    ctx.fill();

    const folkOf = (own: Rand) => (): Folk => {
      const [skinRoll, hairRoll, topRoll, lowRoll] = rolls(own, 4);
      const skin = pick(look.skins.slice(look.single ? 0 : 1), skinRoll);
      const top = distinct(skin, [pick(colors, topRoll), ...colors, pale], 80);
      return { skin, hair: pick(look.hairs.slice(0, 2), hairRoll), top, low: distinct(top, [pick(withoutColor(colors, top), lowRoll), pale, ink], 70) };
    };
    for (const index of order) {
      const { kind, x, y, turn, own } = seen[index];
      const [bodyRoll, secondRoll, thirdRoll, seatRoll, honk, look2, more] = rolls(own, 7);
      const body = distinct(street, [pick(colors, bodyRoll), ...colors, ink, pale], 75);
      const second = distinct(body, [pick([...withoutColor(colors, body), pale], secondRoll), pale, ...colors, ink], 100);
      const third = distinct(second, [pick(colors, thirdRoll), pale, ...colors, ink].filter((color) => color !== body), 90);
      const folk = folkOf(own);
      // The horn sends its waves along the street, where there is room for them.
      const front = KINDS[kind].long / 2 + 0.03;
      const blast: Slot = { kind: 8, x: x + Math.cos(turn) * (front + 0.16), y: y + Math.sin(turn) * (front + 0.16), turn };
      const soundHorn = () => {
        if (kind > 4 || honk > 0.9 || seen.some((other, i) => i !== index && Math.abs(other.x - x) < 3 && Math.abs(other.y - y) < 3 && collide(blast, other, 0))) return;
        const color = distinct(street, [third, second, ...colors], 90);
        pen.at(x, y * GROUND, 1, (here) => new Stage(here, turn).plane([front, 0, kind < 2 ? 0.3 : 0.24], [1, 0, 0], [0, 1, 0], (wave) => {
          for (const [k, r] of [0.1, 0.19, 0.28].entries()) {
            wave.arc(ink, 0.05 - k * 0.006, 0, 0, r, -0.62, 0.62);
            wave.arc(color, 0.028 - k * 0.003, 0, 0, r, -0.62, 0.62);
          }
        }));
      };
      const away = Math.sin(turn) < 0;
      if (away) soundHorn();
      pen.at(x, y * GROUND, 1, (here) => {
        if (kind < VEHICLES.length) {
          VEHICLES[kind](new Stage(here, turn), { body, second, third, glass, seat: distinct(second, [pick(colors, seatRoll), ...colors], 80), own: forkRand(own), cargo, folk });
          return;
        }
        const mirror = Math.cos(turn) < 0;
        if (kind === 7) here.at(0, 0.08, 0.66, (cow) => drawCow(cow, look.single ? pick([pale, look.brights[2]], look2) : pick([pale, lerpColor(pale, near(look, 25, 0.5), 0.35), near(look, 25, 0.42)], look2), body, second, more < 0.35), 0, mirror, 0.024);
        else if (kind === 8) here.at(0, 0.06, 0.66, (walker) => {
          const { skin, hair, top, low } = folk();
          const basket = look2 < 0.42;
          const wave = more < 0.5;
          drawPerson(walker, { skin, hair, top, low, trim: distinct(top, [pale, ink], 60), shoe: ink, skirt: seatRoll < 0.55, style: Math.floor(honk * 8) }, {
            hip: [0, -0.5],
            neck: [0, -0.8],
            face: 1,
            legs: [[[-0.06, -0.27], [-0.14, -0.05]], [[0.09, -0.28], [0.12, -0.03]]],
            arms: basket ? [[[-0.16, -0.86], [-0.11, -1.0]], [[0.12, -0.66], [0.17, -0.52]]] : [[[-0.12, -0.66], [-0.15, -0.52]], wave ? [[0.17, -0.86], [0.22, -1.04]] : [[0.13, -0.66], [0.2, -0.56]]],
          }, basket ? { head: (head) => {
            head.form(near(look, 38, 0.66), (c) => {
              c.moveTo(-0.15, -0.17);
              c.lineTo(0.15, -0.17);
              c.quadraticCurveTo(0.12, -0.07, 0.06, -0.065);
              c.lineTo(-0.06, -0.065);
              c.quadraticCurveTo(-0.12, -0.07, -0.15, -0.17);
            });
            for (let i = 0; i < 5; i++) {
              const [bx, by] = [-0.11 + i * 0.055, -0.185 - (i % 2) * 0.03];
              if (more < 0.6) petals(head, bx, by, 0.05, i % 2 ? body : second, near(look, 48, 0.82), 6);
              else head.ball(i % 2 ? body : second, bx, by, 0.036, undefined, 0, 0.012);
            }
          } } : undefined);
        }, 0, mirror, 0.026);
        else if (kind === 9) here.at(0, 0.05, 0.46, (dog) => drawDog(dog, pick([...look.hairs.slice(1), pale], look2), pick([pale, look.hairs[0]], more)), 0, mirror, 0.035);
        else here.at(0, 0.03, 0.13, (hen) => drawHen(hen, pick([pale, near(look, 25, 0.45), look.hairs[look.hairs.length - 1]], look2)), 0, mirror, 0.1);
      });
      if (!away) soundHorn();
    }
    ctx.restore();
  },
};
