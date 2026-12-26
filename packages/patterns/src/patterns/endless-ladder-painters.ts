import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ladderSize', label: 'Ladder Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'paradox', label: 'Paradox', min: 0.6, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'painters', label: 'Painters', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

/** Fur, feathers and horns of a kind, made from the palette */
function coatOf(look: Look, species: Species, roll = 0): Coat {
  const { ink, pale, single } = look;
  const n = (hue: number, level: number) => near(look, hue, level);
  const pink = single ? lerpColor(pale, ink, 0.4) : n(8, 0.66);
  const beak = single ? lerpColor(ink, pale, 0.5) : n(36, 0.7);
  const cream = single ? pale : lerpColor(pale, n(40, 0.8), 0.25);
  const grey = lerpColor(ink, pale, 0.58);
  const brown = lerpColor(n(24, 0.4), ink, 0.12);
  const make = (base: string, soft: string, mark: string, nose = pink): Coat => ({ species, base, soft, mark, pink: nose });
  switch (species) {
    case 'bear': return roll < 0.5 ? make(brown, light(look, brown, 0.55), ink) : roll < 0.75 ? make(cream, pale, brown) : make(lerpColor(ink, pale, 0.2), light(look, n(30, 0.6), 0.4), ink);
    case 'fox': case 'mongoose': return make(species === 'fox' ? n(18, 0.56) : lerpColor(n(30, 0.52), grey, 0.45), pale, ink);
    case 'cat': return roll < 0.35 ? make(n(28, 0.62), pale, n(20, 0.4)) : roll < 0.7 ? make(lerpColor(ink, pale, 0.16), pale, ink) : make(grey, pale, ink);
    case 'rabbit': return make(roll < 0.5 ? cream : light(look, brown, 0.3), pale, brown);
    case 'mouse': return make(grey, light(look, grey, 0.6), ink);
    case 'mole': return make(lerpColor(ink, pale, 0.25), light(look, grey, 0.4), ink);
    case 'pig': return make(light(look, pink, 0.4), pale, pink);
    case 'lion': return make(n(42, 0.72), cream, n(20, 0.42));
    case 'goat': return make(roll < 0.5 ? pale : light(look, brown, 0.35), cream, lerpColor(ink, n(36, 0.6), 0.55));
    case 'sheep': return make(lerpColor(ink, pale, 0.3), lerpColor(ink, pale, 0.45), pale);
    case 'cow': return make(roll < 0.5 ? pale : brown, light(look, pink, 0.5), cream);
    case 'dog': return make(roll < 0.5 ? cream : n(32, 0.6), pale, roll < 0.5 ? brown : lerpColor(ink, brown, 0.4));
    case 'monkey': return make(brown, light(look, n(30, 0.7), 0.45), ink);
    case 'elephant': return make(single ? grey : lerpColor(grey, n(215, 0.55), 0.35), pale, pale);
    case 'frog': return make(n(110, 0.56), light(look, n(90, 0.7), 0.4), ink);
    case 'croc': return make(n(130, 0.46), pale, ink);
    case 'badger': return make(grey, pale, lerpColor(ink, pale, 0.08));
    case 'penguin': return make(lerpColor(ink, pale, 0.12), pale, ink, beak);
    case 'owl': return make(light(look, brown, 0.15), cream, ink, beak);
    case 'duck': return make(roll < 0.5 ? pale : n(50, 0.8), pale, ink, beak);
    case 'hen': return make(roll < 0.6 ? pale : brown, pale, beak, n(4, 0.5));
    case 'camel': return make(lerpColor(n(36, 0.66), pale, 0.15), cream, lerpColor(brown, n(36, 0.6), 0.3));
    case 'horse': return make(roll < 0.5 ? brown : grey, light(look, roll < 0.5 ? brown : grey, 0.35), lerpColor(ink, pale, 0.1));
  }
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

/** Clothes on an animal: the paws take the colour of the fur */
function dressBeast(look: Look, wear: Wear, coat: Coat): Wear {
  const top = distinct(coat.base, [wear.top, wear.trim, ...look.brights, look.pale, look.ink], 70);
  return { ...wear, beast: coat, skin: coat.base, top, trim: distinct(top, [wear.trim, look.pale, look.ink], 80), shoe: deep(look, coat.base, 0.35), hat: 'none' };
}

/** Middle of the hole in the vault */
const HOLE = -1.09;

/** The sun is the same for everybody: so far a beam moves aside for each unit it falls */
const SLOPE = 0.46;

/** Where the beam through the hole of a bay has got to at this height */
const along = (y: number) => (y - HOLE) * SLOPE;
const star = (r: number, x = 0, y = 0, points = 8, inner = 0.62, turn = 0): Dot[] => Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, (i / points) * Math.PI + turn, x, y));

