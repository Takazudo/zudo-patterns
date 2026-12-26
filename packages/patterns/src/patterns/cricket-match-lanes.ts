import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'laneSize', label: 'Lane Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'match', label: 'Match', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'neighbours', label: 'Neighbours', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── The lanes. They climb to the right, walls stay upright. ─────────

const SLOPE = -0.3;
/** From the front of a house to its back */
const DEPTH: Dot = [0.2, -0.2];

interface Street {
  pen: Pen;
  look: Look;
  line: string;
  colors: readonly string[];
  wood: string;
  /** Draws in the slanting plane of a wall or of the ground */
  slant: (x: number, y: number, draw: (pen: Pen) => void) => void;
  /** Draws something upright at a place in the lane */
  stand: (x: number, y: number, size: number, draw: (pen: Pen) => void, mirror?: boolean) => void;
}

interface House {
  x: number;
  wide: number;
  high: number;
  wall: string;
  trim: string;
  kind: number;
  roof: number;
}

const arch = (x: number, y: number, w: number, h: number) => (c: Ctx) => {
  c.moveTo(x - w / 2, y);
  c.lineTo(x - w / 2, y - h * 0.62);
  c.quadraticCurveTo(x - w / 2, y - h * 0.86, x, y - h);
  c.quadraticCurveTo(x + w / 2, y - h * 0.86, x + w / 2, y - h * 0.62);
  c.lineTo(x + w / 2, y);
  c.closePath();
};

