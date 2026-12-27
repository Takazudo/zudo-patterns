import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'serpentSize', label: 'Serpent Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'scaleDesigns', label: 'Scale Designs', min: 1, max: 9, step: 1, defaultValue: 9 },
  { type: 'slider', key: 'passengers', label: 'Passengers', min: 0.55, max: 1, step: 0.05, defaultValue: 0.95 },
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
  protected fork(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
  }
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.fork(pixel * size, rim));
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
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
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

type Kind = 'human' | 'cat' | 'dog' | 'mouse' | 'hare' | 'wolf' | 'fox' | 'bear' | 'pig' | 'goat' | 'hen' | 'frog' | 'sheep' | 'donkey' | 'otter' | 'owl';
type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top' | 'fedora' | 'deer' | 'beret' | 'fez' | 'witch';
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
  kind: Kind;
  /** Muzzle, belly and inner ears of an animal */
  mark: string;
  /** Hem of a coat or a robe: 0 none, 0.5 the knees, 1 the feet */
  hem: number;
  /** Paints the cloth of the upper part, inside its outline */
  weave?: (pen: Pen, x: number, y: number, w: number, h: number) => void;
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
    kind: 'human',
    mark: pale,
    hem: 0,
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
function drawHead(pen: Pen, wear: Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor' | 'kind' | 'mark'>, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => drawHead(other, wear, 1, mood), 0, true);
    return;
  }
  const { skin, hair, style, hat, hatColor } = wear;
  if (wear.kind !== 'human') {
    beastHead(pen, wear.kind, skin, wear.mark, face, mood);
    drawHat(pen, hat, hatColor, face === 0);
    return;
  }
  const { look } = pen;
  const front = face === 0;
  const under = hat !== 'none' && hat !== 'band' && hat !== 'bow';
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
  else if (hat === 'fedora' || hat === 'deer') {
    const trim = distinct(color, [look.ink, look.pale], 60);
    if (hat === 'fedora') {
      pen.form(color, (c) => {
        c.moveTo(-0.86, -0.56);
        c.bezierCurveTo(-0.9, -1.3, -0.62, -1.62, -0.3, -1.56);
        c.quadraticCurveTo(0, -1.36, 0.34, -1.56);
        c.bezierCurveTo(0.66, -1.6, 0.9, -1.3, 0.86, -0.56);
        c.closePath();
      });
      pen.flat(trim, -0.86, -0.86, 1.72, 0.26);
      pen.form(color, (c) => {
        c.moveTo(-1.6, -0.66);
        c.quadraticCurveTo(0, -0.24, 1.6, -0.66);
        c.quadraticCurveTo(1.5, -0.34, 0.9, -0.28);
        c.quadraticCurveTo(0, -0.12, -0.9, -0.28);
        c.quadraticCurveTo(-1.5, -0.34, -1.6, -0.66);
      });
    } else {
      pen.form(color, dome(-0.4, -1.72));
      pen.blob(deep(look, color, 0.24), [[-1, -0.6], [-0.7, -0.3], [-1.24, -0.06], [-1.5, -0.3]]);
      pen.blob(deep(look, color, 0.24), front ? [[-0.6, -0.56], [0, -0.68], [0.6, -0.56], [0, -0.24]] : [[0.7, -0.62], [1.5, -0.36], [1.3, -0.16], [0.5, -0.32]]);
      for (const s of [-1, 1]) pen.poly(trim, [[0, -1.34], [s * 0.4, -1.58], [s * 0.4, -1.14]]);
    }
  } else if (hat === 'beret') {
    pen.blob(color, [[-1.1, -0.42], [-1.36, -0.96], [-0.2, -1.42], [1.06, -1.1], [1.06, -0.56], [0, -0.62]]);
    pen.line(deep(look, color, 0.4), 0.14, [-0.1, -1.36], [0, -1.62]);
  } else if (hat === 'fez') {
    pen.poly(color, [[-0.78, -0.5], [-0.6, -1.5], [0.6, -1.5], [0.78, -0.5], [0, -0.38]]);
    pen.curve(distinct(color, [near(look, 46, 0.8), look.pale], 60), 0.1, [[0, -1.5], [0.6, -1.44], [0.86, -0.86]]);
  } else if (hat === 'witch') {
    pen.blob(color, [[-0.8, -0.6], [-0.42, -1.5], [-0.3, -2.3], [-1, -2.7], [0.06, -2.76], [0.4, -1.7], [0.84, -0.6], [0, -0.44]]);
    pen.ball(color, 0, -0.52, 1.8, 0.34, front ? 0 : -0.06);
    pen.stroke(distinct(color, [near(look, 46, 0.76), look.pale, look.ink], 80), 0.24, (c) => {
      c.moveTo(-0.72, -0.84);
      c.quadraticCurveTo(0, -0.66, 0.74, -0.84);
    });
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
    if (sleeve > 0.6 && wear.weave && pixel > 90) {
      const path = [start, joint, between(joint, hands[i], sleeve * 0.82)];
      const wide = 0.034 * thin;
      const [xs, ys] = [path.map((p) => p[0]), path.map((p) => p[1])];
      pen.clip((c) => {
        path.slice(1).forEach((b, k) => {
          const a = path[k];
          const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
          c.moveTo(...polar(wide, turn + Math.PI / 2, ...a));
          c.arc(a[0], a[1], wide, turn + Math.PI / 2, turn + Math.PI * 1.5);
          c.arc(b[0], b[1], wide, turn - Math.PI / 2, turn + Math.PI / 2);
          c.closePath();
        });
      }, () => wear.weave!(pen, Math.min(...xs) - 0.05, Math.min(...ys) - 0.05, Math.max(...xs) - Math.min(...xs) + 0.1, Math.max(...ys) - Math.min(...ys) + 0.1));
    }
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
  if (wear.kind !== 'human') beastTail(pen, wear.kind, skin, wear.mark, at(0.98, 0), -way);
  if (extra.back) pen.at(neck[0], neck[1], 1, extra.back, axis);
  arm(0);
  leg(0);
  leg(1);
  if (wear.legs === 'skirt' && wear.hem === 0) {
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
  let shape = (c: Ctx) => traceSmooth(c, body);
  if (wear.hem > 0) {
    // A coat or a robe that falls from the shoulders over the knees
    const floor = mix(hip[1] + 0.06, Math.max(feet[0][1], feet[1][1]) - 0.035, wear.hem);
    const knees = ([0, 1] as const).map((i) => elbow(hip, feet[i], 0.228, 0.222, legs[i])[0]);
    const spread = 0.11 * build + 0.04 * wear.hem;
    const [x0, x1] = [Math.min(hip[0] - spread, ...knees.map((x) => x - 0.05)), Math.max(hip[0] + spread, ...knees.map((x) => x + 0.05))];
    const [l1, l2, r1, r2] = [at(0.12, -0.094 * build * w), at(0.7, -0.078 * build * w), at(0.12, 0.094 * build * w), at(0.7, 0.078 * build * w)];
    const [left, right] = l1[0] < r1[0] ? [[l1, l2], [r1, r2]] : [[r1, r2], [l1, l2]];
    shape = (c) => {
      c.moveTo(neck[0], neck[1] + 0.004);
      c.quadraticCurveTo(left[0][0] + 0.02, left[0][1] - 0.05, ...left[0]);
      c.quadraticCurveTo(left[1][0], left[1][1], x0, floor);
      c.quadraticCurveTo((x0 + x1) / 2, floor + 0.035, x1, floor);
      c.quadraticCurveTo(right[1][0], right[1][1], ...right[0]);
      c.quadraticCurveTo(right[0][0] - 0.02, right[0][1] - 0.05, neck[0], neck[1] + 0.004);
    };
    pen.form(top, shape);
    if (wear.weave) pen.clip(shape, () => wear.weave!(pen, x0 - 0.02, neck[1] - 0.03, x1 - x0 + 0.04, floor - neck[1] + 0.08));
    else if (pixel > 50) pen.clip(shape, () => pen.stroke(trim, 0.03, (c) => {
      c.moveTo(x0, floor - 0.03);
      c.quadraticCurveTo((x0 + x1) / 2, floor + 0.005, x1, floor - 0.03);
    }));
  } else if (wear.legs === 'trousers' || wear.legs === 'shorts') {
    pen.form(low, shape);
    pen.clip(shape, () => pen.facet(top, at(-0.2, -0.3), at(-0.2, 0.3), at(0.9, 0.3), at(0.9, -0.3)));
  } else pen.form(top, shape);
  if (wear.weave && wear.hem === 0) pen.clip(shape, () => {
    const [a, b] = [Math.min(neck[0], hip[0]) - 0.14, Math.max(neck[0], hip[0]) + 0.14];
    pen.clip((c) => {
      for (const p of [at(-0.2, -0.3), at(-0.2, 0.3), at(0.9, 0.3), at(0.9, -0.3)]) c.lineTo(...p);
      c.closePath();
    }, () => wear.weave!(pen, a, Math.min(neck[1], hip[1]) - 0.06, b - a, Math.abs(hip[1] - neck[1]) + 0.12));
  });
  else if (pixel > 46 && cloth > 0) pen.clip(shape, () => {
    if (cloth === 1) for (const a of [0.2, 0.42, 0.64, 0.86]) pen.line(trim, 0.03, at(a, -0.2), at(a, 0.2));
    if (cloth === 2) for (let i = 0; i < 15; i++) pen.disc(trim, ...at(0.14 + Math.floor(i / 3) * 0.18, ((i % 3) - 1) * 0.062 + (Math.floor(i / 3) % 2) * 0.03), 0.014);
    if (cloth === 3) pen.facet(trim, at(0.3, -0.2), at(0.3, 0.2), at(0.56, 0.2), at(0.56, -0.2));
    if (cloth === 4) for (let i = 0; i < 9; i++) {
      const [a, b] = [0.2 + Math.floor(i / 3) * 0.28, ((i % 3) - 1) * 0.07 + (Math.floor(i / 3) % 2) * 0.035];
      pen.facet(trim, at(a - 0.11, b), at(a, b + 0.03), at(a + 0.11, b), at(a, b - 0.03));
    }
  });
  if (extra.chest) pen.at(neck[0], neck[1], 1, extra.chest, axis);
  const size = (wear.child ? 0.128 : 0.106) * (wear.kind === 'human' ? 1 : 1.2);
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

interface Build {
  ears: 'point' | 'round' | 'long' | 'flop' | 'small' | 'side' | 'none';
  /** How far the muzzle sticks out, and how thick it is */
  snout: number;
  thick: number;
  nose: number;
  tail: 'thin' | 'bush' | 'puff' | 'curl' | 'none' | 'stub' | 'tuft';
}

const BUILDS: Record<Exclude<Kind, 'human'>, Build> = {
  cat: { ears: 'point', snout: 0.16, thick: 0.4, nose: 0.1, tail: 'thin' },
  dog: { ears: 'flop', snout: 0.62, thick: 0.42, nose: 0.2, tail: 'stub' },
  mouse: { ears: 'round', snout: 0.55, thick: 0.24, nose: 0.13, tail: 'thin' },
  hare: { ears: 'long', snout: 0.32, thick: 0.4, nose: 0.12, tail: 'puff' },
  wolf: { ears: 'point', snout: 0.86, thick: 0.34, nose: 0.17, tail: 'bush' },
  fox: { ears: 'point', snout: 0.8, thick: 0.24, nose: 0.14, tail: 'bush' },
  bear: { ears: 'small', snout: 0.5, thick: 0.42, nose: 0.2, tail: 'puff' },
  pig: { ears: 'flop', snout: 0.42, thick: 0.36, nose: 0, tail: 'curl' },
  goat: { ears: 'side', snout: 0.7, thick: 0.38, nose: 0.12, tail: 'puff' },
  hen: { ears: 'none', snout: 0, thick: 0, nose: 0, tail: 'none' },
  frog: { ears: 'none', snout: 0.2, thick: 0.5, nose: 0, tail: 'none' },
  sheep: { ears: 'side', snout: 0.56, thick: 0.4, nose: 0.12, tail: 'puff' },
  donkey: { ears: 'long', snout: 0.95, thick: 0.44, nose: 0, tail: 'tuft' },
  otter: { ears: 'small', snout: 0.3, thick: 0.46, nose: 0.17, tail: 'thin' },
  owl: { ears: 'none', snout: 0, thick: 0, nose: 0, tail: 'none' },
};

/** A head with a radius of one, from the front (0) or looking to the right (1) */
function beastHead(pen: Pen, kind: Exclude<Kind, 'human'>, coat: string, mark: string, face: number, mood: Mood = 'smile') {
  const { look } = pen;
  const { ears, snout, thick, nose } = BUILDS[kind];
  const front = face === 0;
  const dark = distinct(coat, [look.ink, look.pale], 90);
  const inner = lerpColor(mark, look.single ? coat : near(look, 5, 0.6), 0.35);
  const shade = deep(look, coat, 0.2);
  const gold = near(look, 42, 0.68);
  const sides = front ? [-1, 1] : [-1, 0.35];
  // Ears that stand behind the head
  for (const s of sides) {
    const x = front ? s * 0.6 : s * 0.5 - 0.1;
    if (ears === 'point') {
      const lean = front ? s * 0.22 : -0.12;
      pen.at(x, -0.62, 1, (p) => {
        p.poly(coat, [[-0.42, 0.2], [0, -0.86], [0.42, 0.2]]);
        p.facet(inner, [-0.2, 0.1], [0, -0.54], [0.2, 0.1]);
      }, lean);
    } else if (ears === 'round') {
      pen.ball(coat, front ? s * 0.92 : s * 0.4 - 0.36, -0.82, 0.62);
      pen.disc(inner, front ? s * 0.92 : s * 0.4 - 0.36, -0.8, 0.38);
    } else if (ears === 'small') {
      pen.ball(coat, front ? s * 0.76 : s * 0.4 - 0.2, -0.72, 0.32);
      pen.disc(inner, front ? s * 0.76 : s * 0.4 - 0.2, -0.7, 0.17);
    } else if (ears === 'long') pen.at(front ? s * 0.4 : s * 0.36 - 0.24, -0.72, 1, (p) => {
      p.blob(coat, [[-0.24, 0.1], [-0.3, -0.8], [0, -1.6], [0.3, -0.8], [0.24, 0.1]]);
      p.disc(inner, 0, -0.76, 0.12, 0.56);
    }, front ? s * 0.2 : -0.3 + s * 0.16);
    else if (ears === 'side' && (front || s < 0)) pen.at(front ? s * 0.86 : -0.5, -0.3, 1, (p) => p.ball(coat, 0, 0, 0.5, 0.2), front ? s * 0.3 : 0.9);
  }
  if (kind === 'goat') for (const s of sides) pen.limb(gold, front ? [[s * 0.34, -0.8], [s * 0.5, -1.4], [s * 0.9, -1.7]] : [[s * 0.3, -0.8], [s * 0.3 - 0.3, -1.5], [s * 0.3 - 0.86, -1.6]], [0.2, 0.15, 0.05]);
  if (kind === 'hen') for (const [x, r] of [[-0.3, 0.3], [0.06, 0.36], [0.42, 0.28]]) pen.ball(near(look, 5, 0.42), x, -0.98, r);
  if (kind === 'owl') for (const s of front ? [-1, 1] : [-0.6, 0.5]) pen.poly(coat, [[s * 0.9, -0.5], [s * 0.98, -1.3], [s * 0.3, -0.86]]);
  if (kind === 'wolf') pen.poly(mark, front
    ? [[-0.8, -0.3], [-1.32, 0.2], [-1.04, 0.3], [-1.16, 0.74], [-0.76, 0.7], [-0.6, 1.14], [0, 0.96], [0.6, 1.14], [0.76, 0.7], [1.16, 0.74], [1.04, 0.3], [1.32, 0.2], [0.8, -0.3]]
    : [[-0.6, -0.5], [-1.3, -0.1], [-1.06, 0.14], [-1.3, 0.6], [-0.9, 0.62], [-0.76, 1.1], [-0.2, 0.9], [0.3, 0.8]]);
  // Head and muzzle
  const muzzle = kind === 'wolf' || kind === 'fox' || kind === 'bear' || kind === 'cat' || kind === 'otter' || kind === 'donkey' || kind === 'pig' || kind === 'hare' ? mark : coat;
  if (!front && snout > 0) {
    const path: Dot[] = [[0.3, 0.26], [0.72 + snout, 0.34]];
    const wide = [0.6, thick * 0.78];
    pen.limb(coat, path, wide);
    pen.ball(coat, 0, 0, 1, 0.96);
    pen.limb(coat, path, wide, 0);
    if (muzzle !== coat) pen.limb(muzzle, [[0.62, 0.4], [0.7 + snout, 0.36]], [thick * 0.72, thick * 0.7], 0);
  } else pen.ball(coat, 0, 0, front && kind === 'mouse' ? 0.88 : 1, 0.96);
  if (kind === 'sheep') for (const [x, y] of [[-0.66, -0.6], [-0.24, -0.92], [0.26, -0.92], [front ? 0.66 : 0.6, -0.62], [0, -0.62]]) pen.ball(mark, x, y, 0.36);
  if (kind === 'donkey' || kind === 'wolf') pen.facet(shade, [front ? -0.26 : -0.4, -0.94], [front ? 0 : -0.1, front ? -0.2 : -0.6], [front ? 0.26 : 0.4, -0.94]);
  if (kind === 'owl') for (const s of front ? [-1, 1] : [0.1, 1]) pen.disc(mark, front ? s * 0.42 : s * 0.5, -0.06, 0.44);
  if (front && snout > 0) {
    if (kind === 'frog') pen.disc(mark, 0, 0.56, 0.72, 0.36);
    else {
      const [w, y] = [0.34 + thick * 0.5, 0.34 + snout * 0.12];
      pen.disc(muzzle === coat ? light(look, coat, 0.24) : muzzle, 0, y, w, kind === 'donkey' || kind === 'goat' ? 0.56 : 0.4);
    }
  }
  // Ears that hang in front
  if (ears === 'flop') for (const s of front ? [-1, 1] : [-1]) {
    const x = front ? s * 0.84 : -0.4;
    if (kind === 'pig') pen.poly(shade, [[x - 0.3, -0.76], [x + 0.36, -0.86], [x + (front ? s * 0.2 : 0.3), -0.2]]);
    else pen.blob(shade, [[x - 0.2, -0.74], [x + 0.24, -0.66], [x + 0.34 + (front ? s * 0.1 : 0), 0.3], [x, 0.72], [x - 0.34 + (front ? s * 0.1 : 0), 0.3]]);
  }
  // Eyes
  const [cx, gap, ey] = front ? [0, kind === 'owl' ? 0.42 : 0.4, kind === 'frog' ? -0.72 : -0.1] : [0.34, 0.2, kind === 'frog' ? -0.72 : -0.16];
  for (const s of front ? [-1, 1] : kind === 'frog' || kind === 'owl' ? [-1, 1] : [1]) {
    const x = cx + s * gap;
    if (kind === 'frog') pen.ball(coat, x * 1.2, ey, 0.34);
    const shown = kind === 'frog' ? x * 1.2 : x;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(dark, 0.12, shown, ey + (mood === 'sleep' ? -0.06 : 0.08), 0.17, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(kind === 'owl' ? look.ink : dark, shown, ey, 0.12, 0.16);
  }
  // Nose, beak and mouth
  const tip = distinct(muzzle, [look.ink, look.pale], 90);
  if (kind === 'hen' || kind === 'owl') {
    const big = kind === 'hen' ? 1 : 0.7;
    if (front) pen.poly(gold, [[-0.22 * big, 0.1], [0.22 * big, 0.1], [0, 0.1 + 0.5 * big]]);
    else if (mood === 'open' || mood === 'laugh') {
      pen.poly(gold, [[0.86, 0.02], [1.5, -0.14], [0.92, 0.26]]);
      pen.poly(gold, [[0.86, 0.3], [1.36, 0.54], [0.8, 0.52]]);
    } else pen.poly(gold, [[0.86, -0.02], [0.96 + 0.5 * big, 0.2], [0.84, 0.42]]);
    if (kind === 'hen') pen.ball(near(look, 5, 0.42), front ? 0 : 0.84, front ? 0.84 : 0.76, 0.15, 0.24);
    return;
  }
  if (front) {
    const y = 0.2 + snout * 0.1;
    if (kind === 'pig') {
      pen.ball(inner, 0, 0.32, 0.36, 0.28);
      for (const s of [-1, 1]) pen.disc(tip, s * 0.13, 0.32, 0.06, 0.1);
    } else if (nose > 0) pen.disc(tip, 0, y, nose * 1.1, nose * 0.8);
    else for (const s of [-1, 1]) pen.disc(tip, s * 0.16, y + 0.2, 0.06, 0.09);
    if (mood === 'open') pen.disc(tip, 0, y + 0.42, 0.18, 0.2);
    else if (mood === 'laugh') pen.form(tip, (c) => {
      c.moveTo(-0.28, y + 0.24);
      c.quadraticCurveTo(0, y + 0.3, 0.28, y + 0.24);
      c.quadraticCurveTo(0, y + 0.8, -0.28, y + 0.24);
    }, 0);
    else if (kind === 'frog') pen.arc(tip, 0.1, 0, 0.1, 0.62, 0.22 * Math.PI, 0.78 * Math.PI);
    else for (const s of [-1, 1]) pen.arc(tip, 0.09, s * 0.14, y + 0.2, 0.14, s > 0 ? 0.1 : 0.2, s > 0 ? Math.PI - 0.2 : Math.PI - 0.1);
  } else {
    const end = 0.72 + snout + thick * 0.6;
    if (kind === 'pig') {
      pen.ball(inner, end, 0.32, 0.14, 0.32);
      pen.disc(tip, end + 0.02, 0.3, 0.05, 0.09);
    } else if (nose > 0) pen.disc(tip, end, 0.18, nose * 1.15, nose * 0.95);
    else pen.disc(tip, end - 0.12, 0.22, 0.07, 0.1);
    if (mood === 'open' || mood === 'laugh') pen.form(tip, (c) => {
      c.moveTo(end - 0.1, 0.46);
      c.lineTo(end - 0.62, 0.52);
      c.quadraticCurveTo(end - 0.44, 0.94, end - 0.18, 0.78);
      c.closePath();
    }, 0);
    else pen.curve(tip, 0.09, [[end - 0.1, 0.5], [end - 0.34, 0.58], [end - 0.62, 0.48]]);
  }
  if (kind === 'goat') pen.poly(mark, front ? [[-0.2, 0.86], [0.2, 0.86], [0, 1.5]] : [[0.9, 0.62], [1.26, 0.6], [1, 1.3]]);
}

/** A tail that starts at `from` and goes to the left (-1) or the right (1), in units of a figure one tall */
function beastTail(pen: Pen, kind: Exclude<Kind, 'human'>, coat: string, mark: string, from: Dot, side: number) {
  const [x, y] = from;
  const at = (dx: number, dy: number): Dot => [x + dx * side, y + dy];
  const { tail } = BUILDS[kind];
  if (tail === 'thin') pen.limb(coat, [at(0.04, 0), at(0.16, 0.12), at(0.26, 0.04), at(0.27, -0.12)], [0.028, 0.026, 0.024, 0.018]);
  else if (tail === 'bush') {
    pen.limb(coat, [at(0.04, 0.01), at(0.17, 0.08), at(0.28, 0.02), at(0.34, -0.12)], [0.03, 0.062, 0.07, 0.02]);
    pen.limb(mark, [at(0.31, -0.04), at(0.34, -0.12)], [0.045, 0.018], 0);
  } else if (tail === 'puff') pen.ball(mark, ...at(0.09, 0.02), 0.045);
  else if (tail === 'stub') pen.limb(coat, [at(0.04, 0), at(0.13, -0.02), at(0.18, -0.11)], [0.03, 0.026, 0.016]);
  else if (tail === 'curl') pen.curve(coat, 0.024, [at(0.06, 0), at(0.12, -0.03), at(0.14, 0.03), at(0.1, 0.02), at(0.13, -0.05), at(0.18, -0.04)]);
  else if (tail === 'tuft') {
    pen.limb(coat, [at(0.05, 0), at(0.12, 0.08), at(0.13, 0.2)], [0.018, 0.015, 0.013]);
    pen.ball(mark, ...at(0.13, 0.24), 0.026, 0.045);
  }
}

const POSES = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.09, -0.42], [0.1, -0.43]], feet: [[-0.05, 0], [0.06, 0]] },
  front: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.42], [0.15, -0.42]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  walk: { hip: [0, -0.45], neck: [0.02, -0.77], hands: [[0.17, -0.5], [-0.14, -0.47]], feet: [[-0.17, -0.02], [0.16, 0]] },
  run: { hip: [-0.02, -0.44], neck: [0.08, -0.74], hands: [[0.28, -0.62], [-0.16, -0.56]], feet: [[-0.3, -0.16], [0.2, -0.04]] },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -1.04], [0.2, -1.04]], feet: [[-0.08, 0], [0.08, 0]], face: 0, arms: [-1, 1], mood: 'laugh' },
  point: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.08, -0.44], [0.3, -0.84]], feet: [[-0.06, 0], [0.07, 0]] },
  hold: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.18, -0.58], [0.2, -0.62]], feet: [[-0.05, 0], [0.07, 0]] },
  tiptoe: { hip: [-0.03, -0.44], neck: [0.07, -0.74], hands: [[0.23, -0.7], [0.2, -0.56]], feet: [[-0.16, -0.02], [0.14, -0.05]] },
  hips: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.09, -0.52], [0.09, -0.52]], feet: [[-0.08, 0], [0.08, 0]], face: 0, arms: [1, -1] },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.13, -0.44], [0.22, -1.02]], feet: [[-0.07, 0], [0.07, 0]], face: 0, arms: [1, 1] },
  sit: { hip: [0, -0.3], neck: [0, -0.62], hands: [[0.16, -0.38], [0.2, -0.42]], feet: [[0.26, 0], [0.32, 0]], legs: [-1, -1] },
  floor: { hip: [0, -0.07], neck: [0.02, -0.39], hands: [[0.16, -0.18], [0.2, -0.22]], feet: [[0.28, -0.03], [0.2, -0.03]] },
  crouch: { hip: [-0.08, -0.22], neck: [0.06, -0.5], hands: [[0.22, -0.24], [0.26, -0.2]], feet: [[-0.06, 0], [0.12, 0]] },
} satisfies Record<string, Pose>;