interface Stone {
  sand: string;
  sandDark: string;
  back: string;
  tile: string;
  brass: string;
  sun: string;
}

interface Scene {
  pen: Pen;
  look: Look;
  stone: Stone;
  wear: (k: number, change?: Partial<Wear>) => Wear;
  tint: (k: number, level: number) => string;
  /** Leaves out what comes last when the bazaar is quiet */
  busy: (k: number) => boolean;
  fur: string;
  dusk: string;
}

/** A patch of sun, as it lies on the ground (0.4) or on something upright (1) */
const patch = ({ pen, stone }: Scene, x: number, y: number, r: number, flat = 0.42, turn = 0.2) => {
  const { ctx } = pen;
  ctx.save();
  ctx.translate(x, y);
  ctx.transform(1, 0, flat < 0.7 ? 0.35 : 0.1, flat, 0, 0);
  pen.poly(withAlpha(stone.sun, 0.35), star(r * 1.3, 0, 0, 8, 0.66, turn), 0);
  pen.poly(stone.sun, star(r, 0, 0, 8, 0.62, turn), 0);
  ctx.restore();
};

/**
 * Closed frames of square beams that cannot exist. A frame with n sides is made of n equal pieces: each one is the
 * inner face of one beam and, without an edge between them, the outer face of the next beam. So every beam goes in
 * front of its neighbour, all the way round.
 */
interface Frame {
  pieces: Dot[][];
  /** Middle line of the outer face of each side, from its start to its end */
  sides: [Dot, Dot][];
  /** Upper edge inside, where one can stand */
  sill: [Dot, Dot];
}

function frameOf(sides: 3 | 4, inner: number, unit: number): Frame {
  const step = TAU / sides;
  const d = (i: number): Dot => polar(unit, -i * step);
  const add = ([x, y]: Dot, [dx, dy]: Dot, n: number): Dot => [x + dx * n, y + dy * n];
  const corner: Dot[] = [[0, 0]];
  for (let i = 1; i < sides; i++) corner.push(add(corner[i - 1], d(i - 1), inner));
  const middle: Dot = [corner.reduce((sum, [x]) => sum + x, 0) / sides, corner.reduce((sum, [, y]) => sum + y, 0) / sides];
  const pieces: Dot[][] = [];
  const lines: [Dot, Dot][] = [];
  for (let i = 0; i < sides; i++) {
    const [along, next, before] = [d(i), d(i + 1), d(i + sides - 1)];
    const a = corner[i];
    const turn = add(add(a, along, inner), along, 1);
    let piece: Dot[];
    if (sides === 3) {
      const top = add(turn, next, inner + 3);
      const out = add(top, along, 1);
      piece = [a, turn, top, out, add(out, next, -(inner + 4)), add(a, before, 1)];
    } else {
      const top = add(turn, next, inner + 2);
      const low = add(add(turn, along, 1), next, -1);
      piece = [a, turn, top, add(low, next, inner + 2), low, add(a, before, 1)];
    }
    const place = ([x, y]: Dot): Dot => [x - middle[0], y - middle[1]];
    pieces.push(piece.map(place));
    lines.push([place(between(piece[1], piece[4], 0.5)), place(between(piece[2], piece[3], 0.5))]);
  }
  return { pieces, sides: lines, sill: [pieces[0][0], [pieces[0][0][0] + inner * unit, pieces[0][0][1]]] };
}

interface Site {
  look: Look;
  /** Light, middle and dark of each colour */
  tones: readonly (readonly [string, string, string])[];
  walls: readonly (readonly [string, string])[];
  paints: readonly string[];
  gold: string;
  wood: string;
  steel: string;
}

