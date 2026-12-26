import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'corridorWidth', label: 'Corridor Width', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'doors', label: 'Doors', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'ghosts', label: 'Ghosts', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

type Area = readonly [number, number, number, number];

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

// ── Ornament ─────────

type Print = 'plain' | 'stripes' | 'bars' | 'checks' | 'dots' | 'zigzag' | 'diamonds' | 'waves' | 'scales' | 'stars' | 'flowers' | 'tartan' | 'crosses' | 'rings';
const PRINTS: readonly Print[] = ['stripes', 'dots', 'zigzag', 'checks', 'diamonds', 'scales', 'bars', 'stars', 'waves', 'flowers', 'rings', 'tartan', 'crosses'];

const starTrace = (c: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  for (let i = 0; i < points * 2; i++) {
    const [px, py] = polar(i % 2 ? r * inner : r, turn + (i / points) * Math.PI, x, y);
    if (i) c.lineTo(px, py);
    else c.moveTo(px, py);
  }
  c.closePath();
};

/** Fills an area with ornament in one colour. Clip it first. The parts never get finer than some pixels. */
function printArea(pen: Pen, print: Print, [x0, y0, x1, y1]: Area, color: string, size: number, second = color) {
  if (print === 'plain') return;
  const { ctx, pixel } = pen;
  const g = Math.max(size, 6 / pixel);
  const [cols, rows] = [Math.ceil((x1 - x0) / g) + 1, Math.ceil((y1 - y0) / g) + 1];
  if (cols * rows > 6000) return;
  const each = (draw: (x: number, y: number, i: number, j: number) => void, fill = color) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) draw(x0 + (i + 0.5) * g, y0 + (j + 0.5) * g, i, j);
    ctx.fill();
  };
  const lines = (width: number, trace: (x: number, y: number, i: number) => void, upright: boolean, tone = color) => pen.stroke(tone, width, () => {
    for (let i = 0; i < (upright ? cols : rows); i++) trace(x0 + (i + 0.5) * g, y0 + (i + 0.5) * g, i);
  });
  if (print === 'stripes') for (let i = 0; i < cols; i++) pen.flat(i % 2 ? second : color, x0 + (i + 0.25) * g, y0, g * 0.5, y1 - y0);
  else if (print === 'bars') for (let j = 0; j < rows; j++) pen.flat(j % 2 ? second : color, x0, y0 + (j + 0.25) * g, x1 - x0, g * 0.5);
  else if (print === 'checks') each((x, y, i, j) => { if ((i + j) % 2) ctx.rect(x - g / 2, y - g / 2, g, g); });
  else if (print === 'dots') each((x, y, i, j) => {
    const cx = x + (j % 2 ? g / 2 : 0);
    ctx.moveTo(cx + g * 0.26, y);
    ctx.arc(cx, y, g * 0.26, 0, TAU);
  });
  else if (print === 'zigzag' || print === 'waves') lines(g * 0.3, (_, y) => {
    ctx.moveTo(x0, y);
    for (let k = 1; k <= cols * 2; k++) {
      const [x, up] = [x0 + (k * g) / 2, k % 2 ? -g * 0.42 : 0];
      if (print === 'zigzag') ctx.lineTo(x, y + up);
      else ctx.quadraticCurveTo(x - g / 4, y + (k % 2 ? -g * 0.34 : g * 0.34), x, y);
    }
  }, false);
  else if (print === 'diamonds') each((x, y, _, j) => {
    const cx = x + (j % 2 ? g / 2 : 0);
    ctx.moveTo(cx, y - g * 0.5);
    ctx.lineTo(cx + g * 0.34, y);
    ctx.lineTo(cx, y + g * 0.5);
    ctx.lineTo(cx - g * 0.34, y);
    ctx.closePath();
  });
  else if (print === 'scales') pen.stroke(color, g * 0.14, () => {
    for (let j = 0; j < rows * 2; j++) for (let i = 0; i <= cols; i++) {
      const [cx, cy] = [x0 + (i + (j % 2) * 0.5) * g, y0 + (j * g) / 2];
      ctx.moveTo(cx + g / 2, cy);
      ctx.arc(cx, cy, g / 2, 0, Math.PI);
    }
  });
  else if (print === 'stars') each((x, y, _, j) => starTrace(ctx, x + (j % 2 ? g / 2 : 0), y, g * 0.42));
  else if (print === 'rings') pen.stroke(color, g * 0.15, () => {
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const [cx, cy] = [x0 + (i + 0.5 + (j % 2) * 0.5) * g, y0 + (j + 0.5) * g];
      ctx.moveTo(cx + g * 0.3, cy);
      ctx.arc(cx, cy, g * 0.3, 0, TAU);
    }
  });
  else if (print === 'flowers') {
    each((x, y, _, j) => {
      const cx = x + (j % 2 ? g / 2 : 0);
      for (let k = 0; k < 5; k++) {
        const [px, py] = polar(g * 0.22, (k / 5) * TAU, cx, y);
        ctx.moveTo(px + g * 0.15, py);
        ctx.arc(px, py, g * 0.15, 0, TAU);
      }
    });
    each((x, y, _, j) => {
      const cx = x + (j % 2 ? g / 2 : 0);
      ctx.moveTo(cx + g * 0.11, y);
      ctx.arc(cx, y, g * 0.11, 0, TAU);
    }, second === color ? pen.look.pale : second);
  } else if (print === 'tartan') {
    for (let i = 0; i < cols; i++) pen.flat(withAlpha(color, 0.55), x0 + (i + 0.2) * g, y0, g * 0.42, y1 - y0);
    for (let j = 0; j < rows; j++) pen.flat(withAlpha(color, 0.55), x0, y0 + (j + 0.2) * g, x1 - x0, g * 0.42);
  } else if (print === 'crosses') pen.stroke(color, g * 0.16, () => {
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const [cx, cy, r] = [x0 + (i + 0.5 + (j % 2) * 0.5) * g, y0 + (j + 0.5) * g, g * 0.22];
      ctx.moveTo(cx - r, cy - r);
      ctx.lineTo(cx + r, cy + r);
      ctx.moveTo(cx + r, cy - r);
      ctx.lineTo(cx - r, cy + r);
    }
  });
}

