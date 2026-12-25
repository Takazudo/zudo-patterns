import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, pictureTest, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hatSize', label: 'Hat Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crowding', label: 'Crowding', min: 0.35, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'events', label: 'Events', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.75 }),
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

/** A palette colour at a set lightness (0 to 100) that stays as strong as it was. Greys stay grey. */
function vivid(color: string, lightnessShare: number, strongest = 66): string {
  const { h, s } = rgbToHsl(...hexToRgb(color));
  return rgbToHex(...hslToRgb(h, s < 12 ? s : Math.max(Math.min(46, strongest), Math.min(strongest, s)), lightnessShare));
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

// ── Hats from above. Shoulders are one unit wide, the face looks towards -y. ─────────

interface Dress {
  skin: string;
  hair: string;
  top: string;
  hat: string;
  band: string;
}
interface Hat {
  above: (pen: Pen, dress: Dress) => void;
  /** Its outline from the side, for the shadow: people are one unit tall and the head is at (0, 0) */
  side: (pen: Pen) => void;
}

const brim = (wide: number, crown: number, tall: number) => (pen: Pen) => {
  pen.disc('', 0, -0.045, wide, 0.02);
  pen.flat('', -crown, -0.05 - tall, crown * 2, tall + 0.01);
};
const cap = (pen: Pen) => {
  pen.disc('', 0, -0.03, 0.08, 0.075);
  pen.flat('', 0.02, -0.045, 0.13, 0.022);
};
const rays = (pen: Pen, color: string, width: number, n: number, from: number, to: number) =>
  pen.stroke(color, width, (c) => {
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU;
      c.moveTo(Math.cos(a) * from, Math.sin(a) * from);
      c.lineTo(Math.cos(a) * to, Math.sin(a) * to);
    }
  });
const rings = (pen: Pen, color: string, width: number, radii: readonly number[]) =>
  pen.stroke(color, width, (c) => {
    for (const r of radii) {
      c.moveTo(r, 0);
      c.arc(0, 0, r, 0, TAU);
    }
  });

