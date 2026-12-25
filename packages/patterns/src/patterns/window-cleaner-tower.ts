import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'paneSize', label: 'Pane Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'reflections', label: 'Reflections', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'cleaners', label: 'Cleaners', min: 0.4, max: 1, step: 0.05, defaultValue: 0.8 },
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

// ── The facade: glass panes between slim posts and floor strips ─────────

const [COLUMN, STOREY] = [0.25, 0.41];
const [PANE_W, PANE_H] = [0.232, 0.352];
/** Height of one mirrored skyline; a bank of clouds hides where the next one starts */
const SKYLINE = 1.36;

// ── What gets wiped into the dirt, about one unit wide ─────────

const ribbon = (points: readonly Dot[], width: number) => (c: Ctx) => {
  const spots = sampleLimb(points, [width], 5);
  const side = (sign: number) => spots.map(([x, y, w], i): Dot => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(spots.length - 1, i + 1)]];
    const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
    return [x + Math.sin(turn) * w * sign, y - Math.cos(turn) * w * sign];
  });
  for (const point of side(1)) c.lineTo(...point);
  for (const point of side(-1).reverse()) c.lineTo(...point);
  c.closePath();
};
const WIPES: readonly ((c: Ctx) => void)[] = [
  // Heart
  (c) => {
    c.moveTo(0, 0.42);
    c.bezierCurveTo(-0.75, -0.05, -0.42, -0.62, 0, -0.24);
    c.bezierCurveTo(0.42, -0.62, 0.75, -0.05, 0, 0.42);
    c.closePath();
  },
  // Star
  (c) => {
    for (let i = 0; i < 10; i++) c.lineTo(Math.sin(i * 0.6283) * (i % 2 ? 0.22 : 0.5), -Math.cos(i * 0.6283) * (i % 2 ? 0.22 : 0.5));
    c.closePath();
  },
  // Spiral
  ribbon(Array.from({ length: 20 }, (_, i): Dot => [Math.cos(i * 0.62) * (0.06 + i * 0.021), Math.sin(i * 0.62) * (0.06 + i * 0.021)]), 0.052),
  // One long stroke to and fro
  ribbon([[-0.5, -0.45], [0.3, -0.42], [0.45, -0.28], [0.3, -0.14], [-0.3, -0.14], [-0.45, 0], [-0.3, 0.14], [0.3, 0.14], [0.45, 0.28], [0.3, 0.42], [-0.5, 0.45]], 0.072),
  // Cat
  (c) => {
    c.moveTo(-0.4, -0.45);
    c.lineTo(-0.16, -0.26);
    c.quadraticCurveTo(0, -0.3, 0.16, -0.26);
    c.lineTo(0.4, -0.45);
    c.bezierCurveTo(0.52, 0.1, 0.36, 0.42, 0, 0.42);
    c.bezierCurveTo(-0.36, 0.42, -0.52, 0.1, -0.4, -0.45);
    c.closePath();
  },
  // Fish
  (c) => {
    c.moveTo(-0.5, 0.02);
    c.bezierCurveTo(-0.3, -0.38, 0.12, -0.34, 0.26, -0.04);
    c.lineTo(0.52, -0.26);
    c.quadraticCurveTo(0.42, 0, 0.52, 0.28);
    c.lineTo(0.26, 0.08);
    c.bezierCurveTo(0.12, 0.38, -0.3, 0.4, -0.5, 0.02);
    c.closePath();
  },
  // Flower
  (c) => {
    for (let i = 0; i < 6; i++) c.arc(Math.cos(i * 1.0472) * 0.27, Math.sin(i * 1.0472) * 0.27, 0.19, i * 1.0472 - 1.314, i * 1.0472 + 1.314);
    c.closePath();
  },
  // Moon
  (c) => {
    c.arc(0, 0, 0.46, 0.5, 5.3);
    c.quadraticCurveTo(-0.16, -0.02, Math.cos(0.5) * 0.46, Math.sin(0.5) * 0.46);
    c.closePath();
  },
  // Three waves
  (c) => {
    for (const y of [-0.28, 0, 0.28]) ribbon([[-0.5, y], [-0.3, y - 0.1], [-0.1, y + 0.02], [0.1, y - 0.1], [0.3, y + 0.02], [0.5, y - 0.08]], 0.06)(c);
  },
  // Butterfly
  (c) => {
    for (const side of [-1, 1]) {
      c.moveTo(side * 0.03, 0.02);
      c.bezierCurveTo(side * 0.16, -0.62, side * 0.66, -0.44, side * 0.42, -0.04);
      c.bezierCurveTo(side * 0.56, 0.22, side * 0.26, 0.52, side * 0.03, 0.08);
      c.closePath();
    }
  },
];

// ── The cleaners, one unit tall ─────────

interface Tone {
  a: string;
  b: string;
  wood: string;
}
interface Job {
  stance: Stance;
  /** Things in their hands */
  things?: (pen: Pen, tone: Tone) => void;
}
const STANDING: Stance['legs'] = [[[-0.05, -0.27], [-0.06, -0.03]], [[0.05, -0.27], [0.06, -0.03]]];
const upright = { hip: [0, -0.5] as Dot, neck: [0.01, -0.8] as Dot, face: 1, legs: STANDING };

