import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'crownSize', label: 'Crown Size', min: 0.75, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'beadwork', label: 'Beadwork', min: 0.8, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'makers', label: 'Makers', min: 0.25, max: 1, step: 0.05, defaultValue: 0.95 },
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

/** Usual ways to stand and sit; hands are added per person */
const STAND = { hip: [0, -0.46], neck: [0, -0.78], feet: [[-0.07, 0], [0.07, 0]] } as const;
/** On a seat 0.24 high */
const SEATED = { hip: [-0.08, -0.27], neck: [-0.05, -0.59], feet: [[0.13, 0], [0.19, 0]] } as const;
const ringDots = (n: number, r: number, x = 0, y = 0, turn = 0): Dot[] => Array.from({ length: n }, (_, i) => polar(r, turn + (i / n) * TAU, x, y));

// ── Crowns of beads. The lower edge is at y = 0, half a unit wide, up to one unit high. ─────────

/** Colour number of a bead from its place in a band, counted from the middle */
const BEADINGS: readonly ((i: number, j: number) => number)[] = [
  // Triangles
  (i, j) => (Math.abs(wrap(i + 3, 6) - 3) <= 3 - wrap(j, 4) ? 1 : 0),
  // Zigzags
  (i, j) => [1, 1, 0, 2][wrap(j + Math.abs(wrap(i + 3, 6) - 3), 4)],
  // Diamonds in diamonds
  (i, j) => [3, 1, 1, 0, 2][Math.min(4, Math.abs(wrap(i + 4, 8) - 4) + Math.abs(wrap(j + 1, 8) - 4))],
  // Checks
  (i, j) => (wrap(Math.floor((i + 1) / 2) + Math.floor(j / 2), 2) ? 1 : 2),
  // Bars that stand
  (i) => [1, 0, 2, 0][wrap(Math.floor((i + 1) / 2), 4)],
  // Rings
  (i, j) => [3, 1, 1, 2, 0, 0][Math.min(5, Math.round(Math.hypot(wrap(i + 4, 8) - 4, wrap(j + 1, 8) - 4)))],
  // Steps
  (i, j) => (wrap(Math.floor((Math.abs(i) + 1) / 2) + Math.floor(j / 2), 3) as 0 | 1 | 2),
  // Slanted bands
  (i, j) => [1, 1, 0, 3, 0][wrap(Math.abs(i) + j, 5)],
  // Hourglasses
  (i, j) => (Math.abs(wrap(i + 3, 7) - 3) <= Math.abs(wrap(j, 5) - 2) ? 1 : 0),
  // Small flowers
  (i, j) => {
    const [a, b] = [Math.abs(wrap(i + 2 + (wrap(Math.floor(j / 4), 2) ? 2 : 0), 4) - 2), Math.abs(wrap(j, 4) - 1)];
    return a + b === 0 ? 3 : a + b === 1 ? 2 : 0;
  },
  // Rows
  (_, j) => [1, 0, 2, 0, 3][wrap(j, 5)],
  // Waves
  (i, j) => [1, 1, 0, 0][wrap(j + Math.round(Math.sin(i * 0.8) * 1.4), 4)],
];
/** Half width from the top (0) to the lower edge (1) */
const SHAPES: readonly ((v: number) => number)[] = [
  (v) => 0.1 + 0.36 * v,
  (v) => 0.6 - 0.16 * v,
  (v) => 0.14 + 0.36 * Math.sqrt(Math.min(1, v * 1.5)),
  (v) => (v < 0.34 ? 0.24 : v < 0.67 ? 0.36 : 0.47),
  (v) => 0.42 + 0.12 * Math.sin(v * Math.PI),
];

interface Crown {
  shape: number;
  high: number;
  /** One beading per band */
  bands: readonly number[];
  tones: readonly [string, string, string, string];
  trim: string;
  /** Empty when no bird stands on it */
  bird: string;
  face: boolean;
}

