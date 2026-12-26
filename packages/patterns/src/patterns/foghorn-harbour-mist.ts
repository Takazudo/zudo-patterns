import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fogWidth', label: 'Fog Width', min: 0.5, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ships', label: 'Ships', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'harbourLife', label: 'Harbour Life', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top' | 'crown' | 'paper';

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
  /** An animal in clothes: its head takes the place of the face */
  animal?: Animal;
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
  /** Nothing below the hip, for people with a tail or behind a table */
  legless?: boolean;
}

/** Hair and hats behind, face, hair and hats in front. The head has a radius of one. */
function drawHead(pen: Pen, { skin, hair, style, hat, hatColor, animal }: Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor' | 'animal'>, face: number, mood: Mood = 'smile') {
  if (animal) {
    animalHead(pen, animal, face, mood);
    if (hat !== 'none') pen.at(0, -0.12, 0.9, (p) => drawHat(p, hat, hatColor, true));
    return;
  }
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
  } else if (hat === 'crown') {
    pen.poly(color, [[-0.86, -0.5], [-1, -1.5], [-0.5, -1.04], [0, -1.66], [0.5, -1.04], [1, -1.5], [0.86, -0.5]]);
    for (const x of [-1, 0, 1]) pen.disc(light(look, color, 0.6), x, x ? -1.5 : -1.66, 0.14);
  } else if (hat === 'paper') {
    pen.poly(color, [[-1.4, -0.5], [0, -1.8], [1.4, -0.5]]);
    pen.facet(deep(look, color, 0.14), [0, -1.8], [1.4, -0.5], [0.2, -0.5]);
    pen.poly(light(look, color, 0.5), [[-1.4, -0.42], [-1.15, -0.8], [1.15, -0.8], [1.4, -0.42]]);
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
  if (!extra.legless) {
    leg(0);
    leg(1);
  }
  if (wear.legs === 'skirt' && !extra.legless) {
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
  const size = wear.child ? 0.15 : 0.112;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Half of the picture, in drawing units */
  halfX: number;
  halfY: number;
  /** Line colour with a little of the palette */
  line: string;
  /** Strong colours at one brightness, for clothes and things */
  paints: string[];
}

/** Moves the origin to the middle of the picture and scales to drawing units. The pattern calls `ctx.restore()`. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): Stage {
  const { width, height } = options;
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
  return {
    pen: new Pen(ctx, look, unit, rim),
    look,
    halfX: width / 2 / unit,
    halfY: height / 2 / unit,
    line: lerpColor(look.ink, colors[0], 0.06),
    paints: colors.map((color) => toned(look, color, look.night ? 0.6 : 0.52)),
  };
}

// ── Poses for people ─────────

const STANCES = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.2, -1.04]], feet: [[-0.07, 0], [0.07, 0]], arms: [1, 1], face: 0, mood: 'laugh' },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -1.02], [0.2, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  shrug: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.26, -0.68], [0.26, -0.68]], feet: [[-0.07, 0], [0.07, 0]], arms: [-1, 1], face: 0, mood: 'open' },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.3, -0.88]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  look: { hip: [-0.02, -0.46], neck: [0.03, -0.77], hands: [[0.12, -0.56], [0.17, -0.55]], feet: [[-0.08, 0], [0.06, 0]] },
  walk: { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[0.14, -0.5], [-0.12, -0.5]], feet: [[-0.17, -0.02], [0.14, 0]] },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  carry: { hip: [0, -0.45], neck: [-0.02, -0.77], hands: [[0.24, -0.62], [0.27, -0.58]], feet: [[-0.15, -0.01], [0.13, 0]] },
  lift: { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.13, -1.08], [0.13, -1.08]], feet: [[-0.1, 0], [0.1, 0]], face: 0 },
  push: { hip: [-0.08, -0.42], neck: [0.12, -0.68], hands: [[0.38, -0.62], [0.4, -0.54]], feet: [[-0.36, 0], [-0.02, 0]], mood: 'puff' },
  pull: { hip: [-0.14, -0.4], neck: [-0.22, -0.7], hands: [[0.08, -0.58], [0.1, -0.54]], feet: [[0.02, 0], [0.14, 0]], mood: 'puff' },
  reach: { hip: [0, -0.46], neck: [0.04, -0.77], hands: [[0.2, -1.03], [0.28, -0.96]], feet: [[-0.1, 0], [0.08, 0]] },
  bend: { hip: [-0.1, -0.43], neck: [0.14, -0.6], hands: [[0.24, -0.34], [0.32, -0.36]], feet: [[-0.12, 0], [0.04, 0]] },
  kneel: { hip: [-0.06, -0.24], neck: [0.02, -0.55], hands: [[0.24, -0.36], [0.27, -0.32]], feet: [[-0.26, 0], [0.08, 0]] },
  crawl: { hip: [-0.2, -0.26], neck: [0.12, -0.33], hands: [[0.16, -0.02], [0.28, -0.02]], feet: [[-0.42, -0.01], [-0.36, -0.01]], arms: [1, 1], nod: -1.1 },
  /** On a seat at the height of 0.26 */
  sit: { hip: [-0.06, -0.28], neck: [-0.04, -0.6], hands: [[0.14, -0.34], [0.17, -0.32]], feet: [[0.17, 0], [0.22, 0]] },
  sitFront: { hip: [0, -0.28], neck: [0, -0.6], hands: [[-0.12, -0.32], [0.12, -0.32]], feet: [[-0.1, 0], [0.1, 0]], face: 0 },
  floor: { hip: [-0.1, -0.07], neck: [-0.12, -0.39], hands: [[0.1, -0.2], [0.14, -0.18]], feet: [[0.26, 0], [0.32, 0]] },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.16, -1.0], [0.18, -0.8]], feet: [[0.12, -0.14], [0.06, 0]] },
  dance: { hip: [0.02, -0.46], neck: [-0.03, -0.77], hands: [[-0.28, -0.9], [0.26, -0.96]], feet: [[-0.02, 0], [0.28, -0.14]], arms: [1, -1], legs: [1, -1], face: 0, mood: 'laugh' },
} satisfies Record<string, Pose>;

/** Puts a person on the ground at a place, `size` units tall */
const actor = (pen: Pen, wear: Wear, pose: Pose, x: number, y: number, size: number, mirror = false, extra?: Extras, turn = 0) => pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), turn, mirror, 0.05);

/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

// ── Animal heads, seen from the front. The head has a radius of one. ─────────

type AnimalKind = 'cat' | 'dog' | 'bear' | 'rabbit' | 'fox' | 'pig' | 'mouse' | 'lion' | 'tiger' | 'frog' | 'owl' | 'sheep' | 'duck' | 'goat' | 'raccoon' | 'elephant' | 'poodle' | 'hedgehog' | 'cow' | 'penguin';