function squeegee(pen: Pen, tone: Tone, from: Dot, to: Dot, turn: number) {
  pen.limb(tone.wood, [from, to], [0.014], 0.016);
  pen.at(...to, 1, (head) => {
    head.box(tone.b, -0.17, -0.045, 0.34, 0.055, 0.02);
    head.flat(head.look.ink, -0.18, -0.07, 0.36, 0.028, 0.01);
  }, turn);
}
const bubbles = (pen: Pen, spots: readonly (readonly [number, number, number])[]) => {
  for (const [x, y, r] of spots) {
    pen.disc(withAlpha(pen.look.pale, 0.35), x, y, r);
    pen.arc(pen.look.pale, 0.014, x, y, r, 0, TAU);
    pen.arc(pen.look.pale, 0.02, x, y, r * 0.62, 3.5, 4.5);
  }
};
const sandwich = (pen: Pen, x: number, y: number) => {
  pen.poly(near(pen.look, 40, 0.75), [[x - 0.05, y + 0.04], [x + 0.09, y + 0.04], [x + 0.02, y - 0.08]], 0.018);
  pen.line(near(pen.look, 120, 0.5), 0.018, [x - 0.03, y + 0.015], [x + 0.065, y + 0.015]);
};
const mug = (pen: Pen, color: string, x: number, y: number) => {
  pen.arc(color, 0.018, x + 0.055, y - 0.02, 0.025, -1.6, 1.6);
  pen.box(color, x - 0.04, y - 0.06, 0.08, 0.09, 0.012, 0.018);
  for (const dx of [-0.015, 0.02]) pen.curve(pen.look.pale, 0.012, [[x + dx, y - 0.09], [x + dx + 0.015, y - 0.13], [x + dx - 0.01, y - 0.17]]);
};

const DECK: readonly Job[] = [
  // Wipes high up
  {
    stance: { ...upright, arms: [[[-0.1, -0.66], [0.07, -0.72]], [[0.17, -0.86], [0.2, -1.03]]] },
    things: (pen, tone) => squeegee(pen, tone, [0.05, -0.68], [0.36, -1.42], 0.3),
  },
  // Juggles sponges
  {
    stance: { ...upright, face: 0, arms: [[[-0.15, -0.64], [-0.23, -0.78]], [[0.15, -0.64], [0.23, -0.78]]] },
    things: (pen, { a, b }) => {
      for (const [i, [x, y]] of ([[-0.25, -0.92], [-0.22, -1.17], [-0.02, -1.33], [0.2, -1.2], [0.27, -0.95]] as const).entries()) {
        pen.at(x, y, 1, (sponge) => {
          sponge.box(i % 2 ? a : b, -0.06, -0.04, 0.12, 0.08, 0.025, 0.018);
          for (const [dx, dy] of [[-0.03, -0.01], [0.01, 0.012], [0.035, -0.015]]) sponge.disc(deep(sponge.look, i % 2 ? a : b, 0.35), dx, dy, 0.009);
        }, i * 1.1);
      }
    },
  },
  // Waves at the people inside
  { stance: { ...upright, face: -1, arms: [[[0.13, -0.66], [0.1, -0.5]], [[-0.17, -0.86], [-0.2, -1.05]]] } },
  // Has a picnic
  {
    stance: { ...upright, arms: [[[-0.13, -0.66], [-0.16, -0.54]], [[0.14, -0.68], [0.13, -0.8]]] },
    things: (pen) => sandwich(pen, 0.14, -0.84),
  },
  // Plays the squeegee like a guitar
  {
    stance: { ...upright, hip: [-0.02, -0.5], neck: [0, -0.8], arms: [[[-0.16, -0.66], [-0.04, -0.6]], [[0.18, -0.7], [0.27, -0.76]]] },
    things: (pen, tone) => squeegee(pen, tone, [-0.14, -0.55], [0.42, -0.84], 1.1),
  },
  // Blows bubbles
  {
    stance: { ...upright, arms: [[[-0.12, -0.66], [-0.1, -0.5]], [[0.14, -0.7], [0.17, -0.85]]] },
    things: (pen, { b }) => {
      pen.line(b, 0.02, [0.17, -0.82], [0.17, -0.9]);
      pen.arc(b, 0.018, 0.17, -0.935, 0.034, 0, TAU);
      bubbles(pen, [[0.3, -0.97, 0.05], [0.42, -1.08, 0.075], [0.35, -1.24, 0.045], [0.55, -1.24, 0.095], [0.48, -1.42, 0.055], [0.68, -1.42, 0.065]]);
    },
  },
];
/** On a board that hangs from one rope */
const seat = { hip: [0, -0.5] as Dot, neck: [-0.03, -0.8] as Dot, face: 1, legs: [[[0.15, -0.49], [0.12, -0.27]], [[0.18, -0.47], [0.2, -0.24]]] as Stance['legs'] };
const HANGING: readonly Job[] = [
  {
    stance: { ...seat, arms: [[[0.02, -0.66], [0.14, -0.72]], [[0.15, -0.84], [0.22, -0.98]]] },
    things: (pen, tone) => squeegee(pen, tone, [0.13, -0.68], [0.36, -1.3], 0.35),
  },
  {
    stance: { ...seat, arms: [[[-0.02, -0.64], [0.1, -0.58]], [[0.12, -0.68], [0.12, -0.8]]] },
    things: (pen, { b }) => {
      sandwich(pen, 0.13, -0.84);
      pen.at(0.2, -0.56, 1, (lap) => mug(lap, b, 0, 0));
    },
  },
  { stance: { ...seat, arms: [[[-0.02, -0.64], [0.1, -0.56]], [[0.15, -0.86], [0.2, -1.04]]] } },
  {
    stance: { ...seat, arms: [[[-0.02, -0.64], [0.1, -0.56]], [[0.13, -0.7], [0.16, -0.84]]] },
    things: DECK[5].things,
  },
  // Wipes low
  {
    stance: { ...seat, arms: [[[0.0, -0.64], [0.13, -0.6]], [[0.17, -0.74], [0.32, -0.76]]] },
    things: (pen, tone) => squeegee(pen, tone, [0.22, -0.72], [0.56, -0.82], 1.35),
  },
];

/** A round hat with a small peak */
const helmet = (color: string, face: number) => (pen: Pen) => {
  pen.form(color, (c) => {
    c.moveTo(-0.082, -0.012);
    c.bezierCurveTo(-0.086, -0.125, 0.086, -0.125, 0.082, -0.012);
    c.quadraticCurveTo(0, -0.04, -0.082, -0.012);
  }, 0.02);
  pen.line(light(pen.look, color, 0.5), 0.014, [face * 0.03 - 0.03, -0.09], [face * 0.03 + 0.01, -0.092]);
};
/** Straps over the shoulders and around the waist */
const harness = (color: string) => (pen: Pen) => {
  for (const side of [-1, 1]) pen.line(color, 0.02, [side * 0.045, 0.01], [side * 0.03, 0.28]);
  pen.line(color, 0.022, [-0.062, 0.2], [0.062, 0.2]);
};