/** An outline with ornament inside */
function printed(pen: Pen, base: string, trace: (c: Ctx) => void, area: Area, print: Print, color: string, size: number, second = color) {
  pen.form(base, trace);
  pen.clip(trace, () => printArea(pen, print, area, color, size, second));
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

/** The palette's colour closest to a hue, with one brightness for light palettes and one for dark ones */
const toner = (look: Look) => (hue: number, day: number, dark = day) => near(look, hue, look.night ? dark : day);

/** Dots of an even size along a line */
function dotted(pen: Pen, color: string, points: readonly Dot[], size: number, gap: number) {
  const spots = sampleLimb(points, [0], 14);
  let left = 0;
  pen.ctx.fillStyle = color;
  pen.ctx.beginPath();
  for (let i = 1; i < spots.length; i++) {
    const [a, b] = [spots[i - 1], spots[i]];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (; left < long; left += gap) {
      const [x, y] = [mix(a[0], b[0], left / long), mix(a[1], b[1], left / long)];
      pen.ctx.moveTo(x + size, y);
      pen.ctx.arc(x, y, size, 0, TAU);
    }
    left -= long;
  }
  pen.ctx.fill();
}

/** A five-petalled flower */
function bloom(pen: Pen, petal: string, heart: string, x: number, y: number, r: number, petals = 6, turn = 0) {
  pen.form(petal, (c) => {
    for (let i = 0; i < petals; i++) {
      const [px, py] = polar(r * 0.62, (i / petals) * TAU + turn, x, y);
      c.moveTo(px + r * 0.42, py);
      c.arc(px, py, r * 0.42, 0, TAU);
    }
  });
  pen.disc(petal, x, y, r * 0.6);
  pen.ball(heart, x, y, r * 0.3, undefined, 0, pen.rim * 0.5);
}

/** Middle of the hole in the vault */
const HOLE = -1.09;

/** The sun is the same for everybody: so far a beam moves aside for each unit it falls */
const SLOPE = 0.46;

/** Where the beam through the hole of a bay has got to at this height */
const along = (y: number) => (y - HOLE) * SLOPE;

/**
 * The hotel is a maze from above: every crossing has a way on to the right or up, so one can walk from any door to any
 * other. The walls look towards us; below them runs the carpet.
 */
const WIDE = 2.5;
const HIGH = 2.12;
const WALL = 0.84;

interface Hotel {
  look: Look;
  line: string;
  top: string;
  papers: readonly (readonly [string, string])[];
  floor: string;
  carpets: readonly (readonly [string, string, string])[];
  doors: readonly string[];
  gold: string;
  wood: string;
  sheet: string;
  glow: string;
  cheek: string;
  cloths: readonly string[];
}

type Face = 'smile' | 'oh' | 'shy' | 'sleep' | 'laugh' | 'lost';

/** A round friendly ghost, 0.75 high, floats over y = 0 */
function ghost(pen: Pen, { look, sheet, line, cheek }: Hotel, mood: Face, hands: readonly [Dot, Dot], way = 1, hold?: (pen: Pen) => void) {
  pen.disc(withAlpha(line, 0.2), 0, 0.02, 0.2, 0.05);
  const body = (c: Ctx) => {
    c.moveTo(-0.23, -0.12);
    c.bezierCurveTo(-0.32, -0.42, -0.28, -0.78, 0, -0.78);
    c.bezierCurveTo(0.28, -0.78, 0.32, -0.42, 0.23, -0.12);
    c.quadraticCurveTo(0.19, 0.0, 0.12, -0.08);
    c.quadraticCurveTo(0.06, -0.14, 0.02, -0.06);
    c.quadraticCurveTo(-0.03, 0.02, -0.08, -0.06);
    c.quadraticCurveTo(-0.13, -0.13, -0.17, -0.06);
    c.quadraticCurveTo(-0.21, -0.02, -0.23, -0.12);
    c.closePath();
  };
  pen.limb(sheet, [[-0.2, -0.4], [(hands[0][0] - 0.2) / 2, hands[0][1] * 0.5 - 0.17], hands[0]], [0.06, 0.055, 0.05]);
  pen.form(sheet, body);
  pen.clip(body, () => pen.blob(deep(look, sheet, 0.13), [[0.3, -0.9], [0.4, -0.3], [0.24, 0.1], [-0.3, 0.06], [0.06, -0.12], [0.18, -0.42]], 0));
  pen.at(way * 0.05, -0.52, 1, (p) => {
    for (const s of [-1, 1]) {
      if (mood === 'sleep' || mood === 'shy') p.arc(line, 0.024, s * 0.085, -0.01, 0.036, 0.1, Math.PI - 0.1);
      else if (mood === 'laugh') p.arc(line, 0.026, s * 0.085, 0.015, 0.036, Math.PI + 0.1, TAU - 0.1);
      else { p.disc(line, s * 0.085, 0, 0.03, 0.045); p.disc(look.pale, s * 0.085 + 0.009, -0.016, 0.011); }
      p.disc(cheek, s * 0.155, 0.065, 0.036, 0.024);
      if (mood === 'lost') p.line(line, 0.018, [s * 0.05, -0.09], [s * 0.12, -0.065]);
    }
    if (mood === 'oh' || mood === 'lost') p.disc(line, 0, 0.09, 0.022, 0.03);
    else if (mood === 'laugh') p.form(line, (c) => { c.arc(0, 0.06, 0.05, 0, Math.PI); c.closePath(); }, 0);
    else p.arc(line, 0.02, 0, 0.055, 0.034, 0.2, Math.PI - 0.2);
  });
  if (hold) pen.at(hands[1][0], hands[1][1], 1, hold);
  pen.limb(sheet, [[0.2, -0.38], [(hands[1][0] + 0.2) / 2, hands[1][1] * 0.5 - 0.15], hands[1]], [0.06, 0.055, 0.05]);
}

function suitcase(pen: Pen, hotel: Hotel, x: number, y: number, w: number, k: number) {
  const color = hotel.cloths[wrap(k, hotel.cloths.length)];
  pen.stroke(hotel.line, 0.03, (c) => c.arc(x + w / 2, y - w * 0.68, w * 0.16, Math.PI, TAU));
  pen.box(color, x, y - w * 0.68, w, w * 0.68, 0.03);
  for (const t of [0.2, 0.74]) pen.flat(hotel.gold, x + w * t, y - w * 0.67, w * 0.08, w * 0.66);
}

function door(pen: Pen, hotel: Hotel, x: number, k: number, open = false) {
  const { look, doors, gold, line } = hotel;
  const color = doors[wrap(k, doors.length)];
  pen.box(gold, x - 0.23, -0.7, 0.46, 0.7, [0.08, 0.08, 0, 0], 0.014);
  if (open) {
    pen.box(line, x - 0.18, -0.65, 0.36, 0.65, [0.05, 0.05, 0, 0], 0);
    pen.facet(color, [x - 0.18, -0.65], [x - 0.3, -0.58], [x - 0.3, 0.08], [x - 0.18, 0]);
    return;
  }
  pen.box(color, x - 0.18, -0.65, 0.36, 0.65, [0.05, 0.05, 0, 0], 0.012);
  if (pen.pixel > 42) {
    for (const y of [-0.36, -0.06]) for (const s of [-1, 1]) pen.box(light(look, color, 0.2), x + s * 0.085 - 0.06, y - 0.2, 0.12, 0.2, 0.015, 0);
    pen.at(x, -0.6, 1, (p) => (k % 2 ? p.form(gold, (c) => starTrace(c, 0, 0, 0.03), 0) : p.disc(gold, 0, 0, 0.022)));
  }
  pen.disc(gold, x + 0.13, -0.3, 0.024);
}

/** A picture, or a lamp */
function lamp(pen: Pen, { gold, glow, line }: Hotel, x: number) {
  pen.form(withAlpha(glow, 0.4), (c) => { c.moveTo(x - 0.07, -0.62); c.lineTo(x - 0.27, 0); c.lineTo(x + 0.27, 0); c.lineTo(x + 0.07, -0.62); c.closePath(); }, 0);
  pen.limb(gold, [[x, -0.42], [x, -0.52]], [0.018]);
  pen.poly(glow, [[x - 0.1, -0.5], [x + 0.1, -0.5], [x + 0.06, -0.66], [x - 0.06, -0.66]], 0.014);
  pen.disc(line, x, -0.42, 0.02);
}

// ── Encounters. The wall stands at y = 0, the carpet runs from there to y = 1; the figures stand around y = 0.55. ─────────

interface Meet {
  hotel: Hotel;
  k: number;
  own: readonly number[];
  who: (i: number) => Wear;
  here: boolean;
  room: number;
}
const FOLK = 0.84;
const folk = (pen: Pen, wear: Wear, x: number, y: number, pose: Pose, extra: Extras = {}, mirror = false, size = FOLK) => {
  pen.disc(withAlpha(pen.look.ink, 0.18), x, y + 0.01, 0.17, 0.04);
  pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), 0, mirror, 0.018);
};
const spook = (pen: Pen, m: Meet, x: number, y: number, mood: Face, hands: readonly [Dot, Dot], size = 1, mirror = false, hold?: (pen: Pen) => void) => {
  if (m.here) pen.at(x, y, size * 1.04, (p) => ghost(p, m.hotel, mood, hands, 1, hold), 0, mirror, 0.018);
};