interface Crew {
  site: Site;
  k: number;
  own: readonly number[];
  who: (i: number) => Wear;
  here: (i: number) => boolean;
  size: number;
}

const roller = ({ steel, wood, look }: Site, color: string, turn = 0) => (pen: Pen) => pen.at(0, 0, 1, (p) => {
  p.limb(wood, [[-0.06, 0], [0.12, 0]], [0.022]);
  p.curve(steel, 0.022, [[0.12, 0], [0.22, 0], [0.22, -0.08], [0.3, -0.08]]);
  p.box(color, 0.28, -0.2, 0.1, 0.24, 0.03);
  p.line(light(look, color, 0.4), 0.02, [0.31, -0.16], [0.31, -0.02]);
}, turn);
const brush = ({ gold, wood }: Site, color: string, turn = -0.4) => (pen: Pen) => pen.at(0, 0, 1, (p) => {
  p.limb(wood, [[-0.06, 0], [0.12, 0]], [0.02, 0.024]);
  p.box(gold, 0.1, -0.045, 0.06, 0.09, 0.01);
  p.poly(color, [[0.16, -0.05], [0.28, -0.035], [0.3, 0.02], [0.16, 0.05]]);
}, turn);
const pot = ({ steel }: Site, color: string) => (pen: Pen) => {
  pen.arc(steel, 0.016, 0, 0.05, 0.09, Math.PI, TAU);
  pen.box(steel, -0.09, 0.05, 0.18, 0.17, 0.02);
  pen.ball(color, 0, 0.06, 0.09, 0.03, 0, 0.012);
  pen.poly(color, [[-0.06, 0.06], [-0.01, 0.06], [-0.02, 0.16], [-0.05, 0.13]], 0);
};

/** Paint that falls upward out of its pot */
function rising(pen: Pen, site: Site, x: number, y: number, k: number) {
  const color = site.paints[wrap(k, site.paints.length)];
  pen.limb(color, [[x, y], [x + 0.03, y - 0.2], [x - 0.02, y - 0.42]], [0.09, 0.05, 0.075]);
  for (const [dx, dy, r] of [[0.08, -0.58, 0.045], [-0.07, -0.66, 0.035], [0.02, -0.8, 0.05], [0.11, -0.92, 0.028]]) pen.blob(color, [[x + dx, y + dy - r], [x + dx + r, y + dy], [x + dx, y + dy + r * 1.7], [x + dx - r, y + dy]], 0.012);
  pen.at(x, y, 1.15, (p) => pot(site, color)(p), 0.12);
}

const FOLK = 0.78;
const painter = (pen: Pen, wear: Wear, x: number, y: number, turn: number, pose: Pose, held?: Extras['held'], mirror = false) => pen.at(x, y, FOLK, (p) => drawPerson(p, wear, pose, { held }), turn, mirror, 0.019);

/** Rungs along the outer face of a side. Both ends of the ladder are hidden by the next beam. */
function rungs(pen: Pen, site: Site, color: string, [from, to]: readonly [Dot, Dot], wide: number) {
  const long = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const a = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const n = Math.max(3, Math.round(long / 0.2));
  const mark = distinct(color, [site.look.pale, site.look.ink], 70);
  for (let i = 1; i < n; i++) {
    const p = between(from, to, i / n);
    pen.line(site.look.ink, 0.062, polar(wide * 0.36, a + Math.PI / 2, ...p), polar(wide * 0.36, a - Math.PI / 2, ...p));
    pen.line(mark, 0.036, polar(wide * 0.34, a + Math.PI / 2, ...p), polar(wide * 0.34, a - Math.PI / 2, ...p));
  }
}