function bucket(pen: Pen, color: string, x: number, y: number, size: number) {
  pen.at(x, y, size, (b) => {
    b.arc(b.look.ink, 0.05, 0, 0, 0.42, Math.PI, TAU);
    b.poly(color, [[-0.45, 0], [0.45, 0], [0.34, 0.8], [-0.34, 0.8]], 0.09);
    b.line(light(b.look, color, 0.5), 0.09, [-0.24, 0.2], [-0.19, 0.62]);
    for (const [dx, r] of [[-0.28, 0.17], [0, 0.23], [0.27, 0.18]]) b.ball(b.look.pale, dx, -0.03, r, r, 0, 0.05);
  }, 0, false, 0.09);
}

function pigeon(pen: Pen, x: number, y: number, size: number, mirror: boolean) {
  pen.at(x, y, size, (p) => {
    const grey = lerpColor(p.look.ink, p.look.pale, 0.55);
    for (const dx of [-0.1, 0.12]) p.line(near(p.look, 15, 0.5), 0.07, [dx, -0.25], [dx, 0]);
    p.form(grey, (c) => {
      c.moveTo(-0.85, -0.3);
      c.quadraticCurveTo(-0.2, -0.75, 0.2, -0.85);
      c.bezierCurveTo(0.2, -1.2, 0.6, -1.2, 0.6, -0.9);
      c.bezierCurveTo(0.6, -0.4, 0.3, -0.2, 0, -0.2);
      c.quadraticCurveTo(-0.5, -0.2, -0.85, -0.3);
      c.closePath();
    });
    p.facet(near(p.look, 40, 0.7), [0.58, -0.96], [0.8, -0.86], [0.58, -0.82]);
    p.limb(lerpColor(p.look.ink, p.look.pale, 0.35), [[0.1, -0.55], [-0.6, -0.34]], [0.13, 0.04], 0);
    p.disc(p.look.ink, 0.44, -0.97, 0.05);
  }, 0, mirror, 0.08);
}