interface Animal {
  kind: AnimalKind;
  coat: string;
  /** Ears, stripes, manes, masks, beaks */
  mark: string;
  /** Muzzle and cheeks */
  belly: string;
}

function animalEyes(pen: Pen, color: string, x: number, y: number, gap: number, mood: Mood, size = 1) {
  for (const s of [-1, 1]) {
    if (mood === 'shut' || mood === 'laugh') pen.arc(color, 0.11, x + s * gap, y + 0.07, 0.16 * size, Math.PI + 0.1, TAU - 0.1);
    else if (mood === 'sleep') pen.arc(color, 0.11, x + s * gap, y - 0.06, 0.16 * size, 0.1, Math.PI - 0.1);
    else pen.disc(color, x + s * gap, y, 0.115 * size, 0.155 * size);
  }
}

function animalHead(pen: Pen, { kind, coat, mark, belly }: Animal, face: number, mood: Mood = 'smile') {
  const { look } = pen;
  const x = face * 0.2;
  const dark = (on: string) => distinct(on, [look.ink, look.pale], 90);
  const pink = lerpColor(near(look, 350, 0.66), belly, 0.25);
  const pair = (draw: (side: number) => void) => [-1, 1].forEach(draw);
  const mouth = (y: number, wide: number, on: string) => {
    const color = dark(on);
    if (mood === 'laugh' || mood === 'open') {
      pen.form(color, (c) => {
        c.moveTo(x - wide, y);
        c.quadraticCurveTo(x, y + 0.1, x + wide, y);
        c.quadraticCurveTo(x, y + wide * 2.4, x - wide, y);
      }, 0);
      pen.disc(pink, x, y + wide * 0.86, wide * 0.4, wide * 0.24);
    } else pair((s) => pen.arc(color, 0.075, x + s * wide * 0.5, y, wide * 0.5, 0.15, Math.PI - 0.15));
  };
  const snout = (y: number, rx: number, ry: number, nose = dark(belly), gap = 0.36) => {
    pen.disc(belly, x, y, rx, ry);
    pen.disc(nose, x, y - ry * 0.42, 0.17, 0.12);
    mouth(y + ry * 0.12, 0.24, belly);
    animalEyes(pen, dark(coat), x, -0.1, gap, mood);
  };
  const pointed = (wide: number, high: number, inner: string) => pair((s) => {
    pen.poly(coat, [[s * 0.95, -0.2], [s * wide, -high], [s * 0.16, -0.78]]);
    pen.facet(inner, [s * 0.8, -0.5], [s * (wide - 0.06), -high + 0.3], [s * 0.4, -0.78]);
  });
  const round = (r: number, far: number, inner: string) => pair((s) => {
    pen.ball(coat, s * far, -0.7, r);
    pen.disc(inner, s * far, -0.68, r * 0.56);
  });
  if (kind === 'cat' || kind === 'tiger') {
    if (kind === 'cat') pointed(0.86, 1.4, pink);
    else round(0.36, 0.72, belly);
    pen.ball(coat, 0, 0, 1.06, 0.92);
    for (const k of [-1, 0, 1]) pen.poly(mark, [[k * 0.26 - 0.09, -0.86], [k * 0.26 + 0.09, -0.86], [k * 0.2, -0.46]], 0);
    pair((s) => [0.02, 0.32].forEach((y) => pen.facet(mark, [s * 1.03, y - 0.1], [s * 1, y + 0.1], [s * 0.66, y + 0.02])));
    snout(0.36, 0.48, 0.34, pink);
  } else if (kind === 'dog') {
    pen.ball(coat, 0, 0, 0.98, 0.96);
    pen.disc(mark, 0.4, -0.18, 0.36, 0.42);
    snout(0.38, 0.52, 0.42);
    pair((s) => pen.blob(mark, [[s * 0.56, -0.84], [s * 1.06, -0.66], [s * 1.3, 0.1], [s * 1.06, 0.58], [s * 0.84, 0.1]]));
  } else if (kind === 'bear' || kind === 'mouse') {
    if (kind === 'bear') round(0.36, 0.72, belly);
    else round(0.62, 0.92, pink);
    pen.ball(coat, 0, 0, 1, 0.94);
    snout(0.34, 0.46, 0.38, kind === 'mouse' ? pink : undefined);
    if (kind === 'mouse') pair((s) => [0, 1].forEach((k) => pen.line(dark(coat), 0.04, [x + s * 0.5, 0.28 + k * 0.12], [x + s * 1.06, 0.16 + k * 0.26])));
  } else if (kind === 'rabbit') {
    pair((s) => pen.at(s * 0.4, -0.8, 1, (p) => {
      p.ball(coat, 0, -0.56, 0.27, 0.82);
      p.disc(pink, 0, -0.5, 0.13, 0.58);
    }, s * 0.16));
    pen.ball(coat, 0, 0, 0.94, 0.92);
    snout(0.34, 0.42, 0.32, pink);
    pen.flat(look.pale, x - 0.1, 0.5, 0.2, 0.18, 0.04);
  } else if (kind === 'fox') {
    pointed(0.92, 1.42, look.ink);
    pen.blob(coat, [[0, -0.86], [0.76, -0.62], [1.12, 0.06], [0.62, 0.56], [0, 0.96], [-0.62, 0.56], [-1.12, 0.06], [-0.76, -0.62]]);
    pair((s) => pen.blob(belly, [[s * 1.02, 0.1], [s * 0.6, 0.12], [x + s * 0.12, 0.5], [x, 0.9], [s * 0.58, 0.54]], 0));
    pen.disc(look.ink, x, 0.72, 0.17, 0.14);
    animalEyes(pen, dark(coat), x, -0.02, 0.38, mood);
  } else if (kind === 'pig') {
    pair((s) => pen.poly(mark, [[s * 0.9, -0.4], [s * 0.98, -1.12], [s * 0.3, -0.82]]));
    pen.ball(coat, 0, 0, 1.02, 0.94);
    pen.ball(mark, x, 0.24, 0.4, 0.29, 0, 0.06);
    pair((s) => pen.disc(dark(mark), x + s * 0.14, 0.24, 0.07, 0.11));
    mouth(0.6, 0.2, coat);
    animalEyes(pen, dark(coat), x, -0.18, 0.42, mood);
  } else if (kind === 'lion' || kind === 'hedgehog') {
    const n = kind === 'lion' ? 12 : 17;
    if (kind === 'lion') {
      for (let i = 0; i < n; i++) pen.ball(mark, ...polar(1.14, (i / n) * TAU), 0.42);
      pen.disc(mark, 0, 0, 1.2);
      round(0.3, 0.7, belly);
    } else pen.poly(mark, Array.from({ length: n * 2 }, (_, i) => polar(i % 2 ? 1.02 : 1.46, (i / n) * Math.PI, 0, -0.08)));
    pen.ball(coat, 0, 0.08, 0.9, 0.86);
    snout(0.4, 0.42, 0.34);
  } else if (kind === 'frog') {
    pair((s) => {
      pen.ball(coat, s * 0.52, -0.66, 0.4);
      if (mood === 'laugh' || mood === 'shut' || mood === 'sleep') pen.arc(dark(coat), 0.1, s * 0.52, -0.62, 0.2, mood === 'sleep' ? 0 : Math.PI, mood === 'sleep' ? Math.PI : TAU);
      else {
        pen.disc(belly, s * 0.52, -0.7, 0.27);
        pen.disc(dark(belly), s * 0.52 + x * 0.4, -0.7, 0.13, 0.17);
      }
    });
    pen.ball(coat, 0, 0.1, 1.14, 0.8);
    pen.disc(belly, 0, 0.62, 0.7, 0.24);
    pen.stroke(dark(coat), 0.09, (c) => {
      c.moveTo(-0.7, 0.14);
      c.quadraticCurveTo(0, 0.62, 0.7, 0.14);
    });
    if (mood === 'open' || mood === 'laugh') pen.disc(dark(coat), 0, 0.4, 0.3, 0.2);
  } else if (kind === 'owl' || kind === 'penguin') {
    if (kind === 'owl') pair((s) => pen.poly(mark, [[s * 0.92, -0.3], [s * 0.86, -1.2], [s * 0.2, -0.82]]));
    pen.ball(coat, 0, 0, 1, 0.96);
    pair((s) => pen.disc(belly, x + s * 0.4, 0.02, 0.45, 0.5));
    animalEyes(pen, dark(belly), x, 0, 0.36, mood, 1.25);
    pen.poly(near(look, 38, 0.66), [[x - 0.18, 0.18], [x + 0.18, 0.18], [x, 0.56]], 0.05);
  } else if (kind === 'sheep' || kind === 'goat' || kind === 'cow') {
    if (kind !== 'sheep') pair((s) => pen.limb(lerpColor(look.pale, look.ink, 0.2), kind === 'cow' ? [[s * 0.5, -0.66], [s * 0.86, -0.94], [s * 0.8, -1.3]] : [[s * 0.26, -0.7], [s * 0.4, -1.3], [s * 0.86, -1.6]], [0.17, 0.13, 0.04]));
    pair((s) => pen.ball(kind === 'sheep' ? coat : mark, s * 1.02, -0.12, 0.36, 0.2, s * 0.4));
    pen.blob(coat, [[0, -0.86], [0.72, -0.62], [0.74, 0.1], [0.5, 0.86], [0, 1.02], [-0.5, 0.86], [-0.74, 0.1], [-0.72, -0.62]]);
    if (kind === 'cow') pen.disc(mark, -0.4, -0.3, 0.32, 0.4);
    pen.ball(kind === 'cow' ? pink : belly, x, 0.66, kind === 'cow' ? 0.56 : 0.36, 0.34, 0, 0.05);
    pair((s) => pen.disc(dark(belly), x + s * 0.17, 0.6, 0.065, 0.08));
    pen.arc(dark(belly), 0.07, x, 0.66, 0.2, 0.3, Math.PI - 0.3);
    if (kind === 'sheep') for (const [wx, wy, r] of [[-0.6, -0.68, 0.38], [0.6, -0.68, 0.38], [0, -0.92, 0.46]]) pen.ball(mark, wx, wy, r);
    if (kind === 'goat') pen.limb(mark, [[x, 0.96], [x, 1.5]], [0.2, 0.04]);
    animalEyes(pen, dark(coat), x, -0.06, 0.38, mood);
  } else if (kind === 'duck') {
    pen.limb(coat, [[0, -0.8], [0.06, -1.1], [0.26, -1.22]], [0.1, 0.08, 0.03]);
    pen.ball(coat, 0, 0, 0.92, 0.96);
    pen.ball(mark, x * 1.3, 0.3, 0.5, 0.24, 0, 0.07);
    pen.line(dark(mark), 0.06, [x * 1.3 - 0.4, 0.32], [x * 1.3 + 0.4, 0.32]);
    animalEyes(pen, dark(coat), x, -0.16, 0.36, mood);
  } else if (kind === 'raccoon') {
    pointed(0.84, 1.16, belly);
    pen.ball(coat, 0, 0, 1.06, 0.9);
    pair((s) => {
      pen.disc(belly, x + s * 0.44, -0.26, 0.42, 0.3);
      pen.disc(mark, x + s * 0.44, -0.02, 0.4, 0.27, s * 0.5);
    });
    snout(0.4, 0.36, 0.32);
    animalEyes(pen, dark(mark), x, -0.06, 0.4, mood);
  } else if (kind === 'elephant') {
    pair((s) => {
      pen.blob(coat, [[s * 0.6, -0.72], [s * 1.36, -0.9], [s * 1.74, -0.1], [s * 1.3, 0.62], [s * 0.7, 0.3]]);
      pen.blob(pink, [[s * 0.8, -0.5], [s * 1.3, -0.62], [s * 1.5, -0.08], [s * 1.2, 0.36], [s * 0.84, 0.16]], 0);
    });
    pen.ball(coat, 0, -0.1, 0.92, 0.9);
    pen.limb(coat, [[x, 0.1], [x, 0.9], [x + 0.2, 1.4], [x + 0.56, 1.36]], [0.36, 0.27, 0.2, 0.17]);
    for (const y of [0.5, 0.76, 1.02]) pen.line(deep(look, coat, 0.35), 0.06, [x - 0.16, y], [x + 0.16, y]);
    animalEyes(pen, dark(coat), x, -0.18, 0.46, mood);
  } else {
    pair((s) => [[0.98, -0.2], [1.12, 0.2], [1.02, 0.58]].forEach(([ex, ey]) => pen.ball(mark, s * ex, ey, 0.36)));
    pen.ball(coat, 0, 0.1, 0.84, 0.88);
    for (const [tx, ty, r] of [[-0.44, -0.74, 0.4], [0.44, -0.74, 0.4], [0, -1.1, 0.5]]) pen.ball(mark, tx, ty, r);
    snout(0.44, 0.38, 0.34);
  }
}