function drawBird(pen: Pen, color: string, wing: string, trim: string) {
  pen.poly(color, [[-0.2, -0.16], [-0.52, -0.06], [-0.5, -0.18], [-0.56, -0.28], [-0.2, -0.3]]);
  for (const x of [-0.04, 0.06]) pen.line(trim, 0.035, [x, -0.1], [x, 0.03]);
  pen.blob(color, [[-0.26, -0.24], [0, -0.38], [0.14, -0.62], [0.32, -0.62], [0.36, -0.44], [0.24, -0.2], [0, -0.07]]);
  pen.blob(wing, [[-0.28, -0.26], [-0.02, -0.34], [0.12, -0.22], [-0.06, -0.14]]);
  pen.poly(trim, [[0.35, -0.55], [0.53, -0.48], [0.35, -0.44]]);
  pen.disc(distinct(color, [pen.look.ink, pen.look.pale], 90), 0.25, -0.52, 0.035);
  for (const [x, y] of [[0.16, -0.74], [0.24, -0.78], [0.32, -0.74]]) {
    pen.line(trim, 0.025, [0.23, -0.6], [x, y]);
    pen.disc(trim, x, y, 0.035);
  }
}

function drawCrown(pen: Pen, { shape, high, bands, tones, trim, bird, face }: Crown, size: number) {
  const { look, ctx } = pen;
  const width = SHAPES[shape];
  const sag = 0.05;
  const outline = (c: Ctx) => {
    for (let k = 0; k <= 12; k++) c.lineTo(-width(k / 12), -high * (1 - k / 12));
    c.quadraticCurveTo(0, sag * 2, width(1), 0);
    for (let k = 12; k >= 0; k--) c.lineTo(width(k / 12), -high * (1 - k / 12));
    if (shape === 1) for (let k = 0; k < 5; k++) {
      // Points along the top
      c.lineTo(mix(0.6, -0.6, (k + 0.5) / 5), -high - 0.13);
      if (k < 4) c.lineTo(mix(0.6, -0.6, (k + 1) / 5), -high);
    }
    c.closePath();
  };
  // Birds stand on it, not only one
  const seats: Dot[] = shape === 1 ? [[0, -high - 0.12]] : [[0, -high]];
  pen.form(tones[0], outline);
  // Beads keep a smallest size, which still follows the control
  const s = Math.max(0.056 * size, (2.4 + 1.1 * size) / pen.pixel);
  pen.clip(outline, () => {
    const rows = Math.ceil((high + 0.22) / s);
    const per = high / bands.length;
    const spots: Dot[][] = [[], [], [], []];
    for (let j = -3; j < rows; j++) {
      const y = -high + (j + 0.5) * s;
      const v = Math.max(0, Math.min(1, 1 + y / high));
      const band = Math.min(bands.length - 1, Math.floor(v * bands.length));
      const inside = Math.floor((v * high - band * per) / s);
      const last = Math.floor((v * high - band * per + s) / per + 0.001) > 0;
      const half = width(v);
      const columns = Math.ceil(half / s);
      for (let i = -columns; i <= columns; i++) {
        const tone = inside === 0 && band > 0 ? 3 : last && band === bands.length - 1 ? 3 : BEADINGS[bands[band]](i, inside);
        spots[tone].push([i * s, y + sag * (1 - ((i * s) / half) ** 2)]);
      }
    }
    // The beads lie on a darker cloth
    pen.flat(deep(look, tones[0], 0.32), -1, -high - 0.3, 2, high + 0.5);
    spots.forEach((list, tone) => {
      ctx.fillStyle = tones[tone];
      ctx.beginPath();
      for (const [x, y] of list) {
        ctx.moveTo(x + s * 0.47, y);
        ctx.arc(x, y, s * 0.47, 0, TAU);
      }
      ctx.fill();
    });
    if (s * pen.pixel > 7) {
      ctx.fillStyle = withAlpha(look.pale, 0.55);
      ctx.beginPath();
      for (const [x, y] of spots.flat()) ctx.rect(x - s * 0.24, y - s * 0.26, s * 0.17, s * 0.17);
      ctx.fill();
    }
    pen.form(withAlpha(look.ink, 0.14), (c) => {
      for (let k = 0; k <= 12; k++) c.lineTo(width(k / 12) * 0.52, -high * (1 - k / 12) + (k === 12 ? 0.1 : 0));
      c.lineTo(1, 0.1);
      c.lineTo(1, -high - 0.2);
      c.closePath();
    }, 0);
  });
  if (face) {
    // A friendly face in the middle of the crown
    const y = -high * 0.48;
    const mark = distinct(tones[1], [look.ink, look.pale], 110);
    pen.ball(tones[1], 0, y, 0.21, 0.25);
    for (const side of [-1, 1]) {
      pen.arc(mark, 0.026, side * 0.09, y - 0.075, 0.05, 0.15, Math.PI - 0.15);
      pen.curve(mark, 0.02, [[side * 0.025, y - 0.125], [side * 0.09, y - 0.15], [side * 0.155, y - 0.115]]);
    }
    pen.line(mark, 0.02, [0, y - 0.05], [-0.025, y + 0.05], [0.025, y + 0.05]);
    pen.arc(mark, 0.024, 0, y + 0.08, 0.075, 0.2, Math.PI - 0.2);
    for (let k = 0; k < 12; k++) pen.disc(trim, 0.235 * Math.cos((k / 12) * TAU), y + 0.275 * Math.sin((k / 12) * TAU), 0.024);
  }
  pen.stroke(look.ink, 0.018, outline);
  // A rim of large beads
  const count = 9;
  for (let k = 0; k <= count; k++) {
    const x = mix(-1, 1, k / count) * width(1);
    pen.ball(k % 2 ? trim : look.pale, x, sag * (1 - (x / width(1)) ** 2), 0.05, undefined, 0, 0.012);
  }
  if (shape === 1) for (let k = 0; k < 5; k++) pen.ball(trim, mix(0.6, -0.6, (k + 0.5) / 5), -high - 0.13, 0.05, undefined, 0, 0.012);
  if (bird) for (const [x, y] of seats) pen.at(x, y - 0.03, 0.5, (p) => drawBird(p, bird, trim, tones[1] === bird ? tones[2] : tones[1]), 0, false, 0.034);
}

