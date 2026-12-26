import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'chartSize', label: 'Chart Size', min: 0.8, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'robots', label: 'Robots', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'organs', label: 'Organs', min: 3, max: 7, step: 1, defaultValue: 7 },
  granularityParam({ min: 0.8 }),
];
const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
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
  limb(color: string | CanvasGradient, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string | CanvasGradient, more: number) => {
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
    if (rim > 0) paint(typeof color === 'string' ? deep(look, color, 0.72) : look.ink, Math.max(rim, 1.2 / pixel) / 2);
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
  /** A robe is a skirt down to the ankles */
  legs: 'trousers' | 'shorts' | 'skirt' | 'robe' | 'bare';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
  /** An animal in clothes */
  beast?: Coat;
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
  /** Too small to show cuffs, soles and rims inside the figure */
  const tiny = pixel < 34;

  const arm = (i: 0 | 1) => {
    const side = i ? 1 : -1;
    const start = at(0.16, front ? side * 0.074 * build : side * way * 0.026);
    const joint = elbow(start, hands[i], 0.168, 0.162, arms[i]);
    const tone = i || front ? top : deep(look, top, 0.16);
    if (!tiny || sleeve <= 0.6) pen.limb(skin, [start, joint, hands[i]], [0.036 * thin, 0.03 * thin, 0.022 * thin]);
    if (sleeve > 0) pen.limb(tone, sleeve > 0.6 ? [start, joint, between(joint, hands[i], sleeve * 0.82)] : [start, between(start, joint, sleeve * 1.7)], [0.046 * thin, 0.038 * thin, 0.034 * thin]);
    pen.ball(skin, hands[i][0], hands[i][1], 0.034, 0.034, 0, tiny ? 0 : undefined);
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
    if (tiny) {
      pen.disc(shoe, ankle[0] + (front ? 0 : way * 0.02), ankle[1] - 0.012, 0.05, 0.03);
      return;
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
  if (wear.legs === 'skirt' || wear.legs === 'robe') {
    const robe = wear.legs === 'robe';
    // The hem swings with the knees
    const knees = ([0, 1] as const).map((i) => elbow(hip, feet[i], 0.228, 0.222, legs[i]));
    const [a, b] = knees[0][0] < knees[1][0] ? [knees[0], knees[1]] : [knees[1], knees[0]];
    const drop = robe ? Math.max(feet[0][1], feet[1][1]) - 0.02 : Math.max(a[1], b[1], hip[1] + 0.1) + 0.02;
    const [f0, f1] = robe ? [Math.min(feet[0][0], feet[1][0]) - 0.05, Math.max(feet[0][0], feet[1][0]) + 0.05] : [0, 0];
    const [x0, x1] = [Math.min(a[0] - 0.05, hip[0] - 0.13 * build, hip[0] + f0), Math.max(b[0] + 0.05, hip[0] + 0.13 * build, hip[0] + f1)];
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
  pen.limb(skin, [at(0.08, 0), at(-0.16, 0)], [0.038, 0.036]);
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
  const size = wear.beast ? 0.145 : wear.child ? 0.15 : 0.128;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    if (wear.beast) beastHead(head, wear.beast, face, mood);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Stances ─────────

const STANCES = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.48], [0.23, -1.04]], feet: [[-0.08, 0], [0.08, 0]], face: 0, mood: 'laugh' },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.23, -1.04], [0.23, -1.04]], feet: [[-0.1, 0], [0.1, 0]], face: 0, mood: 'laugh' },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.12, -0.48], [0.3, -0.9]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  walk: { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[-0.13, -0.5], [0.2, -0.54]], feet: [[-0.17, -0.03], [0.14, 0]] },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  carry: { hip: [0, -0.45], neck: [0.02, -0.77], hands: [[0.06, -1.09], [-0.1, -1.09]], feet: [[-0.15, -0.02], [0.13, 0]], arms: [1, -1], mood: 'puff' },
  push: { hip: [-0.16, -0.42], neck: [0.06, -0.68], hands: [[0.34, -0.72], [0.34, -0.6]], feet: [[-0.42, 0], [-0.08, 0]], mood: 'puff' },
  pull: { hip: [-0.1, -0.42], neck: [-0.22, -0.72], hands: [[0.16, -0.62], [0.1, -0.58]], feet: [[0.18, 0], [0.04, 0]], mood: 'puff' },
  hold: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.22, -0.62], [0.24, -0.58]], feet: [[-0.07, 0], [0.08, 0]] },
  look: { hip: [-0.02, -0.46], neck: [0.02, -0.78], hands: [[0.2, -0.92], [0.24, -0.88]], feet: [[-0.09, 0], [0.09, 0]], arms: [1, 1] },
  sit: { hip: [0, -0.04], neck: [0, -0.36], hands: [[0.16, -0.14], [0.2, -0.1]], feet: [[0.24, 0.26], [0.2, 0.28]] },
  sitFront: { hip: [0, -0.04], neck: [0, -0.36], hands: [[-0.15, -0.12], [0.15, -0.12]], feet: [[-0.09, 0.26], [0.09, 0.26]], face: 0 },
  floor: { hip: [0, -0.06], neck: [-0.03, -0.38], hands: [[0.16, -0.18], [0.2, -0.14]], feet: [[0.34, -0.03], [0.3, 0]], legs: [-1, -1] },
  bend: { hip: [-0.06, -0.44], neck: [0.18, -0.62], hands: [[0.3, -0.34], [0.34, -0.3]], feet: [[-0.09, 0], [0.09, 0]] },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.22, -0.98], [0.24, -0.76]], feet: [[0.05, -0.12], [-0.02, 0]] },
  row: { hip: [0, -0.04], neck: [-0.08, -0.35], hands: [[0.2, -0.28], [0.22, -0.24]], feet: [[0.3, 0.06], [0.28, 0.08]], legs: [-1, -1] },
} satisfies Record<string, Pose>;
type Stance = keyof typeof STANCES;

/** A stance with a few parts changed */
const posed = (stance: Stance, change: Partial<Pose> = {}): Pose => ({ ...STANCES[stance], ...change });

// ── Animals ─────────

type Species = 'bear' | 'fox' | 'cat' | 'rabbit' | 'mouse' | 'pig' | 'lion' | 'goat' | 'sheep' | 'cow' | 'dog' | 'monkey' | 'elephant' | 'frog' | 'badger' | 'penguin' | 'owl' | 'duck' | 'croc' | 'camel' | 'horse' | 'hen' | 'mongoose' | 'mole' | 'beaver' | 'walrus';

interface Coat {
  species: Species;
  base: string;
  /** Muzzle and belly */
  soft: string;
  /** Mane, horns, stripes */
  mark: string;
  /** Beak, nose, inside of the ears */
  pink: string;
}

const EARS: Partial<Record<Species, 'round' | 'big' | 'point' | 'long' | 'flop' | 'side'>> = {
  bear: 'round', beaver: 'round', monkey: 'round', badger: 'round', lion: 'round', mongoose: 'round', mouse: 'big', fox: 'point', cat: 'point', pig: 'point', horse: 'point',
  rabbit: 'long', dog: 'flop', goat: 'side', sheep: 'side', cow: 'side', camel: 'side',
};