/** Colours for an animal. `roll` chooses between two coats where a kind has them. */
function animalOf(look: Look, kind: AnimalKind, roll = 0): Animal {
  const tone = (hue: number, level: number, gray = 0) => lerpColor(near(look, hue, level), lerpColor(look.ink, look.pale, level), gray);
  const white = lerpColor(look.pale, '#ffffff', look.single ? 0 : 0.4);
  const table: Record<AnimalKind, readonly (readonly [string, string, string])[]> = {
    cat: [[tone(30, 0.66), tone(22, 0.44), white], [tone(230, 0.3, 0.5), tone(230, 0.16, 0.5), tone(230, 0.8, 0.6)]],
    dog: [[tone(34, 0.78), tone(24, 0.34), white], [white, tone(24, 0.36), white]],
    bear: [[tone(24, 0.4), tone(24, 0.3), tone(32, 0.8)], [tone(30, 0.62), tone(24, 0.4), tone(36, 0.88)]],
    rabbit: [[tone(30, 0.8, 0.5), tone(24, 0.5), white], [tone(24, 0.52, 0.2), tone(24, 0.4), white]],
    fox: [[tone(18, 0.52), look.ink, white], [tone(26, 0.6), look.ink, white]],
    pig: [[tone(350, 0.78), tone(350, 0.62), white], [tone(12, 0.76), tone(4, 0.6), white]],
    mouse: [[tone(220, 0.62, 0.7), tone(220, 0.4, 0.6), white], [tone(28, 0.56, 0.2), tone(24, 0.4), white]],
    lion: [[tone(42, 0.74), tone(22, 0.44), white], [tone(38, 0.8), tone(12, 0.4), white]],
    tiger: [[tone(28, 0.64), look.ink, white], [tone(38, 0.72), look.ink, white]],
    frog: [[tone(120, 0.56), tone(120, 0.36), tone(70, 0.86)], [tone(150, 0.46), tone(150, 0.3), tone(60, 0.84)]],
    owl: [[tone(26, 0.42), tone(24, 0.28), tone(40, 0.88)], [tone(220, 0.5, 0.5), tone(220, 0.3, 0.5), white]],
    sheep: [[tone(24, 0.32, 0.3), white, tone(30, 0.6, 0.3)], [tone(34, 0.76, 0.3), tone(34, 0.92, 0.3), white]],
    duck: [[tone(50, 0.84), tone(24, 0.6), white], [white, tone(34, 0.66), white]],
    goat: [[tone(34, 0.84, 0.4), tone(24, 0.46), white], [tone(24, 0.44, 0.2), tone(24, 0.26), tone(34, 0.8)]],
    raccoon: [[tone(220, 0.52, 0.8), look.ink, white], [tone(26, 0.5, 0.5), look.ink, white]],
    elephant: [[tone(215, 0.6, 0.5), tone(215, 0.4, 0.5), white], [tone(280, 0.6, 0.5), tone(280, 0.4, 0.5), white]],
    poodle: [[tone(345, 0.82), tone(345, 0.68), white], [white, tone(210, 0.8, 0.4), white]],
    hedgehog: [[tone(34, 0.8), tone(24, 0.32), white], [tone(30, 0.74), tone(20, 0.4), white]],
    cow: [[white, look.ink, white], [tone(24, 0.46), white, white]],
    penguin: [[lerpColor(look.ink, near(look, 225, 0.3), 0.5), look.ink, white], [tone(215, 0.36), look.ink, white]],
  };
  const [coat, mark, belly] = table[kind][roll < 0.5 ? 0 : 1];
  return { kind, coat, mark, belly };
}

