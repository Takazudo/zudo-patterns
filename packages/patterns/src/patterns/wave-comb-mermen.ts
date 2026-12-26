import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'waveSize', label: 'Wave Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'combs', label: 'Combs', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'mermen', label: 'Mermen', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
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

type Species = 'bear' | 'fox' | 'cat' | 'rabbit' | 'mouse' | 'pig' | 'lion' | 'goat' | 'sheep' | 'cow' | 'dog' | 'monkey' | 'elephant' | 'frog' | 'badger' | 'penguin' | 'owl' | 'duck' | 'croc' | 'camel' | 'horse' | 'hen' | 'mongoose' | 'mole' | 'beaver' | 'walrus';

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
  bear: 'round', beaver: 'round', monkey: 'round', badger: 'round', lion: 'round', mongoose: 'round', mouse: 'big', fox: 'point', cat: 'point', pig: 'point', horse: 'point',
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

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}/** How bright a colour is between ink (0) and pale (1) */
const levelOf = ({ ink, pale }: Look, color: string) => Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / Math.max(0.05, Math.log(lightness(pale) / lightness(ink)))));

/** At least five clear colours for cloth, all easy to tell from what lies behind */
function clothsOf(look: Look, behind: string): string[] {
  const { brights, single, pale, ink } = look;
  const base = single ? [0.5, 0.78, 0.3, 0.64, 0.9].map((level) => toned(look, brights[0], level)) : brights.length < 5 ? Array.from({ length: 6 }, (_, i) => toned(look, brights[i % brights.length], [0.56, 0.74, 0.42][Math.floor(i / brights.length) % 3])) : brights;
  return base.map((color) => {
    const own = toned(look, color, Math.max(0.42, Math.min(0.84, levelOf(look, color))));
    return distinct(behind, [own, light(look, own, 0.4), deep(look, own, 0.4), pale, ink], 60);
  });
}
const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];

/** Like `near`, but clear instead of milky: the hue keeps its strength when it gets lighter */
function vivid(look: Look, hue: number, level: number, most = 54): string {
  if (look.single) return toned(look, look.brights[0], level);
  const { h, s } = rgbToHsl(...hexToRgb(nearestHue(look.brights, hue)));
  return rgbToHex(...hslToRgb(h, Math.min(s, most), 8 + level * 86));
}

interface Sea {
  look: Look;
  line: string;
  tone: (hue: number, level: number) => string;
  cloths: readonly string[];
  foam: string;
  deepest: string;
  water: string;
  ripple: string;
}

// ── A wave is a lock of hair: strands side by side that roll in at the end ─────────

const STRANDS = 8;
const EYE: Dot = [0.55, -0.8];
const INNER = 0.16;
const STEP = 0.116;
const JOIN = 3.35;

/** Points of one strand, from the trough over the crest into the curl. `k` is 0 for the innermost. */
function strand(k: number): Dot[] {
  const r = INNER + (k + 0.5) * STEP;
  const u = (k + 0.5) / STRANDS;
  const end = polar(r, JOIN, ...EYE);
  const along: Dot = [-Math.sin(JOIN), Math.cos(JOIN)];
  const start: Dot = [-2.9, mix(0.52, -0.34, u)];
  const c1: Dot = [mix(-0.5, -1.35, u), start[1]];
  const c2: Dot = [end[0] - along[0] * 0.62, end[1] - along[1] * 0.62];
  const points: Dot[] = [];
  for (let i = 0; i < 9; i++) {
    const t = i / 9;
    const v = 1 - t;
    const at = (n: 0 | 1) => v ** 3 * start[n] + 3 * v * v * t * c1[n] + 3 * v * t * t * c2[n] + t ** 3 * end[n];
    points.push([at(0), at(1)]);
  }
  // The outer strands stop earlier, and all wind a little inwards
  const turn = mix(6.3, 3.05, u);
  const steps = Math.ceil(turn / 0.36);
  for (let i = 0; i <= steps; i++) points.push(polar(r * (1 - 0.13 * (i / steps) ** 2), JOIN + (i / steps) * turn, ...EYE));
  return points;
}
const LOCK: readonly Dot[][] = Array.from({ length: STRANDS }, (_, k) => strand(k));
/** A place on the back of the wave: the strand (0 to 7, or outside) and the point on it */
const onBack = (k: number, i: number): Dot => LOCK[Math.max(0, Math.min(STRANDS - 1, k))][i];