function beastEars(pen: Pen, { species, base, pink }: Coat, lean: number) {
  const { look } = pen;
  const kind = EARS[species];
  if (species === 'elephant') for (const s of [-1, 1]) pen.blob(deep(look, base, 0.1), [[s * 0.6 + lean, -0.75], [s * 1.35 + lean, -1.05], [s * 1.85 + lean, -0.3], [s * 1.5 + lean, 0.6], [s * 0.8 + lean, 0.5]]);
  if (!kind) return;
  for (const s of [-1, 1]) {
    if (kind === 'round') {
      pen.ball(base, s * 0.72 + lean, -0.68, 0.36);
      pen.disc(pink, s * 0.72 + lean, -0.66, 0.19);
    } else if (kind === 'big') {
      pen.ball(base, s * 0.9 + lean, -0.74, 0.6);
      pen.disc(pink, s * 0.9 + lean, -0.72, 0.38);
    } else if (kind === 'point') {
      const h = species === 'pig' ? 1.1 : 1.38;
      pen.form(base, (c) => {
        c.moveTo(s * 0.98 + lean, -0.1);
        c.quadraticCurveTo(s * 1.12 + lean, -0.8, s * 0.9 + lean, -h);
        c.quadraticCurveTo(s * 0.44 + lean, -1.08, s * 0.14 + lean, -0.74);
        c.closePath();
      });
      pen.facet(pink, [s * 0.8 + lean, -0.6], [s * 0.82 + lean, -h * 0.82], [s * 0.42 + lean, -0.84]);
    } else if (kind === 'long') {
      const tip = s > 0 ? -1.75 : -2.05;
      pen.limb(base, [[s * 0.34 + lean, -0.6], [s * 0.42 + lean, -1.3], [s * 0.56 + lean + (s > 0 ? 0.3 : 0), tip]], [0.24, 0.3, 0.14]);
      pen.limb(pink, [[s * 0.36 + lean, -0.8], [s * 0.43 + lean, -1.3], [s * 0.52 + lean + (s > 0 ? 0.2 : 0), tip + 0.2]], [0.1, 0.14, 0.05], 0);
    } else if (kind === 'side') pen.limb(base, [[s * 0.75 + lean, -0.34], [s * 1.2 + lean, -0.38], [s * 1.52 + lean, -0.16]], [0.17, 0.22, 0.05]);
  }
}

/** Head of an animal with a radius of one. Looks to the left (-1), to us (0) or to the right (1). */
function beastHead(pen: Pen, coat: Coat, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => beastHead(other, coat, 1, mood), 0, true);
    return;
  }
  const { look } = pen;
  const { species, base, soft, mark, pink } = coat;
  const front = face === 0;
  const lean = front ? 0 : -0.16;
  const cx = front ? 0 : 0.34;
  const feature = distinct(base, [look.ink, look.pale], 95);
  const nose = distinct(soft, [look.ink, look.pale], 95);
  if (species === 'lion') {
    for (let i = 0; i < 13; i++) pen.ball(mark, ...polar(1.12, (i / 13) * TAU, lean, 0), 0.42);
    pen.disc(mark, lean, 0, 1.2);
  }
  if (species === 'sheep') for (let i = 0; i < 9; i++) pen.ball(mark, ...polar(0.86, Math.PI * (0.8 + i * 0.175), lean, -0.1), 0.42);
  beastEars(pen, coat, lean);
  if (species === 'goat') for (const s of [-1, 1]) pen.limb(mark, [[s * 0.3 + lean, -0.7], [s * 0.42 + lean - 0.1, -1.35], [s * 0.78 + lean - 0.3, -1.8]], [0.19, 0.15, 0.04]);
  if (species === 'cow') for (const s of [-1, 1]) pen.limb(mark, [[s * 0.5 + lean, -0.72], [s * 0.96 + lean, -0.92], [s * 1.02 + lean, -1.34]], [0.15, 0.13, 0.04]);
  if (species === 'hen') for (const [x, r] of [[-0.3, 0.24], [0.02, 0.32], [0.34, 0.24]]) pen.ball(pink, x, -1, r);
  const long = species === 'horse' || species === 'camel' || species === 'goat' || species === 'cow';
  if (species === 'croc' && !front) pen.blob(base, [[-0.8, -0.3], [-0.3, -0.8], [0.4, -0.6], [1.2, -0.12], [2.1, -0.1], [2.25, 0.25], [1.9, 0.5], [0.6, 0.62], [-0.5, 0.6]]);
  else if (species === 'frog') {
    for (const s of [-1, 1]) pen.ball(base, s * 0.55 + (front ? 0 : 0.1), -0.68, 0.38);
    pen.ball(base, 0, 0.08, 1.12, 0.78);
  } else if (species === 'fox' || species === 'mongoose') pen.blob(base, front ? [[0, -0.86], [0.7, -0.66], [1.02, 0], [0.5, 0.62], [0, 0.98], [-0.5, 0.62], [-1.02, 0], [-0.7, -0.66]] : [[-0.1, -0.86], [0.55, -0.62], [0.8, -0.05], [1.5, 0.42], [0.9, 0.74], [0, 0.84], [-0.86, 0.5], [-1, -0.2], [-0.7, -0.68]]);
  else pen.ball(base, 0, 0, long ? 0.84 : 0.98, long ? 0.88 : 0.93);
  if (species === 'sheep' || species === 'camel') for (const [x, r] of [[-0.42, 0.34], [0, 0.42], [0.4, 0.32]]) pen.ball(mark, x + lean, -0.84, r);
  if (species === 'horse') pen.limb(mark, [[-0.1 + lean, -1.05], [0.05 + lean, -0.6], [0.2 + lean, -0.25]], [0.3, 0.26, 0.05]);
  // Marks and muzzle
  const face2 = (x: number) => (front ? x : 0.34 + x * 0.72);
  if (species === 'badger') {
    pen.clip((c) => c.ellipse(0, 0, 0.98, 0.93, 0, 0, TAU), () => {
      pen.flat(soft, cx - 1.2, -1, 2.4, 2);
      for (const s of [-1, 1]) pen.limb(mark, [[cx + s * 0.62, -1], [cx + s * 0.42, -0.1], [cx + s * 0.3, 0.6]], [0.24, 0.26, 0.1], 0);
    });
  }
  if (species === 'fox' || species === 'mongoose') {
    const trace = (c: Ctx) => traceSmooth(c, front ? [[-1.02, 0.05], [-0.42, 0.08], [0, 0.42], [0.42, 0.08], [1.02, 0.05], [0.5, 0.64], [0, 0.98], [-0.5, 0.64]] : [[-0.9, 0.36], [-0.2, 0.12], [0.6, 0.38], [1.5, 0.44], [0.9, 0.74], [0, 0.84]]);
    pen.form(soft, trace, 0);
    pen.ball(nose, front ? 0 : 1.46, front ? 0.72 : 0.38, 0.17, 0.14, 0, 0);
  } else if (species === 'monkey') {
    for (const s of [-1, 1]) pen.disc(soft, face2(s * 0.34), -0.08, 0.42, 0.44);
    pen.disc(soft, cx, 0.4, 0.62, 0.42);
    for (const s of [-1, 1]) pen.disc(nose, cx + s * 0.09, 0.2, 0.05);
  } else if (species === 'penguin' || species === 'owl' || species === 'duck' || species === 'hen') {
    if (species === 'penguin' || species === 'owl') for (const s of [-1, 1]) pen.disc(soft, face2(s * 0.38), 0, species === 'owl' ? 0.5 : 0.42, species === 'owl' ? 0.5 : 0.56);
    if (species === 'owl') for (const s of [-1, 1]) pen.poly(base, [[s * 0.4 + lean, -0.76], [s * 0.92 + lean, -1.3], [s * 0.92 + lean, -0.4]]);
    const beak = species === 'hen' ? mark : pink;
    if (front) pen.form(beak, (c) => c.ellipse(0, 0.36, species === 'duck' ? 0.52 : 0.24, 0.24, 0, 0, TAU));
    else if (species === 'duck') pen.blob(beak, [[0.7, 0.05], [1.2, 0.22], [1.7, 0.2], [1.66, 0.46], [0.8, 0.56]]);
    else pen.poly(beak, [[0.78, 0.02], [1.5, 0.32], [0.72, 0.5]]);
    if (species === 'hen') pen.ball(pink, front ? 0 : 0.8, 0.82, 0.17, 0.26);
  } else if (species === 'pig') {
    pen.ball(pink, front ? 0 : 0.78, 0.26, front ? 0.42 : 0.34, 0.33);
    for (const s of [-1, 1]) pen.disc(deep(look, pink, 0.55), (front ? 0 : 0.84) + s * 0.13, 0.26, 0.07, 0.11);
  } else if (species === 'elephant') {
    pen.limb(base, front ? [[0, 0.1], [0.04, 0.8], [0.34, 1.3], [0.72, 1.16]] : [[0.62, 0.1], [1.08, 0.7], [1.2, 1.3], [1.62, 1.42]], [0.36, 0.28, 0.2, 0.15]);
    for (let i = 0; i < 3; i++) pen.line(deep(look, base, 0.35), 0.05, front ? [-0.2, 0.5 + i * 0.2] : [0.72 + i * 0.12, 0.6 + i * 0.22], front ? [0.18, 0.5 + i * 0.2] : [1.08 + i * 0.08, 0.5 + i * 0.22]);
  } else if (species === 'croc') {
    if (front) pen.ball(light(look, base, 0.2), 0, 0.45, 0.76, 0.42);
    const [from, to, y] = front ? [-0.6, 0.6, 0.52] : [0.5, 2, 0.3];
    for (let i = 0; i < 6; i++) pen.facet(look.pale, [mix(from, to, i / 6), y], [mix(from, to, (i + 1) / 6), y], [mix(from, to, (i + 0.5) / 6), y + 0.2]);
    pen.line(feature, 0.07, [from, y], [to, y]);
  } else if (species !== 'frog' && species !== 'badger') {
    const [mx, my, rx, ry] = long ? [front ? 0 : 0.62, 0.48, 0.62, 0.46] : species === 'mouse' || species === 'mole' ? [front ? 0 : 0.72, 0.32, 0.36, 0.26] : [front ? 0 : 0.58, 0.34, 0.5, 0.38];
    pen.ball(soft, mx, my, rx, ry, 0, front ? 0 : undefined);
    if (long) for (const s of [-1, 1]) pen.disc(nose, mx + (front ? 0 : 0.2) + s * 0.2, my - 0.1, 0.07, 0.09);
    else pen.disc(species === 'mouse' || species === 'mole' || species === 'rabbit' ? pink : nose, mx + (front ? 0 : rx * 0.66), my - ry * 0.55, 0.19, 0.14);
  } else if (species === 'badger') pen.disc(nose, front ? 0 : 0.72, 0.42, 0.2, 0.15);
  if (species === 'dog') for (const s of [-1, 1]) pen.blob(mark, [[s * 0.5 + lean, -0.86], [s * 1.02 + lean, -0.72], [s * 1.3 + lean, 0], [s * 1.16 + lean, 0.56], [s * 0.86 + lean, 0.3], [s * 0.78 + lean, -0.36]]);
  // Eyes
  const eyeY = species === 'frog' ? -0.72 : -0.12;
  for (const s of [-1, 1]) {
    const x = species === 'frog' ? s * 0.55 + (front ? 0 : 0.1) : species === 'croc' && !front ? 0.02 + s * 0.24 : face2(s * 0.38);
    const y = species === 'croc' && !front ? -0.44 : eyeY;
    const dark = species === 'badger' ? distinct(mark, [look.pale, look.ink], 95) : species === 'penguin' || species === 'owl' || species === 'monkey' ? nose : feature;
    if (species === 'frog') pen.disc(look.pale, x, y, 0.26);
    const tone = species === 'frog' ? distinct(look.pale, [look.ink, base], 95) : dark;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(tone, 0.1, x, mood === 'sleep' ? y - 0.05 : y + 0.08, 0.15, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(tone, x, y, 0.11, 0.14);
  }
  // Mouth
  const lip = species === 'frog' ? feature : nose;
  if (['penguin', 'owl', 'duck', 'hen', 'croc', 'elephant', 'pig'].includes(species)) return;
  const [ux, uy] = species === 'frog' ? [front ? 0 : 0.2, 0.2] : front ? [0, long ? 0.6 : species === 'fox' || species === 'mongoose' ? 0.5 : 0.42] : [long ? 0.7 : species === 'fox' || species === 'mongoose' ? 1 : 0.66, long ? 0.66 : species === 'fox' || species === 'mongoose' ? 0.52 : 0.44];
  if (mood === 'laugh' || mood === 'open') pen.form(lip, (c) => c.ellipse(ux, uy + 0.12, 0.17, mood === 'open' ? 0.14 : 0.18, 0, 0, TAU), 0);
  else pen.arc(lip, 0.075, ux, uy - 0.02, species === 'frog' ? 0.6 : 0.2, 0.15 * Math.PI, 0.85 * Math.PI);
}

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}/** How bright a colour is between ink (0) and pale (1) */
const levelOf = ({ ink, pale }: Look, color: string) => Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / Math.max(0.05, Math.log(lightness(pale) / lightness(ink)))));