const MEETS: readonly ((pen: Pen, m: Meet) => void)[] = [
  // Asks a guest for the way
  (pen, m) => {
    const { look, line } = m.hotel;
    spook(pen, m, -0.36, 0.56, 'lost', [[-0.3, -0.5], [0.36, -0.34]], 1.06, false, (p) => {
      p.poly(look.pale, [[-0.08, -0.12], [0.06, -0.16], [0.2, -0.12], [0.2, 0.12], [0.06, 0.08], [-0.08, 0.12]]);
      p.curve(line, 0.014, [[-0.03, 0.04], [0.04, -0.08], [0.1, 0.02], [0.15, -0.06]]);
    });
    folk(pen, m.who(0), 0.42, 0.6, posed('point', { hands: [[-0.16, -0.5], [0.34, -0.8]], mood: 'open' }), {}, false);
  },
  // Breakfast through the wall
  (pen, m) => {
    const { gold, look, wood, cloths } = m.hotel;
    if (m.here) {
      for (const r of [0.44, 0.37]) pen.stroke(withAlpha(look.pale, 0.7), 0.022, (c) => c.ellipse(-0.4, -0.4, r * 0.8, r, 0, 0, TAU));
      pen.at(-0.4, 0.06, 1.0, (p) => p.clip((c) => c.rect(-1, -2, 2, 2.06), () => ghost(p, m.hotel, 'laugh', [[0.36, -0.2], [0.44, -0.26]])), 0, false, 0.018);
    }
    pen.at(0.26, 0.5, 1, (p) => {
      for (const x of [-0.26, 0.26]) { p.limb(gold, [[x, -0.02], [x, -0.44]], [0.018]); p.ball(look.ink, x, 0.01, 0.04); }
      p.box(wood, -0.3, -0.16, 0.6, 0.05, 0.01);
      p.box(look.pale, -0.32, -0.46, 0.64, 0.12, 0.02);
      p.form(gold, (c) => { c.arc(-0.1, -0.47, 0.15, Math.PI, TAU); c.closePath(); });
      p.ball(gold, -0.1, -0.635, 0.025);
      p.box(cloths[wrap(m.k, cloths.length)], 0.1, -0.6, 0.12, 0.13, 0.03);
      p.stroke(cloths[wrap(m.k, cloths.length)], 0.024, (c) => c.arc(0.23, -0.54, 0.035, -1.4, 1.4));
      for (const x of [0.13, 0.19]) p.curve(look.pale, 0.016, [[x, -0.63], [x + 0.025, -0.68], [x, -0.74]]);
    });
  },
  // Two shy ones wait for the lift
  (pen, m) => {
    const { gold, line, look, doors, glow } = m.hotel;
    pen.box(gold, -0.36, -0.76, 0.72, 0.76, 0.03);
    for (const s of [-1, 1]) pen.box(light(look, doors[wrap(m.k, doors.length)], 0.3), s > 0 ? 0.01 : -0.3, -0.6, 0.29, 0.6, 0.01);
    pen.form(look.pale, (c) => { c.arc(0, -0.62, 0.11, Math.PI, TAU); c.closePath(); }, 0.014);
    pen.line(line, 0.02, [0, -0.62], polar(0.09, Math.PI * (1.2 + m.own[2] * 0.6), 0, -0.62));
    pen.ball(glow, 0.46, -0.34, 0.04);
    spook(pen, m, -0.3, 0.52, 'shy', [[-0.12, -0.24], [-0.02, -0.24]], 0.94);
    spook(pen, m, 0.32, 0.56, 'shy', [[-0.12, -0.24], [-0.02, -0.24]], 0.84, true);
  },
  // The porter has given up and moved in
  (pen, m) => {
    const { gold, wood, cloths, glow } = m.hotel;
    suitcase(pen, m.hotel, -0.72, 0.42, 0.42, m.k);
    suitcase(pen, m.hotel, -0.68, 0.14, 0.34, m.k + 1);
    const chair = cloths[wrap(m.k + 2, cloths.length)];
    pen.box(chair, -0.2, -0.14, 0.54, 0.64, 0.1);
    const porter: Wear = { ...m.who(0), hat: 'cap', hatColor: cloths[wrap(m.k, cloths.length)], legs: 'trousers' };
    folk(pen, porter, 0.04, 0.58, posed('sit', { hip: [0, -0.32], neck: [0, -0.62], hands: [[0.2, -0.46], [0.16, -0.4]], feet: [[0.2, 0], [0.28, 0]], mood: 'shut' }), { held: [null, (h) => { h.box(gold, -0.03, -0.09, 0.1, 0.1, 0.02); }] });
    pen.box(chair, -0.26, 0.24, 0.16, 0.3, 0.05);
    pen.limb(gold, [[0.6, 0.52], [0.6, -0.24]], [0.02]);
    pen.poly(glow, [[0.42, -0.2], [0.78, -0.2], [0.7, -0.46], [0.5, -0.46]]);
    pen.box(wood, 0.46, 0.5, 0.28, 0.05, 0.02);
  },
  // Sleeps in the laundry
  (pen, m) => {
    const { look, cloths, gold, line, sheet } = m.hotel;
    for (const x of [-0.7, -0.14]) pen.ball(line, x, 0.54, 0.05);
    spook(pen, m, -0.44, 0.42, 'sleep', [[-0.32, -0.2], [0.32, -0.2]], 0.98);
    pen.poly(cloths[wrap(m.k, cloths.length)], [[-0.86, -0.04], [0.02, -0.04], [-0.06, 0.48], [-0.78, 0.48]]);
    for (const [i, x] of [-0.78, -0.5, -0.2].entries()) pen.blob(i % 2 ? look.pale : light(look, sheet, 0.3), [[x - 0.06, 0.02], [x + 0.04, -0.12], [x + 0.2, -0.04], [x + 0.16, 0.12], [x + 0.02, 0.16]]);
    pen.line(gold, 0.04, [-0.86, -0.04], [0.02, -0.04]);
    folk(pen, { ...m.who(0), hat: 'scarf' }, 0.46, 0.6, posed('push', { hands: [[0.36, -0.52], [0.38, -0.48]], mood: 'open' }), {}, true);
  },
  // Goes in a circle with a candle
  (pen, m) => {
    const { gold, look, glow } = m.hotel;
    spook(pen, m, -0.38, 0.54, 'oh', [[-0.3, -0.16], [0.36, -0.46]], 1.1, false, (p) => {
      p.disc(withAlpha(glow, 0.4), 0.02, -0.2, 0.2);
      p.box(look.pale, -0.02, -0.14, 0.07, 0.15, 0.01);
      p.blob(gold, [[0.015, -0.28], [0.05, -0.2], [0.015, -0.15], [-0.02, -0.2]], 0.01);
      p.box(gold, -0.07, 0, 0.17, 0.035, 0.015);
    });
    spook(pen, m, 0.4, 0.58, 'smile', [[-0.32, -0.6], [0.3, -0.18]], 0.76);
    dotted(pen, look.pale, Array.from({ length: 9 }, (_, i) => polar(0.3, 0.5 + i * 0.3, 0.02, 0.62)).map(([x, y]): Dot => [x, 0.62 + (y - 0.62) * 0.4]), 0.018, 0.09);
  },
  // Checks in with luggage
  (pen, m) => {
    const { cloths, gold } = m.hotel;
    folk(pen, { ...m.who(0), hat: 'cap', hatColor: cloths[wrap(m.k + 1, cloths.length)] }, -0.5, 0.58, posed('carry', { face: 0, hands: [[-0.16, -0.94], [0.16, -0.94]] }), { head: (h) => { for (const [i, [w, y]] of [[1.9, -1.0], [1.4, -2.0], [0.9, -2.7]].entries()) { h.box(cloths[wrap(m.k + i, cloths.length)], -w / 2 + (i - 1) * 0.1, y - 0.86, w, 0.86, 0.12); h.flat(gold, -w * 0.2, y - 0.84, 0.14, 0.82); } } });
    spook(pen, m, 0.32, 0.56, 'laugh', [[-0.3, -0.56], [0.32, -0.5]], 1.06);
  },
  // A guest in pyjamas, and somebody under the same blanket
  (pen, m) => {
    folk(pen, { ...m.who(0), legs: 'trousers', cloth: 2 }, -0.38, 0.6, posed('walk', { mood: 'sleep', hands: [[0.28, -0.62], [0.3, -0.56]] }));
    spook(pen, m, 0.34, 0.54, 'oh', [[-0.28, -0.62], [0.28, -0.62]], 1.04, true);
  },
];

