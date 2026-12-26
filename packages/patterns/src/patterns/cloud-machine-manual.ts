import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'machineSize', label: 'Machine Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'pipes', label: 'Pipes (bends, knots and valves)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'engineers', label: 'Engineers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.7 }),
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
  legs: 'trousers' | 'shorts' | 'skirt' | 'robe' | 'bare';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
}

/** Clothes for one person. They stand out from the skin and from what lies behind. */
function wearOf(look: Look, rand: Rand, behind: string, colors: readonly string[] = look.brights): Wear {
  const { ink, pale } = look;
  const own = rolls(rand, 13);
  const skin = pick(look.skins, own[0]);
  const clear = (color: string) => contrastRatio(color, behind) >= 1.3;
  const shown = [...colors.slice(Math.floor(own[1] * colors.length)), ...colors, pale, ink].filter(clear);
  const pool = shown.length > 0 ? shown : [clear(pale) ? pale : ink];
  const top = distinct(skin, [...pool, pale, ink], 85);
  const low = distinct(top, [...pool.slice(Math.floor(own[2] * 3)), clear(ink) ? lerpColor(ink, pale, 0.12) : pale, pale, ink], 85);
  const hair = distinct(skin, [own[3] < 0.12 ? lerpColor(ink, pale, 0.72) : pick(look.hairs, own[4]), ...look.hairs, ink], 60);
  return {
    skin,
    hair,
    top,
    low,
    trim: distinct(top, [pick(colors, own[5]), pale, ink], 85),
    shoe: distinct(behind, [distinct(low, [ink, pick(colors, own[6]), pale], 60), ink, pale], 60),
    hat: 'none',
    hatColor: distinct(hair, [pick(colors, own[7]), ...colors, pale], 85),
    style: Math.floor(own[8] * 8),
    cloth: Math.floor(own[9] * 5),
    legs: own[10] < 0.3 ? 'skirt' : own[10] < 0.5 ? 'shorts' : 'trousers',
    sleeve: own[11] < 0.4 ? 0.45 : 0.95,
    build: 0.9 + own[12] ** 2 * 0.42,
    child: false,
  };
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
  if (pen.pixel < 26) return drawTinyPerson(pen, wear, pose);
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
  if (wear.legs === 'skirt' || wear.legs === 'robe') {
    // The hem swings with the knees
    const knees = ([0, 1] as const).map((i) => elbow(hip, feet[i], 0.228, 0.222, legs[i]));
    const [a, b] = knees[0][0] < knees[1][0] ? [knees[0], knees[1]] : [knees[1], knees[0]];
    const drop = wear.legs === 'robe' ? Math.max(feet[0][1], feet[1][1]) - 0.055 : Math.max(a[1], b[1], hip[1] + 0.1) + 0.02;
    const spread = wear.legs === 'robe' ? [a[0], b[0], feet[0][0], feet[1][0]] : [a[0], b[0]];
    const [x0, x1] = [Math.min(...spread) - 0.05 - (build - 1) * 0.06, Math.max(...spread) + 0.05 + (build - 1) * 0.06].map((x, i) => (i ? Math.max(x, hip[0] + 0.13 * build) : Math.min(x, hip[0] - 0.13 * build)));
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

/** A person only some pixels tall */
function drawTinyPerson(pen: Pen, wear: Wear, { hip, neck, hands, feet }: Pose) {
  const under = wear.legs === 'bare' ? wear.skin : wear.low;
  for (const i of [0, 1]) pen.line(under, 0.09, hip, feet[i]);
  if (wear.legs === 'robe' || wear.legs === 'skirt') pen.facet(wear.low, [hip[0] - 0.06, hip[1] - 0.05], [hip[0] + 0.06, hip[1] - 0.05], [Math.max(feet[0][0], feet[1][0]) + 0.06, feet[1][1] - 0.08], [Math.min(feet[0][0], feet[1][0]) - 0.06, feet[0][1] - 0.08]);
  pen.line(wear.top, 0.19, between(neck, hip, 0.2), between(neck, hip, 0.9));
  for (const i of [0, 1]) pen.line(wear.top, 0.075, between(neck, hip, 0.15), hands[i]);
  const size = wear.child ? 0.13 : 0.11;
  const far = Math.hypot(neck[0] - hip[0], neck[1] - hip[1]) || 1;
  const [x, y] = [neck[0] + ((neck[0] - hip[0]) / far) * size, neck[1] + ((neck[1] - hip[1]) / far) * size];
  pen.disc(wear.hat === 'none' ? wear.hair : wear.hatColor, x, y - size * 0.3, size * 1.1);
  pen.disc(wear.skin, x, y + size * 0.15, size * 0.85, size * 0.8);
}

const STANCES = {
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.98], [0.2, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.28, -0.96]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  walk: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.16, -0.54], [-0.12, -0.5]], feet: [[-0.17, -0.02], [0.15, 0]] },
  carry: { hip: [0, -0.46], neck: [-0.02, -0.78], hands: [[0.25, -0.62], [0.27, -0.58]], feet: [[-0.13, 0], [0.12, 0]] },
  lift: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.12, -1.1], [0.12, -1.1]], feet: [[-0.1, 0], [0.1, 0]], face: 0 },
  reach: { hip: [-0.02, -0.46], neck: [0.03, -0.78], hands: [[0.16, -1.05], [0.24, -1]], feet: [[-0.11, 0], [0.08, 0]], arms: [-1, -1] },
  sit: { hip: [-0.08, -0.3], neck: [-0.08, -0.62], hands: [[0.16, -0.42], [0.18, -0.4]], feet: [[0.17, 0], [0.22, 0]], legs: [-1, -1] },
  squat: { hip: [-0.06, -0.16], neck: [0.02, -0.46], hands: [[0.26, -0.24], [0.28, -0.2]], feet: [[0, 0], [0.08, 0]] },
  kneel: { hip: [-0.1, -0.18], neck: [-0.05, -0.5], hands: [[0.17, -0.3], [0.2, -0.27]], feet: [[-0.2, -0.03], [-0.17, 0]], legs: [-1, -1] },
  floor: { hip: [-0.08, -0.08], neck: [-0.1, -0.4], hands: [[0.12, -0.24], [0.16, -0.2]], feet: [[0.2, 0], [0.32, 0]], legs: [-1, -1] },
  bow: { hip: [-0.08, -0.46], neck: [0.17, -0.62], hands: [[0.32, -0.32], [0.34, -0.28]], feet: [[-0.1, 0], [0.08, 0]] },
  leap: { hip: [0, -0.46], neck: [0.12, -0.74], hands: [[-0.18, -0.86], [0.42, -0.86]], feet: [[-0.36, -0.36], [0.34, -0.2]], arms: [-1, -1], mood: 'open' },
  dance: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[-0.26, -0.9], [0.24, -1.02]], feet: [[-0.04, 0], [0.24, -0.2]], face: 0, mood: 'laugh', legs: [1, -1] },
  akimbo: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.5], [0.1, -0.5]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'puff' },
  balance: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.33, -0.8], [0.33, -0.8]], feet: [[-0.05, 0], [0.12, 0]], face: 1 },
  climb: { hip: [-0.06, -0.42], neck: [0, -0.74], hands: [[0.14, -1], [0.16, -0.78]], feet: [[0.1, -0.16], [0.08, 0]] },
  lie: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.5], [0.12, -0.6]], feet: [[-0.05, 0], [0.06, -0.02]], face: 0, mood: 'sleep' },
  curl: { hip: [-0.05, -0.42], neck: [-0.02, -0.74], hands: [[0.14, -0.72], [0.17, -0.66]], feet: [[0.02, -0.1], [0.08, -0.06]], face: 1, mood: 'sleep' },
  sprawl: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.28, -0.94], [0.3, -0.72]], feet: [[-0.2, -0.02], [0.2, -0.08]], face: 0, mood: 'sleep' },
} satisfies Record<string, Pose>;

