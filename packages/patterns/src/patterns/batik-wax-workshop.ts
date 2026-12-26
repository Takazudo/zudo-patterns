import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'clothSize', label: 'Cloth Size', min: 0.85, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'waxPlans', label: 'Wax Plans', min: 0.1, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'makers', label: 'Makers', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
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

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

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

/** The same clothes on a child: no beard and no grey hair */
const young = (look: Look, wear: Wear): Wear => ({ ...wear, child: true, style: wear.style === 6 ? 7 : wear.style, hair: look.hairs.includes(wear.hair) ? wear.hair : distinct(wear.skin, look.hairs, 60), build: Math.min(wear.build, 1.1) });

/** Puts a person on the ground at a place, `size` units tall */
const actor = (pen: Pen, wear: Wear, pose: Pose, x: number, y: number, size: number, mirror = false, extra?: Extras, turn = 0) => pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), turn, mirror, 0.05);

const starAt = (x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) {
    const [a, b] = polar(i % 2 ? r * inner : r, (i / points) * Math.PI + turn, x, y);
    if (i) c.lineTo(a, b);
    else c.moveTo(a, b);
  }
  c.closePath();
};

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

/** The same clothes on an animal */
const furry = (wear: Wear, animal: Animal): Wear => ({ ...wear, animal, skin: animal.coat, top: distinct(animal.coat, [wear.top, wear.trim, wear.low], 80) });

// ── Plans in wax. `s` is the width of one motif. ─────────

type Plan = (pen: Pen, wax: string, fill: string, area: Area, s: number) => void;

const spread = ([x0, y0, x1, y1]: Area, sx: number, sy: number, draw: (x: number, y: number, i: number, j: number) => void) => {
  for (let j = Math.floor(y0 / sy) - 1; j * sy < y1 + sy; j++) for (let i = Math.floor(x0 / sx) - 1; i * sx < x1 + sx; i++) draw(i * sx, j * sy, i, j);
};

const petal = (pen: Pen, color: string, x: number, y: number, r: number, wide: number, turn: number, out = 0) => pen.disc(color, x + Math.cos(turn) * (r + out), y + Math.sin(turn) * (r + out), r, wide, turn);