const HATS = {
  straw: {
    above: (pen, { hat, band }) => {
      const dark = deep(pen.look, hat, 0.28);
      pen.ball(hat, 0, 0, 0.62);
      rings(pen, dark, 0.018, [0.54, 0.46, 0.38]);
      rays(pen, dark, 0.014, 22, 0.33, 0.6);
      pen.ball(band, 0, 0, 0.31, 0.31, 0, 0.03);
      pen.ball(light(pen.look, hat, 0.25), 0.015, -0.015, 0.245, 0.235, 0, 0.02);
      rings(pen, dark, 0.016, [0.16, 0.08]);
    },
    side: brim(0.18, 0.075, 0.07),
  },
  wide: {
    above: (pen, { hat, band }) => {
      pen.ball(hat, 0, 0, 0.76);
      rings(pen, band, 0.05, [0.67]);
      for (let i = 0; i < 12; i++) pen.at(Math.cos((i * TAU) / 12) * 0.52, Math.sin((i * TAU) / 12) * 0.52, 1, (mark) => mark.facet(band, [-0.07, 0], [0, -0.06], [0.07, 0], [0, 0.06]), (i * TAU) / 12);
      rings(pen, deep(pen.look, hat, 0.3), 0.022, [0.4]);
      pen.ball(light(pen.look, hat, 0.3), 0, 0, 0.26, 0.26, 0, 0.03);
      rings(pen, band, 0.035, [0.26]);
      pen.disc(deep(pen.look, hat, 0.25), 0.02, 0.0, 0.08);
    },
    side: (pen) => {
      pen.limb('', [[-0.24, -0.075], [-0.12, -0.035], [0, -0.03], [0.12, -0.035], [0.24, -0.075]], [0.014]);
      pen.poly('', [[-0.075, -0.03], [-0.03, -0.17], [0.03, -0.17], [0.075, -0.03]]);
    },
  },
  turban: {
    above: (pen, { hat, band }) => {
      pen.ball(hat, 0, 0, 0.41, 0.39);
      const dark = deep(pen.look, hat, 0.4);
      for (let i = 0; i < 7; i++) pen.curve(dark, 0.022, Array.from({ length: 6 }, (_, k): Dot => {
        const [a, r] = [(i / 7) * TAU + k * 0.3, 0.4 - k * 0.062];
        return [Math.cos(a) * r, Math.sin(a) * r];
      }));
      pen.ball(light(pen.look, hat, 0.3), 0, 0, 0.1, 0.09, 0, 0.022);
      pen.ball(band, 0, -0.31, 0.055, 0.065, 0, 0.022);
    },
    side: (pen) => pen.disc('', 0, -0.055, 0.105, 0.078),
  },
  bowler: {
    above: (pen, { hat, band }) => {
      pen.ball(hat, 0, 0, 0.4, 0.45);
      pen.ball(band, 0, 0, 0.275, 0.3, 0, 0);
      pen.ball(light(pen.look, hat, 0.1), 0, 0, 0.245, 0.27, 0, 0.02);
      pen.arc(light(pen.look, hat, 0.55), 0.035, 0, 0, 0.16, -2.6, -1.5);
    },
    side: (pen) => {
      pen.disc('', 0, -0.045, 0.115, 0.018);
      pen.disc('', 0, -0.065, 0.075, 0.07);
    },
  },
  party: {
    above: (pen, { hat, band, hair }) => {
      pen.ball(hair, 0, 0.03, 0.24, 0.25);
      pen.ball(hat, 0, -0.01, 0.24, 0.24);
      for (let i = 0; i < 8; i += 2) pen.form(band, (c) => {
        c.moveTo(0.05, -0.05);
        c.arc(0, -0.01, 0.235, (i / 8) * TAU, ((i + 1) / 8) * TAU);
        c.closePath();
      }, 0);
      pen.ball(pen.look.pale, 0.05, -0.05, 0.085, 0.085, 0, 0.022);
    },
    side: (pen) => {
      pen.poly('', [[-0.06, -0.04], [0, -0.23], [0.06, -0.04]]);
      pen.disc('', 0, -0.235, 0.025);
    },
  },
  chef: {
    above: (pen, { band }) => {
      const { pale } = pen.look;
      const points = Array.from({ length: 20 }, (_, i): Dot => [Math.cos((i * TAU) / 20) * (i % 2 ? 0.44 : 0.37), Math.sin((i * TAU) / 20) * (i % 2 ? 0.44 : 0.37)]);
      pen.blob(pale, points);
      rays(pen, deep(pen.look, pale, 0.28), 0.025, 10, 0.12, 0.34);
      pen.disc(deep(pen.look, pale, 0.12), 0, 0, 0.09);
      pen.arc(band, 0.05, 0, 0, 0.28, 0.9, 2.2);
    },
    side: (pen) => {
      pen.flat('', -0.062, -0.12, 0.124, 0.08);
      pen.disc('', 0, -0.15, 0.1, 0.065);
    },
  },
  bride: {
    above: (pen, { hair, band }) => {
      const { pale } = pen.look;
      pen.form(withAlpha(pale, 0.86), (c) => {
        c.moveTo(-0.26, -0.02);
        c.bezierCurveTo(-0.62, 0.6, -0.6, 1.3, -0.72, 1.7);
        for (let i = 0; i < 6; i++) c.quadraticCurveTo(-0.6 + i * 0.24, i % 2 ? 1.72 : 1.92, -0.48 + i * 0.24, 1.76);
        c.bezierCurveTo(0.6, 1.3, 0.62, 0.6, 0.26, -0.02);
        c.closePath();
      }, 0);
      for (const x of [-0.3, 0, 0.3]) pen.curve(deep(pen.look, pale, 0.2), 0.02, [[x * 0.4, 0.3], [x * 1.1, 1], [x * 1.4, 1.62]]);
      pen.ball(hair, 0, 0, 0.25, 0.26);
      for (let i = 0; i < 9; i++) pen.ball(i % 3 ? band : pale, Math.cos((i * TAU) / 9) * 0.23, Math.sin((i * TAU) / 9) * 0.23, 0.07, 0.07, 0, 0.018);
    },
    side: (pen) => pen.form('', (c) => {
      c.moveTo(0.02, -0.09);
      c.quadraticCurveTo(-0.12, -0.05, -0.22, 0.8);
      c.lineTo(-0.02, 0.4);
      c.closePath();
    }),
  },
  leaf: {
    // A cone of woven leaves
    above: (pen, { hat, band }) => {
      const pale = light(pen.look, hat, 0.45);
      pen.ball(pale, 0, 0, 0.66);
      pen.form(hat, (c) => {
        c.moveTo(0.03, -0.03);
        c.arc(0, 0, 0.65, 0.2, 2.4);
        c.closePath();
      }, 0);
      rays(pen, deep(pen.look, hat, 0.3), 0.014, 26, 0.06, 0.63);
      rings(pen, deep(pen.look, hat, 0.3), 0.018, [0.5, 0.33, 0.17]);
      pen.ball(band, 0.02, -0.02, 0.05, 0.05, 0, 0.02);
    },
    side: (pen) => pen.poly('', [[-0.2, -0.01], [0, -0.15], [0.2, -0.01]]),
  },
  peak: {
    above: (pen, { hat, band }) => {
      pen.form(band, (c) => {
        c.moveTo(-0.23, -0.12);
        c.bezierCurveTo(-0.2, -0.52, 0.2, -0.52, 0.23, -0.12);
        c.closePath();
      });
      pen.ball(hat, 0, 0, 0.27, 0.28);
      rays(pen, deep(pen.look, hat, 0.4), 0.02, 6, 0.04, 0.26);
      pen.disc(band, 0, 0, 0.045);
    },
    side: cap,
  },
  beret: {
    above: (pen, { hat }) => {
      pen.blob(hat, [[-0.3, -0.12], [0, -0.28], [0.3, -0.16], [0.4, 0.1], [0.18, 0.32], [-0.16, 0.3], [-0.34, 0.12]]);
      pen.arc(light(pen.look, hat, 0.35), 0.03, 0.03, 0.02, 0.22, -2.7, -1.2);
      pen.line(deep(pen.look, hat, 0.5), 0.045, [0.03, 0.03], [0.09, -0.04]);
    },
    side: (pen) => pen.disc('', -0.025, -0.06, 0.12, 0.05, -0.2),
  },
  flowers: {
    above: (pen, { hat, band, top }) => {
      pen.ball(hat, 0, 0, 0.66, 0.6);
      pen.arc(light(pen.look, hat, 0.35), 0.03, 0, 0, 0.55, -2.8, -1.2);
      pen.ball(light(pen.look, hat, 0.14), 0, 0, 0.27, 0.27, 0, 0.025);
      for (let i = 0; i < 6; i++) {
        const [x, y] = [Math.cos(i * 0.62 + 0.2) * 0.33, Math.sin(i * 0.62 + 0.2) * 0.33];
        for (let k = 0; k < 5; k++) pen.disc(i % 2 ? band : pen.look.pale, x + Math.cos(k * 1.257) * 0.06, y + Math.sin(k * 1.257) * 0.06, 0.05);
        pen.disc(i % 2 ? pen.look.pale : top, x, y, 0.032);
      }
    },
    side: brim(0.19, 0.075, 0.065),
  },
  bobble: {
    above: (pen, { hat, band }) => {
      pen.ball(hat, 0, 0, 0.29);
      rays(pen, band, 0.035, 12, 0.12, 0.26);
      const points = Array.from({ length: 16 }, (_, i): Dot => [Math.cos((i * TAU) / 16) * (i % 2 ? 0.15 : 0.11), Math.sin((i * TAU) / 16) * (i % 2 ? 0.15 : 0.11)]);
      pen.poly(pen.look.pale, points, 0.022);
    },
    side: (pen) => {
      pen.disc('', 0, -0.035, 0.078, 0.075);
      pen.disc('', 0, -0.125, 0.035);
    },
  },
  captain: {
    above: (pen, { hat, band }) => {
      pen.form(pen.look.ink, (c) => {
        c.moveTo(-0.24, -0.16);
        c.bezierCurveTo(-0.16, -0.48, 0.16, -0.48, 0.24, -0.16);
        c.closePath();
      });
      pen.ball(hat, 0, 0, 0.36, 0.34);
      pen.ball(pen.look.pale, 0, 0.005, 0.3, 0.28, 0, 0);
      pen.arc(band, 0.05, 0, 0, 0.33, -2.3, -0.84);
      pen.ball(band, 0, -0.27, 0.05, 0.06, 0, 0.018);
    },
    side: (pen) => {
      cap(pen);
      pen.disc('', -0.01, -0.085, 0.115, 0.034, -0.12);
    },
  },
  fez: {
    above: (pen, { hat, band }) => {
      pen.ball(hat, 0, 0, 0.25);
      pen.ball(light(pen.look, hat, 0.18), 0, 0, 0.19, 0.19, 0, 0.018);
      pen.curve(band, 0.04, [[0, 0], [0.14, 0.05], [0.3, 0.12]]);
      pen.limb(band, [[0.29, 0.12], [0.44, 0.2]], [0.03, 0.06], 0.022);
      pen.disc(band, 0, 0, 0.04);
    },
    side: (pen) => pen.poly('', [[-0.068, -0.03], [-0.05, -0.16], [0.05, -0.16], [0.068, -0.03]]),
  },
  crown: {
    above: (pen, { band, hair }) => {
      const gold = near(pen.look, 47, 0.8);
      pen.ball(hair, 0, 0, 0.25, 0.26);
      const points = Array.from({ length: 16 }, (_, i): Dot => [Math.cos((i * TAU) / 16) * (i % 2 ? 0.26 : 0.37), Math.sin((i * TAU) / 16) * (i % 2 ? 0.26 : 0.37)]);
      pen.form(gold, (c) => {
        for (const point of points) c.lineTo(...point);
        c.closePath();
        c.moveTo(0.18, 0);
        c.arc(0, 0, 0.18, 0, TAU, true);
      });
      for (let i = 0; i < 8; i++) pen.disc(i % 2 ? band : pen.look.pale, Math.cos((i * TAU) / 8) * 0.28, Math.sin((i * TAU) / 8) * 0.28, 0.028);
    },
    side: (pen) => pen.poly('', [[-0.07, -0.04], [-0.085, -0.15], [-0.035, -0.1], [0, -0.16], [0.035, -0.1], [0.085, -0.15], [0.07, -0.04]]),
  },
  rider: {
    // Rolled brim at both sides
    above: (pen, { hat, band }) => {
      pen.blob(hat, [[0, -0.58], [0.28, -0.42], [0.4, 0], [0.28, 0.42], [0, 0.56], [-0.28, 0.42], [-0.4, 0], [-0.28, -0.42]]);
      for (const side of [-1, 1]) pen.curve(light(pen.look, hat, 0.35), 0.04, [[side * 0.2, -0.38], [side * 0.33, 0], [side * 0.2, 0.38]]);
      pen.ball(band, 0, 0, 0.235, 0.3, 0, 0);
      pen.ball(light(pen.look, hat, 0.1), 0, 0, 0.2, 0.265, 0, 0.022);
      pen.line(deep(pen.look, hat, 0.45), 0.05, [0, -0.16], [0, 0.13]);
    },
    side: (pen) => {
      pen.limb('', [[-0.17, -0.07], [0, -0.035], [0.17, -0.07]], [0.012]);
      pen.poly('', [[-0.07, -0.04], [-0.06, -0.15], [0, -0.125], [0.06, -0.15], [0.07, -0.04]]);
    },
  },
  hair: {
    above: (pen, { hair, skin, band }) => {
      pen.ball(skin, 0, -0.18, 0.05, 0.06);
      pen.ball(hair, 0, 0, 0.24, 0.26);
      pen.curve(light(pen.look, hair, 0.35), 0.02, [[0.04, -0.22], [0.02, 0], [0.05, 0.2]]);
      for (const side of [-1, 1]) pen.ball(hair, side * 0.27, 0.05, 0.1, 0.09, side * 0.4);
      for (const side of [-1, 1]) pen.disc(band, side * 0.2, 0.03, 0.035);
    },
    side: (pen) => pen.disc('', 0.0, -0.01, 0.075, 0.085),
  },
  umbrella: {
    above: (pen, { hat, band }) => {
      const n = 8;
      const point = (i: number, r: number): Dot => [Math.cos((i * TAU) / n) * r, Math.sin((i * TAU) / n) * r];
      const cover = (from: number, to: number) => (c: Ctx) => {
        c.moveTo(...point(from, 0.98));
        for (let i = from; i < to; i++) c.quadraticCurveTo(...point(i + 0.5, 0.86), ...point(i + 1, 0.98));
      };
      pen.form(hat, cover(0, n), 0.045);
      for (let i = 0; i < n; i += 2) pen.form(band, (c) => {
        cover(i, i + 1)(c);
        c.lineTo(0, 0);
        c.closePath();
      }, 0);
      rays(pen, deep(pen.look, hat, 0.5), 0.02, n, 0, 0.96);
      pen.ball(pen.look.pale, 0, 0, 0.07, 0.07, 0, 0.03);
    },
    side: (pen) => {
      pen.limb('', [[0.12, 0.28], [0.03, -0.38]], [0.009]);
      pen.form('', (c) => {
        c.moveTo(-0.3, -0.12);
        c.bezierCurveTo(-0.24, -0.42, 0.28, -0.44, 0.34, -0.14);
        c.quadraticCurveTo(0.2, -0.2, 0.13, -0.13);
        c.quadraticCurveTo(0.03, -0.2, -0.08, -0.12);
        c.quadraticCurveTo(-0.18, -0.19, -0.3, -0.12);
      });
    },
  },
} satisfies Record<string, Hat>;
type HatName = keyof typeof HATS;
const STREET: readonly HatName[] = ['straw', 'turban', 'bowler', 'umbrella', 'wide', 'peak', 'beret', 'flowers', 'leaf', 'bobble', 'captain', 'fez', 'rider', 'straw', 'party', 'hair', 'umbrella', 'crown', 'chef', 'flowers'];
/** Hats that leave room for a neighbour */
const SLIM = STREET.filter((name) => name !== 'umbrella' && name !== 'wide');