/** At least five clear colours for cloth, all easy to tell from what lies behind */
function clothsOf(look: Look, behind: string): string[] {
  const { brights, single, pale, ink } = look;
  const base = single ? [0.5, 0.78, 0.3, 0.64, 0.9].map((level) => toned(look, brights[0], level)) : brights.length < 5 ? Array.from({ length: 6 }, (_, i) => toned(look, brights[i % brights.length], [0.56, 0.74, 0.42][Math.floor(i / brights.length) % 3])) : brights;
  return base.map((color) => {
    const own = toned(look, color, Math.max(0.42, Math.min(0.84, levelOf(look, color))));
    return distinct(behind, [own, light(look, own, 0.4), deep(look, own, 0.4), pale, ink], 60);
  });
}

/** The numbers 0 to `count` in a mixed order, so that neighbours in a row never repeat */
function deckOf(rand: Rand, count: number): number[] {
  const own = rolls(rand, count);
  return Array.from({ length: count }, (_, i) => i).sort((a, b) => own[a] - own[b]);
}
const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];

/** Like `near`, but clear instead of milky: the hue keeps its strength when it gets lighter */
function vivid(look: Look, hue: number, level: number, most = 54): string {
  if (look.single) return toned(look, look.brights[0], level);
  const { h, s } = rgbToHsl(...hexToRgb(nearestHue(look.brights, hue)));
  return rgbToHex(...hslToRgb(h, Math.min(s, most), 8 + level * 86));
}

interface Room {
  look: Look;
  tone: (hue: number, level: number) => string;
  cloths: readonly string[];
  white: string;
  board: string;
  steel: string;
  /** How many kinds of organs are in a body */
  organs: number;
}

// ── Organs as machines, about one unit to each side ─────────

function cog(pen: Pen, color: string, x: number, y: number, r: number, turn = 0) {
  pen.form(color, (c) => {
    for (let i = 0; i < 32; i++) c.lineTo(...polar(i % 4 < 2 ? r : r * 0.76, turn + (i / 32) * TAU, x, y));
    c.closePath();
  });
  pen.disc(deep(pen.look, color, 0.5), x, y, r * 0.3);
}

/** A pipe with a light line along it */
function pipe(pen: Pen, color: string, width: number, points: readonly Dot[]) {
  pen.curve(deep(pen.look, color, 0.72), width + pen.rim * 1.6, points);
  pen.curve(color, width, points);
  pen.curve(light(pen.look, color, 0.45), width * 0.24, points.map(([x, y]): Dot => [x - width * 0.14, y - width * 0.16]));
}

function bolt(pen: Pen, x: number, y: number, r: number) {
  pen.ball(light(pen.look, pen.look.ink, 0.62), x, y, r);
}