/** Somebody sleeps behind the wall. The room has its back wall at y = 0. */
function bedroom(pen: Pen, m: Meet, w: number) {
  const { look, cloths, gold, wood, glow, papers } = m.hotel;
  const quilt = cloths[wrap(m.k, cloths.length)];
  const mark = distinct(quilt, [cloths[wrap(m.k + 2, cloths.length)], look.pale, look.ink], 70);
  const night = lerpColor(look.ink, papers[0][1], 0.3);
  pen.box(night, -w * 0.4, -0.66, w * 0.3, 0.42, 0.02);
  pen.disc(glow, -w * 0.22, -0.52, 0.06);
  pen.line(gold, 0.024, [-w * 0.25, -0.66], [-w * 0.25, -0.24]);
  const x0 = -w * 0.02;
  pen.box(wood, x0 - 0.05, -0.34, 0.6, 0.5, [0.14, 0.14, 0, 0]);
  pen.box(look.pale, x0, -0.06, 0.5, 0.9, 0.05);
  pen.box(light(look, quilt, 0.5), x0 + 0.06, -0.03, 0.38, 0.22, 0.08);
  if (m.room % 3 === 1 && m.here) pen.at(x0 + 0.25, 0.5, 0.86, (p) => ghost(p, m.hotel, 'sleep', [[-0.22, -0.3], [0.22, -0.3]]), 0, false, 0.02);
  else { const wear = m.who(3); pen.at(x0 + 0.25, 0.08, 0.125, (p) => drawHead(p, wear, 0, 'sleep'), 0, false, 0.12); }
  printed(pen, quilt, (c) => { c.moveTo(x0 - 0.03, 0.26); c.quadraticCurveTo(x0 + 0.25, 0.19, x0 + 0.53, 0.26); c.lineTo(x0 + 0.54, 0.86); c.lineTo(x0 - 0.04, 0.86); c.closePath(); }, [x0 - 0.06, 0.16, x0 + 0.58, 0.9], PRINTS[wrap(m.k, PRINTS.length)], mark, 0.13, gold);
  pen.ball(cloths[wrap(m.k + 1, cloths.length)], -w * 0.27, 0.56, 0.21, 0.13);
  for (const x of [-0.32, -0.22]) pen.ball(cloths[wrap(m.k + 3, cloths.length)], w * x, 0.52, 0.04, 0.06);
}