/** Strings of beads that hang beside the face */
function drawFringe(pen: Pen, tones: readonly string[], w: number, long: number) {
  for (const side of [-1, 1]) for (let k = 0; k < 3; k++) {
    const x = side * (w - k * 0.055);
    for (let j = 0; j < 7 - k; j++) pen.ball(tones[1 + ((j + k) % 3)], x, 0.05 + ((j + 0.5) / 7) * long, 0.028, undefined, 0, 0.01);
  }
}

function drawHen(pen: Pen, color: string, comb: string, beak: string, pecks: boolean) {
  const { look } = pen;
  for (const x of [-0.06, 0.08]) pen.line(beak, 0.04, [x, -0.2], [x + 0.02, 0], [x + 0.1, 0]);
  pen.blob(color, [[-0.34, -0.62], [-0.2, -0.42], [0.06, -0.46], [0.26, -0.4], [0.24, -0.2], [0, -0.12], [-0.26, -0.22]]);
  pen.ball(deep(look, color, 0.22), -0.04, -0.3, 0.15, 0.08, 0.2);
  pen.at(0.2, -0.36, 1, (p) => {
    p.blob(comb, [[0, -0.34], [0.02, -0.46], [0.1, -0.4], [0.16, -0.46], [0.18, -0.32]]);
    p.limb(color, [[0, 0], [0.06, -0.16], [0.08, -0.28]], [0.11, 0.08, 0.09]);
    p.poly(beak, [[0.15, -0.32], [0.29, -0.26], [0.15, -0.23]]);
    p.disc(distinct(color, [look.ink, look.pale], 90), 0.11, -0.3, 0.024);
    p.ball(comb, 0.15, -0.18, 0.03, 0.05);
  }, pecks ? 1.7 : 0);
}