const posed = (pose: Pose, change: Partial<Pose>): Pose => ({ ...pose, ...change });

interface Scene {
  pen: Pen;
  /** Half the picture, in units */
  hx: number;
  hy: number;
  /** Whether a circle can show in the picture */
  see: (x: number, y: number, radius: number) => boolean;
}

/** An endless plane around the middle of the canvas. The caller restores the context. */
function openScene(options: PatternOptions, ctx: Ctx, look: Look, unit: number, rim: number): Scene {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  const [hx, hy] = [options.width / 2 / unit, options.height / 2 / unit];
  return { pen: new Pen(ctx, look, unit, rim), hx, hy, see: (x, y, radius) => Math.abs(x) < hx + radius && Math.abs(y) < hy + radius };
}

/** The numbers below `count` in a random order. Draws one number. */
function deckOf(rand: Rand, count: number): number[] {
  const random = forkRand(rand);
  const deck = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

type Tone = (hue: number, level: number, plain?: number) => string;

/** Tints by hue and brightness. A palette with few hues takes `plain` as the brightness, so that parts still differ. */
function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
}

/** Strong tones for clothes and things. With few hues they differ in brightness. */
const paintsOf = (tone: Tone): string[] => [tone(4, 0.5, 0.62), tone(44, 0.7, 0.86), tone(210, 0.42, 0.34), tone(158, 0.46, 0.5), tone(300, 0.44, 0.24), tone(20, 0.66, 0.74)];