type Organ = (pen: Pen, room: Room) => void;
const ORGANS = {
  heart: (pen, { tone, white, steel, look }) => { // A pump
    const red = tone(4, 0.48);
    pipe(pen, tone(212, 0.5), 0.3, [[-0.42, -0.3], [-0.5, -0.9], [-0.9, -1.02]]);
    pipe(pen, red, 0.32, [[0.16, -0.3], [0.2, -0.98], [0.62, -1.16]]);
    pen.form(red, (c) => {
      c.moveTo(0.06, 1.1);
      c.bezierCurveTo(-1.6, 0.1, -1.05, -1.05, -0.1, -0.5);
      c.bezierCurveTo(0.9, -1.1, 1.6, 0, 0.06, 1.1);
    });
    pen.line(steel, 0.17, [0.72, -0.16], [1.2, -0.66]);
    pen.ball(tone(46, 0.72), 1.22, -0.68, 0.16);
    pen.ball(white, -0.08, 0.08, 0.42);
    for (let i = 0; i < 5; i++) pen.line(look.ink, 0.05, polar(0.29, Math.PI + i * 0.785, -0.08, 0.1), polar(0.36, Math.PI + i * 0.785, -0.08, 0.1));
    pen.line(tone(4, 0.4), 0.08, [-0.08, 0.12], [0.12, -0.12]);
    pen.disc(look.ink, -0.08, 0.12, 0.07);
    for (const [x, y] of [[-0.74, 0.02], [0.62, 0.2], [0.05, 0.76]]) bolt(pen, x, y, 0.08);
  },
  lungs: (pen, { tone, steel, look }) => { // Bellows
    pipe(pen, steel, 0.24, [[0, -1.15], [0, -0.55]]);
    for (const s of [-1, 1]) {
      pipe(pen, steel, 0.18, [[0, -0.6], [s * 0.3, -0.42], [s * 0.5, -0.3]]);
      const color = tone(345, 0.66);
      for (let i = 0; i < 6; i++) {
        const [y, w] = [-0.5 + i * 0.25, 0.3 + Math.min(i, 4) * 0.055 + (i > 4 ? -0.04 : 0)];
        pen.poly(i % 2 ? deep(look, color, 0.22) : color, [[s * 0.18, y], [s * (0.2 + w * 1.5), y + 0.05], [s * (0.3 + w * 1.5), y + 0.14], [s * (0.22 + w * 1.5), y + 0.25], [s * 0.18, y + 0.25], [s * 0.12, y + 0.12]]);
      }
      pen.box(tone(28, 0.5), s > 0 ? 0.14 : -0.92, 0.98, 0.78, 0.12, 0.04);
    }
  },
  stomach: (pen, { tone, look, white }) => { // A pot over a fire
    const color = tone(24, 0.62);
    pipe(pen, color, 0.26, [[-0.3, -1.2], [-0.24, -0.7]]);
    pen.blob(color, [[-0.5, -0.72], [0, -0.7], [0.5, -0.5], [0.92, 0.1], [0.62, 0.72], [-0.1, 0.92], [-0.8, 0.66], [-0.66, 0.1]]);
    pen.blob(deep(look, color, 0.62), [[-0.34, -0.4], [0.2, -0.38], [0.66, 0.1], [0.44, 0.56], [-0.1, 0.72], [-0.6, 0.52], [-0.46, 0.06]], 0);
    for (const [x, h] of [[-0.24, 0.3], [0, 0.42], [0.24, 0.3]]) pen.form(tone(40, 0.74), (c) => {
      c.moveTo(x - 0.13, 0.64);
      c.quadraticCurveTo(x - 0.12, 0.64 - h * 0.5, x, 0.64 - h);
      c.quadraticCurveTo(x + 0.14, 0.64 - h * 0.5, x + 0.13, 0.64);
    }, 0);
    pen.box(light(look, look.ink, 0.6), -0.32, -0.08, 0.62, 0.36, [0.03, 0.03, 0.14, 0.14]);
    for (const [x, y] of [[-0.16, -0.2], [0.05, -0.28], [0.18, -0.16]]) pen.disc(white, x, y, 0.07);
  },
  gut: (pen, { tone, steel }) => { // Pipes with a valve
    pipe(pen, tone(345, 0.72), 0.27, [[-0.6, -0.86], [0.66, -0.86], [0.84, -0.6], [0.6, -0.4], [-0.6, -0.42], [-0.84, -0.16], [-0.58, 0.04], [0.6, 0.02], [0.84, 0.26], [0.56, 0.46], [-0.4, 0.46], [-0.54, 0.7], [-0.1, 0.92]]);
    for (const [x, y] of [[0, -0.86], [0.1, 0.02]]) {
      pen.box(steel, x - 0.09, y - 0.2, 0.18, 0.4, 0.04);
      cog(pen, tone(46, 0.72), x, y - 0.3, 0.19);
    }
  },
  brain: (pen, { tone, look }) => { // Wheels turn in it
    const color = tone(345, 0.72);
    pen.blob(color, [[-0.98, 0.16], [-0.9, -0.46], [-0.4, -0.84], [0.1, -0.76], [0.56, -0.86], [0.98, -0.4], [0.96, 0.2], [0.54, 0.56], [0, 0.46], [-0.6, 0.56]]);
    for (const s of [-1, 1]) pen.curve(deep(look, color, 0.32), 0.09, [[s * 0.76, -0.4], [s * 0.6, -0.14], [s * 0.82, 0.14]]);
    cog(pen, tone(46, 0.72), -0.26, -0.2, 0.36);
    cog(pen, tone(200, 0.52), 0.32, 0.08, 0.28, 0.1);
  },
  filters: (pen, { tone, steel }) => { // Two taps
    for (const s of [-1, 1]) {
      const color = tone(12, 0.42);
      pen.blob(color, [[s * 0.36, -0.44], [s * 0.72, -0.62], [s * 1, -0.1], [s * 0.72, 0.42], [s * 0.4, 0.26], [s * 0.54, -0.08]]);
      pipe(pen, steel, 0.12, [[s * 0.44, 0.1], [s * 0.24, 0.24], [s * 0.22, 0.6]]);
      pen.blob(tone(205, 0.56), [[s * 0.22, 0.68], [s * 0.32, 0.9], [s * 0.22, 1], [s * 0.12, 0.9]]);
    }
  },
  appendix: (pen, { tone }) => { // Nobody believes in it
    pipe(pen, tone(110, 0.58), 0.42, [[0.4, -0.7], [-0.2, -0.2], [-0.1, 0.4], [0.36, 0.72]]);
  },
} satisfies Record<string, Organ>;

/** Where they are in a body that is one unit to each side */
const INSIDE: readonly [keyof typeof ORGANS, number, number, number][] = [
  ['heart', 0.12, -0.34, 0.27],
  ['gut', 0, 0.62, 0.36],
  ['stomach', 0.16, 0.12, 0.27],
  ['lungs', 0, -0.4, 0.4],
  ['filters', 0, 0.17, 0.38],
  ['appendix', -0.32, 0.85, 0.12],
];
const PAINT = ['lungs', 'filters', 'gut', 'stomach', 'heart', 'appendix'];

function insides(pen: Pen, room: Room) {
  for (const name of PAINT) {
    const [organ, x, y, s] = INSIDE[INSIDE.findIndex(([own]) => own === name)];
    if (INSIDE.findIndex(([own]) => own === name) < room.organs - 1) pen.at(x, y, s, (p) => ORGANS[organ](p, room), 0, false, 0.06);
  }
}

// ── Robots, one unit tall, standing on y = 0 ─────────

type Act = 'raise' | 'write' | 'clap' | 'look' | 'doubt' | 'show' | 'tool' | 'switch';

interface Frame {
  /** Middle of the eyes, their size, and the shoulders */
  eyes: Dot;
  gap: number;
  eye: number;
  arm: Dot;
  draw: (pen: Pen, color: string, second: string, room: Room) => void;
}

const legs = (pen: Pen, color: string, x: number, from: number) => {
  for (const s of [-1, 1]) {
    pen.limb(color, [[s * x, from], [s * x, -0.06]], [0.03, 0.03]);
    pen.box(color, s * x - 0.07 + s * 0.02, -0.08, 0.14, 0.08, [0.05, 0.05, 0.01, 0.01]);
  }
};
const aerial = (pen: Pen, room: Room, x: number, y: number, hue: number) => {
  pen.line(pen.look.ink, 0.024, [x, y], [x, y - 0.1]);
  pen.ball(room.tone(hue, 0.6), x, y - 0.12, 0.035);
};