function drawHouse({ look, line, slant, colors, wood }: Street, { x, wide, high, wall, trim, kind, roof }: House) {
  const [dx, dy] = DEPTH;
  const dark = lerpColor(look.ink, wall, 0.25);
  slant(x, 0, (pen) => {
    const detail = pen.pixel > 60;
    // Side and roof terrace
    pen.poly(deep(look, wall, 0.35), [[wide, 0], [wide, -high], [wide + dx, -high + dy - SLOPE * dx], [wide + dx, 0]], 0.012);
    pen.poly(lerpColor(light(look, wall, 0.55), look.pale, 0.2), [[0, -high], [wide, -high], [wide + dx, -high + dy - SLOPE * dx], [dx, -high + dy - SLOPE * dx]], 0.012);
    pen.box(wall, 0, -high, wide, high, 0, 0.014);
    pen.flat(deep(look, wall, 0.2), 0.007, -0.12, wide - 0.014, 0.115);
    pen.box(trim, -0.02, -high - 0.035, wide + 0.04, 0.07, 0.01, 0.01);
    if (detail) for (let i = 0; i < wide / 0.09 - 1; i++) pen.disc(light(look, trim, 0.6), 0.06 + i * 0.09, -high, 0.014);
    const window = (cx: number, base: number, w = 0.17, h = 0.26) => {
      pen.form(light(look, trim, 0.1), arch(cx, base + 0.015, w + 0.055, h + 0.05), 0.009);
      pen.form(dark, arch(cx, base, w, h), 0);
      if (detail) {
        for (const s of [-1, 1]) pen.poly(trim, [[cx + s * w * 0.5, base], [cx + s * (w * 0.5 + 0.075), base + 0.02], [cx + s * (w * 0.5 + 0.075), base - h * 0.62], [cx + s * w * 0.5, base - h * 0.66]], 0.008);
        for (const k of [-0.25, 0.25]) pen.line(light(look, trim, 0.4), 0.008, [cx + w * k, base], [cx + w * k, base - h * 0.7]);
      }
    };
    if (kind === 0) {
      // Door with steps
      pen.form(light(look, trim, 0.3), arch(wide * 0.3, 0, 0.29, 0.52), 0.01);
      pen.form(wood, arch(wide * 0.3, 0, 0.22, 0.46), 0.01);
      pen.line(line, 0.008, [wide * 0.3, 0], [wide * 0.3, -0.4]);
      for (const k of [0, 1, 2]) pen.box(lerpColor(look.pale, look.ink, 0.16 + k * 0.05), wide * 0.3 - 0.17 - k * 0.03, k * 0.04, 0.34 + k * 0.06, 0.045, 0.005, 0.008);
      window(wide * 0.74, -0.2);
      if (high > 0.9) for (const k of [0.27, 0.74]) window(wide * k, -0.64, 0.15, 0.22);
    } else if (kind === 1) {
      // Shop with an awning; the owner stands inside
      pen.box(dark, wide * 0.1, -0.46, wide * 0.8, 0.46, 0, 0.01);
      for (let k = 0; k < 3; k++) for (let i = 0; i < 6; i++) pen.disc(colors[(i + k) % colors.length], wide * (0.18 + i * 0.128), -0.36 + k * 0.06, 0.024);
      pen.box(wood, wide * 0.08, -0.16, wide * 0.84, 0.16, 0.01, 0.01);
      const count = 7;
      for (let i = 0; i < count; i++) pen.form(i % 2 ? look.pale : trim, (c) => {
        const [a, b] = [wide * 0.04 + (i / count) * wide * 0.92, wide * 0.04 + ((i + 1) / count) * wide * 0.92];
        c.moveTo(a + 0.02, -0.58);
        c.lineTo(b + 0.02, -0.58);
        c.lineTo(b - 0.02, -0.42);
        c.quadraticCurveTo((a + b) / 2 - 0.02, -0.36, a - 0.02, -0.42);
        c.closePath();
      }, 0.008);
      if (high > 0.9) for (const k of [0.27, 0.74]) window(wide * k, -0.68, 0.14, 0.2);
    } else {
      // Balcony
      window(wide * 0.2, -0.16, 0.14, 0.22);
      pen.form(wood, arch(wide * 0.62, 0, 0.2, 0.36), 0.01);
      pen.form(dark, arch(wide * 0.5, -0.46, 0.26, 0.36), 0.01);
      pen.box(trim, wide * 0.12, -0.47, wide * 0.76, 0.045, 0.01, 0.01);
    }
    if (roof === 0) {
      // Water tank
      const tank = light(look, colors[(kind + 1) % colors.length], 0.3);
      for (const k of [0.03, 0.19]) pen.line(wood, 0.018, [wide * 0.56 + k, -high - 0.12], [wide * 0.56 + k, -high - 0.02]);
      pen.box(tank, wide * 0.56, -high - 0.36, 0.22, 0.27, 0.02, 0.01);
      pen.ball(light(look, tank, 0.4), wide * 0.56 + 0.11, -high - 0.36, 0.12, 0.035, 0, 0.01);
      for (const y of [0.28, 0.2]) pen.line(deep(look, tank, 0.35), 0.01, [wide * 0.56 + 0.01, -high - y], [wide * 0.56 + 0.21, -high - y]);
    } else if (roof === 1) {
      // Washing
      for (const k of [0.1, 0.98]) pen.line(wood, 0.02, [wide * k + 0.08, -high - 0.08], [wide * k + 0.08, -high - 0.5]);
      pen.curve(line, 0.01, [[wide * 0.1 + 0.08, -high - 0.48], [wide * 0.54 + 0.08, -high - 0.42], [wide * 0.98 + 0.08, -high - 0.48]]);
      for (let i = 0; i < 4; i++) {
        const [a, w] = [wide * (0.18 + i * 0.2) + 0.08, wide * 0.17];
        const cloth = colors[(i * 2 + kind) % colors.length];
        pen.poly(cloth, [[a, -high - 0.45], [a + w, -high - 0.44], [a + w + 0.02, -high - 0.2 + (i % 2) * 0.05], [a + 0.02, -high - 0.18 + (i % 2) * 0.05]], 0.009);
        if (detail) for (const k of [0.3, 0.7]) pen.line(light(look, cloth, 0.6), 0.018, [a + w * k, -high - 0.44], [a + w * k + 0.015, -high - 0.2 + (i % 2) * 0.05]);
      }
    } else if (roof === 2) for (let i = 0; i < 3; i++) {
      // Pots with plants
      const a = wide * (0.25 + i * 0.25) + 0.05;
      pen.box(near(look, 16, 0.44), a - 0.05, -high - 0.12, 0.1, 0.09, [0, 0, 0.03, 0.03], 0.009);
      for (const s of [-0.7, 0, 0.7]) pen.limb(near(look, 135, 0.46), [[a, -high - 0.11], [a + s * 0.07, -high - 0.24 + Math.abs(s) * 0.05]], [0.018, 0.026], 0.008);
    }
  });
}