type Hair = 'curl' | 'plait' | 'old' | 'ship';

function bow(pen: Pen, x: number, y: number, size: number, color: string, turn = 0) {
  pen.at(x, y, size, (p) => {
    for (const s of [-1, 1]) {
      p.limb(color, [[0, 0], [s * 0.3, 0.42], [s * 0.42, 0.8]], [0.1, 0.13, 0.15]);
      p.blob(color, [[0, 0], [s * 0.42, -0.42], [s * 0.86, -0.3], [s * 0.86, 0.26], [s * 0.42, 0.3]]);
      p.line(deep(p.look, color, 0.35), 0.05, [s * 0.2, -0.04], [s * 0.56, -0.08]);
    }
    p.ball(light(p.look, color, 0.2), 0, 0, 0.18);
  }, turn, false, 0.06);
}

function foam(pen: Pen, { foam: color, look }: Sea, spots: readonly (readonly [number, number, number])[]) {
  for (const [x, y, r] of spots) pen.ball(color, x, y, r);
  for (const [x, y, r] of spots) if (r > 0.07) pen.arc(lerpColor(color, look.brights[0], 0.35), 0.022, x, y, r * 0.55, 0.5, 2.2);
}

function lock(pen: Pen, sea: Sea, blues: readonly string[], hair: Hair, ribbon: string) {
  const { line, deepest } = sea;
  // Everything under the lock is deep water
  pen.form(sea.water, (c) => {
    const back = LOCK[STRANDS - 1];
    c.moveTo(-2.9, 1.9);
    for (const point of back.slice(0, 11)) c.lineTo(...point);
    c.lineTo(EYE[0] + 0.2, EYE[1]);
    c.quadraticCurveTo(0.34, -0.12, 0.98, 0.3);
    c.lineTo(1.5, 0.52);
    c.lineTo(1.5, 1.9);
    c.closePath();
  }, 0);
  for (const [k, w] of [[0.62, 0.05], [0.84, 0.035], [1.1, 0.05]]) pen.curve(sea.ripple, w, [[-1.5 + k * 0.4, k], [-0.8, k - 0.1], [-0.1, k + 0.02], [0.5, k - 0.06]]);
  pen.disc(deepest, EYE[0] + 0.03, EYE[1] + 0.1, 0.78, 0.76);
  if (hair === 'plait') {
    // Three strands over each other all the way
    const path = [...Array.from({ length: 9 }, (_, i): Dot => between(onBack(3, i), onBack(4, i), 0.5)), ...Array.from({ length: 13 }, (_, i): Dot => polar(0.62 - i * 0.02, JOIN + i * 0.36, ...EYE))];
    const spots = sampleLimb(path, [1], 7);
    const far: number[] = [0];
    for (let i = 1; i < spots.length; i++) far.push(far[i - 1] + Math.hypot(spots[i][0] - spots[i - 1][0], spots[i][1] - spots[i - 1][1]));
    const total = far[far.length - 1];
    const count = 40;
    for (const [tint, w] of [[line, 0.5], [blues[0], 0.46]] as const) pen.curve(tint, w, path.slice(0, 15));
    for (let n = 0; n < count; n++) {
      const i = Math.max(1, far.findIndex((length) => length >= ((n + 0.5) / count) * total));
      const angle = Math.atan2(spots[i][1] - spots[i - 1][1], spots[i][0] - spots[i - 1][0]);
      const wide = 0.4 * (1 - Math.max(0, n / count - 0.5) * 1.15);
      const side = n % 2 ? 1 : -1;
      pen.at(spots[i][0], spots[i][1], 1, (p) => {
        const color = blues[1 + (n % 3)];
        p.blob(color, [[-0.2, side * wide * 0.78], [-0.08, side * wide * 1.02], [0.1, side * wide * 0.9], [0.22, side * wide * 0.3], [0.24, -side * wide * 0.24], [0.1, -side * wide * 0.3], [-0.12, side * wide * 0.2]], 0.026);
        for (const w of [0.2, 0.52]) p.curve(deep(p.look, color, 0.3), 0.02, [[-0.07, side * wide * (w + 0.26)], [0.05, side * wide * w], [0.17, -side * wide * 0.14]]);
      }, angle);
    }
    const [bx, by] = spots[spots.length - 1];
    foam(pen, sea, [[bx - 0.12, by + 0.02, 0.09], [bx - 0.18, by + 0.13, 0.08], [bx - 0.05, by + 0.14, 0.1]]);
    bow(pen, bx, by - 0.02, 0.26, ribbon, 0.5);
    return;
  }
  for (let k = STRANDS - 1; k >= 0; k--) {
    pen.curve(line, STEP * 1.18, LOCK[k]);
    pen.curve(blues[k % blues.length], STEP * 0.86, LOCK[k]);
  }
  // Foam at the tips
  const tips = LOCK.map((points) => points[points.length - 1]);
  foam(pen, sea, tips.slice(2).flatMap(([x, y], i): (readonly [number, number, number])[] => [[x, y, 0.105 + (i % 2) * 0.025], ...(i > 3 ? [[x + 0.12, y + 0.1, 0.075] as const] : [])]));
}