const FRAMES: readonly Frame[] = [
  { // Boxes
    eyes: [0, -0.77], gap: 0.09, eye: 0.062, arm: [0.21, -0.5],
    draw: (pen, color, second, room) => {
      legs(pen, room.steel, 0.1, -0.25);
      aerial(pen, room, 0, -0.93, 4);
      pen.box(room.steel, -0.05, -0.62, 0.1, 0.1);
      pen.box(color, -0.2, -0.57, 0.4, 0.36, 0.04);
      pen.box(second, -0.19, -0.93, 0.38, 0.32, 0.05);
      for (const s of [-1, 1]) pen.box(room.steel, s * 0.215 - 0.025, -0.82, 0.05, 0.11, 0.01);
      pen.box(room.white, -0.12, -0.49, 0.24, 0.12, 0.02);
      for (const [i, x] of [-0.06, 0.01, 0.07].entries()) pen.disc(room.tone([4, 46, 130][i], 0.58), x, -0.43, 0.022);
    },
  },
  { // A ball on one wheel
    eyes: [0, -0.72], gap: 0.085, eye: 0.066, arm: [0.24, -0.44],
    draw: (pen, color, second, room) => {
      pen.ball(pen.look.ink, 0, -0.1, 0.1);
      pen.disc(room.steel, 0, -0.1, 0.05);
      pen.form(second, (c) => {
        c.moveTo(-0.21, -0.62);
        c.bezierCurveTo(-0.22, -1.02, 0.22, -1.02, 0.21, -0.62);
        c.closePath();
      });
      pen.ball(color, 0, -0.4, 0.26, 0.24);
      pen.limb(room.steel, [[-0.2, -0.61], [0.2, -0.61]], [0.03, 0.03]);
      pen.arc(light(pen.look, color, 0.5), 0.026, 0, -0.4, 0.17, 0.3, 2.84);
    },
  },
  { // One large eye on tracks
    eyes: [0, -0.8], gap: 0, eye: 0.11, arm: [0.17, -0.5],
    draw: (pen, color, second, room) => {
      pen.box(pen.look.ink, -0.25, -0.15, 0.5, 0.15, 0.075);
      for (const x of [-0.16, 0, 0.16]) pen.disc(room.steel, x, -0.075, 0.045);
      pen.box(color, -0.16, -0.62, 0.32, 0.48, 0.03);
      for (let i = 0; i < 3; i++) pen.line(second, 0.032, [-0.12, -0.3 - i * 0.1], [0.12, -0.3 - i * 0.1]);
      pen.ball(second, 0, -0.8, 0.2);
    },
  },
  { // A cone with ears
    eyes: [0, -0.75], gap: 0.12, eye: 0.06, arm: [0.13, -0.5],
    draw: (pen, color, second, room) => {
      pen.poly(color, [[-0.1, -0.62], [0.1, -0.62], [0.27, -0.06], [-0.27, -0.06]]);
      pen.limb(second, [[-0.26, -0.04], [0.26, -0.04]], [0.04, 0.04]);
      pen.limb(second, [[-0.17, -0.3], [0.17, -0.3]], [0.026, 0.026]);
      for (const s of [-1, 1]) {
        pen.line(pen.look.ink, 0.024, [s * 0.2, -0.86], [s * 0.3, -0.98]);
        pen.ball(room.tone(46, 0.72), s * 0.31, -0.99, 0.04);
      }
      pen.box(second, -0.26, -0.88, 0.52, 0.27, 0.13);
    },
  },
  { // Barrel with a spout for a nose
    eyes: [0, -0.68], gap: 0.09, eye: 0.06, arm: [0.24, -0.42],
    draw: (pen, color, second, room) => {
      legs(pen, room.steel, 0.12, -0.18);
      pen.poly(second, [[-0.14, -0.84], [0.14, -0.84], [0.05, -0.98], [-0.05, -0.98]]);
      pen.blob(color, [[-0.2, -0.84], [0.2, -0.84], [0.27, -0.5], [0.2, -0.14], [-0.2, -0.14], [-0.27, -0.5]]);
      for (const y of [-0.26, -0.5]) pen.limb(second, [[-0.24, y], [0.24, y]], [0.022, 0.022]);
      pen.limb(second, [[0, -0.58], [0.05, -0.54]], [0.045, 0.035]);
    },
  },
  { // A screen on a spring
    eyes: [0, -0.8], gap: 0.1, eye: 0.056, arm: [0.17, -0.42],
    draw: (pen, color, second, room) => {
      legs(pen, room.steel, 0.09, -0.2);
      pen.curve(room.steel, 0.028, Array.from({ length: 9 }, (_, i): Dot => [(i % 2 ? 1 : -1) * 0.06, -0.46 - i * 0.022]));
      pen.box(color, -0.17, -0.48, 0.34, 0.32, 0.12);
      pen.disc(second, 0, -0.32, 0.075);
      for (const s of [-1, 1]) pen.line(pen.look.ink, 0.022, [0, -0.96], [s * 0.1, -1.07]);
      pen.box(color, -0.25, -0.97, 0.5, 0.35, 0.05);
      pen.box(second, -0.2, -0.93, 0.4, 0.27, 0.05);
    },
  },
  { // An egg with a visor
    eyes: [0, -0.68], gap: 0.08, eye: 0.055, arm: [0.25, -0.42],
    draw: (pen, color, second, room) => {
      pen.limb(room.steel, [[-0.12, -0.03], [0.12, -0.03]], [0.035, 0.035]);
      pen.blob(color, [[0, -0.96], [0.2, -0.78], [0.27, -0.42], [0.16, -0.1], [-0.16, -0.1], [-0.27, -0.42], [-0.2, -0.78]]);
      pen.box(room.white, -0.18, -0.77, 0.36, 0.18, 0.09);
      pen.disc(second, 0, -0.34, 0.09);
      aerial(pen, room, 0, -0.95, 130);
    },
  },
  { // A lamp that bends its neck
    eyes: [0.02, -0.76], gap: 0.085, eye: 0.06, arm: [0.2, -0.32],
    draw: (pen, color, second, room) => {
      pen.limb(room.steel, [[-0.08, -0.36], [-0.16, -0.6], [0, -0.84]], [0.03, 0.03, 0.03]);
      for (const x of [-0.13, 0.13]) {
        pen.ball(pen.look.ink, x, -0.07, 0.07);
        pen.disc(room.steel, x, -0.07, 0.03);
      }
      pen.box(color, -0.21, -0.4, 0.42, 0.28, 0.05);
      pen.disc(second, 0.08, -0.26, 0.06);
      pen.poly(second, [[-0.1, -0.96], [0.12, -0.96], [0.25, -0.63], [-0.23, -0.63]]);
    },
  },
  { // Two drawers and a lid
    eyes: [0, -0.7], gap: 0.1, eye: 0.062, arm: [0.24, -0.42],
    draw: (pen, color, second, room) => {
      legs(pen, room.steel, 0.14, -0.14);
      pen.box(color, -0.23, -0.82, 0.46, 0.68, 0.02);
      for (const y of [-0.52, -0.32]) {
        pen.box(second, -0.18, y, 0.36, 0.15, 0.01);
        pen.disc(pen.look.ink, 0, y + 0.075, 0.022);
      }
      pen.poly(second, [[-0.27, -0.82], [0.27, -0.82], [0.2, -0.92], [-0.2, -0.92]]);
    },
  },
];

const HANDS: Record<Act, readonly [Dot, Dot]> = {
  raise: [[-0.3, -0.3], [0.32, -1.02]],
  write: [[-0.24, -0.4], [0.18, -0.4]],
  clap: [[-0.05, -0.48], [0.05, -0.48]],
  look: [[-0.3, -0.4], [0.24, -0.72]],
  doubt: [[-0.12, -0.56], [0.36, -0.44]],
  show: [[-0.3, -0.34], [0.42, -0.72]],
  tool: [[-0.32, -0.62], [0.32, -0.62]],
  switch: [[-0.1, -0.36], [0.34, -0.96]],
};

function robot(pen: Pen, room: Room, build: number, color: string, second: string, act: Act, way: number) {
  const { look, white, steel, tone } = room;
  const { eyes, gap, eye, arm, draw } = FRAMES[build];
  draw(pen, color, second, room);
  if (act === 'switch') {
    pen.box(white, -0.07, -0.44, 0.14, 0.2, 0.02);
    pen.box(tone(4, 0.5), -0.035, -0.41, 0.07, 0.07, 0.01);
  }
  // Eyes look at the charts
  const face = build === 6 ? white : second;
  for (const s of gap ? [-1, 1] : [0]) {
    pen.ball(white, eyes[0] + s * gap, eyes[1], eye, eye, 0, 0.014);
    pen.disc(look.ink, eyes[0] + s * gap + way * eye * 0.36, eyes[1] - eye * 0.36, eye * 0.48);
    if (act === 'doubt') pen.line(look.ink, 0.024, [eyes[0] + s * gap - eye, eyes[1] - eye * (s * way > 0 ? 1.7 : 1)], [eyes[0] + s * gap + eye, eyes[1] - eye * (s * way > 0 ? 1.3 : 1.2)]);
  }
  const mouth = eyes[1] + eye + 0.05;
  if (build !== 4 && build !== 2) {
    if (act === 'doubt') pen.line(distinct(face, [look.ink, look.pale]), 0.02, [-0.05, mouth], [0.05, mouth - way * 0.012]);
    else pen.arc(distinct(face, [look.ink, look.pale]), 0.02, eyes[0], mouth - 0.04, 0.05, 0.3, 2.84);
  }
  const hand = (x: number, y: number, turn: number) => pen.at(x, y, 1, (p) => {
    for (const s of [-1, 1]) p.arc(look.ink, 0.034, s * 0.012, -0.03, 0.036, s > 0 ? -0.7 : Math.PI - 0.9, s > 0 ? 0.9 : Math.PI + 0.7);
  }, turn);
  for (const [i, [hx, hy]] of HANDS[act].entries()) {
    const s = i ? 1 : -1;
    const from: Dot = [s * arm[0], arm[1]];
    const bend: Dot = [mix(from[0], hx, 0.5) + s * 0.1, mix(from[1], hy, 0.5) + 0.05];
    pen.curve(look.ink, 0.058, [from, bend, [hx, hy]]);
    pen.curve(steel, 0.034, [from, bend, [hx, hy]]);
    hand(hx, hy, hy < arm[1] ? 0 : s * 0.8);
    if (!i) continue;
    if (act === 'write') {
      pen.line(tone(46, 0.72), 0.034, [hx - 0.03, hy + 0.06], [hx + 0.07, hy - 0.12]);
    } else if (act === 'show') pen.line(tone(28, 0.42), 0.03, [hx - 0.04, hy + 0.06], [hx + 0.3, hy - 0.42]);
    else if (act === 'look') {
      pen.line(look.ink, 0.034, [hx, hy], [hx - 0.06, hy - 0.08]);
      pen.ball(withAlpha(white, 0.6), hx - 0.12, hy - 0.16, 0.11);
    } else if (act === 'tool') {
      pen.limb(steel, [[hx, hy + 0.06], [hx + 0.02, hy - 0.16]], [0.02, 0.02]);
      pen.arc(steel, 0.045, hx + 0.025, hy - 0.22, 0.05, -1, Math.PI + 1.2);
    }
  }
  if (act === 'clap') for (const s of [-1, 0, 1]) pen.line(look.ink, 0.02, polar(0.13, -Math.PI / 2 + s * 0.7, 0, -0.5), polar(0.19, -Math.PI / 2 + s * 0.7, 0, -0.5));
}