type Stance = keyof typeof STANCES;

interface Role extends Partial<Wear> {
  /** What lies behind, so that the clothes stand out */
  behind?: string;
  colors?: readonly string[];
  turn?: number;
  mirror?: boolean;
  mood?: Mood;
  face?: -1 | 0 | 1;
  extra?: Extras;
}

/** One person with clothes of their own; what the role names wins */
function who(pen: Pen, rand: Rand, x: number, y: number, size: number, stance: Stance | Pose, role: Role = {}): Wear {
  const { behind = pen.look.bg, colors, turn = 0, mirror, mood, face, extra, ...own } = role;
  const wear = wearOf(pen.look, rand, behind, colors);
  Object.assign(wear, own);
  const pose: Pose = typeof stance === 'string' ? STANCES[stance] : stance;
  pen.at(x, y, wear.child ? size * 0.72 : size, (p) => drawPerson(p, wear, { ...pose, ...(mood && { mood }), ...(face !== undefined && { face }) }, extra), turn, mirror, 0.036);
  return wear;
}

/** The whole numbers from the first to the last place of a row that can show */
function span(from: number, to: number, step: number, shift: number, margin = 1): number[] {
  const first = Math.floor((from - shift) / step) - margin;
  const last = Math.ceil((to - shift) / step) + margin;
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
}

/** Runs through all of `list` in a seeded order before anything comes back, along a row and from row to row */
function dealer(rand: Rand, count: number): (serial: number) => number {
  const order = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return (serial) => order[wrap(serial, count)];
}

interface Plan {
  look: Look;
  paper: string;
  line: string;
  /** Clean metal, brass and enamel in the palette's colours */
  steel: string;
  brass: string;
  parts: string[];
  water: string;
  fire: string;
  cloud: string;
  shade: string;
}

// ── Machine parts ─────────

function gear(pen: Pen, plan: Plan, x: number, y: number, r: number, teeth: number, turn: number, color: string) {
  const points = Array.from({ length: teeth * 4 }, (_, i): Dot => polar(i % 4 < 2 ? r : r * 0.82, turn + ((i + (i % 2 ? -0.18 : 0.18)) / (teeth * 4)) * TAU, x, y));
  pen.poly(color, points);
  for (let i = 0; i < 5; i++) pen.disc(plan.paper, ...polar(r * 0.5, turn + (i / 5) * TAU, x, y), r * 0.13);
  pen.ball(plan.brass, x, y, r * 0.2);
}

/** A pipe through the points, with a shine */
function pipe(pen: Pen, plan: Plan, color: string, points: readonly Dot[], w = 0.05, smooth = true) {
  const draw = (c: Ctx) => {
    if (smooth) traceSmooth(c, points, false);
    else for (const point of points) c.lineTo(...point);
  };
  pen.stroke(plan.line, w * 2 + 0.024, draw);
  pen.stroke(color, w * 2, draw);
  const [dx, dy] = [-w * 0.32, -w * 0.32];
  pen.stroke(light(plan.look, color, 0.5), w * 0.36, (c) => {
    const moved = points.map(([x, y]): Dot => [x + dx, y + dy]);
    if (smooth) traceSmooth(c, moved, false);
    else for (const point of moved) c.lineTo(...point);
  });
}

