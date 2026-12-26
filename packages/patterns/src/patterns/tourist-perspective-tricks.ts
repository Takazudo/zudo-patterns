import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'towerSize', label: 'Tower Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tricks', label: 'Tricks', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'tourists', label: 'Tourists', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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

type Species = 'bear' | 'fox' | 'cat' | 'rabbit' | 'mouse' | 'pig' | 'lion' | 'goat' | 'sheep' | 'cow' | 'dog' | 'monkey' | 'elephant' | 'frog' | 'badger' | 'penguin' | 'owl' | 'duck' | 'croc' | 'camel' | 'horse' | 'hen' | 'mongoose' | 'mole';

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
  bear: 'round', monkey: 'round', badger: 'round', lion: 'round', mongoose: 'round', mouse: 'big', fox: 'point', cat: 'point', pig: 'point', horse: 'point',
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

/** A bird on y = 0 that looks to the right, about one unit high */
function bird(pen: Pen, { base, wing, beak, kind = 'pigeon', mood = 'awake' }: { base: string; wing: string; beak: string; kind?: 'pigeon' | 'gull' | 'hen'; mood?: 'awake' | 'sleep' }) {
  const { look } = pen;
  for (const x of [-0.08, 0.1]) pen.line(beak, 0.05, [x, -0.3], [x, -0.02], [x + 0.12, 0]);
  if (kind === 'hen') pen.blob(wing, [[-0.4, -0.5], [-0.85, -1.02], [-0.6, -1.05], [-0.5, -0.92], [-0.3, -0.96], [-0.1, -0.6]]);
  else pen.poly(wing, [[-0.3, -0.52], [-0.92, -0.34], [-0.86, -0.24], [-0.2, -0.28]]);
  const body: Dot[] = [[0.4, -0.96], [0.56, -0.78], [0.46, -0.46], [0.16, -0.24], [-0.24, -0.26], [-0.5, -0.5], [-0.1, -0.64], [0.12, -0.84], [0.2, -0.95]];
  pen.blob(base, body);
  pen.blob(wing, [[0.1, -0.58], [0.12, -0.4], [-0.2, -0.32], [-0.62, -0.44], [-0.3, -0.58]]);
  pen.poly(beak, [[0.53, -0.88], [0.76, -0.78], [0.52, -0.72]]);
  if (kind === 'hen') {
    for (const x of [0.22, 0.34, 0.46]) pen.ball(near(look, 4, 0.5), x, -0.99, 0.08);
    pen.ball(near(look, 4, 0.5), 0.54, -0.64, 0.06, 0.09);
  }
  const eye = distinct(base, [look.ink, look.pale], 95);
  if (mood === 'sleep') pen.arc(eye, 0.035, 0.4, -0.84, 0.06, 0.1, Math.PI);
  else pen.disc(eye, 0.4, -0.82, 0.045);
}

function cloud(pen: Pen, color: string, x: number, y: number, r: number, edge?: string) {
  pen.form(color, (c) => {
    c.moveTo(x - r * 2.4, y);
    c.arc(x - r * 1.5, y - r * 0.4, r * 0.8, Math.PI * 0.85, Math.PI * 1.6);
    c.arc(x - r * 0.1, y - r * 0.9, r * 1.15, Math.PI * 1.1, Math.PI * 1.85);
    c.arc(x + r * 1.4, y - r * 0.45, r * 0.8, Math.PI * 1.45, Math.PI * 0.15);
    c.closePath();
  }, edge ? pen.rim : 0, edge);
}

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

// ── Bears without clothes, about one unit tall, on y = 0 ─────────

interface BearPose {
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  head?: Dot;
  face?: -1 | 0 | 1;
  mood?: Mood;
  nod?: number;
  /** Leaves out legs and lower body, for bears that stand in something */
  sunk?: boolean;
}