/** A round old wave with a face. Its strands fall to both sides only because they are tired. */
function oldWave(pen: Pen, sea: Sea, blues: readonly string[]) {
  const { line, look, foam: white } = sea;
  const greys = [lerpColor(white, blues[1], 0.24), lerpColor(white, blues[2], 0.5), white, lerpColor(white, blues[1], 0.4)];
  pen.form(sea.water, (c) => {
    c.moveTo(-2.9, 1.9);
    c.lineTo(-2.9, 0.44);
    c.lineTo(1.6, 0.44);
    c.lineTo(1.6, 1.9);
    c.closePath();
  }, 0);
  for (let k = 0; k < 4; k++) {
    const y = 0.44 - k * 0.02;
    pen.curve(line, STEP * 1.18, [[-2.9, y + k * STEP], [-1.4, y + k * STEP + 0.04], [0, y + k * STEP], [1.6, y + k * STEP + 0.03]]);
    pen.curve(blues[(k + 1) % blues.length], STEP * 0.86, [[-2.9, y + k * STEP], [-1.4, y + k * STEP + 0.04], [0, y + k * STEP], [1.6, y + k * STEP + 0.03]]);
  }
  for (let k = 7; k >= 0; k--) {
    const r = 0.56 + k * STEP;
    const arch: Dot[] = Array.from({ length: 13 }, (_, i) => polar(r, Math.PI + (i / 12) * Math.PI, -0.35, 0.36));
    const full: Dot[] = [[-0.35 - r - 0.3, 0.52], ...arch, [-0.35 + r + 0.3, 0.52]];
    pen.curve(line, STEP * 1.18, full);
    pen.curve(greys[k % 4], STEP * 0.86, full);
  }
  // It has put its hair up again
  for (const [s, h] of [[-1, 0.42], [0.2, 0.56], [1, 0.4]]) for (const [tone, w] of [[line, STEP * 1.18], [greys[s === 1 ? 1 : 0], STEP * 0.86]] as const) pen.curve(tone, w, [[-0.35 + s * 0.1, -1.0], [-0.35 + s * 0.14, -1.0 - h], [-0.35 + s * 0.34 + 0.06, -1.08 - h], [-0.35 + s * 0.42 + 0.06, -0.92 - h]]);
  pen.form(lerpColor(white, blues[2], 0.18), (c) => {
    c.arc(-0.35, 0.36, 0.52, Math.PI, TAU);
    c.lineTo(0.2, 0.56);
    c.lineTo(-0.9, 0.56);
    c.closePath();
  }, 0.026);
  for (const s of [-1, 1]) {
    pen.line(line, 0.055, [-0.35 + s * 0.08, 0.02], [-0.35 + s * 0.3, -0.03]);
    pen.disc(line, -0.35 + s * 0.17, 0.13, 0.036, 0.045);
    pen.limb(white, [[-0.35, 0.32], [-0.35 + s * 0.24, 0.32], [-0.35 + s * 0.44, 0.2]], [0.075, 0.075, 0.02]);
  }
  pen.ball(lerpColor(look.pale, sea.tone(8, 0.6), 0.45), -0.35, 0.23, 0.08);
  foam(pen, sea, [[-1.68, 0.5, 0.1], [-1.84, 0.56, 0.08], [0.98, 0.5, 0.1], [1.12, 0.56, 0.08]]);
}

