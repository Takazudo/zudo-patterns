import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boatSize', label: 'Boat Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cargo', label: 'Cargo and Spice Dust', min: 0.4, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'harbour', label: 'Harbour (quays between the boats)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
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

type Area = readonly [number, number, number, number];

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

type Weave = 'stripes' | 'bands' | 'checks' | 'dots' | 'diamonds' | 'zigzag' | 'scales' | 'triangles' | 'stars' | 'squares' | 'waves' | 'tartan' | 'flowers' | 'bricks' | 'steps' | 'eyes';
const WEAVES: readonly Weave[] = ['zigzag', 'diamonds', 'stripes', 'checks', 'scales', 'stars', 'triangles', 'dots', 'squares', 'waves', 'flowers', 'tartan', 'steps', 'eyes', 'bricks', 'bands'];

/** Fills an area with a woven or printed pattern. Clip it to the shape of the cloth. */
function weave(pen: Pen, kind: Weave, [x0, y0, x1, y1]: Area, base: string, second: string, third: string, step: number) {
  const { ctx } = pen;
  const s = Math.max(step, 5 / pen.pixel);
  pen.flat(base, x0, y0, x1 - x0, y1 - y0);
  const [cols, rows] = [Math.ceil((x1 - x0) / s), Math.ceil((y1 - y0) / s)];
  const cells = (color: string, draw: (x: number, y: number, i: number, j: number) => void, test: (i: number, j: number) => boolean = () => true) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let j = 0; j < rows; j++) for (let i = -1; i <= cols; i++) if (test(i, j)) draw(x0 + (i + 0.5) * s, y0 + (j + 0.5) * s, i, j);
    ctx.fill();
  };
  const odd = (i: number, j: number) => (i + j) % 2 === 0;
  const shape = (x: number, y: number, ...points: Dot[]) => {
    points.forEach(([dx, dy], i) => (i ? ctx.lineTo(x + dx * s, y + dy * s) : ctx.moveTo(x + dx * s, y + dy * s)));
    ctx.closePath();
  };
  const round = (x: number, y: number, r: number) => {
    ctx.moveTo(x + r * s, y);
    ctx.arc(x, y, r * s, 0, TAU);
  };
  if (kind === 'stripes') for (let i = 0; i < cols; i++) pen.flat(i % 3 ? second : third, x0 + (i + 0.25) * s, y0, s * (i % 3 ? 0.5 : 0.22), y1 - y0);
  else if (kind === 'bands') for (let j = 0; j < rows; j++) pen.flat(j % 3 ? second : third, x0, y0 + (j + 0.25) * s, x1 - x0, s * (j % 3 ? 0.5 : 0.22));
  else if (kind === 'checks') {
    cells(second, (x, y) => ctx.rect(x - s / 2, y - s / 2, s, s), odd);
    cells(third, (x, y) => round(x, y, 0.17), odd);
  } else if (kind === 'dots') cells(second, (x, y, i) => round(x, y, i % 2 ? 0.3 : 0.17));
  else if (kind === 'diamonds') {
    cells(second, (x, y) => shape(x, y, [0, -0.95], [0.95, 0], [0, 0.95], [-0.95, 0]), (i, j) => odd(i, j) && j % 2 === 0);
    cells(third, (x, y) => shape(x, y, [0, -0.45], [0.45, 0], [0, 0.45], [-0.45, 0]), (i, j) => odd(i, j) && j % 2 === 0);
    cells(third, (x, y) => shape(x, y, [0, -0.3], [0.3, 0], [0, 0.3], [-0.3, 0]), (i, j) => odd(i, j) && j % 2 !== 0);
  } else if (kind === 'zigzag' || kind === 'waves') for (let j = -1; j <= rows; j++) pen.stroke(j % 2 ? second : third, s * (j % 2 ? 0.4 : 0.22), (c) => {
    for (let i = -1; i <= cols + 1; i++) {
      const [x, y] = [x0 + i * s, y0 + (j + (i % 2 ? 0.25 : 0.8)) * s];
      if (i < 0) c.moveTo(x, y);
      else if (kind === 'zigzag') c.lineTo(x, y);
      else c.bezierCurveTo(x - s / 2, y0 + (j + (i % 2 ? 0.8 : 0.25)) * s, x - s / 2, y, x, y);
    }
  });
  else if (kind === 'scales') for (let j = 0; j <= rows * 2 + 1; j++) for (let i = -1; i <= cols; i++) {
    const [x, y] = [x0 + (i + (j % 2 ? 0.5 : 0)) * s, y0 + j * s * 0.5];
    pen.disc(third, x, y, s * 0.52);
    pen.disc(j % 4 < 2 ? second : base, x, y, s * 0.4);
    if (pen.pixel * s > 12) pen.disc(third, x, y, s * 0.18);
  }
  else if (kind === 'triangles') {
    cells(second, (x, y) => shape(x, y, [-0.5, 0.5], [0, -0.5], [0.5, 0.5]));
    cells(third, (x, y) => shape(x, y, [-0.18, 0.5], [0, 0.12], [0.18, 0.5]));
  } else if (kind === 'stars') {
    const star = (r: number, inner: number): Dot[] => Array.from({ length: 16 }, (_, k) => polar(k % 2 ? inner : r, (k / 16) * TAU));
    cells(second, (x, y) => shape(x, y, ...star(0.98, 0.7)), (i, j) => i % 2 === 0 && j % 2 === 0);
    cells(third, (x, y) => shape(x, y, ...star(0.52, 0.32)), (i, j) => i % 2 === 0 && j % 2 === 0);
    cells(second, (x, y) => shape(x, y, [0, -0.4], [0.4, 0], [0, 0.4], [-0.4, 0]), (i, j) => i % 2 !== 0 && j % 2 !== 0);
  } else if (kind === 'squares') {
    cells(second, (x, y) => ctx.rect(x - s * 0.8, y - s * 0.8, s * 1.6, s * 1.6), (i, j) => i % 2 === 0 && j % 2 === 0);
    cells(base, (x, y) => ctx.rect(x - s * 0.5, y - s * 0.5, s, s), (i, j) => i % 2 === 0 && j % 2 === 0);
    cells(third, (x, y) => ctx.rect(x - s * 0.26, y - s * 0.26, s * 0.52, s * 0.52), (i, j) => i % 2 === 0 && j % 2 === 0);
  } else if (kind === 'tartan') {
    for (let i = 0; i < cols; i += 2) pen.flat(withAlpha(second, 0.6), x0 + i * s, y0, s, y1 - y0);
    for (let j = 0; j < rows; j += 2) pen.flat(withAlpha(second, 0.6), x0, y0 + j * s, x1 - x0, s);
    for (let i = 1; i < cols; i += 2) pen.flat(third, x0 + (i + 0.42) * s, y0, s * 0.16, y1 - y0);
    for (let j = 1; j < rows; j += 2) pen.flat(third, x0, y0 + (j + 0.42) * s, x1 - x0, s * 0.16);
  } else if (kind === 'flowers') {
    cells(second, (x, y) => {
      for (let k = 0; k < 5; k++) round(x + Math.cos(k * 1.257) * s * 0.42, y + Math.sin(k * 1.257) * s * 0.42, 0.32);
    }, (i, j) => odd(i, j) && j % 2 === 0);
    cells(third, (x, y) => round(x, y, 0.26), (i, j) => odd(i, j) && j % 2 === 0);
    cells(third, (x, y) => round(x, y, 0.15), (i, j) => odd(i, j) && j % 2 !== 0);
  } else if (kind === 'bricks') cells(second, (x, y, _, j) => ctx.roundRect(x - s * 0.9 + (j % 2) * s, y - s * 0.38, s * 1.8, s * 0.76, s * 0.12), (i) => i % 2 === 0);
  else if (kind === 'steps') {
    cells(second, (x, y) => {
      ctx.rect(x - s, y - s * 0.34, s * 2, s * 0.68);
      ctx.rect(x - s * 0.34, y - s, s * 0.68, s * 2);
    }, (i, j) => (i + j) % 4 === 0 && j % 2 === 0);
    cells(third, (x, y) => ctx.rect(x - s * 0.3, y - s * 0.3, s * 0.6, s * 0.6), (i, j) => (i + j) % 4 === 0 && j % 2 === 0);
    cells(third, (x, y) => ctx.rect(x - s * 0.4, y - s * 0.4, s * 0.8, s * 0.8), (i, j) => Math.abs(i + j) % 4 === 2 && j % 2 === 0);
  } else if (kind === 'eyes') {
    cells(second, (x, y) => {
      ctx.moveTo(x + s * 0.95, y);
      ctx.ellipse(x, y, s * 0.95, s * 0.46, 0, 0, TAU);
    }, (i, j) => odd(i, j));
    cells(third, (x, y) => round(x, y, 0.27), (i, j) => odd(i, j));
  }
}

