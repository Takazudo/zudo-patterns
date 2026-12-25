import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';


const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'coilSize', label: 'Coil Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'sparks', label: 'Sparks', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'staff', label: 'Staff', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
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
    hairs: warm ? ['#cdc7bf', '#6b4027', '#a3a6ab', '#b06a35', '#d9a24e'] : tones([0.5, 0.3, 0.9]),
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
    /** Changes every plain colour, for things that stand in the dark */
    readonly tone: (color: string) => string = (color) => color,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, tone } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, tone));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, tone } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = tone(edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink));
      ctx.stroke();
    }
    ctx.fillStyle = typeof color === 'string' ? tone(color) : color;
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
    const { ctx, look, pixel, tone } = this;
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
    if (rim > 0) {
      ctx.fillStyle = tone(deep(look, color, 0.72));
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = tone(color);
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
    ctx.strokeStyle = this.tone(color);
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


// ── The machines, one unit tall on y = 0; sparks leave from (0, -0.94) ─────────

const steelOf = ({ pale, ink }: Look) => lerpColor(pale, ink, 0.24);
const on = (r: number, turn: number, x = 0, y = 0): Dot => [x + Math.cos(turn) * r, y + Math.sin(turn) * r];

/** Wire wound around a column: `wide` below, `narrow` above */
function drawWinding(pen: Pen, color: string, low: number, high: number, wide: number, narrow: number) {
  const { look } = pen;
  pen.poly(color, [[-wide, low], [-narrow, high], [narrow, high], [wide, low]]);
  const turns = Math.min(30, Math.max(8, Math.floor((low - high) * pen.pixel / 5)));
  const across = (t: number) => mix(wide, narrow, t);
  pen.stroke(deep(look, color, 0.42), 0.006, (c) => {
    for (let i = 1; i < turns; i++) {
      const t = i / turns;
      const [w, y] = [across(t), mix(low, high, t)];
      c.moveTo(-w, y);
      c.quadraticCurveTo(0, y + 0.018, w, y);
    }
  });
  pen.poly(light(look, color, 0.55), [[-wide * 0.62, low], [-narrow * 0.62, high], [-narrow * 0.34, high], [-wide * 0.34, low]], 0);
  pen.poly(deep(look, color, 0.34), [[wide * 0.7, low], [narrow * 0.7, high], [narrow, high], [wide, low]], 0);
}
/** A smooth metal ring that lies flat, seen a little from above */
function drawRingTop(pen: Pen, y: number, rx: number, ry: number) {
  const { look } = pen;
  const steel = steelOf(look);
  pen.ball(steel, 0, y, rx, ry);
  pen.form(deep(look, steel, 0.34), (c) => {
    c.ellipse(0, y, rx, ry, 0, 0.1, Math.PI - 0.1);
    c.quadraticCurveTo(0, y + ry * 0.75, rx, y + ry * 0.1);
  }, 0);
  pen.ball(deep(look, steel, 0.62), 0, y - ry * 0.36, rx * 0.5, ry * 0.32);
  pen.stroke(look.pale, ry * 0.2, (c) => c.ellipse(0, y - ry * 0.08, rx * 0.82, ry * 0.62, 0, Math.PI * 1.08, Math.PI * 1.5));
}
/** Ribbed porcelain */
function drawInsulator(pen: Pen, color: string, low: number, high: number, wide: number) {
  const ribs = Math.round((low - high) / 0.045);
  pen.box(color, -wide * 0.5, high, wide, low - high);
  for (let i = 0; i < ribs; i++) {
    const y = low - ((i + 0.5) / ribs) * (low - high);
    pen.ball(i % 2 ? color : light(pen.look, color, 0.4), 0, y, wide, 0.021);
  }
}
function drawCabinet(pen: Pen, wood: string, trim: string, wide: number, tall: number) {
  const { look } = pen;
  pen.box(wood, -wide, -tall, wide * 2, tall - 0.015, 0.012);
  pen.flat(light(look, wood, 0.35), -wide + 0.012, -tall + 0.01, wide * 2 - 0.024, 0.014);
  for (const s of [-1, 1]) {
    pen.box(deep(look, wood, 0.3), s * wide * 0.78 - 0.02, -0.025, 0.04, 0.025);
    pen.ball(trim, s * wide * 0.62, -tall * 0.5, 0.018);
  }
  pen.ball(look.pale, 0, -tall * 0.5, 0.045);
  pen.arc(look.ink, 0.007, 0, -tall * 0.46, 0.03, Math.PI * 1.1, Math.PI * 1.9);
  pen.line(near(look, 6, 0.45), 0.009, [0, -tall * 0.4], [0.022, -tall * 0.66]);
}
interface Kit {
  copper: string;
  wood: string;
  trim: string;
  glaze: string;
}
const COILS: readonly ((pen: Pen, kit: Kit) => void)[] = [
  // Tall column under a ring
  (pen, { copper, wood, trim, glaze }) => {
    drawCabinet(pen, wood, trim, 0.21, 0.15);
    drawWinding(pen, copper, -0.2, -0.86, 0.085, 0.085);
    for (let i = 0; i < 4; i++) pen.stroke(i % 2 ? copper : light(pen.look, copper, 0.3), 0.022, (c) => c.ellipse(0, -0.18 - i * 0.03, 0.2 - i * 0.012, 0.036, 0, 0, Math.PI));
    for (const s of [-1, 1]) pen.limb(glaze, [[s * 0.2, -0.15], [s * 0.18, -0.29]], [0.014, 0.014]);
    pen.box(trim, -0.1, -0.88, 0.2, 0.03, 0.01);
    drawRingTop(pen, -0.94, 0.24, 0.074);
  },
  // Ribbed porcelain and a big ball
  (pen, { copper, wood, trim, glaze }) => {
    drawCabinet(pen, wood, trim, 0.18, 0.13);
    drawInsulator(pen, glaze, -0.13, -0.36, 0.085);
    drawWinding(pen, copper, -0.36, -0.72, 0.11, 0.11);
    for (const y of [-0.37, -0.73]) pen.box(trim, -0.13, y, 0.26, 0.026, 0.01);
    drawInsulator(pen, glaze, -0.73, -0.82, 0.05);
    const steel = steelOf(pen.look);
    pen.ball(steel, 0, -0.93, 0.125);
    pen.form(deep(pen.look, steel, 0.34), (c) => {
      c.arc(0, -0.93, 0.125, 0.1, 2.5);
      c.quadraticCurveTo(0.03, -0.86, 0.124, -0.92);
    }, 0);
    pen.arc(pen.look.pale, 0.02, 0, -0.93, 0.085, Math.PI * 1.05, Math.PI * 1.45);
  },
  // A cone of wire under two rings
  (pen, { copper, wood, trim, glaze }) => {
    drawCabinet(pen, wood, trim, 0.24, 0.12);
    for (const s of [-1, 1]) pen.at(s * 0.2, 0, 1, (foot) => drawInsulator(foot, glaze, -0.12, -0.26, 0.03));
    drawWinding(pen, copper, -0.17, -0.78, 0.17, 0.05);
    pen.box(trim, -0.2, -0.19, 0.4, 0.03, 0.01);
    drawRingTop(pen, -0.81, 0.17, 0.052);
    pen.box(trim, -0.02, -0.92, 0.04, 0.1);
    drawRingTop(pen, -0.95, 0.2, 0.058);
  },
];

// ── The staff and their things; people are one unit tall on y = 0 ─────────

interface Duty {
  wear: Wear;
  kit: Kit;
  hues: string[];
  glow: string;
  roll: number;
}
interface Post {
  /** The metal that draws the spark */
  tip: Dot;
  draw: (pen: Pen, duty: Duty) => void;
}
/** Hair that stands on end, and goggles with tinted glass */
function drawCharge(pen: Pen, { hair }: Wear, face: number, glow: string) {
  const { look } = pen;
  const spikes = 11;
  pen.form(hair, (c) => {
    c.moveTo(-0.07, 0.02);
    for (let i = 0; i < spikes; i++) {
      const turn = Math.PI * 0.96 + (i / (spikes - 1)) * Math.PI * 1.08;
      c.lineTo(...on(0.165 + (i % 3) * 0.022, turn));
      if (i < spikes - 1) c.lineTo(...on(0.1, turn + 0.17));
    }
    c.lineTo(0.07, 0.02);
    c.quadraticCurveTo(0.04, -0.04, face * 0.03, -0.038);
    c.quadraticCurveTo(-0.04, -0.034, -0.07, 0.02);
  });
  const brass = near(look, 42, 0.62);
  const lens = toned(look, glow, 0.36);
  pen.line(look.ink, 0.018, [-0.07, 0.0], [0.07, 0.0]);
  for (const s of [-1, 1]) {
    const x = face * 0.018 + s * 0.029;
    pen.ball(brass, x, 0.004, 0.028);
    pen.disc(lens, x, 0.004, 0.02);
    pen.line(look.pale, 0.007, [x - 0.01, 0.008], [x + 0.005, -0.007]);
  }
}
const inCoat = (pen: Pen, wear: Wear, stance: Stance, glow: string, coat = true) =>
  drawPerson(pen, wear, stance, {
    head: (head) => drawCharge(head, wear, stance.face, glow),
    torso: (chest) => {
      if (!coat) return;
      chest.poly(wear.top, [[-0.068, 0.26], [-0.105, 0.53], [-0.012, 0.52], [0, 0.34], [0.012, 0.52], [0.105, 0.53], [0.068, 0.26]]);
      chest.line(deep(chest.look, wear.top, 0.4), 0.007, [0, 0.03], [0, 0.34]);
      chest.poly(wear.low, [[-0.03, 0.0], [0.03, 0.0], [0, 0.08]], 0);
      for (const y of [0.13, 0.2, 0.27]) chest.disc(chest.look.ink, 0.014, y, 0.007);
      chest.box(light(chest.look, wear.top, 0.3), 0.025, 0.1, 0.034, 0.04, 0.004, 0.005);
    },
  });
const STAND: Stance = {
  hip: [0, -0.48],
  neck: [0.01, -0.79],
  legs: [[[-0.03, -0.26], [-0.05, -0.036]], [[0.05, -0.26], [0.05, -0.036]]],
  arms: [[[-0.12, -0.64], [-0.1, -0.5]], [[0.13, -0.64], [0.1, -0.5]]],
  face: 1,
};
/** A polished ball on a pole that is well earthed */
function drawPole(pen: Pen, x: number, tall: number, foot: string) {
  const steel = steelOf(pen.look);
  pen.poly(foot, [[x - 0.13, 0], [x - 0.05, -0.09], [x + 0.05, -0.09], [x + 0.13, 0]]);
  pen.limb(steel, [[x, -0.08], [x, -tall + 0.05]], [0.016, 0.013]);
  pen.ball(steel, x, -tall, 0.062);
  pen.arc(pen.look.pale, 0.014, x, -tall, 0.038, Math.PI, Math.PI * 1.5);
}
function drawTube(pen: Pen, a: Dot, b: Dot, glow: string) {
  const { look } = pen;
  pen.line(withAlpha(glow, 0.35), 0.13, a, b);
  pen.limb(look.pale, [a, b], [0.024, 0.024]);
  pen.line(light(look, glow, 0.3), 0.022, between(a, b, 0.08), between(a, b, 0.92));
  for (const [from, to] of [[0, 0.08], [0.92, 1]]) pen.limb(steelOf(look), [between(a, b, from), between(a, b, to)], [0.028, 0.028]);
}
function drawJar(pen: Pen, x: number, y: number, size: number, foil: string) {
  const { look } = pen;
  pen.at(x, y, size, (jar) => {
    jar.limb(steelOf(look), [[0, -0.7], [0, -1.12]], [0.03, 0.03]);
    jar.box(light(look, foil, 0.72), -0.27, -0.82, 0.54, 0.82, 0.08);
    jar.box(foil, -0.27, -0.46, 0.54, 0.46, [0, 0, 0.08, 0.08]);
    jar.flat(look.pale, -0.2, -0.76, 0.06, 0.66, 0.03);
    jar.box(near(look, 28, 0.45), -0.2, -0.9, 0.4, 0.12, 0.03);
    jar.ball(steelOf(look), 0, -1.2, 0.1);
  }, 0, false, 0.05);
}
const POSTS: readonly Post[] = [
  // Writes it all down
  {
    tip: [0.44, -1.22],
    draw: (pen, { wear, kit, glow }) => {
      drawPole(pen, 0.44, 1.22, kit.wood);
      inCoat(pen, wear, { ...STAND, hip: [-0.1, -0.48], neck: [-0.09, -0.79], legs: [[[-0.13, -0.26], [-0.15, -0.036]], [[-0.05, -0.26], [-0.05, -0.036]]], arms: [[[0.0, -0.6], [0.12, -0.62]], [[0.03, -0.62], [0.15, -0.7]]] }, glow);
      pen.at(0.2, -0.64, 1, (board) => {
        board.box(kit.wood, -0.09, -0.13, 0.18, 0.25, 0.01);
        board.box(pen.look.pale, -0.074, -0.105, 0.148, 0.21, 0.004, 0);
        for (const [y, w] of [[-0.07, 0.11], [-0.045, 0.08], [-0.02, 0.1]]) board.line(pen.look.ink, 0.008, [-0.055, y], [-0.055 + w, y]);
        board.curve(glow, 0.012, [[-0.05, 0.07], [-0.02, 0.02], [0.0, 0.07], [0.05, 0.02]]);
        board.box(steelOf(pen.look), -0.03, -0.145, 0.06, 0.03, 0.008);
      }, 0.12);
      pen.ball(wear.skin, 0.14, -0.7, 0.024);
      pen.limb(near(pen.look, 46, 0.75), [[0.12, -0.78], [0.19, -0.66]], [0.01, 0.006]);
    },
  },
  // Under an umbrella with a brass point; a chain leads down to earth
  {
    tip: [0.08, -1.5],
    draw: (pen, { wear, hues, kit, glow }) => {
      const { look } = pen;
      const steel = steelOf(look);
      pen.limb(steel, [[0.08, -0.6], [0.08, -1.48]], [0.012, 0.01]);
      pen.curve(steel, 0.016, [[0.52, -1.0], [0.56, -0.6], [0.5, -0.2], [0.54, 0]]);
      pen.poly(kit.trim, [[0.47, 0], [0.5, -0.06], [0.58, -0.06], [0.61, 0]]);
      inCoat(pen, wear, { ...STAND, arms: [[[-0.13, -0.66], [-0.2, -0.56]], [[0.13, -0.66], [0.09, -0.76]]], face: 0 }, glow);
      pen.form(hues[0], (c) => {
        c.moveTo(-0.38, -1.0);
        c.bezierCurveTo(-0.34, -1.52, 0.5, -1.52, 0.54, -1.0);
        for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.425 - i * 0.23, -1.1, 0.31 - i * 0.23, -1.0);
        c.closePath();
      });
      for (const [x, k] of [[-0.15, -0.09], [0.31, 0.25]]) pen.form(light(look, hues[0], 0.4), (c) => {
        c.moveTo(0.08, -1.385);
        c.quadraticCurveTo(k - 0.06, -1.3, x - 0.0, -1.0);
        c.quadraticCurveTo((x + 0.08) / 2 + (x > 0 ? 0.01 : 0), -1.1, 0.08, -1.0);
        c.closePath();
      }, 0.006);
      pen.limb(near(look, 44, 0.75), [[0.08, -1.37], [0.08, -1.5]], [0.022, 0.01]);
      pen.ball(wear.skin, 0.085, -0.76, 0.028);
    },
  },
  // Flies a kite with a key on its string
  {
    tip: [0.42, -1.5],
    draw: (pen, { wear, hues, kit, glow }) => {
      const { look } = pen;
      pen.curve(look.pale, 0.01, [[0.06, -0.92], [0.2, -1.0], [0.34, -1.2], [0.42, -1.42]]);
      inCoat(pen, wear, { ...STAND, hip: [-0.16, -0.48], neck: [-0.17, -0.79], legs: [[[-0.2, -0.26], [-0.26, -0.036]], [[-0.1, -0.26], [-0.08, -0.036]]], arms: [[[-0.04, -0.74], [0.08, -0.82]], [[-0.02, -0.78], [0.07, -0.92]]] }, glow);
      pen.at(0.42, -1.5, 1, (kite) => {
        kite.poly(hues[1], [[0, -0.24], [0.17, 0], [0, 0.26], [-0.17, 0]]);
        kite.poly(light(look, hues[1], 0.45), [[0, -0.24], [0.17, 0], [0, 0]], 0);
        kite.poly(deep(look, hues[1], 0.3), [[0, 0], [0, 0.26], [-0.17, 0]], 0);
        kite.disc(look.pale, 0, 0, 0.035);
        kite.curve(hues[0], 0.016, [[0, 0.26], [0.1, 0.38], [0.0, 0.5], [0.1, 0.62]]);
        for (const [x, y] of [[0.08, 0.36], [0.02, 0.5], [0.09, 0.61]]) kite.poly(hues[2], [[x - 0.06, y - 0.035], [x + 0.06, y + 0.035], [x + 0.06, y - 0.035], [x - 0.06, y + 0.035]], 0.006);
      }, 0.3);
      pen.arc(near(look, 44, 0.75), 0.016, 0.21, -0.98, 0.026, 0, TAU);
      pen.line(near(look, 44, 0.75), 0.016, [0.215, -0.955], [0.235, -0.87], [0.26, -0.876]);
      pen.box(kit.wood, 0.02, -0.955, 0.1, 0.05, 0.02);
    },
  },
  // Safe in a cage with a cup of tea
  {
    tip: [0, -1.46],
    draw: (pen, { wear, kit, hues, glow }) => {
      const { look } = pen;
      const steel = steelOf(look);
      const bar = (x: number) => pen.stroke(steel, 0.017, (c) => {
        c.moveTo(x * 0.46, -0.06);
        c.lineTo(x * 0.46, -0.98);
        c.quadraticCurveTo(x * 0.44, -1.28, 0, -1.36);
      });
      for (const x of [-0.75, -0.25, 0.25, 0.75]) bar(x);
      pen.limb(kit.wood, [[-0.1, -0.28], [-0.12, -0.05]], [0.016, 0.014]);
      pen.box(kit.wood, -0.2, -0.32, 0.24, 0.045, 0.012);
      inCoat(pen, wear, { ...STAND, hip: [-0.07, -0.36], neck: [-0.08, -0.67], legs: [[[0.12, -0.35], [0.1, -0.08]], [[0.15, -0.33], [0.17, -0.08]]], arms: [[[0.0, -0.5], [0.13, -0.5]], [[0.04, -0.52], [0.15, -0.6]]] }, glow);
      pen.box(hues[0], 0.15, -0.67, 0.085, 0.07, [0, 0, 0.03, 0.03]);
      pen.ball(look.pale, 0.19, -0.67, 0.045, 0.012);
      for (const x of [0.17, 0.205]) pen.curve(look.pale, 0.009, [[x, -0.71], [x + 0.018, -0.75], [x, -0.79]]);
      for (const x of [-1, -0.5, 0, 0.5, 1]) if (x !== 0) bar(x);
      for (const y of [-0.08, -0.55, -0.98]) pen.box(steel, -0.47, y, 0.94, 0.035, 0.012);
      pen.box(kit.trim, -0.5, -0.06, 1, 0.06, 0.015);
      pen.arc(steel, 0.022, 0, -1.4, 0.045, 0, TAU);
    },
  },
  // Pulls the great switch
  {
    tip: [0.36, -1.32],
    draw: (pen, { wear, kit, hues, glow }) => {
      const { look } = pen;
      pen.limb(steelOf(look), [[0.36, -0.95], [0.36, -1.28]], [0.016, 0.014]);
      pen.ball(steelOf(look), 0.36, -1.32, 0.06);
      pen.box(kit.wood, 0.1, -0.98, 0.5, 0.98, 0.02);
      pen.box(kit.glaze, 0.14, -0.94, 0.42, 0.62, 0.015);
      for (const [x, y, turn] of [[0.23, -0.82, -2.2], [0.45, -0.82, -0.9]]) {
        pen.ball(look.pale, x, y, 0.075);
        pen.arc(look.ink, 0.01, x, y + 0.01, 0.05, Math.PI * 1.1, Math.PI * 1.9);
        pen.line(near(look, 6, 0.45), 0.013, [x, y + 0.02], on(0.052, turn, x, y + 0.02));
      }
      for (let i = 0; i < 4; i++) pen.ball(i % 2 ? hues[1] : glow, 0.2 + i * 0.1, -0.68, 0.022);
      for (const y of [-0.46, -0.6]) pen.box(steelOf(look), 0.27, y, 0.12, 0.04, 0.008);
      inCoat(pen, wear, { ...STAND, hip: [-0.18, -0.46], neck: [-0.24, -0.76], legs: [[[-0.24, -0.24], [-0.32, -0.036]], [[-0.08, -0.26], [-0.04, -0.036]]], arms: [[[-0.08, -0.62], [0.08, -0.6]], [[-0.1, -0.68], [0.1, -0.68]]] }, glow);
      pen.limb(steelOf(look), [[0.33, -0.44], [0.12, -0.64]], [0.017, 0.017]);
      pen.limb(near(look, 6, 0.45), [[0.15, -0.6], [0.07, -0.69]], [0.026, 0.026]);
      pen.ball(wear.skin, 0.1, -0.66, 0.027);
    },
  },
  // Glass tubes that light up in the hand
  {
    tip: [-0.42, -1.12],
    draw: (pen, { wear, kit, hues, glow }) => {
      drawPole(pen, -0.42, 1.12, kit.wood);
      drawTube(pen, [-0.22, -0.5], [-0.24, -1.08], hues[0]);
      inCoat(pen, wear, { ...STAND, hip: [0.08, -0.48], neck: [0.09, -0.79], legs: [[[0.03, -0.26], [0.0, -0.036]], [[0.14, -0.26], [0.16, -0.036]]], arms: [[[-0.08, -0.72], [-0.22, -0.78]], [[0.24, -0.7], [0.36, -0.82]]], face: 0 }, glow);
      drawTube(pen, [0.32, -0.54], [0.42, -1.12], glow);
      pen.ball(wear.skin, 0.365, -0.81, 0.026);
    },
  },
  // The cat of the house, on a stool with glass feet
  {
    tip: [0.36, -1.02],
    draw: (pen, { wear, kit, hues, glow }) => {
      const { look } = pen;
      drawPole(pen, 0.36, 1.02, kit.trim);
      for (const x of [-0.3, 0.06]) {
        pen.limb(kit.wood, [[x, -0.36], [x, -0.1]], [0.022, 0.02]);
        pen.ball(light(look, kit.glaze, 0.4), x, -0.05, 0.045, 0.05);
      }
      pen.box(hues[0], -0.36, -0.42, 0.48, 0.07, 0.03);
      const fur = wear.hair;
      const fluffy = (x: number, y: number, rx: number, ry: number, spikes: number) => pen.poly(fur, Array.from({ length: spikes * 2 }, (_, i) => {
        const turn = (i / (spikes * 2)) * TAU;
        const r = i % 2 ? 0.76 : 1.06;
        return [x + Math.cos(turn) * rx * r, y + Math.sin(turn) * ry * r] as const;
      }));
      pen.limb(fur, [[-0.24, -0.5], [-0.4, -0.62], [-0.38, -0.84]], [0.04, 0.05, 0.04]);
      fluffy(-0.38, -0.84, 0.1, 0.13, 9);
      fluffy(-0.11, -0.6, 0.2, 0.22, 15);
      for (const x of [-0.18, -0.03]) pen.limb(fur, [[x, -0.52], [x, -0.44]], [0.045, 0.045]);
      for (const s of [-1, 1]) pen.poly(fur, [[-0.09 + s * 0.13, -0.84], [-0.09 + s * 0.15, -1.04], [-0.09 + s * 0.03, -0.94]]);
      fluffy(-0.09, -0.83, 0.16, 0.15, 13);
      for (const s of [-1, 1]) {
        pen.ball(look.pale, -0.08 + s * 0.055, -0.85, 0.04);
        pen.disc(look.ink, -0.07 + s * 0.055, -0.85, 0.018);
      }
      pen.disc(near(look, 8, 0.62), -0.08, -0.785, 0.018, 0.013);
      pen.disc(glow, -0.1, -0.68, 0.024);
    },
  },
  // Jars that store the charge
  {
    tip: [0.04, -1.03],
    draw: (pen, { kit, hues, glow }) => {
      const { look } = pen;
      for (const x of [-0.42, 0.42]) pen.limb(kit.wood, [[x * 0.95, -0.4], [x, 0]], [0.026, 0.02]);
      pen.box(kit.wood, -0.52, -0.44, 1.04, 0.055, 0.012);
      pen.box(deep(look, kit.wood, 0.25), -0.44, -0.385, 0.88, 0.09);
      drawJar(pen, -0.32, -0.44, 0.34, hues[0]);
      drawJar(pen, 0.04, -0.44, 0.45, hues[1]);
      drawJar(pen, 0.36, -0.44, 0.3, hues[2]);
      pen.curve(near(look, 28, 0.6), 0.016, [[-0.32, -0.84], [-0.2, -0.72], [0.04, -0.98]]);
      pen.box(glow, -0.2, -0.17, 0.16, 0.17, 0.01);
      pen.box(hues[2], 0.02, -0.13, 0.2, 0.13, 0.01);
    },
  },
  // A glass globe full of threads of light
  {
    tip: [0, -1.24],
    draw: (pen, { kit, hues, glow, roll }) => {
      const { look } = pen;
      pen.poly(kit.wood, [[-0.22, 0], [-0.13, -0.42], [0.13, -0.42], [0.22, 0]]);
      pen.box(kit.trim, -0.18, -0.48, 0.36, 0.08, 0.02);
      pen.ball(deep(look, near(look, 270, 0.3), 0.35), 0, -0.82, 0.36);
      for (let i = 0; i < 9; i++) {
        const turn = roll + (i / 9) * TAU;
        const bend = Math.sin(i * 4.1) * 0.35;
        pen.curve(i % 2 ? glow : light(look, glow, 0.6), 0.016, [[0, -0.82], on(0.14, turn + bend, 0, -0.82), on(0.24, turn - bend * 0.6, 0, -0.82), on(0.33, turn, 0, -0.82)]);
      }
      pen.ball(hues[1], 0, -0.82, 0.065);
      pen.limb(steelOf(look), [[0, -0.5], [0, -0.74]], [0.02, 0.02]);
      pen.arc(withAlpha(look.pale, 0.7), 0.026, 0, -0.82, 0.29, Math.PI * 1.05, Math.PI * 1.45);
      pen.ball(steelOf(look), 0, -1.21, 0.055);
    },
  },
  // Light climbs between two rods
  {
    tip: [-0.3, -1.2],
    draw: (pen, { kit, glow, hues }) => {
      const { look } = pen;
      pen.box(kit.wood, -0.32, -0.2, 0.64, 0.2, 0.02);
      for (const s of [-1, 1]) pen.at(s * 0.13, 0, 1, (foot) => drawInsulator(foot, kit.glaze, -0.2, -0.36, 0.05));
      const half = (y: number) => 0.05 + (-y - 0.36) * 0.3;
      for (const [y, tall] of [[-0.5, 0.05], [-0.68, 0.08], [-0.88, 0.12], [-1.08, 0.16]]) {
        const w = half(y);
        const arc: Dot[] = [[-w, y], [-w * 0.45, y - tall * 0.8], [0.02, y - tall * 0.65], [w * 0.4, y - tall], [w, y]];
        pen.curve(withAlpha(glow, 0.4), 0.07, arc);
        pen.line(light(look, glow, 0.6), 0.022, ...arc);
      }
      for (const s of [-1, 1]) {
        pen.limb(steelOf(look), [[s * 0.05, -0.36], [s * 0.3, -1.2]], [0.016, 0.013]);
        pen.ball(hues[0], s * 0.13, -0.1, 0.03);
      }
    },
  },
];