/** A frame with ladders, and everybody on their own way up */
function endless(pen: Pen, crew: Crew, sides: 3 | 4, turned: boolean) {
  const { site, k, who, here } = crew;
  const { tones, paints } = site;
  const unit = 0.205 * crew.size;
  const frame = frameOf(sides, sides === 3 ? 5.4 : 4.2, unit);
  const own = tones[wrap(k, tones.length)];
  const drop = sides === 3 ? 0.22 : 0;
  const spin = turned ? (sides === 3 ? Math.PI : Math.PI / 4) : 0;
  pen.at(0, turned ? -drop : drop, 1, (p) => {
    const tone = (i: number) => own[sides === 3 ? i : [0, 1, 2, 1][i]];
    for (const [i, piece] of frame.pieces.entries()) p.poly(tone(i), piece, 0.03);
    const wide = unit * (sides === 3 ? 0.866 : 1);
    for (const [i, side] of frame.sides.entries()) rungs(p, site, tone(i), [between(...side, 0.07), between(...side, 0.93)], wide);
  }, spin);
  const same = who(0);
  // One climbs on each side. Two of them are the same one, who passes himself.
  for (const [i, [from, to]] of frame.sides.entries()) {
    if (!here(i)) continue;
    const place = (dot: Dot): Dot => { const [x, y] = polar(Math.hypot(...dot), Math.atan2(dot[1], dot[0]) + spin); return [x, y + (turned ? -drop : drop)]; };
    const [a, b] = [place(from), place(to)];
    const [x, y] = between(a, b, 0.3 + (i % 2) * 0.12);
    const up = Math.atan2(b[1] - a[1], b[0] - a[0]) + Math.PI / 2;
    const color = paints[wrap(k + i, paints.length)];
    const [ox, oy] = polar(0.12, up);
    painter(pen, i < 2 ? same : who(i), x + ox, y + oy, up, posed('climb', { face: -1, hands: [[-0.1, -0.88], [-0.24, -0.62]], feet: [[-0.1, -0.12], [-0.08, 0]], neck: [0.02, -0.72], hip: [0.04, -0.42], mood: i % 2 ? 'open' : 'smile' }), i % 2 ? [null, brush(site, color, Math.PI + 0.5)] : [null, pot(site, color)]);
  }
  if (!turned && here(5)) {
    const [from, to] = frame.sill;
    const color = paints[wrap(k + 3, paints.length)];
    painter(pen, who(5), mix(from[0], to[0], 0.36), from[1] + drop, 0, posed('hold', { hands: [[0.1, -0.46], [0.26, -0.76]], arms: [1, 1], mood: 'puff' }), [pot(site, color), roller(site, color, -0.3)]);
  }
}

// ── A crate whose back post stands in front ─────────

type Room = readonly [number, number, number];
const iso = ([x, y, z]: Room): Dot => [(x - y) * 0.866, (x + y) * 0.5 - z];

function beam(pen: Pen, [light_, mid, dark]: readonly [string, string, string], [x0, y0, z0]: Room, [x1, y1, z1]: Room) {
  pen.poly(light_, [iso([x0, y0, z1]), iso([x1, y0, z1]), iso([x1, y1, z1]), iso([x0, y1, z1])]);
  pen.poly(mid, [iso([x0, y1, z1]), iso([x1, y1, z1]), iso([x1, y1, z0]), iso([x0, y1, z0])]);
  pen.poly(dark, [iso([x1, y0, z1]), iso([x1, y1, z1]), iso([x1, y1, z0]), iso([x1, y0, z0])]);
}

function ladder(pen: Pen, site: Site, color: string, from: Dot, to: Dot, wide: number) {
  const a = Math.atan2(to[1] - from[1], to[0] - from[0]) + Math.PI / 2;
  const n = Math.round(Math.hypot(to[0] - from[0], to[1] - from[1]) / 0.2);
  const [dx, dy] = polar(wide / 2, a);
  for (let i = 1; i < n; i++) { const [x, y] = between(from, to, i / n); pen.limb(light(site.look, color, 0.3), [[x - dx, y - dy], [x + dx, y + dy]], [0.022]); }
  for (const s of [-1, 1]) pen.limb(color, [[from[0] + dx * s, from[1] + dy * s], [to[0] + dx * s, to[1] + dy * s]], [0.036]);
}