/** Three colours for one cloth that can be told apart: base, figure and small figure */
function clothColors(look: Look, colors: readonly string[], roll: number, behind?: string): [string, string, string] {
  const from = Math.floor(roll * colors.length);
  const turned = [...colors.slice(from), ...colors.slice(0, from)];
  const base = behind ? distinct(behind, [...turned, look.pale, look.ink], 70) : turned[0];
  const second = distinct(base, [...(roll * 7.3 % 1 < 0.4 ? [look.pale] : []), ...turned.slice(1), look.pale, look.ink], 110);
  const third = distinct(second, [...turned.slice(2), look.pale, look.ink].filter((color) => color !== base), 90);
  return [base, second, third];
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

/** A cat that sits, one unit tall, from the front */
function sittingCat(pen: Pen, color: string, mark: string, mood: 'calm' | 'sleep' = 'calm') {
  const { look } = pen;
  const dark = distinct(color, [look.ink, look.pale], 110);
  pen.limb(color, [[0.2, -0.06], [0.46, -0.06], [0.44, -0.36]], [0.055, 0.055, 0.04]);
  pen.blob(color, [[-0.26, 0], [-0.27, -0.26], [-0.15, -0.55], [0.15, -0.55], [0.27, -0.26], [0.26, 0]]);
  pen.disc(mark, 0, -0.22, 0.1, 0.17);
  for (const s of [-1, 1]) pen.poly(color, [[s * 0.23, -0.68], [s * 0.24, -1], [s * 0.05, -0.86]]);
  pen.ball(color, 0, -0.68, 0.26, 0.215);
  for (const s of [-1, 1]) {
    if (mood === 'sleep') pen.arc(dark, 0.025, s * 0.1, -0.71, 0.045, 0.1 * Math.PI, 0.9 * Math.PI);
    else pen.disc(dark, s * 0.1, -0.7, 0.03, 0.04);
    pen.line(dark, 0.012, [s * 0.12, -0.61], [s * 0.3, -0.63]);
    pen.disc(color, s * 0.09, -0.03, 0.07, 0.04);
  }
  pen.poly(mark, [[-0.03, -0.64], [0.03, -0.64], [0, -0.6]], 0.01);
}

interface Harbour {
  look: Look;
  sea: string;
  wood: string;
  sack: string;
  stone: string;
  /** Turmeric, chilli, cinnamon, cardamom and what else the palette has */
  spices: string[];
  cloths: string[];
  gold: string;
  cargo: number;
}

// ── Cargo ─────────

function heap(pen: Pen, color: string, x: number, y: number, w: number, h: number) {
  const { look } = pen;
  pen.form(color, (c) => {
    c.moveTo(x - w / 2, y);
    c.quadraticCurveTo(x - w * 0.16, y - h * 0.62, x - w * 0.05, y - h * 0.95);
    c.quadraticCurveTo(x, y - h * 1.06, x + w * 0.05, y - h * 0.95);
    c.quadraticCurveTo(x + w * 0.18, y - h * 0.6, x + w / 2, y);
    c.closePath();
  });
  pen.facet(light(look, color, 0.32), [x - w * 0.36, y - h * 0.06], [x - w * 0.03, y - h * 0.9], [x - w * 0.12, y - h * 0.06]);
  if (pen.pixel > 90) for (const [dx, dy] of [[0.12, 0.2], [0.2, 0.1], [0.06, 0.42], [0.26, 0.24], [0.02, 0.14]]) pen.disc(deep(look, color, 0.3), x + w * dx, y - h * dy, 0.007);
}

/** An open sack with a rolled rim */
function sack(pen: Pen, port: Harbour, color: string, x: number, y: number, w: number) {
  const { look, sack: jute } = port;
  heap(pen, color, x, y - w * 0.68, w * 0.86, w * 0.52);
  pen.blob(jute, [[x - w * 0.45, y - w * 0.7], [x + w * 0.45, y - w * 0.7], [x + w * 0.54, y - w * 0.25], [x + w * 0.42, y], [x - w * 0.42, y], [x - w * 0.54, y - w * 0.25]]);
  pen.limb(light(look, jute, 0.3), [[x - w * 0.42, y - w * 0.7], [x, y - w * 0.64], [x + w * 0.42, y - w * 0.7]], [w * 0.08, w * 0.09, w * 0.08]);
  pen.disc(color, x, y - w * 0.3, w * 0.12);
}

function jar(pen: Pen, port: Harbour, color: string, x: number, y: number, h: number, kind: number) {
  const { look } = port;
  const trace = (c: Ctx) => traceSmooth(c, [[x - h * 0.16, y - h * 0.94], [x + h * 0.16, y - h * 0.94], [x + h * 0.2, y - h * 0.8], [x + h * 0.4, y - h * 0.5], [x + h * 0.2, y], [x - h * 0.2, y], [x - h * 0.4, y - h * 0.5], [x - h * 0.2, y - h * 0.8]]);
  pen.form(color, trace);
  const [, b, c] = clothColors(look, port.cloths, (kind * 0.37) % 1);
  pen.clip(trace, () => weave(pen, pick(WEAVES, (kind * 0.29) % 1), [x - h * 0.42, y - h * 0.66, x + h * 0.42, y - h * 0.3], color, distinct(color, [b, look.pale], 90), distinct(color, [c, look.ink], 90), h * 0.17));
  pen.box(port.sack, x - h * 0.2, y - h * 1.04, h * 0.4, h * 0.13, h * 0.04);
}

/** Rolls of cinnamon, tied together */
function cinnamon(pen: Pen, port: Harbour, x: number, y: number, w: number, layers: number) {
  const { look } = port;
  const bark = look.single ? toned(look, look.brights[0], 0.5) : toned(look, near(look, 20, 0.44), 0.44);
  for (let j = 0; j < layers; j++) {
    const wide = w * (1 - j * 0.16);
    const [x0, y0] = [x - wide / 2, y - j * 0.052];
    pen.box(bark, x0, y0 - 0.055, wide, 0.055, 0.025);
    pen.line(light(look, bark, 0.4), 0.009, [x0 + 0.03, y0 - 0.034], [x0 + wide - 0.05, y0 - 0.034]);
    pen.ball(light(look, bark, 0.3), x0 + wide - 0.022, y0 - 0.028, 0.02, 0.025);
    pen.disc(deep(look, bark, 0.5), x0 + wide - 0.022, y0 - 0.028, 0.008, 0.012);
  }
  for (const s of [-0.26, 0.2]) pen.line(port.gold, 0.02, [x + w * s, y], [x + w * s, y - layers * 0.052]);
}

/** The cloud that makes them all sneeze */
function dust(pen: Pen, port: Harbour, color: string, x: number, y: number, size: number, way: number) {
  const { look } = port;
  const soft = lerpColor(color, look.pale, 0.25);
  const puffs = [[0, 0, 0.05], [0.09, -0.03, 0.075], [0.2, -0.07, 0.1], [0.32, -0.02, 0.075], [0.2, 0.05, 0.08], [0.4, -0.1, 0.04]] as const;
  pen.form(soft, (c) => {
    for (const [dx, dy, r] of puffs) {
      c.moveTo(x + (dx + r) * size * way, y + dy * size);
      c.ellipse(x + dx * size * way, y + dy * size, r * size, r * size, 0, way > 0 ? 0 : Math.PI, way > 0 ? TAU : Math.PI * 3);
    }
  });
  for (const [dx, dy, r] of puffs) pen.disc(soft, x + dx * size * way, y + dy * size, r * size);
  pen.arc(deep(look, soft, 0.35), 0.012, x + 0.2 * size * way, y - 0.05 * size, 0.045 * size, 2.6, 5.6);
  for (const [dx, dy] of [[0.46, 0.02], [0.52, -0.08], [0.44, -0.2], [0.3, -0.2]]) pen.disc(color, x + dx * size * way, y + dy * size, 0.013);
}

const scales = (port: Harbour) => (p: Pen) => {
  const { look, gold } = port;
  p.line(gold, 0.03, [0, 0], [0, -0.16]);
  p.line(gold, 0.028, [-0.27, -0.12], [0.27, -0.2]);
  for (const [x, y, color] of [[-0.27, -0.12, look.ink], [0.27, -0.2, gold]] as const) {
    p.line(gold, 0.011, [x, y], [x - 0.11, y + 0.24]);
    p.line(gold, 0.011, [x, y], [x + 0.11, y + 0.24]);
    p.disc(color, x, y + 0.23, 0.085, 0.07);
    p.form(gold, (c) => c.ellipse(x, y + 0.24, 0.135, 0.075, 0, 0, Math.PI));
  }
};

function parrot(pen: Pen, port: Harbour, x: number, y: number, size: number) {
  const { look } = port;
  const green = near(look, 135, 0.52);
  const red = distinct(green, [near(look, 5, 0.52), look.pale], 90);
  pen.at(x, y, size, (p) => {
    p.poly(near(look, 215, 0.45), [[-0.12, -0.2], [-0.42, 0.42], [-0.26, 0.4], [0.02, -0.1]]);
    p.blob(green, [[-0.1, -0.7], [0.14, -0.68], [0.24, -0.4], [0.08, 0], [-0.18, -0.06], [-0.24, -0.4]]);
    p.blob(deep(look, green, 0.25), [[-0.1, -0.5], [0.02, -0.4], [-0.1, -0.06], [-0.28, 0.02], [-0.26, -0.3]]);
    p.ball(red, 0.05, -0.72, 0.19, 0.18);
    p.blob(port.gold, [[0.18, -0.84], [0.36, -0.74], [0.34, -0.54], [0.24, -0.62], [0.16, -0.64]]);
    p.disc(look.pale, 0.07, -0.76, 0.06);
    p.disc(look.ink, 0.085, -0.76, 0.035);
  });
}

// ── People ─────────

function sailor(pen: Pen, port: Harbour, rand: Rand, x: number, y: number, stance: Stance | Pose, role: Role = {}, size = 0.42) {
  const [hatRoll, robeRoll] = rolls(rand, 2);
  who(pen, rand, x, y, size, stance, {
    hat: hatRoll < 0.34 ? 'turban' : hatRoll < 0.58 ? 'veil' : hatRoll < 0.68 ? 'scarf' : 'none',
    legs: robeRoll < 0.5 ? 'robe' : robeRoll < 0.75 ? 'skirt' : 'trousers',
    cloth: 1 + Math.floor(robeRoll * 37) % 4,
    behind: port.sea,
    colors: port.cloths,
    ...role,
  });
}
const onHead = (draw: (pen: Pen) => void): Extras => ({ head: (head) => head.at(0, -1.02, 9.4, draw, 0, false, 0.03) });
const sneeze: Pose = { ...STANCES.stand, hip: [-0.05, -0.46], neck: [0.09, -0.75], hands: [[0.14, -0.86], [0.17, -0.8]], face: 1, mood: 'shut', nod: 0.2 };

// ── What is in a boat. The deck is y = 0 and about 1 wide. ─────────

type Load = (pen: Pen, port: Harbour, rand: Rand, spice: (k: number) => string) => void;

const LOADS: readonly Load[] = [
  (pen, port, rand, spice) => {
    // Open sacks, and the first sneeze
    for (let i = 0; i < 4; i++) sack(pen, port, spice(i), 0.02 + i * 0.15, 0.07, 0.17);
    sailor(pen, port, rand, -0.3, 0.06, sneeze);
    dust(pen, port, spice(0), -0.13, -0.34, 0.75 + port.cargo * 0.35, 1);
  },
  (pen, port, rand, spice) => {
    // Pepper against gold
    sack(pen, port, port.look.ink, -0.42, 0.07, 0.2);
    heap(pen, spice(1), 0.42, 0.07, 0.3, 0.24);
    sailor(pen, port, rand, -0.16, 0.06, { ...STANCES.point, hands: [[-0.12, -0.5], [0.3, -0.74]], mood: 'puff' }, { hat: 'turban', legs: 'robe', style: 6, build: 1.35, extra: { held: [null, scales(port)] } }, 0.46);
    sailor(pen, port, rand, 0.22, 0.06, 'akimbo', { mirror: true, face: 1, mood: 'open' });
  },
  (pen, port, rand, spice) => {
    // The parrot knows the prices
    for (const [i, x] of [-0.4, 0.38].entries()) heap(pen, spice(i), x, 0.07, 0.36, 0.3);
    sailor(pen, port, rand, -0.06, 0.06, 'wave', { mood: 'open', legs: 'robe' });
    parrot(pen, port, 0.14, -0.4, 0.27);
  },
  (pen, port, rand) => {
    // Full of cinnamon and children
    for (const [i, x] of [-0.34, -0.12, 0.12, 0.34].entries()) sailor(pen, port, rand, x, -0.05 - (i % 2) * 0.05, i % 2 ? 'wave' : 'lift', { child: true, mood: 'laugh', hat: i === 2 ? 'turban' : 'none', legs: 'shorts' }, 0.44);
    cinnamon(pen, port, -0.22, 0.05, 0.46, 3);
    cinnamon(pen, port, 0.24, 0.05, 0.48, 4);
  },
  (pen, port, rand, spice) => {
    // Jars, and somebody who counts them again
    for (let i = 0; i < 4; i++) jar(pen, port, port.cloths[wrap(i * 2 + Math.floor(rand() * 5), port.cloths.length)], -0.02 + i * 0.16, 0.08, 0.27 - (i % 2) * 0.05, i * 3 + 1);
    sailor(pen, port, rand, -0.3, 0.06, 'point', { hat: 'turban' });
    void spice;
  },
  (pen, port, rand, spice) => {
    // This cat was white
    const { look } = port;
    heap(pen, spice(0), 0.2, 0.08, 0.72, 0.3);
    pen.at(0.22, -0.13, 0.27, (cat) => sittingCat(cat, spice(0), light(look, spice(0), 0.5)));
    for (const [x, y] of [[0.06, -0.3], [0.38, -0.34], [0.42, -0.2], [0.02, -0.18]]) pen.disc(light(look, spice(0), 0.3), x, y, 0.016);
    sailor(pen, port, rand, -0.33, 0.06, { ...STANCES.wave, hands: [[-0.1, -0.92], [0.1, -0.92]], mood: 'open' }, { hat: 'none' });
  },
  (pen, port, rand, spice) => {
    // Baskets, and a woman who calls
    const { look } = port;
    for (const [i, x] of [-0.36, -0.14, 0.36].entries()) {
      heap(pen, spice(i), x, -0.06, 0.18, 0.15);
      pen.poly(port.sack, [[x - 0.11, -0.07], [x + 0.11, -0.07], [x + 0.08, 0.08], [x - 0.08, 0.08]]);
      for (const y of [-0.03, 0.02]) pen.line(deep(look, port.sack, 0.35), 0.011, [x - 0.1, y], [x + 0.1, y]);
    }
    sailor(pen, port, rand, 0.12, 0.06, { ...STANCES.point, hands: [[0.12, -0.8], [0.3, -0.98]], mood: 'open' }, { hat: 'veil', legs: 'robe', build: 1.2 });
  },
];

/** A curved hull with a painted band and an eye. Its middle lies at (0, 0), the water at y = 0.17. */
function hull(pen: Pen, port: Harbour, tint: number, draw: () => void, sail: () => void) {
  const { look, wood } = port;
  const [a, b, c] = clothColors(look, port.cloths, tint, port.sea);
  pen.blob(deep(look, wood, 0.5), [[-0.62, -0.08], [0, 0.02], [0.62, -0.08], [0.4, 0.14], [-0.4, 0.14]]);
  sail();
  draw();
  const trace = (g: Ctx) => {
    g.moveTo(-0.8, -0.3);
    g.quadraticCurveTo(-0.62, 0.03, 0, 0.05);
    g.quadraticCurveTo(0.62, 0.03, 0.84, -0.34);
    g.quadraticCurveTo(0.76, 0.3, 0.36, 0.32);
    g.lineTo(-0.36, 0.32);
    g.quadraticCurveTo(-0.72, 0.28, -0.8, -0.3);
    g.closePath();
  };
  pen.form(wood, trace);
  pen.clip(trace, () => {
    const curve = (y: number): Dot[] => [[-0.86, -0.34 + y], [-0.5, -0.03 + y], [0, 0.05 + y], [0.5, -0.03 + y], [0.88, -0.38 + y]];
    pen.curve(a, 0.13, curve(0.06));
    if (pen.pixel > 50) for (let i = -15; i <= 15; i++) {
      const x = i * 0.052;
      const y = 0.111 - Math.abs(x) ** 2.2 * 0.42;
      pen.facet(i % 2 ? b : c, [x, y - 0.045], [x + 0.024, y], [x, y + 0.045], [x - 0.024, y]);
    }
    for (const y of [0.17, 0.225]) pen.curve(deep(look, wood, 0.42), 0.011, curve(y));
  });
  pen.curve(look.single ? look.pale : port.gold, 0.026, [[-0.79, -0.28], [-0.5, -0.02], [0, 0.055], [0.5, -0.02], [0.83, -0.32]]);
  pen.ball(b, 0.84, -0.35, 0.035);
  pen.ball(b, -0.8, -0.31, 0.03);
  // Eye of the boat
  pen.ball(look.pale, 0.6, 0.075, 0.062, 0.043, -0.45);
  pen.disc(look.ink, 0.612, 0.072, 0.024);
}

/** A slanted sail of cloths that were at hand */
function sailCloth(pen: Pen, port: Harbour, rand: Rand, x: number) {
  const { look } = port;
  const [tint, kindA, kindB, big] = rolls(rand, 4);
  const [a, b, c] = clothColors(look, port.cloths, tint, port.sea);
  const [d, e, f] = clothColors(look, port.cloths, (tint + 0.43) % 1, a);
  pen.box(port.wood, x - 0.018, -0.86, 0.036, 0.9, 0.01);
  const trace = (g: Ctx) => {
    g.moveTo(x - 0.46, -0.5);
    g.quadraticCurveTo(x - 0.06, -0.78, x + 0.32, -1.12);
    g.quadraticCurveTo(x + 0.52, -0.72, x + 0.38, -0.36);
    g.quadraticCurveTo(x, -0.28, x - 0.46, -0.5);
    g.closePath();
  };
  pen.form(a, trace);
  pen.clip(trace, () => {
    weave(pen, pick(WEAVES, kindA), [x - 0.5, -1.14, x + 0.56, -0.26], a, b, c, 0.085);
    // Patches
    const patch = (px: number, py: number, w: number, h: number, kind: Weave, colors: readonly [string, string, string]) => {
      pen.at(px, py, 1, (p) => {
        p.box(colors[0], 0, 0, w, h);
        p.clip((g) => g.rect(0, 0, w, h), () => weave(p, kind, [0, 0, w, h], ...colors, 0.055));
        for (let i = 0; i < 5; i++) {
          p.line(look.pale, 0.008, [w * (0.1 + i * 0.2), -0.014], [w * (0.1 + i * 0.2), 0.014]);
          p.line(look.pale, 0.008, [w * (0.1 + i * 0.2), h - 0.014], [w * (0.1 + i * 0.2), h + 0.014]);
        }
      }, -0.18);
    };
    patch(x + 0.12, -0.78, 0.22, 0.19, pick(WEAVES, kindB), [d, e, f]);
    if (big < 0.6) patch(x - 0.2, -0.5, 0.17, 0.15, pick(WEAVES, 1 - kindB), [e, d, f]);
  });
  pen.limb(port.wood, [[x - 0.5, -0.49], [x - 0.06, -0.8], [x + 0.36, -1.17]], [0.013, 0.018, 0.012]);
  for (const [dx, y] of [[-0.44, -0.48], [0.38, -0.36]]) pen.line(port.sack, 0.009, [x + dx, y], [x + dx * 1.4, -0.08]);
}

// scheme-mode: semantic — bg tints the sea, foregrounds for spices, cloth and boats
export const spiceBoatHarbour: PatternGenerator = {
  name: 'spice-boat-harbour',
  displayName: 'Spice Boat Harbour',
  description:
    'The spice boats come in and the whole harbour sneezes: open sacks, a cat that is yellow now, pepper weighed against gold, a parrot who knows the prices, and one boat full of cinnamon and children.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boatSize = getParam(options, paramDefs, 'boatSize');
    const cargo = getParam(options, paramDefs, 'cargo');
    const harbour = getParam(options, paramDefs, 'harbour');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37, 62);
    const [slideX, slideY, seaRoll, spiceRoll] = rolls(forkRand(rand), 4);
    const loadOf = dealer(forkRand(rand), LOADS.length);
    const [boatAt, sailAt, quayAt] = [forkPlaces(rand), forkPlaces(rand), forkPlaces(rand)];

    const water = look.single ? look.brights[0] : nearestHue(look.brights, seaRoll < 0.7 ? 205 : 165);
    const sea = night ? toned(look, lerpColor(water, bg, 0.3), 0.36) : toned(look, lerpColor(water, bg, 0.3), 0.66);
    const warm = [near(look, 44, 0.74), near(look, 8, 0.52), near(look, 25, 0.5), near(look, 95, 0.55), near(look, 350, 0.62)];
    const port: Harbour = {
      look,
      sea,
      wood: toned(look, near(look, 22, 0.44), night ? 0.44 : 0.36),
      sack: lerpColor(pale, near(look, 34, 0.6), look.single ? 0.3 : 0.4),
      stone: night ? toned(look, lerpColor(bg, near(look, 30, 0.5), 0.35), 0.42) : lerpColor(pale, near(look, 30, 0.6), look.single ? 0.2 : 0.34),
      spices: look.single ? look.brights : warm,
      cloths: look.brights.map((color) => toned(look, color, night ? 0.62 : 0.5)),
      gold: lerpColor(near(look, 46, 0.8), pale, 0.15),
      cargo,
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.86 * boatSize, 0.98 * mix(1, boatSize, 0.6)];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    pen.flat(sea, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (const row of span(-halfY, halfY + 0.9, down, offY)) {
      const line = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5 + (wrap(row * 3, 5) - 2) * 0.07;
      const quay = wrap(row, 3) === 1;
      // Water in flat bands
      const tones = [0.16, 0, 0.1, 0.26].map((by) => lerpColor(sea, night ? pale : by > 0.2 ? ink : water, night ? by * 0.7 : by));
      tones.forEach((tone, k) => {
        const y = line - 0.42 + k * down * 0.25;
        pen.form(tone, (c) => {
          c.moveTo(-halfX - 0.1, y + 0.4);
          for (const i of span(-halfX, halfX, 0.3, shift + k * 0.13)) {
            const x = shift + k * 0.13 + i * 0.3;
            c.lineTo(Math.max(-halfX - 0.1, x), y);
            c.quadraticCurveTo(x + 0.15, y + 0.075, x + 0.3, y);
          }
          c.lineTo(halfX + 0.1, y + 0.4);
          c.closePath();
        }, 0);
        if (k % 2) for (const i of span(-halfX, halfX, 0.9, shift + k * 0.4)) {
          const x = shift + k * 0.4 + i * 0.9;
          pen.curve(lerpColor(sea, pale, night ? 0.4 : 0.75), 0.014, [[x, y + 0.13], [x + 0.09, y + 0.165], [x + 0.18, y + 0.13], [x + 0.27, y + 0.165], [x + 0.36, y + 0.13]]);
        }
      });

      const place = (draw: (x: number, own: Rand, col: number) => void, at = boatAt) => {
        for (const col of span(-halfX, halfX, across, shift)) draw(shift + col * across, at(row, col), col);
      };
      const moor = (x: number, own: Rand, col: number) => {
        const [tint, side, sailRoll, tilt, bob] = rolls(own, 5);
        const crew = forkRand(own);
        const spice = (k: number) => port.spices[wrap(col * 2 + k + Math.floor(spiceRoll * 5), port.spices.length)];
        // The boat lies in the water
        const y = line + 0.27 * boatSize;
        const w = boatSize * 1.1;
        pen.clip((c) => {
          c.moveTo(x - w, y);
          for (let i = 0; i < 9; i++) c.quadraticCurveTo(x - w + (i + 0.5) * (w / 4.5), y - 0.045, x - w + (i + 1) * (w / 4.5), y);
          c.lineTo(x + w, y - 3);
          c.lineTo(x - w, y - 3);
          c.closePath();
        }, () => pen.at(x, line + 0.02 + (bob - 0.5) * 0.08, boatSize * 1.02, (boat) => {
          hull(boat, port, tint, () => LOADS[loadOf(col + row * 2)](boat, port, crew, spice), () => {
            const cloth = sailAt(row, col);
            if (sailRoll < 0.62) sailCloth(boat, port, cloth, -0.05 + tilt * 0.12);
          });
        }, (tilt - 0.5) * 0.07, side < 0.45));
        for (const s of [-1, 1]) pen.curve(lerpColor(sea, pale, 0.7), 0.016, [[x + s * 0.5 * boatSize, y + 0.02], [x + s * 0.62 * boatSize, y - 0.015], [x + s * 0.74 * boatSize, y + 0.03], [x + s * 0.88 * boatSize, y]]);
      };
      if (quay) {
        // A pier of stone, with piles and goods
        place((x, own, col) => {
          const [there, kind, tint, crowd] = rolls(own, 4);
          if (there > harbour + 0.12) return moor(x, boatAt(row, col), col);
          const crew = forkRand(own);
          const w = across * 0.94;
          pen.at(x, line, 1, (pier) => {
            for (let i = 0; i < 5; i++) pier.box(deep(look, port.wood, 0.3), -w * 0.44 + i * w * 0.22 - 0.03, 0.16, 0.06, 0.24, 0.01);
            pier.box(port.stone, -w / 2, 0.0, w, 0.2, 0.02);
            for (let i = 0; i < 9; i++) pier.line(deep(look, port.stone, 0.24), 0.01, [-w / 2 + ((i + 0.6) * w) / 9.4, i % 2 ? 0.01 : 0.1], [-w / 2 + ((i + 0.6) * w) / 9.4, i % 2 ? 0.1 : 0.19]);
            pier.line(deep(look, port.stone, 0.24), 0.01, [-w / 2, 0.1], [w / 2, 0.1]);
            const spice = (k: number) => port.spices[wrap(col + k + Math.floor(tint * 5), port.spices.length)];
            const [a, b] = clothColors(look, port.cloths, tint, sea);
            const left = kind < 0.5 ? -1 : 1;
            // Stall with an awning
            const sx = left * w * 0.27;
            for (const s of [-0.3, 0.3]) pier.line(port.wood, 0.024, [sx + s, 0], [sx + s, -0.58]);
            for (const k of [-1, 0, 1]) heap(pier, spice(k + 2), sx + k * 0.17, -0.12, 0.19, 0.17);
            sailor(pier, port, crew, sx, -0.02, crowd < 0.5 ? 'wave' : 'akimbo', { hat: 'turban' }, 0.42);
            for (const k of [-1, 0, 1]) heap(pier, spice(k + 2), sx + k * 0.18, -0.1, 0.18, 0.13);
            pier.box(port.wood, sx - 0.31, -0.12, 0.62, 0.13, 0.01);
            for (let i = 0; i < 6; i++) pier.form(i % 2 ? b : a, (c) => {
              const [x0, step] = [sx - 0.36 + i * 0.12, 0.12];
              c.moveTo(x0 + 0.02 * (3 - i) * 0.4, -0.72);
              c.lineTo(x0 + step + 0.02 * (2 - i) * 0.4, -0.72);
              c.lineTo(x0 + step, -0.55);
              c.arc(x0 + step / 2, -0.55, step / 2, 0, Math.PI);
              c.closePath();
            });
            // Porters, the one who sneezes, and what waits on the stones
            sailor(pier, port, crew, -left * w * 0.12, 0.02, { ...STANCES.lift, face: 1, feet: [[-0.16, 0], [0.14, 0]] }, { mirror: left > 0, extra: onHead((p) => sack(p, port, spice(1), 0, 0, 0.36)) });
            sailor(pier, port, crew, -left * w * 0.39, 0.02, sneeze, { mirror: left > 0 });
            dust(pier, port, spice(3), -left * w * 0.39 - left * 0.16, -0.36, 0.5 + cargo * 0.2, -left);
            if (crowd < cargo) sack(pier, port, spice(0), -left * w * 0.26, 0.03, 0.17);
          });
        }, quayAt);
      } else place(moor);
    }
    ctx.restore();
  },
};