// ── Charts, two units high, with their foot on y = 0 ─────────

interface Chart {
  wide: number;
  /** No board behind it */
  free?: boolean;
  /** The one who explains stands beside it */
  guide?: Act;
  mood: readonly Act[];
  draw: (pen: Pen, room: Room, roll: readonly number[]) => void;
}

/** A line from a part to the margin, with a small colour field instead of a word */
function lead(pen: Pen, { look, tone }: Room, from: Dot, to: Dot, hue: number) {
  pen.line(look.ink, 0.014, from, to);
  pen.disc(look.ink, ...from, 0.024);
  pen.box(tone(hue, 0.6), to[0] - 0.05, to[1] - 0.04, 0.1, 0.08, 0.015, 0.012);
}

/** Head, shoulders and body down to the hip, the head's middle at y = -1.52 */
function bust(pen: Pen, room: Room, roll: number, shirt: string | null, mood: Mood) {
  const { look } = room;
  const skin = pick(look.skins, roll);
  for (const s of [-1, 1]) pen.limb(shirt ?? skin, [[s * 0.36, -1.04], [s * 0.54, -0.72], [s * 0.53, -0.3]], [0.12, 0.1, 0.085]);
  pen.blob(shirt ?? skin, [[-0.14, -1.16], [0.14, -1.16], [0.4, -1.08], [0.42, -0.7], [0.36, -0.36], [0.42, 0], [-0.42, 0], [-0.36, -0.36], [-0.42, -0.7], [-0.4, -1.08]]);
  pen.limb(skin, [[0, -1.08], [0, -1.32]], [0.1, 0.095]);
  pen.at(0, -1.46, 0.27, (h) => drawHead(h, { skin, hair: pick(look.hairs, roll * 7 % 1), style: [0, 7, 4, 3][Math.floor(roll * 13) % 4], hat: 'none', hatColor: look.ink }, 0, mood), 0, false, 0.07);
  return skin;
}

