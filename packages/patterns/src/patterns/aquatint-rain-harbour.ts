import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'grainSize', label: 'Grain Size', min: 0.6, max: 2, step: 0.1, defaultValue: 1 },
  { type: 'slider', key: 'rain', label: 'Rain', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'harbour', label: 'Harbour', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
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
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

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
  blob(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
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
  facet(color: string | CanvasGradient, ...points: Dot[]) {
    this.poly(color, points, 0);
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

// ── People, one unit tall, standing on y = 0 ─────────

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top';
type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  hat: Hat;
  hatColor: string;
  /** 0 short, 1 long, 2 bun, 3 pony tail, 4 curls, 5 plaits, 6 bald with a beard, 7 bob */
  style: number;
  /** 0 plain, 1 stripes, 2 dots, 3 a band, 4 diamonds */
  cloth: number;
  legs: 'trousers' | 'shorts' | 'skirt' | 'bare';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
}

interface Pose {
  hip: Dot;
  neck: Dot;
  /** The far one first; from the front, the one on the left first */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** Which way elbows and knees bend, 1 or -1 */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  /** Looks to the left (-1), to us (0) or to the right (1) */
  face?: -1 | 0 | 1;
  /** Turn of the head */
  nod?: number;
  mood?: Mood;
  /** Stretched toes */
  point?: boolean;
}

interface Extras {
  /** Drawn behind the person; the pen stands at the neck and turns with the back */
  back?: (pen: Pen) => void;
  /** On the chest, before the near arm */
  chest?: (pen: Pen) => void;
  /** On the head, with a radius of one */
  head?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}

/** Hair and hats behind, face, hair and hats in front. The head has a radius of one. */
function drawHead(pen: Pen, { skin, hair, style, hat, hatColor }: Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor'>, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => drawHead(other, { skin, hair, style, hat, hatColor }, 1, mood), 0, true);
    return;
  }
  const { look } = pen;
  const front = face === 0;
  const under = hat === 'baker' || hat === 'helmet' || hat === 'turban';
  // What hangs down behind
  if (hat === 'veil') pen.blob(hatColor, [[0.3, -1.2], [-0.9, -1.05], [-1.35, 0], [-1.45, 1.5], [-0.5, 1.9], [front ? 0.5 : 0, 1.5], [front ? 1.35 : 0.6, 0.6], [front ? 1.3 : 0.8, -0.6]]);
  else if (style === 1) pen.blob(hair, front ? [[0, -1.15], [1.05, -0.7], [1.2, 0.5], [1.05, 1.5], [0, 1.2], [-1.05, 1.5], [-1.2, 0.5], [-1.05, -0.7]] : [[-0.1, -1.12], [-1.05, -0.7], [-1.35, 0.3], [-1.3, 1.4], [-0.55, 1.45], [0, 0.8]]);
  else if (style === 7) pen.blob(hair, front ? [[0, -1.15], [1.1, -0.6], [1.15, 0.6], [0.6, 0.9], [-0.6, 0.9], [-1.15, 0.6], [-1.1, -0.6]] : [[-0.1, -1.12], [-1.1, -0.6], [-1.22, 0.5], [-0.7, 0.95], [0, 0.7]]);
  else if (style === 2 && !under) pen.ball(hair, front ? 0 : -0.62, -1.12, 0.46);
  else if (style === 3) pen.limb(hair, front ? [[0.5, -0.7], [1.25, -0.4], [1.3, 0.6]] : [[-0.7, -0.5], [-1.5, -0.3], [-1.6, 0.7]], [0.3, 0.36, 0.1]);
  else if (style === 5) for (const side of front ? [-1, 1] : [-1]) pen.limb(hair, [[side * 0.75, 0.1], [side * 1.12, 0.7], [side * 1.05, 1.45]], [0.3, 0.27, 0.12]);
  if (style === 4 && !under) for (let i = 0; i < 9; i++) pen.ball(hair, ...polar(0.92, Math.PI * (0.86 + i * 0.16), front ? 0 : -0.14, -0.1), 0.36);
  if (front) for (const side of [-1, 1]) pen.ball(skin, side * 0.98, 0.12, 0.18, 0.24);
  pen.ball(skin, 0, 0, 0.96, 1);
  // Hair over the forehead
  if (style === 6) {
    if (front) pen.form(hair, (c) => {
      c.moveTo(-0.96, 0.05);
      c.bezierCurveTo(-1.05, 1.6, 1.05, 1.6, 0.96, 0.05);
      c.quadraticCurveTo(0.7, 0.5, 0, 0.42);
      c.quadraticCurveTo(-0.7, 0.5, -0.96, 0.05);
    });
    else pen.form(hair, (c) => {
      c.moveTo(-0.5, -0.1);
      c.bezierCurveTo(-0.6, 1.4, 0.7, 1.7, 0.95, 0.5);
      c.quadraticCurveTo(0.5, 0.42, 0.2, 0.44);
      c.quadraticCurveTo(-0.2, 0.4, -0.5, -0.1);
    });
  } else if (front) pen.form(hair, (c) => {
    c.moveTo(-1, 0.16);
    c.bezierCurveTo(-1.32, -1.46, 1.32, -1.46, 1, 0.16);
    c.quadraticCurveTo(0.86, -0.3, 0.5, -0.5);
    c.quadraticCurveTo(-0.1, -0.36, -0.42, -0.56);
    c.quadraticCurveTo(-0.84, -0.3, -1, 0.16);
  });
  else pen.form(hair, (c) => {
    c.moveTo(0.86, -0.5);
    c.quadraticCurveTo(0.2, -0.42, -0.12, -0.3);
    c.quadraticCurveTo(-0.2, 0.05, -0.42, 0.25);
    c.quadraticCurveTo(-0.6, 0.6, -0.78, 0.62);
    c.quadraticCurveTo(-1.2, 0.1, -0.98, -0.5);
    c.quadraticCurveTo(-0.6, -1.2, 0.08, -1.13);
    c.quadraticCurveTo(0.7, -1.05, 0.86, -0.5);
  });
  if (!front) pen.disc(deep(look, skin, 0.12), -0.3, 0.2, 0.17, 0.22);
  // Face
  const feature = distinct(skin, [look.ink, look.pale], 55);
  const [cx, gap] = front ? [0, 0.36] : [0.5, 0.24];
  const cheek = lerpColor(skin, look.single ? look.ink : near(look, 8, 0.5), 0.24);
  for (const side of [-1, 1]) {
    const x = cx + side * gap;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(feature, 0.1, x, mood === 'sleep' ? -0.06 : 0.08, 0.14, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(feature, x, 0, 0.09, 0.125);
    if (front || side < 0) pen.disc(cheek, front ? side * 0.6 : 0.12, 0.36, mood === 'puff' ? 0.28 : 0.19, mood === 'puff' ? 0.24 : 0.13);
  }
  if (style !== 6 || mood !== 'smile') {
    const [mx, my] = [front ? 0 : 0.54, 0.4];
    if (mood === 'laugh') pen.form(feature, (c) => {
      c.moveTo(mx - 0.26, my);
      c.quadraticCurveTo(mx, my + 0.06, mx + 0.26, my);
      c.quadraticCurveTo(mx, my + 0.56, mx - 0.26, my);
    }, 0);
    else if (mood === 'open') pen.disc(feature, mx, my + 0.12, 0.13, 0.17);
    else if (mood === 'puff' || mood === 'sleep') pen.line(feature, 0.09, [mx - 0.08, my + 0.08], [mx + 0.08, my + 0.08]);
    else pen.arc(feature, 0.095, mx, my - 0.1, 0.25, 0.2 * Math.PI, 0.8 * Math.PI);
  }
  drawHat(pen, hat, hatColor, front);
}

function drawHat(pen: Pen, hat: Hat, color: string, front: boolean) {
  const { look } = pen;
  const dome = (low = -0.42, high = -1.5) => (c: Ctx) => {
    c.moveTo(-1.06, low);
    c.bezierCurveTo(-1.1, high, 1.08, high, 1.04, low - 0.06);
    c.quadraticCurveTo(0, low - 0.22, -1.06, low);
  };
  if (hat === 'cap') {
    pen.form(color, dome());
    pen.form(deep(look, color, 0.2), (c) => {
      if (front) {
        c.moveTo(-0.7, -0.56);
        c.quadraticCurveTo(0, -0.2, 0.7, -0.56);
        c.quadraticCurveTo(0, -0.82, -0.7, -0.56);
      } else {
        c.moveTo(0.3, -0.58);
        c.quadraticCurveTo(1.1, -0.72, 1.62, -0.36);
        c.quadraticCurveTo(1, -0.4, 0.3, -0.4);
      }
      c.closePath();
    });
  } else if (hat === 'bobble') {
    pen.form(color, dome(-0.4, -1.7));
    pen.limb(light(look, color, 0.4), [[-1.02, -0.46], [0, -0.62], [1, -0.5]], [0.17, 0.17, 0.17]);
    pen.ball(light(look, color, 0.5), 0, -1.5, 0.3);
  } else if (hat === 'straw') {
    pen.ball(color, 0, -0.55, 1.75, 0.36, front ? 0 : -0.06);
    pen.form(color, (c) => {
      c.moveTo(-0.86, -0.6);
      c.bezierCurveTo(-0.84, -1.6, 0.8, -1.6, 0.84, -0.64);
      c.quadraticCurveTo(0, -0.42, -0.86, -0.6);
    });
    pen.stroke(distinct(color, [near(look, 4, 0.42), look.ink, look.pale], 80), 0.16, (c) => {
      c.moveTo(-0.84, -0.72);
      c.quadraticCurveTo(0, -0.52, 0.82, -0.74);
    });
  } else if (hat === 'top') {
    pen.box(color, -0.72, -1.75, 1.44, 1.15, [0.12, 0.12, 0, 0]);
    pen.box(color, -1.3, -0.74, 2.6, 0.2, 0.1);
    pen.flat(distinct(color, [near(look, 4, 0.42), look.pale], 80), -0.7, -0.98, 1.4, 0.22);
  } else if (hat === 'baker') {
    for (const [x, y, r] of [[-0.62, -1.42, 0.52], [0.6, -1.42, 0.5], [0, -1.66, 0.6]]) pen.ball(color, x, y, r);
    pen.box(color, -0.82, -1.36, 1.64, 0.88, 0.1);
    pen.flat(color, -0.7, -1.5, 1.4, 0.4);
    for (const x of [-0.36, 0.02, 0.4]) pen.line(deep(look, color, 0.22), 0.05, [x, -1.24], [x + 0.02, -0.82]);
  } else if (hat === 'scarf' || hat === 'veil') {
    pen.form(color, (c) => {
      c.moveTo(front ? 1.02 : 0.8, -0.36);
      c.bezierCurveTo(1, -1.5, -0.7, -1.6, -1.12, -0.5);
      c.quadraticCurveTo(-1.34, 0.4, -0.9, front ? 0.3 : 0.95);
      c.quadraticCurveTo(-0.8, 0, front ? -0.72 : -0.5, -0.3);
      c.quadraticCurveTo(0.1, -0.74, front ? 1.02 : 0.8, -0.36);
    });
    if (hat === 'scarf') pen.blob(color, [[-0.95, 0.5], [-1.5, 0.7], [-1.2, 0.9], [-1.3, 1.3], [-0.85, 1]]);
  } else if (hat === 'turban') {
    pen.blob(color, [[-1.12, -0.36], [-1.2, -1], [-0.5, -1.55], [0.4, -1.56], [1.12, -1.04], [1.06, -0.42], [0.1, -0.62]]);
    for (const k of [0, 1, 2]) pen.curve(deep(look, color, 0.35), 0.06, [[-1.05 + k * 0.26, -0.52 - k * 0.32], [-0.1 + k * 0.16, -0.74 - k * 0.3], [1 - k * 0.06, -0.66 - k * 0.3]]);
  } else if (hat === 'helmet') {
    pen.form(color, dome(-0.3, -1.62));
    pen.line(light(look, color, 0.5), 0.12, [-0.4, -1.1], [0.36, -1.12]);
  } else if (hat === 'band') pen.stroke(color, 0.24, (c) => {
    c.moveTo(-0.98, -0.36);
    c.quadraticCurveTo(0, -0.74, 0.94, -0.42);
  });
  else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
}

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  const { look, pixel } = pen;
  const { hip, neck, hands, feet, face = 1, nod = 0, mood, point = false } = pose;
  const { skin, top, low, trim, shoe, build, cloth, sleeve } = wear;
  const front = face === 0;
  const way = face < 0 ? -1 : 1;
  const arms = pose.arms ?? (front ? [1, -1] : [way, way]);
  const legs = pose.legs ?? (front ? [1, -1] : [-way, -way]);
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  /** A place on the body: along the back from the neck (0) to the hip (1), and across it */
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const thin = 0.86 + (build - 1) * 0.6;

  const arm = (i: 0 | 1) => {
    const side = i ? 1 : -1;
    const start = at(0.16, front ? side * 0.074 * build : side * way * 0.026);
    const joint = elbow(start, hands[i], 0.168, 0.162, arms[i]);
    const tone = i || front ? top : deep(look, top, 0.16);
    pen.limb(skin, [start, joint, hands[i]], [0.036 * thin, 0.03 * thin, 0.022 * thin]);
    if (sleeve > 0) pen.limb(tone, sleeve > 0.6 ? [start, joint, between(joint, hands[i], sleeve * 0.82)] : [start, between(start, joint, sleeve * 1.7)], [0.046 * thin, 0.038 * thin, 0.034 * thin]);
    pen.ball(skin, hands[i][0], hands[i][1], 0.031);
    const held = extra.held?.[i];
    if (held) pen.at(hands[i][0], hands[i][1], 1, held);
  };
  const leg = (i: 0 | 1) => {
    const start = at(1, (i ? 1 : -1) * (front ? 0.044 * build : 0.022 * way));
    const ankle = feet[i];
    const knee = elbow(start, ankle, 0.228, 0.222, legs[i]);
    const wide = [0.058 * thin, 0.047 * thin, 0.034 * thin];
    if (wear.legs === 'trousers') pen.limb(i || front ? low : deep(look, low, 0.16), [start, knee, between(knee, ankle, 0.96)], wide);
    else {
      pen.limb(skin, [start, knee, ankle], [0.052 * thin, 0.04 * thin, 0.028 * thin]);
      if (wear.legs === 'shorts') pen.limb(low, [start, between(start, knee, 0.8)], [0.062 * thin, 0.056 * thin]);
    }
    const shin = Math.atan2(ankle[1] - knee[1], ankle[0] - knee[0]);
    const toe = front ? (i ? 1 : -1) : way;
    pen.at(ankle[0], ankle[1], 1, (foot) => {
      if (point) foot.limb(shoe, [[-0.012, 0], [0.085, 0]], [0.03, 0.014]);
      else foot.form(shoe, (c) => {
        c.moveTo(-0.02, -0.036);
        c.lineTo(0.03, -0.036);
        c.lineTo(0.034, 0.08);
        c.quadraticCurveTo(0.012, 0.1, 0, 0.07);
        c.quadraticCurveTo(-0.012, 0.03, -0.024, 0.026);
        c.closePath();
      });
    }, point ? shin : shin + (front ? toe * 0.5 : 0), !point && toe > 0 ? false : !point);
  };

  if (extra.back) pen.at(neck[0], neck[1], 1, extra.back, axis);
  arm(0);
  leg(0);
  leg(1);
  if (wear.legs === 'skirt') {
    // The hem swings with the knees
    const knees = ([0, 1] as const).map((i) => elbow(hip, feet[i], 0.228, 0.222, legs[i]));
    const [a, b] = knees[0][0] < knees[1][0] ? [knees[0], knees[1]] : [knees[1], knees[0]];
    const drop = Math.max(a[1], b[1], hip[1] + 0.1) + 0.02;
    const [x0, x1] = [Math.min(a[0] - 0.05, hip[0] - 0.13 * build), Math.max(b[0] + 0.05, hip[0] + 0.13 * build)];
    const skirt = (c: Ctx) => {
      c.moveTo(...at(0.72, -0.062 * build));
      c.quadraticCurveTo(hip[0] - 0.11 * build, hip[1] + 0.02, x0, drop);
      c.quadraticCurveTo((x0 + x1) / 2, drop + 0.05, x1, drop);
      c.quadraticCurveTo(hip[0] + 0.11 * build, hip[1] + 0.02, ...at(0.72, 0.062 * build));
      c.closePath();
    };
    pen.form(low, skirt);
    if (pixel > 60) pen.clip(skirt, () => pen.stroke(trim, 0.022, (c) => {
      c.moveTo(x0, drop - 0.034);
      c.quadraticCurveTo((x0 + x1) / 2, drop + 0.016, x1, drop - 0.034);
    }));
  }
  pen.limb(skin, [at(0.08, 0), at(-0.16, 0)], [0.034, 0.032]);
  const w = front ? 1 : 0.88;
  const body = [at(0.02, -0.045 * w), at(0.12, -0.094 * build * w), at(0.45, -0.076 * build * w), at(0.78, -0.074 * build ** 1.5 * w), at(1.06, -0.08 * build * w), at(1.14, 0), at(1.06, 0.08 * build * w), at(0.78, 0.074 * build ** 1.5 * w), at(0.45, 0.076 * build * w), at(0.12, 0.094 * build * w), at(0.02, 0.045 * w), at(0.07, 0)];
  const shape = (c: Ctx) => traceSmooth(c, body);
  if (wear.legs === 'trousers' || wear.legs === 'shorts') {
    pen.form(low, shape);
    pen.clip(shape, () => pen.facet(top, at(-0.2, -0.3), at(-0.2, 0.3), at(0.9, 0.3), at(0.9, -0.3)));
  } else pen.form(top, shape);
  if (pixel > 46 && cloth > 0) pen.clip(shape, () => {
    if (cloth === 1) for (const a of [0.2, 0.42, 0.64, 0.86]) pen.line(trim, 0.03, at(a, -0.2), at(a, 0.2));
    if (cloth === 2) for (let i = 0; i < 15; i++) pen.disc(trim, ...at(0.14 + Math.floor(i / 3) * 0.18, ((i % 3) - 1) * 0.062 + (Math.floor(i / 3) % 2) * 0.03), 0.014);
    if (cloth === 3) pen.facet(trim, at(0.3, -0.2), at(0.3, 0.2), at(0.56, 0.2), at(0.56, -0.2));
    if (cloth === 4) for (let i = 0; i < 9; i++) {
      const [a, b] = [0.2 + Math.floor(i / 3) * 0.28, ((i % 3) - 1) * 0.07 + (Math.floor(i / 3) % 2) * 0.035];
      pen.facet(trim, at(a - 0.11, b), at(a, b + 0.03), at(a + 0.11, b), at(a, b - 0.03));
    }
  });
  if (extra.chest) pen.at(neck[0], neck[1], 1, extra.chest, axis);
  const size = wear.child ? 0.128 : 0.106;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Small helpers ─────────

const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];

// ── The ink of one plate: six flat steps from bare paper to the deepest bite ─────────

interface Ink {
  look: Look;
  /** 0 is the light of the paper, 5 the darkest */
  tone: readonly string[];
  /** Hand colouring */
  tints: readonly string[];
  lamp: string;
  rand: readonly number[];
}

/** Strokes that lie on wet ground or water, with gaps between them */
function broken(pen: Pen, color: string, x: number, y: number, w: number, h: number, phase: number, step = 0.04) {
  const n = Math.max(2, Math.round(h / step));
  for (let i = 0; i < n; i++) {
    const t = i / n;
    const wide = w * (1 - t * 0.45) * (0.55 + 0.45 * Math.abs(Math.sin(phase * 3 + i * 2.7)));
    const shift = Math.sin(phase + i * 1.9) * w * 0.16;
    pen.line(color, step * 0.52 * (1 - t * 0.4), [x + shift - wide / 2, y + i * step], [x + shift + wide / 2, y + i * step]);
  }
}

/** Parallel lines scratched into the plate, inside an outline */
function etched(pen: Pen, color: string, trace: (ctx: Ctx) => void, [x0, y0, x1, y1]: readonly [number, number, number, number], gap: number, slope: number, width = 0.007) {
  if (pen.pixel < 70) return;
  pen.clip(trace, () => {
    const more = Math.abs(slope) * (y1 - y0);
    if (slope > 8) for (let y = y0; y < y1; y += gap) pen.line(color, width, [x0, y], [x1, y + Math.sin(y * 40) * 0.006]);
    else for (let x = x0 - more; x < x1 + more; x += gap) pen.line(color, width, [x, y0], [x + slope * (y1 - y0), y1]);
  });
}

const through = (points: readonly Dot[]) => (c: Ctx) => {
  for (const point of points) c.lineTo(...point);
  c.closePath();
};

function smoke(pen: Pen, color: string, x: number, y: number, size: number) {
  for (const [dx, dy, r] of [[0, 0, 0.05], [0.06, -0.06, 0.07], [0.17, -0.1, 0.09], [0.31, -0.12, 0.1], [0.47, -0.17, 0.09], [0.6, -0.19, 0.06]]) pen.disc(color, x + dx * size, y + dy * size, r * size, r * size * 0.8);
}

// ── Ships. The waterline is y = 0, `d` is the step of tone they are printed in. ─────────

type Ship = readonly [long: number, draw: (pen: Pen, ink: Ink, d: number) => void];
const hullOf = (long: number, high: number, bow = 0.16, stern = 0.05): Dot[] => [[-long / 2 - stern, -high * 0.9], [long / 2 + bow, -high * 1.18], [long / 2, 0.02], [-long / 2 + 0.03, 0.02]];

function hull(pen: Pen, { tone }: Ink, d: number, long: number, high: number, bow?: number, stern?: number, band?: string) {
  const points = hullOf(long, high, bow, stern);
  pen.facet(tone[d], ...points);
  if (band) pen.clip(through(points), () => pen.flat(band, -long, -high * 0.42, long * 2, high * 0.2));
  etched(pen, tone[Math.max(0, d - 1)], through(points), [-long / 2 - 0.1, -high * 0.8, long / 2 + 0.2, 0.02], high * 0.2, 9);
}

const lamps = (pen: Pen, { lamp }: Ink, spots: readonly Dot[], r = 0.024) => {
  for (const [x, y] of spots) {
    pen.disc(withAlpha(lamp, 0.22), x, y, r * 4);
    pen.disc(withAlpha(lamp, 0.35), x, y, r * 2.3);
    pen.disc(lamp, x, y, r);
  }
};

const SHIPS: readonly Ship[] = [
  [2.3, (pen, ink, d) => { // Only a shadow with three lights
    const { tone } = ink;
    pen.facet(tone[d], [-1.1, -0.34], [-0.84, -0.32], [-0.84, -0.76], [-0.76, -0.76], [-0.76, -0.92], [-0.5, -0.92], [-0.48, -0.32], [0.86, -0.3], [0.9, -0.44], [1.16, -0.42], [1.02, 0.02], [-1.02, 0.02]);
    pen.facet(tone[d], [-0.74, -0.92], [-0.72, -1.12], [-0.56, -1.12], [-0.54, -0.92]);
    for (const x of [-0.1, 0.46]) {
      pen.line(tone[d], 0.026, [x, -0.3], [x, -1.0]);
      for (const s of [-1, 1]) pen.line(tone[d], 0.014, [x, -0.96], [x + s * 0.26, -0.42], [x, -0.4]);
    }
    lamps(pen, ink, [[0.46, -1.0], [-0.63, -0.68], [1.0, -0.37]], 0.028);
    smoke(pen, tone[Math.max(1, d - 1)], -0.64, -1.18, 0.8);
  }],
  [1.35, (pen, ink, d) => { // Trawler with nets
    const { tone, tints } = ink;
    pen.line(tone[d], 0.026, [0.1, -0.2], [0.1, -0.94]);
    pen.line(tone[d], 0.02, [0.1, -0.5], [-0.42, -0.82]);
    pen.line(tone[d], 0.011, [0.1, -0.92], [-0.42, -0.82], [-0.56, -0.24]);
    pen.line(tone[d], 0.011, [0.1, -0.92], [0.66, -0.3]);
    pen.facet(withAlpha(tone[d], 0.45), [-0.42, -0.82], [-0.28, -0.3], [-0.54, -0.26]);
    pen.flat(tone[Math.max(0, d - 2)], 0.16, -0.54, 0.26, 0.36, [0.03, 0.05, 0, 0]);
    pen.flat(tone[d], 0.13, -0.57, 0.32, 0.05);
    for (const x of [0.2, 0.31]) pen.flat(ink.lamp, x, -0.47, 0.075, 0.09);
    hull(pen, ink, d, 1.1, 0.27, 0.16, 0.06, tints[0]);
    for (const x of [-0.3, -0.06, 0.4]) pen.ball(tone[d], x, -0.05, 0.05, 0.05);
    lamps(pen, ink, [[0.1, -0.97]], 0.018);
  }],
  [1.1, (pen, ink, d) => { // Tug
    const { tone, tints } = ink;
    pen.flat(tone[Math.max(0, d - 2)], -0.12, -0.52, 0.42, 0.34, 0.03);
    pen.flat(tone[Math.max(0, d - 1)], 0.02, -0.72, 0.24, 0.22, 0.03);
    for (const x of [-0.06, 0.05, 0.16]) pen.disc(ink.lamp, x + 0.03, -0.36, 0.035);
    pen.flat(ink.lamp, 0.06, -0.67, 0.16, 0.08);
    pen.facet(tone[d], [-0.34, -0.24], [-0.32, -0.76], [-0.16, -0.76], [-0.14, -0.24]);
    pen.flat(tints[1], -0.325, -0.66, 0.17, 0.09);
    smoke(pen, tone[Math.max(1, d - 2)], -0.24, -0.84, 0.75);
    hull(pen, ink, d, 0.92, 0.27, 0.09, 0.03);
    for (let i = 0; i < 5; i++) pen.arc(tone[Math.max(0, d - 2)], 0.022, -0.32 + i * 0.18, -0.1, 0.045, 0, TAU);
  }],
  [1.5, (pen, ink, d) => { // Sailing barge
    const { tone, tints } = ink;
    pen.line(tone[d], 0.03, [0.06, -0.1], [0.06, -1.3]);
    pen.line(tone[d], 0.02, [-0.56, -0.1], [-0.56, -0.66]);
    const sails: readonly Dot[][] = [[[0.02, -1.22], [0.02, -0.28], [-0.5, -0.22], [-0.42, -0.96]], [[0.1, -1.2], [0.72, -0.3], [0.1, -0.32]], [[-0.59, -0.62], [-0.59, -0.24], [-0.82, -0.22], [-0.78, -0.5]]];
    for (const [i, sail] of sails.entries()) {
      pen.facet(i === 1 ? tone[Math.max(0, d - 2)] : tints[2], ...sail);
      etched(pen, withAlpha(tone[5], 0.4), through(sail), [-0.9, -1.3, 0.8, -0.2], 0.06, i === 1 ? -0.5 : 0.12);
    }
    hull(pen, ink, d, 1.24, 0.2, 0.2, 0.06);
  }],
  [1.9, (pen, ink, d) => { // Ferry, every window lit
    const { tone, tints } = ink;
    pen.facet(tone[Math.max(0, d - 2)], [-0.8, -0.24], [-0.76, -0.62], [0.62, -0.62], [0.72, -0.24]);
    pen.flat(tone[Math.max(0, d - 3)], -0.56, -0.8, 1.0, 0.2, 0.03);
    for (let i = 0; i < 11; i++) pen.flat(ink.lamp, -0.7 + i * 0.12, -0.5, 0.075, 0.1);
    for (let i = 0; i < 7; i++) pen.flat(tone[d], -0.48 + i * 0.125, -0.74, 0.07, 0.07);
    pen.facet(tints[0], [-0.2, -0.8], [-0.16, -1.08], [0.06, -1.08], [0.04, -0.8]);
    pen.facet(tone[d], [-0.17, -1.0], [-0.16, -1.08], [0.06, -1.08], [0.055, -1.0]);
    smoke(pen, tone[Math.max(1, d - 2)], -0.04, -1.15, 0.8);
    for (const x of [-0.42, 0.2]) pen.blob(tone[d], [[x - 0.11, -0.86], [x, -0.89], [x + 0.11, -0.86], [x + 0.06, -0.8], [x - 0.06, -0.8]], 0);
    hull(pen, ink, d, 1.62, 0.26, 0.14, 0.06, tone[Math.max(0, d - 3)]);
  }],
  [0.9, (pen, ink, d) => { // Two in a rowing boat, one umbrella
    const { tone, tints, look, rand } = ink;
    for (const [i, x] of [-0.13, 0.12].entries()) {
      pen.blob(tone[d], [[x - 0.1, -0.08], [x - 0.09, -0.24], [x, -0.3], [x + 0.09, -0.24], [x + 0.1, -0.08]], 0);
      pen.disc(pick(look.skins, rand[i + 2]), x + 0.01, -0.34, 0.056);
      pen.form(i ? tints[1] : tone[Math.max(0, d - 2)], (c) => { c.arc(x, -0.355, 0.066, Math.PI, TAU); c.closePath(); }, 0);
    }
    pen.line(tone[d], 0.016, [0.0, -0.2], [0.0, -0.62]);
    umbrella(pen, ink, 0, -0.5, 0.32, 0, 0);
    pen.line(tone[d], 0.02, [0.1, -0.18], [0.5, 0.06]);
    hull(pen, ink, d, 0.62, 0.13, 0.08, 0.05, tints[2]);
  }],
  [2.0, (pen, ink, d) => { // Old steamer with two tall funnels
    const { tone, tints } = ink;
    for (const x of [-0.24, 0.16]) {
      pen.facet(tone[d], [x - 0.08, -0.4], [x - 0.12, -1.04], [x + 0.04, -1.04], [x + 0.08, -0.4]);
      pen.facet(tints[1], [x - 0.108, -0.9], [x - 0.1, -0.76], [x + 0.055, -0.76], [x + 0.05, -0.9]);
      smoke(pen, tone[Math.max(1, d - 1)], x - 0.04, -1.12, 0.8);
    }
    pen.flat(tone[Math.max(0, d - 2)], -0.5, -0.46, 0.94, 0.24, 0.02);
    for (let i = 0; i < 8; i++) pen.disc(ink.lamp, -0.42 + i * 0.112, -0.34, 0.028);
    for (const x of [-0.72, 0.68]) pen.line(tone[d], 0.02, [x, -0.2], [x - 0.04, -0.98]);
    pen.line(tone[d], 0.009, [-0.9, -0.26], [-0.76, -0.96], [0.64, -0.96], [0.98, -0.3]);
    hull(pen, ink, d, 1.76, 0.25, 0.18, 0.1);
  }],
  [1.0, (pen, ink, d) => { // Lightship
    const { tone, tints } = ink;
    pen.facet(tone[d], [-0.1, -0.2], [-0.05, -0.92], [0.05, -0.92], [0.1, -0.2]);
    for (let i = 1; i < 5; i++) pen.line(tone[Math.max(0, d - 2)], 0.012, [-0.1, -0.12 - i * 0.16], [0.1, -0.2 - i * 0.16]);
    pen.flat(tone[d], -0.09, -1.08, 0.18, 0.16, 0.02);
    lamps(pen, ink, [[0, -1.0]], 0.05);
    pen.flat(tone[Math.max(0, d - 2)], -0.34, -0.38, 0.2, 0.2);
    pen.flat(tone[Math.max(0, d - 2)], 0.16, -0.34, 0.18, 0.16);
    hull(pen, ink, d, 0.8, 0.27, 0.09, 0.05, tints[0]);
    pen.disc(tone[0], -0.02, -0.12, 0.05);
  }],
  [2.1, (pen, ink, d) => { // Loaded with crates and one giraffe
    const { tone, tints } = ink;
    for (let j = 0; j < 3; j++) for (let i = 0; i < 6 - j; i++) {
      const [x, y] = [-0.62 + i * 0.24 + j * 0.03, -0.38 - j * 0.17];
      pen.flat(nth([tone[Math.max(0, d - 1)], tints[2], tone[Math.max(0, d - 2)], tints[0], tone[d]], i * 2 + j * 3), x, y, 0.23, 0.16);
      for (const k of [1, 2, 3]) pen.line(withAlpha(tone[5], 0.4), 0.007, [x + k * 0.058, y + 0.01], [x + k * 0.058, y + 0.15]);
    }
    pen.limb(tone[Math.max(0, d - 3)], [[0.86, -0.2], [0.84, -0.62], [0.88, -0.8]], [0.055, 0.035, 0.034], 0);
    pen.limb(tone[Math.max(0, d - 3)], [[0.87, -0.8], [1.0, -0.76]], [0.045, 0.026], 0);
    for (const [x, y] of [[0.85, -0.34], [0.83, -0.46], [0.85, -0.58], [0.87, -0.7]]) pen.disc(tone[d], x, y, 0.017);
    for (const x of [0.86, 0.9]) pen.line(tone[d], 0.012, [x, -0.84], [x, -0.89]);
    pen.flat(tone[Math.max(0, d - 2)], -0.94, -0.84, 0.28, 0.64, 0.02);
    for (const y of [-0.76, -0.6]) pen.flat(ink.lamp, -0.88, y, 0.16, 0.07);
    hull(pen, ink, d, 1.84, 0.25, 0.14, 0.06);
  }],
];

// ── Along the quay ─────────

function umbrella(pen: Pen, { tone, tints }: Ink, x: number, y: number, r: number, turn: number, k: number, inside = false) {
  const color = nth(tints, k);
  pen.at(x, y, 1, (p) => {
    if (inside) { // Blown inside out
      const cup: Dot[] = [[0, 0.02], [-r * 0.6, -r * 0.18], [-r, -r * 0.74], [-r * 0.5, -r * 0.44], [0, -r * 0.62], [r * 0.5, -r * 0.44], [r, -r * 0.74], [r * 0.6, -r * 0.18]];
      p.poly(color, cup, 0.014);
      for (const s of [-1, -0.45, 0.45, 1]) p.line(tone[5], 0.009, [0, 0], [s * r, -r * 0.7]);
      return;
    }
    const roof = (c: Ctx) => {
      c.moveTo(-r, 0);
      c.bezierCurveTo(-r * 0.86, -r * 0.94, r * 0.86, -r * 0.94, r, 0);
      for (let i = 3; i > -5; i -= 2) c.quadraticCurveTo(((i + 1) / 4) * r, -r * 0.14, ((i - 1) / 4) * r, 0);
      c.closePath();
    };
    p.form(color, roof, 0.012, tone[5]);
    for (const s of [-0.5, 0, 0.5]) p.stroke(withAlpha(tone[5], 0.6), 0.009, (c) => {
      c.moveTo(s * r, -0.01);
      c.quadraticCurveTo(s * r * 0.86, -r * 0.5, 0, -r * 0.7);
    });
    p.line(tone[5], 0.018, [0, -r * 0.7], [0, -r * 0.82]);
    p.arc(withAlpha(tone[0], 0.7), 0.014, 0, r * 0.1, r * 0.72, Math.PI + 0.5, Math.PI + 1.1);
  }, turn);
}

interface Walker { ink: Ink; own: readonly number[]; k: number }

/** Dark coats, and here and there a tinted one */
function coatOf({ ink, own, k }: Walker, more: Partial<Wear> = {}): Wear {
  const { look, tone, tints } = ink;
  const skin = pick(look.skins, own[0]);
  const top = own[1] < 0.42 ? nth(tints, k + 1) : tone[own[1] < 0.7 ? 5 : 4];
  return {
    skin, top,
    hair: distinct(skin, [pick(look.hairs, own[2]), ...look.hairs, tone[5]], 60),
    low: top === tone[5] ? tone[4] : tone[5],
    trim: tone[1], shoe: tone[5], hat: nth(['cap', 'scarf', 'none', 'bobble', 'none', 'helmet'] as const, k + Math.floor(own[3] * 6)),
    hatColor: distinct(top, [nth(tints, k + 2), tone[2], tone[5]], 70),
    style: Math.floor(own[4] * 8), cloth: 0, legs: own[5] < 0.35 ? 'skirt' : 'trousers', sleeve: 0.95, build: 0.95 + own[6] * 0.35, child: false,
    ...more,
  };
}

const hurry = (way: 1 | -1, hands: readonly [Dot, Dot]): Pose => ({
  hip: [0, -0.45], neck: [0.07 * way, -0.78], hands, feet: [[-0.2 * way, -0.05], [0.19 * way, 0]], face: way, nod: 0.12 * way,
});

type Act = readonly [room: number, draw: (pen: Pen, walker: Walker) => void];

function gull(pen: Pen, { tone, tints }: Ink, bishop = false) {
  pen.blob(tone[0], [[0.16, -0.62], [0.27, -0.46], [0.24, -0.2], [0.06, -0.08], [-0.12, -0.12], [-0.06, -0.4], [0.02, -0.6]], 0.018);
  pen.blob(tone[2], [[0.08, -0.46], [0.02, -0.18], [-0.26, 0.04], [-0.32, 0.02], [-0.14, -0.24]], 0.016);
  pen.facet(tone[5], [-0.18, -0.04], [-0.38, 0.1], [-0.3, 0.02]);
  pen.ball(tone[0], 0.1, -0.68, 0.13, 0.13, 0, 0.018);
  pen.disc(tone[0], 0.12, -0.56, 0.1, 0.09);
  pen.poly(tints[1], [[0.2, -0.72], [0.38, -0.65], [0.36, -0.6], [0.2, -0.63]], 0.012);
  pen.disc(tone[5], 0.15, -0.71, 0.02);
  pen.line(tone[5], 0.014, [0.09, -0.77], [0.19, -0.75]);
  for (const x of [0.04, 0.12]) pen.line(tints[1], 0.026, [x, -0.1], [x + 0.01, 0.02], [x + 0.06, 0.02]);
  if (bishop) { // What the wind brought looks like a mitre
    pen.poly(tints[0], [[-0.03, -0.78], [-0.05, -0.94], [0.08, -1.08], [0.2, -0.93], [0.2, -0.79], [0.08, -0.83]], 0.014);
    pen.line(tone[0], 0.022, [0.08, -0.86], [0.08, -1.0]);
    pen.curve(tone[0], 0.02, [[-0.03, -0.82], [0.08, -0.86], [0.19, -0.82]]);
  }
}

const QUAY: readonly Act[] = [
  [0.95, (pen, walker) => { // Against the wind
    drawPerson(pen, coatOf(walker), hurry(1, [[-0.1, -0.5], [0.26, -0.72]]), { held: [null, (p) => {
      p.line(walker.ink.tone[5], 0.018, [0, 0.05], [0.06, -0.34]);
      umbrella(p, walker.ink, 0.06, -0.24, 0.42, 0.3, walker.k);
    }] });
  }],
  [1.0, (pen, walker) => { // Two and one umbrella
    const { ink, own, k } = walker;
    for (const [i, x] of [-0.14, 0.15].entries()) pen.at(x, 0, i ? 0.94 : 1, (p) => drawPerson(p, coatOf({ ink, k: k + i * 3, own: own.slice(i * 2) }), hurry(1, [[-0.12, -0.46], i ? [0.12, -0.5] : [0.2, -0.68]]), i ? {} : { held: [null, (hand) => hand.line(ink.tone[5], 0.018, [0, 0.05], [0.02, -0.4])] }));
    umbrella(pen, ink, 0.07, -1.0, 0.5, 0.05, k + 2);
  }],
  [1.35, (pen, walker) => { // The umbrella has other plans
    drawPerson(pen, coatOf(walker, { hat: 'none' }), { ...hurry(1, [[0.3, -0.94], [0.36, -0.88]]), mood: 'open' }, { held: [null, (p) => {
      p.line(walker.ink.tone[5], 0.018, [-0.03, 0.05], [0.24, -0.34]);
      umbrella(p, walker.ink, 0.24, -0.32, 0.36, 0.7, walker.k + 1, true);
    }] });
  }],
  [0.95, (pen, walker) => { // Nobody has more fun than a child in a puddle
    const { ink } = walker;
    pen.disc(ink.tone[1], 0, 0.03, 0.4, 0.055);
    for (const [x, y, a] of [[-0.3, -0.06, -0.5], [-0.2, -0.14, -0.2], [0.22, -0.13, 0.3], [0.33, -0.05, 0.6], [0, -0.04, 0]]) pen.ball(ink.tone[0], x, y, 0.024, 0.045, a, 0.01);
    pen.at(0, -0.12, 0.72, (p) => drawPerson(p, coatOf(walker, { child: true, hat: 'helmet', top: walker.ink.tints[1], hatColor: walker.ink.tints[1], shoe: walker.ink.tints[0], legs: 'trousers' }), { hip: [0, -0.4], neck: [0, -0.7], hands: [[-0.28, -0.86], [0.28, -0.86]], feet: [[-0.14, -0.1], [0.14, -0.08]], face: 0, mood: 'laugh' }));
  }],
  [1.1, (pen, walker) => { // Carries a crate of fish on the head
    const { ink } = walker;
    drawPerson(pen, coatOf(walker, { hat: 'none' }), hurry(-1, [[0.08, -1.08], [-0.16, -1.08]]));
    pen.box(ink.tone[3], -0.38, -1.24, 0.6, 0.17, 0.01, 0.014);
    for (const y of [-1.19, -1.13]) pen.line(ink.tone[5], 0.01, [-0.37, y], [0.21, y]);
    for (const x of [-0.28, -0.14, 0, 0.12]) pen.blob(ink.tone[0], [[x - 0.05, -1.25], [x, -1.31], [x + 0.07, -1.26], [x, -1.23]], 0.01);
  }],
  [1.4, (pen, walker) => { // Rides home under a cape
    const { ink, k } = walker;
    const { tone, tints } = ink;
    for (const x of [-0.36, 0.38]) {
      pen.arc(tone[5], 0.03, x, -0.21, 0.2, 0, TAU);
      for (let i = 0; i < 4; i++) pen.line(tone[4], 0.007, polar(0.19, i * 0.785, x, -0.21), polar(-0.19, i * 0.785, x, -0.21));
    }
    pen.line(tone[5], 0.026, [-0.36, -0.21], [-0.12, -0.5], [0.28, -0.52], [0.02, -0.2], [-0.36, -0.21]);
    pen.line(tone[5], 0.026, [0.38, -0.21], [0.26, -0.68], [0.36, -0.7]);
    const wear = coatOf(walker, { hat: 'helmet', legs: 'trousers' });
    drawPerson(pen, wear, { hip: [-0.12, -0.56], neck: [0.02, -0.88], hands: [[0.3, -0.7], [0.34, -0.7]], feet: [[-0.04, -0.12], [0.08, -0.26]], face: 1 });
    pen.blob(nth(tints, k), [[0.0, -0.92], [0.12, -0.82], [0.34, -0.66], [0.3, -0.6], [0.04, -0.56], [-0.3, -0.42], [-0.36, -0.5], [-0.16, -0.78]], 0.014);
  }],
  [0.85, (pen, { ink }) => { // Stands on its post like a bishop
    pen.box(ink.tone[4], -0.14, -0.46, 0.3, 0.5, 0.03, 0.016);
    pen.ball(ink.tone[3], 0.01, -0.46, 0.15, 0.045, 0, 0.014);
    for (const x of [-0.08, 0.02, 0.1]) pen.line(ink.tone[5], 0.01, [x, -0.4], [x - 0.01, 0]);
    for (const y of [-0.24, -0.17]) pen.line(ink.tone[1], 0.03, [-0.15, y], [0.17, y + 0.03]);
    pen.at(0, -0.48, 0.92, (p) => gull(p, ink, true));
  }],
  [1.2, (pen, walker) => { // A dog shakes itself, and its owner regrets it
    const { ink } = walker;
    const { tone, tints } = ink;
    pen.at(-0.3, 0, 1, (p) => drawPerson(p, coatOf(walker), { hip: [0, -0.45], neck: [-0.07, -0.78], hands: [[0.24, -0.62], [0.26, -0.8]], feet: [[-0.12, 0], [0.08, 0]], face: 1, mood: 'shut' }));
    pen.at(0.38, 0, 1, (p) => {
      for (const x of [-0.16, -0.08, 0.1, 0.18]) p.line(tone[5], 0.045, [x, -0.18], [x, -0.01]);
      p.blob(tone[4], [[-0.24, -0.32], [0, -0.38], [0.22, -0.32], [0.24, -0.18], [0, -0.13], [-0.24, -0.17]], 0.014);
      p.limb(tone[4], [[-0.22, -0.28], [-0.36, -0.42]], [0.035, 0.015]);
      p.ball(tone[4], 0.27, -0.42, 0.11, 0.09, 0.2, 0.014);
      for (const s of [-1, 1]) p.limb(tone[5], [[0.24, -0.48], [0.24 + s * 0.16, -0.56]], [0.03, 0.03], 0);
      p.disc(tone[5], 0.38, -0.4, 0.022);
      p.arc(tone[0], 0.012, 0.3, -0.44, 0.022, 0.2, 2.9);
      p.line(tints[0], 0.03, [0.17, -0.38], [0.2, -0.29]);
      for (let i = 0; i < 11; i++) p.line(tone[0], 0.016, polar(0.38, Math.PI + 0.25 + i * 0.27, 0, -0.24), polar(0.46 + (i % 2) * 0.05, Math.PI + 0.25 + i * 0.27, 0, -0.24));
    });
  }],
  [1.6, (pen, walker) => { // The fisherman does not care
    const { ink } = walker;
    const { tone, tints } = ink;
    // A puddle is water too
    pen.disc(tone[1], 0.8, -0.04, 0.24, 0.05);
    pen.stroke(tone[4], 0.01, (c) => c.ellipse(0.8, -0.05, 0.1, 0.022, 0, 0, TAU));
    pen.box(tone[3], -0.3, -0.26, 0.42, 0.26, 0.01, 0.014);
    for (const y of [-0.18, -0.09]) pen.line(tone[5], 0.011, [-0.3, y], [0.12, y]);
    drawPerson(pen, coatOf(walker, { hat: 'straw', hatColor: tone[2], style: 6, top: tints[1], legs: 'trousers', build: 1.2 }), { hip: [-0.1, -0.3], neck: [-0.1, -0.64], hands: [[0.2, -0.44], [0.24, -0.46]], feet: [[0.24, 0], [0.17, 0]], mood: 'shut' });
    pen.curve(tone[5], 0.018, [[0.14, -0.4], [0.5, -0.86], [0.78, -1.02]]);
    pen.line(withAlpha(tone[0], 0.8), 0.007, [0.78, -1.02], [0.8, -0.05]);
    pen.box(tone[4], 0.36, -0.15, 0.18, 0.16, 0.02, 0.012);
    pen.blob(tone[0], [[0.4, -0.14], [0.44, -0.27], [0.5, -0.24], [0.48, -0.14]], 0.01);
    // The cat waits
    pen.blob(tone[5], [[-0.6, 0], [-0.62, -0.18], [-0.54, -0.28], [-0.46, -0.18], [-0.44, 0]], 0.012);
    pen.poly(tone[5], [[-0.62, -0.4], [-0.57, -0.36], [-0.5, -0.36], [-0.45, -0.4], [-0.45, -0.28], [-0.53, -0.23], [-0.62, -0.28]], 0.012);
    for (const x of [-0.565, -0.5]) pen.disc(ink.lamp, x, -0.31, 0.013);
    pen.curve(tone[5], 0.034, [[-0.6, -0.03], [-0.74, -0.04], [-0.78, -0.16]]);
  }],
  [1.0, (pen, walker) => { // Sailor with a bag
    const { ink } = walker;
    drawPerson(pen, coatOf(walker, { hat: 'cap', hatColor: ink.tone[0], legs: 'trousers', top: ink.tone[5], low: ink.tone[1] }), hurry(1, [[-0.14, -0.78], [0.18, -0.48]]), { back: (p) => p.limb(ink.tone[3], [[-0.3, 0.3], [-0.16, 0.06], [-0.04, -0.12]], [0.13, 0.13, 0.06]) });
  }],
  [1.5, (pen, walker) => { // Fish stall, business is slow
    const { ink, own, k } = walker;
    const { tone, tints } = ink;
    for (const x of [-0.6, 0.6]) pen.line(tone[5], 0.024, [x, 0], [x, -1.14]);
    pen.at(0.0, 0, 0.95, (p) => drawPerson(p, coatOf({ ink, own, k: k + 1 }, { hat: 'scarf' }), { hip: [0, -0.46], neck: [0, -0.79], hands: [[-0.14, -0.62], [0.16, -0.62]], feet: [[-0.08, 0], [0.08, 0]], face: 0, mood: 'puff' }));
    pen.box(tone[3], -0.64, -0.48, 1.28, 0.42, 0.01, 0.016);
    for (let i = 1; i < 6; i++) pen.line(tone[5], 0.01, [-0.64 + i * 0.213, -0.47], [-0.64 + i * 0.213, -0.07]);
    for (let i = 0; i < 6; i++) pen.blob(i % 3 ? tone[0] : tints[0], [[-0.56 + i * 0.2, -0.5], [-0.48 + i * 0.2, -0.56], [-0.4 + i * 0.2, -0.52], [-0.36 + i * 0.2, -0.56], [-0.37 + i * 0.2, -0.47], [-0.48 + i * 0.2, -0.47]], 0.01);
    for (let i = 0; i < 6; i++) pen.poly(i % 2 ? tone[1] : nth(tints, k), [[-0.58 + i * 0.193, -1.24], [-0.387 + i * 0.193, -1.24], [-0.46 + i * 0.227, -1.04], [-0.687 + i * 0.227, -1.04]], 0.012);
  }],
  [0.9, (pen, walker) => { // Long coat, long nose, small case
    const { ink, k } = walker;
    drawPerson(pen, coatOf(walker, { hat: 'top', hatColor: ink.tone[5], legs: 'skirt', top: ink.tone[4], low: ink.tone[4] }), hurry(-1, [[0.14, -0.44], [-0.24, -0.7]]), { held: [(p) => {
      p.box(nth(ink.tints, k), -0.12, 0.03, 0.26, 0.18, 0.02, 0.012);
      p.arc(ink.tone[5], 0.018, 0.01, 0.03, 0.05, Math.PI, TAU);
    }, (p) => {
      p.line(ink.tone[5], 0.018, [0, 0.05], [-0.04, -0.4]);
      umbrella(p, ink, -0.04, -0.3, 0.4, -0.22, k + 1);
    }] });
  }],
];

// ── What stands by the water ─────────

const CARGO: readonly ((pen: Pen, ink: Ink, d: number) => void)[] = [
  (pen, { tone }, d) => { // A piano
    pen.facet(tone[d], [-0.2, 0.06], [-0.2, 0.32], [0.16, 0.32], [0.22, 0.2], [0.06, 0.14], [0.02, 0.06]);
    pen.flat(tone[0], -0.02, 0.2, 0.22, 0.03);
    for (const x of [-0.16, 0.12]) pen.line(tone[d], 0.03, [x, 0.3], [x, 0.4]);
  },
  (pen, { tone, tints }, d) => { // A cow in a sling
    pen.flat(tone[0], -0.18, 0.1, 0.34, 0.17, 0.06);
    pen.disc(tone[d], -0.06, 0.16, 0.05, 0.04);
    pen.disc(tone[d], 0.09, 0.22, 0.04, 0.035);
    pen.flat(tone[0], 0.14, 0.03, 0.13, 0.11, 0.03);
    pen.disc(tone[d], 0.23, 0.07, 0.012);
    for (const x of [-0.15, -0.08, 0.06, 0.13]) pen.line(tone[0], 0.03, [x, 0.26], [x, 0.38]);
    pen.flat(tints[0], -0.04, 0.08, 0.09, 0.21);
  },
  (pen, { tone, tints }) => { // Tea, by the look of it
    pen.flat(tints[2], -0.17, 0.06, 0.34, 0.26);
    pen.line(tone[1], 0.024, [-0.17, 0.19], [0.17, 0.19]);
    pen.line(tone[1], 0.024, [0, 0.06], [0, 0.32]);
  },
];

function crane(pen: Pen, ink: Ink, d: number, cargo: number, way: number) {
  const { tone } = ink;
  const dark = tone[d];
  pen.at(0, 0, 1, (p) => {
    for (const x of [-0.24, 0.24]) p.line(dark, 0.045, [x, 0.02], [x * 0.7, -0.62]);
    for (let i = 0; i < 3; i++) for (const s of [-1, 1]) p.line(dark, 0.016, [s * (0.24 - i * 0.024), -i * 0.2], [-s * (0.216 - i * 0.024), -(i + 1) * 0.2]);
    p.flat(dark, -0.26, -0.68, 0.52, 0.07);
    p.flat(tone[Math.max(0, d - 1)], -0.16, -0.94, 0.32, 0.27, 0.02);
    p.flat(ink.lamp, 0.02, -0.88, 0.1, 0.1);
    p.facet(dark, [-0.44, -0.96], [-0.18, -0.96], [-0.18, -0.74], [-0.44, -0.74]);
    const tip: Dot = [1.02, -1.62];
    for (const from of [[-0.06, -0.94], [0.14, -0.78]] as Dot[]) p.line(dark, 0.03, from, tip);
    for (let i = 0; i < 8; i++) p.line(dark, 0.013, between([-0.06, -0.94], tip, i / 8), between([0.14, -0.78], tip, (i + 0.5) / 8), between([-0.06, -0.94], tip, (i + 1) / 8));
    p.line(dark, 0.026, [-0.04, -0.94], [-0.14, -1.36], [-0.38, -0.96]);
    p.line(dark, 0.01, [-0.14, -1.36], tip);
    p.line(dark, 0.011, tip, [1.02, -1.02]);
    for (const x of [-0.14, 0.14]) p.line(dark, 0.009, [1.02, -1.02], [1.02 + x, -0.9]);
    p.at(1.02, -0.98, 1, (q) => nth(CARGO, cargo)(q, ink, d), 0.05 * way);
  }, 0, way < 0);
}

/** A town and a lighthouse where the rain ends */
function farShore(pen: Pen, { tone }: Ink, x0: number, x1: number, y: number, own: readonly number[]) {
  pen.form(tone[2], (c) => {
    c.moveTo(x0, y);
    for (let x = x0; x <= x1 + 0.2; x += 0.2) c.lineTo(x, y - 0.13 - 0.1 * Math.sin(x * 1.1 + own[0] * 6) - 0.05 * Math.sin(x * 2.7 + own[1] * 6));
    c.lineTo(x1, y);
    c.closePath();
  }, 0);
  let x = x0 + own[2] * 0.3;
  for (let i = 0; x < x1; i++) {
    const w = 0.12 + nth(own, i + 3) * 0.14;
    const h = 0.14 + nth(own, i * 3 + 1) * 0.2;
    pen.flat(tone[2], x, y - h, w, h);
    pen.facet(tone[2], [x - 0.02, y - h], [x + w / 2, y - h - 0.1], [x + w + 0.02, y - h]);
    if (i % 7 === 3) pen.facet(tone[2], [x, y - h], [x + 0.05, y - h - 0.36], [x + 0.1, y - h]);
    if (i % 3 === 0) pen.flat(tone[1], x + w * 0.35, y - h * 0.7, 0.03, 0.045);
    x += w + (i % 4 === 2 ? 0.34 : 0.01);
  }
}

const HIGH = 2.56;
const HORIZON = -0.2;
const EDGE = 0.42;

// scheme-mode: semantic
export const aquatintRainHarbour: PatternGenerator = {
  name: 'aquatint-rain-harbour',
  displayName: 'Aquatint Rain Harbour',
  description:
    'A harbour in the rain, printed from copper plates in grainy steps of grey. Wet stones shine, umbrellas hurry, a ship is only a shadow with three lights, and a seagull stands on its post like a bishop.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const grainSize = getParam(options, paramDefs, 'grainSize');
    const rain = getParam(options, paramDefs, 'rain');
    const harbour = getParam(options, paramDefs, 'harbour');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37, 90);
    const scene = rolls(forkRand(rand), 8);
    const deck = forkRand(rand);
    const plateAt = forkPlaces(rand);
    const placeAt = forkPlaces(rand);
    const shuffle = <T,>(list: readonly T[]): T[] => list.map((item) => ({ item, roll: deck() })).sort((a, b) => a.roll - b.roll).map(({ item }) => item);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const at = (hue: number, level: number) => near(look, hue, level);

    const levels = night ? [0.86, 0.44, 0.35, 0.26, 0.17, 0.07] : [0.98, 0.84, 0.68, 0.5, 0.3, 0.1];
    const greys = levels.map((level) => toned(look, lerpColor(ink, pale, 0.5), level));
    const inkOf = (hue: number, own: readonly number[]): Ink => ({
      look, rand: own,
      tone: levels.map((level, i) => lerpColor(near(look, hue, level), greys[i], single ? 0 : i === 0 ? 0.85 : 0.35)),
      tints: night ? [at(6, 0.4), at(46, 0.52), at(28, 0.34), at(165, 0.36)] : [at(6, 0.56), at(46, 0.78), lerpColor(at(20, 0.5), greys[3], 0.25), at(165, 0.5)],
      lamp: night ? at(46, 0.85) : light(look, at(46, 0.85), 0.35),
    });
    const sheet = night ? toned(look, bg, 0.12) : lerpColor(pale, bg, 0.5);
    pen.flat(sheet, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const ships = shuffle(SHIPS);
    const acts = shuffle(QUAY);
    const slant = 0.24;
    const seed = scene[0] * 97;
    const noise = (i: number, j: number) => {
      const value = Math.sin(i * 127.1 + j * 311.7 + seed) * 43758.5453;
      return value - Math.floor(value);
    };

    /** One plate, from its left edge. Everything on it is placed from there. */
    const plate = (row: number, index: number, x: number, y: number, wide: number, own: readonly number[]) => {
      const inks = inkOf(nth([212, 165, 285, 25], index + row * 2 + Math.floor(scene[1] * 4)), own);
      const { tone } = inks;
      const [w, h] = [wide / 2, HIGH / 2];
      const frame = (more: number) => (c: Ctx) => c.roundRect(-w - more, -h - more, wide + more * 2, HIGH + more * 2, 0.05 + more);
      pen.at(x + w, y, 1, (p) => {
        // The press leaves a hollow in the paper
        p.form(withAlpha(ink, night ? 0.45 : 0.1), frame(0.055), 0);
        p.form(withAlpha(pale, night ? 0.1 : 0.9), (c) => c.roundRect(-w - 0.03, -h - 0.03, wide + 0.09, HIGH + 0.09, 0.07), 0);
        p.form(tone[1], frame(0), 0);
        p.clip(frame(0), () => {
          const place = (kind: number, i: number, n = 12) => rolls(placeAt(row, index, kind, i), n);
          // Sky: clouds stopped out in flat steps
          for (const [k, [base, step]] of ([[-1.02, 2], [-0.78, 1], [-0.62, 0], [-0.46, 1]] as const).entries()) {
            const edge = (at_: number) => base + Math.sin(at_ * (1.3 + k * 0.3) + own[k] * 9) * 0.1 + Math.abs(Math.sin(at_ * (2.3 + k * 0.4) + own[k + 1] * 9)) * -0.13;
            p.form(tone[step], (c) => {
              c.moveTo(-w, k === 0 ? -h : HORIZON + 0.1);
              for (let s = -w; s < w + 0.06; s += 0.06) c.lineTo(s, k === 0 ? edge(s) + 0.12 : edge(s));
              c.lineTo(w, k === 0 ? -h : HORIZON + 0.1);
              c.closePath();
            }, 0);
          }
          farShore(p, inks, -w, w, HORIZON, own);
          // Water in steps, darker towards the quay
          p.flat(tone[2], -w, HORIZON, wide, 0.7);
          p.flat(tone[1], -w, HORIZON + 0.03, wide, 0.1);
          for (let i = 0; i < 26; i++) {
            const mine = place(0, i, 3);
            const lines = p.pixel > 70 ? mine[1] : 0;
            p.line(tone[mine[2] < 0.5 ? 0 : 3], 0.009, [-w + mine[0] * wide, HORIZON + 0.06 + lines * 0.5], [-w + mine[0] * wide + 0.1 + mine[2] * 0.24, HORIZON + 0.06 + lines * 0.5]);
          }

          // Ships in three depths, each with its broken reflection
          const fleet = (kind: number, depth: number, size: number, d: number, gap: number, share: number, first: number) => {
            let s = -w - own[kind + 3] * 0.9 * size;
            for (let i = 0; s < w; i++) {
              const mine = place(kind, i);
              const [long, draw] = nth(ships, first + i);
              const middle = s + (long / 2) * size;
              s += long * size + gap * (0.5 + mine[0]);
              if (mine[1] > share) continue;
              const way = mine[2] < 0.5;
              broken(p, tone[Math.max(0, d - 1)], middle, depth + 0.03, long * size * 0.86, 0.3 * size, mine[3] * 9, 0.034 * Math.max(size, 0.6));
              p.at(middle, depth + Math.sin(i * 2 + mine[4]) * 0.012, size, (q) => draw(q, inks, d), (mine[5] - 0.5) * 0.04, way);
              broken(p, withAlpha(inks.lamp, 0.8), middle + (mine[6] - 0.5) * long * size * 0.4, depth + 0.05, 0.05 * size, 0.24 * size, mine[7] * 9);
            }
          };
          const start = index * 3 + row * 5;
          fleet(1, HORIZON + 0.05, 0.3, 2, 0.5, harbour, start + 6);
          for (let i = 0; -w + 0.5 + i * 2.3 < w; i++) {
            const mine = place(2, i);
            if (mine[0] > harbour * 1.1) continue;
            const s = -w + 0.5 + i * 2.3 + mine[1] * 0.5;
            p.at(s, HORIZON + 0.14, 0.78, (q) => crane(q, inks, 3, i + index + Math.floor(own[6] * 3), mine[2] < 0.5 ? 1 : -1));
            p.flat(tone[3], s - 0.5, HORIZON + 0.13, 1.0, 0.06);
            broken(p, tone[3], s, HORIZON + 0.22, 0.6, 0.16, mine[3] * 9);
          }
          fleet(3, 0.1, 0.62, 4, 0.36, 0.25 + harbour * 0.65, start);
          fleet(4, 0.37, 0.7, 5, 1.7, harbour * 0.8, start + 4);

          // The quay: wet stones
          p.flat(tone[4], -w, EDGE, wide, 0.1);
          p.flat(tone[3], -w, EDGE + 0.06, wide, HIGH);
          p.line(tone[0], 0.014, [-w, EDGE], [w, EDGE]);
          const lines = [EDGE + 0.06, 0.6, 0.74, 0.92, 1.14, 1.42];
          for (let j = 0; j < lines.length - 1; j++) {
            const [y0, y1] = [lines[j], lines[j + 1]];
            const size = (y1 - y0) * 2.4;
            for (let i = -Math.ceil(w / size) - 1; i * size < w; i++) {
              const mine = place(5 + j, i, 6);
              const left = i * size + (j % 2) * size * 0.5;
              if (mine[0] < 0.34) p.flat(tone[mine[1] < 0.5 ? 2 : 4], left, y0, size, y1 - y0);
              // Stones that shine
              if (mine[2] < 0.5) broken(p, tone[mine[3] < 0.35 ? 0 : 1], left + size * (0.3 + mine[4] * 0.4), y0 + (y1 - y0) * 0.28, size * 0.62, (y1 - y0) * 0.6, mine[5] * 9, (y1 - y0) * 0.17);
              p.line(tone[4], 0.012, [left, y0], [left - 0.02, y1]);
            }
            p.line(tone[4], 0.013, [-w, y0], [w, y0]);
          }

          // People in two rows: small ones by the water, large ones in front
          for (const [kind, ground, size, gap, share] of [[11, 0.66, 0.36, 0.16, 0.15 + harbour * 0.6], [12, 1.12, 0.56, 0.05, 0.25 + harbour * 0.78]] as const) {
            let s = -w - own[kind - 4] * 0.5;
            for (let i = 0; s < w; i++) {
              const mine = place(kind, i);
              const [room, draw] = nth(acts, i + start + (kind === 11 ? 7 : 0));
              const middle = s + (room / 2) * size;
              s += (room + 0.12) * size + gap * mine[0];
              if (mine[1] > share) continue;
              const stands = ground + (mine[2] - 0.5) * 0.06;
              broken(p, tone[5], middle, stands + 0.03, room * size * 0.5, 0.3 * size, mine[3] * 9, 0.05 * size);
              broken(p, nth(inks.tints, i), middle + 0.03, stands + 0.12 * size, room * size * 0.3, 0.26 * size, mine[4] * 9, 0.06 * size);
              p.at(middle, stands, size, (q) => draw(q, { ink: inks, own: mine.slice(4), k: i * 2 + index + row }));
            }
          }

          // Rain, scratched into the plate
          const streaks = Math.round(150 * (wide / 5));
          for (let i = 0; i < streaks; i++) {
            const mine = place(13, i, 4);
            if (i / streaks > rain) continue;
            const [rx, ry, long] = [-w - 0.4 + mine[0] * (wide + 0.8), -h + mine[1] * HIGH, 0.14 + mine[2] * 0.42];
            p.line(withAlpha(tone[0], 0.35 + mine[3] * 0.5), 0.006 + mine[3] * 0.006, [rx + slant * long, ry - long / 2], [rx - slant * long, ry + long / 2]);
          }

          // Aquatint grain: the acid leaves small islands of paper, and small pits
          const cell = Math.max(0.021 * grainSize, (1.6 + grainSize) / p.pixel);
          for (const [pass, color] of [withAlpha(tone[0], night ? 0.2 : 0.34), withAlpha(tone[5], night ? 0.4 : 0.26)].entries()) {
            const { ctx: c } = p;
            c.fillStyle = color;
            const [x0, x1] = [Math.max(-w, -halfX - x - w), Math.min(w, halfX - x - w)];
            const [y0, y1] = [Math.max(-h, -halfY - y), Math.min(h, halfY - y)];
            for (let j = Math.floor(y0 / cell); j * cell < y1; j++) for (let i = Math.floor(x0 / cell); i * cell < x1; i++) {
              const roll = noise(i + pass * 57 + index * 13, j + row * 31);
              if (roll > 0.42) continue;
              const fine = roll / 0.42;
              c.fillRect((i + noise(j, i) * 0.7) * cell, (j + fine * 0.7) * cell, cell * (0.28 + fine * 0.42), cell * (0.62 - fine * 0.3));
            }
          }
        });
        p.stroke(tone[4], 0.012, frame(-0.006));
      });
    };

    const pitch = HIGH + 0.16;
    for (let row = Math.ceil((-halfY - pitch / 2) / pitch); row * pitch - pitch / 2 < halfY; row++) {
      // Plates of different width, in turn
      const widths = [0, 1, 2, 3].map((i) => 3.7 + rolls(plateAt(row, i, 1), 1)[0] * 1.7);
      const total = widths.reduce((sum, w) => sum + w + 0.16, 0);
      const start = -((((row * 0.382 + scene[2]) % 1) + 1) % 1) * total;
      for (let lap = Math.floor((-halfX - start) / total); start + lap * total < halfX; lap++) {
        let x = start + lap * total;
        widths.forEach((w, i) => {
          const left = x + 0.08;
          x += w + 0.16;
          if (left < halfX && x > -halfX) plate(row, i + lap * 4, left, row * pitch, w, rolls(plateAt(row, i + lap * 4, 0), 12));
        });
      }
    }
    ctx.restore();
  },
};