// ── Small animals. They look to the right and stand on y = 0, about one unit tall. ─────────

interface Plumage {
  body: string;
  wing: string;
  belly: string;
  beak: string;
}

/** A round bird. `up` lifts the wing, `open` opens the beak */
function drawBird(pen: Pen, { body, wing, belly, beak }: Plumage, up = 0, open = false, legs = true) {
  const { look } = pen;
  if (legs) for (const x of [-0.04, 0.12]) pen.line(deep(look, beak, 0.3), 0.045, [x, -0.2], [x, -0.02], [x + 0.1, -0.01]);
  pen.poly(wing, [[-0.3, -0.42], [-0.82, -0.36], [-0.78, -0.56], [-0.3, -0.62]]);
  const form = (c: Ctx) => traceSmooth(c, [[0.3, -0.98], [0.52, -0.78], [0.44, -0.44], [0.2, -0.17], [-0.16, -0.17], [-0.42, -0.4], [-0.3, -0.62], [0, -0.78], [0.1, -0.94]]);
  pen.form(beak, (c) => {
    c.moveTo(0.44, open ? -0.96 : -0.86);
    c.lineTo(0.78, open ? -0.92 : -0.74);
    c.lineTo(0.46, -0.76);
    c.lineTo(open ? 0.72 : 0.5, open ? -0.6 : -0.66);
    c.lineTo(0.42, -0.64);
    c.closePath();
  });
  pen.form(body, form);
  pen.clip(form, () => pen.disc(belly, 0.34, -0.34, 0.28, 0.32));
  pen.disc(distinct(body, [look.ink, look.pale], 90), 0.3, -0.79, 0.05, 0.06);
  pen.at(-0.02, -0.58, 1, (p) => p.blob(wing, [[0.16, -0.02], [0.08, 0.2], [-0.2, 0.26], [-0.52, 0.16], [-0.2, -0.04]]), up);
}

// ── Ships float on y = 0 and sail to the right; about one unit long. ─────────

interface Paint {
  hull: string;
  band: string;
  house: string;
  funnel: string;
  dark: string;
  lamp: string;
  wood: string;
  steel: string;
  glass: string;
}

function hull(pen: Pen, { hull: color, band, dark }: Paint, half: number, deck: number, rise = 0.1) {
  const form: Dot[] = [[-half, -deck], [half * 0.55, -deck], [half * 1.08, -deck - rise], [half * 0.86, 0.16], [-half * 0.88, 0.16]];
  const trace = (c: Ctx) => {
    c.moveTo(-half, -deck);
    c.lineTo(half * 0.5, -deck);
    c.quadraticCurveTo(half * 0.85, -deck - rise * 0.2, half * 1.1, -deck - rise);
    c.quadraticCurveTo(half * 1.02, 0, half * 0.84, 0.18);
    c.lineTo(-half * 0.88, 0.18);
    c.closePath();
  };
  pen.form(color, trace);
  pen.clip(trace, () => {
    pen.flat(band, -half * 1.2, -deck * 0.42, half * 2.6, 0.05);
    pen.line(band, 0.035, [-half, -deck + 0.012], [half * 0.5, -deck + 0.012], [form[2][0], form[2][1] + 0.02]);
  });
  pen.ball(band, half * 0.78, -deck * 0.72, 0.032);
  pen.disc(dark, half * 0.78, -deck * 0.72, 0.014);
}