const CHARTS: readonly Chart[] = [
  { // All of it
    wide: 1.55, guide: 'show', mood: ['write', 'raise', 'look'],
    draw: (pen, room, roll) => {
      const { look, board } = room;
      bust(pen, room, roll[0], null, 'smile');
      if (room.organs > 6) {
        pen.ball(board, 0, -1.6, 0.21, 0.13);
        pen.at(0, -1.59, 0.15, (p) => ORGANS.brain(p, room), 0, false, 0.08);
      }
      pen.blob(light(look, board, 0.6), [[-0.26, -1.04], [0.26, -1.04], [0.35, -0.7], [0.31, -0.36], [0.33, -0.04], [-0.33, -0.04], [-0.31, -0.36], [-0.35, -0.7]]);
      pen.at(0, -0.58, 0.58, (p) => insides(p, room), 0, false, 0.05);
      lead(pen, room, [0.1, -0.78], [0.66, -1.24], 4);
      lead(pen, room, [-0.2, -0.76], [-0.66, -1.24], 345);
      lead(pen, room, [-0.12, -0.22], [-0.68, -0.12], 110);
    },
  },
  { // The heart is a pump, and it is applauded
    wide: 1.5, mood: ['clap', 'clap', 'raise', 'clap'],
    draw: (pen, room) => {
      pen.at(-0.04, -0.94, 0.58, (p) => ORGANS.heart(p, room), 0, false, 0.04);
      for (const s of [-1, 1]) for (const k of [0, 1]) pen.arc(pen.look.ink, 0.024, 0, -0.86, 0.66 + k * 0.08, s > 0 ? 0.1 : Math.PI - 0.5, s > 0 ? 0.5 : Math.PI - 0.1);
      pen.at(0.48, -0.32, 0.11, (p) => cog(p, room.tone(46, 0.72), 0, 0, 1), 0, false, 0.12);
    },
  },
  { // A head with rooms
    wide: 1.75, guide: 'show', mood: ['look', 'write', 'tool'],
    draw: (pen, room, roll) => {
      const { look, tone, white, steel } = room;
      const skin = pick(look.skins, roll[0]);
      const face: Dot[] = [[-0.5, -0.02], [-0.44, -0.44], [-0.62, -0.9], [-0.5, -1.4], [-0.08, -1.66], [0.36, -1.54], [0.56, -1.18], [0.56, -1], [0.72, -0.78], [0.56, -0.72], [0.6, -0.56], [0.52, -0.4], [0.24, -0.34], [0.2, -0.02]];
      pen.blob(skin, face);
      pen.clip((c) => traceSmooth(c, face), () => pen.blob(pick(look.hairs, roll[1]), [[-0.9, -0.5], [-0.8, -1.9], [0.6, -1.9], [0.62, -1.36], [0.2, -1.5], [-0.3, -1.42], [-0.44, -1.1], [-0.44, -0.6]], 0));
      const cell = (x: number, y: number, w: number, h: number, hue: number) => pen.box(light(look, tone(hue, 0.74), 0.45), x, y, w, h, 0.03);
      cell(-0.4, -1.4, 0.74, 0.44, 345);
      pen.at(-0.03, -1.17, 0.27, (p) => ORGANS.brain(p, room), 0, false, 0.05);
      cell(0.2, -0.93, 0.28, 0.2, 200); // The eye is a camera
      pen.box(look.ink, 0.23, -0.89, 0.13, 0.12, 0.01);
      pen.poly(steel, [[0.36, -0.85], [0.44, -0.9], [0.44, -0.76], [0.36, -0.81]]);
      cell(-0.4, -0.93, 0.56, 0.34, 46); // The ear listens to records
      pen.ball(look.ink, -0.24, -0.66, 0.12, 0.045);
      pen.limb(tone(28, 0.42), [[-0.24, -0.68], [-0.16, -0.76]], [0.018, 0.018]);
      pen.poly(tone(44, 0.68), [[-0.17, -0.72], [0.06, -0.9], [0.12, -0.68], [-0.14, -0.7]]);
      cell(0.02, -0.55, 0.42, 0.17, 205); // Tongue
      pen.limb(tone(4, 0.54), [[0.08, -0.43], [0.24, -0.47], [0.4, -0.43]], [0.04, 0.05, 0.03]);
      for (const x of [0.14, 0.24, 0.34]) pen.flat(white, x, -0.54, 0.07, 0.05);
      pen.box(steel, -0.28, -0.52, 0.22, 0.5, 0.02); // The lift goes down
      pen.box(tone(4, 0.5), -0.24, -0.36, 0.14, 0.17, 0.01);
      pen.line(look.ink, 0.016, [-0.17, -0.5], [-0.17, -0.36]);
    },
  },
  { // Where is the off switch?
    wide: 1.55, guide: 'switch', mood: ['switch', 'raise', 'doubt'],
    draw: (pen, room, roll) => {
      const { look, tone, cloths } = room;
      const shirt = distinct(room.board, [cloths[Math.floor(roll[2] * cloths.length)], ...cloths], 90);
      const skin = bust(pen, room, roll[0], shirt, 'laugh');
      pen.blob(skin, [[-0.34, -0.7], [0, -0.62], [0.34, -0.7], [0.37, -0.36], [0.41, 0], [-0.41, 0], [-0.37, -0.36]]);
      pen.limb(light(look, shirt, 0.4), [[-0.36, -0.7], [0, -0.62], [0.36, -0.7]], [0.03, 0.03, 0.03]);
      pen.ball(deep(look, skin, 0.45), 0, -0.3, 0.05, 0.06);
      pen.ctx.setLineDash([0.07, 0.06]);
      pen.arc(tone(4, 0.5), 0.034, 0, -0.3, 0.16, 0, TAU);
      pen.ctx.setLineDash([]);
      for (const a of [0.7, 2.4, 3.9, 5.5]) pen.at(...polar(0.22, a, 0, -0.3), 1, (p) => p.poly(tone(4, 0.5), [[0, 0], [0.12, -0.07], [0.12, 0.07]], 0.012), a);
    },
  },
  { // They do not believe in the appendix
    wide: 1.6, guide: 'doubt', mood: ['doubt', 'doubt', 'look'],
    draw: (pen, room) => {
      const { tone } = room;
      pen.at(0.02, -0.94, 0.66, (p) => ORGANS.gut(p, room), 0, false, 0.036);
      pen.at(-0.42, -0.28, 0.17, (p) => ORGANS.appendix(p, room), 0, false, 0.1);
      pen.ctx.setLineDash([0.07, 0.06]);
      pen.arc(tone(4, 0.5), 0.034, -0.41, -0.26, 0.21, 0, TAU);
      pen.ctx.setLineDash([]);
      for (const k of [-0.5, 0, 0.5]) pen.line(tone(4, 0.5), 0.03, polar(0.27, 0.2 + k, -0.41, -0.26), polar(0.36, 0.2 + k, -0.41, -0.26));
    },
  },
  { // The model only wanted to sweep
    wide: 1.6, free: true, mood: ['look', 'show', 'raise', 'tool'],
    draw: (pen, room, roll) => {
      const { look, tone, board, white } = room;
      const blue = tone(212, 0.44);
      pen.box(tone(46, 0.7), -0.6, -0.14, 1.2, 0.16, 0.03);
      pen.limb(white, [[-0.56, -0.02], [0.56, -0.02]], [0.02, 0.02], 0);
      const wear: Wear = { skin: pick(look.skins, roll[0]), hair: pick(look.hairs, roll[1]), top: blue, low: deep(look, blue, 0.4), trim: white, shoe: look.ink, hat: 'cap', hatColor: tone(4, 0.48), style: 6, cloth: 0, legs: 'trousers', sleeve: 0.95, build: 1.36, child: false };
      pen.at(0, -0.14, 1.72, (p) => drawPerson(p, wear, posed('stand', { hands: [[-0.28, -0.62], [0.27, -0.72]], arms: [1, -1], mood: 'open' }), {
        chest: (c) => {
          c.blob(light(look, board, 0.6), [[-0.07, 0.03], [0.07, 0.03], [0.095, 0.16], [0.085, 0.33], [-0.085, 0.33], [-0.095, 0.16]], 0.01);
          c.at(0, 0.185, 0.15, (q) => insides(q, room), 0, false, 0.05);
        },
        held: [null, (h) => {
          h.line(tone(30, 0.46), 0.03, [0, -0.2], [0.02, 0.56]);
          h.poly(tone(44, 0.7), [[-0.03, 0.52], [0.07, 0.52], [0.13, 0.7], [-0.09, 0.7]], 0.01);
          for (const x of [-0.04, 0.02, 0.08]) h.line(tone(30, 0.46), 0.01, [x, 0.58], [x * 1.3, 0.69]);
        }],
      }), 0, false, 0.012);
      lead(pen, room, [0.04, -1.26], [0.62, -1.62], 4);
      lead(pen, room, [-0.05, -1.02], [-0.66, -1.66], 200);
    },
  },
  { // Lungs are bellows and can blow a horn
    wide: 1.55, mood: ['clap', 'write', 'tool'],
    draw: (pen, room) => {
      const { tone, look } = room;
      pen.at(-0.06, -0.72, 0.62, (p) => ORGANS.lungs(p, room), 0, false, 0.04);
      pen.limb(tone(44, 0.7), [[-0.06, -1.44], [0.24, -1.46]], [0.05, 0.055]);
      pen.poly(tone(44, 0.7), [[0.22, -1.52], [0.52, -1.7], [0.52, -1.22], [0.22, -1.4]]);
      for (const [x, y] of [[0.42, -1.04], [-0.46, -1.4]]) {
        pen.disc(look.ink, x, y, 0.06, 0.045, -0.3);
        pen.line(look.ink, 0.026, [x + 0.05, y], [x + 0.05, y - 0.22], [x + 0.14, y - 0.16]);
      }
    },
  },
  { // An arm with a spring and a hinge
    wide: 1.7, guide: 'tool', mood: ['tool', 'raise', 'write'],
    draw: (pen, room, roll) => {
      const { look, tone, white, steel, cloths } = room;
      const skin = pick(look.skins, roll[0]);
      pen.limb(skin, [[-0.62, -0.5], [-0.1, -0.34], [0.36, -0.4]], [0.23, 0.25, 0.2]);
      pen.limb(skin, [[0.36, -0.4], [0.42, -0.8], [0.36, -1.14]], [0.2, 0.18, 0.13]);
      pen.limb(cloths[0], [[-0.78, -0.56], [-0.58, -0.48]], [0.28, 0.27]);
      // The open hand waves
      for (const [fx, fy] of [[0.12, -1.6], [0.29, -1.68], [0.46, -1.66], [0.61, -1.54]]) pen.limb(skin, [[mix(0.36, fx, 0.4), -1.32], [fx, fy]], [0.066, 0.056]);
      pen.limb(skin, [[0.26, -1.2], [0.02, -1.3]], [0.08, 0.06]);
      pen.blob(skin, [[0.2, -1.38], [0.52, -1.38], [0.52, -1.16], [0.44, -1.06], [0.26, -1.06], [0.18, -1.18]]);
      for (const k of [0, 1]) pen.arc(look.ink, 0.024, 0.36, -1.34, 0.42 + k * 0.08, -0.5, -0.1);
      for (const [a, b] of [[[-0.5, -0.4], [0.24, -0.34]], [[0.38, -0.5], [0.36, -1.02]]] as const) {
        pen.limb(white, [a, b], [0.055, 0.055]);
        for (const [x, y] of [a, b]) pen.ball(white, x, y, 0.075);
      }
      cog(pen, tone(46, 0.72), 0.36, -0.38, 0.15);
      const coil = Array.from({ length: 15 }, (_, i): Dot => [mix(-0.4, 0.2, i / 14) + (i % 2 ? 0.03 : -0.03), mix(-0.56, -0.62, i / 14) + (i % 2 ? 0.07 : -0.07)]);
      pen.curve(deep(look, tone(4, 0.5), 0.5), 0.07, coil);
      pen.curve(tone(4, 0.5), 0.045, coil);
      pen.line(steel, 0.04, [0.2, -0.62], [0.36, -0.72]);
    },
  },
  { // The stomach is a kitchen
    wide: 1.6, mood: ['look', 'clap', 'write'],
    draw: (pen, room) => {
      const { tone, white } = room;
      pen.at(0.02, -0.72, 0.68, (p) => ORGANS.stomach(p, room), 0, false, 0.036);
      for (const [x, y, t] of [[-0.18, -1.66, 0.4], [-0.46, -1.42, -0.5]]) pen.at(x, y, 1, (p) => {
        p.poly(tone(28, 0.62), [[-0.17, -0.06], [-0.17, 0.06], [0.16, 0]]);
        for (const k of [-0.05, 0, 0.05]) p.line(tone(130, 0.5), 0.034, [-0.18, k * 0.4], [-0.28, k * 1.6]);
      }, t + 1);
      pen.ball(tone(4, 0.5), 0.12, -1.5, 0.1);
      pen.ball(white, 0.42, -1.46, 0.13, 0.1);
      pen.disc(tone(46, 0.72), 0.42, -1.46, 0.055);
    },
  },
];