function bear(pen: Pen, coat: Coat, pose: BearPose, seated = false) {
  const { look } = pen;
  const { base, soft } = coat;
  const { hands, feet, face = 0, mood, nod = 0, sunk = false } = pose;
  const drop = seated ? 0 : -0.14;
  const head = pose.head ?? [face * 0.05, -0.74 + drop];
  if (!seated && !sunk) for (const [i, [x, y]] of feet.entries()) {
    pen.limb(base, [[(i ? 0.1 : -0.1), drop - 0.1], [x, y - 0.05]], [0.11, 0.088]);
    pen.ball(base, x + (face || (i ? 1 : -1)) * 0.03, y - 0.035, 0.1, 0.06);
  }
  if (!sunk) pen.ball(base, -0.25 * (face || 0), drop - 0.12, 0.06);
  pen.blob(base, [[-0.13, drop - 0.58], [0.13, drop - 0.58], [0.25, drop - 0.3], [0.26, drop - 0.06], [0, drop + 0.02], [-0.26, drop - 0.06], [-0.25, drop - 0.3]]);
  pen.disc(soft, face * 0.06, drop - 0.24, 0.155, 0.2);
  if (seated) for (const [i, [x, y]] of feet.entries()) {
    pen.limb(base, [[(i ? 0.14 : -0.14), -0.08], [x, y - 0.02]], [0.1, 0.085]);
    pen.ball(base, x, y - 0.03, 0.085, 0.1);
    pen.disc(soft, x, y - 0.03, 0.045, 0.055);
  }
  for (const [i, [x, y]] of hands.entries()) {
    const from: Dot = [(i ? 0.17 : -0.17) * (face ? 0.6 : 1), drop - 0.46];
    const mid: Dot = [mix(from[0], x, 0.5) + (i ? 0.045 : -0.045) * (face ? 0 : 1), mix(from[1], y, 0.5) + 0.03];
    pen.limb(i || !face ? base : deep(look, base, 0.14), [from, mid, [x, y]], [0.08, 0.072, 0.062]);
  }
  pen.at(head[0], head[1], 0.24, (p) => beastHead(p, coat, face, mood), nod, false, 0.09);
}

// ── The sights, one unit high, standing on y = 0 ─────────

type Sight = 'rings' | 'pagoda' | 'arcades' | 'lighthouse' | 'onion' | 'lattice';
const SIGHTS: readonly Sight[] = ['rings', 'pagoda', 'arcades', 'lighthouse', 'onion', 'lattice'];

interface Paint {
  wall: string;
  roof: string;
  glow: string;
  dark: string;
}

function sight(pen: Pen, kind: Sight, { wall, roof, glow, dark }: Paint) {
  const window = (x: number, y: number, w: number, h: number) => pen.flat(dark, x - w / 2, y - h, w, h, [w / 2, w / 2, 0, 0]);
  if (kind === 'lattice') {
    pen.form(wall, (c) => {
      c.moveTo(-0.2, 0);
      c.quadraticCurveTo(-0.05, -0.36, -0.025, -0.86);
      c.lineTo(0.025, -0.86);
      c.quadraticCurveTo(0.05, -0.36, 0.2, 0);
      c.lineTo(0.12, 0);
      c.quadraticCurveTo(0, -0.24, -0.12, 0);
      c.closePath();
    });
    for (const [y, w] of [[-0.24, 0.12], [-0.5, 0.075]]) pen.box(roof, -w, y - 0.045, w * 2, 0.045, 0.01);
    for (const [y, w] of [[-0.3, 0.06], [-0.4, 0.05], [-0.58, 0.035], [-0.7, 0.028]]) {
      pen.line(roof, 0.012, [-w, y], [w, y - 0.08]);
      pen.line(roof, 0.012, [w, y], [-w, y - 0.08]);
    }
    pen.ball(glow, 0, -0.91, 0.055);
    pen.line(dark, 0.014, [0, -0.96], [0, -1]);
  } else if (kind === 'pagoda') {
    for (let k = 0; k < 5; k++) {
      const [w, y] = [0.2 - k * 0.028, -k * 0.18];
      pen.box(wall, -w * 0.72, y - 0.18, w * 1.44, 0.18);
      window(0, y - 0.02, w * 0.36, 0.09);
      for (const s of [-1, 1]) window(s * w * 0.46, y - 0.02, w * 0.2, 0.07);
      pen.form(roof, (c) => {
        c.moveTo(-w * 1.35, y - 0.17);
        c.quadraticCurveTo(-w * 0.8, y - 0.16, -w * 0.55, y - 0.235);
        c.lineTo(w * 0.55, y - 0.235);
        c.quadraticCurveTo(w * 0.8, y - 0.16, w * 1.35, y - 0.17);
        c.quadraticCurveTo(w, y - 0.125, 0, y - 0.13);
        c.quadraticCurveTo(-w, y - 0.125, -w * 1.35, y - 0.17);
      });
    }
    pen.line(glow, 0.02, [0, -0.95], [0, -1]);
  } else if (kind === 'arcades') {
    for (let k = 0; k < 6; k++) {
      const w = 0.17 - k * 0.006;
      pen.box(wall, -w, -(k + 1) * 0.145, w * 2, 0.145);
      for (let i = 0; i < 4; i++) window(-w * 0.75 + i * w * 0.5, -k * 0.145 - 0.012, w * 0.3, 0.095);
      pen.box(roof, -w - 0.015, -(k + 1) * 0.145 - 0.012, w * 2 + 0.03, 0.024, 0.008);
    }
    pen.box(wall, -0.1, -0.96, 0.2, 0.085);
    pen.box(roof, -0.115, -0.99, 0.23, 0.035, 0.01);
  } else if (kind === 'lighthouse') {
    const trace = (c: Ctx) => { c.moveTo(-0.15, 0); c.lineTo(-0.085, -0.76); c.lineTo(0.085, -0.76); c.lineTo(0.15, 0); c.closePath(); };
    pen.form(wall, trace);
    pen.clip(trace, () => { for (let k = 0; k < 3; k++) pen.facet(roof, [-0.2, -0.13 - k * 0.25], [0.2, -0.05 - k * 0.25], [0.2, -0.18 - k * 0.25], [-0.2, -0.26 - k * 0.25]); });
    window(0, 0, 0.07, 0.09);
    pen.box(glow, -0.06, -0.88, 0.12, 0.11);
    pen.box(roof, -0.12, -0.785, 0.24, 0.03, 0.01);
    pen.poly(roof, [[-0.095, -0.875], [0, -1], [0.095, -0.875]]);
  } else if (kind === 'onion') {
    pen.box(wall, -0.17, -0.56, 0.34, 0.56);
    for (const x of [-0.095, 0.095]) window(x, -0.28, 0.08, 0.18);
    window(0, 0, 0.12, 0.18);
    pen.box(roof, -0.19, -0.6, 0.38, 0.05, 0.01);
    pen.blob(roof, [[-0.11, -0.58], [-0.19, -0.72], [-0.09, -0.86], [0, -0.97], [0.09, -0.86], [0.19, -0.72], [0.11, -0.58]]);
    for (const x of [-0.07, 0, 0.07]) pen.curve(glow, 0.018, [[x * 0.9, -0.61], [x * 1.6, -0.72], [x * 0.7, -0.85]]);
    pen.ball(glow, 0, -0.975, 0.024);
  } else {
    for (let k = 0; k < 7; k++) {
      const [w, y] = [0.19 - k * 0.02, -k * 0.125];
      pen.box(k % 2 ? roof : wall, -w, y - 0.125, w * 2, 0.125, 0.03);
      if (!(k % 2)) for (let i = -1; i < 2; i++) window(i * w * 0.55, y - 0.025, w * 0.26, 0.065);
    }
    pen.ball(glow, 0, -0.93, 0.065);
  }
}