// ── What people do: hands from above, and the whole figure in the shadow ─────────

interface Action {
  /** Hands from above */
  hands: readonly [Dot, Dot];
  stance: Stance;
  /** Things in the hands, from above */
  holds?: (pen: Pen, a: string, b: string, coat: string) => void;
  /** The same things from the side */
  casts?: (pen: Pen) => void;
}

const LEGS_WALK: Stance['legs'] = [[[-0.06, -0.27], [-0.15, -0.06]], [[0.1, -0.28], [0.13, -0.03]]];
const LEGS_STAND: Stance['legs'] = [[[-0.05, -0.27], [-0.06, -0.03]], [[0.05, -0.27], [0.06, -0.03]]];
const body = { hip: [0, -0.5] as Dot, neck: [0.01, -0.8] as Dot, face: 1 };
const dog = (pen: Pen, x: number) => pen.at(x, 0, 1, (d) => {
  d.flat('', -0.13, -0.24, 0.26, 0.12, 0.05);
  for (const leg of [-0.11, -0.07, 0.07, 0.11]) d.limb('', [[leg, -0.16], [leg, -0.01]], [0.018]);
  d.disc('', 0.17, -0.28, 0.06, 0.05);
  d.facet('', [0.14, -0.3], [0.13, -0.38], [0.19, -0.32]);
  d.limb('', [[-0.12, -0.21], [-0.2, -0.33]], [0.018, 0.01]);
});
function dogAbove(pen: Pen, x: number, y: number, coat: string, spot: string, turn = 0) {
  pen.at(x, y, 1, (d) => {
    d.limb(coat, [[0, 0.3], [0.08, 0.52]], [0.05, 0.025], 0.03);
    for (const [lx, ly] of [[-0.14, -0.18], [0.14, -0.18], [-0.14, 0.2], [0.14, 0.2]]) d.ball(coat, lx, ly, 0.055, 0.08, 0, 0.03);
    d.ball(coat, 0, 0, 0.16, 0.34, 0, 0.03);
    d.disc(spot, 0.03, 0.06, 0.09, 0.13);
    d.ball(coat, 0, -0.42, 0.12, 0.15, 0, 0.03);
    d.ball(coat, 0, -0.57, 0.06, 0.07, 0, 0.02);
    for (const side of [-1, 1]) d.ball(spot, side * 0.13, -0.4, 0.05, 0.09, side * 0.5, 0.02);
    d.disc(d.look.ink, 0, -0.63, 0.03);
  }, turn);
}