/** A cow with a garland, one unit long, on y = 0 */
function drawCow(pen: Pen, hide: string, patch: string, flowers: readonly string[]) {
  const { look } = pen;
  const horn = lerpColor(look.pale, look.ink, 0.25);
  for (const x of [-0.3, 0.24]) pen.limb(deep(look, hide, 0.2), [[x, -0.34], [x - 0.02, -0.02]], [0.06, 0.036]);
  pen.limb(hide, [[-0.45, -0.58], [-0.55, -0.44], [-0.53, -0.24]], [0.018, 0.016, 0.034]);
  const body = (c: Ctx) => traceSmooth(c, [[-0.47, -0.56], [-0.2, -0.64], [0.1, -0.66], [0.24, -0.78], [0.38, -0.64], [0.4, -0.4], [0.2, -0.28], [-0.2, -0.26], [-0.46, -0.32]]);
  pen.form(hide, body);
  pen.clip(body, () => {
    pen.disc(patch, -0.16, -0.56, 0.17, 0.13, 0.3);
    pen.disc(patch, 0.3, -0.36, 0.1, 0.09);
  });
  for (const x of [-0.38, 0.32]) {
    pen.limb(hide, [[x, -0.36], [x, -0.03]], [0.07, 0.038]);
    pen.box(look.ink, x - 0.04, -0.045, 0.08, 0.045, 0.01, 0);
  }
  for (const s of [-1, 1]) pen.limb(horn, [[0.56 + s * 0.05, -0.84], [0.56 + s * 0.17, -0.94], [0.56 + s * 0.12, -1.08]], [0.03, 0.024, 0.008]);
  pen.limb(hide, [[0.32, -0.58], [0.5, -0.7]], [0.13, 0.11]);
  for (const s of [-1, 1]) pen.ball(hide, 0.56 + s * 0.17, -0.74, 0.08, 0.036, s * 0.4);
  pen.blob(hide, [[0.56, -0.86], [0.68, -0.78], [0.65, -0.58], [0.66, -0.5], [0.56, -0.45], [0.46, -0.5], [0.47, -0.58], [0.44, -0.78]]);
  pen.disc(lerpColor(hide, near(look, 8, 0.62), 0.5), 0.56, -0.52, 0.085, 0.06);
  for (const s of [-1, 1]) {
    pen.disc(look.ink, 0.56 + s * 0.055, -0.69, 0.017, 0.022);
    pen.disc(look.ink, 0.56 + s * 0.03, -0.53, 0.01);
  }
  pen.arc(look.ink, 0.01, 0.56, -0.52, 0.05, 0.4, Math.PI - 0.4);
  for (let i = 0; i < 7; i++) pen.ball(flowers[i % flowers.length], 0.3 + i * 0.055, -0.44 + Math.sin((i / 6) * Math.PI) * 0.13 + i * 0.012, 0.036, undefined, 0, 0.009);
}

function drawScooter(pen: Pen, color: string, trim: string) {
  const { look } = pen;
  for (const x of [-0.3, 0.32]) {
    pen.ball(look.ink, x, -0.1, 0.1);
    pen.disc(lerpColor(look.ink, look.pale, 0.6), x, -0.1, 0.045);
  }
  pen.limb(color, [[-0.34, -0.26], [-0.1, -0.24], [-0.04, -0.14], [0.14, -0.13]], [0.1, 0.09, 0.035, 0.03]);
  pen.limb(color, [[0.16, -0.12], [0.26, -0.3], [0.24, -0.54]], [0.035, 0.05, 0.035]);
  pen.box(trim, -0.42, -0.41, 0.34, 0.065, 0.03);
  pen.ball(near(look, 48, 0.86), 0.28, -0.52, 0.045);
  pen.line(look.ink, 0.024, [0.24, -0.57], [0.15, -0.62]);
}

const bat = (wood: string, grip: string, turn: number) => (pen: Pen) => pen.at(0, 0, 1, (p) => {
  p.box(wood, -0.036, -0.46, 0.072, 0.32, [0.03, 0.03, 0.012, 0.012]);
  p.box(grip, -0.014, -0.15, 0.028, 0.2, 0.01);
}, turn);