const flange = (pen: Pen, plan: Plan, x: number, y: number, up = false) => (up ? pen.box(plan.brass, x - 0.075, y - 0.022, 0.15, 0.044, 0.01) : pen.box(plan.brass, x - 0.022, y - 0.075, 0.044, 0.15, 0.01));

function valve(pen: Pen, plan: Plan, x: number, y: number, r: number, color: string, turn: number) {
  pen.line(plan.line, 0.024, [x, y], [x, y - r * 1.6]);
  pen.at(x, y - r * 1.6, 1, (p) => {
    p.stroke(plan.line, r * 0.52, (c) => c.arc(0, 0, r * 0.8, 0, TAU));
    p.stroke(color, r * 0.3, (c) => c.arc(0, 0, r * 0.8, 0, TAU));
    for (let i = 0; i < 4; i++) p.line(color, r * 0.22, [0, 0], polar(r * 0.7, (i / 4) * TAU));
    p.ball(plan.brass, 0, 0, r * 0.24);
  }, turn);
}

function dial(pen: Pen, plan: Plan, x: number, y: number, r: number, value: number) {
  pen.ball(plan.brass, x, y, r);
  pen.disc(plan.cloud, x, y, r * 0.78);
  for (let i = 0; i < 6; i++) pen.line(plan.line, r * 0.1, polar(r * 0.54, Math.PI * (0.9 + i * 0.24), x, y), polar(r * 0.7, Math.PI * (0.9 + i * 0.24), x, y));
  pen.line(plan.fire, r * 0.16, [x, y], polar(r * 0.56, Math.PI * (0.9 + value * 1.2), x, y));
}

/** A thick arrow with a flat colour, as in every manual */
function arrow(pen: Pen, x: number, y: number, long: number, turn: number, color: string) {
  pen.at(x, y, 1, (p) => p.poly(color, [[0, -0.026], [long - 0.075, -0.026], [long - 0.075, -0.07], [long, 0], [long - 0.075, 0.07], [long - 0.075, 0.026], [0, 0.026]]), turn);
}

/** A line that points at a part, with a sign instead of a number */
function callout(pen: Pen, plan: Plan, from: Dot, to: Dot, color: string, sign: number) {
  pen.line(plan.line, 0.009, from, to);
  pen.disc(plan.line, ...from, 0.014);
  pen.ball(plan.cloud, ...to, 0.058);
  if (sign === 0) pen.disc(color, ...to, 0.026);
  else if (sign === 1) pen.facet(color, [to[0], to[1] - 0.034], [to[0] + 0.032, to[1] + 0.022], [to[0] - 0.032, to[1] + 0.022]);
  else if (sign === 2) pen.flat(color, to[0] - 0.025, to[1] - 0.025, 0.05, 0.05);
  else pen.arc(color, 0.016, ...to, 0.026, 0, TAU);
}

// ── Clouds. The middle is (0, 0) and they are about 1 wide. ─────────

type Puff = readonly [number, number, number];
const SHAPES: readonly { puffs: readonly Puff[]; more?: (pen: Pen, plan: Plan) => void }[] = [
  { puffs: [[-0.32, 0.08, 0.17], [-0.12, -0.08, 0.24], [0.14, -0.02, 0.21], [0.34, 0.1, 0.15], [0, 0.12, 0.18]] },
  { // Rabbit
    puffs: [[-0.18, 0.08, 0.19], [0.04, 0.08, 0.2], [0.26, -0.1, 0.15], [0.22, -0.32, 0.07], [0.2, -0.45, 0.055], [0.34, -0.32, 0.07], [0.38, -0.45, 0.055], [-0.38, 0.06, 0.08], [0.16, 0.2, 0.1], [-0.16, 0.2, 0.1]],
    more: (p, plan) => p.disc(plan.line, 0.31, -0.13, 0.022),
  },
  { // Whale
    puffs: [[0.2, 0.02, 0.23], [-0.06, 0.06, 0.2], [-0.27, 0.06, 0.13], [-0.42, -0.06, 0.08], [-0.52, -0.18, 0.075], [-0.36, -0.2, 0.065], [0.36, 0.08, 0.14]],
    more: (p, plan) => {
      p.disc(plan.line, 0.34, 0, 0.022);
      for (const s of [-1, 1]) p.curve(plan.shade, 0.03, [[0.16, -0.24], [0.16 + s * 0.05, -0.38], [0.16 + s * 0.14, -0.36]]);
    },
  },
  { // Sheep
    puffs: [[-0.26, -0.02, 0.15], [-0.08, -0.12, 0.17], [0.12, -0.1, 0.16], [0.22, 0.06, 0.13], [0, 0.1, 0.18], [-0.2, 0.12, 0.14], [0.36, -0.12, 0.1], [-0.14, 0.27, 0.05], [0.12, 0.27, 0.05]],
    more: (p, plan) => {
      p.disc(plan.line, 0.38, -0.14, 0.018);
      p.disc(plan.shade, 0.27, -0.12, 0.05, 0.032, 0.6);
    },
  },
  { // Teapot
    puffs: [[0, 0.06, 0.24], [-0.18, 0.1, 0.15], [0.18, 0.1, 0.15], [0.35, 0.02, 0.07], [0.43, -0.1, 0.055], [0, -0.21, 0.07], [-0.36, -0.06, 0.06], [-0.43, 0.06, 0.06], [-0.35, 0.17, 0.06]],
  },
  { // Duck
    puffs: [[-0.16, 0.12, 0.18], [0.06, 0.12, 0.19], [-0.36, 0.02, 0.09], [0.2, -0.1, 0.09], [0.24, -0.24, 0.14]],
    more: (p, plan) => {
      p.disc(plan.line, 0.28, -0.28, 0.02);
      p.poly(plan.fire, [[0.37, -0.28], [0.52, -0.21], [0.36, -0.17]]);
    },
  },
  { // Cat
    puffs: [[0, 0.14, 0.18], [-0.12, 0.18, 0.13], [0.12, 0.18, 0.13], [0, -0.14, 0.18], [-0.14, -0.3, 0.06], [0.14, -0.3, 0.06], [0.3, 0.2, 0.07], [0.4, 0.08, 0.06], [0.38, -0.05, 0.05]],
    more: (p, plan) => {
      for (const s of [-1, 1]) {
        p.disc(plan.line, s * 0.07, -0.16, 0.02);
        p.line(plan.line, 0.01, [s * 0.08, -0.08], [s * 0.22, -0.1]);
      }
      p.disc(plan.fire, 0, -0.1, 0.018);
    },
  },
  { // Boat
    puffs: [[-0.26, 0.14, 0.12], [-0.08, 0.18, 0.13], [0.12, 0.18, 0.13], [0.3, 0.13, 0.12], [0, -0.02, 0.07], [0, -0.16, 0.09], [0.1, -0.1, 0.1], [0.02, -0.3, 0.06], [0.42, 0.04, 0.07], [-0.38, 0.05, 0.07]],
  },
  { // Fish
    puffs: [[0.12, 0, 0.2], [-0.08, 0, 0.17], [0.28, 0.01, 0.13], [-0.26, 0, 0.09], [-0.4, -0.12, 0.09], [-0.4, 0.12, 0.09], [0.06, -0.2, 0.07]],
    more: (p, plan) => p.disc(plan.line, 0.28, -0.05, 0.022),
  },
];