const ACTIONS: readonly Action[] = [
  // Walks with a bag
  {
    hands: [[-0.52, -0.3], [0.55, 0.18]],
    stance: { ...body, legs: LEGS_WALK, arms: [[[-0.09, -0.65], [-0.11, -0.49]], [[0.1, -0.65], [0.15, -0.5]]] },
    holds: (pen, a, b) => {
      pen.box(a, 0.4, 0.12, 0.3, 0.42, 0.06, 0.035);
      pen.arc(b, 0.035, 0.55, 0.32, 0.08, 0, TAU);
    },
    casts: (pen) => pen.flat('', 0.06, -0.48, 0.18, 0.2, 0.02),
  },
  // Walks a dog
  {
    hands: [[-0.5, 0.12], [0.5, -0.36]],
    stance: { ...body, legs: LEGS_WALK, arms: [[[-0.1, -0.66], [-0.14, -0.52]], [[0.12, -0.68], [0.24, -0.62]]] },
    holds: (pen, a, b, coat) => {
      pen.curve(a, 0.045, [[0.5, -0.36], [0.75, -0.7], [0.5, -1.02]]);
      dogAbove(pen, 0.42, -1.4, coat, b, 0.15);
    },
    casts: (pen) => {
      pen.limb('', [[0.24, -0.62], [0.52, -0.28]], [0.006]);
      dog(pen, 0.5);
    },
  },
  // Waves to somebody
  {
    hands: [[-0.5, 0.05], [0.52, -0.5]],
    stance: { ...body, legs: LEGS_STAND, arms: [[[-0.12, -0.66], [-0.09, -0.52]], [[0.17, -0.86], [0.22, -1.04]]] },
  },
  // Takes a picture
  {
    hands: [[-0.2, -0.5], [0.2, -0.5]],
    stance: { ...body, legs: LEGS_STAND, arms: [[[0.08, -0.68], [0.17, -0.82]], [[0.1, -0.7], [0.19, -0.84]]] },
    holds: (pen) => {
      pen.box(pen.look.ink, -0.2, -0.68, 0.4, 0.2, 0.04, 0.03);
      pen.ball(pen.look.pale, 0, -0.72, 0.09, 0.07, 0, 0.03);
    },
    casts: (pen) => pen.flat('', 0.15, -0.93, 0.13, 0.09),
  },
  // Holds a bunch of balloons
  {
    hands: [[-0.52, 0.1], [0.3, -0.45]],
    stance: { ...body, legs: LEGS_STAND, arms: [[[-0.12, -0.66], [-0.1, -0.52]], [[0.13, -0.68], [0.16, -0.84]]] },
    holds: (pen, a, b) => {
      for (const [i, [x, y]] of ([[0.62, -0.62], [0.96, -0.36], [0.44, -1.0], [0.88, -0.92], [1.2, -0.7]] as const).entries()) {
        pen.line(pen.look.ink, 0.012, [0.3, -0.45], [x, y]);
        const color = [a, b, near(pen.look, 48, 0.8), pen.look.pale, a][i];
        pen.ball(color, x, y, 0.25, 0.25, 0, 0.035);
        pen.disc(light(pen.look, color, 0.6), x - 0.08, y - 0.09, 0.05, 0.035, -0.7);
      }
    },
    casts: (pen) => {
      for (const [x, y] of [[0.1, -1.36], [0.28, -1.3], [0.2, -1.52], [0.4, -1.45], [0.03, -1.55]]) {
        pen.disc('', x, y, 0.09, 0.105);
        pen.limb('', [[0.16, -0.84], [x, y]], [0.005]);
      }
    },
  },
  // Plays the violin
  {
    hands: [[-0.36, -0.52], [0.36, -0.3]],
    stance: { ...body, legs: LEGS_STAND, arms: [[[0.12, -0.7], [0.25, -0.86]], [[0.07, -0.64], [0.2, -0.72]]] },
    holds: (pen, a) => {
      const wood = deep(pen.look, near(pen.look, 24, 0.44), 0.1);
      pen.at(-0.14, -0.34, 1, (violin) => {
        violin.line(violin.look.ink, 0.06, [0, 0], [0, -0.52]);
        violin.blob(wood, [[0, -0.18], [0.12, -0.13], [0.08, 0], [0.15, 0.13], [0, 0.22], [-0.15, 0.13], [-0.08, 0], [-0.12, -0.13]], 0.025);
      }, -0.7);
      pen.line(a, 0.03, [0.4, -0.2], [-0.5, -0.62]);
    },
    casts: (pen) => {
      pen.disc('', 0.13, -0.83, 0.07, 0.035, -0.4);
      pen.limb('', [[0.12, -0.84], [0.3, -0.9]], [0.012]);
      pen.limb('', [[0.17, -0.66], [0.17, -1.05]], [0.007]);
    },
  },
  // Eats an ice cream
  {
    hands: [[-0.5, 0.08], [0.24, -0.52]],
    stance: { ...body, legs: LEGS_WALK, arms: [[[-0.1, -0.65], [-0.08, -0.5]], [[0.12, -0.66], [0.17, -0.82]]] },
    holds: (pen, a, b) => {
      pen.ball(a, 0.24, -0.62, 0.13, 0.13, 0, 0.03);
      pen.ball(b, 0.33, -0.7, 0.1, 0.1, 0, 0.03);
    },
    casts: (pen) => {
      pen.poly('', [[0.13, -0.92], [0.21, -0.92], [0.17, -0.8]]);
      pen.disc('', 0.17, -0.95, 0.045);
    },
  },
  // A child on the shoulders
  {
    hands: [[-0.34, -0.3], [0.34, -0.3]],
    stance: { ...body, legs: LEGS_WALK, arms: [[[0.09, -0.76], [0.08, -0.9]], [[0.11, -0.72], [0.09, -0.86]]] },
    casts: (pen) => {
      pen.flat('', -0.06, -1.24, 0.12, 0.2, 0.04);
      pen.disc('', 0, -1.32, 0.062);
      pen.limb('', [[0.02, -1.2], [0.17, -1.3], [0.26, -1.42]], [0.02]);
      pen.limb('', [[-0.02, -1.2], [-0.16, -1.3], [-0.25, -1.42]], [0.02]);
      pen.limb('', [[0.03, -1.05], [0.09, -0.86]], [0.025]);
    },
  },
  // Dances alone
  {
    hands: [[-0.72, -0.16], [0.72, 0.06]],
    stance: { hip: [0, -0.48], neck: [-0.02, -0.78], face: 1, legs: [[[-0.02, -0.25], [-0.04, -0.03]], [[0.16, -0.4], [0.08, -0.22]]], arms: [[[-0.18, -0.86], [-0.26, -1.0]], [[0.16, -0.84], [0.28, -0.94]]], swing: 0.12, flare: 0.2 },
  },
];

