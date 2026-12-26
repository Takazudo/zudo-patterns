import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bubbleSize', label: 'Bubble Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'scenes', label: 'Scenes', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'audience', label: 'Audience', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.75 }),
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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top' | 'swim' | 'sou';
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
  /** 0 plain, 1 stripes, 2 dots, 3 a band, 4 diamonds, 5 checks, 6 stripes along the body, 7 flowers */
  cloth: number;
  legs: 'trousers' | 'shorts' | 'skirt' | 'bare';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
  /** Grey hair and a few lines */
  old?: boolean;
  /** Rims of tinted glasses */
  glasses?: string;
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
    cloth: Math.floor(own[9] * 8),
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
function drawHead(pen: Pen, { skin, hair, style, hat, hatColor, old, glasses }: Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor' | 'old' | 'glasses'>, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => drawHead(other, { skin, hair, style, hat, hatColor, old, glasses }, 1, mood), 0, true);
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
  if (old && pen.pixel > 9) for (const side of front ? [-1, 1] : [-1]) pen.arc(withAlpha(feature, 0.55), 0.06, front ? side * 0.62 : 0.1, 0.12, 0.2, side < 0 ? Math.PI * 0.8 : -Math.PI * 0.2, side < 0 ? Math.PI * 1.2 : Math.PI * 0.2);
  if (glasses) {
    for (const side of [-1, 1]) {
      pen.disc(withAlpha(glasses, 0.35), cx + side * (gap + 0.03), 0.02, 0.25, 0.24);
      pen.arc(glasses, 0.085, cx + side * (gap + 0.03), 0.02, 0.25, 0, TAU);
    }
    if (!front) pen.line(glasses, 0.08, [cx - gap - 0.26, 0], [-0.3, 0.02]);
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
  else if (hat === 'swim') {
    pen.form(color, dome(-0.22, -1.62));
    for (const [x, y] of [[-0.6, -0.72], [0, -0.98], [0.6, -0.72]]) {
      for (let i = 0; i < 5; i++) pen.disc(light(look, color, 0.65), ...polar(0.16, (i / 5) * TAU, x, y), 0.13);
      pen.disc(deep(look, color, 0.4), x, y, 0.09);
    }
  } else if (hat === 'sou') {
    pen.ball(color, front ? 0 : -0.24, -0.42, 1.42, 0.34, front ? 0 : -0.24);
    pen.form(color, dome(-0.42, -1.6));
  } else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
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
    if (cloth === 5) {
      for (const a of [0.2, 0.5, 0.8]) pen.line(trim, 0.024, at(a, -0.2), at(a, 0.2));
      for (const b of [-0.06, 0, 0.06]) pen.line(trim, 0.012, at(0, b), at(1.1, b));
    }
    if (cloth === 6) for (const b of [-0.09, -0.045, 0, 0.045, 0.09]) pen.line(trim, 0.017, at(0, b), at(1.2, b));
    if (cloth === 7) for (let i = 0; i < 8; i++) {
      const [x, y] = at(0.18 + Math.floor(i / 2) * 0.24, (i % 2 ? 0.045 : -0.045) + (Math.floor(i / 2) % 2) * 0.03);
      for (let k = 0; k < 4; k++) pen.disc(trim, ...polar(0.012, k * 1.57 + i, x, y), 0.0115);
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

/** The middle of the picture is the origin, and one unit is `share` of its short side. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, 0.012), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

// ── Foam ─────────

interface Bubble {
  x: number;
  y: number;
  /** Size of a free bubble */
  r: number;
  row: number;
  col: number;
  /** Distance to the rim in `RAYS` directions */
  rim: number[];
}
const RAYS = 56;

/** Flat walls where bubbles touch, round ones where they are free, and soft corners */
function blow(bubble: Omit<Bubble, 'rim'>, others: readonly Omit<Bubble, 'rim'>[]): number[] {
  const walls = others.flatMap((other) => {
    const [dx, dy] = [other.x - bubble.x, other.y - bubble.y];
    const far = Math.hypot(dx, dy);
    if (far < 0.001 || far > bubble.r + other.r + 0.12) return [];
    return [[dx / far, dy / far, Math.max(0.15, (far * far + bubble.r ** 2 - other.r ** 2) / (2 * far))] as const];
  });
  return Array.from({ length: RAYS }, (_, i) => {
    const [cx, cy] = polar(1, (i / RAYS) * TAU);
    let sum = (1 / (bubble.r * 1.06)) ** 14;
    for (const [nx, ny, d] of walls) {
      const along = cx * nx + cy * ny;
      if (along > 0.05) sum += (along / d) ** 14;
    }
    return sum ** (-1 / 14);
  });
}
const rimOf = (rim: readonly number[], less: number) => (c: Ctx) => {
  rim.forEach((r, i) => c.lineTo(...polar(r - less, (i / RAYS) * TAU)));
  c.closePath();
};

// ── Scenes. The stage goes from -1 to 1 and its boards lie at y = 0.62. ─────────

interface Troupe {
  look: Look;
  line: string;
  one: string;
  two: string;
  three: string;
  wood: string;
  gold: string;
  cast: readonly Wear[];
}
type Scene = (pen: Pen, troupe: Troupe) => void;
const BOARDS = 0.62;
const act = (pen: Pen, wear: Wear, x: number, pose: Pose, extra?: Extras, size = 1.12, mirror = false) => pen.at(x, BOARDS + 0.06, size, (p) => drawPerson(p, wear, pose, extra), 0, mirror, 0.024);
const STAND = { hip: [0, -0.46], neck: [0, -0.78], feet: [[-0.08, 0], [0.08, 0]] } as const;

function crown(gold: string) {
  return (p: Pen) => p.poly(gold, [[-0.8, -0.72], [-0.95, -1.7], [-0.42, -1.2], [0, -1.8], [0.42, -1.2], [0.95, -1.7], [0.8, -0.72]]);
}
function heart(pen: Pen, color: string, x: number, y: number, r: number) {
  pen.form(color, (c) => {
    c.moveTo(x, y + r);
    c.bezierCurveTo(x - r * 1.7, y - r * 0.1, x - r * 0.9, y - r * 1.2, x, y - r * 0.4);
    c.bezierCurveTo(x + r * 0.9, y - r * 1.2, x + r * 1.7, y - r * 0.1, x, y + r);
  }, 0.02);
}

const SCENES: readonly Scene[] = [
  (pen, { cast, look, gold, one }) => { // The queen has a long train
    pen.form(one, (c) => {
      c.moveTo(0.02, -0.1);
      c.quadraticCurveTo(-0.3, 0.5, -0.86, 0.6);
      c.lineTo(-0.86, 0.72);
      c.lineTo(0.16, 0.72);
      c.closePath();
    });
    for (let i = 0; i < 6; i++) pen.disc(look.pale, -0.78 + i * 0.15, 0.665, 0.024);
    act(pen, { ...cast[0], legs: 'skirt', hat: 'none', style: 2, top: one, low: one, sleeve: 0.95 }, 0.1, { ...STAND, hands: [[-0.1, -0.6], [0.3, -0.9]], mood: 'shut' }, { head: crown(gold), held: [null, (p) => {
      p.line(gold, 0.03, [-0.02, 0.24], [0.03, -0.16]);
      p.ball(gold, 0.035, -0.19, 0.05);
    }] });
  },
  (pen, { cast, look, line, one, two }) => { // A ghost, and one who is afraid of it
    pen.form(look.pale, (c) => {
      c.moveTo(-0.72, 0.68);
      c.bezierCurveTo(-0.8, -0.9, 0.06, -0.9, 0, 0.68);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(-0.09 - i * 0.18, 0.54 + (i % 2) * 0.06, -0.18 - i * 0.18, 0.68);
      c.closePath();
    }, 0.026);
    for (const s of [-1, 1]) pen.disc(line, -0.35 + s * 0.1, -0.24, 0.045, 0.07);
    pen.disc(line, -0.35, -0.04, 0.06, 0.08);
    pen.limb(look.pale, [[-0.12, 0.06], [0.06, -0.06], [0.14, -0.2]], [0.08, 0.07, 0.05]);
    for (const s of [-1, 1]) pen.ball(two, -0.35 + s * 0.13, 0.68, 0.09, 0.045);
    act(pen, { ...cast[1], top: one }, 0.46, { ...STAND, neck: [0.06, -0.76], hands: [[-0.1, -0.86], [0.16, -0.88]], feet: [[-0.1, 0], [0.2, -0.04]], face: -1, mood: 'open' });
  },
  (pen, { cast, look, line, wood, gold, two }) => { // At sea in a boat of boards
    pen.line(line, 0.05, [0, 0.3], [0, -0.78]);
    pen.poly(look.pale, [[0.05, -0.76], [0.5, 0.0], [0.05, 0.0]]);
    pen.poly(two, [[-0.05, -0.62], [-0.36, 0.0], [-0.05, 0.0]]);
    act(pen, { ...cast[2], hat: 'cap' }, -0.34, { ...STAND, hands: [[-0.14, -0.56], [0.12, -0.9]], mood: 'smile' }, { held: [null, (p) => p.limb(gold, [[-0.06, 0.02], [0.14, -0.04]], [0.024, 0.036])] }, 0.94);
    pen.poly(wood, [[-0.78, 0.18], [0.8, 0.18], [0.56, 0.62], [-0.54, 0.62]]);
    pen.line(gold, 0.05, [-0.68, 0.3], [0.7, 0.3]);
    const sea = look.single ? look.brights[0] : near(look, 205, 0.52);
    for (const [y, dx, tone] of [[0.5, 0, sea], [0.66, 0.14, light(look, sea, 0.4)]] as const) pen.form(tone, (c) => {
      c.moveTo(-1.3, 1.2);
      c.lineTo(-1.3 + dx, y);
      for (let i = 0; i < 9; i++) c.quadraticCurveTo(-1.15 + dx + i * 0.3, y - 0.24, -1 + dx + i * 0.3, y);
      c.lineTo(1.6, 1.2);
      c.closePath();
    }, 0.022);
  },
  (pen, { cast, look, line, one, two }) => { // A duel
    const blade = (turn: number) => (p: Pen) => p.at(0, 0, 1, (q) => {
      q.line(line, 0.034, [0, 0], [0.44, 0]);
      q.line(look.pale, 0.018, [0.04, 0], [0.43, 0]);
      q.ball(two, 0.03, 0, 0.03, 0.06);
    }, turn);
    const pose: Pose = { hip: [-0.02, -0.42], neck: [0.05, -0.74], hands: [[-0.24, -0.86], [0.27, -0.72]], feet: [[-0.3, 0], [0.22, 0]], mood: 'smile' };
    act(pen, { ...cast[0], top: one, hat: 'straw' }, -0.5, pose, { held: [null, blade(-0.5)] });
    act(pen, { ...cast[1], top: two, hat: 'none' }, 0.5, pose, { held: [null, blade(-0.62)] }, 1.12, true);
  },
  (pen, { cast, look, line, one, two, three }) => { // A dragon with four shoes
    for (const [x, w] of [[-0.42, 0], [-0.26, 1], [0.14, 2], [0.3, 0]] as const) {
      pen.limb(cast[w].low, [[x, 0.2], [x + 0.02, 0.62]], [0.07, 0.055]);
      pen.ball(cast[w].shoe, x + 0.05, 0.66, 0.1, 0.05);
    }
    const back: Dot[] = [[-0.94, -0.04], [-0.6, -0.12], [-0.3, -0.4], [0.1, -0.28], [0.34, -0.42], [0.5, -0.2], [0.4, 0.26], [0, 0.34], [-0.46, 0.34], [-0.68, 0.12]];
    for (const [x, y] of [[-0.56, -0.16], [-0.36, -0.36], [-0.14, -0.4], [0.08, -0.34]]) pen.poly(three, [[x - 0.09, y + 0.08], [x, y - 0.17], [x + 0.1, y + 0.08]]);
    pen.blob(one, back);
    for (let i = 0; i < 7; i++) pen.disc(two, -0.46 + (i % 4) * 0.22 + (i > 3 ? 0.11 : 0), -0.08 + (i > 3 ? 0.18 : 0), 0.05);
    pen.blob(one, [[0.24, -0.6], [0.46, -0.72], [0.72, -0.52], [0.96, -0.4], [0.94, -0.2], [0.6, -0.14], [0.3, -0.2]]);
    pen.poly(look.pale, [[0.62, -0.2], [0.68, -0.08], [0.72, -0.21], [0.78, -0.09], [0.82, -0.22]], 0.014);
    pen.ball(look.pale, 0.48, -0.5, 0.09);
    pen.disc(line, 0.51, -0.49, 0.045);
    for (const [a, r] of [[-0.2, 0.05], [0, 0.07], [0.2, 0.05]]) pen.limb(near(look, 30, 0.66), [[0.96, -0.24 + a * 0.3], [1.2, -0.2 + a]], [r * 0.5, r]);
  },
  (pen, { cast, look, line, one, gold }) => { // The needle has a ticket
    const steel = lerpColor(look.ink, look.pale, 0.72);
    for (const s of [-1, 1]) {
      pen.limb(line, [[s * 0.03, 0.4], [s * 0.1, 0.66]], [0.025, 0.022]);
      pen.ball(one, s * 0.15, 0.67, 0.09, 0.045);
    }
    pen.form(steel, (c) => {
      c.moveTo(0, 0.6);
      c.quadraticCurveTo(-0.17, -0.3, -0.13, -0.76);
      c.quadraticCurveTo(0, -1, 0.13, -0.76);
      c.quadraticCurveTo(0.17, -0.3, 0, 0.6);
    });
    pen.form(line, (c) => c.ellipse(0, -0.7, 0.045, 0.13, 0, 0, TAU), 0);
    pen.curve(one, 0.04, [[0, -0.66], [0.3, -0.76], [0.42, -0.4], [0.62, -0.3], [0.6, 0.1]]);
    for (const s of [-1, 1]) pen.disc(line, s * 0.055, -0.3, 0.025, 0.036);
    pen.arc(line, 0.022, 0, -0.24, 0.055, 0.3, Math.PI - 0.3);
    pen.limb(line, [[-0.12, -0.06], [-0.34, 0.06], [-0.46, -0.12]], [0.022, 0.02, 0.02]);
    pen.at(-0.52, -0.24, 1, (p) => {
      p.box(gold, -0.17, -0.12, 0.34, 0.22, 0.03);
      p.line(line, 0.016, [0.07, -0.1], [0.07, 0.08]);
      p.form(line, (c) => c.arc(-0.04, -0.01, 0.045, 0, TAU), 0);
    }, -0.2);
    // The usher is not sure
    act(pen, { ...cast[2], hat: 'cap' }, 0.62, { ...STAND, hands: [[-0.22, -0.96], [0.12, -0.52]], face: -1, mood: 'open' }, undefined, 0.9);
  },
  (pen, { cast, look, line, one, two }) => { // A magician and something in the hat
    act(pen, { ...cast[0], top: one, trim: two, cloth: 4, hat: 'turban', sleeve: 0.95 }, -0.36, { ...STAND, hands: [[-0.24, -0.92], [0.3, -0.84]], mood: 'laugh' }, { held: [null, (p) => {
      p.line(line, 0.03, [0, 0], [0.18, 0.02]);
      p.disc(look.pale, 0.19, 0.02, 0.026);
    }] });
    for (const s of [-1, 1]) pen.limb(look.pale, [[0.46 + s * 0.06, -0.1], [0.44 + s * 0.12, -0.32], [0.46 + s * 0.13, -0.5]], [0.04, 0.052, 0.03]);
    pen.ball(look.pale, 0.46, -0.03, 0.16, 0.15);
    for (const s of [-1, 1]) pen.disc(line, 0.46 + s * 0.06, -0.05, 0.022, 0.03);
    pen.disc(two, 0.46, 0.01, 0.026);
    pen.poly(line, [[0.24, 0.12], [0.68, 0.12], [0.62, 0.62], [0.3, 0.62]]);
    pen.box(line, 0.16, 0.07, 0.6, 0.08, 0.04);
    pen.flat(one, 0.27, 0.2, 0.38, 0.09);
  },
  (pen, { cast, look, one, two, three }) => { // Dying takes a long time
    pen.box(two, -0.8, 0.3, 1.5, 0.2, 0.06);
    pen.limb(two, [[0.6, 0.32], [0.76, 0.1], [0.72, -0.12]], [0.09, 0.09, 0.07]);
    for (const x of [-0.7, 0.56]) pen.line(deep(look, two, 0.4), 0.06, [x, 0.5], [x, 0.66]);
    pen.at(0.02, 0.28, 1.12, (p) => drawPerson(p, { ...cast[1], top: one, low: one, legs: 'skirt', style: 1, hat: 'none' }, { hip: [-0.02, -0.06], neck: [0.3, -0.13], hands: [[0.36, -0.42], [0.1, 0.14]], feet: [[-0.42, -0.02], [-0.48, 0]], face: 0, mood: 'sleep', nod: 0.1, arms: [1, 1] }), 0, false, 0.024);
    for (const [x, y] of [[0.1, 0.6], [0.22, 0.64], [-0.02, 0.65]]) for (let i = 0; i < 5; i++) pen.disc(i ? three : look.pale, ...polar(i ? 0.036 : 0, i * 1.571, x, y), 0.03);
    // Another act may be needed
    act(pen, { ...cast[2] }, -0.52, { ...STAND, hands: [[-0.1, -0.88], [0.12, -0.88]], face: 0, mood: 'shut' }, undefined, 0.8);
  },
  (pen, { cast, look, line, wood, gold }) => { // A horse, and its two halves do not agree
    const coat = lerpColor(wood, look.pale, 0.2);
    for (const [x, d, w] of [[-0.42, -0.1, 0], [-0.3, 0.1, 0], [0.12, -0.1, 1], [0.24, 0.12, 1]] as const) {
      pen.limb(cast[w].low, [[x, 0.16], [x + d, 0.62]], [0.075, 0.055]);
      pen.ball(cast[w].shoe, x + d + 0.04, 0.66, 0.1, 0.045);
    }
    pen.curve(line, 0.07, [[-0.56, -0.1], [-0.76, 0.04], [-0.72, 0.34]]);
    pen.blob(coat, [[-0.6, -0.1], [-0.4, -0.26], [0, -0.16], [0.28, -0.26], [0.42, 0.04], [0.3, 0.28], [-0.1, 0.2], [-0.5, 0.3], [-0.64, 0.1]]);
    for (const [x, y] of [[-0.4, -0.02], [-0.1, 0.02], [0.16, -0.04]]) pen.blob(look.pale, [[x - 0.09, y], [x, y - 0.08], [x + 0.1, y], [x, y + 0.09]], 0);
    pen.limb(coat, [[0.26, -0.04], [0.42, -0.4], [0.5, -0.58]], [0.17, 0.12, 0.12]);
    pen.blob(coat, [[0.38, -0.7], [0.54, -0.76], [0.84, -0.5], [0.86, -0.34], [0.72, -0.32], [0.46, -0.44]]);
    for (const x of [0.4, 0.5]) pen.poly(coat, [[x, -0.7], [x + 0.03, -0.9], [x + 0.1, -0.7]]);
    pen.limb(line, [[0.38, -0.76], [0.3, -0.5], [0.22, -0.26]], [0.05, 0.06, 0.03]);
    pen.disc(look.pale, 0.58, -0.58, 0.055);
    pen.disc(line, 0.595, -0.57, 0.028);
    pen.line(gold, 0.035, [0.6, -0.4], [0.72, -0.62]);
  },
  (pen, { cast, look, one, two, line }) => { // A dancer turns on a toe
    act(pen, { ...cast[0], top: one, legs: 'bare', style: 2, sleeve: 0, hat: 'none', cloth: 0 }, 0, { hip: [0, -0.5], neck: [0.02, -0.82], hands: [[-0.26, -0.98], [0.28, -1.0]], feet: [[-0.4, -0.52], [0.02, -0.02]], face: 0, mood: 'shut', point: true, legs: [1, 1] }, { chest: (p) => {
      p.at(0, 0.29, 1, (q) => {
        for (const [r, tone] of [[0.27, two], [0.21, look.pale]] as const) q.form(tone, (c) => {
          c.ellipse(0, 0.02, r, r * 0.34, 0, 0, TAU);
        });
      });
    } }, 1.14);
    for (const [r, a] of [[0.7, 0.4], [0.84, 0.3]]) for (const s of [0, Math.PI]) pen.arc(withAlpha(line, 0.5), 0.024, 0, -0.1, r, s - a, s + a);
  },
  (pen, { look, line, one, two, gold, cast }) => { // The curtain is shut, but not quite
    for (let i = 0; i < 9; i++) pen.flat(i % 2 ? one : deep(look, one, 0.22), -1.1 + i * 0.245, -1.2, 0.25, 1.9);
    pen.form(gold, (c) => {
      c.moveTo(-1.2, 0.56);
      for (let i = 0; i < 12; i++) c.quadraticCurveTo(-1.1 + i * 0.2, 0.72, -1 + i * 0.2, 0.56);
      c.lineTo(1.2, 0.48);
      c.lineTo(-1.2, 0.48);
      c.closePath();
    }, 0.02);
    // Someone looks out
    pen.ball(line, 0.02, -0.12, 0.2, 0.26);
    pen.at(0.02, -0.12, 0.17, (h) => drawHead(h, { ...cast[2], hat: 'none' }, 0, 'open'), 0, false, 0.13);
    for (const s of [-1, 1]) pen.limb(cast[2].skin, [[s * 0.3 + 0.02, -0.02], [s * 0.2 + 0.02, 0.02]], [0.05, 0.04]);
    pen.ball(two, 0.34, 0.68, 0.13, 0.06);
  },
  (pen, { cast, look, line, gold, one, two }) => { // The moon hangs on a string and sings
    pen.line(line, 0.02, [0.24, -1.2], [0.24, -0.7]);
    pen.form(gold, (c) => {
      c.arc(0.2, -0.36, 0.42, 0.9, 5);
      c.quadraticCurveTo(-0.02, -0.36, 0.46, -0.03);
    });
    pen.arc(line, 0.024, -0.02, -0.42, 0.05, Math.PI, TAU);
    pen.disc(line, -0.08, -0.22, 0.04, 0.055);
    for (const [x, y] of [[0.62, -0.5], [-0.56, -0.6], [0.7, -0.05]]) pen.form(look.pale, (c) => {
      for (let i = 0; i < 10; i++) c.lineTo(...polar(i % 2 ? 0.045 : 0.1, i * 0.6283 - 1.571, x, y));
      c.closePath();
    }, 0.014);
    act(pen, { ...cast[1], top: one, low: two, legs: 'skirt' }, 0.28, { ...STAND, hands: [[-0.2, -0.66], [0.24, -0.7]], face: 0, mood: 'open' }, undefined, 0.76);
    act(pen, { ...cast[2] }, -0.46, { ...STAND, hands: [[0.18, -0.52], [0.2, -0.62]], mood: 'shut' }, { held: [null, (p) => {
      p.ball(line, -0.02, 0.06, 0.09, 0.07);
      p.line(gold, 0.03, [0, 0.02], [0.18, -0.14]);
    }] }, 0.76);
  },
];

// scheme-mode: semantic — bg for the backdrops, foregrounds for film, curtains and costumes
export const soapFilmTheatre: PatternGenerator = {
  name: 'soap-film-theatre',
  displayName: 'Soap Film Theatre',
  description:
    'A play in foam: every bubble with a rainbow rim is a small stage with one scene. Two lovers reach for each other through the wall, the villain bursts at the right time, a needle shows its ticket, and the audience holds its breath.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bubbleSize = getParam(options, paramDefs, 'bubbleSize');
    const scenes = getParam(options, paramDefs, 'scenes');
    const audience = getParam(options, paramDefs, 'audience');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, firstScene, step, firstHue] = rolls(forkRand(rand), 5);
    const bubbleAt = forkPlaces(rand);
    const seatAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.35 * bubbleSize, 76);

    const colors = look.single ? [look.brights[0], toned(look, look.brights[0], 0.72)] : look.brights.map((color) => toned(look, color, 0.52));
    const line = lerpColor(ink, colors[0], 0.06);
    const film = look.single ? [0.5, 0.78, 0.36, 0.9].map((t) => lerpColor(ink, look.brights[0], t)) : [340, 40, 130, 205, 280].map((hue) => light(look, near(look, hue, 0.62), 0.12));
    const house = look.single ? lerpColor(ink, colors[0], night ? 0.16 : 0.24) : lerpColor(ink, colors[Math.floor(firstHue * colors.length)], 0.26);
    const wood = near(look, 28, 0.46);
    const gold = near(look, 46, 0.76);
    const stride = pick([1, 5, 7, 11], step);

    const [across, down, gap] = [1.06, 0.9, 0.92];
    const band = down * 2 + gap;
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * band * 0.7 - 0.35];
    pen.flat(house, -halfX, -halfY, halfX * 2, halfY * 2);

    const [fromCol, toCol] = [Math.floor((-halfX - offX) / across) - 2, Math.ceil((halfX - offX) / across) + 1];
    for (let level = Math.floor((-halfY - offY) / band) - 1; level * band + offY < halfY + 1; level++) {
      const top = offY + level * band;
      // Rows of seats below the foam
      const seats = top + down * 1.5 + 0.86;
      if (seats > -halfY - 0.4 && seats < halfY + 0.9) {
        for (const back of [1, 0]) {
          const y = seats - back * 0.27;
          const place = 0.31;
          const from = Math.floor((-halfX - offX) / place) - 1;
          const velvet = look.single ? lerpColor(ink, colors[0], 0.5) : deep(look, colors[wrap(level + Math.floor(firstHue * 7), colors.length)], back ? 0.34 : 0.2);
          for (let i = from; i * place + offX < halfX + 0.3; i++) {
            const own = seatAt(level, i, back);
            const wear = wearOf(look, own, house, colors);
            const [there, hat, hold, child] = rolls(own, 4);
            if (there > audience) continue;
            const x = offX + (i + back * 0.5) * place;
            const hands: readonly [Dot, Dot] = hold < 0.4 ? [[-0.11, -0.84], [0.11, -0.84]] : hold < 0.65 ? [[-0.05, -0.62], [0.05, -0.62]] : [[-0.13, -0.5], [0.13, -0.5]];
            pen.at(x, y + (child < 0.25 ? 0.05 : 0), 0.5, (p) => drawPerson(p, { ...wear, child: child < 0.25, hat: pick(['none', 'none', 'scarf', 'none', 'turban', 'bow', 'top'] as const, hat) }, { ...STAND, hands, face: 0, mood: hold < 0.2 ? 'open' : 'puff' }), 0, false, 0.024);
          }
          for (let i = from; i * place + offX < halfX + 0.3; i++) {
            const x = offX + (i + back * 0.5) * place;
            pen.box(velvet, x - 0.145, y - 0.2, 0.29, 0.4, [0.09, 0.09, 0, 0], 0.014);
            pen.disc(gold, x, y - 0.13, 0.016);
          }
        }
      }

      // The foam
      const drops: Omit<Bubble, 'rim'>[] = [];
      for (let row = 0; row < 2; row++) for (let col = fromCol; col <= toCol; col++) {
        const [dx, dy, size] = rolls(bubbleAt(level * 2 + row, col), 3);
        drops.push({ x: offX + (col + row * 0.5) * across + (dx - 0.5) * 0.16, y: top + row * down + (dy - 0.5) * 0.12, r: 0.55 + size * 0.13, row: level * 2 + row, col });
      }
      // Small ones fill the places at the free side
      for (let col = fromCol; col <= toCol; col++) for (const row of [0, 1]) {
        const [size, dx] = rolls(bubbleAt(level * 2 + row, col, 5), 2);
        drops.push({ x: offX + (col + 0.5 + row * 0.5) * across + (dx - 0.5) * 0.12, y: top + (row ? down + 0.52 : -0.52), r: 0.15 + size * 0.09, row: level * 2 + row, col: 1000 });
      }
      for (const drop of drops) {
        const { x, y, row, col } = drop;
        if (Math.abs(x) > halfX + 0.8 || Math.abs(y) > halfY + 0.8) continue;
        const rim = blow(drop, drops.filter((other) => Math.abs(other.x - x) < 1.5));
        const own = bubbleAt(row, col === 1000 ? Math.round(x * 10) : col, 2);
        const [there, hue, first] = rolls(own, 3);
        const cast = Array.from({ length: 3 }, () => wearOf(look, own, bg, colors));
        const serial = col + row * 4;
        const shift = Math.floor(first * film.length);
        const small = col === 1000;
        // Lovers always stand in two bubbles side by side
        const pair = wrap(serial + Math.floor(firstScene * 9), 9);
        const lover = !small && pair < 2;
        const villain = !small && pair === 5;
        pen.at(x, y, 1, (p) => {
          const least = Math.min(...rim);
          if (villain && there < scenes) {
            // It bursts, and drops fly
            for (let i = 0; i < 26; i++) {
              const a = (i / 26) * TAU;
              const r = rim[Math.floor((i / 26) * RAYS)];
              p.limb(film[(i + shift) % film.length], [polar(r - 0.03, a), polar(r - 0.13 - (i % 3) * 0.05, a + 0.03)], [0.034, 0.008], 0.014);
              if (i % 2) p.ball(film[(i * 3) % film.length], ...polar(r - 0.24, a + 0.1), 0.02, undefined, 0, 0.01);
            }
            const flash = (n: number, big: number, low: number) => (c: Ctx) => {
              for (let i = 0; i < n * 2; i++) c.lineTo(...polar(i % 2 ? low : big, (i / n) * Math.PI));
              c.closePath();
            };
            p.form(gold, flash(13, least * 0.86, least * 0.6), 0.016);
            p.form(pale, flash(13, least * 0.66, least * 0.5), 0);
            p.at(0, 0.02, least * 0.82, (s) => {
              const cloak = near(look, 350, 0.36);
              s.form(line, (c) => {
                c.moveTo(-0.06, -0.24);
                c.quadraticCurveTo(-0.5, -0.5, -0.84, -0.34);
                c.quadraticCurveTo(-0.62, -0.1, -0.7, 0.16);
                c.quadraticCurveTo(-0.44, 0.12, -0.36, 0.4);
                c.quadraticCurveTo(0, 0.2, 0.36, 0.4);
                c.quadraticCurveTo(0.44, 0.12, 0.7, 0.16);
                c.quadraticCurveTo(0.62, -0.1, 0.84, -0.34);
                c.quadraticCurveTo(0.5, -0.5, 0.06, -0.24);
              }, 0.03, cloak);
              s.at(0, 0.64, 1.12, (q) => drawPerson(q, { ...cast[0], style: 0, top: cloak, low: line, legs: 'trousers', hat: 'top', hatColor: line, sleeve: 0.95, cloth: 0 }, { ...STAND, hands: [[-0.27, -0.86], [0.27, -0.86]], feet: [[-0.2, -0.08], [0.2, -0.08]], face: 0, mood: 'laugh' }, { head: (h) => {
                for (const k of [-1, 1]) h.curve(line, 0.13, [[0, 0.34], [k * 0.4, 0.26], [k * 0.66, 0.02]]);
              } }), 0, false, 0.024);
            }, 0, false, 0.03);
            return;
          }
          const [w0, w1] = small ? [0.02, 0.03] : [0.02, 0.028];
          p.form(film[shift % film.length], rimOf(rim, 0.012), 0.02, line);
          for (let k = 1; k < (small ? 3 : 4); k++) p.form(film[(shift + k) % film.length], rimOf(rim, w0 + k * w1), 0);
          const inside = rimOf(rim, w0 + (small ? 3 : 4) * w1);
          const back = lerpColor(lover ? near(look, 345, 0.74) : colors[wrap(serial + Math.floor(hue * 3), colors.length)], pale, look.single ? 0.62 : 0.66);
          const air = small ? withAlpha(pale, 0.7) : night ? lerpColor(back, ink, 0.3) : back;
          p.form(air, inside, small ? 0 : 0.016, line);
          if (small) {
            p.arc(film[(shift + 3) % film.length], 0.02, 0, 0, least * 0.35, 0.4, 2.2);
            p.arc(pale, 0.024, 0, 0, least * 0.6, 3.6, 4.7);
            return;
          }
          if (there > scenes) {
            // Only film, with bands that swim
            p.clip(inside, () => {
              for (let k = 0; k < 6; k++) p.curve(film[(shift + k) % film.length], 0.07, Array.from({ length: 7 }, (_, i): Dot => [-0.7 + i * 0.24, -0.46 + k * 0.17 + Math.sin(i * 1.1 + first * 6 + k * 0.4) * 0.09]));
            });
            p.arc(pale, 0.035, 0, 0, least - 0.2, 3.5, 4.5);
            return;
          }
          const one = distinct(air, [colors[wrap(serial, colors.length)], ...colors], 100);
          const two = distinct(one, [colors[wrap(serial + 2, colors.length)], ...colors, pale], 90);
          const three = distinct(two, [colors[wrap(serial + 3, colors.length)], gold, ...colors, pale], 90);
          const troupe: Troupe = { look, line, one, two, three, wood, gold, cast };
          p.clip(inside, () => p.at(0, -0.02, least - 0.075, (s) => {
            // Stripes of the backdrop, boards and side curtains
            for (let i = -4; i < 5; i++) s.flat(withAlpha(pale, 0.35), i * 0.4 - 0.1, -1.6, 0.2, 2.3);
            s.flat(lerpColor(wood, pale, 0.25), -2, BOARDS, 4, 1.4);
            for (let i = 0; i < 9; i++) s.line(withAlpha(line, 0.45), 0.016, [-1.6 + i * 0.4, 1.7], [-0.8 + i * 0.2, BOARDS]);
            s.line(line, 0.022, [-2, BOARDS], [2, BOARDS]);
            if (lover) {
              const left = pair === 0;
              const wear = { ...cast[left ? 0 : 1], legs: left ? 'trousers' : 'skirt', hat: left ? 'cap' : 'band', style: left ? 0 : 1 } as const;
              s.at(left ? 0.3 : -0.3, BOARDS + 0.06, 1.16, (q) => drawPerson(q, wear, { hip: [0, -0.46], neck: [0.06, -0.77], hands: [[0.35, -0.66], [0.36, -0.8]], feet: [[-0.2, 0], [0.14, 0]], mood: 'shut' }), 0, !left, 0.024);
              for (const [hx, hy, r] of [[-0.3, -0.5, 0.13], [-0.52, -0.16, 0.08], [0.02, -0.72, 0.07]]) heart(s, near(look, 355, 0.5), left ? hx : -hx, hy, r);
            } else SCENES[wrap(serial * stride + Math.floor(firstScene * SCENES.length), SCENES.length)](s, troupe);
            const drape = distinct(air, [lover ? two : colors[wrap(serial + 1, colors.length)], ...colors], 90);
            for (const k of [-1, 1]) s.form(drape, (c) => {
              c.moveTo(k * 0.1, -1.5);
              c.quadraticCurveTo(k * 0.3, -0.86, k * 0.98, -0.66);
              c.quadraticCurveTo(k * 0.9, 0, k * 1.06, 0.7);
              c.lineTo(k * 1.8, 0.8);
              c.lineTo(k * 1.8, -1.5);
              c.closePath();
            }, 0.024);
            for (const k of [-1, 1]) s.curve(deep(look, drape, 0.35), 0.022, [[k * 0.5, -1.2], [k * 0.72, -0.95], [k * 1.2, -0.74]]);
          }, 0, false, 0.026));
          // Light on the skin of the bubble
          p.arc(pale, 0.034, 0, 0, least - 0.05, 3.55, 4.25);
          p.arc(pale, 0.034, 0, 0, least - 0.05, 4.4, 4.52);
        });
      }
    }
    ctx.restore();
  },
};