// scheme-mode: semantic — bg for the lanes, foregrounds for houses, clothes and the way of the ball
export const cricketMatchLanes: PatternGenerator = {
  name: 'cricket-match-lanes',
  displayName: 'Cricket Match Lanes',
  description:
    'Cricket in steep narrow lanes between bright houses: crates are the wickets, the ball flies over the washing in long curves, a cow stands at mid-off, a grandmother catches from the balcony and a pot of rice gets the rest.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const laneSize = getParam(options, paramDefs, 'laneSize');
    const match = getParam(options, paramDefs, 'match');
    const neighbours = getParam(options, paramDefs, 'neighbours');
    const plain = lookOf(bg, fgColors);
    const look = plain.skins.length > 3 ? { ...plain, skins: ['#c98c61', '#8f5c40', '#a8714c', '#7d4e37'] } : plain;
    const { ink, pale, night } = look;
    const [slideX, slideY, firstHue, firstGame] = rolls(forkRand(rand), 4);
    const houseAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const gameAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.335 * laneSize, 70);

    const colors = look.single ? [...look.brights, toned(look, look.brights[0], 0.5)] : look.brights.map((color) => toned(look, color, 0.52));
    const walls = colors.flatMap((color) => [light(look, color, look.single ? 0.2 : night ? 0.08 : 0.3), light(look, color, look.single ? 0.55 : night ? 0.25 : 0.58)]);
    const line = lerpColor(ink, colors[0], 0.08);
    const wood = lerpColor(near(look, 26, 0.36), ink, 0.1);
    const ground = night ? lerpColor(ink, near(look, 36, 0.4), 0.4) : lerpColor(near(look, 38, 0.84), pale, 0.42);
    const ballColor = near(look, 4, 0.42);
    pen.flat(ground, -halfX, -halfY, halfX * 2, halfY * 2);

    const down = 1.62;
    const [offX, offY] = [(slideX - 0.5) * 2, (slideY - 0.5) * down];
    const reach = halfX * -SLOPE;
    const game = 2.85;

    for (let row = Math.floor((-halfY - reach - offY) / down) - 1; row * down + offY < halfY + reach + 1.6; row++) {
      const base = offY + row * down;
      const street: Street = {
        pen,
        look,
        line,
        colors,
        wood,
        slant: (x, y, draw) => {
          ctx.save();
          ctx.transform(1, SLOPE, 0, 1, x, base + y + SLOPE * x);
          draw(pen);
          ctx.restore();
        },
        stand: (x, y, size, draw, mirror = false) => pen.at(x, base + y + SLOPE * x, size, draw, 0, mirror, 0.012 / size),
      };
      const { slant, stand } = street;
      const seen = (x: number, more = 0.6) => Math.abs(x) < halfX + more && Math.abs(base + SLOPE * x) < halfY + 1.7;

      // Paving, laid in the slant of the lane
      slant(0, 0, (p) => {
        for (const [y, by] of [[0.02, 0.2], [0.62, 0.12]]) p.flat(lerpColor(ground, ink, by), -halfX - 1, y, halfX * 2 + 2, 0.05);
        for (let i = Math.floor((-halfX - offX) / 0.38) - 2; i * 0.38 + offX < halfX + 1; i++) {
          const x = i * 0.38 + offX;
          p.line(lerpColor(ground, ink, 0.14), 0.01, [x, 0.07], [x - 0.12, 0.34]);
          p.line(lerpColor(ground, ink, 0.14), 0.01, [x + 0.12, 0.34], [x, 0.62]);
        }
        p.line(lerpColor(ground, ink, 0.14), 0.01, [-halfX - 1, 0.34], [halfX + 1, 0.34]);
      });

      const shift = offX + wrap(row, 2) * 1.3;
      const person = (own: Rand, behind: string): Wear => {
        const wear = wearOf(look, own, behind, colors);
        if (wear.cloth === 0) wear.cloth = 7;
        return wear;
      };
      const lot = 0.95;
      for (let i = Math.floor((-halfX - shift) / lot) - 1; i * lot + shift < halfX + 0.5; i++) {
        const x = i * lot + shift;
        if (!seen(x + 0.4, 1)) continue;
        const [h, hue, w, what, roofRoll, who, who2] = rolls(houseAt(row, i), 7);
        const serial = i * 3 + row * 5 + Math.floor(firstHue * walls.length);
        const wall = walls[wrap(serial, walls.length)];
        const house: House = {
          x,
          wide: lot - 0.06 - w * 0.06,
          high: 0.78 + h * 0.34,
          wall,
          trim: distinct(wall, [colors[wrap(serial + 1 + Math.floor(hue * 3), colors.length)], ...colors, ink], 95),
          kind: wrap(i + row, 3),
          roof: Math.floor(roofRoll * 4),
        };
        drawHouse(street, house);
        const own = crowdAt(row, i, 1);
        const wear = person(own, wall);
        const top = -house.high - 0.06;
        if (house.kind === 1) {
          // The tailor stops the machine and watches
          const clerk = person(crowdAt(row, i, 2), ink);
          stand(x + 0.52, -0.05, 0.5, (p) => drawPerson(p, clerk, { hip: [0, -0.3], neck: [0, -0.62], hands: [[-0.22, -0.34], [0.24, -0.34]], feet: [[-0.05, 0], [0.05, 0]], face: 0, mood: 'open' }));
          slant(x, 0, (p) => {
            p.box(wood, house.wide * 0.08, -0.17, house.wide * 0.84, 0.17, 0.01, 0.01);
            if (what < 0.55) {
              p.box(ink, 0.27, -0.21, 0.24, 0.04, 0.01, 0.008);
              p.limb(ink, [[0.48, -0.21], [0.48, -0.32], [0.34, -0.33], [0.3, -0.28]], [0.022, 0.026, 0.026, 0.012], 0);
              p.arc(near(look, 46, 0.7), 0.014, 0.52, -0.29, 0.04, 0, TAU);
              p.poly(house.trim, [[0.14, -0.21], [0.36, -0.215], [0.32, -0.05], [0.18, -0.03]], 0.008);
            } else for (let k = 0; k < 5; k++) p.ball(colors[(k + i * 7 + 70) % colors.length], 0.2 + k * 0.12, -0.2, 0.05, undefined, 0, 0.009);
          });
        } else if (house.kind === 2) {
          // The grandmother on the balcony has caught it
          Object.assign(wear, { old: true, hair: distinct(wear.skin, [lerpColor(ink, pale, 0.85), ink], 60), style: 2, legs: 'skirt' });
          const caught = who < match;
          if (who2 < neighbours) stand(x + 0.45, -0.3, 0.5, (p) => drawPerson(p, wear, { hip: [0, -0.46], neck: [0, -0.78], hands: caught ? [[-0.2, -1.06], [0.02, -1.1]] : [[-0.2, -0.5], [0.2, -0.5]], feet: [[-0.06, 0], [0.06, 0]], arms: [1, -1], face: 0, mood: 'laugh' }, caught ? { held: [null, (h) => h.ball(ballColor, 0, -0.06, 0.055)] } : {}));
          slant(x, 0, (p) => {
            const [a, b] = [house.wide * 0.12, house.wide * 0.88];
            for (let k = 0; k <= 8; k++) p.box(house.trim, mix(a, b, k / 8) - 0.012, -0.64, 0.024, 0.18, 0.01, 0.007);
            p.box(house.trim, a - 0.02, -0.66, b - a + 0.04, 0.04, 0.01, 0.009);
          });
        }
        if (house.roof === 3 && who < neighbours) {
          // Children on the roof
          for (const k of [0, 1]) {
            const child = person(crowdAt(row, i, 3 + k), wall);
            child.child = true;
            stand(x + 0.3 + k * 0.32, top + 0.02, 0.4, (p) => drawPerson(p, child, k ? { hip: [0, -0.46], neck: [0, -0.77], hands: [[-0.24, -0.96], [0.24, -1]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' } : { hip: [0, -0.45], neck: [0.02, -0.76], hands: [[0.24, -0.66], [0.34, -0.84]], feet: [[-0.08, 0], [0.08, 0]], arms: [-1, -1], mood: 'open' }));
          }
        }
      }
      // Wires from house to house
      for (let i = Math.floor((-halfX - shift) / 1.9) - 1; i * 1.9 + shift < halfX + 1; i++) {
        const x = i * 1.9 + shift - 0.04;
        if (!seen(x + 0.9, 1.4)) continue;
        slant(x, 0, (p) => {
          p.box(wood, -0.02, -1.24, 0.04, 1.3, 0.01, 0.008);
          p.box(wood, -0.12, -1.18, 0.24, 0.03, 0.01, 0.008);
          for (const [k, drop] of [[-0.1, 0.16], [0.1, 0.22]]) p.curve(line, 0.012, [[k, -1.18], [k + 0.95, -1.18 + drop], [k + 1.9, -1.18]]);
        });
      }

      // The games. The curve of the ball is drawn before those who run after it.
      for (let i = Math.floor((-halfX - offX) / game) - 1; i * game + offX < halfX + 1.5; i++) {
        const own = gameAt(row, i);
        const [dx, hue, end, extra, there, mirrorRoll] = rolls(own, 6);
        const x = offX + (i + wrap(row, 2) * 0.5 + (dx - 0.5) * 0.12) * game;
        if (!seen(x, 2)) continue;
        const what = wrap(i * 3 + row * 2 + Math.floor(firstGame * 5), 5);
        const wearOfPlayer = (k: number, child = false) => {
          const wear = person(crowdAt(row, i, 20 + k), ground);
          if (k % 2 === 0) wear.hat = 'cap';
          wear.child = child;
          return wear;
        };
        const player = (k: number, px: number, py: number, pose: Pose, extras: Extras = {}, mirror = false, child = false) => stand(x + px, py, child ? 0.44 : 0.55, (p) => {
          p.disc(withAlpha(ink, 0.22), 0, 0.02, 0.2, 0.04);
          drawPerson(p, wearOfPlayer(k, child), pose, extras);
        }, mirror);

        // Long curves over the roofs
        const track = distinct(ground, [colors[wrap(i + row * 2 + Math.floor(hue * 3), colors.length)], ...colors, ink], 120);
        const playing = there < match || wrap(i + row, 2) === 0;
        const curve = (from: Dot, to: Dot, high: number) => {
          const steps = 26;
          const at = (t: number): Dot => {
            const [px, py] = between(from, to, t);
            return [x + px, base + py + SLOPE * (x + px) - Math.sin(t * Math.PI) * high];
          };
          const all = Array.from({ length: steps + 1 }, (_, k) => at(k / steps));
          pen.curve(pale, 0.062, all);
          pen.curve(track, 0.036, all);
          const [bx, by] = all[steps];
          pen.ball(ballColor, bx, by, 0.05);
          pen.arc(pale, 0.012, bx, by, 0.03, -0.6, 0.9);
        };
        const target: Dot = what === 0 ? [1.62, 0.42] : what === 1 ? [1.95, -0.98] : what === 2 ? [1.1, 0.06] : what === 3 ? [2.05, 0.2] : [1.72, 0.3];

        // Crate, stumps and batter
        stand(x - 0.32, 0.36, 0.55, (p) => {
          p.box(near(look, 34, 0.6), -0.2, -0.42, 0.34, 0.42, 0.01);
          for (const y of [-0.3, -0.16]) p.line(deep(look, near(look, 34, 0.6), 0.5), 0.016, [-0.19, y], [0.13, y]);
          for (const k of [-0.13, -0.03, 0.07]) p.box(look.pale, k - 0.012, -0.62, 0.026, 0.22, 0.01, 0.01);
        });
        if (playing) curve([0.18, 0.1], target, 0.75 + end * 0.55);
        player(1, -0.06, 0.34, playing
          ? { hip: [-0.04, -0.42], neck: [0.02, -0.73], hands: [[0.17, -0.92], [0.13, -0.97]], feet: [[-0.2, 0], [0.18, 0]], legs: [1, -1], arms: [-1, -1], face: 1, mood: 'laugh' }
          : { hip: [-0.06, -0.42], neck: [0.05, -0.7], hands: [[0.16, -0.46], [0.13, -0.4]], feet: [[-0.12, 0], [0.14, 0]], legs: [-1, -1], face: 1 }, { held: [null, bat(near(look, 40, 0.8), track, playing ? -0.5 : 2.9)] });
        // Keeper behind the crate, bowler, runner, fielders
        player(2, -0.62, 0.4, { hip: [-0.08, -0.26], neck: [0.05, -0.52], hands: [[0.24, -0.4], [0.28, -0.34]], feet: [[-0.14, 0], [0.06, 0]], legs: [-1, -1], arms: [1, 1], face: 1, mood: 'open' });
        player(3, 0.92, 0.42, { hip: [0, -0.46], neck: [0.09, -0.76], hands: [[-0.2, -0.6], [0.1, -1.1]], feet: [[-0.28, -0.12], [0.16, 0]], arms: [1, -1], face: 1, mood: 'open' }, {}, true);
        if (extra < match) player(4, 0.5, 0.56, { hip: [0, -0.45], neck: [0.1, -0.75], hands: [[-0.18, -0.6], [0.32, -0.62]], feet: [[-0.3, -0.14], [0.22, 0]], face: 1, mood: 'laugh' }, { held: [null, bat(near(look, 40, 0.8), colors[0], 2.4)] }, mirrorRoll < 0.5, true);
        if (what === 0) {
          // In the pot of rice
          const cook = person(crowdAt(row, i, 9), ground);
          Object.assign(cook, { legs: 'skirt', style: 2 });
          stand(x + 1.86, 0.4, 0.55, (p) => drawPerson(p, cook, { hip: [0, -0.46], neck: [0, -0.77], hands: [[-0.24, -0.96], [0.2, -0.94]], feet: [[-0.07, 0], [0.07, 0]], face: -1, mood: 'open' }, { held: [null, (h) => {
            h.line(wood, 0.024, [-0.02, 0.06], [0.06, -0.2]);
            h.ball(lerpColor(ink, pale, 0.7), 0.07, -0.23, 0.05, 0.035);
          }] }));
          stand(x + 1.6, 0.58, 0.55, (p) => {
            for (const s of [-1, 0, 1]) p.form(near(look, 28, 0.62), (c) => {
              c.moveTo(s * 0.12 - 0.07, 0);
              c.quadraticCurveTo(s * 0.12 - 0.04, -0.1, s * 0.12, -0.17);
              c.quadraticCurveTo(s * 0.12 + 0.05, -0.1, s * 0.12 + 0.07, 0);
            });
            p.blob(pale, [[-0.24, -0.42], [-0.12, -0.52], [0.04, -0.5], [0.2, -0.5], [0.26, -0.4], [0, -0.34]]);
            p.form(lerpColor(ink, pale, 0.45), (c) => {
              c.moveTo(-0.27, -0.42);
              c.quadraticCurveTo(-0.34, -0.12, -0.14, -0.1);
              c.lineTo(0.14, -0.1);
              c.quadraticCurveTo(0.34, -0.12, 0.27, -0.42);
              c.quadraticCurveTo(0, -0.34, -0.27, -0.42);
            });
            p.ball(ballColor, 0.03, -0.5, 0.07);
            for (const [a, b] of [[-0.3, -0.6], [-0.16, -0.68], [0.22, -0.68], [0.34, -0.58]]) p.disc(pale, a, b, 0.024, 0.014, a * 4);
          });
        } else if (what === 1 || what === 3) {
          stand(x + 1.52, 0.5, 0.78, (p) => drawCow(p, what === 1 ? pale : lerpColor(near(look, 26, 0.5), pale, 0.2), lerpColor(near(look, 22, 0.36), ink, 0.1), [near(look, 34, 0.66), near(look, 50, 0.84)]), end < 0.5);
          if (extra < neighbours) player(5, 2.16, 0.44, { hip: [0, -0.46], neck: [0, -0.77], hands: [[-0.12, -0.5], [0.24, -1]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'open' }, {}, false, true);
        } else if (what === 2) {
          stand(x + 1.72, 0.5, 0.66, (p) => {
            drawScooter(p, track, distinct(track, [pale, ink], 90));
            drawPerson(p, wearOfPlayer(6), { hip: [-0.24, -0.5], neck: [-0.18, -0.82], hands: [[0.14, -0.62], [0.16, -0.6]], feet: [[0.06, -0.16], [-0.08, 0]], legs: [-1, -1], arms: [1, 1], face: 1, mood: 'smile' });
          }, true);
          if (extra < neighbours) player(5, 2.2, 0.36, { hip: [0, -0.46], neck: [0, -0.77], hands: [[-0.2, -0.98], [0.2, -0.98]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' });
        } else {
          // A long dive
          player(7, 1.6, 0.42, { hip: [-0.16, -0.2], neck: [0.14, -0.32], hands: [[0.42, -0.42], [0.46, -0.32]], feet: [[-0.5, -0.32], [-0.58, -0.14]], arms: [1, 1], legs: [1, 1], face: 1, mood: 'open', nod: -0.7 });
          if (extra < neighbours) player(5, 2.14, 0.5, { hip: [0, -0.46], neck: [0, -0.77], hands: [[-0.24, -0.96], [0.24, -1]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' }, {}, false, true);
        }
      }
    }
    ctx.restore();
  },
};