function camera(pen: Pen, turn = 0) {
  const { look } = pen;
  const body = lerpColor(look.ink, look.pale, 0.14);
  pen.at(0, 0, 1, (p) => {
    p.box(body, -0.075, -0.05, 0.13, 0.095, 0.015);
    p.box(body, -0.045, -0.07, 0.05, 0.03, 0.005);
    p.box(lerpColor(look.ink, look.pale, 0.55), 0.045, -0.032, 0.055, 0.06, 0.008);
    p.disc(look.pale, 0.1, -0.002, 0.01, 0.028);
  }, turn);
}

const bagOn = (color: string) => (pen: Pen) => {
  pen.box(color, -0.19, 0.03, 0.17, 0.26, 0.05);
  pen.box(light(pen.look, color, 0.3), -0.2, 0.15, 0.09, 0.11, 0.025);
};

/** Someone near, drawn at a size and a place */
type Guest = (x: number, y: number, size: number, pose: Pose, change?: Partial<Wear>, extra?: Extras, mirror?: boolean) => void;

interface Place {
  pen: Pen;
  /** Guests by number, always the same person for the same number */
  guest: (key: number) => Guest;
  tower: (x: number, y: number, h: number, turn?: number, kind?: Sight) => void;
  paint: Paint;
  water: string;
  stone: string;
  tone: string;
}

/** Where the far things stand */
const FAR = -0.4;