const PLANS: readonly Plan[] = [
  // Four seeds round a point
  (pen, wax, fill, area, s) => spread(area, s, s, (x, y) => {
    for (let k = 0; k < 4; k++) {
      const turn = Math.PI / 4 + (k * Math.PI) / 2;
      petal(pen, wax, x, y, s * 0.29, s * 0.18, turn, s * 0.05);
      petal(pen, fill, x, y, s * 0.18, s * 0.08, turn, s * 0.16);
    }
    pen.disc(wax, x + s / 2, y, s * 0.05);
    pen.disc(wax, x, y + s / 2, s * 0.05);
  }),
  // Slanting waves
  (pen, wax, fill, [x0, y0, x1, y1], s) => {
    const step = s * 0.95;
    const w = x1 - x0 + y1 - y0;
    for (let k = -Math.ceil(w / step); k * step < w; k++) {
      const points: Dot[] = [];
      for (let i = 0; i * s * 0.24 < w; i++) {
        const t = i * s * 0.24;
        const side = i % 2 ? s * 0.16 : -s * 0.16;
        points.push([x0 + t + side * 0.7, y0 + k * step + t * 0.8 - side]);
      }
      pen.curve(wax, s * 0.17, points);
      pen.line(k % 2 ? wax : fill, s * 0.07, [x0, y0 + (k + 0.5) * step], [x0 + w, y0 + (k + 0.5) * step + w * 0.8]);
    }
  },
  // Clouds in layers
  (pen, wax, fill, area, s) => spread(area, s * 1.7, s * 0.95, (x, y, i, j) => {
    const cx = x + wrap(j, 2) * s * 0.85;
    for (const [r, c] of [[1, wax], [0.8, fill], [0.56, wax], [0.32, fill]] as const) {
      pen.form(c, (t) => {
        t.moveTo(cx - s * 0.74 * r, y + s * 0.26 * r);
        t.arc(cx - s * 0.42 * r, y, s * 0.32 * r, Math.PI * 0.85, Math.PI * 1.6);
        t.arc(cx, y - s * 0.12 * r, s * 0.38 * r, Math.PI * 1.15, Math.PI * 1.9);
        t.arc(cx + s * 0.42 * r, y + s * 0.02, s * 0.3 * r, Math.PI * 1.4, Math.PI * 2.2);
        t.closePath();
      }, 0);
    }
  }),
  // Birds and buds
  (pen, wax, fill, area, s) => spread(area, s * 1.4, s * 1.1, (x, y, i, j) => {
    const cx = x + wrap(j, 2) * s * 0.7;
    if (wrap(i, 2)) {
      for (let k = 0; k < 6; k++) petal(pen, wax, cx, y, s * 0.17, s * 0.1, (k / 6) * TAU, s * 0.06);
      pen.disc(fill, cx, y, s * 0.09);
      return;
    }
    pen.blob(wax, [[cx - s * 0.3, y + s * 0.02], [cx, y - s * 0.12], [cx + s * 0.24, y - s * 0.32], [cx + s * 0.42, y - s * 0.2], [cx + s * 0.22, y + s * 0.18], [cx - s * 0.1, y + s * 0.2]], 0);
    for (const k of [-1, 0, 1]) pen.curve(wax, s * 0.09, [[cx - s * 0.24, y + s * 0.06], [cx - s * 0.46, y + k * s * 0.16], [cx - s * 0.58, y + k * s * 0.32 - s * 0.06]]);
    pen.disc(fill, cx, y + s * 0.02, s * 0.16, s * 0.08, 0.4);
    pen.disc(fill, cx + s * 0.29, y - s * 0.2, s * 0.045);
  }),
  // A vine that never ends
  (pen, wax, fill, area, s) => {
    for (let j = Math.floor(area[1] / s) - 1; j * s < area[3] + s; j++) {
      const vine: Dot[] = [];
      for (let i = Math.floor(area[0] / (s * 0.6)) - 1; i * s * 0.6 < area[2] + s; i++) {
        const up = wrap(i, 2) ? 1 : -1;
        const [x, y] = [i * s * 0.6, j * s + up * s * 0.2];
        vine.push([x, y]);
        pen.disc(wax, x, y - up * s * 0.32, s * 0.2);
        pen.disc(fill, x, y - up * s * 0.32, s * 0.09);
        pen.disc(wax, x + s * 0.27, y + up * s * 0.05, s * 0.15, s * 0.07, up * 0.7);
      }
      pen.curve(wax, s * 0.09, vine);
    }
  },
  // Fans
  (pen, wax, fill, area, s) => spread(area, s * 1.1, s * 0.6, (x, y, i, j) => {
    const cx = x + wrap(j, 2) * s * 0.55;
    pen.disc(wax, cx, y, s * 0.55);
    pen.disc(fill, cx, y, s * 0.46);
    for (const k of [-0.9, -0.45, 0, 0.45, 0.9]) pen.line(wax, s * 0.08, [cx, y], polar(s * 0.36, k - Math.PI / 2, cx, y));
    pen.disc(wax, cx, y, s * 0.13);
  }),
  // Stars in their squares
  (pen, wax, fill, area, s) => spread(area, s * 1.1, s * 1.1, (x, y, i, j) => {
    pen.form(wax, starAt(x, y, s * 0.46, 8, 0.6), 0);
    pen.disc(fill, x, y, s * 0.19);
    pen.disc(wax, x, y, s * 0.08);
    pen.facet(wax, [x + s * 0.55, y + s * 0.4], [x + s * 0.7, y + s * 0.55], [x + s * 0.55, y + s * 0.7], [x + s * 0.4, y + s * 0.55]);
  }),
  // Ferns
  (pen, wax, _fill, area, s) => spread(area, s * 0.95, s * 1.7, (x, y, i) => {
    const y0 = y + wrap(i, 2) * s * 0.85;
    pen.curve(wax, s * 0.08, [[x, y0 + s * 0.8], [x + s * 0.06, y0 + s * 0.3], [x - s * 0.06, y0 - s * 0.2], [x, y0 - s * 0.7]]);
    for (let k = 0; k < 5; k++) for (const d of [-1, 1]) pen.disc(wax, x + d * s * (0.24 - k * 0.028), y0 + s * (0.55 - k * 0.29), s * (0.21 - k * 0.026), s * 0.08, -d * 0.55);
  }),
  // Small boats on small waves
  (pen, wax, fill, area, s) => spread(area, s * 1.5, s * 1.15, (x, y, i, j) => {
    const cx = x + wrap(j, 2) * s * 0.75;
    pen.facet(wax, [cx - s * 0.42, y + s * 0.06], [cx + s * 0.42, y + s * 0.06], [cx + s * 0.26, y + s * 0.26], [cx - s * 0.26, y + s * 0.26]);
    pen.facet(wax, [cx + s * 0.02, y - s * 0.48], [cx + s * 0.02, y], [cx - s * 0.34, y]);
    pen.facet(wax, [cx + s * 0.09, y - s * 0.36], [cx + s * 0.09, y], [cx + s * 0.32, y]);
    pen.curve(wax, s * 0.07, Array.from({ length: 9 }, (_, k): Dot => [cx + (k - 4) * s * 0.19, y + s * (0.44 + (k % 2) * 0.1)]));
    pen.disc(fill, cx, y + s * 0.15, s * 0.05);
  }),
];