/** Juggles balls or clubs, the middle of a circle of people */
const JUGGLER: Action = {
  hands: [[-0.55, -0.35], [0.55, -0.35]],
  stance: { ...body, face: 0, legs: LEGS_STAND, arms: [[[-0.15, -0.64], [-0.22, -0.78]], [[0.15, -0.64], [0.22, -0.78]]] },
  casts: (pen) => {
    for (const [x, y] of [[-0.22, -0.9], [-0.18, -1.2], [-0.02, -1.42], [0.16, -1.24], [0.23, -0.96]]) pen.disc('', x, y, 0.052);
  },
};
const GROOM: Action = { hands: [[-0.5, 0.1], [0.5, -0.12]], stance: { ...body, legs: LEGS_STAND, arms: [[[-0.1, -0.66], [-0.09, -0.5]], [[0.12, -0.67], [0.2, -0.6]]] } };
const CHEER: Action = {
  hands: [[-0.5, -0.5], [0.5, -0.5]],
  stance: { ...body, face: 0, legs: LEGS_STAND, arms: [[[-0.16, -0.88], [-0.2, -1.06]], [[0.16, -0.88], [0.2, -1.06]]] },
};

interface Person {
  x: number;
  y: number;
  turn: number;
  size: number;
  hat: HatName;
  action: Action;
  dress: Dress;
  shoe: string;
  things: [string, string];
  skirt: boolean;
}

function drawFromAbove(pen: Pen, { hat, action, dress, shoe, things, skirt }: Person, hatScale: number) {
  const { look } = pen;
  const { skin, top } = dress;
  for (const [x, y] of [[-0.16, -0.36], [0.17, 0.33]]) pen.ball(shoe, x, y, 0.085, 0.17, 0, 0.03);
  if (skirt) pen.blob(light(look, top, 0.12), Array.from({ length: 16 }, (_, i): Dot => [Math.cos((i * TAU) / 16) * (i % 2 ? 0.52 : 0.45), 0.05 + Math.sin((i * TAU) / 16) * (i % 2 ? 0.46 : 0.39)]), 0.04);
  action.hands.forEach((hand, i) => {
    const side = i ? 1 : -1;
    const elbow: Dot = [side * 0.55, (hand[1] - 0.02) * 0.4];
    pen.limb(skin, [[side * 0.4, 0.02], elbow, hand], [0.09, 0.075, 0.055], 0.04);
    pen.limb(top, [[side * 0.38, 0.03], elbow, between(elbow, hand, 0.5)], [0.12, 0.1, 0.085], 0.04);
  });
  pen.form(top, (c) => {
    c.moveTo(-0.5, 0.02);
    c.bezierCurveTo(-0.52, -0.2, -0.2, -0.17, 0, -0.17);
    c.bezierCurveTo(0.2, -0.17, 0.52, -0.2, 0.5, 0.02);
    c.bezierCurveTo(0.46, 0.27, 0.2, 0.26, 0, 0.26);
    c.bezierCurveTo(-0.2, 0.26, -0.46, 0.27, -0.5, 0.02);
  }, 0.04);
  if (pen.pixel > 34) for (const side of [-1, 1]) pen.curve(things[1], 0.045, [[side * 0.32, -0.12], [side * 0.36, 0.04], [side * 0.3, 0.19]]);
  action.holds?.(pen, things[0], things[1], dress.hair);
  pen.at(0, hat === 'umbrella' ? -0.1 : -0.03, hatScale, (head) => {
    if (hat !== 'umbrella') head.ball(skin, 0, -0.06, 0.2, 0.23, 0, 0.03);
    (HATS[hat] as Hat).above(head, dress);
  }, 0, false, 0.036);
}

function castShadow(pen: Pen, { hat, action, dress, skirt }: Person) {
  drawPerson(pen, { ...dress, low: dress.top, trim: dress.top, shoe: dress.top, skirt, style: 0 }, action.stance, { head: (HATS[hat] as Hat).side });
  action.casts?.(pen);
}