function smallShip(pen: Pen, sea: Sea, blues: readonly string[]) {
  const { tone, look, line } = sea;
  const [x, y] = onBack(7, 6);
  pen.at(x + 0.02, y + 0.02, 1, (p) => {
    p.line(line, 0.035, [0, -0.1], [0, -0.74]);
    p.poly(look.pale, [[0.03, -0.7], [0.36, -0.22], [0.03, -0.22]]);
    p.poly(tone(4, 0.52), [[-0.03, -0.6], [-0.27, -0.22], [-0.03, -0.22]]);
    p.poly(tone(28, 0.5), [[-0.42, -0.16], [0.44, -0.16], [0.28, 0.12], [-0.26, 0.12]]);
    p.line(look.pale, 0.03, [-0.36, -0.08], [0.38, -0.08]);
    const wear = wearOf(look, () => 0.36, blues[1], sea.cloths);
    p.at(-0.2, 0.04, 0.44, (q) => drawPerson(q, { ...wear, hat: 'cap' }, posed('cheer', { mood: 'open' })), 0, false, 0.035);
    // The knot
    for (const [k, turn] of [[1, 0.35], [2, -0.4], [3, 0.1]]) for (const [tint, w] of [[line, STEP * 1.18], [blues[k], STEP * 0.86]] as const) p.stroke(tint, w, (c) => c.ellipse(0.06 * k - 0.1, 0.06, 0.42, 0.15, turn, k === 3 ? 0.2 : -0.6, k === 3 ? 3.2 : 3.6));
  }, -0.5);
}

// ── Mermen ─────────

interface Look2 {
  wear: Wear;
  tail: string;
  fin: string;
}

function merman(pen: Pen, { wear, tail, fin }: Look2, pose: Pose, bend: number, extra: Extras = {}) {
  const long = Math.hypot(pose.hip[0] - pose.neck[0], pose.hip[1] - pose.neck[1]);
  drawPerson(pen, { ...wear, legs: 'bare', shoe: tail }, { ...pose, feet: [[pose.hip[0] + bend * 0.12, pose.hip[1] + 0.26], [pose.hip[0] + bend * 0.12 + 0.01, pose.hip[1] + 0.26]] }, { ...extra, chest: (p) => {
    const path: Dot[] = [[0, long * 0.86], [bend * 0.05, long + 0.13], [bend * 0.16, long + 0.3], [bend * 0.4, long + 0.36], [bend * 0.56, long + 0.22]];
    const [x, y] = path[4];
    p.blob(fin, [[x - bend * 0.04, y + 0.03], [x - bend * 0.12, y - 0.2], [x + bend * 0.05, y - 0.13], [x + bend * 0.24, y - 0.16], [x + bend * 0.1, y + 0.02]]);
    p.limb(tail, path, [0.088, 0.12, 0.1, 0.06, 0.03]);
    if (p.pixel > 45) for (const [i, [sx, sy]] of [[-0.035, 0.03], [0.035, 0.03], [0, 0.09], [-0.03 + bend * 0.04, 0.15], [0.04 + bend * 0.04, 0.15], [bend * 0.1, 0.22]].entries()) p.arc(i % 2 ? fin : lerpColor(tail, pen.look.ink, 0.3), 0.014, sx, long + sy, 0.03, 0.2, Math.PI - 0.2);
    p.limb(fin, [[-0.082, long * 0.9], [0.082, long * 0.9]], [0.026, 0.026]);
    extra.chest?.(p);
  } });
}