const HIGH = 2.98;

// scheme-mode: semantic — bg tints the walls of the classroom, foregrounds for robots and organs
export const robotAnatomyClass: PatternGenerator = {
  name: 'robot-anatomy-class',
  displayName: 'Robot Anatomy Class',
  description:
    'The robots learn what is inside a human: the heart is a pump and gets applause, nobody believes in the appendix, one asks for the off switch, and the model is a caretaker who only wanted to sweep.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const chartSize = getParam(options, paramDefs, 'chartSize');
    const robots = getParam(options, paramDefs, 'robots');
    const organs = Math.round(getParam(options, paramDefs, 'organs'));

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.2, 60);
    const [slideX, slideY, firstRow, wallHue, firstBuild] = rolls(forkRand(rand), 5);
    const deck = deckOf(forkRand(rand), CHARTS.length);
    const chartAt = forkPlaces(rand);
    const seatAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.018);

    const order = deck.map((i) => CHARTS[i]);
    const roomFor = ({ wide, guide }: Chart) => wide + (guide ? 0.66 : 0.12);
    const LENGTH = order.reduce((sum, chart) => sum + roomFor(chart), 0);
    const [offX, offY] = [(slideX - 0.5) * LENGTH, (slideY - 0.5) * HIGH + 0.9];

    const tone = (hue: number, level: number) => near(look, hue, level);
    const hue = [150, 205, 40, 350][Math.floor(wallHue * 4)];
    const wall = night ? lerpColor(bg, vivid(look, hue, 0.26, 40), 0.6) : single ? lerpColor(pale, look.brights[0], 0.3) : lerpColor(vivid(look, hue, 0.72, 44), pale, 0.3);
    const panel = night ? lerpColor(wall, pale, 0.09) : lerpColor(wall, ink, 0.12);
    const floor = night ? lerpColor(wall, ink, 0.35) : lerpColor(wall, ink, 0.26);
    const cloths = clothsOf(look, wall);
    const board = single ? pale : lerpColor(pale, tone(46, 0.85), 0.16);
    const room: Room = { look, tone, cloths, white: lerpColor(pale, '#ffffff', single ? 0 : 0.4), board, steel: lerpColor(ink, pale, 0.64), organs };
    const wood = tone(28, 0.48);

    pen.flat(wall, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [r0, r1] = [Math.floor((-halfY - offY) / HIGH) - 1, Math.ceil((halfY - offY + 2.9) / HIGH)];
    for (let row = r0; row <= r1; row++) {
      const y = offY + row * HIGH;
      const start = offX + (dealt([0, 0.45, 0.78, 0.25], row + Math.floor(firstRow * 4)) + row * 0.07) * LENGTH;
      const [g0, g1] = span(halfX, start, 0.3);
      for (let i = g0; i <= g1; i++) pen.line(lerpColor(wall, night ? pale : ink, 0.05), 0.012, [start + i * 0.3, y - HIGH + 0.1], [start + i * 0.3, y - 0.9]);
      for (let j = 0; j < 7; j++) pen.line(lerpColor(wall, night ? pale : ink, 0.05), 0.012, [-halfX, y - 2.8 + j * 0.3], [halfX, y - 2.8 + j * 0.3]);
      pen.flat(panel, -halfX - 0.1, y - 0.92, halfX * 2 + 0.2, 0.6);
      pen.flat(floor, -halfX - 0.1, y - 0.4, halfX * 2 + 0.2, 0.52);

      const [c0, c1] = span(halfX, start, LENGTH, 0);
      const moods: { from: number; to: number; middle: number; mood: readonly Act[] }[] = [];
      for (let col = c0 - 1; col <= c1; col++) {
        let left = start + col * LENGTH;
        for (let i = 0; i < order.length; i++) {
          const chart = order[i];
          const { wide, guide, free, draw } = chart;
          const x = left + wide / 2 + 0.06;
          moods.push({ from: left, to: left + roomFor(chart), middle: x, mood: chart.mood });
          left += roomFor(chart);
          if (Math.abs(x) > halfX + wide / 2 + 1) continue;
          const serial = col * order.length + i;
          const roll = rolls(chartAt(row, serial), 5);
          const colors = [cloths[wrap(serial, cloths.length)], cloths[wrap(serial + 2, cloths.length)]] as const;
          const w = (wide - 0.1) * chartSize;
          const top = y - 0.98 - 1.84 * chartSize;
          if (!free) {
            for (const s of [-1, 1]) pen.limb(wood, [[x + s * w * 0.3, y - 1.1], [x + s * w * 0.4, y - 0.36]], [0.035, 0.035]);
            pen.box(board, x - w / 2, top, w, 1.84 * chartSize, 0.03);
            for (const py of [top, y - 0.98]) pen.limb(wood, [[x - w / 2 - 0.06, py], [x + w / 2 + 0.06, py]], [0.04, 0.04]);
            pen.line(ink, 0.02, [x - w * 0.3, top], [x, top - 0.12], [x + w * 0.3, top]);
          } else pen.box(deep(look, wood, 0.2), x - w * 0.36, y - 1, w * 0.72, 0.68, 0.02);
          pen.at(x, y - (free ? 0.92 : 1.02), chartSize * (free ? 1 : 0.99), (p) => draw(p, room, roll));
          if (guide && roll[3] < robots) pen.at(x + wide / 2 + 0.26, y - 0.6, 1.04, (p) => robot(p, room, wrap(serial * 2 + 1, FRAMES.length), colors[0], distinct(colors[0], [colors[1], pale, ink], 70), guide, 1), 0, true);
        }
      }

      // Pupils in front of the charts, some of them at desks
      const step = 0.92;
      const [s0, s1] = span(halfX, start, step);
      for (let i = s0; i <= s1; i++) {
        const own = rolls(seatAt(row, i), 5);
        const x = start + (i + 0.5) * step;
        if (own[0] >= robots) continue;
        const lesson = moods.find(({ from, to }) => x >= from && x < to);
        const act = pick<Act>(lesson?.mood ?? ['write'], own[1]);
        const color = cloths[wrap(i * 2 + row, cloths.length)];
        const second = distinct(color, [[room.white, cloths[wrap(i * 2 + row + 3, cloths.length)], light(look, color, 0.5)][Math.floor(own[2] * 3)], room.white, ink], 70);
        const way = lesson && lesson.middle < x ? -1 : 1;
        const desk = own[3] < 0.62;
        pen.at(x, y + (desk ? -0.12 : 0.06), 0.88, (p) => robot(p, room, wrap(i * 2 + row * 3 + Math.floor(firstBuild * FRAMES.length), FRAMES.length), color, second, act, 1), 0, way < 0);
        if (!desk) continue;
        const top = cloths[wrap(i + row + 1, cloths.length)];
        for (const s of [-1, 1]) pen.limb(room.steel, [[x + s * 0.3, y - 0.36], [x + s * 0.34, y + 0.08]], [0.022, 0.022]);
        pen.box(deep(look, top, 0.25), x - 0.35, y - 0.4, 0.7, 0.24, 0.02);
        pen.limb(top, [[x - 0.38, y - 0.42], [x + 0.38, y - 0.42]], [0.034, 0.034]);
        if (own[4] < 0.4) pen.poly(room.white, [[x - 0.2, y - 0.47], [x + 0.1, y - 0.47], [x + 0.14, y - 0.51], [x - 0.16, y - 0.51]], 0.012);
        else if (own[4] < 0.7) { // Oil can
          pen.poly(tone(130, 0.52), [[x - 0.3, y - 0.45], [x - 0.14, y - 0.45], [x - 0.19, y - 0.57], [x - 0.25, y - 0.57]]);
          pen.line(ink, 0.02, [x - 0.22, y - 0.57], [x - 0.3, y - 0.68]);
        } else for (const [k, h] of [4, 205, 46].entries()) pen.box(tone(h, 0.56), x + 0.12, y - 0.49 - k * 0.045, 0.2, 0.045, 0.005);
      }
    }
    ctx.restore();
  },
};