function crate(pen: Pen, crew: Crew) {
  const { site, k, who, here, size } = crew;
  const { tones, paints } = site;
  const color = tones[wrap(k, tones.length)];
  const [w, d, h, t] = [1.5 * size, 0.92 * size, 1.36 * size, 0.17 * size];
  const [cx, cy] = iso([w / 2, d / 2, h / 2]);
  pen.at(-cx, -cy + 0.12, 1, (p) => {
    const post = (x: number, y: number) => beam(p, color, [x, y, t], [x + t, y + t, h - t]);
    beam(p, color, [0, 0, 0], [w, t, t]);
    beam(p, color, [0, 0, 0], [t, d, t]);
    post(0, 0);
    post(w - t, 0);
    post(0, d - t);
    const floor = iso([w * 0.52, d * 0.66, t]);
    if (here(0)) painter(p, who(0), floor[0] - 0.36, floor[1] - 0.02, 0, posed('hold', { hands: [[0.1, -0.46], [0.26, -0.8]], arms: [1, 1] }), [pot(site, paints[wrap(k, paints.length)]), roller(site, paints[wrap(k, paints.length)], -0.4)]);
    // The ladder stands inside, and leans on the outside
    const foot = iso([w * 0.72, d * 0.5, t]);
    const head = iso([w * 0.98, d * 0.98, h + 0.12]);
    ladder(p, site, site.wood, foot, head, 0.26);
    beam(p, color, [0, d - t, 0], [w, d, t]);
    beam(p, color, [w - t, 0, 0], [w, d, t]);
    beam(p, color, [0, 0, h - t], [w, t, h]);
    beam(p, color, [0, 0, h - t], [t, d, h]);
    beam(p, color, [w - t, 0, h - t], [w, d, h]);
    beam(p, color, [0, d - t, h - t], [w, d, h]);
    post(w - t, d - t);
    // Upper part of the ladder again, now before the beams, and the post from the back as well
    p.clip((c) => c.rect(-3, -6, 9, 6 + mix(foot[1], head[1], 0.46)), () => ladder(p, site, site.wood, foot, head, 0.26));
    const [bx, by] = [iso([0, 0, 0]), iso([t, t, h - t])];
    p.clip((c) => c.rect(bx[0] - t, by[1] + t * 0.98, t * 2, iso([0, d, 0])[1] + 1), () => post(0, 0));
    if (here(1)) { const [x, y] = between(foot, head, 0.62); painter(p, who(1), x + 0.05, y + 0.12, 0.1, posed('climb', { face: 1, hands: [[0.14, -0.84], [0.1, -0.64]], mood: 'open' })); }
    const roof = iso([w * 0.3, d - t / 2, h]);
    if (here(2)) painter(p, who(2), roof[0], roof[1] + 0.02, 0, posed('bend', { face: -1, hands: [[-0.26, -0.24], [-0.32, -0.16]], mood: 'smile' }), [null, brush(site, paints[wrap(k + 1, paints.length)], 2.4)]);
  });
  if (here(3)) rising(pen, site, -1.02 * size, 0.36, k + 2);
}

// ── Posts and rungs that cannot agree which one is in front ─────────