/** A figure one tall on its feet at (x, y) */
function figure(pen: Pen, x: number, y: number, size: number, wear: Wear, pose: Pose, extra: Extras = {}, mirror = false, turn = 0) {
  pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), turn, mirror, 0.02);
}

/** A long body: places along its middle line, and across it from -1 to 1 */
interface Ribbon {
  length: number;
  at: (along: number, across: number) => Dot;
  half: (along: number) => number;
}

function ribbonOf(points: readonly Dot[], widths: readonly number[], step = 0.04): Ribbon {
  const raw = sampleLimb(points, widths, 8);
  const spots: [number, number, number][] = [raw[0]];
  let left = step;
  for (let i = 1; i < raw.length; i++) {
    const [a, b] = [raw[i - 1], raw[i]];
    const far = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let used = left;
    for (; used <= far; used += step) {
      const t = used / far;
      spots.push([mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)]);
    }
    left = used - far;
  }
  const last = spots.length - 1;
  const spot = (along: number): [number, number, number] => {
    const f = Math.max(0, Math.min(last - 0.0001, along / step));
    const [i, t] = [Math.floor(f), f % 1];
    const [a, b] = [spots[i], spots[Math.min(last, i + 1)]];
    return [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
  };
  return {
    length: last * step,
    half: (along) => spot(along)[2],
    at: (along, across) => {
      const [x, y, w] = spot(along);
      const [a, b] = [spot(along - step), spot(along + step)];
      const far = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return [x + ((b[1] - a[1]) / far) * w * across, y - ((b[0] - a[0]) / far) * w * across];
    },
  };
}

