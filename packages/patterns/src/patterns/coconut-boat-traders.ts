import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boatSize', label: 'Boat Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cargoKinds', label: 'Cargo Kinds', min: 2, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'water', label: 'Water', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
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

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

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

/** The numbers 0 to `count` in a mixed order, so that neighbours in a row never repeat */
function deckOf(rand: Rand, count: number): number[] {
  const own = rolls(rand, count);
  return Array.from({ length: count }, (_, i) => i).sort((a, b) => own[a] - own[b]);
}
const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];

// ── Ornament ─────────

type Print = 'plain' | 'stripes' | 'bars' | 'checks' | 'dots' | 'zigzag' | 'diamonds' | 'waves' | 'scales' | 'stars' | 'flowers' | 'tartan' | 'crosses' | 'rings';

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

/** The palette's colour closest to a hue, with one brightness for light palettes and one for dark ones */
const toner = (look: Look) => (hue: number, day: number, dark = day) => near(look, hue, look.night ? dark : day);

/** A place on a smooth line, `t` from 0 to 1 */
function placeOn(points: readonly Dot[], t: number): Dot {
  const spots = sampleLimb(points, [0], 14);
  const at = Math.max(0, Math.min(spots.length - 1.001, t * (spots.length - 1)));
  const [a, b] = [spots[Math.floor(at)], spots[Math.floor(at) + 1]];
  return [mix(a[0], b[0], at % 1), mix(a[1], b[1], at % 1)];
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

// ── Small animals ─────────

/** A fish one long with its middle at 0, looking to the right */
function fish(pen: Pen, body: string, fin: string, mark: string, print: Print = 'stripes', mood: 'open' | 'shut' = 'open') {
  const { look } = pen;
  pen.blob(fin, [[-0.32, 0], [-0.56, -0.24], [-0.5, 0], [-0.56, 0.24]]);
  pen.blob(fin, [[-0.14, -0.16], [-0.06, -0.36], [0.2, -0.22], [0.16, -0.14]]);
  const trace = (c: Ctx) => {
    c.moveTo(-0.38, 0);
    c.bezierCurveTo(-0.1, -0.34, 0.36, -0.3, 0.5, 0);
    c.bezierCurveTo(0.36, 0.3, -0.1, 0.34, -0.38, 0);
  };
  pen.form(body, trace);
  pen.clip(trace, () => {
    printArea(pen, print, [-0.36, -0.28, 0.16, 0.28], mark, 0.14);
    pen.stroke(mark, 0.035, (c) => c.arc(0.02, 0, 0.26, -0.9, 0.9));
  });
  const dark = distinct(body, [look.ink, look.pale], 95);
  if (mood === 'shut') pen.arc(dark, 0.035, 0.34, -0.07, 0.05, 0.1, Math.PI - 0.1);
  else pen.disc(dark, 0.34, -0.06, 0.036, 0.044);
  pen.arc(dark, 0.028, 0.4, 0.02, 0.07, 0.5, 1.9);
  pen.limb(fin, [[0.06, 0.08], [-0.08, 0.18]], [0.03, 0.07]);
}

interface Shop {
  look: Look;
  water: string;
  ring: string;
  paints: readonly string[];
  wood: string;
  husk: string;
  green: string;
  leaf: string;
  banana: string;
  orange: string;
  red: string;
  clay: string;
  straw: string;
  pink: string;
  k: number;
}

/** Things in rows, each row one shorter than the one below it */
function pile(pen: Pen, count: number, dx: number, dy: number, draw: (pen: Pen, i: number) => void, least = 1) {
  let i = 0;
  for (let row = 0; count - row >= least; row++) {
    const n = count - row;
    for (let j = 0; j < n; j++) pen.at((j - (n - 1) / 2) * dx, -row * dy, 1, (p) => draw(p, i++));
  }
}

/** Some coconuts have an opinion about the price */
function coconut(pen: Pen, color: string, r: number, mood?: 'smile' | 'no' | 'talk') {
  const { look } = pen;
  pen.ball(color, 0, 0, r, r * 0.96);
  if (!mood) {
    const dark = deep(look, color, 0.6);
    for (const [x, y] of [[-0.22, -0.3], [0.16, -0.36], [-0.02, -0.02]]) pen.disc(dark, x * r, y * r, r * 0.12);
    return;
  }
  // Cut open, so that it can say something
  pen.disc(look.pale, 0, 0, r * 0.76, r * 0.73);
  const ink = distinct(look.pale, [look.ink, color], 110);
  for (const s of [-1, 1]) pen.disc(ink, s * r * 0.36, -r * 0.12, r * 0.12, r * 0.16);
  if (mood === 'talk') pen.disc(ink, 0, r * 0.42, r * 0.22, r * 0.2);
  else pen.arc(ink, r * 0.12, 0, mood === 'no' ? r * 0.66 : r * 0.16, r * 0.34, mood === 'no' ? Math.PI * 1.2 : Math.PI * 0.2, mood === 'no' ? Math.PI * 1.8 : Math.PI * 0.8);
}

const bananas = (pen: Pen, color: string, tip: string) => {
  for (const [a, l] of [[-0.75, 0.9], [-0.38, 1], [0, 1.02], [0.38, 1], [0.75, 0.9]] as const) pen.at(0, -0.2, 0.3 * l, (p) => {
    p.blob(color, [[-0.13, 0], [-0.24, 0.42], [-0.12, 0.88], [0, 0.98], [0.02, 0.84], [0.1, 0.4], [0.12, 0]], 0.05);
    p.disc(tip, -0.05, 0.93, 0.06);
  }, -a);
  pen.disc(tip, 0, -0.2, 0.05, 0.04);
};

function pot(pen: Pen, color: string, band: string) {
  pen.blob(color, [[-0.1, -0.36], [-0.21, -0.2], [-0.13, 0], [0.13, 0], [0.21, -0.2], [0.1, -0.36]]);
  pen.line(band, 0.035, [-0.18, -0.2], [0.18, -0.2]);
  pen.box(color, -0.13, -0.42, 0.26, 0.07, 0.03);
}

function strawHat(pen: Pen, color: string, band: string) {
  pen.ball(color, 0, 0, 0.3, 0.075);
  pen.form(color, (c) => {
    c.moveTo(-0.15, -0.01);
    c.bezierCurveTo(-0.14, -0.22, 0.14, -0.22, 0.15, -0.01);
    c.quadraticCurveTo(0, 0.05, -0.15, -0.01);
  });
  pen.curve(band, 0.034, [[-0.145, -0.035], [0, 0.005], [0.145, -0.035]]);
}

const basket = (pen: Pen, color: string, w: number, h: number) => {
  const { look } = pen;
  pen.poly(color, [[-w / 2, -h], [w / 2, -h], [w * 0.4, 0], [-w * 0.4, 0]]);
  for (const t of [0.35, 0.68]) pen.line(deep(look, color, 0.3), 0.02, [-w * (0.4 + 0.1 * t), -h * t], [w * (0.4 + 0.1 * t), -h * t]);
};

type Cargo = (pen: Pen, shop: Shop, w: number) => void;
/** Heaps about `w` wide, standing on y = 0 */
const CARGOES: readonly Cargo[] = [
  (pen, { husk }, w) => pile(pen, Math.round(w / 0.27), 0.27, 0.22, (p, i) => coconut(p, husk, 0.145, ([undefined, 'talk', undefined, undefined, 'no', undefined, 'smile'] as const)[i % 7])),
  (pen, { banana, look }, w) => pile(pen, Math.round(w / 0.3), 0.3, 0.2, (p) => bananas(p, banana, deep(look, banana, 0.6))),
  (pen, { green }, w) => pile(pen, Math.round(w / 0.29), 0.29, 0.23, (p, i) => coconut(p, green, 0.155, ([undefined, undefined, 'smile', undefined, 'talk'] as const)[i % 5])),
  (pen, { clay, look }, w) => pile(pen, Math.round(w / 0.42), 0.42, 0.4, (p, i) => pot(p, i % 3 === 1 ? deep(look, clay, 0.25) : clay, look.pale)),
  // Mangoes
  (pen, { orange, red, leaf }, w) => pile(pen, Math.round(w / 0.23), 0.23, 0.19, (p, i) => {
    p.ball(i % 3 === 0 ? lerpColor(orange, red, 0.5) : orange, 0, 0, 0.125, 0.11, -0.5);
    if (i % 4 === 0) p.limb(leaf, [[0.02, -0.1], [0.16, -0.18]], [0.03, 0.012]);
  }),
  // Rolls of cloth
  (pen, { paints, look, k }, w) => pile(pen, Math.round(w / 0.34), 0.34, 0.27, (p, i) => {
    const color = paints[wrap(i + k, paints.length)];
    p.ball(color, 0, -0.04, 0.17);
    const mark = distinct(color, [look.pale, look.ink], 90);
    p.arc(mark, 0.026, 0, -0.04, 0.11, 0, TAU);
    p.disc(mark, 0, -0.04, 0.035);
  }),
  // Pineapples
  (pen, { banana, leaf, look }, w) => {
    const n = Math.round(w / 0.34);
    for (const row of [1, 0]) for (let i = 0; i < n - row; i++) pen.at((i - (n - row - 1) / 2) * 0.34, -row * 0.3, 1, (p) => {
      for (const a of [-0.5, 0, 0.5]) p.limb(leaf, [[0, -0.36], polar(0.26, a - Math.PI / 2, 0, -0.36)], [0.05, 0.012]);
      p.ball(lerpColor(banana, look.ink, 0.12), 0, -0.18, 0.15, 0.22);
      for (const s of [-1, 1]) for (const y of [-0.28, -0.18, -0.08]) p.line(deep(look, banana, 0.55), 0.018, [-0.1 * s, y - 0.05], [0.1 * s, y + 0.05]);
    });
  },
  // Melons, one is open
  (pen, { green, red, look }, w) => pile(pen, Math.round(w / 0.42), 0.42, 0.3, (p, i) => {
    if (i % 4 === 2) {
      p.ball(green, 0, 0, 0.21, 0.19);
      p.disc(look.pale, 0.02, 0, 0.17, 0.155);
      p.disc(red, 0.02, 0, 0.14, 0.13);
      for (const [x, y] of [[-0.04, -0.04], [0.06, 0.02], [0.01, 0.07]]) p.disc(look.ink, x, y, 0.016, 0.024);
    } else {
      p.ball(green, 0, 0, 0.21, 0.19);
      for (const x of [-0.11, 0, 0.11]) p.curve(deep(look, green, 0.5), 0.03, [[x * 0.6, -0.17], [x * 1.4, 0], [x * 0.6, 0.17]]);
    }
  }),
  // Flowers in baskets
  (pen, { straw, pink, look, banana, red }, w) => {
    const n = Math.max(2, Math.round(w / 0.56));
    for (let i = 0; i < n; i++) pen.at((i - (n - 1) / 2) * 0.56, 0, 1, (p) => {
      const petal = [pink, look.pale, red][i % 3];
      for (const [x, y] of [[-0.18, -0.34], [0, -0.42], [0.18, -0.34], [-0.09, -0.28], [0.1, -0.27]]) bloom(p, petal, banana, x, y, 0.13);
      basket(p, straw, 0.52, 0.24);
    });
  },
  // Spices
  (pen, { straw, paints, k }, w) => {
    const n = Math.max(2, Math.round(w / 0.5));
    for (let i = 0; i < n; i++) pen.at((i - (n - 1) / 2) * 0.5, 0, 1, (p) => {
      p.form(paints[wrap(k + i, paints.length)], (c) => {
        c.moveTo(-0.22, -0.18);
        c.quadraticCurveTo(-0.06, -0.3, 0, -0.56);
        c.quadraticCurveTo(0.06, -0.3, 0.22, -0.18);
        c.closePath();
      });
      basket(p, straw, 0.48, 0.2);
    });
  },
  // Fish in baskets
  (pen, { straw, look, water, pink }, w) => {
    const n = Math.max(2, Math.round(w / 0.6));
    for (let i = 0; i < n; i++) pen.at((i - (n - 1) / 2) * 0.6, 0, 1, (p) => {
      const skin = lerpColor(look.pale, i % 2 ? pink : water, 0.45);
      for (const [x, a] of [[-0.14, -1.9], [0.02, -1.5], [0.16, -1.2]]) p.at(x, -0.3, 0.42, (f) => fish(f, skin, deep(look, skin, 0.25), light(look, skin, 0.5), 'plain'), a, false, 0.035);
      basket(p, straw, 0.54, 0.22);
    });
  },
  // Hats, of course
  (pen, { straw, paints, k }, w) => {
    const n = Math.max(2, Math.round(w / 0.62));
    for (let i = 0; i < n; i++) for (let j = 0; j < 4 - (i % 2); j++) pen.at((i - (n - 1) / 2) * 0.62, -0.05 - j * 0.12, 1, (p) => strawHat(p, straw, paints[wrap(k + i + j, paints.length)]));
  },
];

/** A long boat seen a little from above; the load stands between its sides */
function boat(pen: Pen, shop: Shop, hull: string, trim: string, inside: (pen: Pen) => void) {
  const { look, wood, ring } = shop;
  pen.disc(deep(look, shop.water, 0.22), 0.06, 0.5, 2.05, 0.2);
  const rim: Dot[] = [[-2.42, -0.62], [-1.5, -0.27], [0, -0.2], [1.5, -0.27], [2.42, -0.62]];
  const lip: Dot[] = [[2.42, -0.62], [1.5, 0.02], [0, 0.17], [-1.5, 0.02], [-2.42, -0.62]];
  const open = (c: Ctx) => {
    traceSmooth(c, rim, false);
    c.lineTo(2.42, -0.62);
    c.bezierCurveTo(1.7, 0.02, 0.8, 0.17, 0, 0.17);
    c.bezierCurveTo(-0.8, 0.17, -1.7, 0.02, -2.42, -0.62);
  };
  pen.form(deep(look, wood, 0.42), open);
  for (const x of [-1.1, -0.4, 0.4, 1.1]) pen.line(deep(look, wood, 0.15), 0.05, [x, -0.2], [x * 0.97, 0.1]);
  inside(pen);
  // The near side, over the load
  const side = (c: Ctx) => {
    c.moveTo(-2.46, -0.72);
    c.bezierCurveTo(-1.75, 0.0, -0.85, 0.14, 0, 0.14);
    c.bezierCurveTo(0.85, 0.14, 1.75, 0.0, 2.46, -0.72);
    c.bezierCurveTo(2.3, 0.1, 1.4, 0.56, 0, 0.56);
    c.bezierCurveTo(-1.4, 0.56, -2.3, 0.1, -2.46, -0.72);
  };
  pen.form(hull, side);
  pen.clip(side, () => {
    pen.stroke(trim, 0.09, (c) => {
      c.moveTo(-2.4, -0.4);
      c.bezierCurveTo(-1.6, 0.3, -0.8, 0.37, 0, 0.37);
      c.bezierCurveTo(0.8, 0.37, 1.6, 0.3, 2.4, -0.4);
    });
    for (let i = -7; i < 8; i++) {
      const x = i * 0.27;
      pen.disc(trim, x, 0.25 - (x / 2.4) ** 2 * 0.52, 0.045);
    }
  });
  pen.curve(light(look, hull, 0.45), 0.035, lip.map(([x, y]): Dot => [x * 0.98, y + 0.02]));
  for (const s of [-1, 1]) pen.ball(trim, s * 2.46, -0.74, 0.09);
  for (const s of [-1, 1]) pen.curve(ring, 0.034, [[s * 2.2, 0.32], [s * 1.6, 0.6], [s * 0.7, 0.7]]);
}

function duck(pen: Pen, shop: Shop, size: number, chief: boolean) {
  const { look, orange, ring, red } = shop;
  pen.at(0, 0, size, (p) => {
    const white = light(look, look.pale, 0);
    p.blob(white, [[-0.5, -0.24], [-0.26, -0.2], [0.1, -0.28], [0.3, -0.1], [0.16, 0.1], [-0.28, 0.1]]);
    p.blob(deep(look, white, 0.14), [[-0.4, -0.16], [-0.06, -0.2], [0.06, -0.04], [-0.2, 0.02]]);
    p.limb(white, [[0.18, -0.12], [0.22, -0.42]], [0.1, 0.08]);
    p.ball(white, 0.24, -0.5, 0.15);
    p.blob(orange, [[0.36, -0.54], [0.58, -0.48], [0.56, -0.42], [0.36, -0.42]]);
    p.disc(look.ink, 0.28, -0.54, 0.028);
    if (chief) {
      p.poly(red, [[0.1, -0.62], [0.38, -0.64], [0.22, -0.92]]);
    }
    p.curve(ring, 0.05, [[-0.6, 0.14], [0, 0.22], [0.5, 0.14]]);
  }, 0, false, 0.035);
}

function lilies(pen: Pen, shop: Shop, own: readonly number[]) {
  const { look, leaf, pink, banana } = shop;
  for (const [i, [x, y, r]] of ([[0, 0, 0.3], [0.52, 0.1, 0.22], [-0.44, 0.13, 0.2], [0.14, 0.26, 0.17]] as const).entries()) {
    if (own[i] < 0.2) continue;
    const turn = own[i] * 5;
    pen.form(i % 2 ? light(look, leaf, 0.18) : leaf, (c) => {
      c.moveTo(x, y);
      c.ellipse(x, y, r, r * 0.45, 0, turn, turn + TAU - 0.5);
      c.closePath();
    });
  }
  for (const [turn, tone] of [[-1, 0], [1, 0], [-0.5, 0.25], [0.5, 0.25], [0, 0.5]] as const) pen.at(0.02, -0.02, 0.2, (p) => p.blob(light(look, pink, tone), [[0, 0.06], [-0.26, -0.4], [0, -1.05], [0.26, -0.4]], 0.09), turn);
  pen.disc(banana, 0.02, -0.04, 0.035, 0.022);
}

/** A leaf that comes in from the edge, along the x axis */
function frond(pen: Pen, leaf: string, long: number, fall: number) {
  const { look } = pen;
  const spine: Dot[] = [[0, 0], [long * 0.35, -0.12 * long], [long * 0.72, -0.05 * long], [long, fall * long]];
  const n = pen.pixel < 40 ? 9 : 14;
  for (const s of [-1, 1]) for (let i = 1; i < n; i++) {
    const t = i / n;
    const [x, y] = placeOn(spine, t);
    const l = long * 0.42 * Math.sin(Math.PI * (0.18 + t * 0.8));
    pen.limb(s > 0 ? leaf : deep(look, leaf, 0.18), [[x, y], [x + l * 0.42, y + s * l * 0.42], [x + l * 0.62, y + s * l * 0.86 + l * 0.12]], [0.022, 0.062, 0.008], 0.01);
  }
  pen.curve(deep(look, leaf, 0.4), 0.05, spine);
}

type Voyage = 'hats' | 'bananas' | 'bargain' | 'shop' | 'queue';
const VOYAGES: readonly Voyage[] = ['hats', 'bargain', 'bananas', 'queue', 'shop'];

// scheme-mode: semantic — the water takes the green of the palette, boats and cloth its strong colours
export const coconutBoatTraders: PatternGenerator = {
  name: 'coconut-boat-traders',
  displayName: 'Coconut Boat Traders',
  description:
    'On the backwaters the shop comes by boat, and the coconuts bargain too: one boat carries only bananas, a fleet of ducks has the right of way, and a man sells hats from his own head.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boatSize = getParam(options, paramDefs, 'boatSize');
    const cargoKinds = getParam(options, paramDefs, 'cargoKinds');
    const flow = getParam(options, paramDefs, 'water');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.196, 40);
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const deck = deckOf(forkRand(rand), CARGOES.length);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.02);
    const by = (level: number) => toned(look, brights[0], level);
    const tone = toner(look);

    const water = single ? by(night ? 0.26 : 0.72) : tone(165, 0.62, 0.3);
    const paints = single ? [by(0.9), by(0.3), by(0.55), by(0.42)] : [near(look, 5, 0.52), near(look, 45, 0.76), near(look, 310, 0.44), near(look, 215, 0.38), pale, near(look, 20, 0.66)];
    const shop: Shop = {
      look,
      water,
      ring: light(look, water, 0.42),
      paints,
      wood: single ? by(0.5) : near(look, 28, 0.48),
      husk: single ? by(0.36) : lerpColor(near(look, 24, 0.4), ink, 0.12),
      green: single ? by(0.62) : near(look, 130, 0.56),
      leaf: single ? by(0.36) : near(look, 140, night ? 0.4 : 0.42),
      banana: single ? by(0.86) : near(look, 48, 0.8),
      orange: single ? by(0.7) : near(look, 30, 0.7),
      red: single ? by(0.4) : near(look, 5, 0.52),
      clay: single ? by(0.48) : near(look, 16, 0.52),
      straw: single ? by(0.8) : lerpColor(near(look, 42, 0.78), pale, 0.3),
      pink: single ? by(0.84) : near(look, 335, 0.68),
      k: 0,
    };
    const hulls = single ? [by(0.3), by(0.46), by(0.22)] : [near(look, 5, 0.44), near(look, 215, 0.36), lerpColor(ink, near(look, 28, 0.4), 0.5), near(look, 310, 0.38), near(look, 35, 0.56)];

    const [wide, high] = [5.5, 2.08];
    const [offX, offY] = [(slideX - 0.5) * wide, (slideY - 0.5) * high];
    pen.flat(water, -halfX, -halfY, halfX * 2, halfY * 2);
    const [r0, r1] = [Math.floor((-halfY - offY - 1) / high), Math.ceil((halfY - offY + 2.2) / high)];
    // Calm bands and long ripples
    for (let row = r0 - 1; row <= r1; row++) {
      const y = offY + row * high;
      const shift = offX + wrap(row, 2) * wide * 0.5;
      const [w0, w1] = span(halfX, shift, wide / 4);
      for (const [i, color] of [lerpColor(water, ink, 0.09), light(look, water, 0.14)].entries()) pen.form(color, (c) => {
        const top = y - 1.1 + i * 1.12;
        const step = wide / 4;
        c.moveTo(shift + w0 * step, top);
        for (let k = w0; k < w1; k++) c.quadraticCurveTo(shift + (k + 0.5) * step, top + (wrap(k, 2) ? 0.16 : -0.16), shift + (k + 1) * step, top);
        for (let k = w1; k > w0; k--) c.quadraticCurveTo(shift + (k - 0.5) * step, top + 0.42 + (wrap(k, 2) ? 0.14 : -0.14), shift + (k - 1) * step, top + 0.42);
        c.closePath();
      }, 0);
    }
    for (let row = r0; row <= r1; row++) {
      const base = offY + row * high;
      if (base + 1 < -halfY || base - 2 > halfY) continue;
      const shift = offX + wrap(row, 2) * wide * 0.5;
      const [c0, c1] = span(halfX, shift, wide);
      for (let col = c0; col <= c1; col++) for (const [i, a] of rolls(cellAt(col, row, 3), 20).entries()) {
        if (i % 2 || i >= flow * 22) continue;
        const [x, y] = [shift + (col + a) * wide, base - 1.2 + ((i * 0.31 + a) % 1) * high];
        pen.curve(i % 4 ? shop.ring : light(look, water, 0.24), 0.034, [[x - 0.34, y], [x - 0.15, y - 0.03], [x, y], [x + 0.17, y - 0.03], [x + 0.36, y]]);
      }
      // Ducks and lilies have the gaps
      for (let col = c0; col <= c1; col++) {
        const own = rolls(cellAt(col, row, 1), 9);
        const x = shift + (col + 0.5) * wide;
        if (x < -halfX - 2.2 || x > halfX + 2.2) continue;
        if (wrap(col + row * 2 + Math.floor(first * 60), 3) === 0) for (let i = 0; i < 5; i++) pen.at(x + 0.86 - i * 0.44 - (i ? 0.06 : 0), base - 0.1 + (i % 2) * 0.05, 1, (p) => duck(p, shop, i ? 0.44 : 0.7, i === 0));
        else pen.at(x + (own[0] - 0.5) * 0.4, base + 0.1, 1.1, (p) => lilies(p, shop, own.slice(1)));
      }
      for (let col = c0; col <= c1; col++) {
        const x = shift + col * wide;
        if (x < -halfX - 3 || x > halfX + 3) continue;
        const own = rolls(cellAt(col, row), 8);
        const serial = col + row * 2 + Math.floor(first * 60);
        const voyage = VOYAGES[wrap(serial, VOYAGES.length)];
        const hull = distinct(water, [hulls[wrap(serial, hulls.length)], ...hulls, ink, pale], 60);
        const trim = distinct(hull, [paints[wrap(serial * 3 + 1, paints.length)], shop.banana, pale, ink], 110);
        const mine: Shop = { ...shop, k: serial };
        const cargo = (i: number): Cargo => CARGOES[dealt(deck.filter((d) => d < cargoKinds), serial * 3 + i + 1)];
        const who = (i: number): Wear => {
          const roll = wearAt(col * 7 + i, row);
          const w = wearOf(look, roll, water, paints);
          const [a, b] = rolls(roll, 2);
          return { ...w, cloth: 1 + (Math.floor(a * 4) % 4), hat: (['none', 'turban', 'scarf', 'none', 'turban'] as const)[Math.floor(b * 5)], legs: a < 0.5 ? 'robe' : 'skirt', sleeve: 0.45, hatColor: distinct(w.hair, [paints[Math.floor(a * paints.length)], ...paints], 80) };
        };
        const person = (p: Pen, px: number, i: number, pose: Pose, change: Partial<Wear> = {}, extra: Extras = {}, mirror = false) => p.at(px, 0.02, 0.98, (q) => drawPerson(q, { ...who(i), ...change }, pose, extra), 0, mirror, 0.018);
        const paddle = (q: Pen) => {
          q.line(deep(look, shop.wood, 0.1), 0.035, [-0.1, -0.72], [0.12, 0.62]);
          q.at(0.14, 0.72, 1, (b) => b.ball(shop.wood, 0, 0, 0.07, 0.16), -0.16);
        };
        const holds: Extras = { held: [null, paddle] };
        const nut = (mood: 'smile' | 'no' | 'talk'): Extras => ({ held: [null, (q) => q.at(0.04, -0.12, 1, (n) => coconut(n, shop.husk, 0.13, mood))] });
        pen.at(x, base + Math.sin(own[0] * TAU) * 0.06, boatSize, (p) => boat(p, mine, hull, trim, (b) => {
          if (voyage === 'hats') {
            b.at(0.72, 0.02, 1, (q) => CARGOES[11](q, mine, 1.5));
            b.at(-1.06, 0.02, 1, (q) => cargo(0)(q, mine, 0.7));
            person(b, 1.78, 1, posed('hold', { mood: 'open', hands: [[0.2, -0.7], [0.26, -0.92]] }), {}, {}, true);
            person(b, -0.42, 0, posed('wave'), { hat: 'none', legs: 'shorts', style: 0 }, {
              // His whole shop is on his head
              head: (h) => {
                for (let i = 0; i < 6; i++) h.at(Math.sin(i * 1.7) * 0.2, -0.72 - i * 0.62, 6.2, (q) => strawHat(q, i % 2 ? shop.straw : deep(look, shop.straw, 0.12), paints[wrap(serial + i, paints.length)]), Math.sin(i * 2.1) * 0.06, false, 0.016);
              },
            });
            person(b, -1.7, 2, posed('hold', { hands: [[0.12, -0.72], [0.18, -0.5]] }), {}, holds, true);
          } else if (voyage === 'bananas') {
            // Only bananas
            b.at(0.1, 0.04, 1, (q) => CARGOES[1](q, mine, 2.3));
            person(b, 1.78, 0, posed('hold', { hands: [[0.12, -0.72], [0.18, -0.5]], mood: 'smile' }), { hat: 'straw', hatColor: shop.straw }, holds);
            if (own[1] < 0.7) person(b, -1.62, 1, posed('sitFront', { hip: [0, -0.2], neck: [0, -0.52], hands: [[-0.14, -0.26], [0.16, -0.5]], feet: [[-0.08, 0], [0.08, 0]], mood: 'laugh' }), { child: true });
          } else if (voyage === 'bargain') {
            // The price is discussed with the goods
            b.at(-0.34, 0.02, 1, (q) => CARGOES[0](q, mine, 0.96));
            b.at(0.5, 0.02, 1, (q) => cargo(0)(q, mine, 0.72));
            person(b, -1.18, 0, posed('hold', { mood: 'open', hands: [[0.16, -0.5], [0.32, -0.7]] }), {}, nut('no'));
            person(b, 1.18, 1, posed('hold', { mood: 'laugh', hands: [[0.2, -0.56], [0.34, -0.72]] }), {}, nut('talk'), true);
            person(b, -1.8, 2, posed('hold', { hands: [[0.12, -0.72], [0.18, -0.5]] }), {}, holds, true);
          } else {
            const two = voyage === 'queue';
            b.at(-0.62, 0.02, 1, (q) => cargo(0)(q, mine, 1.1));
            b.at(0.78, 0.02, 1, (q) => cargo(1)(q, mine, 1.1));
            person(b, 1.74, 0, posed('hold', { hands: [[0.12, -0.72], [0.18, -0.5]] }), {}, holds);
            person(b, 0.08, 1, posed(two ? 'wave' : 'stand', two ? {} : { mood: 'smile', hands: [[-0.2, -0.6], [0.2, -0.6]] }));
            person(b, -1.54, 2, posed('point', { mood: 'open' }), two ? { child: true } : {});
          }
        }), 0, own[2] < 0.5);
      }
    }
    // Palms lean in at the corners of what can be seen
    const scale = getOversampleScale(options);
    const [edgeX, edgeY] = [halfX / scale, halfY / scale];
    const long = Math.min(2, edgeY * 0.62);
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1]] as const) pen.at(sx * (edgeX + 0.1), sy * (edgeY + 0.12), 1, (p) => {
      for (const [turn, l] of [[0.16, 0.94], [0.62, 1], [1.12, 0.84]]) p.at(0, 0, 1, (q) => frond(q, shop.leaf, long * l, 0.14 * -sy), sy < 0 ? turn : -turn);
      if (sy < 0) for (const [cx, cy] of [[0.24, 0.32], [0.46, 0.2], [0.2, 0.08]]) p.ball(shop.green, cx, cy, 0.17);
    }, 0, sx > 0);
    ctx.restore();
  },
};