/** Near and far meet at exactly one place in each of them */
const TRICKS: readonly ((place: Place) => void)[] = [
  ({ guest, tower }) => { // The tower between two fingers
    const [x, y] = [0.17, -0.9];
    tower(x + 0.02, y + 0.56, 0.545);
    guest(0)(-0.16, 0, 1, posed('point', { hands: [[-0.12, -0.48], [0.31, -0.93]], mood: 'laugh' }), { sleeve: 0.45 });
  },
  ({ pen, guest, water, tone }) => { // Drinks the lake through a straw
    pen.ball(water, 0.36, FAR + 0.02, 0.32, 0.075);
    for (const [x, y, w] of [[0.24, 0, 0.09], [0.44, 0.035, 0.1], [0.42, -0.02, 0.06]]) pen.line(pen.look.pale, 0.012, [x, FAR + y], [x + w, FAR + y]);
    pen.poly(tone, [[0.47, FAR - 0.03], [0.6, FAR - 0.03], [0.56, FAR + 0.005], [0.5, FAR + 0.005]]);
    pen.poly(pen.look.pale, [[0.53, FAR - 0.17], [0.53, FAR - 0.04], [0.62, FAR - 0.045]]);
    guest(1)(-0.26, 0, 0.98, posed('bend', { neck: [0.13, -0.66], hands: [[0.34, -0.62], [0.36, -0.54]], mood: 'puff' }));
    pen.limb(near(pen.look, 4, 0.5), [[-0.03, -0.7], [0.24, FAR + 0.02]], [0.014, 0.014]);
    pen.arc(pen.look.pale, 0.012, 0.24, FAR + 0.025, 0.035, 0, TAU);
  },
  ({ guest }) => { // A man stands on a hand
    guest(3)(0.21, -0.57, 0.34, posed('cheer'));
    guest(2)(-0.18, 0, 1, posed('hold', { hands: [[-0.13, -0.47], [0.37, -0.555]], mood: 'laugh' }), { sleeve: 0.45 });
  },
  ({ pen, guest, tower, paint }) => { // The tower is tired
    tower(-0.2, -0.16, 0.86, 0.33, 'arcades');
    pen.at(-0.2, -0.16, 0.86, (p) => {
      p.ball(paint.wall, 0, -0.72, 0.13, 0.125, 0, 0);
      for (const s of [-1, 1]) p.arc(paint.dark, 0.022, s * 0.055, -0.75, 0.032, 0.1, Math.PI - 0.1);
      p.disc(paint.dark, 0, -0.665, 0.022, 0.028);
    }, 0.33);
    guest(4)(0.44, 0, 0.8, posed('push', { hands: [[0.36, -0.86], [0.4, -0.7]], mood: 'puff' }), { child: true }, {}, true);
  },
  ({ pen, guest, paint }) => { // A pigeon steps in front
    const grey = lerpColor(pen.look.ink, pen.look.pale, 0.62);
    pen.at(-0.02, 0.02, 0.92, (p) => bird(p, { base: grey, wing: deep(pen.look, grey, 0.35), beak: near(pen.look, 30, 0.62) }), 0, false, 0.018);
    pen.ball(paint.glow, 0.355, -0.735, 0.055, undefined, 0);
    pen.disc(pen.look.ink, 0.365, -0.735, 0.026);
    guest(5)(0.52, -0.3, 0.27, posed('run', { mood: 'open', hands: [[0.1, -1.06], [0.25, -1.02]] }));
    guest(6)(-0.5, -0.32, 0.25, posed('run', { mood: 'open', hands: [[0.08, -1.06], [0.25, -1.02]] }), {}, {}, true);
    guest(7)(0.66, -0.34, 0.24, posed('run', { mood: 'open' }));
  },
  ({ pen, guest, stone }) => { // The statue takes the picture
    const { look } = pen;
    pen.box(stone, -0.52, -0.3, 0.42, 0.3, 0.02);
    pen.box(light(look, stone, 0.3), -0.56, -0.34, 0.5, 0.07, 0.015);
    pen.box(light(look, stone, 0.3), -0.56, -0.06, 0.5, 0.06, 0.015);
    const marble = { skin: stone, hair: deep(look, stone, 0.16), top: light(look, stone, 0.35), low: light(look, stone, 0.2), trim: deep(look, stone, 0.2), shoe: stone, cloth: 0, legs: 'robe', sleeve: 0.4, hat: 'none', style: 6, child: false, beast: undefined } satisfies Partial<Wear>;
    guest(8)(-0.31, -0.33, 0.68, posed('look', { mood: 'shut' }), marble, { held: [null, (p) => camera(p)] });
    guest(9)(0.24, 0, 0.72, posed('cheer', { hands: [[-0.23, -1.0], [0.16, -0.5]] }));
    guest(10)(0.47, 0, 0.76, posed('wave'));
  },
  ({ pen, guest, paint }) => { // The dome of the hall fits as a hat
    const { look } = pen;
    pen.box(paint.wall, -0.5, -0.66, 1, 0.36);
    for (let k = 0; k < 8; k++) pen.flat(paint.dark, -0.455 + k * 0.122, -0.55, 0.06, 0.22, [0.03, 0.03, 0, 0]);
    pen.box(light(look, paint.wall, 0.4), -0.54, -0.69, 1.08, 0.05, 0.01);
    pen.box(paint.wall, -0.2, -0.92, 0.4, 0.24);
    pen.form(paint.roof, (c) => { c.moveTo(-0.24, -0.91); c.bezierCurveTo(-0.24, -1.2, 0.24, -1.2, 0.24, -0.91); c.closePath(); });
    for (const x of [-0.12, 0, 0.12]) pen.curve(paint.glow, 0.016, [[x, -0.925], [x * 0.9, -1.03], [x * 0.3, -1.115]]);
    pen.ball(paint.glow, 0, -1.145, 0.03);
    guest(11)(0, 0, 0.99, posed('stand', { hands: [[-0.24, -0.62], [0.24, -0.62]], mood: 'laugh' }), { hat: 'none' });
  },
  ({ pen, guest, paint, tone }) => { // The big wheel turns on a fingertip
    const [x, y, r] = [0.19, -0.92, 0.17];
    const cy = y - r;
    pen.limb(paint.wall, [[x - 0.03, cy], [x + 0.1, FAR]], [0.012, 0.016]);
    pen.limb(paint.wall, [[x + 0.02, cy], [x + 0.28, FAR]], [0.012, 0.016]);
    for (let k = 0; k < 8; k++) pen.line(paint.wall, 0.012, [x, cy], polar(r, (k / 8) * TAU, x, cy));
    pen.arc(paint.dark, 0.034, x, cy, r - 0.018, 0, TAU);
    pen.arc(tone, 0.02, x, cy, r - 0.018, 0, TAU);
    for (let k = 0; k < 8; k++) {
      const [bx, by] = polar(r - 0.02, ((k + 0.5) / 8) * TAU, x, cy);
      pen.box(k % 2 ? paint.roof : paint.glow, bx - 0.03, by - 0.01, 0.06, 0.052, 0.018);
    }
    pen.ball(paint.glow, x, cy, 0.035);
    guest(12)(-0.12, 0, 0.98, posed('point', { hands: [[-0.14, -0.5], [0.3, -0.905]] }), { sleeve: 0.45 });
  },
  ({ guest, tower }) => { // One foot is enough, but a small man holds it up
    tower(0.31, -0.13, 0.235, 0, 'pagoda');
    guest(13)(0.16, -0.14, 0.23, posed('carry', { hands: [[-0.07, -1.08], [0.08, -1.08]], face: 0, arms: [1, -1] }));
    guest(14)(-0.13, 0, 1, posed('stand', { hip: [0.0, -0.46], neck: [-0.06, -0.77], hands: [[-0.28, -0.84], [0.2, -0.9]], feet: [[-0.05, 0], [0.33, -0.4]], legs: [-1, -1], face: 1, mood: 'laugh' }), { legs: 'trousers' });
  },
  ({ pen, guest, stone }) => { // Nose to nose with the old stone head
    const { look } = pen;
    pen.at(0.32, FAR + 0.14, 0.58, (p) => {
      p.blob(stone, [[-0.24, 0], [-0.29, -0.2], [-0.22, -0.34], [-0.37, -0.44], [-0.24, -0.66], [-0.27, -0.95], [0.06, -1.08], [0.32, -0.9], [0.36, -0.4], [0.32, 0]]);
      p.limb(deep(look, stone, 0.25), [[-0.29, -0.72], [-0.06, -0.72]], [0.035, 0.025], 0);
      p.disc(look.ink, -0.17, -0.62, 0.045, 0.03);
      p.line(deep(look, stone, 0.5), 0.03, [-0.25, -0.24], [-0.09, -0.25]);
      p.limb(deep(look, stone, 0.2), [[0.12, -0.74], [0.18, -0.55], [0.14, -0.4]], [0.05, 0.06, 0.03], 0);
      for (const [x, y] of [[0.06, -0.12], [0.22, -0.22], [0.2, -0.88]]) p.disc(deep(look, stone, 0.22), x, y, 0.04, 0.025);
    }, 0, false, 0.02);
    guest(15)(-0.17, 0, 0.98, posed('bend', { hip: [-0.1, -0.44], neck: [0.05, -0.7], hands: [[-0.2, -0.42], [-0.16, -0.36]], arms: [-1, -1], mood: 'shut', nod: -0.12 }));
  },
  ({ pen, guest, tower }) => { // Blows out the lighthouse
    tower(0.4, FAR + 0.09, 0.6, 0, 'lighthouse');
    guest(16)(-0.27, 0, 0.96, posed('hold', { hands: [[-0.13, -0.48], [-0.02, -0.5]], neck: [0.05, -0.78], mood: 'open' }));
    for (const [y, l] of [[-0.86, 0.18], [-0.82, 0.23], [-0.78, 0.17]]) pen.curve(pen.look.pale, 0.02, [[0.02, y], [0.02 + l * 0.5, y - 0.016], [0.02 + l, y + 0.004]]);
  },
  ({ pen, guest, paint, tone }) => { // Catches an aeroplane with the net
    const pole = lerpColor(near(pen.look, 28, 0.4), pen.look.ink, 0.15);
    guest(17)(-0.2, 0, 0.92, posed('cheer', { hands: [[0.13, -0.93], [0.02, -0.68]], arms: [-1, 1], face: 1, nod: -0.1, feet: [[-0.14, 0], [0.12, 0]] }));
    pen.at(0.29, -1.02, 0.2, (p) => {
      p.limb(pen.look.pale, [[-0.62, 0.04], [0, -0.02], [0.66, 0.02]], [0.09, 0.16, 0.07]);
      p.poly(tone, [[-0.1, 0], [-0.3, 0.4], [-0.12, 0.4], [0.2, 0.02]]);
      p.poly(tone, [[-0.62, 0], [-0.76, -0.32], [-0.6, -0.32], [-0.4, -0.02]]);
      for (const x of [-0.2, 0, 0.2, 0.4]) p.disc(paint.dark, x, -0.05, 0.035);
    }, -0.1, false, 0.05);
    pen.limb(pole, [[-0.05, -0.55], [0.1, -0.92]], [0.014, 0.014]);
    const net = (c: Ctx) => { c.moveTo(0.1, -1.14); c.quadraticCurveTo(0.4, -1.22, 0.5, -1.0); c.quadraticCurveTo(0.42, -0.86, 0.12, -0.88); c.closePath(); };
    pen.form(withAlpha(pen.look.pale, 0.35), net, 0);
    pen.clip(net, () => { for (let k = 0; k < 12; k++) { pen.line(withAlpha(pen.look.ink, 0.45), 0.006, [0.05 + k * 0.05, -1.3], [-0.2 + k * 0.05, -0.8]); pen.line(withAlpha(pen.look.ink, 0.45), 0.006, [-0.2 + k * 0.05, -1.3], [0.05 + k * 0.05, -0.8]); } });
    pen.stroke(pole, 0.024, (c) => c.ellipse(0.11, -1.01, 0.04, 0.135, 0.06, 0, TAU));
  },
];