/** The drop that has become a fish */
function waxFish(pen: Pen, wax: string, dye: string, x: number, y: number, r: number, turn: number) {
  pen.at(x, y, r, (p) => {
    p.disc(wax, 0.1, 0, 0.72, 0.46);
    p.facet(wax, [-0.48, 0], [-1.1, -0.5], [-0.94, 0], [-1.1, 0.5]);
    p.facet(wax, [-0.1, -0.4], [0.3, -0.74], [0.36, -0.36]);
    p.disc(dye, 0.5, -0.1, 0.1);
    for (const k of [-0.28, 0, 0.26]) p.arc(dye, 0.07, k - 0.12, 0, 0.26, -1, 1);
    p.arc(dye, 0.06, 0.6, 0.02, 0.18, 0.5, 1.7);
  }, turn);
}

const claw = (pen: Pen, color: string, x: number, y: number, r: number, turn: number) => pen.at(x, y, r, (p) => {
  for (const k of [-0.6, 0, 0.6]) p.line(color, 0.24, [0, 0.4], polar(1, k - Math.PI / 2, 0, 0.4));
  p.line(color, 0.24, [0, 0.4], [0, 0.85]);
}, turn);

const paw = (pen: Pen, color: string, x: number, y: number, r: number, turn: number) => pen.at(x, y, r, (p) => {
  p.disc(color, 0, 0.3, 0.55, 0.45);
  for (const k of [-0.66, -0.24, 0.24, 0.66]) p.disc(color, k, -0.42 + Math.abs(k) * 0.35, 0.2, 0.25);
}, turn);

function chicken(pen: Pen, body: string, wing: string, comb: string, beak: string, eye: string) {
  for (const [a, b] of [[-0.06, -0.14], [0.1, 0.2]]) {
    pen.line(beak, 0.06, [a, -0.32], [b, 0]);
    pen.line(beak, 0.05, [b - 0.07, 0], [b + 0.13, 0]);
  }
  for (const [x, y] of [[0.24, -1.02], [0.34, -1.08], [0.44, -1.0]]) pen.ball(comb, x, y, 0.08);
  pen.blob(body, [[-0.62, -0.92], [-0.36, -0.66], [0.02, -0.66], [0.2, -0.98], [0.42, -1.0], [0.48, -0.8], [0.38, -0.42], [0.08, -0.24], [-0.3, -0.32], [-0.5, -0.6]]);
  pen.blob(wing, [[-0.36, -0.6], [0, -0.58], [0.1, -0.44], [-0.14, -0.36], [-0.4, -0.46]]);
  pen.poly(beak, [[0.46, -0.94], [0.64, -0.86], [0.46, -0.8]]);
  pen.disc(comb, 0.48, -0.72, 0.05, 0.08);
  pen.disc(eye, 0.36, -0.9, 0.035);
}