/** Outline of a part of the ribbon, between two places across it */
function traceRibbon(c: Ctx, { at }: Ribbon, from: number, to: number, low = -1, high = 1, step = 0.07) {
  const count = Math.max(1, Math.ceil((to - from) / step));
  for (let i = 0; i <= count; i++) c.lineTo(...at(mix(from, to, i / count), high));
  for (let i = count; i >= 0; i--) c.lineTo(...at(mix(from, to, i / count), low));
  c.closePath();
}

const SKINS = 9;

/** Marks on a long body, all in one direction of its middle line. Call inside a clip or on top of the filled body. */
function paintSkin(pen: Pen, ribbon: Ribbon, design: number, [mark, extra]: readonly [string, string], from: number, to: number, size: number) {
  const { at } = ribbon;
  const { ctx } = pen;
  const cells = (color: string, trace: (s: number, i: number) => void, shift = 0) => {
    ctx.beginPath();
    for (let i = Math.floor(from / size); i * size < to; i++) {
      const s = (i + shift) * size;
      if (s >= from - size * 0.01 && s + size <= to + size) trace(s, i);
    }
    ctx.fillStyle = color;
    ctx.fill();
  };
  const poly = (...points: Dot[]) => {
    ctx.moveTo(...points[0]);
    for (const point of points.slice(1)) ctx.lineTo(...point);
    ctx.closePath();
  };
  const round = (s: number, v: number, r: number) => {
    const [x, y] = at(s, v);
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  };
  if (design === 0) {
    cells(mark, (s) => poly(at(s, -1), at(s + size * 0.5, -1), at(s + size * 0.5, 1), at(s, 1)));
    cells(extra, (s) => poly(at(s + size * 0.7, -1), at(s + size * 0.82, -1), at(s + size * 0.82, 1), at(s + size * 0.7, 1)));
  } else if (design === 1) {
    cells(mark, (s) => poly(at(s, 0.1), at(s + size / 2, -0.72), at(s + size, 0.1), at(s + size / 2, 0.92)));
    cells(extra, (s) => poly(at(s + size * 0.26, 0.1), at(s + size / 2, -0.3), at(s + size * 0.74, 0.1), at(s + size / 2, 0.5)));
  } else if (design === 2) {
    for (const [k, color] of [mark, extra, mark].entries()) cells(color, (s) => {
      const [a, b, c] = [at(s, 1 - k * 0.6), at(s + size / 2, 0.1 - k * 0.6), at(s + size, 1 - k * 0.6)];
      ctx.moveTo(...a);
      ctx.quadraticCurveTo(...b, ...c);
      ctx.closePath();
    }, k % 2 ? 0.5 : 0);
  } else if (design === 3) {
    cells(mark, (s) => poly(at(s, 0.7), at(s + size / 2, -0.1), at(s + size, 0.7), at(s + size, 0.2), at(s + size / 2, -0.6), at(s, 0.2)));
    cells(extra, (s) => poly(at(s + size * 0.2, 1), at(s + size / 2, 0.5), at(s + size * 0.8, 1)));
  } else if (design === 4) {
    cells(mark, (s) => round(s + size / 2, 0.4, size * 0.23));
    cells(extra, (s) => round(s + size / 2, -0.3, size * 0.15), 0.5);
  } else if (design === 5) {
    cells(mark, (s) => poly(at(s, 1), at(s + size * 0.5, 0), at(s, -1), at(s + size * 0.45, -1), at(s + size * 0.95, 0), at(s + size * 0.45, 1)));
  } else if (design === 6) {
    for (const [low, high, color] of [[0.42, 0.72, mark], [-0.12, 0.14, extra], [-0.62, -0.4, mark]] as const) {
      ctx.beginPath();
      traceRibbon(ctx, ribbon, from, to, low, high);
      ctx.fillStyle = color;
      ctx.fill();
    }
  } else if (design === 7) {
    cells(mark, (s, i) => {
      const half = size / 2;
      for (const k of [0, 1, 2, 3]) {
        const x = s + ((k + i) % 2 ? 0 : 0) + (k % 2 ? half : 0);
        poly(at(x, 1 - k * 0.5), at(x + half, 1 - k * 0.5), at(x + half, 0.5 - k * 0.5), at(x, 0.5 - k * 0.5));
      }
    });
  } else {
    cells(mark, (s) => {
      const [x, y] = at(s + size / 2, 0.15);
      for (let k = 0; k < 5; k++) {
        const [a, b] = polar(size * 0.17, k * 1.257, x, y);
        ctx.moveTo(a + size * 0.13, b);
        ctx.arc(a, b, size * 0.13, 0, TAU);
      }
    });
    cells(extra, (s) => round(s + size / 2, 0.15, size * 0.11));
  }
}