/** A bowl with a ring of beads for every colour, seen a little from above */
function drawBowl(pen: Pen, clay: string, tones: readonly string[]) {
  pen.form(clay, (c) => {
    c.moveTo(-0.3, -0.16);
    c.bezierCurveTo(-0.28, 0.04, 0.28, 0.04, 0.3, -0.16);
    c.closePath();
  });
  pen.ball(deep(pen.look, clay, 0.3), 0, -0.16, 0.3, 0.1);
  for (const [k, r] of [0.25, 0.17, 0.08].entries()) {
    const many = [16, 10, 5][k];
    for (let i = 0; i < many; i++) pen.disc(tones[(k + 1) % tones.length], r * Math.cos((i / many) * TAU), -0.17 + r * 0.33 * Math.sin((i / many) * TAU), 0.036);
  }
  pen.line(pen.look.pale, 0.018, [-0.24, -0.08], [-0.12, -0.03], [0, -0.07], [0.12, -0.03], [0.24, -0.08]);
}

type Work = 'bird' | 'queen' | 'hens' | 'coat' | 'maker' | 'pair';
const WORKS: readonly [Work, number][] = [['queen', 1.5], ['maker', 1.75], ['bird', 1.25], ['hens', 2.3], ['coat', 1.3], ['pair', 1.8]];
const ROUND = WORKS.reduce((sum, [, wide]) => sum + wide, 0);