/** Motifs along the carpet, half a unit apart */
function runner(pen: Pen, hotel: Hotel, k: number, x: number, y: number, long: number, wide: number, down: boolean) {
  const { look } = hotel;
  const [base, mark, edge] = hotel.carpets[wrap(k, hotel.carpets.length)];
  pen.at(x, y, 1, (p) => {
    const h = wide / 2;
    p.flat(base, -0.01, -h, long + 0.02, wide);
    for (const s of [-1, 1]) p.flat(edge, -0.01, s * h * 0.84 - wide * 0.045, long + 0.02, wide * 0.09);
    if (pen.pixel < 16) return;
    const step = 0.25;
    const n = Math.round(long / step);
    for (let i = 0; i < n; i++) {
      const cx = ((i + 0.5) / n) * long;
      const kind = wrap(k, 4);
      if (kind === 0) p.facet(mark, [cx - 0.115, 0], [cx, -h * 0.62], [cx + 0.115, 0], [cx, h * 0.62]);
      else if (kind === 1) { p.disc(mark, cx, 0, 0.085); p.disc(base, cx, 0, 0.036); for (const s of [-1, 1]) p.disc(mark, cx + 0.12, s * h * 0.5, 0.032); }
      else if (kind === 2) p.poly(mark, [[cx - 0.12, -h * 0.62], [cx, -h * 0.62], [cx + 0.12, 0], [cx, h * 0.62], [cx - 0.12, h * 0.62], [cx, 0]], 0);
      else { p.facet(mark, [cx - 0.12, -h * 0.62], [cx, 0], [cx + 0.12, -h * 0.62], [cx, -h * 0.4]); p.facet(mark, [cx - 0.12, h * 0.62], [cx, 0], [cx + 0.12, h * 0.62], [cx, h * 0.4]); p.disc(look.pale, cx + 0.12, 0, 0.03); }
    }
  }, down ? Math.PI / 2 : 0);
}

