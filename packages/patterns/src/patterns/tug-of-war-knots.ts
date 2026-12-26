import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'teamSize', label: 'Team Size', min: 2, max: 6, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'knot', label: 'Knot Turns', min: 1, max: 4, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'crowd', label: 'Crowd', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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
  let [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  // Pastels and dark mixtures get a stronger end for outlines and faces
  if (contrastRatio(pale, ink) < 4.5) {
    if (lightness(bg) < contrastRatio(bg, '#ffffff')) pale = lerpColor(pale, '#ffffff', 0.55);
    else ink = lerpColor(ink, '#000000', 0.62);
  }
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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top' | 'beret' | 'crown' | 'bath' | 'sailor';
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
  /** Rims of glasses */
  specs?: string;
  /** Soft slippers with a ball of this colour */
  pom?: string;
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
  /** Another head than a human one, with a radius of one */
  skull?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}

/** Hair and hats behind, face, hair and hats in front. The head has a radius of one. */
function drawHead(pen: Pen, { skin, hair, style, hat, hatColor, specs }: Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor' | 'specs'>, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => drawHead(other, { skin, hair, style, hat, hatColor, specs }, 1, mood), 0, true);
    return;
  }
  const { look } = pen;
  const front = face === 0;
  const under = hat === 'baker' || hat === 'helmet' || hat === 'turban' || hat === 'bath' || hat === 'crown';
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
  if (specs) for (const side of [-1, 1]) {
    pen.disc(withAlpha(specs, 0.25), cx + side * gap, 0.02, front ? 0.27 : 0.21, 0.27);
    pen.stroke(specs, 0.09, (c) => c.ellipse(cx + side * gap, 0.02, front ? 0.27 : 0.21, 0.27, 0, 0, TAU));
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
  else if (hat === 'beret') {
    pen.ball(color, front ? 0.1 : -0.14, -0.86, 1.16, 0.46, front ? 0.12 : -0.16);
    pen.line(color, 0.16, [-0.02, -1.24], [0.04, -1.48]);
  } else if (hat === 'crown') {
    pen.poly(color, [[-0.86, -0.5], [-1.0, -1.42], [-0.46, -1.02], [0, -1.6], [0.46, -1.02], [1.0, -1.42], [0.86, -0.54]]);
    for (const x of [-0.5, 0, 0.5]) pen.disc(distinct(color, [near(look, 350, 0.45), look.pale, look.ink]), x, -0.74, 0.11);
  } else if (hat === 'bath') {
    pen.form(color, dome(-0.34, -1.52));
    pen.limb(light(look, color, 0.4), [[-1.02, -0.4], [0, -0.58], [1.0, -0.46]], [0.1, 0.1, 0.1]);
    for (const [x, y] of [[-0.5, -0.86], [0.02, -1.0], [0.5, -0.84]]) pen.disc(light(look, color, 0.55), x, y, 0.13);
  } else if (hat === 'sailor') {
    pen.ball(color, 0, -1.02, 1.12, 0.34);
    pen.form(distinct(color, [near(look, 215, 0.3), look.ink]), (c) => c.roundRect(-0.94, -0.92, 1.88, 0.4, 0.1));
    if (!front) pen.limb(distinct(color, [near(look, 215, 0.3), look.ink]), [[-0.9, -0.7], [-1.3, -0.4], [-1.35, 0]], [0.09, 0.09, 0.06]);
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
      if (wear.pom && !point) foot.ball(wear.pom, 0.036, 0.062, 0.028, undefined, 0, 0.014);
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
    if (extra.skull) extra.skull(head);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Animals, about one unit long, feet at y = 0, turned to the right ─────────

/** Trunk up or down, with room for a cloth on its back at y = -0.95 */
function drawElephant(pen: Pen, hide: string, cloth: string, trim: string, trunk: readonly Dot[] = [[0.62, -0.72], [0.8, -0.5], [0.78, -0.26], [0.9, -0.18]]) {
  const { look } = pen;
  const shade = deep(look, hide, 0.24);
  for (const x of [-0.3, 0.26]) pen.limb(shade, [[x, -0.4], [x, -0.03]], [0.13, 0.1]);
  pen.curve(shade, 0.035, [[-0.52, -0.72], [-0.62, -0.56], [-0.6, -0.36]]);
  const body: readonly Dot[] = [[-0.52, -0.72], [-0.3, -0.95], [0.1, -0.98], [0.42, -0.9], [0.46, -0.42], [0.1, -0.32], [-0.3, -0.32], [-0.5, -0.44]];
  pen.blob(hide, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.flat(cloth, -0.3, -1.05, 0.44, 0.52, 0.04);
    pen.flat(trim, -0.3, -0.6, 0.44, 0.055);
    for (const x of [-0.24, -0.08, 0.08]) pen.disc(trim, x, -0.76, 0.045);
  });
  for (const x of [-0.38, 0.36]) {
    pen.limb(hide, [[x, -0.44], [x, -0.05]], [0.15, 0.11]);
    for (const dx of [-0.06, 0, 0.06]) pen.disc(light(look, hide, 0.5), x + dx, -0.02, 0.026, 0.02);
  }
  pen.limb(hide, trunk, [0.13, 0.1, 0.07, 0.05]);
  pen.ball(hide, 0.5, -0.82, 0.24, 0.25);
  pen.curve(look.pale, 0.05, [[0.62, -0.64], [0.72, -0.58], [0.82, -0.62]]);
  pen.disc(look.ink, 0.6, -0.86, 0.028, 0.036);
  pen.blob(light(look, hide, 0.14), [[0.32, -1.02], [0.46, -0.96], [0.46, -0.72], [0.34, -0.54], [0.16, -0.66], [0.12, -0.9]]);
}

function drawPenguin(pen: Pen, coat: string, belly: string, beak: string, wave = false) {
  for (const x of [-0.1, 0.14]) pen.ball(beak, x + 0.03, -0.03, 0.11, 0.045);
  pen.limb(coat, [[-0.2, -0.62], [-0.32, -0.42], [-0.32, -0.26]], [0.06, 0.07, 0.03]);
  pen.form(coat, (c) => {
    c.moveTo(-0.22, -0.06);
    c.bezierCurveTo(-0.38, -0.5, -0.2, -0.72, -0.18, -0.84);
    c.bezierCurveTo(-0.14, -1.06, 0.2, -1.06, 0.22, -0.84);
    c.bezierCurveTo(0.24, -0.7, 0.36, -0.5, 0.24, -0.06);
    c.closePath();
  });
  pen.form(belly, (c) => {
    c.moveTo(-0.06, -0.08);
    c.bezierCurveTo(-0.18, -0.46, -0.04, -0.62, 0.02, -0.7);
    c.bezierCurveTo(-0.04, -0.9, 0.18, -0.96, 0.19, -0.8);
    c.bezierCurveTo(0.28, -0.56, 0.3, -0.36, 0.2, -0.08);
    c.closePath();
  }, 0);
  pen.facet(beak, [0.17, -0.86], [0.36, -0.79], [0.17, -0.75]);
  pen.disc(coat, 0.12, -0.85, 0.026, 0.032);
  pen.limb(coat, wave ? [[0.16, -0.62], [0.34, -0.7], [0.42, -0.88]] : [[0.12, -0.62], [0.16, -0.42], [0.12, -0.26]], [0.055, 0.065, 0.03]);
}

// ── Animals that stand and work like people ─────────

type Beast = 'bear' | 'pig' | 'mouse' | 'cat' | 'dog' | 'rabbit' | 'hippo' | 'elephant' | 'fox' | 'frog';

/** The head of an animal with a radius of one. `way` turns the snout: -1 left, 0 to us, 1 right. */
function beastHead(pen: Pen, kind: Beast, fur: string, muzzle: string, way = 1, mood: Mood = 'smile') {
  const { look } = pen;
  const dark = deep(look, fur, 0.3);
  const inner = lerpColor(muzzle, near(look, 8, 0.55), look.single ? 0 : 0.35);
  const eye = distinct(fur, [look.ink, look.pale], 55);
  const dx = way * 0.26;
  if (kind === 'bear') for (const s of [-1, 1]) {
    pen.ball(fur, s * 0.72 - dx * 0.4, -0.74, 0.36);
    pen.disc(inner, s * 0.72 - dx * 0.4, -0.72, 0.19);
  }
  if (kind === 'mouse') for (const s of [-1, 1]) {
    pen.ball(fur, s * 0.84 - dx, -0.8, 0.62);
    pen.disc(inner, s * 0.84 - dx, -0.78, 0.4);
  }
  if (kind === 'cat' || kind === 'fox') for (const s of [-1, 1]) {
    pen.poly(fur, [[s * 0.98 - dx * 0.4, -0.2], [s * 0.86 - dx * 0.4, -1.42], [s * 0.14 - dx * 0.4, -0.78]]);
    pen.facet(kind === 'fox' ? look.ink : inner, [s * 0.82 - dx * 0.4, -0.6], [s * 0.8 - dx * 0.4, -1.18], [s * 0.4 - dx * 0.4, -0.82]);
  }
  if (kind === 'rabbit') for (const s of [-1, 1]) {
    pen.limb(fur, [[s * 0.4 - dx, -0.7], [s * 0.52 - dx * 2, -1.5], [s * 0.7 - dx * 3, -2.1]], [0.25, 0.3, 0.14]);
    pen.limb(inner, [[s * 0.42 - dx, -0.9], [s * 0.52 - dx * 2, -1.5], [s * 0.66 - dx * 3, -1.95]], [0.1, 0.15, 0.06], 0);
  }
  if (kind === 'hippo') for (const s of [-1, 1]) pen.ball(fur, s * 0.6 - dx * 0.5, -0.86, 0.22);
  if (kind === 'elephant') for (const s of [-1, 1]) {
    pen.blob(fur, [[s * 0.6 - dx, -0.7], [s * 1.5 - dx, -0.98], [s * 1.9 - dx, -0.2], [s * 1.5 - dx, 0.7], [s * 0.7 - dx, 0.46]]);
    pen.blob(inner, [[s * 0.8 - dx, -0.46], [s * 1.36 - dx, -0.66], [s * 1.62 - dx, -0.16], [s * 1.34 - dx, 0.42], [s * 0.86 - dx, 0.26]], 0);
  }
  if (kind === 'frog') for (const s of [-1, 1]) pen.ball(fur, s * 0.5 + dx * 0.6, -0.74, 0.36);
  if (kind === 'hippo') {
    pen.ball(fur, 0, -0.16, 0.86, 0.82);
    pen.ball(light(look, fur, 0.14), dx * 1.3, 0.44, 1.02, 0.6);
    for (const s of [-1, 1]) pen.disc(dark, dx * 1.3 + s * 0.4, 0.2, 0.11, 0.08);
    pen.curve(dark, 0.09, [[dx * 1.3 - 0.6, 0.62], [dx * 1.3, 0.78], [dx * 1.3 + 0.6, 0.62]]);
  } else if (kind === 'fox') {
    pen.blob(fur, [[0, -0.9], [0.86, -0.5], [0.98, 0.1], [0.4 + dx, 0.8], [dx * 1.6, 1.04], [-0.4 + dx, 0.8], [-0.98, 0.1], [-0.86, -0.5]]);
    for (const s of [-1, 1]) pen.blob(muzzle, [[s * 0.92, 0.12], [s * 0.4 + dx, 0.24], [dx * 1.4, 0.9], [s * 0.42 + dx, 0.76]], 0);
  } else pen.ball(fur, 0, 0, 1, kind === 'frog' ? 0.84 : 0.94);
  if (kind === 'dog') for (const s of [-1, 1]) pen.limb(dark, [[s * 0.76 - dx * 0.5, -0.66], [s * 1.16 - dx * 0.5, -0.2], [s * 1.08 - dx * 0.5, 0.5]], [0.16, 0.27, 0.2]);
  if (kind === 'pig') for (const s of [-1, 1]) pen.poly(dark, [[s * 0.86 - dx * 0.4, -0.5], [s * 0.96 - dx * 0.4, -1.24], [s * 0.2 - dx * 0.4, -0.84]]);
  if (kind === 'elephant') {
    pen.limb(fur, [[dx, 0.24], [dx * 1.5, 0.95], [dx * 2.6 + 0.1, 1.42], [dx * 4 + 0.3, 1.2]], [0.36, 0.27, 0.2, 0.17]);
    for (const y of [0.62, 0.9]) pen.line(dark, 0.07, [dx * 1.3 - 0.18, y], [dx * 1.3 + 0.2, y]);
  }
  if (kind === 'bear' || kind === 'dog' || kind === 'mouse') {
    pen.ball(muzzle, dx, 0.4, 0.5, 0.4, 0, kind === 'mouse' ? 0 : undefined);
    pen.ball(kind === 'mouse' ? inner : look.ink, dx * 1.2, 0.2, 0.19, 0.14, 0, 0);
  }
  if (kind === 'cat' || kind === 'rabbit') {
    pen.disc(muzzle, dx, 0.42, 0.44, 0.32);
    pen.facet(inner, [dx * 1.1 - 0.14, 0.18], [dx * 1.1 + 0.14, 0.18], [dx * 1.1, 0.34]);
    for (const s of [-1, 1]) for (const y of [0.3, 0.48]) pen.line(eye, 0.045, [dx + s * 0.56, y], [dx + s * 1.16, y + (y - 0.38) * 0.7]);
  }
  if (kind === 'fox') pen.ball(look.ink, dx * 1.6, 0.94, 0.17, 0.13, 0, 0);
  if (kind === 'pig') {
    pen.ball(muzzle, dx * 1.2, 0.24, 0.42, 0.32);
    for (const s of [-1, 1]) pen.disc(deep(look, muzzle, 0.5), dx * 1.2 + s * 0.15, 0.24, 0.08, 0.12);
  }
  const eyes = kind === 'frog' ? [0.5, -0.74, dx * 0.7] : kind === 'hippo' ? [0.36, -0.42, dx * 0.6] : [0.4, kind === 'pig' ? -0.2 : -0.1, dx * 0.8];
  for (const s of [-1, 1]) {
    const [x, y] = [s * eyes[0] + eyes[2], eyes[1]];
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(eye, 0.11, x, mood === 'sleep' ? y - 0.05 : y + 0.06, 0.15, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(eye, x, y, 0.105, 0.14);
  }
  const low = { bear: 0.46, dog: 0.46, mouse: 0.46, cat: 0.42, rabbit: 0.42, pig: 0.64, frog: 0.14, hippo: 9, elephant: 9, fox: 9 }[kind];
  if (low < 9) {
    const line = kind === 'frog' || kind === 'pig' ? eye : distinct(muzzle, [look.ink, look.pale], 55);
    if (mood === 'laugh' || mood === 'open') pen.disc(line, dx, low + 0.1, 0.16, mood === 'open' ? 0.18 : 0.12);
    else pen.arc(line, 0.08, dx, low - 0.12, kind === 'frog' ? 0.5 : 0.24, 0.18 * Math.PI, 0.82 * Math.PI);
  }
}

// ── The knot: four ropes from port to port, with true over and under ─────────

const ROPE = 0.2;
/** Where the ropes leave the knot, from top to bottom */
const PORTS = [-0.92, -0.32, 0.28, 0.86];
const KNOT = 1.82;

interface Piece {
  rope: number;
  over: boolean;
  dots: Dot[];
  /** Length of the rope before this piece, so that the twist runs on */
  start: number;
}

interface Tie {
  /** Port on the right for every port on the left */
  to: readonly number[];
  /** The first rope goes round over the top (1) or below (-1), and the others take turns */
  first: number;
  /** Ropes that go round once more */
  long: readonly number[];
  petals: readonly number[];
  phase: readonly number[];
}
/** From loose to tight. Found by a search for ropes that never run along each other. */
const TIES: readonly (readonly Tie[])[] = [
  [
    { to: [1, 3, 0, 2], first: -1, long: [0, 0, 0, 0], petals: [2.5, 3, 3, 2], phase: [0.52, 2.45, 3.7, 4.76] },
    { to: [2, 3, 0, 1], first: -1, long: [0, 0, 0, 0], petals: [3, 3, 3, 2.5], phase: [5.93, 2.47, 3.89, 2.9] },
    { to: [2, 3, 0, 1], first: -1, long: [0, 0, 0, 0], petals: [3, 2.5, 2.5, 3], phase: [5.27, 4.9, 3.75, 0.48] },
    { to: [2, 3, 0, 1], first: -1, long: [0, 0, 0, 0], petals: [3, 2.5, 2.5, 2], phase: [6.12, 5.75, 3.93, 0.08] },
  ],
  [
    { to: [2, 3, 0, 1], first: -1, long: [0, 1, 0, 0], petals: [2.5, 2.5, 3, 2.5], phase: [5.07, 3.76, 2.71, 2.14] },
    { to: [1, 2, 3, 0], first: -1, long: [0, 1, 0, 0], petals: [2.5, 2.5, 3, 2.5], phase: [0.7, 5.48, 3.82, 3.95] },
    { to: [3, 0, 1, 2], first: -1, long: [0, 1, 0, 0], petals: [2, 2.5, 2, 2.5], phase: [5.89, 5.25, 0.74, 0.74] },
    { to: [3, 1, 2, 0], first: -1, long: [0, 1, 0, 0], petals: [2.5, 2.5, 2, 2.5], phase: [4.03, 5.14, 6.26, 0.65] },
  ],
  [
    { to: [1, 3, 0, 2], first: 1, long: [0, 1, 1, 0], petals: [2.5, 2.5, 2.5, 3], phase: [2.11, 2.02, 0.28, 5.89] },
    { to: [1, 3, 0, 2], first: 1, long: [0, 1, 1, 0], petals: [2, 2.5, 2.5, 2], phase: [4.59, 2.3, 0.36, 1.22] },
    { to: [1, 3, 0, 2], first: 1, long: [0, 1, 1, 0], petals: [3, 2.5, 2.5, 1.5], phase: [2.04, 4.28, 5.73, 1.23] },
    { to: [1, 3, 0, 2], first: 1, long: [0, 1, 1, 0], petals: [3, 2.5, 2.5, 2.5], phase: [2.86, 5.48, 0.38, 0.56] },
  ],
  [
    { to: [3, 0, 1, 2], first: 1, long: [1, 1, 0, 1], petals: [1.5, 1.5, 1.5, 1.5], phase: [5.37, 4.51, 3.2, 3.34] },
    { to: [3, 0, 1, 2], first: -1, long: [1, 1, 0, 1], petals: [1.5, 1.5, 1.5, 1.5], phase: [4.53, 2.26, 2.36, 3.37] },
    { to: [3, 1, 2, 0], first: -1, long: [1, 0, 1, 1], petals: [1.5, 1, 1.5, 1.5], phase: [5.92, 3.85, 1.58, 3.63] },
    { to: [3, 1, 2, 0], first: -1, long: [1, 0, 1, 1], petals: [1.5, 1, 1.5, 1.5], phase: [0.69, 4.02, 1.87, 2.87] },
    { to: [2, 3, 0, 1], first: -1, long: [1, 1, 1, 0], petals: [1.5, 1.5, 1.5, 2], phase: [4.99, 2.68, 3.96, 1.95] },
  ],
];

/** The way of one rope through the knot: petals around the middle, from a port on the left to one on the right */
function ropeWay({ to, first, long, petals, phase }: Tie, i: number): Dot[] {
  const over = (i % 2 ? -first : first) > 0;
  const [a, b] = [Math.PI - PORTS[i], PORTS[to[i]] + (over ? TAU * (long[i] + 1) : -TAU * long[i])];
  const steps = 60 * (long[i] + 1);
  return Array.from({ length: steps + 1 }, (_, k) => {
    const t = k / steps;
    const angle = mix(a, b, t - (Math.sin(TAU * t) / TAU) * 0.75);
    const inside = Math.min(1, Math.sin(t * Math.PI) * 3.4);
    const loop = 1.13 + 0.43 * Math.cos(angle * petals[i] + phase[i]);
    return polar(mix(KNOT, loop, inside * inside * (3 - 2 * inside)), angle);
  });
}

function tieKnot(tie: Tie): Piece[] {
  const ways = [0, 1, 2, 3].map((i) => ropeWay(tie, i));
  const cuts: { at: number; mate?: { at: number }; over?: boolean }[][] = ways.map(() => []);
  for (let a = 0; a < ways.length; a++) for (let b = a; b < ways.length; b++) {
    const [one, two] = [ways[a], ways[b]];
    for (let i = 0; i < one.length - 1; i++) for (let j = a === b ? i + 2 : 0; j < two.length - 1; j++) {
      const [p, q, r, s] = [one[i], one[i + 1], two[j], two[j + 1]];
      if (Math.abs(p[0] - r[0]) > 0.15 || Math.abs(p[1] - r[1]) > 0.15) continue;
      const [ux, uy, vx, vy] = [q[0] - p[0], q[1] - p[1], s[0] - r[0], s[1] - r[1]];
      const cross = ux * vy - uy * vx;
      if (Math.abs(cross) < 1e-9) continue;
      const t = ((r[0] - p[0]) * vy - (r[1] - p[1]) * vx) / cross;
      const k = ((r[0] - p[0]) * uy - (r[1] - p[1]) * ux) / cross;
      if (t < 0 || t >= 1 || k < 0 || k >= 1) continue;
      const [first, second] = [{ at: i + t }, { at: j + k }] as { at: number; mate?: { at: number }; over?: boolean }[];
      first.mate = second;
      second.mate = first;
      cuts[a].push(first);
      cuts[b].push(second);
    }
  }
  for (const list of cuts) list.sort((x, y) => x.at - y.at);
  // Over and under take turns along every rope. In a flat drawing that always works out.
  const place = new Map(cuts.flatMap((list, rope) => list.map((cut, i) => [cut, [rope, i] as const])));
  for (const list of cuts) for (const cut of list) {
    if (cut.over !== undefined) continue;
    const open = [cut];
    cut.over = true;
    while (open.length > 0) {
      const now = open.pop()!;
      const [rope, i] = place.get(now)!;
      const next = [[now.mate as typeof cut, !now.over], [cuts[rope][i - 1], !now.over], [cuts[rope][i + 1], !now.over]] as const;
      for (const [other, over] of next) if (other && other.over === undefined) {
        other.over = over;
        open.push(other);
      }
    }
  }
  return ways.flatMap((way, rope) => {
    const list = cuts[rope];
    const lengths = [0];
    for (let i = 1; i < way.length; i++) lengths.push(lengths[i - 1] + Math.hypot(way[i][0] - way[i - 1][0], way[i][1] - way[i - 1][1]));
    const spot = (at: number) => between(way[Math.floor(at)], way[Math.min(way.length - 1, Math.floor(at) + 1)], at % 1);
    return (list.length > 0 ? list : [{ at: 1, over: false }]).map((cut, i, all): Piece => {
      const from = i ? (all[i - 1].at + cut.at) / 2 : 0;
      const to = i < all.length - 1 ? (cut.at + all[i + 1].at) / 2 : way.length - 1;
      const dots = [spot(from), ...way.slice(Math.floor(from) + 1, Math.ceil(to)), spot(to)];
      return { rope, over: cut.over === true, dots, start: mix(lengths[Math.floor(from)], lengths[Math.min(way.length - 1, Math.floor(from) + 1)], from % 1) };
    });
  });
}

/** Many points along a smooth line */
const soft = (points: readonly Dot[]): Dot[] => sampleLimb(points, [0], 7).map(([x, y]) => [x, y]);

/** A laid rope: rim, colour, and strands that lean across it */
function drawRope(pen: Pen, color: string, strand: string, dots: readonly Dot[], start = 0, round = false) {
  const { ctx, look, pixel } = pen;
  const rim = Math.max(0.05, 2.6 / pixel);
  const trace = () => {
    ctx.beginPath();
    for (const dot of dots) ctx.lineTo(...dot);
  };
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = round ? 'round' : 'butt';
  trace();
  ctx.strokeStyle = deep(look, color, 0.8);
  ctx.lineWidth = ROPE + rim;
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = ROPE;
  ctx.stroke();
  // Strands
  const step = Math.max(0.105, 6 / pixel);
  ctx.strokeStyle = strand;
  ctx.lineCap = 'butt';
  ctx.lineWidth = step * 0.36;
  ctx.beginPath();
  let run = start;
  let next = Math.ceil(start / step) * step;
  for (let i = 1; i < dots.length; i++) {
    const [a, b] = [dots[i - 1], dots[i]];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (long === 0) continue;
    const [ux, uy] = [(b[0] - a[0]) / long, (b[1] - a[1]) / long];
    for (; next < run + long; next += step) {
      const [x, y] = between(a, b, (next - run) / long);
      const [h, d] = [ROPE * 0.5, ROPE * 0.34];
      ctx.moveTo(x - ux * d + uy * h, y - uy * d - ux * h);
      ctx.quadraticCurveTo(x, y, x + ux * d - uy * h, y + uy * d + ux * h);
    }
    run += long;
  }
  ctx.stroke();
  ctx.restore();
}

// ── Teams. They stand on the left of the knot and pull to the left. ─────────

/** The rope is at a height of 0.6 for one that is one unit tall */
const PULLS: readonly Pose[] = [
  { hip: [-0.16, -0.36], neck: [-0.36, -0.63], hands: [[0.1, -0.6], [-0.06, -0.6]], feet: [[0.06, 0], [0.24, 0]], mood: 'puff', nod: -0.15 },
  { hip: [-0.12, -0.4], neck: [-0.27, -0.69], hands: [[0.14, -0.6], [-0.02, -0.6]], feet: [[-0.2, 0], [0.22, 0]], mood: 'open', nod: -0.3 },
  { hip: [-0.2, -0.3], neck: [-0.42, -0.55], hands: [[0.02, -0.6], [-0.12, -0.6]], feet: [[0.14, 0], [0.26, 0]], mood: 'shut', nod: 0.1 },
  { hip: [-0.12, -0.38], neck: [-0.34, -0.62], hands: [[0.08, -0.6], [-0.08, -0.6]], feet: [[-0.02, 0], [0.3, -0.12]], mood: 'laugh', nod: -0.1 },
];
/** Has lost the ground under the feet but not the rope */
const FALLEN: Pose = { hip: [-0.18, -0.09], neck: [-0.34, -0.38], hands: [[0.02, -0.6], [-0.12, -0.6]], feet: [[0.2, -0.16], [0.26, 0]], mood: 'open', nod: -0.4 };

interface Team {
  look: Look;
  colors: readonly string[];
  /** Colour of the team */
  main: string;
  second: string;
  field: string;
  wear: (k: number, change?: Partial<Wear>) => Wear;
  roll: (k: number) => number;
}
interface Kind {
  /** Space for one member */
  gap: number;
  /** Height of a member, which sets the feet below the rope */
  size: number;
  /** Members for a team size of 4 */
  share: number;
  draw: (pen: Pen, team: Team, k: number, last: boolean) => void;
}

const poseOf = (team: Team, k: number) => (team.roll(k) > 0.88 && k > 0 ? FALLEN : PULLS[wrap(k + Math.floor(team.roll(0) * 4), 4)]);
const people = (change: (team: Team, k: number) => Partial<Wear>, extra?: (team: Team, k: number) => Extras): Omit<Kind, 'draw'> & Pick<Kind, 'draw'> => ({
  gap: 0.5,
  size: 1,
  share: 1,
  draw: (pen, team, k) => drawPerson(pen, team.wear(k, change(team, k)), poseOf(team, k), extra?.(team, k)),
});
const beasts = (kind: Beast, size: number, gap: number, share: number, tones: (look: Look) => readonly [string, string], extra?: (team: Team, k: number) => Partial<Wear>): Kind => ({
  gap,
  size,
  share,
  draw: (pen, team, k) => {
    const [fur, muzzle] = tones(team.look);
    const pose = poseOf(team, k);
    const wear = team.wear(k, { skin: fur, top: team.main, trim: team.second, low: fur, shoe: deep(team.look, fur, 0.4), legs: 'bare', sleeve: 0, build: kind === 'bear' ? 1.5 : 1.15, cloth: 1, child: true, ...extra?.(team, k) });
    drawPerson(pen, wear, pose, {
      back: (p) => {
        if (kind === 'mouse') p.curve(deep(team.look, fur, 0.2), 0.03, [[0, 0.3], [-0.2, 0.34], [-0.3, 0.2], [-0.46, 0.26]]);
        if (kind === 'cat') p.limb(fur, [[-0.02, 0.32], [-0.24, 0.3], [-0.34, 0.1], [-0.28, -0.04]], [0.04, 0.04, 0.036, 0.03]);
      },
      skull: (p) => p.at(0, 0, kind === 'bear' ? 1.3 : 1.2, (head) => beastHead(head, kind, fur, muzzle, 1, pose.mood), 0, false, 0.13),
    });
  },
});

const cloak = (color: string, trim: string) => (pen: Pen) => {
  pen.blob(color, [[-0.02, -0.03], [0.1, 0.02], [0.13, 0.18], [0, 0.26], [-0.13, 0.18], [-0.1, 0.02]]);
  for (const x of [-0.08, 0, 0.08]) pen.line(trim, 0.014, [x, 0.22], [x * 1.1, 0.29]);
};

const ELEPHANTS: Kind = {
  gap: 1.5,
  size: 1.25,
  share: 0.4,
  draw: (pen, { look, main, second }, k) => {
    const hide = lerpColor(lerpColor(look.ink, look.pale, look.night ? 0.62 : 0.55), near(look, 215, 0.5), look.single ? 0 : 0.35);
    pen.at(0, 0, k ? 0.98 : 1.16, (p) => p.at(-0.42, 0, 1, (e) => {
      // It leans back on its hind legs
      drawElephant(e, hide, main, second, [[0.62, -0.72], [0.86, -0.64], [1.08, -0.62], [1.3, -0.58]]);
      e.limb(hide, [[1.22, -0.6], [1.36, -0.5], [1.26, -0.42]], [0.05, 0.05, 0.03]);
    }, -0.1), 0, false, 0.026);
  },
};
const MICE = beasts('mouse', 0.62, 0.36, 1.5, (look) => [lerpColor(look.ink, look.pale, 0.6), look.pale]);
const BEARS = beasts('bear', 1.22, 0.86, 0.55, (look) => [lerpColor(near(look, 26, 0.42), look.ink, look.night ? 0 : 0.1), lerpColor(near(look, 36, 0.8), look.pale, 0.3)]);
const CATS = beasts('cat', 0.86, 0.5, 1, (look) => [lerpColor(near(look, 30, 0.62), look.pale, 0.15), look.pale]);
const PENGUINS: Kind = {
  gap: 0.46,
  size: 0.84,
  share: 1.1,
  draw: (pen, { look, main, roll }, k) => {
    const coat = lerpColor(look.ink, look.pale, look.night ? 0.3 : 0.1);
    pen.at(-0.1, 0, 0.9, (p) => {
      drawPenguin(p, coat, look.pale, near(look, 36, 0.62), true);
      p.limb(main, [[-0.17, -0.66], [0.04, -0.6], [0.24, -0.66]], [0.05, 0.05, 0.05]);
      p.limb(main, [[-0.16, -0.64], [-0.34, -0.56], [-0.42, -0.4]], [0.04, 0.045, 0.04]);
    }, -0.32 - roll(k) * 0.12);
  },
};
const BAKERS = people(({ look, main }) => ({ hat: 'baker', hatColor: look.pale, top: look.pale, cloth: 0, trim: main, low: lerpColor(look.pale, main, 0.5), legs: 'trousers', sleeve: 0.45 }), ({ main }) => ({
  chest: (p) => {
    p.box(main, -0.01, 0.07, 0.1, 0.42, 0.03);
    p.line(main, 0.02, [0.02, 0.08], [-0.04, 0]);
  },
}));
const SAILORS = people(({ look }) => ({ hat: 'sailor', hatColor: look.pale, top: look.pale, cloth: 1, trim: near(look, 215, 0.32), low: near(look, 215, 0.3), legs: 'trousers' }));
const FIREMEN = people(({ look }) => ({ hat: 'helmet', hatColor: near(look, 46, 0.72), top: lerpColor(near(look, 4, 0.4), look.ink, 0.1), cloth: 3, trim: near(look, 50, 0.84), low: lerpColor(near(look, 4, 0.4), look.ink, 0.35), legs: 'trousers' }));
const CHILDREN: Kind = { ...people(({ main, colors }, k) => ({ child: true, hat: k % 2 ? 'bow' : 'cap', hatColor: colors[wrap(k, colors.length)], top: main, legs: k % 2 ? 'skirt' : 'shorts' })), size: 0.76, gap: 0.42, share: 1.2 };
const STRONG = people(({ look, main }, k) => ({ top: main, low: main, cloth: 1, trim: look.pale, legs: 'shorts', sleeve: 0, build: 1.55, style: k % 2 ? 6 : 0, hat: 'none' }));
const WEDDING = people(({ look }, k) => (k % 2
  ? { hat: 'top', hatColor: lerpColor(look.ink, look.pale, 0.12), top: lerpColor(look.ink, look.pale, 0.12), low: lerpColor(look.ink, look.pale, 0.3), cloth: 0, legs: 'trousers' }
  : { hat: 'veil', hatColor: look.pale, top: look.pale, low: look.pale, trim: near(look, 350, 0.6), cloth: 0, legs: 'skirt' }));
/** She needs one hand, the other one has the bag */
const GRANDMOTHER: Kind = {
  gap: 1,
  size: 1,
  share: 0,
  draw: (pen, team) => {
    const { look, main, second } = team;
    const wear = team.wear(0, { top: main, low: lerpColor(main, look.ink, 0.45), trim: second, hair: lerpColor(look.pale, look.ink, 0.2), style: 2, hat: 'none', legs: 'skirt', cloth: 2, build: 1.2, specs: look.ink, sleeve: 0.95 });
    drawPerson(pen, wear, { hip: [-0.1, -0.43], neck: [-0.1, -0.74], hands: [[-0.26, -0.38], [0.14, -0.6]], feet: [[-0.16, 0], [0, 0]], mood: 'smile' }, {
      chest: cloak(second, look.pale),
      held: [(p) => {
        p.stroke(look.ink, 0.018, (c) => c.arc(0, 0.06, 0.06, Math.PI, TAU));
        p.box(deep(look, second, 0.3), -0.1, 0.05, 0.2, 0.15, 0.04);
        p.disc(look.pale, 0, 0.08, 0.018);
      }, null],
    });
  },
};
const PAIRS: readonly (readonly [Kind, Kind])[] = [[ELEPHANTS, MICE], [BAKERS, SAILORS], [GRANDMOTHER, STRONG], [CHILDREN, BEARS], [PENGUINS, WEDDING], [FIREMEN, CATS]];

/** Everything at the end of one rope, which runs from the knot at `from` along `lean` */
function drawTeam(pen: Pen, team: Team, kind: Kind, size: number, from: Dot, lean: number, color: string, strand: string) {
  const { look, field } = team;
  const count = kind.share ? Math.max(1, Math.round(size * kind.share)) : 1;
  const start = kind.size > 1.2 ? 1.05 : 0.86;
  const long = start + (count - 1) * kind.gap + 0.55;
  const on = (d: number): Dot => [from[0] - Math.cos(lean) * d, from[1] + Math.sin(lean) * d];
  const foot = 0.6 * kind.size;
  const dirt = lerpColor(field, look.ink, 0.22);
  for (let k = 0; k < count; k++) {
    const [x, y] = on(start + k * kind.gap);
    pen.disc(withAlpha(look.ink, 0.2), x - 0.02, y + foot + 0.02, 0.34 * Math.max(0.7, kind.size), 0.055);
    // The heels plough the grass
    for (const [dx, dy, w] of [[0.36, 0.0, 0.2], [0.2, 0.05, 0.24]]) pen.limb(dirt, [[x + dx * kind.size, y + foot + dy], [x + (dx + w) * kind.size, y + foot + dy + 0.01]], [0.012, 0.03], 0);
  }
  // Those far from the knot stand behind
  const slant = Math.atan2(from[1], -from[0]);
  const end = on(long);
  const curl = team.roll(20) * 0.2;
  const tail: Dot[] = [on(long - 0.3), end, [end[0] - 0.2, end[1] + foot * 0.4], [end[0] - 0.3, end[1] + foot * 0.86], [end[0] - 0.56 - curl, end[1] + foot], [end[0] - 0.84 - curl, end[1] + foot * 0.94]];
  drawRope(pen, color, strand, [...soft([from, [from[0] - Math.cos(slant) * 0.2, from[1] + Math.sin(slant) * 0.2], on(0.62), on(0.8)]), ...(kind.share ? soft(tail) : [on(start - 0.1)])], 0, true);
  for (let k = count - 1; k >= 0; k--) {
    const [x, y] = on(start + k * kind.gap);
    pen.at(x, y + foot, kind.size, (p) => kind.draw(p, team, k, k === count - 1), 0, false, 0.03);
  }
}

/** Digs its paws in and has a rope end in its teeth. The rope ends at the origin, the dog is on the right. */
function tugDog(pen: Pen, look: Look, fur: string, collar: string) {
  const dark = deep(look, fur, 0.35);
  pen.limb(fur, [[0.86, -0.5], [1.0, -0.72], [0.94, -0.86]], [0.045, 0.04, 0.025]);
  pen.limb(dark, [[0.78, -0.36], [0.84, -0.16], [0.7, 0]], [0.09, 0.055, 0.045]);
  pen.limb(dark, [[0.3, -0.24], [0.16, -0.08], [0.06, 0.02]], [0.07, 0.05, 0.045]);
  pen.blob(fur, [[0.2, -0.32], [0.44, -0.44], [0.8, -0.56], [0.94, -0.44], [0.86, -0.26], [0.56, -0.18], [0.26, -0.12]]);
  pen.disc(dark, 0.7, -0.44, 0.1, 0.07, -0.2);
  pen.limb(fur, [[0.86, -0.36], [0.94, -0.16], [0.82, 0.02]], [0.1, 0.06, 0.05]);
  pen.limb(fur, [[0.34, -0.2], [0.22, -0.02], [0.1, 0.06]], [0.08, 0.055, 0.05]);
  pen.limb(collar, [[0.24, -0.38], [0.3, -0.18]], [0.04, 0.04]);
  pen.blob(fur, [[0.26, -0.42], [0.14, -0.48], [0.02, -0.38], [-0.06, -0.26], [-0.02, -0.18], [0.12, -0.16], [0.26, -0.2]]);
  pen.ball(look.ink, -0.06, -0.27, 0.035, 0.03, 0, 0);
  pen.arc(look.ink, 0.022, 0.09, -0.32, 0.035, Math.PI, TAU);
  pen.limb(dark, [[0.2, -0.44], [0.34, -0.38], [0.4, -0.24]], [0.045, 0.07, 0.04]);
}

// ── The people behind the fence ─────────

function spectator(pen: Pen, wear: Wear, look: Look, prop: number, tone: string) {
  const up = prop < 0.6;
  const pose: Pose = {
    hip: [0, -0.45],
    neck: [0, -0.77],
    hands: prop < 0.3 ? [[-0.22, -1.08], [0.22, -1.06]] : up ? [[-0.12, -0.5], [0.22, -1.06]] : [[-0.1, -0.62], [0.1, -0.62]],
    feet: [[-0.06, 0], [0.06, 0]],
    face: 0,
    mood: prop < 0.3 ? 'laugh' : prop < 0.45 ? 'open' : 'smile',
  };
  drawPerson(pen, wear, pose, {
    held: [null, up ? (p) => {
      if (prop < 0.3) return;
      p.line(look.ink, 0.02, [0, 0.06], [0.03, -0.34]);
      p.poly(tone, [[0.03, -0.34], [0.32, -0.26], [0.02, -0.16]]);
    } : prop > 0.82 ? (p) => {
      // Popcorn
      p.poly(look.pale, [[-0.16, -0.12], [0.02, -0.12], [-0.02, 0.08], [-0.12, 0.08]]);
      p.line(tone, 0.025, [-0.1, -0.1], [-0.09, 0.06]);
      p.line(tone, 0.025, [-0.04, -0.1], [-0.05, 0.06]);
      for (const [x, y] of [[-0.13, -0.14], [-0.07, -0.17], [-0.01, -0.14]]) p.ball(look.pale, x, y, 0.04, undefined, 0, 0.014);
    } : null],
  });
}

// scheme-mode: semantic — bg tints the field, foregrounds for ropes, teams and pennants
export const tugOfWarKnots: PatternGenerator = {
  name: 'tug-of-war-knots',
  displayName: 'Tug of War Knots',
  description:
    'Ropes from eight teams meet in one enormous knot: elephants pull against mice, bakers against sailors, a grandmother holds a rope alone, the referee is stuck in the middle and a dog helps everybody.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const teamSize = getParam(options, paramDefs, 'teamSize');
    const turns = getParam(options, paramDefs, 'knot');
    const crowd = getParam(options, paramDefs, 'crowd');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.158, 30);
    const [slideX, slideY, firstPair, firstTone] = rolls(forkRand(rand), 4);
    const tied = new Map<Tie, Piece[]>();
    const cellAt = forkPlaces(rand);
    const teamAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.03);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const wide = 2 * (KNOT + 1.6 + teamSize * 0.5);
    const down = 6.3;
    const [offX, offY] = [(slideX - 0.5) * 3, 0.1 + (slideY - 0.5) * 0.7];
    const colors = single ? [look.brights[0], look.brights[1], look.brights[2]] : look.brights;
    const ropes = single ? [0.94, 0.42, 0.72, 0.2].map((by) => lerpColor(ink, pale, by)) : colors.map((color) => lerpColor(color, toned(look, color, night ? 0.66 : 0.5), night ? 0.7 : 0.3));
    const green = single ? lerpColor(bg, colors[0], 0.16) : lerpColor(bg, near(look, 125, night ? 0.34 : 0.62), night ? 0.5 : 0.56);
    const [grassA, grassB] = [green, lerpColor(green, night ? pale : ink, 0.055)];

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down); row++) {
      const [top, bottom] = [offY + (row - 0.5) * down, offY + (row + 0.5) * down];
      const middle = offY + row * down + 0.36;
      const shift = offX + wrap(row, 2) * wide * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / wide - 0.5), Math.ceil((halfX - shift) / wide + 0.5)];
      if (bottom < -halfY || top > halfY) continue;
      // The lawn is mown towards every knot
      for (let col = from; col <= to; col++) {
        const x = shift + col * wide;
        pen.clip((c) => c.rect(x - wide / 2, top, wide + 0.02, down + 0.02), () => {
          pen.flat(grassA, x - wide / 2, top, wide + 0.02, down + 0.02);
          for (let i = 0; i < 12; i++) pen.facet(grassB, [x, middle], polar(wide, (i / 12) * TAU, x, middle), polar(wide, ((i + 0.5) / 12) * TAU, x, middle));
          pen.stroke(lerpColor(green, pale, night ? 0.25 : 0.7), 0.05, (c) => c.ellipse(x, middle, KNOT + 0.4, KNOT + 0.34, 0, 0, TAU));
        });
        const tufts = crowdAt(row, col, 900);
        for (let i = 0; i < 16; i++) {
          const [tx, ty, kind] = rolls(tufts, 3);
          const [gx, gy] = [x + (tx - 0.5) * wide, mix(top + 1.1, bottom - 0.1, ty)];
          if (kind < 0.6) for (const dx of [-0.04, 0, 0.04]) pen.line(lerpColor(green, ink, 0.3), 0.018, [gx + dx * 0.5, gy], [gx + dx * 1.6, gy - 0.09]);
          else for (let a = 0; a < 5; a++) pen.disc(kind < 0.8 ? pale : lerpColor(colors[wrap(i, colors.length)], pale, 0.3), ...polar(0.035, a * 1.257, gx, gy), 0.024);
        }
      }

      // The crowd behind its fence
      const rail = top + 0.92;
      const behind = lerpColor(green, ink, night ? 0.35 : 0.2);
      pen.flat(behind, -halfX - 0.1, top - 0.02, halfX * 2 + 0.2, 0.96);
      const step = 0.42;
      for (let i = Math.floor((-halfX - shift) / step) - 1; i * step + shift < halfX + 0.4; i++) {
        const own = crowdAt(row, i, 1);
        const [there, dx, prop, tall, hatRoll, tone] = rolls(own, 6);
        const wear = wearOf(look, own, behind, colors);
        if (there > crowd) continue;
        wear.hat = hatRoll < 0.2 ? 'straw' : hatRoll < 0.34 ? 'cap' : hatRoll < 0.44 ? 'beret' : hatRoll < 0.52 ? 'top' : 'none';
        wear.legs = 'trousers';
        pen.at(shift + (i + dx * 0.4) * step, rail + 0.42 - tall * 0.12, 0.88, (p) => spectator(p, wear, look, prop, colors[Math.floor(tone * colors.length)]));
      }
      const wood = lerpColor(near(look, 32, 0.6), pale, single ? 0.5 : 0.2);
      pen.box(wood, -halfX - 0.2, rail - 0.04, halfX * 2 + 0.4, 0.09, 0, 0.025);
      pen.flat(lerpColor(green, ink, 0.12), -halfX - 0.1, rail + 0.05, halfX * 2 + 0.2, 0.05);
      for (let i = Math.floor((-halfX - shift) / 0.34) - 1; i * 0.34 + shift < halfX + 0.3; i++) {
        const x = shift + i * 0.34;
        const tone = colors[wrap(i, colors.length)];
        pen.poly(i % 2 ? pale : tone, [[x + 0.03, rail + 0.06], [x + 0.31, rail + 0.06], [x + 0.17, rail + 0.32]], 0.022);
      }

      for (let col = from; col <= to; col++) {
        const x = shift + col * wide;
        if (x < -halfX - wide / 2 || x > halfX + wide / 2) continue;
        const own = rolls(cellAt(row, col), 8);
        const serial = col * 3 + row * 5;
        pen.at(x, middle, 1, (spot) => {
          const tie = pick(TIES[Math.round(turns) - 1], own[1]);
          const pieces = tied.get(tie) ?? tieKnot(tie);
          tied.set(tie, pieces);
          const tones = [0, 1, 2, 3].map((k) => ropes[wrap(k + Math.floor(firstTone * 7) + col, ropes.length)]);
          const strands = tones.map((tone) => (contrastRatio(tone, pale) > 2.2 ? lerpColor(tone, pale, 0.42) : deep(look, tone, 0.32)));
          const pairs = [0, 1, 2, 3].map((k) => PAIRS[wrap(k + serial + Math.floor(firstPair * 6), PAIRS.length)]);
          // The elephants need the space in front
          if (pairs[0] === PAIRS[0] || pairs[1] === PAIRS[0]) pairs.reverse();
          // Those at the back first
          for (let k = 0; k < 4; k++) for (const side of [-1, 1]) {
            const pair = pairs[k];
            const swapped = own[3 + k] < 0.5 ? 1 : 0;
            const kind = pair[side < 0 ? swapped : 1 - swapped];
            // Follow the rope to find its colour
            const rope = side < 0 ? k : tie.to.indexOf(k);
            const start = rolls(teamAt(row, col, k, side), 21);
            const main = colors[wrap(k * 2 + (side > 0 ? 1 : 0) + serial, colors.length)];
            const team: Team = {
              look,
              colors,
              main,
              second: distinct(main, [colors[wrap(k + serial + 2, colors.length)], pale, ink], 90),
              field: green,
              roll: (i) => start[i],
              wear: (i, change = {}) => {
                const wear = wearOf(look, teamAt(row, col, k, side, i), green, colors);
                return { ...wear, ...change, child: change.child ?? false };
              },
            };
            const [px, py] = polar(KNOT - 0.02, PORTS[k]);
            const lean = [-0.13, -0.05, 0.06, 0.17][k];
            spot.at(0, 0, 1, (p) => drawTeam(p, team, kind, teamSize, [-px, py], lean, tones[rope], strands[rope]), 0, side > 0);
          }
          // The dog helps at the loose end
          const flip = own[7] < 0.5;
          spot.at(0, 0, 1, (p) => {
            drawRope(p, tones[1], strands[1], soft([[0.1, 1.2], [0.24, 1.6], [0.5, 1.9], [0.76, 2.1]]), 0, true);
            p.disc(withAlpha(ink, 0.2), 1.34, 2.4, 0.5, 0.06);
            p.at(0.78, 2.38, 0.95, (d) => tugDog(d, look, lerpColor(near(look, 34, 0.7), pale, 0.35), colors[0]), 0, false, 0.032);
          }, 0, flip);
          spot.disc(withAlpha(ink, 0.18), 0.05, 0.12, KNOT - 0.02, KNOT - 0.06);
          // The referee has gone under
          const judge = wearOf(look, teamAt(row, col, 99), green, colors);
          Object.assign(judge, { top: pale, trim: lerpColor(ink, pale, 0.1), cloth: 1, hat: 'cap', hatColor: lerpColor(ink, pale, 0.12), sleeve: 0.45, style: 0 });
          spot.disc(lerpColor(green, ink, 0.45), 0, 0, 0.8);
          const stuck: Pose = { hip: [0, 0.5], neck: [0, 0.12], hands: [[-0.24, -0.28], [0.26, -0.3]], feet: [[-0.1, 0.9], [0.1, 0.9]], face: 0, mood: 'open' };
          const coil = (y: number, front: boolean) => Array.from({ length: 15 }, (_, i): Dot => polar(1, (front ? 0 : Math.PI) + (i / 14) * Math.PI)).map(([a, b]): Dot => [a * 0.36, y + b * 0.13]);
          const coils = [0.98, 0.84, 0.7];
          drawRope(spot, tones[3], strands[3], coil(coils[2], false));
          spot.clip((c) => c.rect(-1, -2, 2, 2.92), () => spot.at(0, 0.02, 1.8, (p) => drawPerson(p, judge, stuck)));
          coils.forEach((y, i) => drawRope(spot, tones[i ? 3 : 0], strands[i ? 3 : 0], coil(y, true), 0, true));
          for (const over of [false, true]) for (const piece of pieces) if (piece.over === over) drawRope(spot, tones[piece.rope], strands[piece.rope], piece.dots, piece.start);
          // His arms come out on top
          spot.at(0, 0.02, 1.8, (p) => {
            for (const s of [-1, 1]) {
              const [shoulder, hand]: Dot[] = [[s * 0.075, 0.17], [s * 0.25, -0.29]];
              const joint = elbow(shoulder, hand, 0.2, 0.2, -s);
              p.limb(judge.skin, [shoulder, joint, hand], [0.036, 0.03, 0.024]);
              p.limb(pale, [shoulder, between(shoulder, joint, 0.8)], [0.046, 0.042]);
              p.ball(judge.skin, ...hand, 0.034);
            }
            p.line(ink, 0.02, [0.24, -0.24], [0.3, -0.52]);
            p.poly(near(look, 46, 0.76), [[0.3, -0.52], [0.54, -0.46], [0.27, -0.36]]);
          });
        });
      }
    }
    ctx.restore();
  },
};