/** Round eyes with pupils that look somewhere */
function eyes(pen: Pen, spots: readonly Dot[], r: number, look: Look, gaze: Dot = [0.2, 0.1], lid?: string, lids = 0) {
  const white = lerpColor(look.pale, '#ffffff', look.single ? 0 : 0.5);
  for (const [x, y] of spots) {
    pen.ball(white, x, y, r, r * 1.05);
    pen.disc(look.ink, x + gaze[0] * r, y + gaze[1] * r, r * 0.52, r * 0.58);
    pen.disc(white, x + gaze[0] * r - r * 0.16, y + gaze[1] * r - r * 0.2, r * 0.16);
    if (lid && lids > 0) pen.clip((c) => c.ellipse(x, y, r, r * 1.05, 0, 0, TAU), () => pen.flat(lid, x - r * 1.2, y - r * 1.2, r * 2.4, r * 2.2 * lids));
  }
}

const HUMPS = 4;
const PITCH = 1.16;
const DECK = -0.66;

interface Fjord {
  look: Look;
  line: string;
  white: string;
  red: string;
  gold: string;
  wood: string;
  fish: string;
  paints: readonly string[];
}

/** A herring as long as one, its nose to the right */
function herring(pen: Pen, { look, line }: Fjord, color: string) {
  pen.poly(color, [[-0.3, 0], [-0.56, -0.18], [-0.48, 0], [-0.56, 0.18]]);
  pen.blob(color, [[0.5, 0], [0.16, -0.17], [-0.3, -0.06], [-0.36, 0], [-0.3, 0.06], [0.16, 0.17]]);
  pen.facet(light(look, color, 0.6), [0.36, 0.04], [0.1, 0.13], [-0.26, 0.04]);
  pen.disc(line, 0.3, -0.03, 0.035);
}

/** A board on the hump: posts, a rail and the fare in herrings */
function railing(pen: Pen, fjord: Fjord, color: string, fare: number) {
  const { white, wood, line } = fjord;
  for (const x of [-0.36, -0.12, 0.12, 0.36]) pen.box(white, x - 0.014, -0.15, 0.028, 0.16);
  pen.box(color, -0.42, -0.175, 0.84, 0.045, 0.02);
  pen.box(wood, -0.44, 0, 0.88, 0.055, 0.02);
  pen.box(white, -0.13, -0.13, 0.26, 0.11, 0.02);
  for (let i = 0; i < fare; i++) pen.at((i - (fare - 1) / 2) * 0.078, -0.075, 0.07, (p) => herring(p, fjord, lerpColor(line, fjord.fish, 0.4)), 0, false, 0);
}