// ── Sparks ─────────

/** A jagged way from one place to another, 2^depth steps long */
function jag(a: Dot, b: Dot, rand: Rand, depth = 5, rough = 0.2): Dot[] {
  let way: Dot[] = [a, b];
  let swing = Math.hypot(b[0] - a[0], b[1] - a[1]) * rough;
  for (let level = 0; level < depth; level++) {
    const next: Dot[] = [way[0]];
    for (let i = 1; i < way.length; i++) {
      const [p, q] = [way[i - 1], way[i]];
      const long = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      const off = (rand() - 0.5) * 2 * swing;
      next.push([(p[0] + q[0]) / 2 - ((q[1] - p[1]) / long) * off, (p[1] + q[1]) / 2 + ((q[0] - p[0]) / long) * off], q);
    }
    way = next;
    swing *= 0.54;
  }
  return way;
}
interface Bolt {
  way: Dot[];
  /** 1 for the way that arrives, less for those that die in the air */
  power: number;
  hue: string;
}
/** The spark that arrives, and the branches that lose their way */
function strike(a: Dot, b: Dot, rand: Rand, hue: string, branches: number): Bolt[] {
  const main = jag(a, b, rand);
  const far = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const bolts: Bolt[] = [];
  // Branches stay above the heads of the staff
  const low = Math.max(a[1], b[1]) + 0.02;
  const above = ([x, y]: Dot): Dot => [x, y > low ? low - (y - low) * 0.8 : y];
  for (let k = 0; k < 6; k++) {
    const [where, side, long, bend, side2, sub] = rolls(rand, 6);
    const start = main[3 + Math.floor((k + where) * 4)];
    const heading = Math.atan2(b[1] - a[1], b[0] - a[0]) + (side < 0.5 ? -1 : 1) * (0.45 + bend * 0.7);
    const end = above(on(far * (0.16 + long * 0.24), heading, ...start));
    const way = jag(start, end, rand, 3, 0.24);
    const fork = above(on(far * (0.07 + sub * 0.1), heading + (side2 < 0.5 ? -0.8 : 0.8), ...way[4]));
    const twig = jag(way[4], fork, rand, 2, 0.24);
    if (k < branches) bolts.push({ way, power: 0.55, hue }, { way: twig, power: 0.35, hue });
  }
  return [...bolts, { way: main, power: 1, hue }];
}