function cloud(pen: Pen, plan: Plan, kind: number, x: number, y: number, size: number, mirror = false) {
  const { puffs, more } = SHAPES[kind];
  pen.at(x, y, size, (p) => {
    const rim = Math.max(0.026, 1.2 / p.pixel);
    for (const [px, py, r] of puffs) p.disc(plan.line, px, py, r + rim);
    for (const [px, py, r] of puffs) p.disc(plan.shade, px, py, r);
    for (const [px, py, r] of puffs) p.disc(plan.cloud, px - r * 0.08, py - r * 0.14, r * 0.88);
    more?.(p, plan);
  }, 0, mirror);
}

// ── Engineers ─────────

function engineer(pen: Pen, plan: Plan, rand: Rand, x: number, y: number, stance: Stance | Pose, role: Role = {}, size = 0.42) {
  const { look } = plan;
  const [suit, hatRoll] = rolls(rand, 2);
  const color = distinct(plan.paper, [pick(plan.parts, suit), ...plan.parts, look.ink], 90);
  who(pen, rand, x, y, size, stance, {
    low: color,
    top: hatRoll < 0.5 ? color : distinct(color, [look.pale, ...plan.parts], 90),
    trim: distinct(color, [look.pale, plan.brass, look.ink], 90),
    cloth: hatRoll < 0.5 ? 0 : 1 + Math.floor(suit * 3),
    legs: suit < 0.2 ? 'skirt' : 'trousers',
    hat: hatRoll < 0.4 ? 'helmet' : hatRoll < 0.62 ? 'cap' : 'none',
    hatColor: plan.brass,
    behind: plan.paper,
    colors: plan.parts,
    ...role,
  });
}
const wrench = (plan: Plan) => (p: Pen) => p.at(0, 0, 1, (q) => {
  q.box(plan.steel, -0.02, -0.2, 0.04, 0.26, 0.01);
  q.stroke(plan.line, 0.062, (c) => c.arc(0, -0.25, 0.05, -0.9, 4));
  q.stroke(plan.steel, 0.036, (c) => c.arc(0, -0.25, 0.05, -0.9, 4));
}, 0.5);
const drawing = (plan: Plan) => (p: Pen) => {
  p.box(plan.cloud, -0.03, -0.14, 0.24, 0.2, 0.008);
  for (const y of [-0.1, -0.055, -0.01]) p.line(plan.line, 0.012, [0.01, y], [y < -0.09 ? 0.11 : 0.17, y]);
};

// ── Stations. The pipe comes in at (-0.46, 0) and leaves at (0.46, 0); the floor is y = 0.46. ─────────

type Station = (pen: Pen, plan: Plan, rand: Rand, color: string, full: boolean) => void;
const FLOOR = 0.46;

const legs = (pen: Pen, plan: Plan, xs: readonly number[], from: number) => {
  for (const x of xs) {
    pen.box(plan.steel, x - 0.02, from, 0.04, FLOOR - from);
    pen.box(plan.steel, x - 0.05, FLOOR - 0.025, 0.1, 0.025);
  }
};