// scheme-mode: semantic — bg tints skies and squares, foregrounds for sights and clothes
export const touristPerspectiveTricks: PatternGenerator = {
  name: 'tourist-perspective-tricks',
  displayName: 'Tourist Perspective Tricks',
  description:
    'On a chequered square everybody wants the same clever photograph: a tower between two fingers, a lake through a straw, a dome for a hat, a tired tower that leans on a boy, a monster pigeon, and a statue that takes the picture.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const towerSize = getParam(options, paramDefs, 'towerSize');
    const tricks = getParam(options, paramDefs, 'tricks');
    const tourists = getParam(options, paramDefs, 'tourists');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.31, 60);
    const [slideX, slideY, firstTrick, trickStep, firstTone] = rolls(forkRand(rand), 5);
    const stride = pick([1, 5, 7, 11], trickStep);
    const cellAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.012);

    const colors = look.brights;
    const down = 1.6;
    const across = 1.84;
    const [offX, offY] = [(slideX - 0.5) * across, 0.62 + (slideY - 0.5) * 0.3];
    const stone = single ? lerpColor(ink, pale, 0.68) : lerpColor(lerpColor(ink, pale, 0.66), near(look, 60, 0.6), 0.12);
    const water = near(look, 205, night ? 0.5 : 0.58);
    const toneAt = (k: number) => colors[wrap(Math.floor(firstTone * colors.length) + k, colors.length)];

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const base = offY + row * down;
      const horizon = base + FAR - 0.02;
      const color = toneAt(row);
      const skyLevel = night ? 0.2 : 0.78;
      const skyA = night ? lerpColor(bg, toned(look, color, skyLevel), 0.7) : lerpColor(bg, toned(look, color, skyLevel), single ? 0.5 : 0.75);
      const skyB = lerpColor(skyA, night ? pale : bg, night ? 0.08 : 0.42);
      const ground = toneAt(row + 1);
      const floorA = night ? toned(look, lerpColor(ground, bg, 0.3), 0.3) : lerpColor(toned(look, ground, 0.7), bg, 0.35);
      const floorB = night ? lerpColor(floorA, pale, 0.2) : lerpColor(floorA, pale, 0.6);
      const top = base - down + 0.41;
      const shift = offX + wrap(row, 2) * across * 0.5;

      // Rays in the sky and a chequered square, both towards the same far point
      const wide = across;
      const [v0, v1] = span(halfX, shift, wide);
      pen.flat(skyA, -halfX - 0.1, top - 0.05, halfX * 2 + 0.2, down);
      pen.flat(floorA, -halfX - 0.1, horizon, halfX * 2 + 0.2, base + 0.26 - horizon);
      const depths = [0, 0.09, 0.21, 0.37, 0.6, 1].map((t) => mix(horizon, base + 0.26, t));
      const squeeze = [0.34, 0.4, 0.479, 0.584, 0.736, 1];
      for (let v = v0; v <= v1; v++) {
        const vx = shift + (v + 0.5) * wide;
        if (vx + wide / 2 < -halfX || vx - wide / 2 > halfX) continue;
        pen.clip((c) => c.rect(vx - wide / 2 - 0.002, top - 0.05, wide + 0.004, down + 0.4), () => {
          pen.form(skyB, (c) => {
            for (let k = 0; k < 15; k++) {
              const a = Math.PI + ((k + 0.25) / 15) * Math.PI;
              c.moveTo(vx, horizon);
              c.lineTo(...polar(4, a, vx, horizon));
              c.lineTo(...polar(4, a + Math.PI / 30, vx, horizon));
              c.closePath();
            }
          }, 0);
          const s = 0.3;
          pen.form(floorB, (c) => {
            for (let j = 0; j < 5; j++) for (let i = -24; i < 24; i++) {
              if (wrap(i + j, 2)) continue;
              const [a, b] = [s * squeeze[j], s * squeeze[j + 1]];
              if (Math.abs(i * a) > wide / 2 + a) continue;
              c.moveTo(vx + (i - 0.5) * a, depths[j]);
              c.lineTo(vx + (i + 0.5) * a, depths[j]);
              c.lineTo(vx + (i + 0.5) * b, depths[j + 1]);
              c.lineTo(vx + (i - 0.5) * b, depths[j + 1]);
              c.closePath();
            }
          }, 0);
        });
      }
      // Hedges, clouds and a far crowd at the end of the square
      const hedge = night ? near(look, 140, 0.24) : lerpColor(near(look, 140, 0.55), skyA, 0.25);
      const [h0, h1] = span(halfX, shift, 0.19);
      for (let i = h0; i <= h1; i++) {
        const [size, a] = rolls(cellAt(row, i, 7), 2);
        pen.disc(hedge, shift + (i + a * 0.4) * 0.19, horizon + 0.01, 0.14, 0.06 + size * 0.07);
      }
      pen.flat(hedge, -halfX - 0.1, horizon - 0.02, halfX * 2 + 0.2, 0.035);
      const [c0, c1] = span(halfX, shift, across);
      for (let i = c0; i <= c1; i++) {
        const [a, b, size] = rolls(cellAt(row, i, 8), 3);
        cloud(pen, night ? lerpColor(skyA, pale, 0.22) : lerpColor(pale, skyA, 0.12), shift + (i + a) * across, top + 0.2 + b * 0.16, 0.07 + size * 0.035);
      }

      const backdrop = floorA;
      const guestOf = (pen: Pen, col: number) => (key: number): Guest => (x, y, size, pose, change = {}, extra = {}, mirror = false) => {
        const own = guestAt(row, col, key);
        const [hatRoll, bagRoll] = rolls(own, 2);
        const wear = wearOf(look, own, backdrop, colors.map((tone) => toned(look, tone, night ? 0.62 : 0.46)));
        const hat = pick<Hat>(['cap', 'none', 'straw', 'none', 'scarf', 'band', 'turban', 'bow'], hatRoll);
        const bag = bagRoll < 0.45 && pose.face !== 0 && !change.style ? { back: bagOn(toned(look, wear.hatColor, 0.56)) } : {};
        pen.at(0, 0, 1, (p) => {
          if (size > 0.5) p.disc(withAlpha(ink, 0.16), x, y + 0.012, 0.2 * size, 0.028);
          p.at(x, y, size, (q) => drawPerson(q, { ...wear, hat, ...change }, pose, { ...bag, ...extra }), 0, mirror, 0.018);
        });
      };

      for (let col = c0; col <= c1; col++) {
        const [does, kindRoll, paintRoll, roofRoll, extraRoll, whoRoll] = rolls(cellAt(row, col), 6);
        const wallColor = colors[Math.floor(paintRoll * colors.length)];
        const wall = toned(look, wallColor, night ? 0.6 : 0.72);
        const roof = toned(look, distinct(wall, [colors[Math.floor(roofRoll * colors.length)], ...colors, ink], 90), 0.4);
        const paint: Paint = { wall, roof, glow: near(look, 46, 0.78), dark: lerpColor(ink, wallColor, 0.12) };
        const x0 = shift + (col + 0.5) * across;
        // Guests know their own place, so everything of a cell is drawn in the same frame
        const scene = (p: Pen) => {
          const place: Place = {
            pen: p,
            guest: guestOf(p, col),
            tower: (x, y, h, turn = 0, kind) => p.at(x, y, h, (q) => sight(q, kind ?? pick(SIGHTS, kindRoll), paint), turn, false, 0.02),
            paint,
            water,
            stone,
            tone: toned(look, colors[Math.floor(whoRoll * colors.length)], 0.5),
          };
          return place;
        };
        pen.at(x0, base, 1, (p) => {
          const place = scene(p);
          // A far sight of its own between two scenes
          const [farRoll, farSize, farPaint] = rolls(cellAt(row, col, 3), 3);
          const other = toned(look, colors[Math.floor(farPaint * colors.length)], night ? 0.52 : 0.68);
          p.at(-0.71, FAR + 0.06, (0.4 + farSize * 0.14) * towerSize, (q) => sight(q, pick(SIGHTS, farRoll), { ...paint, wall: other, roof: toned(look, distinct(other, [...colors, ink], 90), 0.38) }), 0, false, 0.022);
          for (let k = 0; k < 5; k++) {
            const [dx, there, turn] = rolls(crowdAt(row, col, k), 3);
            if (there < tourists * 0.8) {
              const wear = wearOf(look, crowdAt(row, col, k + 20), floorA, colors.map((tone) => toned(look, tone, night ? 0.6 : 0.5)));
              p.at((dx - 0.5) * across, FAR + 0.05 + k * 0.012, 0.15, (q) => drawPerson(q, wear, turn < 0.5 ? STANCES.walk : STANCES.wave), 0, turn < 0.25, 0.03);
            }
          }
          const serial = col + row * 3;
          const index = wrap(serial * stride + Math.floor(firstTrick * TRICKS.length), TRICKS.length);
          if (does < tricks * 1.05) TRICKS[index](place);
          else {
            place.tower(0.2, FAR + 0.12, 0.62);
            place.guest(0)(-0.24, 0, 0.96, posed('look'), {}, { held: [null, (q) => camera(q)] });
          }
        // Those who wait for their turn, and those who take the picture
        if (extraRoll < tourists * 0.95) {
          const kneel = whoRoll < 0.5;
          place.guest(30)(0.74, 0.17, kneel ? 0.8 : 0.72, kneel ? posed('look', { hip: [0, -0.26], neck: [-0.02, -0.58], hands: [[0.2, -0.72], [0.2, -0.68]], feet: [[-0.22, -0.02], [0.12, 0]], legs: [1, -1] }) : posed('look'), kneel ? { legs: 'trousers' } : { child: whoRoll > 0.8 }, { held: [null, (q) => camera(q, -0.1)] }, roofRoll < 0.72);
        }
        });
      }

      // The balustrade that closes the square
      const wallTop = base + 0.2;
      const rail = night ? lerpColor(stone, ink, 0.25) : light(look, stone, 0.45);
      const gap = Math.max(0.1, 9 / unit);
      pen.flat(night ? lerpColor(bg, ink, 0.3) : deep(look, floorA, 0.45), -halfX - 0.1, wallTop, halfX * 2 + 0.2, 0.2);
      const [b0, b1] = span(halfX, shift, gap);
      for (let i = b0; i <= b1; i++) pen.limb(rail, [[shift + i * gap, wallTop + 0.03], [shift + i * gap, wallTop + 0.115], [shift + i * gap, wallTop + 0.16]], [gap * 0.12, gap * 0.24, gap * 0.13]);
      pen.box(rail, -halfX - 0.2, wallTop - 0.02, halfX * 2 + 0.4, 0.05);
      pen.box(rail, -halfX - 0.2, wallTop + 0.15, halfX * 2 + 0.4, 0.045);
    }
    ctx.restore();
  },
};