const portholes = (pen: Pen, { glass, dark }: Paint, xs: readonly number[], y: number, r = 0.032) => {
  for (const x of xs) {
    pen.disc(dark, x, y, r * 1.35);
    pen.disc(glass, x, y, r);
  }
};

function funnel(pen: Pen, { funnel: color, band, dark }: Paint, x: number, y: number, w: number, h: number) {
  pen.poly(color, [[x - w, y], [x - w * 1.15, y - h], [x + w * 0.85, y - h], [x + w, y]]);
  pen.facet(band, [x - w * 1.04, y - h * 0.42], [x - w * 1.09, y - h * 0.68], [x + w * 0.91, y - h * 0.68], [x + w * 0.96, y - h * 0.42]);
  pen.box(dark, x - w * 1.25, y - h - 0.03, w * 2.2, 0.05, 0.01);
}

function mastLamp(pen: Pen, p: Paint, x: number, y: number, h: number) {
  pen.disc(withAlpha(p.lamp, 0.45), x, y - h, 0.13);
  pen.line(p.dark, 0.03, [x, y], [x, y - h]);
  pen.ball(p.lamp, x, y - h, 0.045);
}

const SHIPS = {
  tug(pen: Pen, p: Paint) {
    funnel(pen, p, -0.12, -0.3, 0.075, 0.34);
    pen.box(p.house, 0, -0.52, 0.26, 0.36, 0.03);
    pen.box(p.hull, -0.03, -0.56, 0.32, 0.06, 0.02);
    pen.flat(p.glass, 0.05, -0.47, 0.17, 0.12, 0.02);
    hull(pen, p, 0.42, 0.18, 0.09);
    for (const x of [-0.26, -0.08, 0.1]) {
      pen.disc(p.dark, x, 0, 0.06);
      pen.disc(p.steel, x, 0, 0.026);
    }
  },
  cargo(pen: Pen, p: Paint) {
    const crates = [p.funnel, p.band, p.house, p.wood];
    for (const [i, [x, y]] of [[-0.12, 0], [0.08, 0], [0.28, 0], [-0.02, 1], [0.18, 1], [0.08, 2]].entries()) {
      const color = crates[(i * 3) % 4];
      pen.box(color, x - 0.095, -0.3 - y * 0.125, 0.19, 0.12, 0.008);
      for (const k of [-0.05, 0, 0.05]) pen.line(deep(pen.look, color, 0.3), 0.012, [x + k, -0.28 - y * 0.125], [x + k, -0.2 - y * 0.125]);
    }
    pen.box(p.house, -0.5, -0.52, 0.22, 0.34, 0.02);
    pen.flat(p.glass, -0.46, -0.48, 0.15, 0.07, 0.01);
    portholes(pen, p, [-0.45, -0.34], -0.33, 0.024);
    mastLamp(pen, p, -0.4, -0.52, 0.2);
    hull(pen, p, 0.58, 0.18, 0.08);
  },
  steamer(pen: Pen, p: Paint) {
    funnel(pen, p, -0.2, -0.4, 0.065, 0.28);
    funnel(pen, p, 0.02, -0.4, 0.065, 0.28);
    pen.box(p.house, -0.38, -0.42, 0.56, 0.26, 0.03);
    portholes(pen, p, [-0.3, -0.18, -0.06, 0.06], -0.29);
    hull(pen, p, 0.56, 0.18, 0.11);
  },
  ferry(pen: Pen, p: Paint) {
    funnel(pen, p, -0.24, -0.52, 0.06, 0.18);
    pen.box(p.house, -0.44, -0.54, 0.76, 0.38, 0.05);
    hull(pen, p, 0.54, 0.18, 0.06);
  },
  trawler(pen: Pen, p: Paint) {
    mastLamp(pen, p, 0.12, -0.16, 0.62);
    pen.line(p.dark, 0.02, [0.12, -0.7], [-0.44, -0.2]);
    pen.box(p.house, -0.18, -0.48, 0.24, 0.32, 0.02);
    pen.poly(p.funnel, [[-0.22, -0.46], [-0.18, -0.55], [0.06, -0.55], [0.1, -0.46]]);
    pen.flat(p.glass, -0.13, -0.42, 0.14, 0.1, 0.01);
    hull(pen, p, 0.46, 0.17, 0.12);
  },
};

function row(pen: Pen, p: Paint) {
  pen.form(p.wood, (c) => {
    c.moveTo(-0.38, -0.13);
    c.quadraticCurveTo(0, -0.06, 0.42, -0.16);
    c.quadraticCurveTo(0.34, 0.14, 0.2, 0.16);
    c.lineTo(-0.28, 0.16);
    c.closePath();
  });
  pen.curve(p.band, 0.035, [[-0.36, -0.09], [0, -0.025], [0.38, -0.11]]);
}

function drawTuba(pen: Pen, brass: string, dark: string) {
  pen.stroke(deep(pen.look, brass, 0.6), 0.13, (c) => c.ellipse(0, 0.06, 0.13, 0.17, 0, 0, TAU));
  pen.stroke(brass, 0.09, (c) => c.ellipse(0, 0.06, 0.13, 0.17, 0, 0, TAU));
  pen.limb(brass, [[0.13, 0.1], [0.15, -0.14], [0.17, -0.3]], [0.05, 0.08, 0.13], 0.03);
  pen.ball(brass, 0.19, -0.36, 0.27, 0.1, 0.1, 0.03);
  pen.disc(dark, 0.19, -0.37, 0.18, 0.055, 0.1);
}

function drawCat(pen: Pen, coat: string, mark: string) {
  pen.limb(coat, [[-0.3, -0.34], [-0.46, -0.5], [-0.4, -0.74], [-0.5, -0.88]], [0.05, 0.045, 0.04, 0.035]);
  for (const [x, f] of [[-0.24, -0.34], [-0.14, -0.1], [0.16, 0.12], [0.24, 0.34]]) pen.limb(coat, [[x, -0.28], [f, -0.02]], [0.06, 0.04]);
  pen.blob(coat, [[-0.34, -0.4], [-0.1, -0.44], [0.26, -0.46], [0.34, -0.3], [0.2, -0.2], [-0.28, -0.2]]);
  for (const x of [-0.18, -0.02, 0.14]) pen.line(mark, 0.04, [x, -0.42], [x + 0.02, -0.31]);
}

const WIDE = 1.34;
const HIGH = 0.66;