const STATIONS: readonly Station[] = [
  (pen, plan, rand, color, full) => {
    // The kettle, cut open
    const { look } = plan;
    pipe(pen, plan, plan.steel, [[-0.46, 0], [-0.2, 0]], 0.05, false);
    pipe(pen, plan, plan.steel, [[0.46, 0], [0.36, 0], [0.3, -0.14], [0.2, -0.12]], 0.045);
    pen.arc(plan.line, 0.05, 0, -0.26, 0.17, Math.PI, 0);
    pen.arc(plan.brass, 0.028, 0, -0.26, 0.17, Math.PI, 0);
    const belly = (c: Ctx) => {
      c.moveTo(-0.17, -0.24);
      c.bezierCurveTo(-0.38, -0.16, -0.34, 0.22, -0.2, 0.25);
      c.lineTo(0.2, 0.25);
      c.bezierCurveTo(0.34, 0.22, 0.38, -0.16, 0.17, -0.24);
      c.closePath();
    };
    pen.form(color, belly);
    const inside = (c: Ctx) => {
      c.moveTo(-0.1, -0.17);
      c.bezierCurveTo(-0.27, -0.1, -0.26, 0.17, -0.15, 0.19);
      c.lineTo(0.15, 0.19);
      c.bezierCurveTo(0.26, 0.17, 0.27, -0.1, 0.1, -0.17);
      c.closePath();
    };
    pen.form(plan.cloud, inside);
    pen.clip(inside, () => {
      pen.form(plan.water, (c) => {
        c.moveTo(-0.4, 0.3);
        c.lineTo(-0.4, 0.02);
        for (let i = 0; i < 8; i++) c.quadraticCurveTo(-0.35 + i * 0.1, 0.05 - (i % 2) * 0.06, -0.3 + i * 0.1, 0.02);
        c.lineTo(0.5, 0.3);
        c.closePath();
      });
      for (const [x, y, r] of [[-0.12, 0.12, 0.025], [-0.02, 0.07, 0.034], [0.09, 0.13, 0.022], [0.15, 0.07, 0.016], [0.03, 0.15, 0.015]]) pen.ball(plan.cloud, x, y, r, r, 0, 0.008);
      for (const x of [-0.08, 0.06]) pen.curve(plan.shade, 0.024, [[x, -0.01], [x + 0.03, -0.05], [x - 0.02, -0.09], [x + 0.02, -0.14]]);
    });
    pen.box(plan.brass, -0.18, -0.28, 0.36, 0.045, 0.01);
    pen.ball(plan.brass, 0, -0.32, 0.04);
    for (const [x, h] of [[-0.13, 0.12], [0, 0.17], [0.13, 0.12]]) pen.blob(plan.fire, [[x - 0.045, FLOOR - 0.04], [x - 0.035, FLOOR - 0.04 - h * 0.5], [x, FLOOR - 0.04 - h], [x + 0.04, FLOOR - 0.04 - h * 0.45], [x + 0.045, FLOOR - 0.04]]);
    pen.box(plan.steel, -0.24, FLOOR - 0.05, 0.48, 0.05, 0.01);
    for (const x of [-0.24, 0.24]) pen.line(deep(look, plan.steel, 0.4), 0.03, [x, FLOOR], [x * 0.86, 0.22]);
    engineer(pen, plan, rand, -0.42, FLOOR, 'point', { extra: { held: [null, wrench(plan)] } });
    if (full) engineer(pen, plan, rand, 0.42, FLOOR, 'carry', { mirror: true, extra: { held: [null, drawing(plan)] } });
  },
  (pen, plan, rand, color, full) => {
    // The sheep gives the softness
    const { look } = plan;
    pipe(pen, plan, plan.steel, [[-0.46, 0], [-0.3, 0], [-0.24, -0.24], [-0.08, -0.32], [0.06, -0.24]], 0.045);
    pipe(pen, plan, plan.steel, [[0.46, 0], [0.24, 0]], 0.05, false);
    pen.box(lerpColor(plan.paper, plan.water, 0.35), -0.33, -0.2, 0.64, 0.5, 0.06);
    pen.line(plan.cloud, 0.024, [-0.26, 0.06], [-0.14, -0.13]);
    pen.at(-0.02, 0.29, 0.5, (p) => {
      const dark = distinct(plan.cloud, [look.ink, color], 90);
      for (const x of [-0.24, -0.12, 0.12, 0.24]) p.limb(dark, [[x, -0.24], [x, 0]], [0.036, 0.034]);
      const wool: readonly Puff[] = [[-0.3, -0.4, 0.17], [-0.14, -0.56, 0.18], [0.08, -0.58, 0.18], [0.25, -0.44, 0.17], [0, -0.36, 0.22], [-0.2, -0.28, 0.14], [0.17, -0.28, 0.14]];
      for (const [x, y, r] of wool) p.disc(plan.line, x, y, r + 0.026);
      for (const [x, y, r] of wool) p.disc(plan.cloud, x, y, r);
      p.ball(dark, 0.42, -0.62, 0.13, 0.16, 0.2);
      p.ball(dark, 0.3, -0.68, 0.075, 0.04, -0.4);
      for (const s of [-1, 1]) p.disc(plan.cloud, 0.43 + s * 0.05, -0.65, 0.026);
      p.disc(plan.cloud, 0.36, -0.78, 0.1);
    });
    pen.poly(color, [[-0.05, -0.2], [0.17, -0.2], [0.11, -0.31], [0.01, -0.31]]);
    pen.box(plan.brass, -0.36, 0.28, 0.7, 0.05, 0.01);
    for (const x of [-0.24, -0.08, 0.08, 0.24]) pen.ball(plan.steel, x, 0.37, 0.036);
    legs(pen, plan, [-0.3, 0.28], 0.33);
    engineer(pen, plan, rand, 0.46, FLOOR, { ...STANCES.reach, hands: [[0.12, -0.6], [0.16, -0.72]] }, { mirror: true });
    if (full) engineer(pen, plan, rand, -0.46, FLOOR, 'akimbo', { style: 1 });
  },
  (pen, plan, rand, color, full) => {
    // Wheels that turn each other, and one who runs
    pipe(pen, plan, plan.steel, [[-0.46, 0], [0.46, 0]], 0.05, false);
    pen.stroke(plan.line, 0.066, (c) => c.arc(-0.08, 0.1, 0.32, 0, TAU));
    pen.disc(lerpColor(plan.paper, color, 0.2), -0.08, 0.1, 0.3);
    pen.stroke(plan.brass, 0.042, (c) => c.arc(-0.08, 0.1, 0.32, 0, TAU));
    for (let i = 0; i < 16; i++) pen.line(plan.line, 0.012, polar(0.27, (i / 16) * TAU, -0.08, 0.1), polar(0.31, (i / 16) * TAU, -0.08, 0.1));
    engineer(pen, plan, rand, -0.08, 0.385, 'run', { mood: 'open' }, 0.42);
    gear(pen, plan, 0.32, -0.12, 0.13, 10, 0.1, plan.parts[0]);
    gear(pen, plan, 0.35, 0.14, 0.135, 10, 0.4, distinct(plan.parts[0], [color, ...plan.parts, plan.steel], 90));
    legs(pen, plan, [-0.36, 0.2], 0.3);
    if (full) engineer(pen, plan, rand, 0.46, FLOOR, 'carry', { mirror: true, extra: { held: [null, drawing(plan)] } }, 0.38);
  },
  (pen, plan, rand, color, full) => {
    // The man who blows
    const { look } = plan;
    pipe(pen, plan, plan.steel, [[-0.46, 0], [-0.4, 0], [-0.36, 0.2], [-0.2, 0.3], [0, 0.3], [0.1, 0.12]], 0.042);
    pipe(pen, plan, plan.steel, [[0.46, 0], [0.3, 0]], 0.05, false);
    pen.poly(color, [[-0.02, -0.035], [0.3, -0.17], [0.3, 0.17], [-0.02, 0.035]]);
    pen.box(plan.brass, 0.28, -0.19, 0.045, 0.38, 0.015);
    pen.box(plan.brass, -0.05, -0.045, 0.05, 0.09, 0.02);
    for (const [x, h] of [[0.08, 0.06], [0.17, 0.1]]) pen.line(deep(look, color, 0.35), 0.016, [x, -h], [x, h]);
    pen.box(plan.steel, -0.38, FLOOR - 0.07, 0.36, 0.07, 0.01);
    engineer(pen, plan, rand, -0.2, FLOOR - 0.07, { ...STANCES.carry, hands: [[0.2, -0.76], [0.24, -0.72]], mood: 'puff' }, { build: 1.5, style: 0 }, 0.48);
    legs(pen, plan, [0.3], 0.18);
    if (full) engineer(pen, plan, rand, 0.42, FLOOR, 'wave', { mirror: true, mood: 'laugh' }, 0.4);
  },
  (pen, plan, rand, color, full) => {
    // Taken apart along one line: disc, spring, ring, wheel, cap
    pen.line(plan.line, 0.01, [-0.46, 0], [0.46, 0]);
    pipe(pen, plan, plan.steel, [[-0.46, 0], [-0.4, 0]], 0.05, false);
    pipe(pen, plan, plan.steel, [[0.4, 0], [0.46, 0]], 0.05, false);
    pen.box(color, -0.38, -0.2, 0.08, 0.4, 0.02);
    pen.ball(plan.brass, -0.3, 0, 0.035, 0.06);
    for (let i = 0; i < 4; i++) pen.stroke(plan.line, 0.036, (c) => c.ellipse(-0.2 + i * 0.04, 0, 0.03, 0.11, 0.2, 0, TAU));
    for (let i = 0; i < 4; i++) pen.stroke(plan.steel, 0.016, (c) => c.ellipse(-0.2 + i * 0.04, 0, 0.03, 0.11, 0.2, 0, TAU));
    pen.ball(plan.parts[wrap(2, plan.parts.length)], 0.03, 0, 0.065, 0.21);
    pen.ball(plan.paper, 0.03, 0, 0.035, 0.12);
    pen.box(plan.steel, 0.14, -0.13, 0.045, 0.26, 0.01);
    for (const y of [-0.09, 0, 0.09]) pen.box(plan.brass, 0.185, y - 0.018, 0.05, 0.036, 0.008);
    pen.poly(color, [[0.28, -0.19], [0.38, -0.08], [0.38, 0.08], [0.28, 0.19]]);
    for (const x of [-0.24, 0.085, 0.25]) pen.line(plan.line, 0.01, [x, 0.24], [x, 0.3]);
    arrow(pen, -0.1, 0.29, 0.22, 0, plan.fire);
    engineer(pen, plan, rand, -0.36, FLOOR, 'lift', {}, 0.4);
    if (full) engineer(pen, plan, rand, 0.34, FLOOR, 'squat', { mirror: true, extra: { held: [null, wrench(plan)] } }, 0.44);
  },
  (pen, plan, rand, color, full) => {
    // Part seven looks good
    pipe(pen, plan, plan.steel, [[-0.46, 0], [-0.4, 0.02], [-0.37, 0.34], [0, 0.38], [0.37, 0.34], [0.4, 0.02], [0.46, 0]], 0.042);
    pen.poly(plan.steel, [[-0.2, 0.3], [0.2, 0.3], [0.15, 0.22], [-0.15, 0.22]]);
    pen.box(color, -0.1, 0.05, 0.2, 0.18, 0.02);
    for (const s of [-1, 1]) pen.curve(plan.brass, 0.036, [[s * 0.08, 0.14], [s * 0.26, 0.12], [s * 0.3, -0.04], [s * 0.2, -0.08], [s * 0.18, 0.01], [s * 0.23, 0.03]]);
    for (let i = 0; i < 12; i++) pen.at(0, -0.14, 1, (p) => p.poly(i % 2 ? plan.brass : plan.parts[wrap(i / 2, plan.parts.length)], [[-0.032, -0.09], [0, i % 2 ? -0.26 : -0.21], [0.032, -0.09]]), (i / 12) * TAU);
    pen.ball(color, 0, -0.14, 0.11);
    pen.ball(plan.brass, 0, -0.14, 0.06);
    pen.disc(plan.cloud, -0.018, -0.16, 0.018);
    for (const [x, y] of [[-0.3, -0.28], [0.3, -0.22], [0.26, -0.42]]) for (const turn of [0, Math.PI / 2]) pen.at(x, y, 1, (p) => p.facet(plan.fire, [0, -0.045], [0.01, 0], [0, 0.045], [-0.01, 0]), turn);
    engineer(pen, plan, rand, -0.46, FLOOR, { ...STANCES.stand, hands: [[0.02, -0.68], [0.07, -0.66]], face: 1, mood: 'laugh' });
    if (full) engineer(pen, plan, rand, 0.46, FLOOR, 'point', { mirror: true, mood: 'open' });
  },
  (pen, plan, rand, color, full) => {
    // Bellows and pressure
    const { look } = plan;
    pipe(pen, plan, plan.steel, [[-0.46, 0], [-0.24, 0]], 0.05, false);
    pipe(pen, plan, plan.steel, [[0.46, 0], [0.2, 0]], 0.05, false);
    pen.box(plan.brass, -0.28, -0.16, 0.5, 0.05, 0.01);
    for (let i = 0; i < 5; i++) {
      const y = -0.11 + i * 0.066;
      pen.poly(i % 2 ? deep(look, color, 0.2) : color, [[-0.2, y], [0.14, y], [0.2, y + 0.033], [0.14, y + 0.066], [-0.2, y + 0.066], [-0.26, y + 0.033]]);
    }
    pen.box(plan.brass, -0.28, 0.22, 0.5, 0.05, 0.01);
    legs(pen, plan, [-0.22, 0.16], 0.27);
    pen.line(plan.line, 0.04, [-0.03, -0.16], [-0.03, -0.26]);
    pen.line(plan.steel, 0.022, [-0.03, -0.16], [-0.03, -0.26]);
    dial(pen, plan, -0.03, -0.32, 0.09, rand());
    engineer(pen, plan, rand, 0.42, FLOOR, { ...STANCES.reach, hands: [[0.24, -0.86], [0.3, -0.74]], mood: 'puff' }, { mirror: true, build: 1.3 });
    if (full) engineer(pen, plan, rand, -0.42, FLOOR, 'carry', { extra: { held: [null, drawing(plan)] } });
  },
  (pen, plan, rand, color, full) => {
    // The test cloud follows her home
    pipe(pen, plan, plan.steel, [[-0.46, 0], [-0.3, 0], [-0.2, -0.24], [0, -0.3], [0.2, -0.24], [0.3, 0], [0.46, 0]], 0.045);
    for (const x of [-0.12, 0.12]) flange(pen, plan, x, -0.285);
    engineer(pen, plan, rand, 0.2, FLOOR, 'walk', { mood: 'shut', extra: { held: [(p) => {
      p.box(color, -0.12, 0, 0.24, 0.17, 0.02);
      p.box(plan.brass, -0.04, -0.03, 0.08, 0.035, 0.01);
    }, null] } });
    cloud(pen, plan, 0, -0.2, 0, 0.36);
    for (const s of [-1, 1]) pen.disc(plan.line, -0.19 + s * 0.035, 0, 0.011);
    pen.arc(plan.line, 0.009, -0.19, 0.015, 0.018, 0.1 * Math.PI, 0.9 * Math.PI);
    for (const [x, y] of [[-0.3, 0.14], [-0.22, 0.18], [-0.14, 0.13], [-0.26, 0.25], [-0.17, 0.27]]) pen.line(plan.water, 0.018, [x, y], [x - 0.014, y + 0.045]);
    pen.disc(plan.water, -0.22, FLOOR - 0.01, 0.13, 0.018);
    if (full) engineer(pen, plan, rand, 0.48, FLOOR, 'wave', { mirror: true }, 0.36);
  },
];