type Party = (pen: Pen, fjord: Fjord, wear: (k: number) => Wear) => void;
const SIZE = 0.52;
const as = (wear: Wear, kind: Kind, skin: string, mark: string, change: Partial<Wear> = {}): Wear => ({ ...wear, kind, skin, mark, ...change });
/** Who stands on a hump. The board is at y = 0. */
const PARTIES: readonly Party[] = [
  // The pram has the best view
  (pen, { white, line, red, gold }, wear) => {
    figure(pen, -0.24, 0, SIZE, { ...wear(0), hat: 'bow' }, posed(POSES.hold, { hands: [[0.24, -0.5], [0.26, -0.5]] }));
    pen.at(0.13, -0.02, 1, (p) => {
      p.line(line, 0.02, [-0.16, -0.24], [-0.05, -0.16]);
      p.form(red, (c) => {
        c.moveTo(-0.13, -0.24);
        c.lineTo(0.16, -0.24);
        c.quadraticCurveTo(0.14, -0.08, 0.02, -0.08);
        c.quadraticCurveTo(-0.11, -0.08, -0.13, -0.24);
      });
      p.form(gold, (c) => {
        c.moveTo(0.01, -0.24);
        c.arc(0.01, -0.24, 0.15, -Math.PI, -Math.PI * 0.42);
        c.closePath();
      });
      p.at(0.08, -0.29, 0.056, (head) => drawHead(head, { ...wear(1), hat: 'bobble', style: 0 }, 1, 'laugh'), 0, false, 0.14);
      for (const x of [-0.07, 0.09]) p.ball(white, x, -0.04, 0.045);
    });
    figure(pen, 0.36, 0, SIZE * 0.72, { ...wear(2), child: true, hat: 'cap' }, POSES.cheer);
  },
  // The goat gets off too early
  (pen, { white, paints }, wear) => {
    figure(pen, -0.3, 0, SIZE, { ...wear(0), hat: 'straw' }, posed(POSES.cheer, { mood: 'open' }));
    figure(pen, 0.02, 0, SIZE, { ...wear(1), hat: 'cap' }, posed(POSES.point, { mood: 'open' }));
    pen.at(0.36, -0.2, 1, (p) => {
      figure(p, 0, 0.05, SIZE * 1.02, as(wear(2), 'goat', white, paints[5], { hat: 'none' }), { hip: [0, -0.45], neck: [0.1, -0.75], hands: [[0.34, -0.98], [0.28, -0.62]], feet: [[-0.26, -0.1], [0.28, -0.16]], mood: 'laugh' }, {
        held: [null, (h) => {
          h.box(paints[2], -0.12, 0.03, 0.26, 0.2, 0.03);
          h.arc(paints[2], 0.025, 0.01, 0.03, 0.05, Math.PI, TAU);
        }],
      });
    });
  },
  // The conductor takes a herring
  (pen, fjord, wear) => {
    const { red, gold, paints } = fjord;
    figure(pen, -0.28, 0, SIZE, { ...wear(0), hat: 'scarf', legs: 'skirt' }, posed(POSES.hold, { hands: [[0.24, -0.66], [0.27, -0.7]] }), { held: [null, (h) => h.at(0.03, -0.07, 0.34, (p) => herring(p, fjord, fjord.fish), -1.2, false, 0.04)] });
    figure(pen, 0.06, 0, SIZE * 1.05, { ...wear(1), hat: 'helmet', hatColor: red, top: red, cloth: 3, trim: gold, style: 6 }, posed(POSES.hold, { face: -1, hands: [[-0.24, -0.6], [-0.2, -0.46]] }), {
      held: [null, (h) => {
        h.box(paints[2], -0.12, 0, 0.24, 0.22, [0, 0, 0.05, 0.05]);
        h.at(0.02, -0.02, 0.26, (p) => herring(p, fjord, fjord.fish), -1.1, false, 0.05);
      }],
    });
    figure(pen, 0.35, 0, SIZE * 0.98, as(wear(2), 'hen', fjord.white, gold, { hat: 'bow' }), posed(POSES.stand, { mood: 'open' }));
  },
  // The cheapest place: rain and spray for nothing
  (pen, { gold, paints }, wear) => {
    figure(pen, -0.2, 0, SIZE, { ...wear(0), hat: 'band' }, posed(POSES.hold, { hands: [[0.1, -0.62], [0.12, -0.64]], mood: 'puff' }), {
      held: [null, (h) => {
        h.line(paints[2], 0.03, [0, 0.1], [0.02, -0.5]);
        h.form(gold, (c) => {
          c.moveTo(-0.38, -0.42);
          c.quadraticCurveTo(-0.3, -0.76, 0.02, -0.78);
          c.quadraticCurveTo(0.34, -0.76, 0.42, -0.42);
          for (const x of [0.22, 0.02, -0.18, -0.38]) c.quadraticCurveTo(x + 0.1, -0.52, x, -0.42);
        });
      }],
    });
    figure(pen, 0.2, 0, SIZE, { ...wear(1), hat: 'bobble' }, posed(POSES.front, { hands: [[-0.06, -0.6], [0.06, -0.58]], mood: 'shut' }));
  },
  // Somebody knits, a sheep looks on
  (pen, { white, paints }, wear) => {
    figure(pen, -0.26, 0, SIZE, { ...wear(0), hat: 'none', style: 2, legs: 'skirt' }, posed(POSES.front, { hands: [[-0.05, -0.56], [0.06, -0.56]], mood: 'smile' }), {
      held: [null, (h) => {
        h.box(paints[0], -0.12, -0.02, 0.16, 0.36, 0.02);
        for (const y of [0.06, 0.16, 0.26]) h.line(paints[1], 0.03, [-0.1, y], [0.02, y]);
        h.line(paints[2], 0.018, [-0.18, -0.1], [0.06, 0]);
      }],
    });
    figure(pen, 0.05, 0, SIZE, as(wear(1), 'sheep', lerpColor(white, paints[2], 0.55), white, { top: white, sleeve: 0.95, cloth: 0 }), posed(POSES.stand, { face: -1, mood: 'open' }));
    figure(pen, 0.33, 0, SIZE * 0.98, { ...wear(2), hat: 'fedora' }, posed(POSES.hold, { hands: [[0.12, -0.82], [0.16, -0.8]] }), { held: [null, (h) => h.box(paints[4], -0.07, -0.07, 0.17, 0.12, 0.02)] });
  },
  // A tune for the crossing
  (pen, { white, paints, gold }, wear) => {
    figure(pen, -0.24, 0, SIZE, { ...wear(0), hat: 'beret' }, posed(POSES.front, { hands: [[-0.17, -0.56], [0.17, -0.56]], mood: 'laugh' }), {
      chest: (c) => {
        c.box(paints[0], -0.17, 0.12, 0.1, 0.2, 0.02);
        for (let i = 0; i < 5; i++) c.flat(i % 2 ? white : paints[2], -0.07 + i * 0.03, 0.14, 0.03, 0.17);
        c.box(paints[0], 0.08, 0.12, 0.1, 0.2, 0.02);
      },
    });
    figure(pen, 0.1, 0, SIZE, { ...wear(1), legs: 'skirt' }, posed(POSES.wave, { mood: 'laugh' }));
    figure(pen, 0.36, 0, SIZE, as(wear(2), 'dog', gold, white, { hat: 'cap' }), posed(POSES.front, { mood: 'open' }));
  },
  // A line over the side
  (pen, fjord, wear) => {
    const { white, line, paints } = fjord;
    figure(pen, -0.3, 0, SIZE, as(wear(0), 'cat', paints[5], white), posed(POSES.stand, { mood: 'laugh' }));
    figure(pen, 0.14, 0, SIZE, { ...wear(1), hat: 'straw', style: 6 }, posed(POSES.hold, { mood: 'shut' }), {
      held: [null, (h) => {
        h.line(line, 0.03, [-0.1, 0.06], [0.72, -0.42]);
        h.line(white, 0.014, [0.72, -0.42], [0.74, 0.44]);
        h.at(0.74, 0.62, 0.36, (p) => herring(p, fjord, fjord.fish), -1.57, false, 0.05);
      }],
    });
  },
];