// scheme-mode: semantic — bg and blue make the pale fog, foregrounds paint the few strong hulls
export const foghornHarbourMist: PatternGenerator = {
  name: 'foghorn-harbour-mist',
  displayName: 'Foghorn Harbour Mist',
  description:
    'The fog is so thick that ships ask each other the way: a tuba answers instead of the horn, a cat walks on the mist, one ship lands in a garden, and only the tops of the masts know everything.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fogWidth = getParam(options, paramDefs, 'fogWidth');
    const ships = getParam(options, paramDefs, 'ships');
    const harbourLife = getParam(options, paramDefs, 'harbourLife');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37, 84);
    const [slideX, slideY, first, hue, sway] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.014);

    const by = (level: number) => lerpColor(ink, pale, level);
    const mist = (h: number, level: number) => (single ? by(level) : lerpColor(near(look, h, level), by(level), 0.22));
    // Four flat tones, so that every bank stands out from the next
    const fogs = night
      ? [mist(215, 0.36), mist(250, 0.5), mist(200, 0.42), mist(230, 0.58)]
      : [mist(205, 0.84), mist(30, 0.94), mist(215, 0.76), mist(330, 0.88)];
    const air = night ? mist(220, 0.2) : mist(205, 0.7);
    const paints = single ? [by(0.12), by(0.34)] : look.brights.map((color, i) => toned(look, color, 0.42 + (i % 2) * 0.12));
    const lamp = single ? by(1) : near(look, 46, 0.82);
    const brass = single ? by(0.9) : near(look, 42, 0.7);
    const dark = single ? by(0.04) : lerpColor(near(look, 220, 0.16), ink, 0.4);
    const steel = single ? by(0.6) : lerpColor(near(look, 210, 0.56), by(0.56), 0.5);
    const green = single ? by(0.3) : near(look, 135, 0.42);
    pen.flat(air, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];
    const r0 = Math.floor((-halfY - offY) / HIGH);
    const r1 = Math.ceil((halfY - offY) / HIGH) + 2;
    const STORIES = 12;
    for (let line = r0; line <= r1; line++) {
      const wave = rolls(cellAt(line, 0, 9), 3);
      const y0 = offY + line * HIGH;
      const flow = (x: number) => y0 + 0.075 * fogWidth * (Math.sin(x * 1.7 + wave[0] * 9 + sway) * 0.7 + Math.sin(x * 3.1 + wave[1] * 9) * 0.45);
      const fog = fogs[wrap(line, 4)];
      const shift = offX + wrap(line, 2) * WIDE * 0.5;
      const c0 = Math.floor((-halfX - shift) / WIDE) - 1;
      const c1 = Math.ceil((halfX - shift) / WIDE);
      const above: (() => void)[] = [];
      const ringsAt = (x: number, y: number, color: string, from: number, to: number, r = 0.16) => {
        for (let i = 0; i < 4; i++) pen.arc(color, 0.036 - i * 0.004, x, y, r + i * 0.13, from, to);
      };
      for (let col = c0; col <= c1; col++) {
        const own = rolls(cellAt(line, col), 10);
        const x = shift + (col + 0.5) * WIDE + (own[0] - 0.5) * 0.08;
        const y = flow(x) + 0.02;
        const story = wrap(col + line * 4 + Math.floor(first * STORIES), STORIES);
        const mirror = own[1] < 0.4;
        const s = mirror ? -1 : 1;
        const paint = (n: number) => cycle(paints, col + line * 2 + n, hue);
        const color = distinct(fog, [paint(0), paint(1), ink], 90);
        const p: Paint = { hull: color, band: distinct(color, [pale, brass, ink], 90), house: single ? by(0.94) : lerpColor(pale, '#ffffff', 0.4), funnel: distinct(color, [paint(1), paint(2), paint(3), brass], 80), dark, lamp, wood: single ? by(0.5) : near(look, 28, 0.5), steel, glass: single ? by(0.4) : near(look, 205, 0.5) };
        const tone = distinct(fogs[wrap(line - 1, 4)], [paint(2), paint(3), ink, pale], 90);
        const tilt = (own[2] - 0.5) * 0.07;
        const there = own[3] < ships;
        const alive = own[4] < harbourLife;
        const folk = (n: number, hats: readonly Hat[] = ['cap', 'bobble', 'none', 'band']): Wear => {
          const wear: Wear = { ...wearOf(look, cellAt(line, col, 2 + n), fog, single ? undefined : paints), hat: pick(hats, own[5 + (n % 3)]) };
          return { ...wear, hatColor: distinct(wear.hair, [p.house, paint(n), dark], 80) };
        };
        const ship = (kind: keyof typeof SHIPS, extra?: (q: Pen) => void, dx = 0, flip = mirror, size = 1, turn = tilt) =>
          pen.at(x + dx, y, size, (q) => {
            SHIPS[kind](q, p);
            extra?.(q);
          }, turn, flip);
        const smoke = (sx: number, sy: number) => {
          for (const [i, r] of [0.05, 0.075, 0.1].entries()) pen.disc(night ? lerpColor(fog, pale, 0.25) : lerpColor(p.house, fog, 0.25), sx - s * i * 0.12, sy - i * 0.07, r * 1.3, r);
        };
        if (story === 3) {
          if (alive) above.push(() => {
            // A cat finds the mist quite firm
            const cx = x;
            const cat = animalOf(look, 'cat', own[5]);
            const coat = distinct(fog, [cat.coat, dark, paint(0)], 90);
            for (const k of [-0.62, -0.42]) pen.arc(deep(look, fog, 0.28), 0.018, cx + k * s, flow(cx + k * s) + 0.03, 0.05, 0.3, Math.PI - 0.3);
            pen.at(cx, flow(cx) + 0.05, 0.52, (q) => {
              drawCat(q, coat, cat.mark);
              q.at(0.42, -0.52, 0.19, (h) => animalHead(h, { ...cat, coat }, 0.4, 'shut'), 0, false, 0.09);
            }, 0, mirror, 0.028);
          });
          continue;
        }
        if (!there) {
          if (alive) above.push(() => pen.at(x, flow(x), 0.24, (q) => drawBird(q, { body: p.house, wing: steel, belly: pale, beak: brass }), 0, mirror, 0.05));
          continue;
        }
        if (story === 0) {
          // Which way, please?
          smoke(x - s * 0.13, y - 0.73);
          ship('tug');
          if (alive) {
            ringsAt(x + s * 0.5, y - 0.6, tone, s > 0 ? -0.5 : Math.PI - 0.5, s > 0 ? 0.5 : Math.PI + 0.5, 0.12);
            actor(pen, folk(0, ['cap']), { ...STANCES.point, hands: [[0.16, -0.86], [0.2, -0.82]], mood: 'open' }, x + s * 0.32, y - 0.2, 0.42, mirror, { held: [null, (q) => q.poly(brass, [[-0.02, -0.05], [0.24, -0.15], [0.24, 0.15], [-0.02, 0.05]])] });
          }
        } else if (story === 1) ship('cargo', (q) => alive && actor(q, folk(0), { ...STANCES.wave }, -0.22, -0.18, 0.36));
        else if (story === 2) {
          // The horn is broken, the tuba is not
          ringsAt(x + s * 0.4, y - 0.86, tone, -Math.PI * 0.95, -Math.PI * 0.05, 0.16);
          ship('steamer');
          actor(pen, folk(0, ['cap']), { ...STANCES.stand, hands: [[0.12, -0.6], [0.2, -0.5]], mood: 'puff' }, x + s * 0.27, y - 0.17, 0.46, mirror);
          pen.at(x + s * 0.37, y - 0.46, 0.62, (q) => drawTuba(q, brass, dark), 0, mirror, 0.03);
        } else if (story === 4) {
          // Only the tops of the masts
          for (const [i, [dx, h]] of ([[-0.4, 0.5], [0, 0.72], [0.4, 0.44]] as const).entries()) {
            const mx = x + dx;
            pen.line(p.wood, 0.045, [mx, y + 0.12], [mx, y - h]);
            pen.line(p.wood, 0.03, [mx - 0.17, y - h * 0.5], [mx + 0.17, y - h * 0.5]);
            for (const k of [-1, 0, 1]) pen.ball(p.house, mx + k * 0.1, y - h * 0.5 + 0.035, 0.062, 0.045);
            for (const k of [-1, 1]) pen.line(dark, 0.014, [mx, y - h * 0.92], [mx + k * 0.24, y + 0.12]);
            if (i !== 1) {
              const wind = s * 0.2;
              pen.poly(paint(i), [[mx, y - h], [mx + wind, y - h + 0.055], [mx, y - h + 0.11]]);
              continue;
            }
            if (alive) actor(pen, folk(1), { ...STANCES.point, hands: [[0.13, -0.86], [0.36, -0.78]] }, mx + 0.01, y - h + 0.13, 0.42, mirror, { held: [(q) => q.line(brass, 0.09, [-0.02, 0], [0.24, -0.04]), null] });
            pen.box(p.wood, mx - 0.13, y - h - 0.03, 0.26, 0.17, [0.01, 0.01, 0.05, 0.05]);
            pen.line(p.band, 0.02, [mx - 0.12, y - h + 0.05], [mx + 0.12, y - h + 0.05]);
          }
        } else if (story === 5) {
          // That was not the harbour
          const gx = x + s * 0.42;
          pen.ball(green, gx + s * 0.12, y + 0.12, 0.52, 0.2);
          ship('trawler', undefined, -s * 0.24, mirror, 0.95, -s * 0.12);
          for (let i = 0; i < 6; i++) {
            const px = gx + s * (-0.16 + i * 0.105);
            const lean = i === 0 ? -s * 0.5 : i === 1 ? s * 0.24 : 0;
            pen.at(px, y + 0.06, 1, (q) => q.poly(p.house, [[-0.034, 0.06], [-0.034, -0.17], [0, -0.22], [0.034, -0.17], [0.034, 0.06]]), lean);
          }
          pen.line(p.house, 0.026, [gx - s * 0.04, y - 0.04], [gx + s * 0.4, y - 0.04]);
          for (const [fx, h, r] of [[0.16, 0.42, 0.09], [0.3, 0.3, 0.07]]) {
            pen.line(green, 0.026, [gx + s * fx, y], [gx + s * fx, y - h]);
            flowerHead(pen, fx < 0.2 ? brass : paint(1), dark, gx + s * fx, y - h, r);
          }
          if (alive) actor(pen, folk(0, ['straw']), { ...STANCES.shrug, hands: [[-0.26, -0.92], [0.26, -0.92]] }, gx + s * 0.44, y + 0.06, 0.46, !mirror);
        } else if (story === 6) ship('ferry', (q) => {
          for (let i = 0; i < 4; i++) {
            const wx = -0.36 + i * 0.18;
            const pane = (c: Ctx) => c.roundRect(wx - 0.07, -0.46, 0.14, 0.17, 0.03);
            q.form(p.glass, pane, 0.018);
            if (alive) q.clip(pane, () => actor(q, folk(i + 1), { ...STANCES.look, face: i % 2 ? 1 : -1, mood: i === 2 ? 'open' : 'smile' }, wx, 0, 0.42));
          }
        });
        else if (story === 7) {
          // The pier with the great horn
          ringsAt(x + s * 0.24, y - 0.5, tone, s > 0 ? -0.75 : Math.PI - 0.55, s > 0 ? 0.55 : Math.PI + 0.75, 0.24);
          for (const dx of [-0.36, -0.1, 0.16]) pen.box(p.wood, x + dx - 0.03, y - 0.14, 0.06, 0.32);
          pen.box(p.wood, x - 0.44, y - 0.18, 0.72, 0.07, 0.01);
          pen.at(x, y - 0.18, 1, (q) => {
            q.box(p.house, -0.3, -0.32, 0.22, 0.32, 0.02);
            q.poly(p.funnel, [[-0.35, -0.3], [-0.19, -0.44], [-0.03, -0.3]]);
            q.poly(p.hull, [[-0.12, -0.27], [0.22, -0.5], [0.22, -0.12], [-0.12, -0.21]]);
            q.ball(p.band, 0.22, -0.31, 0.06, 0.19);
            q.disc(dark, 0.22, -0.31, 0.035, 0.14);
          }, 0, mirror);
          if (alive) actor(pen, folk(0), { ...STANCES.stand, hands: [[-0.17, -0.88], [0.17, -0.88]], mood: 'shut' }, x - s * 0.42, y - 0.18, 0.42);
        } else if (story === 8) ship('trawler', (q) => {
          if (alive) actor(q, folk(0, ['band', 'bobble']), { ...STANCES.look, hands: [[0.14, -0.6], [0.28, -0.8]] }, 0.26, -0.16, 0.42, false, { held: [null, (h) => {
            h.disc(withAlpha(lamp, 0.4), 0, 0.12, 0.3);
            h.box(lamp, -0.07, 0.02, 0.14, 0.18, 0.03);
            h.box(dark, -0.09, -0.02, 0.18, 0.05);
          }] });
        });
        else if (story === 9) {
          // A crane fishes for something
          pen.at(x, y, 1, (q) => {
            for (const [a, b] of [[-0.2, -0.12], [0.02, -0.06]]) q.line(p.hull, 0.05, [a, 0.16], [b, -0.48]);
            for (let i = 0; i < 4; i++) q.line(p.hull, 0.022, [-0.19 + i * 0.02, 0.06 - i * 0.14], [0 - i * 0.02, -0.08 - i * 0.13]);
            q.line(p.hull, 0.05, [-0.1, -0.5], [0.5, -0.86]);
            q.line(p.hull, 0.022, [-0.26, -0.56], [0.5, -0.86]);
            q.box(p.funnel, -0.24, -0.62, 0.26, 0.2, 0.03);
            q.flat(p.glass, -0.1, -0.58, 0.1, 0.1, 0.01);
            q.box(dark, -0.36, -0.58, 0.12, 0.13, 0.02);
            q.line(dark, 0.016, [0.48, -0.85], [0.48, -0.5]);
          }, 0, mirror);
          const hx = x + s * 0.48;
          if (own[6] < 0.5) {
            // An anchor has something to say to the seabed
            pen.box(paint(3), hx - 0.13, y - 0.5, 0.26, 0.19, 0.01);
            for (const k of [-0.06, 0, 0.06]) pen.line(deep(look, paint(3), 0.35), 0.014, [hx + k, y - 0.47], [hx + k, y - 0.34]);
            if (alive) actor(pen, folk(1), { ...STANCES.sit, face: 0, mood: 'laugh' }, hx, y - 0.62, 0.34, mirror);
          } else {
            pen.stroke(dark, 0.022, (c) => c.arc(hx, y - 0.46, 0.05, -Math.PI / 2, Math.PI * 0.8));
            const wear = folk(1);
            if (alive) actor(pen, wear, { ...STANCES.lift, hands: [[-0.03, -1.12], [0.03, -1.12]], feet: [[-0.12, 0.02], [0.14, -0.06]], mood: 'open' }, hx, y + 0.02, 0.42, mirror);
          }
        } else if (story === 10) {
          // The chart is upside down
          pen.at(x, y, 1.05, (q) => {
            if (alive) {
              actor(q, folk(0), { ...STANCES.sit, hands: [[0.24, -0.58], [0.26, -0.44]] }, -0.16, 0, 0.5);
              q.at(0.03, -0.27, 1, (m) => {
                m.box(p.house, -0.09, -0.08, 0.2, 0.15);
                m.curve(p.funnel, 0.014, [[-0.06, 0.03], [0, -0.04], [0.07, -0.02]]);
                m.disc(p.hull, 0.07, -0.03, 0.017);
              }, 0.2);
              actor(q, folk(1), { ...STANCES.sit, hands: [[0.14, -0.66], [0.1, -0.7]], mood: 'puff' }, 0.24, -0.01, 0.46, true);
            }
            row(q, p);
          }, tilt, mirror);
        } else {
          // Nose to nose: after you
          pen.at(x - 0.33, y, 0.62, (q) => SHIPS.tug(q, p), tilt);
          const other: Paint = { ...p, hull: distinct(fog, [paint(2), paint(3), ink], 90), funnel: paint(0) };
          pen.at(x + 0.33, y, 0.62, (q) => SHIPS.tug(q, { ...other, band: distinct(other.hull, [pale, brass, ink], 90) }), -tilt, true);
          if (alive) for (const k of [-1, 1]) actor(pen, folk(k + 2, ['cap']), { ...STANCES.point, hands: [[-0.12, -0.5], [0.3, -0.7]], neck: [0.06, -0.75], mood: 'laugh' }, x + k * 0.14, y - 0.11, 0.36, k > 0);
        }
      }

      // Thin sheets drift in front of the hulls
      for (let i = Math.floor((-halfX - shift) / 1.15) - 1; shift + i * 1.15 < halfX + 1; i++) {
        const here = rolls(cellAt(line, i, 7), 3);
        const cx = shift + (i + here[0]) * 1.15;
        const long = (0.34 + here[1] * 0.3) * fogWidth;
        for (const [k, a] of [[1.25, 0.35], [1, 0.6]]) {
          pen.disc(withAlpha(fog, a), cx, flow(cx) - 0.1, long * k, 0.04 * k);
          pen.disc(withAlpha(fog, a), cx + long * 0.7, flow(cx) - 0.16, long * 0.5 * k, 0.026 * k);
        }
      }
      // The bank of fog in front: soft steps, then curls that flow along
      const bank = (dy: number) => (c: Ctx) => {
        const reach = Math.ceil(halfX / 0.1) + 1;
        for (let i = -reach; i <= reach; i++) c.lineTo(i * 0.1, flow(i * 0.1) + dy);
        c.lineTo(reach * 0.1, y0 + HIGH * 1.6);
        c.lineTo(-reach * 0.1, y0 + HIGH * 1.6);
        c.closePath();
      };
      for (const [dy, a] of [[-0.02, 0.3], [0.025, 0.4], [0.07, 0.55]]) pen.form(withAlpha(fog, a), bank(dy), 0);
      pen.form(fog, bank(0.12), 0);
      const swirl = lerpColor(fog, night ? pale : ink, night ? 0.26 : 0.2);
      const lightest = lerpColor(fog, pale, night ? 0.16 : 0.75);
      for (let i = Math.floor((-halfX - shift) / 0.9) - 1; shift + i * 0.9 < halfX + 1; i++) {
        const here = rolls(cellAt(line, i, 8), 4);
        const cx = shift + (i + here[0] * 0.5) * 0.9;
        const cy = flow(cx) + 0.3 + here[1] * 0.1;
        const r = (0.12 + here[2] * 0.05) * (0.6 + fogWidth * 0.4);
        const d = here[3] < 0.5 ? 1 : -1;
        pen.stroke(lightest, 0.075 * fogWidth, (c) => {
          c.moveTo(cx - d * 0.62, flow(cx - d * 0.62) + 0.26);
          c.quadraticCurveTo(cx - d * 0.3, cy - r * 0.2, cx, cy + r * 0.62);
        });
        pen.stroke(swirl, 0.036 * fogWidth, (c) => {
          c.moveTo(cx - d * 0.52, flow(cx - d * 0.52) + 0.2);
          c.quadraticCurveTo(cx - d * 0.24, cy - r * 1.3, cx, cy - r);
          for (let k = 0; k <= 22; k++) {
            const a = -Math.PI / 2 + (k / 22) * TAU * 1.35;
            const rr = r * (1 - k / 27);
            c.lineTo(cx + d * Math.cos(a) * rr, cy + Math.sin(a) * rr);
          }
        });
      }
      for (const play of above) play();
    }
    ctx.restore();
  },
};

function flowerHead(pen: Pen, color: string, heart: string, x: number, y: number, r: number) {
  for (let i = 0; i < 9; i++) pen.disc(color, ...polar(r * 0.75, (i / 9) * TAU, x, y), r * 0.4);
  pen.disc(heart, x, y, r * 0.52);
}