// scheme-mode: semantic — bg sets the time of day, foregrounds for beads, painted walls and clothes
export const beadedCrownMakers: PatternGenerator = {
  name: 'beaded-crown-makers',
  displayName: 'Beaded Crown Makers',
  description:
    'For the feast crowns are made of beads, and all of them are too large. A bird stands on each, a queen tries on nine, a string breaks and the hens come running, a boy wears one as a coat, and the maker asks for quiet.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const crownSize = getParam(options, paramDefs, 'crownSize');
    const beadwork = getParam(options, paramDefs, 'beadwork');
    const makers = getParam(options, paramDefs, 'makers');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, firstWork, firstHue, firstBeads] = rolls(forkRand(rand), 5);
    const workAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.355, 72);

    const colors = single ? [toned(look, look.brights[0], 0.4), toned(look, look.brights[0], 0.66)] : look.brights.map((color) => toned(look, color, 0.52));
    const line = lerpColor(ink, colors[0], 0.06);
    const warm = (hue: number, level: number) => (single ? toned(look, colors[0], level) : near(look, hue, level));
    const sky = night ? lerpColor(warm(250, 0.22), ink, 0.2) : lerpColor(warm(40, 0.86), pale, 0.4);
    const earth = night ? warm(24, 0.3) : lerpColor(warm(24, 0.66), warm(42, 0.72), 0.5);
    const soil = night ? lerpColor(warm(24, 0.24), ink, 0.2) : lerpColor(warm(24, 0.56), warm(36, 0.6), 0.5);
    const thatch = night ? warm(42, 0.36) : lerpColor(warm(42, 0.66), warm(28, 0.5), 0.35);
    const gold = single ? toned(look, colors[0], 0.8) : near(look, 46, 0.72);
    const wood = warm(24, 0.32);

    const crownOf = (n: number, own: readonly number[]): Crown => {
      const one = colors[wrap(n + Math.floor(firstHue * 7), colors.length)];
      const ground = own[0] < 0.4 ? pale : own[0] < 0.7 ? lerpColor(ink, one, 0.12) : colors[wrap(n + 3 + Math.floor(firstHue * 7), colors.length)];
      const first = distinct(ground, [one, ...colors, pale, ink], 100);
      const second = distinct(ground, [colors[wrap(n + 2 + Math.floor(firstHue * 7), colors.length)] === first ? gold : colors[wrap(n + 2 + Math.floor(firstHue * 7), colors.length)], gold, pale, ink], 80);
      const third = distinct(ground, [gold === second ? pale : gold, pale, ink], 80);
      const start = Math.floor(firstBeads * 12) + n * 5;
      return {
        shape: wrap(n, SHAPES.length),
        high: 0.84 + own[1] * 0.2,
        bands: Array.from({ length: 3 }, (_, k) => wrap(start + k * 7, BEADINGS.length)),
        tones: [ground, first, second, third],
        trim: gold,
        bird: distinct(sky, [colors[wrap(n + 1 + Math.floor(firstHue * 7), colors.length)], ...colors, pale], 110),
        face: own[2] < 0.36,
      };
    };

    const down = 2.52;
    const offY = (slideY - 0.5) * down + 1.22;
    pen.flat(sky, -halfX, -halfY, halfX * 2, halfY * 2);
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + down; row++) {
      const base = offY + row * down;
      const top = base - down;
      if (top > halfY || base + 0.05 < -halfY) continue;
      const slide = (slideX + row * 0.41) * ROUND;
      pen.flat(sky, -halfX, top, halfX * 2, down);
      pen.flat(lerpColor(sky, earth, 0.3), -halfX, top + 0.7, halfX * 2, down);
      // Round houses with painted walls
      const hut = 1.62;
      for (let i = Math.floor((-halfX - slide) / hut) - 1; i * hut + slide < halfX + hut; i++) {
        const hx = slide + (i + 0.5) * hut;
        const wall = lerpColor(earth, sky, wrap(i, 2) ? 0.12 : 0.3);
        const paint = lerpColor(wall, wrap(i, 3) === 0 ? pale : colors[wrap(i * 2 + row, colors.length)], 0.42);
        pen.box(wall, hx - 0.62, base - 1.3, 1.24, 1.1, 0, 0);
        for (const [j, y] of [-1.0, -0.66].entries()) for (let k = 0; k < 6; k++) {
          const x = hx - 0.62 + (k + 0.5) * (1.24 / 6);
          if (wrap(i, 3) === 0) pen.facet(paint, [x - 0.1, base + y + 0.2], [x, base + y], [x + 0.1, base + y + 0.2]);
          else if (wrap(i, 3) === 1) pen.poly(paint, ringDots(4, 0.1, x, base + y + 0.1), 0);
          else pen.facet(paint, [x - 0.1, base + y + (j ? 0 : 0.2)], [x + 0.1, base + y + (j ? 0 : 0.2)], [x, base + y + (j ? 0.2 : 0)]);
        }
        const roof: Dot[] = [[hx - 0.8, base - 1.14], [hx, base - 2.06], [hx + 0.8, base - 1.14]];
        pen.form(lerpColor(thatch, sky, 0.24), (c) => {
          c.moveTo(...roof[0]);
          c.quadraticCurveTo(hx - 0.3, base - 1.5, ...roof[1]);
          c.quadraticCurveTo(hx + 0.3, base - 1.5, ...roof[2]);
          c.closePath();
        }, 0);
        for (const d of [-0.56, -0.28, 0, 0.28, 0.56]) pen.line(withAlpha(ink, 0.16), 0.02, [hx + d * 0.24, base - 1.8], [hx + d * 1.15, base - 1.18]);
      }
      // Strings of beads for the feast
      for (let i = Math.floor((-halfX - slide) / hut) - 1; i * hut + slide < halfX + hut; i++) {
        const from = slide + i * hut;
        for (let b = 0; b < 11; b++) {
          const t = (b + 0.5) / 11;
          const y = top + 0.2 + Math.sin(t * Math.PI) * 0.3;
          pen.disc(lerpColor(b % 5 === 2 ? gold : colors[wrap(b + i + row, colors.length)], sky, 0.35), from + t * hut, y, b % 5 === 2 ? 0.075 : 0.05);
        }
      }
      pen.flat(soil, -halfX, base - 0.42, halfX * 2, 0.44);
      for (let i = Math.floor((-halfX - slide) / 0.3) - 1; i * 0.3 + slide < halfX + 0.3; i++) pen.facet(lerpColor(soil, wrap(i, 2) ? gold : pale, 0.26), [slide + i * 0.3, base], [slide + (i + 0.5) * 0.3, base - 0.1], [slide + (i + 1) * 0.3, base]);

      const front = base - 0.13;
      for (let loop = Math.floor((-halfX - slide) / ROUND) - 1; loop * ROUND + slide < halfX + 1; loop++) {
        let atX = slide + loop * ROUND;
        for (let k = 0; k < WORKS.length; k++) {
          const [work, wide] = WORKS[wrap(k + Math.floor(firstWork * 6), 6)];
          const x = atX + wide / 2;
          atX += wide;
          if (Math.abs(x) > halfX + 1.5) continue;
          const own = workAt(row, loop, k);
          const shades = colors.map((color) => light(look, color, 0.1));
          const crew = [0, 1, 2].map((): Wear => ({ ...wearOf(look, own, earth, shades), legs: 'skirt' }));
          const odds = rolls(own, 20);
          const n = k * 2 + loop * 13 + row * 5;
          const m = odds[0] < 0.5 ? -1 : 1;
          const lives = (roll: number) => roll * 0.95 <= makers;
          const crowns = [0, 1, 2].map((c) => crownOf(n + c * 3, odds.slice(4 + c * 3)));
          const shadow = (px: number, w: number, dy = 0) => pen.disc(withAlpha(ink, 0.24), px, front + dy, w, 0.05);
          const beads = crowns[0].tones;
          /** Somebody seen from the front under a crown that is too large */
          const wearer = (who: number, px: number, dy: number, size: number, crown: Crown, hands: readonly [Dot, Dot], mood: Mood, more: Partial<Wear> = {}) => {
            shadow(px, 0.22, dy);
            pen.at(px, front + dy, size, (p) => {
              drawPerson(p, { ...crew[who], sleeve: 0.3, ...more }, { ...STAND, hands: hands[0][1] < -0.8 ? hands : [[-0.17, -0.42], [0.17, -0.42]], face: 0, mood });
              // A collar in rings
              for (const [r, tone] of [[0.15, 1], [0.115, 2], [0.08, 3]]) p.ball(crown.tones[tone] === crew[who].top ? pale : crown.tones[tone], 0, -0.735, r, r * 0.46, 0, 0.01);
              p.limb(crew[who].skin, [[0, -0.74], [0, -0.82]], [0.034, 0.034], 0);
              const head = more.child ? 0.128 : 0.106;
              p.at(0, -0.79 - head, head, (h) => drawHead(h, { ...crew[who], hat: 'none', ...more, style: 0 }, 0, mood), 0, false, 0.12);
              const cs = 0.92 * crownSize;
              const cy = -0.79 - head * 2.12;
              p.at(0, cy, cs, (c) => {
                drawFringe(c, crown.tones, SHAPES[crown.shape](1) - 0.04, 0.34);
                drawCrown(c, crown, beadwork);
              }, 0, false, 0.02);
              // Hands that hold it
              if (hands[0][1] < -0.8) for (const [hx, hy] of hands) p.ball(crew[who].skin, hx, hy, 0.042);
            }, 0, false, 0.022);
          };
          const holds: readonly [Dot, Dot] = [[-0.36 * crownSize, -1.07], [0.36 * crownSize, -1.07]];
          const stool = (px: number, h: number, w = 0.2) => {
            pen.box(wood, px - w, front - h, w * 2, 0.07, 0.03);
            pen.poly(wood, [[px - w * 0.8, front], [px - w * 0.3, front - h + 0.06], [px + w * 0.3, front - h + 0.06], [px + w * 0.8, front]]);
            pen.line(gold, 0.02, [px - w * 0.5, front - 0.06], [px + w * 0.5, front - 0.06]);
          };
          if (work === 'bird') {
            if (lives(odds[1])) wearer(0, x, 0, 0.98, crowns[0], odds[2] < 0.5 ? holds : [[0, 0], [0, 0]], odds[3] < 0.4 ? 'laugh' : 'smile');
            else {
              stool(x, 0.42);
              pen.at(x, front - 0.44, 0.92 * crownSize, (p) => drawCrown(p, crowns[0], beadwork), 0, false, 0.02);
            }
          } else if (work === 'pair') {
            wearer(0, x - 0.36 * m, 0, 0.94, crowns[0], [[0, 0], [0, 0]], 'smile', { old: true, hair: lerpColor(ink, pale, 0.8) });
            if (lives(odds[1])) wearer(1, x + 0.5 * m, 0.06, 0.68, crowns[1], holds, 'laugh', { child: true });
          } else if (work === 'queen') {
            // The queen tries on nine
            shadow(x, 0.4);
            pen.box(wood, x - 0.32, front - 0.78, 0.64, 0.78, [0.2, 0.2, 0.02, 0.02]);
            for (let j = 0; j < 4; j++) pen.poly(j % 2 ? gold : colors[wrap(n, colors.length)], ringDots(4, 0.08, x + (j - 1.5) * 0.16, front - 0.68), 0);
            pen.at(x, front - 0.02, 0.94, (p) => {
              drawPerson(p, { ...crew[0], sleeve: 0.9, build: 1.25, hat: 'none', style: 0 }, { hip: [0, -0.32], neck: [0, -0.66], hands: [[-0.26, -0.42], [0.26, -0.42]], feet: [[-0.11, 0], [0.11, 0]], face: 0, mood: 'shut' });
              for (let c = 0; c < 9; c++) {
                // Nine in each other, the smallest is on top
                const wideC = (0.44 - c * 0.034) * crownSize;
                const y = -0.875 - c * 0.125 * crownSize;
                const tones = crowns[c % 3].tones;
                const tone = colors[wrap(n + c, colors.length)];
                p.poly(tone, [[-wideC * 0.82, y - 0.15], [wideC * 0.82, y - 0.15], [wideC, y + 0.02], [-wideC, y + 0.02]]);
                const many = Math.max(4, Math.round((wideC * 2) / 0.075));
                for (let b = 0; b <= many; b++) p.ball(b % 2 ? distinct(tone, [gold, pale, ink], 80) : distinct(tone, [tones[1], pale, ink], 80), mix(-wideC, wideC, b / many), y + 0.01, 0.034, undefined, 0, 0.01);
                for (let b = 0; b < many - 1; b++) p.facet(distinct(tone, [pale, ink], 80), [mix(-wideC, wideC, (b + 0.7) / many) * 0.92, y - 0.04], [mix(-wideC, wideC, (b + 1) / many) * 0.86, y - 0.125], [mix(-wideC, wideC, (b + 1.3) / many) * 0.92, y - 0.04]);
              }
              p.at(0.02, -0.9 - 1.125 * crownSize, 0.46, (b) => drawBird(b, crowns[0].bird, gold, pale), 0, false, 0.04);
            }, 0, false, 0.022);
            if (lives(odds[1])) {
              shadow(x + 0.56 * m, 0.2, 0.04);
              pen.at(x + 0.56 * m, front + 0.04, 0.84, (p) => drawPerson(p, crew[1], { ...STAND, hands: [[0.2, -0.7], [0.24, -0.72]], mood: 'smile' }, { held: [null, (h) => h.at(0.05, 0, 0.3 * crownSize, (c) => drawCrown(c, crowns[1], 2.1), 0, false, 0.04)] }), 0, m > 0, 0.026);
            }
          } else if (work === 'hens') {
            // A string breaks, and the hens come running
            shadow(x - 0.84 * m, 0.22);
            if (lives(odds[1])) pen.at(x - 0.84 * m, front, 0.94, (p) => {
              drawPerson(p, crew[0], { ...STAND, hands: [[0.3, -0.84], [0.16, -1.08]], mood: 'open' });
              p.curve(line, 0.014, [[0.16, -1.08], [0.24, -1.2], [0.36, -1.06]]);
              p.curve(line, 0.014, [[0.3, -0.84], [0.4, -0.72], [0.42, -0.5]]);
              for (const [b, [bx, by]] of [[0.2, -1.17], [0.27, -1.18], [0.33, -1.11], [0.36, -0.78], [0.41, -0.68], [0.43, -0.58]].entries()) p.ball(beads[1 + (b % 3)], bx, by, 0.036, undefined, 0, 0.012);
            }, 0, m < 0, 0.024);
            for (let b = 0; b < 13; b++) {
              const t = b / 12;
              const by = b < 5 ? front - 0.62 + b * 0.13 : front + 0.03 + (b % 3) * 0.03;
              pen.ball(beads[1 + (b % 3)], x + (-0.42 + t * 1.5) * m, by, 0.034, undefined, 0, 0.012);
            }
            for (let h = 0; h < 5; h++) {
              const coat = [pale, warm(18, 0.44), lerpColor(ink, pale, 0.16)][wrap(h + n, 3)];
              const hx = x + (-0.24 + h * 0.34) * m;
              pen.at(hx, front + (h % 2 ? 0.06 : -0.06), 0.52 + (h % 3) * 0.05, (p) => drawHen(p, coat, warm(4, 0.46), gold, h % 2 === 0), h % 2 ? -0.08 : 0, m > 0, 0.03);
            }
          } else if (work === 'coat') {
            // He wears one as a coat
            shadow(x, 0.26);
            pen.at(x, front, 0.92, (p) => {
              drawPerson(p, { ...crew[0], child: true, legs: 'shorts', sleeve: 0.4 }, { ...STAND, hands: [[-0.44, -0.62], [0.44, -0.62]], face: 0, mood: 'laugh' });
              p.at(0, -0.15, 0.86, (c) => drawCrown(c, { ...crowns[0], shape: 0, high: 0.74, face: true, bird: '' }, beadwork * 1.1), 0, false, 0.024);
              p.at(0, -0.92, 0.135, (h) => drawHead(h, { ...crew[0], hat: 'none' }, 0, 'laugh'), 0, false, 0.12);
              p.at(0, -1.03, 0.36, (b) => drawBird(b, crowns[0].bird, gold, pale), 0, false, 0.05);
            }, 0, false, 0.024);
          } else {
            // The maker asks for quiet
            const mx = x - 0.42 * m;
            stool(mx - 0.06 * m, 0.24, 0.16);
            if (lives(odds[1])) pen.at(mx, front, 0.98, (p) => drawPerson(p, { ...crew[0], old: odds[2] < 0.6, hat: 'scarf', hatColor: distinct(crew[0].hair, [colors[wrap(n + 1, colors.length)], ...colors, pale], 80), glasses: gold }, { ...SEATED, hands: [[0.3, -0.5], [0.16, -0.72]], mood: 'puff' }), 0, m < 0, 0.024);
            const sx = x + 0.2 * m;
            pen.line(line, 0.09, [sx, front], [sx, front - 0.5]);
            pen.line(wood, 0.06, [sx, front], [sx, front - 0.5]);
            pen.poly(wood, [[sx - 0.2, front + 0.02], [sx + 0.2, front + 0.02], [sx, front - 0.12]]);
            pen.at(sx, front - 0.44, 0.92 * crownSize, (p) => drawCrown(p, crowns[1], beadwork), 0, false, 0.02);
            for (const [b, dx] of [-0.02, 0.66].entries()) pen.at(x + dx * m + (b ? 0 : -0.14 * m), front + 0.05, 0.66, (p) => drawBowl(p, warm(18, 0.4), crowns[b].tones), 0, false, 0.03);
          }
        }
      }
      pen.line(line, 0.03, [-halfX, base], [halfX, base]);
    }
    ctx.restore();
  },
};