// scheme-mode: semantic — a night room in every scheme; bg tints the light, foregrounds colour coils, sparks and staff
export const sparkCoilLaboratory: PatternGenerator = {
  name: 'spark-coil-laboratory',
  displayName: 'Spark Coil Laboratory',
  description:
    'A night laboratory where sparks leap from the ring tops of high voltage coils, branch and search their way to brass globes, a kite, an umbrella. Scientists with hair on end take notes, pull the switch or drink tea in a cage.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const coilSize = getParam(options, paramDefs, 'coilSize');
    const sparks = getParam(options, paramDefs, 'sparks');
    const staff = getParam(options, paramDefs, 'staff');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = Math.min(width, height) / granularity;
    const [slideX, slideY, firstCoil, firstPost, firstGlow, wallRoll] = rolls(forkRand(rand), 6);
    const coilAt = forkPlaces(rand);
    const postAt = forkPlaces(rand);
    const boltAt = forkPlaces(rand);
    const wrap = (value: number, count: number) => ((value % count) + count) % count;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const tall = 0.46 * coilSize;
    const [across, down] = [0.4 + tall * 0.56, tall + 0.16];
    const [offX, offY] = [(slideX - 0.5) * across, 0.42 + (slideY - 0.5) * 0.08];
    const colors = look.single ? [look.brights[0], pale, look.brights[2]] : look.brights;
    const wood = near(look, 26, 0.44);

    // The room in the dark, and where the sparks light it
    const mood = look.single ? look.brights[0] : nearestHue(colors, pick([225, 285, 170, 225], wallRoll));
    const dark = toned(look, lerpColor(ink, mood, 0.34), look.single ? 0.08 : 0.1);
    const half = toned(look, lerpColor(ink, mood, 0.42), look.single ? 0.17 : 0.2);
    const lit = toned(look, lerpColor(lerpColor(ink, mood, 0.48), bg, look.night ? 0 : 0.16), look.single ? 0.29 : 0.33);
    const cache = new Map<string, string>();
    const inShade = (color: string) => {
      if (!color.startsWith('#')) return color;
      const known = cache.get(color) ?? lerpColor(color, dark, 0.44);
      cache.set(color, known);
      return known;
    };
    const plain = new Pen(ctx, look, unit, 0.004);
    const shaded = new Pen(ctx, look, unit, 0.004, inShade);

    interface Place {
      row: number;
      col: number;
      x: number;
      y: number;
      glow: string;
      coil: number;
      post: number;
      scale: number;
      mirror: boolean;
      tip: Dot;
      top: Dot;
      globe: Dot;
    }
    const places: Place[] = [];
    const size = 0.262;
    const glows = look.single ? [look.brights[2], pale] : [...new Set([200, 285, 330, 45].map((hue) => toned(look, nearestHue(colors, hue), 0.74)))];
    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const shift = offX + wrap(row, 2) * across * 0.5;
      for (let col = Math.floor((-halfX - shift) / across) - 1; col <= Math.ceil((halfX - shift) / across) + 1; col++) {
        const [tallRoll] = rolls(coilAt(row, col), 1);
        const [there, kindRoll, mirrorRoll, hang] = rolls(postAt(row, col), 4);
        const [x, y] = [shift + col * across, offY + row * down];
        const serial = col * 3 + row * 2 + Math.floor(firstPost * 7);
        const post = there < staff * 1.04 ? wrap(serial, 7) : 7 + wrap(serial + Math.floor(kindRoll * 1.5), 3);
        const mirror = mirrorRoll < 0.5;
        const scale = tall * (0.9 + tallRoll * 0.12);
        const middle = x + across / 2;
        const { tip } = POSTS[post];
        places.push({ row, col, x, y, glow: glows[wrap(col + row * 2 + Math.floor(firstGlow * 4), glows.length)], coil: wrap(col + row + Math.floor(firstCoil * 3), 3), post, scale, mirror, tip: [middle + (mirror ? -tip[0] : tip[0]) * size, y + tip[1] * size], top: [x, y - scale * 0.95], globe: [x + (hang - 0.5) * 0.16, y - down + 0.105 + hang * 0.02] });
      }
    }

    // Pools of light with a restless edge
    const tracePools = (c: Ctx, grow: number, near2?: Dot) => {
      for (const { row, col, top, tip } of places) for (const [spot, r] of [[top, 0.15 + sparks * 0.1], [tip, 0.12 + sparks * 0.08]] as const) {
        if (near2 && (Math.abs(spot[0] - near2[0]) > across * 0.75 + r * grow || Math.abs(spot[1] - near2[1]) > down * 0.6 + r * grow)) continue;
        const edge = 30;
        for (let i = 0; i < edge; i++) {
          const turn = (i / edge) * TAU;
          const dot = on(r * grow * (1 + Math.sin(turn * 5 + row * 3 + col * 5) * 0.045 + Math.sin(turn * 8 + col * 2) * 0.03), turn, ...spot);
          if (i) c.lineTo(...dot);
          else c.moveTo(...dot);
        }
        c.closePath();
      }
    };
    plain.flat(dark, -halfX, -halfY, halfX * 2, halfY * 2);
    plain.form(half, (c) => tracePools(c, 1.4), 0);
    plain.form(lit, (c) => tracePools(c, 0.8), 0);
    // Bricks
    plain.stroke(withAlpha(ink, 0.3), 0.0035, (c) => {
      const [bw, bh] = [0.13, 0.058];
      for (let j = Math.floor(-halfY / bh); j * bh < halfY; j++) {
        c.moveTo(-halfX, j * bh);
        c.lineTo(halfX, j * bh);
        for (let i = Math.floor(-halfX / bw); i * bw < halfX; i++) {
          c.moveTo((i + wrap(j, 2) * 0.5) * bw, j * bh);
          c.lineTo((i + wrap(j, 2) * 0.5) * bw, (j + 1) * bh);
        }
      }
    });

    const tile = across / 6;
    const layFloor = (pen: Pen, { x, y }: Place) => {
      // Floor tiles, and the beam under them
      const floor = near(look, 210, 0.4);
      pen.flat(floor, x, y - 0.012, across + 0.002, 0.062);
      pen.form(light(look, floor, 0.4), (c) => {
        for (let i = 0; i < 6; i++) {
          c.moveTo(x + i * tile, y - 0.012);
          c.lineTo(x + (i + 0.5) * tile, y - 0.012);
          c.lineTo(x + (i + 0.4) * tile, y + 0.034);
          c.lineTo(x + (i - 0.1) * tile, y + 0.034);
          c.closePath();
        }
      }, 0);
      pen.flat(wood, x, y + 0.034, across + 0.002, 0.022);
      pen.line(deep(look, wood, 0.6), 0.004, [x, y + 0.034], [x + across, y + 0.034]);
      pen.line(deep(look, wood, 0.6), 0.004, [x, y + 0.056], [x + across, y + 0.056]);
    };
    const furnish = (pen: Pen, { row, col, x, y, coil, scale, globe, glow, post, mirror }: Place) => {
      const [, a, b, c, topRoll, lowRoll, skinRoll, hairRoll, roll] = rolls(coilAt(row, col), 9);
      // A brass globe on a chain
      pen.stroke(steelOf(look), 0.0055, (d) => {
        d.moveTo(globe[0], y - down + 0.05);
        d.lineTo(...globe);
      });
      const brass = near(look, 42, 0.66);
      pen.ball(brass, ...globe, 0.03);
      pen.arc(light(look, brass, 0.7), 0.006, ...globe, 0.019, Math.PI, Math.PI * 1.5);

      const kit: Kit = { copper: look.single ? look.brights[0] : near(look, pick([22, 45, 22, 160, 340], roll), 0.56), wood, trim: pick(colors, a), glaze: toned(look, pick(colors, b), 0.62) };
      pen.at(x, y, scale, (one) => COILS[coil](one, kit), 0, false, 0.0095);

      const coat = c < 0.7 ? pale : light(look, pick(colors, (c - 0.7) / 0.3), 0.5);
      const wear: Wear = { skin: pick(look.skins, skinRoll), hair: pick(look.hairs, hairRoll), top: coat, low: distinct(coat, [toned(look, pick(colors, lowRoll), 0.4), ...colors, ink], 90), trim: coat, shoe: toned(look, wood, 0.24), skirt: false, style: hairRoll < 0.4 ? 0 : hairRoll < 0.6 ? 2 : hairRoll < 0.8 ? 5 : 7 };
      const first = Math.floor(topRoll * colors.length);
      const hues = [0, 1, 2].map((i) => colors[(first + i * 2) % colors.length]);
      pen.at(x + across / 2, y, size, (one) => POSTS[post].draw(one, { wear, kit, hues, glow, roll }), 0, mirror, 0.0145);
    };
    // Everything once in the dark, and once more inside the pools of light around it
    for (const draw of [layFloor, furnish]) for (const place of places) {
      draw(shaded, place);
      plain.clip((c) => tracePools(c, 1.1, [place.x + across * 0.25, place.y - down * 0.4]), () => draw(plain, place));
    }

    // Every spark ends at metal
    const bolts: Bolt[] = [];
    const ends: { dot: Dot; hue: string }[] = [];
    for (const place of places) {
      const { row, col, top, glow, globe } = place;
      const left = places.find((one) => one.row === row && one.col === col - 1);
      const right = places.find((one) => one.row === row && one.col === col + 1);
      const goals: [Dot | undefined, number][] = [[place.tip, 0], [globe, 0.34], [left?.tip, 0.5], [right?.top, 0.72]];
      const spread = 0.17 * (place.coil === 1 ? 0.55 : 1) * place.scale;
      goals.forEach(([goal, need], k) => {
        const dice = boltAt(row, col, k);
        const luck = dice();
        if (!goal || need + luck * 0.22 > sparks) return;
        const side = Math.sign(goal[0] - top[0]) || 1;
        const from: Dot = [top[0] + side * spread * (k === 1 ? 0.3 : 1), top[1] - (k === 1 ? 0.028 : 0)];
        bolts.push(...strike(from, goal, dice, glow, Math.round(1 + sparks * 5)));
        ends.push({ dot: goal, hue: glow }, { dot: from, hue: glow });
      });
      // Little feelers all around the ring
      for (let k = 0; k < 7; k++) {
        const dice = boltAt(row, col, 10 + k);
        const [turn, long] = rolls(dice, 2);
        const way = Math.PI * (1.02 + ((k + turn) / 7) * 0.96);
        const start = on(1, way);
        const from: Dot = [top[0] + start[0] * spread * 1.2, top[1] + start[1] * 0.022];
        const feeler = jag(from, on(0.05 + long * 0.075, way, ...from), dice, 3, 0.25);
        if (k / 7 < sparks) bolts.push({ way: feeler, power: 0.4, hue: glow });
      }
    }
    for (const layer of [0, 1, 2]) for (const { way, power, hue } of bolts) {
      const [color, w] = layer === 0 ? [withAlpha(hue, 0.26), 0.034] : layer === 1 ? [hue, 0.0125] : [light(look, pale, 0), 0.0055];
      plain.line(color, w * power, ...way);
    }
    for (const { dot: [x, y], hue } of ends) {
      plain.disc(withAlpha(hue, 0.45), x, y, 0.024);
      plain.form(pale, (c) => {
        for (let i = 0; i < 12; i++) c.lineTo(...on(i % 2 ? 0.006 : 0.021, (i / 12) * TAU + 0.2, x, y));
        c.closePath();
      }, 0);
    }
    ctx.restore();
  },
};