function serpentHead(pen: Pen, fjord: Fjord, [base, mark, belly]: readonly [string, string, string], kind: number) {
  const { look, line, white, red, gold } = fjord;
  // Frill, horns, jaw, skull
  pen.poly(mark, [[-0.02, -0.2], [-0.26, -0.32], [-0.2, -0.12], [-0.36, -0.02], [-0.18, 0.06], [-0.22, 0.24], [0, 0.14]]);
  for (const x of [0.02, 0.15]) pen.limb(gold, [[x, -0.18], [x - 0.06, -0.34], [x - 0.02, -0.44]], [0.04, 0.03, 0.012]);
  pen.blob(belly, [[-0.06, 0.06], [0.2, 0.12], [0.52, 0.1], [0.56, 0.2], [0.3, 0.27], [0, 0.22]]);
  pen.facet(red, [0.1, 0.06], [0.52, 0.05], [0.5, 0.15], [0.14, 0.15]);
  pen.blob(base, [[-0.12, 0.08], [-0.13, -0.14], [0.06, -0.25], [0.26, -0.18], [0.44, -0.1], [0.62, -0.09], [0.67, 0.02], [0.54, 0.09], [0.24, 0.08], [0.06, 0.16]]);
  for (const x of [0.3, 0.42, 0.54]) pen.poly(white, [[x - 0.03, 0.075], [x, 0.135], [x + 0.03, 0.075]], 0.006);
  pen.disc(line, 0.6, -0.04, 0.018, 0.013);
  pen.disc(lerpColor(base, red, 0.5), 0.2, 0.0, 0.055, 0.035);
  eyes(pen, [[0.14, -0.13]], 0.082, look, [0.3, kind % 2 ? -0.1 : 0.3], deep(look, base, 0.25), kind % 3 === 1 ? 0.42 : 0);
  // The captain's cap
  pen.at(0.06, -0.25, 1, (p) => {
    p.form(white, (c) => {
      c.moveTo(-0.17, 0.02);
      c.bezierCurveTo(-0.24, -0.17, 0.2, -0.2, 0.17, -0.02);
      c.closePath();
    });
    p.box(fjord.paints[2], -0.16, -0.01, 0.33, 0.055, 0.01);
    p.limb(line, [[0.13, 0.04], [0.26, 0.06]], [0.018, 0.012], 0);
    p.disc(gold, 0.04, -0.07, 0.032);
  }, -0.12);
}