function stubborn(pen: Pen, crew: Crew) {
  const { site, k, who, here, size } = crew;
  const { tones, paints } = site;
  const [a, b] = [tones[wrap(k, tones.length)], tones[wrap(k + 1, tones.length)]];
  const [w, h, t] = [1.36 * size, 2.0 * size, 0.2 * size];
  const lift = t * 0.5;
  const post = (x: number, from: number, to: number) => {
    pen.poly(a[1], [[x, from], [x + t, from + lift], [x + t, to + lift], [x, to]]);
    pen.poly(a[2], [[x + t, from + lift], [x + t * 2, from], [x + t * 2, to], [x + t, to + lift]]);
  };
  const cap = (x: number, y: number) => pen.poly(a[0], [[x, y], [x + t, y - lift], [x + t * 2, y], [x + t, y + lift]]);
  const x0 = -w / 2 - t;
  const rung = (y: number) => {
    pen.poly(b[0], [[x0 - 0.16, y - t * 0.55], [x0 + 0.04, y - t * 0.9], [x0 + w + t * 2 + 0.2, y - t * 0.9], [x0 + w + t * 2 + 0.02, y - t * 0.55]]);
    pen.box(b[1], x0 - 0.16, y - t * 0.55, w + t * 2 + 0.18, t * 0.9, 0);
    const end = x0 + w + t * 2;
    pen.poly(b[2], [[end + 0.02, y - t * 0.55], [end + 0.2, y - t * 0.9], [end + 0.2, y], [end + 0.02, y + t * 0.35]]);
  };
  const ys = [-0.62, -0.2, 0.22, 0.64].map((y) => y * size);
  post(x0, -h / 2, h / 2);
  for (const y of ys) rung(y);
  post(x0 + w, -h / 2, h / 2);
  // On the left the rungs change their mind in turns
  for (const [i, y] of ys.entries()) if (i % 2) post(x0, y - t * 0.95, y + t * 0.4);
  for (const x of [x0, x0 + w]) cap(x, -h / 2);
  const color = paints[wrap(k + 2, paints.length)];
  if (here(0)) { // From the front and from the back at once
    const x = x0 + w + t;
    pen.clip((c) => { c.rect(x + t * 0.98, -3, 3, 6); c.rect(-3, -3, 3 + x - t * 0.98, 6); }, () => painter(pen, who(0), x, 0.98 * size, 0, posed('cheer', { face: 0, hands: [[-0.36, -0.62], [0.36, -0.62]], mood: 'laugh', feet: [[-0.28, 0], [0.28, 0]] })));
    pen.at(x, 0.98 * size, FOLK, (p) => { p.at(0.02, -0.92, 0.17, (q) => drawHead(q, { ...who(0) }, 0, 'laugh'), 0, false, 0.11); p.at(-0.36, -0.62, 1, brush(site, color, 0.2)); p.at(0.36, -0.62, 1, brush(site, color, 0.2), 0, true); }, 0, false, 0.019);
  }
  if (here(1)) painter(pen, who(1), -0.14, ys[1] - t * 0.7, 0, posed('sit', { hip: [0, -0.06], neck: [0, -0.37], hands: [[0.2, -0.24], [0.14, -0.12]], feet: [[0.08, 0.32], [0.18, 0.28]], mood: 'shut' }), [pot(site, color), null]);
  if (here(2)) painter(pen, who(2), 0.12, ys[0] - t * 0.8, 0, posed('hold', { face: 1, hands: [[0.1, -0.5], [0.24, -0.84]], arms: [1, 1] }), [null, roller(site, color, -0.6)]);
  if (here(3)) painter(pen, who(3), -0.24, ys[2] + t * 0.42, Math.PI, posed('stand', { mood: 'open', face: 1, hands: [[0.2, -0.4], [0.28, -0.62]] }), [null, brush(site, color)]);
}

/** Only a ladder, for once. The foreman does not trust it. */
function plain(pen: Pen, crew: Crew) {
  const { site, k, who, here, size } = crew;
  const { tones, paints, steel, look } = site;
  const color = tones[wrap(k, tones.length)][1];
  ladder(pen, site, deep(look, color, 0.24), [0.5 * size, 1.05 * size], [0.02, -0.92 * size], 0.4);
  ladder(pen, site, color, [-0.5 * size, 1.08 * size], [-0.02, -0.92 * size], 0.44);
  const paint = paints[wrap(k + 1, paints.length)];
  if (here(0)) painter(pen, who(0), -0.18, 0.12, 0.1, posed('climb', { face: 1, mood: 'smile' }), [null, brush(site, paint)]);
  if (here(1)) painter(pen, { ...who(1), hat: 'helmet', hatColor: site.gold }, 0.98 * size, 1.06 * size, 0, posed('point', { face: 1, hands: [[0.14, -0.5], [0.28, -0.88]], mood: 'open' }), [(p) => { p.box(look.pale, -0.05, -0.14, 0.17, 0.22, 0.01); p.box(steel, 0, -0.16, 0.07, 0.04, 0.01); for (const y of [-0.08, -0.02, 0.04]) p.line(look.ink, 0.012, [-0.02, y], [0.08, y]); }, null], true);
  if (here(2)) rising(pen, site, -1.0 * size, 0.96 * size, k + 2);
}

