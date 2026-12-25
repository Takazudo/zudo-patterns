import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'floorSize', label: 'Floor Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'steps', label: 'Steps', min: 0.4, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'dancers', label: 'Dancers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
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

/** Records a path as polygons, all wound the same way, so that a figure's parts merge into one flat shadow. */
class Outline {
  readonly parts: Dot[][] = [];
  private part: Dot[] = [];
  private add(x: number, y: number) {
    this.part.push([x, y]);
  }
  private steps(from: number, to: number, put: (t: number) => void, count = 8) {
    for (let i = from; i <= count; i++) put((i / count) * to);
  }
  moveTo(x: number, y: number) {
    this.closePath();
    this.add(x, y);
  }
  lineTo(x: number, y: number) {
    this.add(x, y);
  }
  quadraticCurveTo(cx: number, cy: number, x: number, y: number) {
    const [px, py] = this.part[this.part.length - 1] ?? [cx, cy];
    this.steps(1, 1, (t) => this.add((1 - t) ** 2 * px + 2 * t * (1 - t) * cx + t * t * x, (1 - t) ** 2 * py + 2 * t * (1 - t) * cy + t * t * y), 5);
  }
  bezierCurveTo(ax: number, ay: number, bx: number, by: number, x: number, y: number) {
    const [px, py] = this.part[this.part.length - 1] ?? [ax, ay];
    const at = (t: number, p: number, a: number, b: number, q: number) => (1 - t) ** 3 * p + 3 * t * (1 - t) ** 2 * a + 3 * t * t * (1 - t) * b + t ** 3 * q;
    this.steps(1, 1, (t) => this.add(at(t, px, ax, bx, x), at(t, py, ay, by, y)), 6);
  }
  ellipse(x: number, y: number, rx: number, ry: number, turn: number, from: number, to: number, back = false) {
    const sweep = back && to > from ? to - from - TAU : to - from;
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    this.steps(0, sweep, (t) => {
      const [px, py] = [Math.cos(from + t) * rx, Math.sin(from + t) * ry];
      this.add(x + px * cos - py * sin, y + px * sin + py * cos);
    }, 14);
  }
  arc(x: number, y: number, r: number, from: number, to: number, back = false) {
    this.ellipse(x, y, r, r, 0, from, to, back);
  }
  roundRect(x: number, y: number, w: number, h: number) {
    this.closePath();
    for (const [px, py] of [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]) this.add(px, py);
    this.closePath();
  }
  closePath() {
    if (this.part.length > 2) this.parts.push(this.part);
    this.part = [];
  }
  /** Adds the parts to the open path of `ctx`. `flip` tells that the drawing plane is mirrored. */
  addTo(ctx: Ctx, flip: boolean) {
    this.closePath();
    for (const part of this.parts) {
      const area = part.reduce((sum, [x, y], i) => sum + x * part[(i + 1) % part.length][1] - part[(i + 1) % part.length][0] * y, 0);
      const points = area < 0 === flip ? part : [...part].reverse();
      points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
    }
  }
}

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.03,
    /** Only adds outlines to the open path, for shadows; tells whether the plane is mirrored */
    readonly shadow?: 'plain' | 'mirrored',
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, shadow } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, shadow && mirror ? (shadow === 'plain' ? 'mirrored' : 'plain') : shadow));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, shadow } = this;
    if (shadow) {
      const outline = new Outline();
      trace(outline as unknown as Ctx);
      outline.addTo(ctx, shadow === 'mirrored');
      return;
    }
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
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
    const { ctx, look, pixel, shadow } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 70 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const trace = (ctx: Ctx, more: number) => {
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
    };
    if (shadow) return this.form(color, (c) => trace(c, 0));
    const paint = (fill: string, more: number) => {
      ctx.fillStyle = fill;
      ctx.beginPath();
      trace(ctx, more);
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
    if (this.shadow) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  /** Ornament inside an outline; shadows do without it */
  clip(trace: (ctx: Ctx) => void, draw: () => void) {
    const { ctx } = this;
    if (this.shadow) return;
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
  if (pixel < 90 || pen.shadow) return;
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

function drawCat(pen: Pen, coat: string, mark: string, bow: string) {
  const { look } = pen;
  pen.limb(coat, [[-0.05, -0.12], [-0.2, -0.08], [-0.26, -0.22], [-0.2, -0.36]], [0.028, 0.026, 0.024, 0.02]);
  pen.limb(coat, [[0.05, -0.14], [0.16, -0.17], [0.16, -0.04]], [0.05, 0.036, 0.026]);
  pen.limb(coat, [[-0.05, -0.12], [-0.07, -0.02]], [0.05, 0.034]);
  pen.blob(coat, [[-0.05, -0.4], [-0.1, -0.22], [-0.09, -0.1], [0, -0.07], [0.09, -0.1], [0.1, -0.22], [0.05, -0.4]]);
  pen.disc(mark, 0, -0.2, 0.055, 0.1);
  pen.limb(coat, [[-0.06, -0.36], [-0.18, -0.36], [-0.24, -0.48]], [0.032, 0.026, 0.026]);
  pen.limb(coat, [[0.06, -0.36], [0.19, -0.3], [0.27, -0.38]], [0.032, 0.026, 0.026]);
  pen.at(0.01, -0.48, 1, (head) => {
    head.form(coat, (c) => {
      c.moveTo(-0.12, 0);
      c.lineTo(-0.115, -0.15);
      c.lineTo(-0.04, -0.095);
      c.lineTo(0.04, -0.095);
      c.lineTo(0.115, -0.15);
      c.lineTo(0.12, 0);
      c.bezierCurveTo(0.12, 0.1, -0.12, 0.1, -0.12, 0);
    });
    head.disc(mark, 0, 0.035, 0.05, 0.034);
    for (const side of [-1, 1]) {
      head.disc(look.ink, side * 0.045, -0.012, 0.012, 0.017);
      for (const k of [0, 1]) head.line(look.ink, 0.006, [side * 0.06, 0.03 + k * 0.014], [side * 0.15, 0.02 + k * 0.03]);
    }
    head.disc(near(look, 8, 0.45), 0, 0.02, 0.013, 0.009);
    head.poly(bow, [[0, 0.085], [-0.07, 0.05], [-0.07, 0.125]], pen.rim * 0.7);
    head.poly(bow, [[0, 0.085], [0.07, 0.05], [0.07, 0.125]], pen.rim * 0.7);
  }, 0.12);
}

// ── Footprints, one unit long, the toes towards -y ─────────

/** Sole of a right foot */
const SOLE: readonly Dot[] = [[-0.13, 0.02], [-0.19, -0.2], [-0.13, -0.42], [0.02, -0.5], [0.17, -0.38], [0.2, -0.16], [0.12, 0.06], [0, 0.1]];
const POINTED: readonly Dot[] = [[-0.1, 0.0], [-0.15, -0.2], [-0.1, -0.38], [0.0, -0.52], [0.11, -0.38], [0.15, -0.18], [0.09, 0.02], [0, 0.07]];

interface Step {
  x: number;
  y: number;
  turn: number;
  left: boolean;
  /** Only the ball of the foot touches the floor */
  tap?: boolean;
  /** Where the foot was a moment ago */
  ghost?: boolean;
}

function drawPrint(pen: Pen, { left, tap, ghost }: Step, color: string, line: string, pointed: boolean, count: number) {
  const { look } = pen;
  pen.at(0, 0, 1, (foot) => {
    if (tap) {
      for (let i = 0; i < 5; i++) foot.line(line, 0.05, [Math.cos(-2.6 + i * 0.52) * 0.36, -0.22 + Math.sin(-2.6 + i * 0.52) * 0.4], [Math.cos(-2.6 + i * 0.52) * 0.5, -0.22 + Math.sin(-2.6 + i * 0.52) * 0.55]);
    }
    const sole = pointed ? POINTED : SOLE;
    if (ghost) {
      foot.curve(line, 0.13, sole, true);
      foot.curve(color, 0.05, sole, true);
      return;
    }
    foot.blob(color, sole, 0.055);
    if (!tap) {
      if (pointed) foot.ball(color, 0, 0.36, 0.075, 0.085, 0, 0.055);
      else foot.form(color, (c) => c.roundRect(-0.115, 0.17, 0.21, 0.31, [0.03, 0.03, 0.1, 0.1]), 0.055);
    }
    if (pen.pixel < 34) return;
    foot.clip((c) => traceSmooth(c, sole), () => {
      if (pointed) foot.curve(line, 0.035, [[-0.2, -0.16], [0, -0.24], [0.2, -0.16]]);
      else for (const y of [-0.34, -0.22, -0.1]) foot.line(line, 0.035, [-0.22, y], [0.22, y - 0.03]);
    });
  }, 0, left, 0.055);
  if (count > 0 && pen.pixel > 40) {
    // Which step this is: dots to count
    const x = left ? -0.42 : 0.42;
    pen.ball(look.pale, x, 0.05, 0.17, 0.17, 0, 0.035);
    const spots: Dot[] = count === 1 ? [[0, 0]] : Array.from({ length: count }, (_, i): Dot => [Math.sin((i / count) * TAU) * 0.095, -Math.cos((i / count) * TAU) * 0.095]);
    for (const [dx, dy] of spots) pen.disc(look.ink, x + dx, 0.05 + dy, count > 6 ? 0.026 : 0.034);
  }
}

/** A real shoe from above, with nobody in it */
function drawShoe(pen: Pen, color: string, lace: string, left: boolean) {
  const { look } = pen;
  pen.at(0, 0, 1, (shoe) => {
    const shape: Dot[] = [[-0.13, 0.12], [-0.21, -0.18], [-0.14, -0.44], [0.03, -0.54], [0.19, -0.4], [0.22, -0.14], [0.13, 0.12], [0.15, 0.36], [0.0, 0.52], [-0.14, 0.36]];
    shoe.blob(color, shape, 0.055);
    shoe.curve(light(look, color, 0.45), 0.04, [[-0.13, -0.32], [0.02, -0.26], [0.17, -0.3]]);
    shoe.form(deep(look, color, 0.72), (c) => traceSmooth(c, [[-0.07, 0.02], [0.07, 0.02], [0.09, 0.32], [0, 0.43], [-0.09, 0.32]]), 0.04);
    for (const y of [-0.17, -0.09, -0.01]) shoe.line(lace, 0.035, [-0.08, y], [0.09, y - 0.03]);
    shoe.curve(lace, 0.03, [[0, -0.02], [-0.16, 0.02], [-0.2, 0.12]]);
    shoe.curve(lace, 0.03, [[0, -0.02], [0.17, 0.04], [0.23, 0.0]]);
  }, 0, left, 0.055);
}

// ── Dances: where the feet go, in shoe lengths about the middle of the floor ─────────

interface Dance {
  steps: Step[];
  /** The painted way that links the steps */
  ways: Dot[][];
  /** Half the width and half the height it takes */
  size: Dot;
}

const along = (path: (t: number) => Dot, n: number, spread: number, from = 0, to = 1): Step[] =>
  Array.from({ length: n }, (_, i) => {
    const t = mix(from, to, (i + 0.5) / n);
    const [a, b] = [path(t - 0.004), path(t + 0.004)];
    const heading = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const [x, y] = path(t);
    const side = i % 2 ? 1 : -1;
    return { x: x - Math.sin(heading) * spread * side, y: y + Math.cos(heading) * spread * side, turn: heading + Math.PI / 2, left: side < 0 };
  });
const trail = (path: (t: number) => Dot, from: number, to: number, n = 28): Dot[] => Array.from({ length: n + 1 }, (_, i) => path(mix(from, to, i / n)));

const DANCES: readonly (() => Dance)[] = [
  // A box: forward, side, close, back, side, close
  () => ({
    steps: [
      { x: -1.85, y: -1.2, turn: 0, left: true },
      { x: 1.85, y: -1.2, turn: 0, left: false },
      { x: 1.05, y: -1.2, turn: 0, left: true },
      { x: 1.85, y: 1.35, turn: 0, left: false },
      { x: -1.85, y: 1.35, turn: 0, left: true },
      { x: -1.05, y: 1.35, turn: 0, left: false },
    ],
    ways: [
      [[-1.85, 0.55], [-1.85, -0.35]],
      [[-1.3, -1.35], [-0.35, -1.8], [0.55, -1.35]],
      [[1.85, -0.45], [1.85, 0.5]],
      [[1.3, 1.5], [0.3, 1.95], [-0.55, 1.5]],
    ],
    size: [2.6, 2.2],
  }),
  // A turn, with a loop in the middle
  () => {
    const ring = (t: number): Dot => [Math.cos(t * TAU - 1.9) * 2, Math.sin(t * TAU - 1.9) * 1.95];
    const loop = (t: number): Dot => [Math.cos(t * TAU * 1.3 + 1) * mix(0.35, 0.95, t), Math.sin(t * TAU * 1.3 + 1) * mix(0.35, 0.95, t)];
    return { steps: along(ring, 8, 0.36, 0, 0.93), ways: [trail(ring, 0.02, 0.97), trail(loop, 0, 1)], size: [2.75, 2.7] };
  },
  // A slide to the side and back: step, close, step, tap
  () => ({
    steps: [-2.9, -2.05, -0.45, 0.4, 2.0, 2.85].flatMap((x, i): Step[] => [{ x, y: -1.15, turn: 0, left: i % 2 === 0, tap: i === 5 }]).concat([2.85, 2.0, 0.4, -0.45, -2.05, -2.9].map((x, i): Step => ({ x, y: 1.35, turn: 0, left: i % 2 === 1, tap: i === 5 }))),
    ways: [
      [[-2.9, -0.1], [2.75, -0.1]],
      [[2.9, 2.4], [-2.75, 2.4]],
    ],
    size: [3.5, 2.5],
  }),
  // A figure of eight
  () => {
    const eight = (t: number): Dot => [Math.sin(t * TAU) * 2.75, Math.sin(t * TAU * 2) * 1.35];
    return { steps: along(eight, 12, 0.34, 0.02, 0.98), ways: [trail(eight, 0.03, 0.97, 44)], size: [3.4, 2.1] };
  },
  // A grapevine: the feet cross in front and behind
  () => {
    const wave = (t: number): Dot => [mix(-3, 3, t), Math.sin(t * TAU * 1.5) * 0.85];
    return {
      steps: Array.from({ length: 7 }, (_, i): Step => ({ x: mix(-2.8, 2.6, i / 6), y: [0.75, -0.55, 0.95, -0.75, 0.75, -0.55, 0.95][i], turn: i % 2 ? -0.35 : 0.3, left: i % 2 === 0, tap: i === 6 })),
      ways: [trail(wave, 0.02, 1.08)],
      size: [3.6, 1.7],
    };
  },
  // A twist: both feet swivel on the spot
  () => ({
    steps: [-1.9, 1.9].flatMap((x, k) => [k ? -0.6 : 0.6, 0].flatMap((turn, i): Step[] => [
      { x: x - 0.55, y: 0.2, turn: i ? -turn - (k ? -0.5 : 0.5) : turn, left: true, ghost: i === 0 },
      { x: x + 0.6, y: 0.2, turn: i ? -turn - (k ? -0.5 : 0.5) : turn, left: false, ghost: i === 0 },
    ])),
    ways: [
      [[-2.9, -0.95], [-1.9, -1.4], [-0.85, -0.95]],
      [[2.9, 1.25], [1.9, 1.65], [0.85, 1.25]],
      [[-0.55, 0.45], [0.5, 0.45]],
    ],
    size: [3.3, 1.9],
  }),
];

function drawDance(pen: Pen, { steps, ways }: Dance, tones: { left: string; right: string; way: string; line: string }, pointed: boolean, share: number) {
  const { ctx } = pen;
  for (const way of ways) {
    const points = way.length > 3 ? way : trail((t) => (way.length === 2 ? between(way[0], way[1], t) : between(between(way[0], way[1], t), between(way[1], way[2], t), t)), 0, 1, 12);
    const end = points[points.length - 1];
    const before = points[points.length - 4];
    const heading = Math.atan2(end[1] - before[1], end[0] - before[0]);
    const body = points.slice(0, -2);
    pen.curve(tones.line, 0.37, body);
    pen.at(body[body.length - 1][0], body[body.length - 1][1], 1, (tip) => {
      const head: Dot[] = [[0.62, 0], [-0.02, -0.4], [-0.02, 0.4]];
      tip.form(tones.way, (c) => {
        for (const point of head) c.lineTo(...point);
        c.closePath();
      }, 0.17, tones.line);
    }, heading);
    pen.curve(tones.way, 0.22, body);
    ctx.setLineDash([0.02, 0.3]);
    pen.curve(tones.line, 0.06, body);
    ctx.setLineDash([]);
  }
  const ghosts = steps.filter((step) => step.ghost).length;
  const shown = Math.max(3, Math.ceil(steps.length * share));
  steps.slice(0, shown).forEach((step, i) => pen.at(step.x, step.y, 1.16, (print) => drawPrint(print, step, step.left ? tones.left : tones.right, tones.line, pointed, steps.length > 8 || ghosts > 0 ? 0 : i + 1), step.turn));
}

// ── Floors ─────────

type Floor = (pen: Pen, w: number, h: number, one: string, two: string, seam: string) => void;

const FLOORS: readonly Floor[] = [
  // Herringbone parquet
  (pen, w, h, one, two, seam) => {
    const [thick, long] = [0.036, 0.144];
    pen.flat(seam, 0, 0, w, h);
    pen.at(w / 2, h / 2, 1, (floor) => {
      const reach = (w + h) / 2;
      const [cos, sin] = [Math.SQRT1_2, Math.SQRT1_2];
      const plank = (x: number, y: number, pw: number, ph: number, color: string) => {
        const [mx, my] = [x + pw / 2, y + ph / 2];
        if (Math.abs(mx * cos - my * sin) < w / 2 + long / 2 && Math.abs(mx * sin + my * cos) < h / 2 + long / 2) floor.flat(color, x + 0.002, y + 0.002, pw - 0.004, ph - 0.004);
      };
      for (let k = -Math.ceil(reach / thick); k * thick < reach; k++) {
        for (let x = k * thick - Math.ceil((reach + k * thick) / (long * 2)) * long * 2; x < reach; x += long * 2) {
          plank(x, k * thick, long, thick, k % 3 === 0 ? two : one);
          plank(x + long, (k + 1) * thick - long, thick, long, k % 4 === 1 ? one : two);
        }
      }
    }, Math.PI / 4);
  },
  // Basket parquet
  (pen, w, h, one, two, seam) => {
    const cell = 0.12;
    for (let j = 0; j * cell < h; j++) {
      for (let i = 0; i * cell < w; i++) {
        const flat = (i + j) % 2 === 0;
        pen.flat(flat ? one : two, i * cell, j * cell, cell, cell);
        for (let k = 0; k < 4; k++) {
          const at = (k * cell) / 4;
          if (flat) pen.line(seam, 0.003, [i * cell, j * cell + at], [(i + 1) * cell, j * cell + at]);
          else pen.line(seam, 0.003, [i * cell + at, j * cell], [i * cell + at, (j + 1) * cell]);
        }
      }
    }
  },
  // Lino in checks
  (pen, w, h, one, two) => {
    const cell = h / 6;
    pen.flat(one, 0, 0, w, h);
    for (let j = 0; j < 6; j++) for (let i = j % 2; i * cell < w; i += 2) pen.flat(two, i * cell, j * cell, cell, cell);
  },
  // Tiles with a diamond at each corner
  (pen, w, h, one, two, seam) => {
    const cell = h / 5;
    pen.flat(one, 0, 0, w, h);
    for (let i = 1; i * cell < w; i++) pen.line(seam, 0.004, [i * cell, 0], [i * cell, h]);
    for (let j = 1; j < 5; j++) pen.line(seam, 0.004, [0, j * cell], [w, j * cell]);
    for (let j = 0; j <= 5; j++) {
      for (let i = 0; i * cell < w + cell; i++) {
        const [x, y, r] = [i * cell, j * cell, cell * 0.24];
        pen.poly(two, [[x - r, y], [x, y - r], [x + r, y], [x, y + r]], 0.004);
      }
    }
  },
  // Long boards
  (pen, w, h, one, two, seam) => {
    const board = h / 9;
    for (let j = 0; j < 9; j++) {
      pen.flat(j % 3 === 1 ? two : one, 0, j * board, w, board);
      pen.line(seam, 0.0035, [0, j * board], [w, j * board]);
      for (let x = ((j * 0.37) % 1) * 0.42; x < w; x += 0.42) {
        pen.line(seam, 0.0035, [x, j * board], [x, (j + 1) * board]);
        for (const side of [-0.012, 0.012]) pen.disc(seam, x + side, (j + 0.5) * board, 0.0035);
      }
    }
  },
  // Lino with speckles
  (pen, w, h, one, two) => {
    pen.flat(one, 0, 0, w, h);
    for (let i = 0; i < 26; i++) {
      const [x, y] = [((i * 0.7549 + 0.2) % 1) * w, ((i * 0.5698 + 0.1) % 1) * h];
      pen.at(x, y, 0.024, (chip) => chip.facet(two, [-0.5, 0.1], [0.1, -0.5], [0.6, -0.1], [0.1, 0.5]), i * 2.4);
    }
  },
];

// ── Who dances ─────────

interface Actor {
  wear: Wear;
  stance: Stance;
  x: number;
}
type Cast = (a: Wear, b: Wear) => Actor[];

const COUPLES: readonly Cast[] = [
  // A close hold
  (a, b) => [
    { wear: { ...b, skirt: true }, x: 0.15, stance: { hip: [0.0, -0.5], neck: [0.02, -0.79], face: -1, legs: [[[0.04, -0.26], [0.13, -0.08]], [[-0.02, -0.26], [0.0, -0.03]]], arms: [[[-0.08, -0.68], [-0.2, -0.78]], [[-0.1, -0.76], [-0.14, -0.93]]], swing: 0.12, flare: 0.17, feet: [0.7, 0] } },
    { wear: { ...a, skirt: false }, x: -0.13, stance: { hip: [0.0, -0.51], neck: [0.0, -0.81], face: 1, legs: [[[-0.05, -0.27], [-0.13, -0.05]], [[0.06, -0.28], [0.07, -0.03]]], arms: [[[0.05, -0.8], [0.13, -0.94]], [[0.08, -0.63], [0.25, -0.61]]], feet: [0.4, 0] } },
  ],
  // Swinging apart
  (a, b) => [
    { wear: { ...b, skirt: true }, x: 0.33, stance: { hip: [0.0, -0.46], neck: [0.1, -0.74], face: -1, legs: [[[-0.1, -0.3], [-0.2, -0.13]], [[0.03, -0.23], [-0.04, -0.03]]], arms: [[[-0.08, -0.7], [-0.31, -0.66]], [[0.18, -0.62], [0.3, -0.76]]], swing: 0.2, flare: 0.2, feet: [-0.5, 0] } },
    { wear: { ...a, skirt: false }, x: -0.32, stance: { hip: [0.0, -0.45], neck: [-0.12, -0.73], face: 1, legs: [[[0.12, -0.28], [0.1, -0.03]], [[0.04, -0.23], [-0.1, -0.03]]], arms: [[[0.08, -0.7], [0.33, -0.66]], [[-0.22, -0.62], [-0.32, -0.74]]] } },
  ],
  // A dip
  (a, b) => [
    { wear: { ...b, skirt: true }, x: 0.12, stance: { hip: [0.02, -0.4], neck: [0.28, -0.56], face: -1, legs: [[[-0.1, -0.47], [-0.26, -0.56]], [[0.05, -0.2], [0.13, -0.03]]], arms: [[[0.2, -0.68], [0.06, -0.76]], [[0.4, -0.48], [0.5, -0.38]]], swing: -0.12, flare: 0.17, feet: [-1.6, 0] } },
    { wear: { ...a, skirt: false }, x: -0.14, stance: { hip: [0.0, -0.49], neck: [0.13, -0.76], face: 1, legs: [[[-0.09, -0.28], [-0.2, -0.05]], [[0.13, -0.3], [0.13, -0.03]]], arms: [[[0.24, -0.6], [0.4, -0.5]], [[0.2, -0.56], [0.3, -0.42]]], feet: [0.5, 0] } },
  ],
  // A turn under the arm
  (a, b) => [
    { wear: { ...b, skirt: true }, x: 0.19, stance: { hip: [0.0, -0.5], neck: [0.0, -0.8], face: 0, legs: [[[0.05, -0.3], [0.02, -0.2]], [[-0.01, -0.26], [0.0, -0.04]]], arms: [[[-0.09, -0.92], [-0.05, -1.08]], [[0.16, -0.7], [0.25, -0.8]]], swing: 0.02, flare: 0.25, feet: [0.9, 0.6] } },
    { wear: { ...a, skirt: false }, x: -0.24, stance: { hip: [0.0, -0.51], neck: [0.02, -0.81], face: 1, legs: [[[-0.05, -0.27], [-0.09, -0.03]], [[0.08, -0.28], [0.1, -0.03]]], arms: [[[0.2, -0.92], [0.37, -1.08]], [[-0.1, -0.68], [-0.04, -0.54]]] } },
  ],
];

const SOLOS: readonly Stance[] = [
  // Knees and elbows
  { hip: [0, -0.46], neck: [0.02, -0.75], face: 0, legs: [[[-0.13, -0.28], [-0.07, -0.03]], [[0.13, -0.28], [0.07, -0.03]]], arms: [[[-0.18, -0.68], [-0.12, -0.52]], [[0.2, -0.72], [0.17, -0.9]]], swing: 0.04, flare: 0.18, feet: [2.6, 0.4] },
  // Leg in the air
  { hip: [0, -0.5], neck: [-0.04, -0.79], face: 1, legs: [[[-0.01, -0.26], [-0.03, -0.03]], [[0.17, -0.42], [0.3, -0.27]]], arms: [[[-0.2, -0.76], [-0.29, -0.9]], [[0.12, -0.68], [0.25, -0.76]]], swing: 0.1, flare: 0.18, feet: [0, -0.5] },
];
/** Stops to read which foot comes next */
const READER: Stance = { hip: [0, -0.5], neck: [0.03, -0.78], face: 1, legs: [[[-0.03, -0.26], [-0.04, -0.03]], [[0.13, -0.36], [0.07, -0.16]]], arms: [[[0.1, -0.6], [0.21, -0.65]], [[0.06, -0.57], [0.2, -0.6]]], flare: 0.16, feet: [0, 0.5] };

// scheme-mode: floors take turns through tints of the palette, prints and dancers use its strong colours
export const danceStepFootprints: PatternGenerator = {
  name: 'dance-step-footprints',
  displayName: 'Dance Step Footprints',
  description:
    'Mid-century dance floors in parquet, lino and tiles with painted step diagrams: left and right footprints, arrows, turning loops, box step, slide and twist, which couples, a cat and a pair of empty shoes try to follow with long shadows.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const floorSize = getParam(options, paramDefs, 'floorSize');
    const stepShare = getParam(options, paramDefs, 'steps');
    const dancers = getParam(options, paramDefs, 'dancers');

    const look = lookOf(bg, fgColors);
    const planRand = forkRand(rand);
    const edgeAt = forkPlaces(rand);
    const floorAt = forkPlaces(rand);
    const [tiltRoll, danceRoll, tintRoll] = rolls(planRand, 3);
    const tilt = (tiltRoll < 0.5 ? -1 : 1) * 0.11;
    const danceShift = Math.floor(danceRoll * 6);
    const tintShift = Math.floor(tintRoll * 7);

    const unit = Math.min(width, height) / granularity;
    const inPicture = pictureTest(options, { unit, angle: tilt });
    const [tall, wide] = [0.53 * floorSize, 0.75 * floorSize];
    const reach = Math.hypot(width, height) / 2 / unit;
    const rows = Math.ceil(reach / tall) + 2;
    const cols = Math.ceil(reach / wide) + 2;
    const joint = 0.018;

    ctx.fillStyle = look.night ? lerpColor(bg, look.ink, 0.5) : look.single ? bg : lerpColor(bg, look.ink, 0.86);
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);

    interface Group {
      x: number;
      y: number;
      size: number;
      cast: Actor[];
      cat?: [string, string, string];
      shoes?: [string, string];
      book?: string;
    }
    const groups: Group[] = [];
    const pen = new Pen(ctx, look, unit, 0.01);
    const [cos, sin] = [Math.cos(tilt), Math.sin(tilt)];
    const edge = (row: number, col: number) => (col + (row % 2 ? 0.5 : 0) - 0.5 + (edgeAt(row, col)() - 0.5) * 0.34) * wide;

    ctx.save();
    ctx.rotate(tilt);
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        const [left, right] = [edge(row, col) + joint / 2, edge(row, col + 1) - joint / 2];
        const top = (row - 0.5) * tall + joint / 2;
        const [w, h] = [right - left, tall - joint];
        if (!inPicture(left + w / 2, top + h / 2, Math.hypot(w, h) / 2 + 0.5)) continue;
        const own = floorAt(row, col);
        const [floorRoll, tone, one, two, way, flip, who, which, pointy, hue] = rolls(own, 10);
        const brights = look.brights;
        // Neighbours never share a colour or a dance.
        const base = brights[(((col + row * 2 + tintShift) % brights.length) + brights.length) % brights.length];
        const strong = look.single ? (Math.abs(col + row) % 2 ? 0.8 : 0.24) : look.night ? 0.24 + tone * 0.1 : 0.72 + tone * 0.12;
        const ground = toned(look, base, strong);
        const isDark = lightness(ground) < 5;
        const shade = lerpColor(ground, isDark ? look.pale : look.ink, look.single ? 0.14 : 0.1);
        const seam = lerpColor(ground, look.ink, isDark ? 0.4 : 0.26);
        const others = withoutColor(brights, base);
        const line = isDark ? look.ink : look.pale;
        const paints = look.single ? (isDark ? [look.pale, toned(look, brights[0], 0.6)] : [look.ink, toned(look, brights[0], 0.42)]) : [pick(others, one), pick(withoutColor(others, pick(others, one)), two)];
        const [leftColor, rightColor] = paints.map((color) => contrastingColor(ground, [color, isDark ? light(look, color, 0.45) : deep(look, color, 0.45), isDark ? look.pale : look.ink], 2));
        const wayColor = look.single ? lerpColor(ground, isDark ? look.pale : look.ink, 0.34) : contrastingColor(ground, [pick(withoutColor(others, leftColor), way), isDark ? look.pale : look.ink], 1.5);

        pen.at(left, top, 1, (floor) => {
          floor.clip((c) => c.rect(0, 0, w, h), () => {
            pick(FLOORS, floorRoll)(floor, w, h, ground, shade, seam);
            // A frame painted on the floor
            const frame = lerpColor(ground, contrastingColor(ground, [leftColor, look.ink], 1.5), 0.55);
            floor.stroke(frame, 0.014, (c) => c.rect(0.024, 0.024, w - 0.048, h - 0.048));
            floor.stroke(frame, 0.004, (c) => c.rect(0.042, 0.042, w - 0.084, h - 0.084));
          });
          const index = (((col * 2 + row * 3 + danceShift) % 6) + 6) % 6;
          const dance = DANCES[index]();
          const side = flip < 0.5 ? -1 : 1;
          // Dancers stand on one side, so the steps move over a little.
          const room = w - 0.1;
          const foot = Math.min((h - 0.11) / 2 / dance.size[1], (room * 0.88) / 2 / dance.size[0], 0.115);
          const spare = Math.max(0, room / 2 - dance.size[0] * foot);
          floor.at(w / 2 - side * spare, h / 2, foot, (plan) => drawDance(plan, dance, { left: leftColor, right: rightColor, way: wayColor, line }, pointy < 0.4, stepShare), 0, flip < 0.25 || flip > 0.75, 0.05);

          if (who > 0.25 + dancers * 0.75 && !(row === 0 && col === 0)) return;
          const [px, py] = [left + w / 2 + side * (w / 2 - 0.17 - spare * 0.35), top + h * (0.66 + which * 0.16)];
          const [ownA, ownB] = [rolls(own, 7), rolls(own, 7)];
          const wearOf = ([skinRoll, hairRoll, topRoll, lowRoll, styleRoll, trimRoll, shoeRoll]: number[], dress: boolean): Wear => {
            const skin = pick(look.skins, skinRoll);
            const clothes = look.single ? (isDark ? [toned(look, brights[0], 0.62), toned(look, brights[0], 0.8)] : [look.ink, toned(look, brights[0], 0.4)]) : brights;
            const top = distinct(skin, [pick(clothes, topRoll), ...clothes, look.pale, look.ink]);
            const low = dress ? top : distinct(top, [pick(clothes, lowRoll), look.ink, look.pale], 80);
            return { skin, hair: contrastingColor(skin, [pick(look.hairs, hairRoll), look.ink], 1.6), top, low, trim: contrastingColor(top, [pick(clothes, trimRoll), look.pale, look.ink], 1.8), shoe: contrastingColor(ground, [look.ink, pick(clothes, shoeRoll), look.pale], 1.6), skirt: dress, style: Math.floor(styleRoll * 8) };
          };
          const [a, b] = [wearOf(ownA, false), wearOf(ownB, true)];
          const softHair = (wear: Wear): Wear => ({ ...wear, style: [2, 3, 4, 5, 6, 3, 2, 5][wear.style] });
          const group: Group = { x: px * cos - py * sin, y: px * sin + py * cos, size: 0.4 * floorSize, cast: [] };
          const kind = row === 0 && col === 0 ? 0 : hue;
          if (kind < 0.62) group.cast = COUPLES[(((col + row * 2 + tintShift) % 4) + 4) % 4](a, softHair(b));
          else if (kind < 0.72) group.cat = [distinct(ground, [look.ink, pick(look.hairs, ownA[1]), look.pale], 120), look.pale, contrastingColor(look.ink, [pick(brights, ownA[2]), look.pale], 1.6)];
          else if (kind < 0.84) {
            group.shoes = [distinct(ground, [pick(brights, ownA[2]), look.ink, look.pale], 120), look.pale];
            group.cast = [{ wear: b, stance: pick(SOLOS, ownA[3]), x: 0 }];
          } else if (kind < 0.92) {
            group.cast = [{ wear: ownA[0] < 0.5 ? a : softHair(b), stance: READER, x: 0 }];
            group.book = pick(brights, ownA[2]);
          } else group.cast = [{ wear: ownA[0] < 0.5 ? a : softHair(b), stance: pick(SOLOS, ownA[3]), x: 0 }];
          groups.push(group);
        });
      }
    }
    ctx.restore();

    const visible = pictureTest(options, { unit });
    const shown = groups.filter((group) => visible(group.x + 0.1, group.y - 0.1, 0.5 * floorSize)).sort((p, q) => p.y - q.y);
    const play = (stage: Pen, { cast, cat, book }: Group) => {
      if (cat) stage.at(0, 0, 1, (kitty) => drawCat(kitty, ...cat), 0, false, 0.017);
      for (const { wear, stance, x } of cast) {
        stage.at(x, 0, 1, (body) => {
          drawPerson(body, wear, stance);
          if (book) body.at(0.23, -0.66, 1, (page) => {
            page.box(book, -0.05, -0.065, 0.1, 0.12, 0.008);
            page.line(page.look.pale, 0.01, [-0.03, -0.03], [0.03, -0.03]);
            page.line(page.look.pale, 0.01, [-0.03, 0], [0.03, 0]);
          }, 0.35);
        });
      }
    };
    // Late sun: long shadows, all to the lower right
    ctx.fillStyle = withAlpha(look.single && !look.night ? look.ink : lerpColor(look.ink, '#000000', 0.4), look.night ? 0.5 : 0.36);
    for (const group of shown) {
      ctx.save();
      ctx.translate(group.x, group.y);
      ctx.transform(1, 0, -0.86, -0.42, 0, 0);
      ctx.scale(group.size, group.size);
      ctx.beginPath();
      play(new Pen(ctx, look, unit * group.size, 0, 'plain'), group);
      ctx.restore();
      ctx.fill();
    }
    for (const group of shown) {
      pen.at(group.x, group.y, group.size, (stage) => {
        if (group.shoes) {
          const [color, lace] = group.shoes;
          for (const [x, y, turn, left] of [[-0.12, -0.02, -0.2, true], [0.1, -0.1, 0.3, false]] as const) stage.at(x, y, 0.27, (shoe) => drawShoe(shoe, color, lace, left), turn);
          for (const [x, y] of [[-0.24, 0.1], [0.24, 0.02]]) stage.arc(look.single ? lace : color, 0.014, x, y, 0.06, x < 0 ? 1.8 : -0.3, x < 0 ? 3.4 : 1.3);
        } else play(stage, group);
      }, 0, false, 0.013);
    }
    ctx.restore();
  },
};