// scheme-mode: semantic — carpets and doors take the strong colours, walls a quiet one, the ghosts stay pale
export const hotelCorridorGhosts: PatternGenerator = {
  name: 'hotel-corridor-ghosts',
  displayName: 'Hotel Corridor Ghosts',
  description:
    'The corridors of the old hotel never end, and the ghosts are lost as well: one asks a guest for the way, one pushes breakfast through a wall, two shy ones wait for the lift, and a porter has given up and moved in.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const corridorWidth = getParam(options, paramDefs, 'corridorWidth');
    const doors = getParam(options, paramDefs, 'doors');
    const ghosts = getParam(options, paramDefs, 'ghosts');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.235, 42);
    const [slideX, slideY, firstMeet, firstCloth] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.017);
    const tone = toner(look);

    const solo = (level: number) => toned(look, brights[0], level);
    const paper = (hue: number, day: number, dark: number, level: number): readonly [string, string] => {
      const base = single ? solo(night ? level * 0.56 : level) : night ? tone(hue, day, dark) : lerpColor(tone(hue, day, dark), pale, 0.15);
      return [base, light(look, base, night ? 0.14 : 0.36)];
    };
    const hotel: Hotel = {
      look,
      line: ink,
      top: single ? solo(night ? 0.16 : 0.36) : lerpColor(ink, near(look, 270, 0.4), night ? 0.24 : 0.52),
      papers: [paper(165, 0.76, 0.42, 0.76), paper(46, 0.86, 0.46, 0.84), paper(345, 0.8, 0.42, 0.7), paper(205, 0.76, 0.42, 0.8)],
      floor: single ? solo(night ? 0.26 : 0.9) : night ? tone(28, 0.7, 0.32) : lerpColor(tone(32, 0.8, 0.32), pale, 0.45),
      carpets: single
        ? [[solo(0.42), solo(0.72), solo(0.84)], [solo(0.54), pale, solo(0.3)], [solo(0.34), solo(0.64), solo(0.8)]]
        : [[near(look, 5, 0.5), near(look, 44, 0.78), near(look, 44, 0.8)], [near(look, 215, 0.42), near(look, 25, 0.72), pale], [near(look, 150, 0.4), near(look, 48, 0.8), near(look, 345, 0.7)], [near(look, 320, 0.44), near(look, 48, 0.82), near(look, 5, 0.6)]],
      doors: single ? [0.4, 0.62, 0.3, 0.76].map(solo) : [near(look, 5, 0.52), near(look, 210, 0.48), near(look, 44, 0.72), near(look, 150, 0.44), near(look, 330, 0.58), near(look, 280, 0.46), near(look, 24, 0.6), near(look, 185, 0.6)],
      gold: single ? solo(0.8) : near(look, 44, 0.76),
      wood: single ? solo(0.34) : near(look, 24, 0.42),
      sheet: single ? pale : lerpColor(pale, near(look, 210, 0.9), 0.12),
      glow: single ? solo(0.92) : near(look, 52, 0.86),
      cheek: single ? solo(0.6) : withAlpha(near(look, 350, 0.62), 0.7),
      cloths: single ? [0.7, 0.42, 0.84, 0.56].map(solo) : [near(look, 330, 0.64), near(look, 44, 0.76), near(look, 200, 0.56), near(look, 150, 0.5), near(look, 15, 0.6), near(look, 280, 0.56)],
    };
    const { floor, top, papers, line, wood } = hotel;

    const way = 0.98 * corridorWidth;
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH + 0.4];
    const [c0, c1] = span(halfX, offX, WIDE);
    const [r0, r1] = span(halfY, offY, HIGH);
    interface Node { x: number; y: number; own: number[]; right: boolean; up: boolean; k: number; col: number; row: number }
    const nodes = new Map<string, Node>();
    for (let row = r0; row <= r1 + 1; row++) for (let col = c0 - 1; col <= c1; col++) {
      const own = rolls(cellAt(col, row), 12);
      const first = own[0] < 0.6;
      nodes.set(`${col} ${row}`, { x: offX + col * WIDE, y: offY + row * HIGH, own, right: first || own[1] < 0.22, up: !first || own[1] > 0.84, k: col * 3 + row * 5 + Math.floor(firstCloth * 40), col, row });
    }
    const link = WIDE - way;
    pen.flat(top, -halfX, -halfY, halfX * 2, halfY * 2);
    if (unit > 40) { // Tiles on top of the walls
      ctx.strokeStyle = light(look, top, 0.12);
      ctx.lineWidth = 0.014;
      ctx.beginPath();
      for (let x = -halfX; x < halfX + halfY * 2; x += 0.3) { ctx.moveTo(x, -halfY); ctx.lineTo(x - halfY * 2, halfY); }
      ctx.stroke();
    }

    /** One stretch of wall that looks at us, with its foot at `foot` */
    const wallAt = (x: number, foot: number, w: number, k: number) => {
      const [base, stripe] = papers[wrap(k, papers.length)];
      pen.flat(base, x - 0.005, foot - WALL, w + 0.01, WALL);
      const n = Math.max(1, Math.round(w / 0.2));
      if (unit > 24) for (let i = 0; i < n; i++) pen.flat(stripe, x + ((i + 0.25) / n) * w, foot - WALL, (w / n) * 0.42, WALL * 0.72);
      pen.flat(wood, x - 0.005, foot - 0.07, w + 0.01, 0.07);
      pen.flat(light(look, base, 0.5), x - 0.005, foot - WALL, w + 0.01, 0.05);
    };

    for (const node of nodes.values()) { // Floors and walls
      const { x, y, right, up, k, row } = node;
      const [left, foot] = [x - way / 2, y - way / 2];
      pen.flat(floor, left, foot, way, way);
      if (right) pen.flat(floor, x + way / 2 - 0.01, foot, link + 0.02, way);
      if (up) pen.flat(floor, left, y - HIGH + way / 2 - 0.01, way, HIGH - way + 0.02);
      if (!up) wallAt(left, foot, way, row);
      if (right) wallAt(x + way / 2, foot, link, row);
      else { // A room behind walls
        const [rx, w] = [x + way / 2 + 0.13, link - 0.26];
        pen.flat(light(look, floor, night ? 0.1 : 0.4), rx, foot, w, way - 0.1);
        wallAt(rx, foot, w, k + 1);
        pen.stroke(line, 0.02, (c) => c.rect(rx, foot - WALL, w, WALL + way - 0.1));
      }
    }
    const soft = way * 0.62;
    for (const { x, y, right, up, row, col } of nodes.values()) { // Carpets, one for each floor, and others for the stairs between them
      if (up) runner(pen, hotel, col + 1, x, y - HIGH + soft / 2 - 0.02, HIGH - soft + 0.04, soft, true);
      if (right) runner(pen, hotel, row, x + soft / 2, y, WIDE - soft, soft, false);
    }
    for (const { x, y, row } of nodes.values()) {
      const [base, mark, edge] = hotel.carpets[wrap(row, hotel.carpets.length)];
      pen.flat(base, x - soft / 2, y - soft / 2, soft, soft);
      pen.stroke(edge, soft * 0.09, (c) => c.rect(x - soft * 0.42, y - soft * 0.42, soft * 0.84, soft * 0.84));
      if (unit > 20) bloom(pen, mark, edge, x, y, soft * 0.24, 8, 0);
    }
    // Edges where a wall ends
    ctx.strokeStyle = line;
    ctx.lineWidth = 0.022;
    ctx.beginPath();
    for (const { x, y, right, up, col, row } of nodes.values()) {
      const [left, foot] = [x - way / 2, y - way / 2];
      const before = nodes.get(`${col - 1} ${row}`);
      const below = nodes.get(`${col} ${row + 1}`);
      const roof = foot - WALL;
      if (!up) { ctx.moveTo(left, roof); ctx.lineTo(left + way, roof); ctx.moveTo(left, foot); ctx.lineTo(left + way, foot); }
      if (right) { ctx.moveTo(left + way, roof); ctx.lineTo(x + WIDE - way / 2, roof); ctx.moveTo(left + way, foot); ctx.lineTo(x + WIDE - way / 2, foot); ctx.moveTo(left + way, foot + way); ctx.lineTo(x + WIDE - way / 2, foot + way); } else { ctx.moveTo(left + way, up ? foot : roof); ctx.lineTo(left + way, foot + way); }
      if (before && !before.right) { ctx.moveTo(left, up ? foot : roof); ctx.lineTo(left, foot + way); }
      if (below && !below.up) { ctx.moveTo(left, foot + way); ctx.lineTo(left + way, foot + way); }
      if (up) for (const s of [left, left + way]) { ctx.moveTo(s, y - HIGH + way / 2); ctx.lineTo(s, foot); }
    }
    ctx.stroke();

    // Doors, lamps and whoever walks there, from the back to the front
    for (const { x, y, right, up, own, k, col, row } of [...nodes.values()].sort((a, b) => a.y - b.y || a.x - b.x)) {
      const foot = y - way / 2;
      if (x > halfX + 1.2 || x < -halfX - WIDE - 0.6 || y < -halfY - 1.6 || y > halfY + 2) continue;
      const who = (i: number): Wear => wearOf(look, wearAt(col * 5 + i, row), floor, hotel.cloths);
      const m: Meet = { hotel, k, own, who, here: own[2] < ghosts, room: k };
      if (!up) {
        pen.at(x, foot, 1, (p) => (own[3] < doors ? door(p, hotel, 0, k + 3) : lamp(p, hotel, 0)));
      }
      const middle = x + WIDE / 2;
      if (!right) { pen.at(middle, foot, 1, (p) => bedroom(p, m, link - 0.26)); continue; }
      const kind = wrap(col * 3 + row + Math.floor(firstMeet * MEETS.length), MEETS.length);
      const scale = Math.min(1.08, 0.5 + corridorWidth * 0.5);
      pen.at(middle, foot, 1, (p) => {
        const busy = kind === 1 || kind === 2;
        if (!busy) {
          const two = own[3] < doors * 0.6;
          if (own[4] < doors) door(p, hotel, two ? -0.42 : 0, k, own[5] < 0.24);
          if (two) { door(p, hotel, 0.42, k + 5); lamp(p, hotel, 0); } else for (const s of [-1, 1]) lamp(p, hotel, s * 0.46);
        } else for (const s of [-1, 1]) lamp(p, hotel, s * 0.64);
      });
      pen.at(middle, foot + (way - 0.98) * 0.4, scale, (p) => MEETS[kind](p, m), 0, own[6] < 0.4 && kind !== 1);
      // Alone at the corner
      if (own[7] < ghosts * 0.62) pen.at(x, y + 0.18, 0.86, (p) => ghost(p, hotel, (['lost', 'smile', 'oh', 'sleep'] as const)[wrap(k, 4)], own[8] < 0.5 ? [[-0.34, -0.56], [0.34, -0.56]] : [[-0.32, -0.2], [0.3, -0.5]]), 0, own[9] < 0.5, 0.02);
      else if (own[7] > 0.74) folk(pen, who(4), x, y + 0.22, posed(own[8] < 0.5 ? 'walk' : 'look'), {}, own[9] < 0.5);
    }
    ctx.restore();
  },
};