// scheme-mode: semantic — each frame shows one colour of the palette in three tones, the walls stay softer
export const endlessLadderPainters: PatternGenerator = {
  name: 'endless-ladder-painters',
  displayName: 'Endless Ladder Painters',
  description:
    'Painters climb ladders that begin where they end: one paints the wall from the front and the back at once, a pot of paint falls upward, one passes himself on the way, and the foreman wanted it done by yesterday.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ladderSize = getParam(options, paramDefs, 'ladderSize');
    const paradox = getParam(options, paramDefs, 'paradox');
    const painters = getParam(options, paramDefs, 'painters');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.21, 38);
    const [slideX, slideY, firstKind, firstTone, firstWall] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.018);
    const solo = (level: number) => toned(look, brights[0], level);

    const three = (hue: number, level: number): readonly [string, string, string] => {
      const base = near(look, hue, level);
      return [light(look, base, 0.42), base, deep(look, base, 0.34)];
    };
    const soft = (hue: number): readonly [string, string] => {
      const base = night ? lerpColor(near(look, hue, 0.4), ink, 0.6) : lerpColor(near(look, hue, 0.82), pale, 0.42);
      return [base, night ? light(look, base, 0.13) : lerpColor(near(look, hue, 0.74), pale, 0.2)];
    };
    const site: Site = {
      look,
      tones: single ? [[solo(0.84), solo(0.56), solo(0.32)], [solo(0.78), solo(0.5), solo(0.28)]] : [three(5, 0.54), three(215, 0.5), three(44, 0.74), three(150, 0.48), three(330, 0.62), three(280, 0.48)],
      walls: single ? [[solo(night ? 0.14 : 0.94), solo(night ? 0.2 : 0.86)], [solo(night ? 0.18 : 0.9), solo(night ? 0.25 : 0.82)], [solo(night ? 0.11 : 0.97), solo(night ? 0.17 : 0.89)]] : [soft(44), soft(200), soft(345), soft(130), soft(20), soft(265)],
      paints: single ? [solo(0.72), solo(0.44), solo(0.86)] : [near(look, 5, 0.56), near(look, 46, 0.78), near(look, 190, 0.6), near(look, 330, 0.66), near(look, 150, 0.52)],
      gold: single ? solo(0.82) : near(look, 44, 0.78),
      wood: single ? solo(night ? 0.62 : 0.36) : near(look, 28, night ? 0.6 : 0.5),
      steel: lerpColor(pale, ink, 0.24),
    };
    const { walls, paints } = site;

    // Walls: large cubes, each side with a paper of its own
    const [wide, high] = [2.86, 2.52];
    const [offX, offY] = [(slideX - 0.5) * wide, (slideY - 0.5) * high];
    const [r0, r1] = [Math.floor((-halfY - offY) / high) - 1, Math.ceil((halfY - offY) / high) + 1];
    const [hw, edge] = [wide / 2, high / 1.5];
    const cells: { x: number; y: number; own: number[]; serial: number; col: number; row: number }[] = [];
    for (let row = r0; row <= r1; row++) {
      const shift = offX + wrap(row, 2) * wide * 0.5;
      const [c0, c1] = span(halfX, shift, wide);
      for (let col = c0; col <= c1; col++) cells.push({ x: shift + col * wide, y: offY + row * high, own: rolls(cellAt(col, row), 12), serial: col * 2 + row * 3, col, row });
    }
    for (const { x, y, serial } of cells) {
      if (Math.abs(x) > halfX + hw || Math.abs(y) > halfY + edge) continue;
      const faces: readonly (readonly [Dot, Dot, Dot, number])[] = [
        [[x, y], [hw, -edge / 2], [-hw, -edge / 2], 0],
        [[x, y], [-hw, -edge / 2], [0, edge], 1],
        [[x, y], [hw, -edge / 2], [0, edge], 2],
      ];
      for (const [[ox, oy], [ax, ay], [bx, by], i] of faces) {
        const [base, mark] = walls[wrap(serial + i * 2 + Math.floor(firstWall * walls.length), walls.length)];
        const tone = [light(look, base, night ? 0.1 : 0.2), base, deep(look, base, night ? 0.24 : 0.08)][i];
        const spot = (u: number, v: number): Dot => [ox + ax * u + bx * v, oy + ay * u + by * v];
        const patch = (color: string, dots: readonly Dot[]) => { ctx.fillStyle = color; ctx.beginPath(); polygonOf(ctx, dots.map(([u, v]) => spot(u, v))); ctx.fill(); };
        patch(tone, [[0, 0], [1, 0], [1, 1], [0, 1]]);
        if (unit < 16) continue;
        const kind = wrap(serial * 2 + i * 3, 6);
        const n = 7;
        if (kind === 0) for (let q = 0; q < n; q += 2) patch(mark, [[q / n, 0], [(q + 1) / n, 0], [(q + 1) / n, 1], [q / n, 1]]);
        else if (kind === 1) { for (let q = 0; q < 6; q++) for (let r = 0; r < 6; r++) if ((q + r) % 2) patch(mark, [[q / 6, r / 6], [(q + 1) / 6, r / 6], [(q + 1) / 6, (r + 1) / 6], [q / 6, (r + 1) / 6]]); } else if (kind === 2) for (let r = 0; r < 5; r++) patch(mark, [...Array.from({ length: 9 }, (_, q): Dot => [q / 8, (r + 0.3 + (q % 2) * 0.4) / 5.4]), ...Array.from({ length: 9 }, (_, q): Dot => [1 - q / 8, (r + 0.75 + (q % 2) * 0.4) / 5.4])]);
        else if (kind === 3) { for (let q = 0; q < 5; q++) for (let r = 0; r < 5; r++) { const [u, v] = [(q + 0.5) / 5, (r + 0.5) / 5]; patch(mark, [[u - 0.075, v], [u, v - 0.075], [u + 0.075, v], [u, v + 0.075]]); } } else if (kind === 4) for (let r = 0; r < n; r += 2) patch(mark, [[0, r / n], [1, r / n], [1, (r + 1) / n], [0, (r + 1) / n]]);
        else for (let q = 0; q < 5; q++) for (let r = 0; r < 5; r++) { const [u, v] = [(q + 0.5) / 5, (r + 0.5) / 5]; patch(mark, Array.from({ length: 10 }, (_, s): Dot => polar(0.07, (s / 10) * TAU, u, v))); }
      }
      ctx.strokeStyle = night ? withAlpha(pale, 0.3) : withAlpha(ink, 0.55);
      ctx.lineWidth = 0.022;
      ctx.beginPath();
      for (const [dx, dy] of [[-hw, -edge / 2], [hw, -edge / 2], [0, edge]]) { ctx.moveTo(x, y); ctx.lineTo(x + dx, y + dy); }
      ctx.stroke();
    }
    for (const { x, y, own, serial, col, row } of cells) {
      if (Math.abs(x) > halfX + 2 || Math.abs(y) > halfY + 2) continue;
      const k = serial + Math.floor(firstTone * 30);
      const kind = own[0] > paradox ? 5 : wrap(col * 2 + row + Math.floor(firstKind * 5), 5);
      const crew: Crew = {
        site, k, own, size: ladderSize,
        here: (i) => wrap(own[1] + i * 0.37, 1) < painters,
        who: (i) => {
          const roll = wearAt(col * 9 + i, row);
          const w = { ...wearOf(look, roll, walls[0][0], paints), legs: 'trousers' as const };
          const [a, b] = rolls(roll, 2);
          const all: readonly Species[] = ['cat', 'bear', 'fox', 'rabbit', 'dog', 'pig'];
          if (a < 0.24) return dressBeast(look, w, coatOf(look, all[Math.floor(b * all.length)], a * 4));
          return { ...w, hat: (['cap', 'scarf', 'none', 'straw', 'helmet'] as const)[Math.floor(b * 5)], hatColor: distinct(w.hair, [paints[Math.floor(a * paints.length)], pale], 80) };
        },
      };
      pen.at(x, y, 1, (p) => {
        if (kind === 0) endless(p, crew, 3, false);
        else if (kind === 1) crate(p, crew);
        else if (kind === 2) endless(p, crew, 4, false);
        else if (kind === 3) endless(p, crew, 3, true);
        else if (kind === 4) stubborn(p, crew);
        else plain(p, crew);
      });
    }
    ctx.restore();
  },
};

function polygonOf(ctx: Ctx, dots: readonly Dot[]) {
  for (const [i, [x, y]] of dots.entries()) ctx[i ? 'lineTo' : 'moveTo'](x, y);
  ctx.closePath();
}