// scheme-mode: semantic — bg is the paper of the manual, foregrounds for enamel, brass and clothes
export const cloudMachineManual: PatternGenerator = {
  name: 'cloud-machine-manual',
  displayName: 'Cloud Machine Manual',
  description:
    'How a cloud is made, in one clear drawing: a kettle cut open, a sheep, a wheel to run in, a man who blows, a tube with a knot. A test cloud follows the engineer home, and part seven is only there because it looks good.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const machineSize = getParam(options, paramDefs, 'machineSize');
    const pipes = getParam(options, paramDefs, 'pipes');
    const engineers = getParam(options, paramDefs, 'engineers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.42, 72);
    const [slideX, slideY, paperRoll] = rolls(forkRand(rand), 3);
    const stationOf = dealer(forkRand(rand), STATIONS.length);
    const shapeOf = dealer(forkRand(rand), SHAPES.length);
    const [stationAt, jointAt] = [forkPlaces(rand), forkPlaces(rand)];

    const blue = look.single ? look.brights[0] : nearestHue(look.brights, 210);
    const paper = lerpColor(bg, night ? blue : pick(look.brights, paperRoll), night ? 0.22 : 0.1);
    const plan: Plan = {
      look,
      paper,
      line: night ? lerpColor(ink, bg, 0.3) : ink,
      steel: night ? lerpColor(ink, pale, 0.6) : lerpColor(pale, ink, 0.32),
      brass: near(look, 44, night ? 0.72 : 0.68),
      parts: look.brights.map((color) => toned(look, color, night ? 0.6 : 0.52)),
      water: toned(look, blue, 0.6),
      fire: look.single ? toned(look, blue, 0.5) : near(look, 12, 0.56),
      cloud: pale,
      shade: lerpColor(pale, blue, 0.36),
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.5, 1.4];
    const [offX, offY] = [(slideX - 0.5) * across, 0.08 + (slideY - 0.5) * 0.5];

    // Squared paper
    pen.flat(paper, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const grid = lerpColor(paper, night ? pale : ink, night ? 0.1 : 0.08);
    for (const i of span(-halfX, halfX, 0.175, offX)) pen.line(grid, i % 4 ? 0.005 : 0.011, [offX + i * 0.175, -halfY - 0.1], [offX + i * 0.175, halfY + 0.1]);
    for (const j of span(-halfY, halfY, 0.175, offY)) pen.line(grid, j % 4 ? 0.005 : 0.011, [-halfX - 0.1, offY + j * 0.175], [halfX + 0.1, offY + j * 0.175]);

    for (const row of span(-halfY, halfY, down, offY)) {
      const port = offY + row * down;
      if (port - 1 > halfY || port + 0.6 < -halfY) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const cols = span(-halfX, halfX, across, shift);
      const floor = port + FLOOR;
      pen.box(lerpColor(paper, plan.parts[wrap(row, plan.parts.length)], 0.5), -halfX - 0.1, floor, halfX * 2 + 0.2, 0.055);
      for (const i of span(-halfX, halfX, 0.12, shift)) pen.line(plan.line, 0.009, [shift + i * 0.12, floor + 0.055], [shift + i * 0.12 + 0.05, floor]);

      for (const col of cols) {
        // Between two stations the pipe has a branch, and there the clouds come out
        const x = shift + (col + 0.5) * across;
        const [kind, tint, side, size, extra] = rolls(jointAt(row, col), 5);
        const color = pick(plan.parts, tint);
        const [a, b] = [x - across / 2 + 0.44 * machineSize, x + across / 2 - 0.44 * machineSize];
        const mouth = port - 0.3;
        pipe(pen, plan, color, [[x, port], [x, mouth]], 0.045, false);
        if (kind > pipes) pipe(pen, plan, color, [[a, port], [b, port]], 0.05, false);
        else if (kind < pipes * 0.36) {
          // The knot
          pipe(pen, plan, color, [[a, port], [x - 0.12, port + 0.02], [x + 0.1, port + 0.14], [x + 0.04, port + 0.27], [x - 0.09, port + 0.24], [x - 0.12, port + 0.12]], 0.045);
          pipe(pen, plan, color, [[x - 0.12, port + 0.125], [x - 0.05, port + 0.03], [x + 0.1, port], [b, port]], 0.045);
        } else if (kind < pipes * 0.68) {
          pipe(pen, plan, color, [[a, port], [x - 0.19, port + 0.02], [x - 0.15, port + 0.17], [x, port + 0.22], [x + 0.15, port + 0.17], [x + 0.19, port + 0.02], [b, port]], 0.045);
          pipe(pen, plan, plan.steel, [[x, port + 0.18], [x, port]], 0.03, false);
        } else {
          pipe(pen, plan, color, [[a, port], [b, port]], 0.05, false);
          valve(pen, plan, x - 0.13, port, 0.07, plan.fire, tint * 3);
          pen.line(plan.line, 0.03, [x + 0.14, port + 0.05], [x + 0.14, port + 0.1]);
          dial(pen, plan, x + 0.14, port + 0.15, 0.075, size);
        }
        flange(pen, plan, a, port);
        flange(pen, plan, b, port);
        flange(pen, plan, x, port - 0.09, true);
        // Horn and cloud
        cloud(pen, plan, shapeOf(col + row * 3), x, mouth - 0.33, 0.62 + size * 0.1, side < 0.5);
        pen.form(plan.brass, (c) => {
          c.moveTo(x - 0.045, mouth + 0.06);
          c.quadraticCurveTo(x - 0.05, mouth - 0.05, x - 0.15, mouth - 0.09);
          c.lineTo(x + 0.15, mouth - 0.09);
          c.quadraticCurveTo(x + 0.05, mouth - 0.05, x + 0.045, mouth + 0.06);
          c.closePath();
        });
        for (const [dx, dy, r] of [[-0.07, -0.1, 0.05], [0.05, -0.11, 0.06], [0, -0.14, 0.045]]) pen.disc(plan.cloud, x + dx, mouth + dy, r);
        if (extra < 0.6) arrow(pen, x + (side < 0.5 ? 0.17 : -0.17), mouth + 0.12, 0.2, -Math.PI / 2, plan.fire);
      }
      for (const col of cols) {
        const own = stationAt(row, col);
        const [tint, full, side, sign] = rolls(own, 4);
        const crew = forkRand(own);
        const color = pick(plan.parts, tint);
        const station = stationOf(col + row * 3);
        const x = shift + col * across;
        // Scaled about the floor, so the pipes still meet
        pen.at(x, port, 1, (spot) => {
          spot.at(0, 0, machineSize, (p) => STATIONS[station](p, plan, crew, color, full < engineers));
          for (const s of [-1, 1]) flange(spot, plan, s * 0.46 * machineSize, 0);
          if (machineSize < 1) spot.box(plan.steel, -0.42, FLOOR * machineSize, 0.84, FLOOR * (1 - machineSize));
          callout(spot, plan, [side < 0.5 ? -0.09 : 0.09, -0.13 * machineSize], [side < 0.5 ? -0.3 : 0.3, -0.56], color, Math.floor(sign * 4));
        });
      }
    }
    ctx.restore();
  },
};