// scheme-mode: semantic — bg tints the water, foregrounds for serpents, houses and clothes
export const seaSerpentFerry: PatternGenerator = {
  name: 'sea-serpent-ferry',
  displayName: 'Sea Serpent Ferry',
  description:
    'The sea serpent carries people over the fjord, a hump for each party. The last hump is the cheapest and the wettest, a goat gets off too early, a pram has the best view, and the fare is a herring.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const serpentSize = getParam(options, paramDefs, 'serpentSize');
    const designs = getParam(options, paramDefs, 'scaleDesigns');
    const passengers = getParam(options, paramDefs, 'passengers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const tone = toneOf(look);
    const paints = paintsOf(tone);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37 * serpentSize, 92);
    const [slideX, slideY, turnColor, turnParty, turnSkin] = rolls(forkRand(rand), 5);
    const skins = deckOf(rand, SKINS);
    const placeAt = forkPlaces(rand);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.013);

    const line = lerpColor(ink, tone(215, 0.14, 0.05), 0.4);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const fjord: Fjord = { look, line, white, red: tone(6, 0.44, 0.4), gold: tone(44, 0.7, 0.84), wood: tone(28, 0.5, 0.56), fish: tone(205, 0.72, 0.8), paints };
    const water = night ? tone(208, 0.24, 0.2) : tone(200, 0.6, 0.7);
    const under = night ? tone(212, 0.17, 0.13) : tone(204, 0.48, 0.58);
    const sky = night ? tone(218, 0.14, 0.1) : lerpColor(tone(200, 0.86, 0.94), white, 0.35);
    const walls = night ? [tone(200, 0.34, 0.3), tone(165, 0.24, 0.36)] : [tone(205, 0.76, 0.82), tone(155, 0.6, 0.66)];
    const crest = night ? tone(200, 0.6, 0.7) : white;
    const bodies = [tone(158, 0.44, 0.44), tone(6, 0.5, 0.56), tone(292, 0.44, 0.34), tone(42, 0.64, 0.74), tone(212, 0.38, 0.28), tone(20, 0.62, 0.66)];

    const down = 1.66;
    const period = HUMPS * PITCH + 1.72;
    const [offX, offY] = [(slideX - 0.5) * period, (slideY - 0.5) * down + 0.5];
    pen.flat(sky, -hx, -hy, hx * 2, hy * 2);

    for (const row of repeats(offY, down, hy, 1.8)) {
      const y0 = offY + row * down;
      const own = rolls(placeAt(row), 4);
      const sway = own[0] * 6;
      // Fjord walls with snow, then a shore with houses
      const ridge = (x: number, k: number) => y0 - (k ? 0.62 : 0.98) - 0.12 * Math.sin(x * (k ? 1.9 : 1.3) + sway + k * 2) - (k ? 0.13 * Math.sin(x * 4.3 + sway * 2) : 0.17 * (wrap(Math.round(x / 0.55), 2) ? 1 : -1));
      for (const k of [0, 1]) {
        const step = k ? 0.42 : 0.55;
        const tops: Dot[] = [];
        for (let i = Math.floor(-hx / step) - 1; i * step < hx + step * 2; i++) tops.push([i * step, ridge(i * step, k)]);
        pen.poly(walls[k], [[-hx - 1, y0 + 0.5], ...tops, [hx + 1, y0 + 0.5]], 0.008);
        if (k === 0) for (let i = 1; i < tops.length - 1; i++) {
          const [a, b, c] = [tops[i - 1], tops[i], tops[i + 1]];
          if (b[1] < a[1] && b[1] < c[1]) {
            // Snow between the two slopes of a top, with a jagged edge
            const [l, r] = [between(b, a, 0.6), between(b, c, 0.6)];
            pen.facet(white, b, r, [mix(b[0], r[0], 0.6), r[1] + 0.05], [mix(b[0], r[0], 0.3), r[1]], [b[0], r[1] + 0.08], [mix(b[0], l[0], 0.35), l[1] - 0.01], [mix(b[0], l[0], 0.65), l[1] + 0.05], l);
          } else if (b[1] > a[1] && b[1] > c[1]) pen.limb(lerpColor(walls[0], white, 0.75), [[b[0], b[1] + 0.03], [b[0] + 0.03, y0]], [0.016, 0.045], 0);
        }
      }
      for (const i of repeats(own[1], 0.34, hx, 0.4)) {
        const mine = rolls(placeAt(row, i, 1), 4);
        const x = own[1] + i * 0.34;
        if (mine[0] < 0.36) {
          const [w, h] = [0.2 + mine[1] * 0.08, 0.14 + mine[2] * 0.06];
          const wall = mine[3] < 0.62 ? fjord.red : mine[3] < 0.82 ? fjord.gold : white;
          pen.box(wall, x - w / 2, y0 - 0.02 - h, w, h);
          pen.poly(lerpColor(ink, walls[1], 0.25), [[x - w / 2 - 0.03, y0 - h - 0.01], [x, y0 - h - 0.14], [x + w / 2 + 0.03, y0 - h - 0.01]]);
          for (const s of [-0.055, 0.055]) pen.flat(wall === white ? line : white, x + s - 0.022, y0 - h + 0.02, 0.044, 0.055);
        } else if (mine[0] < 0.75) {
          const tree = lerpColor(walls[1], ink, 0.34 + mine[1] * 0.2);
          for (const k of [0, 1]) pen.facet(tree, [x - 0.09 + k * 0.02, y0 - 0.02 - k * 0.1], [x, y0 - 0.2 - k * 0.1], [x + 0.09 - k * 0.02, y0 - 0.02 - k * 0.1]);
        }
      }
      // Water behind the serpent
      const wave = (y: number, high: number, phase: number) => (c: Ctx) => {
        const step = 0.29;
        const first = Math.floor((-hx - phase) / step) - 1;
        c.moveTo(first * step + phase, y);
        for (let i = first; i * step + phase < hx + step; i++) c.quadraticCurveTo((i + 0.5) * step + phase, y + high, (i + 1) * step + phase, y);
      };
      const sea = (color: string | CanvasGradient, y: number, phase: number, rim: number) => pen.form(color, (c) => {
        wave(y, 0.09, phase)(c);
        c.lineTo(hx + 1, y0 + 0.9);
        c.lineTo(-hx - 1, y0 + 0.9);
        c.closePath();
      }, rim, crest);
      sea(water, y0 - 0.08, own[2] * 0.29, 0.02);

      const way = wrap(row, 2) ? -1 : 1;
      const shift = offX + wrap(row, 2) * period * 0.43 + own[3] * 0.5;
      for (const col of repeats(shift, period, hx, period)) {
        const x0 = shift + col * period;
        if (!see(x0, y0 - 0.5, period * 0.62)) continue;
        const id = col * 2 + row;
        const base = bodies[wrap(id + Math.floor(turnColor * 6), 6)];
        const mark = distinct(base, [bodies[wrap(id + 3 + Math.floor(turnColor * 6), 6)], white, line], 90);
        const extra = distinct(base, [fjord.gold, white, line], 90);
        const belly = light(look, base, 0.62);
        const design = skins[wrap(id + Math.floor(turnSkin * 9), Math.min(SKINS, designs))];
        pen.at(x0, y0, 1, (p) => {
          const left = -((HUMPS - 1) / 2) * PITCH - 0.35;
          const top = (k: number) => (k === 0 ? 0.13 : 0);
          const spine: Dot[] = [[left - 0.98, -0.5], [left - 0.82, -0.14], [left - 0.58, 0.17]];
          const wide = [0.015, 0.07, 0.11];
          for (let k = 0; k < HUMPS; k++) {
            const x = left + k * PITCH;
            const lift = DECK + 0.18 + top(k);
            spine.push([x - 0.4, -0.02], [x - 0.34, lift * 0.62], [x - 0.18, lift * 0.95], [x, lift], [x + 0.18, lift * 0.95], [x + 0.34, lift * 0.62], [x + 0.4, -0.02]);
            wide.push(0.145, 0.16, 0.17, 0.175, 0.175, 0.17, 0.165);
            if (k < HUMPS - 1) {
              spine.push([x + PITCH / 2, 0.2]);
              wide.push(0.155);
            }
          }
          const end = left + (HUMPS - 1) * PITCH;
          spine.push([end + 0.64, 0.2], [end + 0.9, -0.04], [end + 0.94, -0.46], [end + 1.02, -0.86]);
          wide.push(0.165, 0.165, 0.145, 0.13);
          const body = ribbonOf(spine, wide);
          const trace = (c: Ctx) => traceRibbon(c, body, 0, body.length);
          // Fins along the back, but not where the boards are
          for (let s = 0.5; s < body.length - 0.1; s += 0.17) {
            const [x, y] = body.at(s, 1);
            const near2 = wrap(x - left + PITCH / 2, PITCH) - PITCH / 2;
            if (y > -0.05 || (Math.abs(near2) < 0.36 && x < end + 0.5)) continue;
            p.poly(mark, [body.at(s - 0.065, 0.9), body.at(s - 0.03, 1.6), body.at(s + 0.065, 0.9)], 0.009);
          }
          p.poly(mark, [[left - 0.96, -0.44], [left - 1.24, -0.52], [left - 1.14, -0.68], [left - 1.18, -0.86], [left - 0.98, -0.72], [left - 0.78, -0.82], [left - 0.82, -0.62], [left - 0.76, -0.46]]);
          p.form(base, trace, 0.016);
          p.clip(trace, () => {
            paintSkin(p, body, design, [mark, extra], 0, body.length, 0.2);
            p.form(belly, (c) => traceRibbon(c, body, 0, body.length, -1.1, -0.52), 0.006);
          });
          p.at(end + 1.02, -0.92, 1, (head) => serpentHead(head, fjord, [base, mark, belly], wrap(id, 6)), -0.06);
          if (own[1] < 0.7) p.at(end + 1.74, -0.9, 0.2, (h) => herring(h, fjord, fjord.fish), 0.2, false, 0.05);

          for (let k = 0; k < HUMPS; k++) {
            const mine = placeAt(row, col, k + 2);
            mine();
            const roll = mine();
            const wears = Array.from({ length: 3 }, () => wearOf(look, forkRand(mine), sky, paints));
            const party = k === 0 ? 3 : [0, 1, 2, 4, 5, 6][wrap(id * 3 + k + Math.floor(turnParty * 6), 6)];
            p.at(left + k * PITCH, DECK + top(k), 1, (board) => {
              // A girth holds the board
              for (const s of [-0.2, 0.2]) board.poly(fjord.gold, [[s - 0.03, 0.02], [s + 0.03, 0.02], [s * 0.72 + 0.03, 0.36], [s * 0.72 - 0.03, 0.36]], 0.008);
              if (roll < passengers) PARTIES[party](board, fjord, (i) => wears[i]);
              railing(board, fjord, paints[wrap(id + k, 6)], k === 0 ? 1 : 3);
            });
          }
        }, 0, way < 0);
      }

      // Water in front: what is below the line stays visible
      sea(withAlpha(under, 0.66), y0 + 0.02, own[2] * 0.2 + 0.1, 0.022);
      pen.stroke(withAlpha(crest, 0.5), 0.014, wave(y0 + 0.2, 0.06, own[0]));
      for (const i of repeats(own[2] * 2, 1.9, hx, 0.4)) {
        const mine = rolls(placeAt(row, i, 9), 3);
        const x = own[2] * 2 + i * 1.9;
        const y = y0 + 0.24;
        if (mine[0] < 0.4) for (const k of [0, 1, 2]) pen.at(x + k * 0.2, y + (k % 2) * 0.07, 0.17, (p) => herring(p, fjord, fjord.fish), -0.1, mine[1] < 0.5, 0.05);
        else if (mine[0] < 0.7) {
          // The goat swims the rest
          pen.at(x, y - 0.08, 0.1, (p) => beastHead(p, 'goat', white, paints[5], 1, 'laugh'), -0.1, mine[1] < 0.5, 0.1);
          pen.stroke(crest, 0.016, (c) => c.ellipse(x, y + 0.03, 0.17, 0.04, 0, 0, Math.PI));
        } else {
          pen.poly(fjord.red, [[x - 0.09, y + 0.05], [x - 0.04, y - 0.16], [x + 0.04, y - 0.16], [x + 0.09, y + 0.05]]);
          pen.facet(white, [x - 0.065, y - 0.05], [x + 0.065, y - 0.05], [x + 0.078, y + 0.01], [x - 0.078, y + 0.01]);
          pen.disc(fjord.gold, x, y - 0.19, 0.035);
        }
      }
    }
    ctx.restore();
  },
};