const WIDE = 1.98;
const HIGH = 1.42;

// scheme-mode: semantic — bg tints a light quiet yard, dyes blue and brown, wax pale, foregrounds for clothes
export const batikWaxWorkshop: PatternGenerator = {
  name: 'batik-wax-workshop',
  displayName: 'Batik Wax Workshop',
  description:
    'A drop of wax has fallen beside the plan and is now a fish: a woman follows a line with her tongue out, a chicken walks over the finished cloth and improves it, and the blue pot has a blue cat.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const clothSize = getParam(options, paramDefs, 'clothSize');
    const waxPlans = getParam(options, paramDefs, 'waxPlans');
    const makers = getParam(options, paramDefs, 'makers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.34, 86);
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.013);

    const by = (level: number) => lerpColor(ink, pale, level);
    const yard = single ? by(night ? 0.5 : 0.93) : lerpColor(near(look, 46, night ? 0.5 : 0.86), by(night ? 0.5 : 0.94), 0.5);
    const mat = lerpColor(yard, single ? ink : near(look, 30, 0.5), 0.2);
    const blue = single ? by(0.16) : near(look, 220, 0.34);
    const brown = single ? by(0.36) : near(look, 22, 0.36);
    const wax = lerpColor(pale, '#ffffff', single ? 0.1 : 0.4);
    const raw = single ? by(0.97) : lerpColor(near(look, 46, 0.9), pale, 0.6);
    const trace = single ? by(0.5) : near(look, 26, 0.56);
    const wood = single ? by(0.3) : near(look, 26, 0.34);
    const clay = single ? by(0.44) : near(look, 12, 0.5);
    const gold = single ? by(1) : near(look, 46, 0.76);
    const red = single ? by(0.12) : near(look, 4, 0.5);
    const yellow = nearestHue(look.brights, 45);
    const paints = single ? [by(0.2), by(0.9), by(0.6)] : look.brights.map((color, i) => toned(look, color, color === yellow ? 0.74 : 0.46 + (i % 2) * 0.1));
    const second = (dye: string) => (dye === blue ? lerpColor(blue, wax, 0.32) : single ? by(0.6) : near(look, 38, 0.62));

    pen.flat(yard, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];
    const STORIES = 6;

    /** Dyed as far as `split`, and only wax lines from there on */
    const waxed = (p: Pen, shape: (c: Ctx) => void, plan: number, dye: string, area: Area, split: number, s: number) => {
      const size = Math.max(s, 8 / p.pixel);
      p.form(raw, shape);
      p.clip(shape, () => {
        if (split < area[2]) PLANS[plan](p, trace, raw, [split - size, area[1], area[2], area[3]], size);
        const done = (c: Ctx) => {
          c.moveTo(area[0] - 0.1, area[1] - 0.1);
          c.lineTo(split, area[1] - 0.1);
          for (let i = 0; i <= 5; i++) c.lineTo(split + (i % 2 ? 0.035 : -0.035), mix(area[1], area[3], i / 5));
          c.lineTo(area[0] - 0.1, area[3] + 0.1);
          c.closePath();
        };
        p.form(dye, done, 0);
        p.clip(done, () => PLANS[plan](p, wax, second(dye), [area[0], area[1], Math.min(area[2], split + 0.05), area[3]], size));
      });
    };

    for (let row = Math.floor((-halfY - offY) / HIGH); offY + (row - 1) * HIGH < halfY; row++) {
      const y = offY + row * HIGH;
      const shift = offX + wrap(row, 2) * WIDE * 0.5;
      const acts: (() => void)[] = [];
      for (let col = Math.floor((-halfX - shift) / WIDE) - 1; shift + (col - 0.2) * WIDE < halfX; col++) {
        const x = shift + (col + 0.5) * WIDE;
        const own = rolls(cellAt(row, col), 12);
        const story = wrap(col + row * 2 + Math.floor(first * STORIES), STORIES);
        const plan = own[0] < waxPlans ? wrap(col * 2 + row * 5 + Math.floor(hue * 9), PLANS.length) : 0;
        const dye = wrap(col + row, 2) ? blue : brown;
        const flip = wrap(row, 2) === 1;
        const d = flip ? -1 : 1;
        const here = own[3] < makers;
        const paint = (n: number) => cycle(paints, col * 2 + row * 3 + n, hue);
        const person = (n: number, hats: readonly Hat[] = ['none', 'scarf', 'band', 'turban', 'none']): Wear => {
          const wear: Wear = { ...wearOf(look, cellAt(row, col, 2 + n), yard, single ? undefined : paints), hat: pick(hats, own[6 + n]) };
          wear.hatColor = distinct(wear.hair, [paint(n + 1), gold, pale], 80);
          return own[8 + n] < 0.15 ? furry(wear, animalOf(look, pick(['bear', 'rabbit', 'goat', 'mouse', 'pig'] as const, own[10]), own[11])) : wear;
        };
        const at = (dx: number) => x + d * dx;
        const mirrored = (draw: (p: Pen) => void) => pen.at(x, y, 1, draw, 0, flip);
        // One mat below each place
        mirrored((p) => p.disc(mat, 0.02, 0.05, 0.92, 0.13));

        const frame = (split: number, more?: (p: Pen) => void) => mirrored((p) => p.at(0.22, 0.05, clothSize, (q) => {
          for (const s of [-1, 1]) {
            q.limb(wood, [[s * 0.62, 0.02], [s * 0.62, -0.94]], [0.026, 0.026]);
            q.line(deep(look, wood, 0.3), 0.05, [s * 0.62 - 0.1, 0.02], [s * 0.62 + 0.1, 0.02]);
          }
          q.limb(wood, [[-0.7, -0.88], [0.7, -0.88]], [0.028, 0.028]);
          const area: Area = [-0.55, -0.92, 0.55, -0.1];
          waxed(q, (c) => {
            c.moveTo(-0.55, -0.92);
            c.lineTo(0.55, -0.92);
            c.quadraticCurveTo(0.52, -0.5, 0.55, -0.12);
            c.bezierCurveTo(0.3, -0.06, 0.2, -0.17, 0, -0.11);
            c.bezierCurveTo(-0.2, -0.05, -0.34, -0.15, -0.55, -0.1);
            c.quadraticCurveTo(-0.52, -0.5, -0.55, -0.92);
          }, plan, dye, area, split, 0.185);
          q.line(dye, 0.02, [-0.53, -0.18], [0.53, -0.19]);
          more?.(q);
        }));
        // The little stove with its pot of wax
        const stove = (dx: number, dy = 0.1) => pen.at(at(dx), y + dy, 0.2, (p) => {
          p.poly(clay, [[-0.42, -0.5], [0.42, -0.5], [0.52, 0], [-0.52, 0]]);
          p.disc(gold, 0, -0.16, 0.2, 0.14);
          p.box(deep(look, wood, 0.4), -0.6, -0.74, 1.2, 0.26, 0.12);
          p.disc(gold, 0, -0.75, 0.5, 0.08);
          for (const k of [-0.2, 0.2]) p.curve(lerpColor(yard, night ? pale : ink, 0.3), 0.07, [[k, -0.95], [k + 0.12, -1.14], [k - 0.06, -1.32], [k + 0.06, -1.5]]);
        }, 0, false, 0.07);
        const tool = (p: Pen) => {
          p.line(wood, 0.035, [-0.1, 0.05], [0.1, -0.04]);
          p.disc(clay, 0.13, -0.05, 0.036);
          p.line(gold, 0.02, [0.14, -0.05], [0.2, -0.02]);
        };
        const stool = (dx: number) => pen.box(wood, at(dx) - 0.13, y - 0.1, 0.24, 0.15, 0.03);
        const draws = (who: Wear, dx: number, mood: Mood, high = -0.62, extra: Extras = {}) => {
          stool(dx);
          actor(pen, who, { ...STANCES.sit, neck: [0.02, -0.6], hands: [[0.16, -0.36], [0.32, high]], mood }, at(dx), y + 0.06, 0.8, flip, { ...extra, held: [null, tool] });
        };

        if (story === 1) {
          // Finished, and then improved
          acts.push(() => {
            mirrored((p) => {
              const flat: Area = [-0.86, -0.34, 0.86, 0.1];
              waxed(p, (c) => {
                c.moveTo(-0.66, -0.34);
                c.lineTo(0.84, -0.34);
                c.lineTo(0.7, 0.12);
                c.lineTo(-0.86, 0.12);
                c.closePath();
              }, plan, dye, [flat[0], flat[1], flat[2], 0.14], 2, 0.185);
              const print = distinct(dye, [gold, wax], 90);
              for (let i = 0; i < 7; i++) {
                const px = -0.66 + i * 0.16;
                const py = -0.08 + Math.sin(i * 0.9) * 0.1 + (i % 2) * 0.1;
                p.disc(dye, px, py, 0.075, 0.066);
                claw(p, print, px, py, 0.055, 1.4);
              }
              const body = distinct(yard, [single ? by(0.7) : near(look, 24, 0.56), ink], 40);
              p.at(0.55, -0.02, 0.62, (q) => chicken(q, own[4] < 0.5 ? body : wax, deep(look, body, 0.25), red, gold, ink), 0, false, 0.03);
            });
            if (here) {
              actor(pen, person(0), { ...STANCES.shrug, hands: [[-0.17, -0.92], [0.17, -0.92]], mood: 'open' }, at(-0.22), y - 0.34, 0.68);
            }
          });
        } else if (story === 3) {
          // The blue pot
          acts.push(() => {
            mirrored((p) => {
              const pot = single ? by(0.5) : clay;
              const cat = single ? by(0.1) : near(look, 218, 0.42);
              // Its tail, the cat, the rim before it
              p.limb(cat, [[0.62, -0.5], [0.78, -0.74], [0.7, -0.96], [0.8, -1.06]], [0.05, 0.045, 0.04, 0.035]);
              p.ball(blue, 0.42, -0.46, 0.42, 0.11);
              p.blob(cat, [[0.24, -0.72], [0.56, -0.72], [0.64, -0.4], [0.2, -0.4]]);
              p.at(0.4, -0.82, 0.25, (h) => animalHead(h, { ...animalOf(look, 'cat', 0), coat: cat, mark: lerpColor(cat, ink, 0.35), belly: lerpColor(cat, wax, 0.4) }, 0, 'smile'), 0, false, 0.08);
              for (const s of [-1, 1]) p.ball(cat, 0.4 + s * 0.24, -0.4, 0.075, 0.09);
              p.form(pot, (c) => {
                c.moveTo(0.0, -0.44);
                c.quadraticCurveTo(0.42, -0.26, 0.84, -0.44);
                c.bezierCurveTo(0.96, -0.1, 0.78, 0.12, 0.62, 0.12);
                c.lineTo(0.22, 0.12);
                c.bezierCurveTo(0.06, 0.12, -0.12, -0.1, 0, -0.44);
              });
              for (const [dx, long] of [[0.12, 0.2], [0.3, 0.12], [0.56, 0.24], [0.72, 0.12]]) p.limb(blue, [[dx, -0.37 + Math.abs(dx - 0.42) * -0.12], [dx, -0.34 + long]], [0.03, 0.036], 0);
              for (const [px, py] of [[1.0, 0.05], [0.94, 0.16]]) paw(p, cat, px, py, 0.05, 1.2);
            });
            if (here) actor(pen, person(0), { ...STANCES.shrug, hands: [[-0.26, -0.7], [0.3, -0.74]], mood: 'open', face: 1 }, at(-0.44), y + 0.1, 0.84, flip);
          });
        } else if (story === 5) {
          // Drying in the sun
          acts.push(() => {
            mirrored((p) => {
              for (const s of [-1, 1]) p.limb(wood, [[s * 0.82, 0.04], [s * 0.82, -1.0]], [0.024, 0.024]);
              p.curve(wood, 0.018, [[-0.82, -0.96], [0, -0.88], [0.82, -0.96]]);
              for (const k of [0, 1, 2]) {
                const cx = -0.52 + k * 0.52;
                const top = -0.9 + Math.abs(k - 1) * -0.025;
                const sheet: Area = [cx - 0.22, top, cx + 0.22, top + 0.66];
                waxed(p, (c) => {
                  c.moveTo(cx - 0.22, top);
                  c.lineTo(cx + 0.22, top);
                  c.quadraticCurveTo(cx + 0.26, top + 0.4, cx + 0.22, top + 0.62 + (k % 2) * 0.05);
                  c.quadraticCurveTo(cx, top + 0.7, cx - 0.2, top + 0.62);
                  c.quadraticCurveTo(cx - 0.18, top + 0.3, cx - 0.22, top);
                }, own[0] < waxPlans ? wrap(plan + k * 4, PLANS.length) : 0, k % 2 ? blue : brown, sheet, 9, 0.165);
                for (const s of [-1, 1]) p.box(gold, cx + s * 0.16 - 0.018, top - 0.05, 0.036, 0.09, 0.01, 0.01);
              }
            });
            if (here) {
              actor(pen, person(0), { ...STANCES.reach, mood: 'smile' }, at(-0.8), y + 0.1, 0.82, flip);
              actor(pen, young(look, person(1, ['none', 'bow'])), { ...STANCES.run, mood: 'laugh' }, at(0.26), y + 0.14, 0.56, flip);
            }
          });
        } else {
          const split = story === 2 ? 0.22 : story === 0 ? 0.55 : 0.02;
          acts.push(() => {
            frame(split, (q) => {
              if (story !== 0) return;
              // Beside the plan: calm water without a plan, and in it the fish
              const calm: readonly Dot[] = [[-0.6, -0.72], [-0.2, -0.8], [0.14, -0.6], [0.16, -0.34], [-0.16, -0.18], [-0.6, -0.26]];
              q.clip((c) => c.rect(-0.54, -0.9, 1.1, 0.78), () => {
                q.form(dye, (c) => traceSmooth(c, calm), 0.025, wax);
                waxFish(q, wax, dye, -0.18, -0.48, 0.22, 0.12);
                for (const [bx, by2, r] of [[0.06, -0.62, 0.02], [0.09, -0.68, 0.013], [-0.44, -0.62, 0.02]]) q.disc(wax, bx, by2, r);
              });
            });
            if (!here) return;
            const wear = person(0);
            if (story === 0) {
              stove(-0.98);
              draws(wear, -0.66, 'open', -0.62);
              actor(pen, person(1), { ...STANCES.point, mood: 'laugh' }, at(1.0), y + 0.1, 0.8, !flip);
            } else if (story === 2) {
              // Slowly. Do not breathe
              stove(-1.02);
              draws({ ...wear, animal: undefined, hat: pick(['none', 'band', 'scarf'], own[6]) }, -0.68, 'shut', -0.6, { head: (h) => h.ball(single ? by(0.85) : near(look, 5, 0.6), 0.62, 0.62, 0.17, 0.22, -0.5, 0.05) });
            } else {
              // Two ends of one line
              draws(wear, -0.66, 'smile', -0.66);
              stool(0.96);
              actor(pen, person(1), { ...STANCES.sit, neck: [0.02, -0.6], hands: [[0.16, -0.36], [0.34, -0.5]], mood: 'smile' }, at(0.96), y + 0.06, 0.78, !flip, { held: [null, tool] });
            }
          });
        }
      }
      for (const act of acts) act();
    }
    ctx.restore();
  },
};