// scheme-mode: background tints the paving, hats, clothes and stalls take turns through the palette
export const crowdHatsOverhead: PatternGenerator = {
  name: 'crowd-hats-overhead',
  displayName: 'Crowd of Hats Overhead',
  description:
    'A busy town square from straight above, where people are mostly hats: straw hats, turbans, bowlers, party hats, a chef, a bride, umbrellas, a juggler and a fountain, with dogs, balloons and long shadows that show what everybody does.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const hatSize = getParam(options, paramDefs, 'hatSize');
    const crowding = getParam(options, paramDefs, 'crowding');
    const events = getParam(options, paramDefs, 'events');

    const look = lookOf(bg, fgColors);
    const unit = Math.min(width, height) / granularity;
    const inPicture = pictureTest(options, { unit });
    const plan = forkRand(rand);
    const [flowA, flowB, flowC, heroX, heroY, heroKind] = rolls(plan, 6);
    const warmest = look.single ? look.brights[0] : nearestHue(look.brights, 35);
    const ground = look.single ? lerpColor(look.pale, look.ink, look.night ? 0.34 : 0.1) : look.night ? toned(look, lerpColor(bg, warmest, 0.25), 0.4) : lerpColor(lerpColor(bg, warmest, 0.14), look.ink, 0.05);
    const joint = lerpColor(ground, look.ink, 0.13);
    const slab = lerpColor(ground, look.pale, look.night ? 0.07 : 0.32);

    // Paving: slabs in a running bond, and large rings laid in the stone
    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.006);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const cell = 0.15;
    pen.stroke(joint, 0.0035, (c) => {
      for (let j = -Math.ceil(halfY / cell); j <= halfY / cell; j++) {
        c.moveTo(-halfX, j * cell);
        c.lineTo(halfX, j * cell);
        for (let i = -Math.ceil(halfX / cell) - 1; i <= halfX / cell; i++) {
          const x = (i + (j % 2 ? 0.5 : 0)) * cell;
          c.moveTo(x, j * cell);
          c.lineTo(x, (j + 1) * cell);
        }
      }
    });
    const slabAt = forkPlaces(rand);
    ctx.fillStyle = slab;
    ctx.beginPath();
    for (let j = -Math.ceil(halfY / cell); j <= halfY / cell; j++) {
      for (let i = -Math.ceil(halfX / cell) - 1; i <= halfX / cell; i++) {
        if (slabAt(i, j)() < 0.3) ctx.rect((i + (j % 2 ? 0.5 : 0)) * cell + 0.004, j * cell + 0.004, cell - 0.008, cell - 0.008);
      }
    }
    ctx.fill();

    const size = 0.088;
    const reachOf = 0.215 * hatSize;
    const hero = { x: width / 2 + (heroX - 0.5) * 0.7 * unit, y: height / 2 + (heroY - 0.5) * 0.3 * unit, r: reachOf * 1.08 * unit };
    const tossed = tossLayout(rand, {
      width: width + unit * 0.6,
      height: height + unit * 0.6,
      granularity: (granularity * (Math.min(width, height) + unit * 0.6)) / Math.min(width, height),
      gap: 0.004,
      accept: (x, y, r) => Math.hypot(x - unit * 0.3 - hero.x, y - unit * 0.3 - hero.y) > hero.r + r,
      tiers: [
        { radius: reachOf, jitter: 0.06, fill: events * 0.75 },
        { radius: 0.086 * hatSize, jitter: 0.1, fill: crowding },
        { radius: 0.05 * hatSize, jitter: 0.1, fill: crowding * 0.7 },
      ],
    });
    // The layout covers a margin around the picture, so that shadows from outside fall into it.
    const items = [
      { x: (hero.x - width / 2) / unit, y: (hero.y - height / 2) / unit, r: hero.r / unit, rotation: heroKind * TAU, tier: 0, rand: plan },
      ...tossed.map((item) => ({ ...item, x: (item.x - width / 2) / unit - 0.3, y: (item.y - height / 2) / unit - 0.3, r: item.r / unit })),
    ];

    const colors = look.single ? [look.ink, look.brights[1], look.brights[0]] : look.brights;
    const straw = near(look, 45, 0.8);
    // One low sun: every shadow falls the same way, and all of them merge.
    const sun = 0.62;
    const people: Person[] = [];
    const under: (() => void)[] = [];
    const over: (() => void)[] = [];
    const lowShade: ((pen: Pen) => void)[] = [];
    const roundShade = (x: number, y: number, r: number) => (shade: Pen) => shade.disc('', x + Math.cos(sun) * r * 0.28, y + Math.sin(sun) * r * 0.28, r);
    const birds: (() => void)[] = [];
    const makePerson = (own: Rand, x: number, y: number, turn: number, given: Partial<Pick<Person, 'hat' | 'action' | 'skirt'>> & { slim?: boolean; hatColor?: string; topColor?: string } = {}, scale = 1): Person => {
      const [skinRoll, hairRoll, topRoll, hatRoll, bandRoll, kind, act, shoeRoll, thingRoll, dressRoll] = rolls(own, 10);
      const hat = given.hat ?? pick(given.slim ? SLIM : STREET, kind);
      const top = given.topColor ?? distinct(ground, [pick(colors, topRoll), ...colors], 70);
      const natural = hat === 'straw' || hat === 'leaf' || hat === 'wide';
      const hatColor = given.hatColor ?? (natural && !look.single ? lerpColor(straw, look.pale, hatRoll * 0.35) : hat === 'bowler' ? lerpColor(look.ink, look.pale, 0.12) : distinct(top, [pick(withoutColor(colors, top), hatRoll), ...colors, look.pale], 80));
      const skin = pick(look.skins, skinRoll);
      return {
        x,
        y,
        turn,
        size: size * hatSize * scale,
        hat,
        action: given.action ?? (act < 0.34 ? ACTIONS[0] : pick(ACTIONS, (act - 0.34) / 0.66)),
        dress: { skin, hair: pick(look.hairs, hairRoll), top, hat: hatColor, band: distinct(hatColor, [pick(withoutColor(colors, hatColor), bandRoll), look.pale, look.ink], 110) },
        shoe: contrastingColor(ground, [look.ink, pick(colors, shoeRoll)], 1.8),
        things: [distinct(ground, [pick(colors, thingRoll), look.ink], 90), look.pale],
        skirt: given.skirt ?? dressRoll < 0.4,
      };
    };

    for (const { x, y, r, rotation, tier, rand: own } of items) {
      const [kind, one, two, there] = rolls(own, 4);
      const [a, b] = [pick(colors, one), pick(withoutColor(colors, pick(colors, one)), two)];
      if (!inPicture(x, y, r + 0.32)) continue;
      const ring = (n: number, radius: number, given: (i: number) => Parameters<typeof makePerson>[4], open = 0) => {
        for (let i = 0; i < n; i++) {
          const t = open + ((i + 0.5) / n) * (TAU - open * 2) + rotation;
          people.push(makePerson(own, x + Math.cos(t) * radius, y + Math.sin(t) * radius, t - Math.PI / 2, { slim: true, ...given(i) }));
        }
      };
      if (tier === 0) {
        const count = Math.max(6, Math.round(((r - 0.05 * hatSize) * TAU) / (0.108 * hatSize)));
        const rim = r - 0.055 * hatSize;
        const which = Math.floor(kind * 5);
        if (which === 0) {
          // A juggler on a round carpet, a hat for coins, and a circle of people
          under.push(() => pen.at(x, y, r, (rug) => {
            rug.ball(a, 0, 0, 0.42, 0.42, 0, 0.03);
            rug.ball(look.pale, 0, 0, 0.35, 0.35, 0, 0);
            for (let i = 0; i < 12; i++) rug.disc(b, Math.cos(i * 0.5236) * 0.28, Math.sin(i * 0.5236) * 0.28, 0.035);
            rug.ball(a, 0, 0, 0.2, 0.2, 0, 0);
            rug.ball(look.ink, 0.3, 0.42, 0.075, 0.09, 0, 0.02);
            for (const [dx, dy] of [[0.28, 0.4], [0.32, 0.44], [0.3, 0.37]]) rug.disc(straw, dx, dy, 0.022);
          }, rotation));
          const star = makePerson(own, x, y, rotation, { hat: 'party', action: JUGGLER, skirt: false }, 1.15);
          people.push(star);
          // Balls that fly higher come closer to the eye.
          over.push(() => pen.at(x, y, r, (air) => {
            for (let i = 0; i < 6; i++) {
              const [t, big] = [(i / 5) * Math.PI, 0.052 + Math.sin((i / 5) * Math.PI) * 0.03];
              air.ball([a, b, look.pale][i % 3], Math.cos(t) * 0.25, -0.17 - Math.sin(t) * 0.24, big, big, 0, 0.02);
            }
          }, rotation));
          ring(count, rim, (i) => ({ action: i % 4 === 0 ? CHEER : ACTIONS[[2, 3, 6][i % 3]] }));
        } else if (which === 1) {
          // A wedding with petals in the air
          under.push(() => pen.at(x, y, r, (rug) => {
            rug.box(a, -0.28, -0.72, 0.56, 1.44, 0.02, 0.025);
            rug.box(light(look, a, 0.25), -0.2, -0.72, 0.4, 1.44, 0, 0);
          }, rotation));
          const [cos, sin] = [Math.cos(rotation), Math.sin(rotation)];
          const at = (dx: number, dy: number): Dot => [x + (dx * cos - dy * sin) * r, y + (dx * sin + dy * cos) * r];
          people.push(makePerson(own, ...at(-0.13, -0.05), rotation, { hat: 'bride', action: GROOM, hatColor: look.pale, topColor: look.pale, skirt: true }));
          people.push(makePerson(own, ...at(0.16, -0.05), rotation, { hat: 'bowler', action: GROOM, topColor: look.ink, skirt: false }));
          const each = Math.floor(count * 0.36);
          for (const side of [-1, 1]) for (let i = 0; i < each; i++) {
            const t = ((i + 0.5) / each - 0.5) * 2;
            people.push(makePerson(own, ...at(side * (0.8 - Math.abs(t) * 0.14), t * 0.72), rotation + (side < 0 ? Math.PI / 2 : -Math.PI / 2), { slim: true, action: i % 2 ? CHEER : ACTIONS[2] }));
          }
          const petals = rolls(forkRand(own), 90);
          over.push(() => {
            for (let i = 0; i < 30; i++) {
              const [px, py] = at((petals[i * 3] - 0.5) * 1.15, (petals[i * 3 + 1] - 0.5) * 1.5);
              pen.disc([a, b, look.pale][i % 3], px, py, 0.0055 * hatSize, 0.0035 * hatSize, petals[i * 3 + 2] * TAU);
            }
          });
        } else if (which === 2) {
          // A fountain
          const water = look.single ? lerpColor(look.pale, look.ink, 0.45) : vivid(nearestHue(look.brights, 205), look.night ? 42 : 58);
          under.push(() => pen.at(x, y, r, (basin) => {
            basin.ball(lerpColor(ground, look.pale, 0.5), 0, 0, 0.78, 0.78, 0, 0.025);
            basin.ball(water, 0, 0, 0.67, 0.67, 0, 0.02);
            rings(basin, light(look, water, 0.45), 0.018, [0.58, 0.47, 0.37]);
            for (let i = 0; i < 16; i++) basin.curve(look.pale, 0.02, [[Math.cos((i * TAU) / 16) * 0.12, Math.sin((i * TAU) / 16) * 0.12], [Math.cos((i * TAU) / 16) * 0.3, Math.sin((i * TAU) / 16) * 0.3], [Math.cos((i * TAU) / 16 + 0.08) * 0.5, Math.sin((i * TAU) / 16 + 0.08) * 0.5]]);
            basin.ball(lerpColor(ground, look.pale, 0.5), 0, 0, 0.19, 0.19, 0, 0.02);
            basin.ball(water, 0, 0, 0.13, 0.13, 0, 0);
            basin.disc(look.pale, 0, 0, 0.05);
            for (let i = 0; i < 5; i++) {
              const [px, py] = [Math.cos(i * 1.4 + 0.5) * 0.73, Math.sin(i * 1.4 + 0.5) * 0.73];
              basin.at(px, py, 0.16, (bird) => {
                bird.ball(lerpColor(look.ink, look.pale, 0.45), 0, 0, 0.22, 0.42, 0, 0.08);
                bird.ball(lerpColor(look.ink, look.pale, 0.25), 0, -0.4, 0.13, 0.15, 0, 0.06);
              }, i * 1.4);
            }
          }, rotation));
          lowShade.push(roundShade(x, y, r * 0.8));
          ring(Math.round(count * 0.72), r * 0.94, (i) => ({ action: ACTIONS[[0, 6, 3, 8][i % 4]] }), 0.45);
        } else if (which === 3) {
          // A stall with a striped awning, and a queue that winds around it
          const tilt = rotation * 0.12 - 0.35;
          const [cos, sin] = [Math.cos(tilt), Math.sin(tilt)];
          const at = (dx: number, dy: number): Dot => [x + (dx * cos - dy * sin) * r, y + (dx * sin + dy * cos) * r];
          lowShade.push((shade) => shade.poly('', ([[-0.68, -0.42], [0.68, -0.42], [0.68, 0.54], [-0.68, 0.54]] as const).map(([dx, dy]): Dot => {
            const [px, py] = at(dx, dy);
            return [px + Math.cos(sun) * r * 0.26, py + Math.sin(sun) * r * 0.26];
          })));
          over.push(() => pen.at(x, y, r, (stall) => {
            stall.box(b, -0.62, 0.3, 1.24, 0.24, 0.03, 0.025);
            for (let i = 0; i < 9; i++) for (const row of [0, 1]) stall.ball([straw, near(look, 8, 0.5), near(look, 130, 0.5)][Math.floor(i / 3)], -0.5 + i * 0.125, 0.4 + row * 0.08, 0.05, 0.05, 0, 0.015);
            for (let i = 0; i < 8; i++) stall.form(i % 2 ? look.pale : a, (c) => {
              const x0 = -0.68 + i * 0.17;
              c.moveTo(x0, -0.42);
              c.lineTo(x0 + 0.17, -0.42);
              c.lineTo(x0 + 0.17, 0.26);
              c.arc(x0 + 0.085, 0.26, 0.085, 0, Math.PI);
              c.closePath();
            }, 0.02);
            stall.line(deep(look, a, 0.4), 0.018, [-0.68, -0.12], [0.68, -0.12]);
          }, tilt));
          const line: readonly Dot[] = [[0.34, 0.74], [-0.12, 0.8], [-0.58, 0.8], [-0.98, 0.58], [-1.1, 0.12], [-1.08, -0.36], [-0.84, -0.78]];
          line.forEach(([dx, dy], i) => {
            const ahead = i ? line[i - 1] : ([0.34, 0] as const);
            people.push(makePerson(own, ...at(dx, dy), tilt + Math.atan2(ahead[1] - dy, ahead[0] - dx) + Math.PI / 2, { slim: true, action: ACTIONS[[2, 6, 0, 2, 0, 6, 0][i]] }));
          });
        } else {
          // Children in party hats dance around a cake
          under.push(() => pen.at(x, y, r, (table) => {
            table.ball(look.pale, 0, 0, 0.44, 0.44, 0, 0.025);
            for (let i = 0; i < 16; i++) table.disc(i % 2 ? a : b, Math.cos((i * TAU) / 16) * 0.39, Math.sin((i * TAU) / 16) * 0.39, 0.03);
            table.ball(near(look, 340, 0.68), 0, 0, 0.24, 0.24, 0, 0.02);
            table.ball(look.pale, 0, 0, 0.17, 0.17, 0, 0);
            for (let i = 0; i < 7; i++) table.ball(straw, Math.cos(i * 0.898) * 0.11, Math.sin(i * 0.898) * 0.11, 0.024, 0.024, 0, 0.012);
            for (const [gx, gy, color] of [[-0.3, 0.12, a], [0.31, -0.08, b], [0.08, -0.32, a]] as const) {
              table.box(color, gx - 0.06, gy - 0.06, 0.12, 0.12, 0.01, 0.016);
              table.line(look.pale, 0.02, [gx - 0.06, gy], [gx + 0.06, gy]);
              table.line(look.pale, 0.02, [gx, gy - 0.06], [gx, gy + 0.06]);
            }
          }, rotation));
          lowShade.push(roundShade(x, y, r * 0.46));
          ring(Math.round(count * 0.86), rim * 0.92, () => ({ hat: 'party', action: { ...CHEER, hands: [[-0.66, -0.05], [0.66, -0.05]] } }));
        }
        continue;
      }
      // Everybody else drifts along with the streams of the crowd.
      const flow = flowA * TAU + Math.sin(x * 2.1 + flowB * TAU) * 0.9 + Math.cos(y * 2.6 + flowC * TAU) * 0.9 + (there - 0.5) * 0.5;
      if (tier === 1) people.push(makePerson(own, x, y, flow));
      else if (kind < 0.5) people.push(makePerson(own, x, y, flow, { hat: pick(['hair', 'peak', 'bobble', 'party', 'fez'] as const, one), action: ACTIONS[[2, 4, 6, 0][Math.floor(kind * 8)]] }, 0.72));
      else if (kind < 0.68) over.push(() => pen.at(x, y, 0.075 * hatSize, (d) => dogAbove(d, 0, 0, pick(look.hairs, one), look.pale), flow, false, 0.03));
      else {
        // Pigeons after crumbs
        const steps = rolls(own, 15);
        birds.push(() => {
          for (let i = 0; i < 5; i++) pen.at(x + (steps[i * 3] - 0.5) * r * 2.2, y + (steps[i * 3 + 1] - 0.5) * r * 2.2, 0.03 * hatSize, (bird) => {
            bird.poly(lerpColor(look.ink, look.pale, look.night ? 0.55 : 0.3), [[-0.12, 0.2], [0.12, 0.2], [0.16, 0.66], [-0.16, 0.66]], 0.07);
            bird.ball(lerpColor(look.ink, look.pale, look.night ? 0.75 : 0.5), 0, 0, 0.24, 0.42, 0, 0.07);
            bird.ball(lerpColor(look.ink, look.pale, 0.35), 0, -0.42, 0.14, 0.16, 0, 0.06);
          }, steps[i * 3 + 2] * TAU);
        });
      }
    }

    const shadow = withAlpha(look.single ? look.ink : lerpColor(look.ink, '#000000', 0.35), look.night ? 0.46 : 0.3);
    for (const paint of under) paint();
    ctx.fillStyle = shadow;
    ctx.beginPath();
    for (const person of people) {
      if (!inPicture(person.x + 0.12, person.y + 0.08, 0.3)) continue;
      ctx.save();
      ctx.translate(person.x, person.y);
      ctx.rotate(sun + Math.PI / 2);
      const tall = person.size * 2.7;
      ctx.scale(tall, tall);
      castShadow(new Pen(ctx, look, unit * tall, 0, 'plain'), person);
      ctx.restore();
    }
    for (const shade of lowShade) shade(new Pen(ctx, look, unit, 0, 'plain'));
    ctx.fill();
    for (const paint of birds) paint();
    for (const person of people) {
      if (inPicture(person.x, person.y, person.size * 2)) pen.at(person.x, person.y, person.size, (figure) => drawFromAbove(figure, person, 1), person.turn, false, 0.036);
    }
    for (const paint of over) paint();
    ctx.restore();
  },
};