function comb(pen: Pen, color: string, size: number, turn: number, plan: number) {
  pen.at(0, 0, size, (p) => {
    if (plan % 3 === 2) { // A brush
      p.limb(color, [[-0.1, 0], [0.32, 0]], [0.05, 0.055]);
      for (let k = 0; k < 7; k++) p.line(p.look.pale, 0.032, [0.32 + k * 0.075, 0.03], [0.32 + k * 0.075, 0.24]);
      p.box(color, 0.24, -0.07, 0.6, 0.14, 0.07);
      return;
    }
    const count = plan % 3 ? 7 : 10;
    for (let k = 0; k < count; k++) p.line(color, plan % 3 ? 0.06 : 0.04, [(k / (count - 1)) * 0.84 - 0.02, 0.05], [(k / (count - 1)) * 0.84 - 0.02, 0.3]);
    p.box(color, -0.08, -0.08, 0.96, 0.16, 0.06);
    if (plan % 3 === 0) p.limb(color, [[-0.06, 0], [-0.4, 0]], [0.06, 0.045]);
    for (const k of [0.1, 0.4, 0.7]) p.disc(p.look.pale, k, 0, 0.032);
  }, turn, false, 0.024);
}

const [WIDE, HIGH] = [3.34, 1.5];

// scheme-mode: semantic — bg tints the foam, foregrounds for at least four blues, tails, combs and ribbons
export const waveCombMermen: PatternGenerator = {
  name: 'wave-comb-mermen',
  displayName: 'Wave Comb Mermen',
  description:
    'Every evening the mermen comb the waves: one knot turns out to be a small ship, one plaits a tide and ties a bow, the oldest wave will not be parted in the middle, and the foam is swept up and sold as cream.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const waveSize = getParam(options, paramDefs, 'waveSize');
    const combs = getParam(options, paramDefs, 'combs');
    const mermen = getParam(options, paramDefs, 'mermen');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.236, 62) * waveSize;
    const [slideX, slideY, firstHair, firstJob] = rolls(forkRand(rand), 4);
    const waveAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.017);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH + 0.6];

    const tone = (hue: number, level: number) => near(look, hue, level);
    const blue = (hue: number, level: number) => (single ? toned(look, look.brights[0], level) : vivid(look, hue, level, 58));
    const line = lerpColor(ink, blue(210, 0.2), 0.35);
    const shift = night ? -0.06 : 0;
    const mixes: readonly (readonly string[])[] = [
      [blue(208, 0.3 + shift), blue(205, 0.46 + shift), blue(200, 0.62 + shift), blue(195, 0.78 + shift)],
      [blue(212, 0.24 + shift), blue(208, 0.4 + shift), blue(178, 0.52 + shift), blue(172, 0.7 + shift)],
      [blue(205, 0.34 + shift), blue(200, 0.56 + shift), lerpColor(blue(200, 0.8), pale, 0.4), blue(210, 0.46 + shift)],
    ];
    const cloths = clothsOf(look, mixes[0][1]);
    const sea: Sea = { look, line, tone, cloths, foam: lerpColor(pale, '#ffffff', single ? 0 : 0.35), deepest: blue(215, 0.16), water: mixes[0][0], ripple: lerpColor(mixes[0][0], mixes[0][1], 0.55) };

    pen.flat(mixes[0][0], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [r0, r1] = [Math.floor((-halfY - offY - 0.6) / HIGH), Math.ceil((halfY - offY + 2.1) / HIGH)];
    for (let row = r0; row <= r1; row++) {
      const start = offX + dealt([0, 0.5, 0.2, 0.7, 0.36, 0.86], row) * WIDE;
      const [c0, c1] = span(halfX, start, WIDE);
      const y = offY + row * HIGH;
      const people: (() => void)[] = [];
      for (let col = c1; col >= c0; col--) {
        const x = start + col * WIDE;
        if (x - 2.9 > halfX || x + 2.2 < -halfX) continue;
        const own = rolls(waveAt(row, col), 14);
        const serial = col * 2 + row * 3 + Math.floor(firstHair * 6);
        const hair = (['curl', 'ship', 'plait', 'curl', 'old', 'curl'] as const)[wrap(serial, 6)];
        const blues = mixes[wrap(col + row * 2, 3)];
        const ribbon = distinct(blues[1], [tone(4, 0.52), cloths[Math.floor(own[0] * cloths.length)], pale], 90);
        pen.at(x, y, 1, (p) => {
          if (hair === 'old') oldWave(p, sea, blues);
          else lock(p, sea, blues, hair, ribbon);
          if (hair === 'ship') smallShip(p, sea, blues);
          if (hair === 'curl' && own[1] < 0.55) {
            const [bx, by] = onBack(5, 9);
            bow(p, bx, by, 0.3, ribbon, -1.2);
          } else if (hair === 'curl') for (const i of [10, 12]) { // Curlers in the crest
            const angle = JOIN + (i - 9) * 0.36;
            p.at(...polar(INNER + STEP * 6.6, angle, ...EYE), 1, (q) => {
              q.box(ribbon, -0.12, -0.24, 0.24, 0.44, 0.06);
              for (const k of [-0.13, -0.02, 0.09]) q.line(pale, 0.03, [-0.08, k], [0.08, k]);
            }, angle + Math.PI / 2);
          }
        });

        const body = (k: number): Look2 => {
          const wear = wearOf(look, wearAt(row, col, k), blues[1], cloths);
          const tail = distinct(blues[1], [cloths[wrap(serial + k * 2, cloths.length)], tone(150, 0.56), pale], 90);
          return { wear: { ...wear, style: k % 2 ? wear.style : [6, 0, 6, 4][wrap(serial, 4)], hat: 'none' }, tail, fin: distinct(tail, [lerpColor(tail, pale, 0.5), pale, ink], 50) };
        };
        const paint = distinct(blues[1], [cloths[wrap(serial + 1, cloths.length)], tone(44, 0.74), pale], 100);
        const plan = Math.floor(own[2] * 3);
        const withComb = own[3] < combs;
        const tool = (size: number, turn: number) => (q: Pen) => {
          if (withComb) comb(q, paint, size, turn, plan);
        };
        people.push(() => pen.at(x, y, 1, (p) => {
          // On the back of the wave
          if (own[4] < mermen || hair === 'plait') {
            if (hair === 'old') p.at(-0.98, -0.72, 0.92, (q) => merman(q, body(0), posed('look', { hip: [0, -0.28], neck: [0.06, -0.6], hands: [[0.24, -0.72], [0.34, -0.78]], mood: 'puff' }), -1, { held: [null, tool(0.7, 0.1)] }), 0.15);
            else if (hair === 'ship') p.at(-1.62, 0.12, 0.9, (q) => merman(q, body(0), posed('look', { hip: [0, -0.28], neck: [0.05, -0.6], hands: [[0.26, -0.7], [0.32, -0.62]], mood: 'open' }), -1, { held: [null, tool(0.6, 0.5)] }));
            else {
              const [bx, by] = onBack(7, 6);
              p.at(bx - 0.16, by + 0.16, 0.92, (q) => merman(q, body(0), posed('look', { hip: [0, -0.28], neck: [0.08, -0.58], hands: [[0.26, -0.62], [0.32, -0.5]], mood: hair === 'plait' ? 'smile' : own[5] < 0.5 ? 'shut' : 'smile' }), -1, { held: [null, hair === 'plait' ? (h) => h.curve(ribbon, 0.05, [[0, 0], [0.1, 0.16], [0.02, 0.28], [0.16, 0.42]]) : tool(0.78, 0.95)] }), -0.1);
            }
          }
          if (own[6] < mermen && hair === 'old') p.at(0.32, -0.74, 0.92, (q) => merman(q, body(1), posed('look', { face: -1, hip: [0, -0.28], neck: [-0.06, -0.6], hands: [[-0.24, -0.72], [-0.34, -0.74]], mood: 'open' }), 1, { held: [null, (h) => h.at(0, 0, 1, tool(0.7, 0.1), 0, true)] }), -0.1);
          // In the trough before the curl
          const job = wrap(serial * 2 + col + Math.floor(firstJob * 4), 4);
          if (own[7] > mermen) return;
          const at: Dot = [hair === 'old' ? 1.36 : 1.42, 0.34];
          if (job === 0) { // Sweeps the foam together
            foam(p, sea, [[at[0] - 0.72, 0.42, 0.12], [at[0] - 0.56, 0.36, 0.15], [at[0] - 0.62, 0.22, 0.12], [at[0] - 0.42, 0.44, 0.11]]);
            p.at(at[0], at[1] + 0.1, 0.92, (q) => merman(q, body(2), posed('hold', { face: -1, hip: [0, -0.28], neck: [-0.06, -0.6], hands: [[-0.16, -0.5], [-0.22, -0.34]], mood: 'smile' }), 1, { held: [null, (h) => {
              h.line(line, 0.055, [0.18, -0.42], [-0.12, 0.26]);
              h.line(tone(34, 0.66), 0.032, [0.18, -0.42], [-0.12, 0.26]);
              h.poly(tone(44, 0.74), [[-0.09, 0.2], [-0.17, 0.18], [-0.38, 0.4], [-0.1, 0.44]]);
            }] }));
          } else if (job === 1) { // And sells it as cream
            p.at(at[0] + 0.12, at[1] + 0.02, 0.9, (q) => merman(q, body(2), posed('wave', { hip: [0, -0.28], neck: [0, -0.6], hands: [[-0.2, -0.46], [0.24, -0.84]] }), 1, { held: [null, (h) => {
              h.poly(tone(34, 0.66), [[-0.07, -0.08], [0.07, -0.08], [0, 0.12]]);
              for (const [fx, fy, r] of [[-0.03, -0.12, 0.07], [0.05, -0.13, 0.065], [0.01, -0.21, 0.055]]) h.ball(sea.foam, fx, fy, r);
              h.ball(tone(4, 0.5), 0.01, -0.29, 0.03);
            }] }));
            p.box(tone(4, 0.5), at[0] - 0.42, 0.16, 0.92, 0.38, 0.04);
            for (const k of [0, 1, 2]) p.flat(pale, at[0] - 0.3 + k * 0.3, 0.2, 0.13, 0.34);
            p.box(sea.foam, at[0] - 0.47, 0.1, 1.02, 0.09, 0.03);
            for (const k of [0, 1, 2]) {
              const cx = at[0] - 0.32 + k * 0.22;
              p.box(cloths[wrap(k + serial, cloths.length)], cx - 0.055, -0.03, 0.11, 0.13, [0, 0, 0.03, 0.03]);
              for (const [fx, fy, r] of [[-0.03, -0.05, 0.055], [0.04, -0.05, 0.05], [0, -0.12, 0.045]]) p.ball(sea.foam, cx + fx, fy, r);
            }
          } else if (job === 2) p.at(at[0] + 0.1, at[1] + 0.06, 0.94, (q) => merman(q, body(3), posed('look', { face: -1, hip: [0, -0.28], neck: [-0.04, -0.6], hands: [[-0.26, -0.74], [-0.34, -0.8]], mood: 'smile' }), 1, { held: [null, (h) => h.at(0, 0, 1, tool(0.66, -0.35), 0, true)] }));
          else { // The little one gets its own hair done
            p.at(at[0] - 0.24, at[1] + 0.1, 0.66, (q) => merman(q, { ...body(4), wear: { ...body(4).wear, child: true, style: 1 } }, posed('stand', { hip: [0, -0.28], neck: [0, -0.56], hands: [[-0.16, -0.36], [0.16, -0.36]], mood: 'laugh' }), -1));
            p.at(at[0] + 0.2, at[1] + 0.04, 0.92, (q) => merman(q, body(2), posed('look', { face: -1, hip: [0, -0.28], neck: [-0.04, -0.6], hands: [[-0.24, -0.6], [-0.3, -0.62]], mood: 'shut' }), 1, { held: [null, (h) => h.at(0, 0, 1, tool(0.4, 0.2), 0, true)] }));
          }
        }));
      }
      for (const draw of people) draw();
    }
    ctx.restore();
  },
};