// scheme-mode: background becomes the frame of the tower, sky, towers and clothes take turns through the palette
export const windowCleanerTower: PatternGenerator = {
  name: 'window-cleaner-tower',
  displayName: 'Window Cleaner Tower',
  description:
    'A glass tower full of window cleaners on platforms and ropes, who wipe hearts, cats and spirals into the dirt, juggle sponges and have picnics, while the panes mirror clouds, birds and other towers with a small shift at every frame.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const paneSize = getParam(options, paramDefs, 'paneSize');
    const reflections = getParam(options, paramDefs, 'reflections');
    const cleaners = getParam(options, paramDefs, 'cleaners');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = (Math.min(width, height) * paneSize) / granularity;
    const plan = forkRand(rand);
    const [parity, rowParity, slideX, slideY, slideSky, slideLine] = rolls(plan, 6);
    const placeAt = forkPlaces(rand);
    const slotAt = forkPlaces(rand);
    const ropeAt = forkPlaces(rand);
    const towerAt = forkPlaces(rand);
    const cloudAt = forkPlaces(rand);

    const colors = look.single ? [ink, look.brights[1], look.brights[0]] : look.brights;
    const blue = look.single ? look.brights[0] : nearestHue(look.brights, 205);
    const skies = [0, 1, 2, 3].map((i) => (look.single ? toned(look, blue, (look.night ? 0.34 : 0.7) + i * 0.07) : vivid(blue, (look.night ? 34 : 64) + i * 6, 62)));
    const frame = look.night ? lerpColor(ink, blue, 0.12) : lerpColor(pale, ink, 0.05);
    const frameShade = lerpColor(frame, look.night ? pale : ink, look.night ? 0.16 : 0.2);
    const cloud = look.night ? lerpColor(skies[3], pale, 0.62) : lerpColor(pale, skies[3], 0.08);
    const cloudShade = lerpColor(cloud, skies[2], 0.45);
    const haze = withAlpha(look.night ? lerpColor(ink, pale, 0.42) : lerpColor(pale, ink, 0.16), mix(0.74, 0.58, reflections));
    const grime = withAlpha(lerpColor(ink, pale, look.night ? 0.2 : 0.35), 0.4);
    const roomWalls = [near(look, 45, 0.86), near(look, 20, 0.8), near(look, 160, 0.78), near(look, 280, 0.8)];

    ctx.fillStyle = frame;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.004);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const baseX = (slideX - 0.5) * COLUMN;
    const baseY = (slideY - 0.5) * 0.12 + STOREY * 0.24;
    const skyX = slideSky * 5;
    const skyY = (slideLine - 0.5) * 0.25 + SKYLINE * 0.62;

    // ── The mirrored picture. Its skylines repeat upwards, each in a bank of clouds. ─────────
    const puffs = (x: number, y: number, size: number, roll: number) => {
      const tops = [0.5, 0.78, 1, 0.7, 0.46].map((r, i) => r * (0.85 + ((roll * (i + 3) * 7.3) % 1) * 0.3));
      const outline = (c: Ctx, dy: number) => {
        tops.forEach((r, i) => {
          c.moveTo(x + (i - 2) * size * 0.62 + r * size * 0.55, y + dy);
          c.ellipse(x + (i - 2) * size * 0.62, y + dy, r * size * 0.55, r * size * 0.5, 0, 0, TAU);
        });
      };
      pen.form(cloudShade, (c) => outline(c, size * 0.13), 0);
      pen.form(cloud, (c) => outline(c, 0), 0);
    };
    const mirror = (x0: number, y0: number, x1: number, y1: number) => {
      const flat = (color: string, x: number, y: number, w: number, h: number) => {
        const [l, t, r, b] = [Math.max(x, x0), Math.max(y, y0), Math.min(x + w, x1), Math.min(y + h, y1)];
        if (r > l && b > t) pen.flat(color, l, t, r - l, b - t);
      };
      for (let band = Math.floor((y0 - 0.2 - skyY) / SKYLINE); band <= Math.floor((y1 + 0.12 - skyY) / SKYLINE); band++) {
        const [top, foot] = [skyY + band * SKYLINE, skyY + (band + 1) * SKYLINE];
        skies.forEach((color, i) => flat(color, x0, top + (i ? (i / 4) * SKYLINE - 0.0 : -0.12), x1 - x0, SKYLINE / 4 + 0.13));
        for (let i = Math.floor((x0 - 0.5) / 0.52); i <= Math.ceil((x1 + 0.5) / 0.52); i++) {
          const [there, kind, sx, sy, big] = rolls(cloudAt(band * 7 + 1, i), 5);
          const [x, y] = [(i + (sx - 0.5) * 0.7) * 0.52, top + SKYLINE * mix(0.12, 0.5, sy)];
          if (there > 0.45 + reflections * 0.55) continue;
          if (kind < 0.42) puffs(x, y, 0.07 + big * 0.05, sx);
          else if (kind < 0.74) for (let k = 0; k < 5; k++) {
            // Birds in a loose line
            const [bx, by, s] = [x + (k - 2) * 0.052, y + Math.abs(k - 2) * 0.026 * (sx < 0.5 ? 1 : -1), 0.024];
            pen.stroke(lerpColor(ink, pale, 0.08), 0.0065, (c) => {
              c.moveTo(bx - s, by - s * 0.3);
              c.quadraticCurveTo(bx - s * 0.4, by - s * 0.7, bx, by);
              c.quadraticCurveTo(bx + s * 0.4, by - s * 0.7, bx + s, by - s * 0.3);
            });
          } else if (kind < 0.88) {
            // A hot-air balloon
            const main = pick(colors, big);
            pen.at(x, y, 0.082, (balloon) => {
              for (const side of [-0.32, 0.32]) balloon.line(ink, 0.03, [side, 0.75], [side * 0.6, 1.4]);
              balloon.box(near(look, 25, 0.4), -0.22, 1.36, 0.44, 0.32, 0.06);
              const bag = (squeeze: number) => (c: Ctx) => {
                c.moveTo(-0.3 * squeeze, 0.95);
                c.bezierCurveTo(-0.5 * squeeze, 0.6, -squeeze, 0.4, -squeeze, -0.1);
                c.bezierCurveTo(-squeeze, -1.35, squeeze, -1.35, squeeze, -0.1);
                c.bezierCurveTo(squeeze, 0.4, 0.5 * squeeze, 0.6, 0.3 * squeeze, 0.95);
                c.closePath();
              };
              balloon.form(main, bag(1));
              balloon.form(pale, bag(0.66), 0);
              balloon.form(main, bag(0.3), 0);
            }, 0, false, 0.05);
          } else {
            // The sun or the moon
            pen.disc(withAlpha(near(look, 48, 0.9), 0.4), x, y, 0.125);
            pen.disc(near(look, 48, look.night ? 0.92 : 0.84), x, y, 0.09);
          }
        }
        for (const front of [false, true]) {
          const step = front ? 0.29 : 0.2;
          for (let i = Math.floor((x0 - 0.2 + skyX) / step); i <= Math.ceil((x1 + 0.2 + skyX) / step); i++) {
            const [wide, tall, form, hue, side] = rolls(towerAt(band * 2 + Number(front), i), 5);
            const w = step * mix(0.62, front ? 0.86 : 1, wide);
            const x = i * step - skyX + (side - 0.5) * step * 0.3 - w / 2;
            const roof = foot - (front ? mix(0.22, 0.72, tall) : mix(0.5, 0.94, tall));
            if (x > x1 + 0.03 || x + w < x0 - 0.03 || roof - 0.16 > y1) continue;
            const wall = front ? toned(look, pick(colors, hue), look.night ? 0.3 : look.single ? 0.2 : 0.36) : lerpColor(toned(look, pick(colors, hue), look.night ? 0.42 : 0.6), skies[2], 0.4);
            const glass = lerpColor(wall, front && look.night ? near(look, 48, 0.8) : skies[3], front ? 0.62 : 0.4);
            const kind = Math.floor(form * 5);
            if (kind === 0) {
              pen.facet(wall, [x, roof], [x + w / 2, roof - 0.12], [x + w, roof]);
              pen.line(wall, 0.008, [x + w / 2, roof - 0.1], [x + w / 2, roof - 0.17]);
            } else if (kind === 1) {
              flat(wall, x + w * 0.2, roof - 0.045, w * 0.6, 0.05);
              flat(wall, x + w * 0.36, roof - 0.09, w * 0.28, 0.05);
              pen.line(wall, 0.008, [x + w / 2, roof - 0.08], [x + w / 2, roof - 0.16]);
            } else if (kind === 2) pen.form(wall, (c) => c.ellipse(x + w / 2, roof + 0.002, w * 0.42, w * 0.4, 0, Math.PI, TAU), 0);
            else if (kind === 3) pen.facet(wall, [x, roof + 0.001], [x + w, roof - 0.09], [x + w, roof + 0.001]);
            flat(wall, x, roof, w, foot - roof);
            flat(deep(look, wall, 0.25), x + w * 0.82, roof, w * 0.18, foot - roof);
            const [cols, rowH] = [front ? 4 : 3, front ? 0.042 : 0.05];
            const cw = (w * 0.82) / cols;
            const slot = wide < 0.4;
            ctx.fillStyle = glass;
            ctx.beginPath();
            for (let row = Math.max(0, Math.floor((y0 - roof) / rowH) - 1); row <= Math.min((foot - roof) / rowH, (y1 - roof) / rowH); row++) {
              if (slot) ctx.rect(x + cw * 0.25, roof + 0.02 + row * rowH, cw * cols - cw * 0.5, rowH * 0.42);
              else for (let k = 0; k < cols; k++) ctx.rect(x + (k + 0.24) * cw, roof + 0.018 + row * rowH, cw * 0.54, rowH * 0.56);
            }
            ctx.fill();
          }
        }
        for (let i = Math.floor((x0 - 0.2) / 0.21); i <= Math.ceil((x1 + 0.2) / 0.21); i++) {
          const [sx, sy, big] = rolls(cloudAt(band * 7 + 2, i), 3);
          puffs((i + (sx - 0.5) * 0.4) * 0.21, foot - 0.05 + sy * 0.05, 0.13 + big * 0.05, big);
        }
      }
    };

    // ── Who works where: platforms and single ropes take turns, two panes wide each. ─────────
    interface Wipe {
      kind: number;
      x: number;
      y: number;
      size: number;
      turn: number;
    }
    const wiped = new Map<string, Wipe[]>();
    const busy = new Set<string>();
    const addWipe = (column: number, storey: number, wipe: Wipe) => {
      const key = `${column}:${storey}`;
      wiped.set(key, [...(wiped.get(key) ?? []), wipe]);
    };
    interface Shift {
      deck: boolean;
      x: number;
      y: number;
      own: Rand;
    }
    const shifts: Shift[] = [];
    const [firstPair, lastPair] = [Math.floor((-halfX - baseX) / COLUMN / 2) - 1, Math.ceil((halfX - baseX) / COLUMN / 2) + 1];
    const [firstStorey, lastStorey] = [Math.floor((-halfY - baseY) / STOREY) - 1, Math.ceil((halfY - baseY) / STOREY) + 1];
    const isDeck = (pair: number) => (pair + (parity < 0.5 ? 0 : 1)) % 2 === 0;
    for (let pair = firstPair; pair <= lastPair; pair++) {
      for (let storey = firstStorey; storey <= lastStorey; storey++) {
        const own = slotAt(storey, pair);
        const [there, thereToo, form, form2, dx, dy, dy2, turn] = rolls(own, 8);
        const turnOf = (k: number) => (((storey + k + (rowParity < 0.5 ? 0 : 1)) % 2) + 2) % 2 === 0;
        const present = (roll: number, regular: boolean) => roll < (regular ? cleaners * 1.2 : (cleaners - 0.62) * 0.8);
        const paneX = (k: number) => baseX + (pair * 2 + k + 0.5) * COLUMN;
        const floor = baseY + (storey + 1) * STOREY - (STOREY - PANE_H);
        if (isDeck(pair)) {
          if (!present(there, turnOf(Math.floor(pair / 2)))) continue;
          shifts.push({ deck: true, x: paneX(0) + COLUMN / 2, y: floor + 0.012 - dy * 0.05, own });
          for (const k of [0, 1]) {
            busy.add(`${pair * 2 + k}:${storey}`);
            if (form < 0.5) addWipe(pair * 2 + k, storey, { kind: Math.floor(form * 2 * WIPES.length), x: paneX(0) + COLUMN / 2, y: floor - PANE_H * 0.6, size: 0.36, turn: (turn - 0.5) * 0.25 });
            else addWipe(pair * 2 + k, storey, { kind: Math.floor((k ? form2 : form * 2 - 1) * WIPES.length), x: paneX(k) + (dx - 0.5) * 0.03, y: floor - PANE_H * 0.7, size: 0.18, turn: (turn - 0.5) * 0.5 });
          }
        } else {
          for (const k of [0, 1]) {
            if (!present(k ? thereToo : there, turnOf(k + Math.floor(pair / 2)))) continue;
            shifts.push({ deck: false, x: paneX(k) + (ropeAt(k, pair)() - 0.7) * 0.05, y: floor + 0.03 - (k ? dy2 : dy) * 0.09, own });
            busy.add(`${pair * 2 + k}:${storey}`);
            addWipe(pair * 2 + k, storey, { kind: Math.floor((k ? form2 : form) * WIPES.length), x: paneX(k) + 0.005, y: floor - PANE_H * 0.7, size: 0.18, turn: (turn - 0.5) * 0.5 });
          }
        }
      }
    }

    // ── The glass ─────────
    const wear = (own: Rand, away: string): Wear => {
      const [skinRoll, hairRoll, topRoll, lowRoll, style, dress] = rolls(own, 6);
      const skin = pick(look.skins, skinRoll);
      const top = distinct(skin, [pick(colors, topRoll), ...colors, ink], 80);
      const low = distinct(top, [lerpColor(ink, pale, 0.14), pick(withoutColor(colors, top), lowRoll), pale], 60);
      return { skin, hair: pick(look.hairs, hairRoll), top: away === top ? distinct(away, [...colors, pale], 60) : top, low, trim: distinct(top, [pale, ink], 60), shoe: ink, skirt: dress < 0.3, style: Math.floor(style * 8) };
    };
    const room = (own: Rand, w: number, h: number) => {
      const [wallRoll, kindRoll, hueRoll, where] = rolls(own, 4);
      const wall = pick(roomWalls, wallRoll);
      const accent = pick(colors, hueRoll);
      const wood = near(look, 28, look.night ? 0.42 : 0.46);
      const [left, bottom] = [-w / 2, h / 2];
      pen.flat(wall, left, -h / 2, w, h);
      pen.flat(deep(look, wall, 0.14), left, bottom - 0.075, w, 0.08);
      pen.line(ink, 0.004, [0.02 - w * 0.2, -h / 2], [0.02 - w * 0.2, -h / 2 + 0.03]);
      pen.form(light(look, near(look, 48, 0.9), 0.3), (c) => c.arc(0.02 - w * 0.2, -h / 2 + 0.05, 0.026, Math.PI, TAU));
      const plant = (x: number, y: number, size: number) => pen.at(x, y, size, (p) => {
        for (let i = 0; i < 5; i++) p.limb(near(look, 130, 0.45), [[0, -0.5], [(i - 2) * 0.24, -1.1], [(i - 2) * 0.44, -1.3 - (i % 2) * 0.35]], [0.06, 0.12, 0.02], 0.05);
        p.poly(accent, [[-0.3, -0.55], [0.3, -0.55], [0.22, 0], [-0.22, 0]], 0.06);
      }, 0, false, 0.06);
      const worker = (x: number, y: number, stance: Stance, hat?: string) => pen.at(x, y, 0.235, (figure) => drawPerson(figure, wear(own, wall), stance, hat ? { head: (head) => head.poly(hat, [[-0.055, -0.055], [0, -0.2], [0.055, -0.055]], 0.02) } : undefined), 0, false, 0.022);
      const desk = (y: number) => pen.box(wood, left - 0.01, y, w + 0.02, 0.016, 0);
      const screen = (x: number, y: number) => {
        pen.box(ink, x - 0.004, y - 0.03, 0.008, 0.03);
        pen.box(ink, x - 0.036, y - 0.075, 0.072, 0.05, 0.005);
        pen.flat(skies[3], x - 0.031, y - 0.07, 0.062, 0.04, 0.003);
      };
      const kind = Math.floor(kindRoll * 7);
      const side = where < 0.5 ? -1 : 1;
      if (kind === 0) {
        worker(-side * 0.03, bottom + 0.06, { ...upright, face: 0, arms: [[[-0.14, -0.64], [-0.1, -0.5]], [[0.17, -0.86], [0.21, -1.04]]] });
        desk(bottom - 0.05);
        screen(side * 0.066, bottom - 0.05);
        plant(-side * 0.09, bottom - 0.05, 0.035);
      } else if (kind === 1) {
        // A cat on the sill and a big plant
        plant(side * 0.06, bottom - 0.012, 0.115);
        pen.box(wood, left - 0.01, bottom - 0.016, w + 0.02, 0.02);
        const coat = pick(look.hairs, where);
        pen.at(-side * 0.052, bottom - 0.016, 0.1, (cat) => {
          cat.curve(coat, 0.12, [[0.3, -0.06], [0.62, -0.1], [0.7, 0.35]]);
          cat.form(coat, (c) => {
            c.moveTo(-0.34, 0);
            c.bezierCurveTo(-0.4, -0.7, 0.36, -0.75, 0.36, 0);
            c.closePath();
          });
          cat.poly(coat, [[-0.3, -0.75], [-0.27, -1.1], [-0.08, -0.93], [0.08, -0.93], [0.27, -1.1], [0.3, -0.75], [0.16, -0.52], [-0.16, -0.52]]);
          for (const s of [-1, 1]) cat.disc(near(look, 60, 0.9), s * 0.12, -0.77, 0.05, 0.06);
        }, 0, false, 0.05);
      } else if (kind === 2) {
        // A birthday
        for (const [i, x] of [-0.07, 0.07].entries()) worker(x, bottom + 0.055, { ...upright, face: i ? -1 : 1, arms: [[[-0.14, -0.86], [-0.19, -1.02]], [[0.14, -0.86], [0.19, -1.02]]] }, i ? accent : pick(withoutColor(colors, accent), where));
        desk(bottom - 0.05);
        pen.box(pale, -0.034, bottom - 0.082, 0.068, 0.032, 0.005);
        pen.box(accent, -0.034, bottom - 0.07, 0.068, 0.009);
        for (const x of [-0.018, 0, 0.018]) pen.line(near(look, 45, 0.7), 0.005, [x, bottom - 0.083], [x, bottom - 0.099]);
      } else if (kind === 3) {
        // Somebody explains a chart
        pen.box(pale, -side * 0.035 - 0.062, -0.095, 0.124, 0.1, 0.004);
        for (let i = 0; i < 4; i++) pen.flat(i % 2 ? accent : blue, -side * 0.035 - 0.046 + i * 0.024, -0.014 - 0.014 * (i + 1), 0.016, 0.014 * (i + 1));
        worker(side * 0.066, bottom + 0.07, { ...upright, face: -side, arms: [[[side * 0.14, -0.64], [side * 0.1, -0.5]], [[-side * 0.16, -0.8], [-side * 0.28, -0.96]]] });
        desk(bottom - 0.03);
      } else if (kind === 4) {
        // A tank with fish
        pen.box(wood, left + 0.012, bottom - 0.1, w - 0.024, 0.11, 0.004);
        pen.box(skies[2], left + 0.02, bottom - 0.225, w - 0.04, 0.125, 0.004);
        pen.flat(near(look, 45, 0.75), left + 0.022, bottom - 0.116, w - 0.044, 0.014);
        for (const [dx, tall] of [[-0.07, 0.07], [-0.055, 0.045], [0.066, 0.06]]) pen.curve(near(look, 130, 0.45), 0.007, [[dx, bottom - 0.112], [dx + 0.008, bottom - 0.112 - tall * 0.5], [dx - 0.004, bottom - 0.112 - tall]]);
        for (const [i, [dx, dy]] of ([[-0.02, -0.19], [0.045, -0.165], [-0.01, -0.143]] as const).entries()) pen.at(dx, bottom + dy, 0.02, (fish) => {
          fish.facet(i === 1 ? accent : near(look, 20, 0.55), [0.5, 0], [1.2, -0.5], [1.2, 0.5]);
          fish.ball(i === 1 ? accent : near(look, 20, 0.55), 0, 0, 0.75, 0.45, 0, 0.12);
          fish.disc(ink, -0.4, -0.08, 0.1);
        }, 0, i === 1);
        plant(side * 0.07, bottom - 0.225, 0.042);
      } else if (kind === 5) {
        // Stands on one leg
        worker(-side * 0.01, bottom - 0.025, { hip: [0, -0.5], neck: [0, -0.8], face: 0, legs: [[[-0.13, -0.32], [0.0, -0.26]], [[0.02, -0.27], [0.02, -0.03]]], arms: [[[-0.13, -0.98], [-0.02, -1.14]], [[0.13, -0.98], [0.02, -1.14]]] });
        pen.box(accent, -0.06, bottom - 0.02, 0.12, 0.01, 0.004);
        plant(side * 0.085, bottom - 0.02, 0.05);
      } else {
        // Waters the plants
        plant(-side * 0.072, bottom - 0.03, 0.085);
        worker(side * 0.045, bottom + 0.045, { ...upright, face: -side, arms: [[[side * 0.12, -0.64], [side * 0.08, -0.52]], [[-side * 0.14, -0.7], [-side * 0.26, -0.74]]] });
        pen.at(side * 0.045 - side * 0.075, bottom - 0.125, 0.03, (can) => {
          can.limb(accent, [[0.2, 0], [1.1, -0.5]], [0.12, 0.09]);
          can.box(accent, -0.45, -0.45, 0.8, 0.8, 0.1);
        }, 0, side > 0, 0.1);
        desk(bottom - 0.03);
      }
    };
    const shine = (w: number, h: number, roll: number, strength: number) => {
      const x = (roll - 0.6) * w * 0.7;
      pen.facet(withAlpha(pale, strength), [x, h / 2], [x + w * 0.24, h / 2], [x + w * 0.24 + h * 0.5, -h / 2], [x + h * 0.5, -h / 2]);
      pen.facet(withAlpha(pale, strength), [x + w * 0.32, h / 2], [x + w * 0.38, h / 2], [x + w * 0.38 + h * 0.5, -h / 2], [x + w * 0.32 + h * 0.5, -h / 2]);
    };
    for (let storey = firstStorey; storey <= lastStorey; storey++) {
      const top = baseY + storey * STOREY;
      if (top > halfY || top + STOREY < -halfY) continue;
      for (let column = firstPair * 2; column <= lastPair * 2 + 1; column++) {
        const left = baseX + column * COLUMN + (COLUMN - PANE_W) / 2;
        if (left > halfX || left + PANE_W < -halfX) continue;
        const own = placeAt(storey, column);
        const [kind, shiftX, shiftY, tilt, gloss, small, smallKind] = rolls(own, 7);
        const key = `${column}:${storey}`;
        const [cx, cy] = [left + PANE_W / 2, top + PANE_H / 2];
        ctx.save();
        ctx.beginPath();
        ctx.rect(left, top, PANE_W, PANE_H);
        ctx.clip();
        const picture = () => {
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate((tilt - 0.5) * 0.055);
          ctx.translate(-cx + (shiftX - 0.5) * 0.045, -cy + (shiftY - 0.5) * 0.06);
          mirror(left - 0.045, top - 0.055, left + PANE_W + 0.045, top + PANE_H + 0.055);
          ctx.restore();
        };
        const occupied = busy.has(key);
        const isRoom = !occupied && kind < mix(0.62, 0.22, reflections);
        const isDirty = occupied || (!isRoom && kind > 0.8);
        if (isRoom) pen.at(cx, cy, 1, () => {
          room(own, PANE_W, PANE_H);
          shine(PANE_W, PANE_H, gloss, 0.16);
        });
        else {
          picture();
          if (isDirty) {
            pen.flat(haze, left, top, PANE_W, PANE_H);
            const spots = rolls(own, 27);
            for (let i = 0; i < 9; i++) pen.disc(grime, left + spots[i * 3] * PANE_W, top + spots[i * 3 + 1] * PANE_H, 0.002 + spots[i * 3 + 2] * 0.003);
            for (let i = 0; i < 4; i++) pen.line(grime, 0.0035, [left + spots[i] * PANE_W, top], [left + spots[i] * PANE_W, top + 0.02 + spots[i + 9] * 0.06]);
            const drawn = wiped.get(key) ?? [{ kind: Math.floor(smallKind * WIPES.length), x: cx, y: cy + (small - 0.5) * 0.08, size: 0.17, turn: (gloss - 0.5) * 0.6 }];
            for (const wipe of drawn) {
              const trace = (c: Ctx) => {
                c.save();
                c.translate(wipe.x, wipe.y);
                c.rotate(wipe.turn);
                c.scale(wipe.size, wipe.size);
                WIPES[wipe.kind](c);
                c.restore();
              };
              pen.clip(trace, () => {
                picture();
                pen.at(wipe.x, wipe.y, 1, () => shine(wipe.size, wipe.size, 0.5, 0.3));
              });
              pen.stroke(pale, 0.0055, trace);
              pen.at(wipe.x + wipe.size * 0.42, wipe.y - wipe.size * 0.4, wipe.size * 0.15, (star) => star.facet(pale, [0, -1], [0.18, -0.18], [1, 0], [0.18, 0.18], [0, 1], [-0.18, 0.18], [-1, 0], [-0.18, -0.18]));
            }
          } else shine(PANE_W, 0, 0, 0);
          if (!isDirty) pen.at(cx, cy, 1, () => shine(PANE_W, PANE_H, gloss, look.night ? 0.12 : 0.22));
        }
        ctx.restore();
        pen.stroke(frameShade, 0.005, (c) => c.rect(left, top, PANE_W, PANE_H));
      }
      const strip = top + PANE_H + 0.012;
      pen.flat(frameShade, -halfX, strip, halfX * 2, 0.034);
      pen.flat(lerpColor(frame, look.night ? pale : ink, look.night ? 0.3 : 0.08), -halfX, strip, halfX * 2, 0.009);
      for (let column = firstPair * 2; column <= lastPair * 2 + 1; column++) {
        const own = placeAt(storey, column + 5000);
        const [there, where, way] = rolls(own, 3);
        if (there < 0.2 && !busy.has(`${column}:${storey}`)) pigeon(pen, baseX + (column + 0.2 + where * 0.6) * COLUMN, strip + 0.001, 0.034, way < 0.5);
      }
    }

    // ── Ropes and cleaners ─────────
    const rope = lerpColor(ink, pale, look.night ? 0.78 : 0.1);
    const wood = near(look, 28, 0.46);
    const lines = new Set<number>();
    for (const { deck, x } of shifts) for (const at of deck ? [x - 0.2, x + 0.2] : [x]) lines.add(at);
    for (const at of lines) if (Math.abs(at) < halfX + 0.1) pen.line(rope, 0.0045, [at, -halfY], [at, halfY]);
    const size = 0.172;
    for (const { deck, x, y, own } of shifts) {
      const [a, b] = rolls(own, 2).map((roll) => pick(colors, roll));
      const board = distinct(skies[1], [a, ...colors], 100);
      const tone: Tone = { a: board, b: distinct(board, [b, ...colors, pale], 90), wood: contrastingColor(skies[2], [wood, ink, pale], 1.8) };
      const actsRoll = rolls(own, 8);
      const people = [0, 1, 2].map(() => wear(own, ''));
      if (Math.abs(x) > halfX + 0.32 || Math.abs(y) > halfY + 0.4) continue;
      const person = (p: Pen, who: number, job: Job, px: number, flip: boolean) => {
        const hat = distinct(people[who].top, [tone.b, near(look, 48, 0.8), pale], 90);
        p.at(px, 0, size, (figure) => {
          drawPerson(figure, people[who], job.stance, { head: helmet(hat, job.stance.face), torso: harness(people[who].trim) });
          job.things?.(figure, tone);
        }, 0, flip, 0.026);
      };
      const paint = (p: Pen) => {
        if (deck) {
          // A platform with two or three people behind its rail
          const three = actsRoll[0] < 0.45;
          const spots = three ? [-0.15, 0.0, 0.15] : [-0.1, 0.09];
          p.line(rope, 0.006, [-0.21, -0.105], [0.21, -0.105]);
          if (actsRoll[7] < 0.3) {
            // Somebody sleeps in a hammock underneath
            p.at(0, 0.02, size, (nap) => {
              nap.limb(people[2].top, [[-0.3, 0.27], [0, 0.33], [0.3, 0.27]], [0.06, 0.07, 0.05]);
              nap.at(-0.42, 0.18, 1, (head) => {
                drawHead(head, people[2], 0);
                helmet(tone.b, 0)(head);
              }, -1.1);
              nap.form(tone.b, (c) => {
                c.moveTo(-1.1, 0);
                c.quadraticCurveTo(-0.6, 0.42, 0, 0.44);
                c.quadraticCurveTo(0.6, 0.42, 1.1, 0);
                c.quadraticCurveTo(0.5, 0.3, 0, 0.3);
                c.quadraticCurveTo(-0.5, 0.3, -1.1, 0);
              });
            }, 0, false, 0.026);
          }
          const first = Math.floor(actsRoll[1] * DECK.length);
          spots.forEach((px, i) => person(p, i, DECK[(first + i * (1 + Math.floor(actsRoll[2] * 2))) % DECK.length], px, i === 0 ? actsRoll[3] < 0.5 : actsRoll[3 + i] < 0.5));
          for (const px of [-0.21, 0.21]) p.box(frameShade, px - 0.006, -0.12, 0.012, 0.125, 0.003);
          p.box(tone.a, -0.225, -0.052, 0.45, 0.05, 0.008);
          for (let i = 0; i < 9; i += 2) p.facet(light(look, tone.a, 0.45), [-0.212 + i * 0.048, -0.007], [-0.188 + i * 0.048, -0.007], [-0.168 + i * 0.048, -0.047], [-0.192 + i * 0.048, -0.047]);
          p.box(ink, -0.235, -0.004, 0.47, 0.014, 0.004);
          bucket(p, tone.b, -0.165 + actsRoll[6] * 0.33, 0.026, 0.045);
          if (actsRoll[5] < 0.45) {
            // The picnic cloth hangs over the rail
            const at = actsRoll[4] < 0.5 ? -0.05 : 0.05;
            p.box(pale, at - 0.055, -0.056, 0.11, 0.038, 0.003);
            for (let i = 0; i < 8; i++) p.flat(tone.b, at - 0.055 + (i % 4) * 0.0275 + (i > 3 ? 0.01375 : 0), i > 3 ? -0.038 : -0.055, 0.0137, 0.017);
            p.box(wood, at - 0.038, -0.082, 0.044, 0.028, 0.005);
            p.arc(ink, 0.004, at - 0.016, -0.082, 0.018, Math.PI, TAU);
            p.ball(near(look, 5, 0.5), at + 0.02, -0.065, 0.0095);
            p.ball(near(look, 120, 0.5), at + 0.039, -0.065, 0.0095);
          } else pigeon(p, actsRoll[4] < 0.5 ? -0.19 : 0.19, -0.053, 0.03, actsRoll[4] > 0.5);
        } else {
          const flip = actsRoll[0] < 0.5;
          const way = flip ? -1 : 1;
                    p.line(rope, 0.0045, [-0.024, -0.075], [0, -0.21]);
          p.line(rope, 0.0045, [0.024, -0.075], [0, -0.21]);
          p.line(rope, 0.0045, [-way * 0.02, -0.07], [-way * 0.034, -0.032]);
          bucket(p, tone.b, -way * 0.034, -0.02, 0.036);
          p.box(tone.wood, -0.03, -0.079, 0.06, 0.009, 0.003);
          person(p, 0, pick(HANGING, actsRoll[1]), 0, flip);
        }
      };
      ctx.fillStyle = withAlpha(lerpColor(ink, '#000000', 0.4), look.night ? 0.34 : 0.2);
      ctx.beginPath();
      ctx.save();
      ctx.translate(x + 0.016, y + 0.018);
      paint(new Pen(ctx, look, unit, 0.004, 'plain'));
      ctx.restore();
      ctx.fill();
      pen.at(x, y, 1, paint);
    }
    ctx.restore();
  },
};
