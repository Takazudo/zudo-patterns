import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'roomSize', label: 'Room Size', min: 0.8, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'radioKinds', label: 'Radio Kinds', min: 2, max: 9, step: 1, defaultValue: 9 },
  { type: 'slider', key: 'listeners', label: 'Listeners', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── People, one unit tall, standing on y = 0 ─────────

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

/** A cat, a dog or another animal that sits and looks at us, about one tall */
function sitter(pen: Pen, kind: Exclude<Kind, 'human'>, coat: string, mark: string, collar?: string, mood: Mood = 'smile', nod = 0, headgear?: (pen: Pen) => void) {
  const { look } = pen;
  const tail: Dot[] = kind === 'cat' ? [[0.2, -0.06], [0.42, -0.06], [0.5, -0.24], [0.42, -0.4]] : [[0.2, -0.06], [0.38, -0.1], [0.44, -0.2]];
  if (kind !== 'hen' && kind !== 'owl' && kind !== 'frog') pen.limb(coat, tail, tail.map((_, i) => 0.045 - i * 0.006));
  pen.blob(coat, [[0, -0.68], [0.17, -0.52], [0.28, -0.2], [0.24, -0.02], [0, 0], [-0.24, -0.02], [-0.28, -0.2], [-0.17, -0.52]]);
  pen.disc(mark, 0, -0.38, 0.11, 0.17);
  for (const s of [-1, 1]) {
    pen.ball(kind === 'hen' || kind === 'owl' ? near(look, 42, 0.68) : coat, s * 0.19, -0.03, 0.1, 0.05);
    if (kind === 'hen' || kind === 'owl') pen.blob(deep(look, coat, 0.2), [[s * 0.15, -0.54], [s * 0.3, -0.3], [s * 0.24, -0.1], [s * 0.13, -0.26]]);
    else pen.limb(coat, [[s * 0.07, -0.36], [s * 0.07, -0.04]], [0.05, 0.05]);
  }
  if (collar) pen.limb(collar, [[-0.15, -0.6], [0, -0.55], [0.15, -0.6]], [0.035, 0.035, 0.035]);
  pen.at(0, -0.78, 0.235, (p) => {
    beastHead(p, kind, coat, mark, 0, mood);
    headgear?.(p);
  }, nod, false, 0.1);
}

// ── Poses, for figures one tall that stand on y = 0 ─────────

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

/** Makes an animal in clothes out of a person */
function asBeast(look: Look, wear: Wear, kind: Exclude<Kind, 'human'>, coat: string, mark: string, colors: readonly string[] = look.brights): Wear {
  const top = distinct(coat, [wear.top, ...colors, look.pale, look.ink], 85);
  return { ...wear, kind, skin: coat, mark, style: 0, top, low: distinct(top, [distinct(coat, [wear.low, ...colors, look.pale, look.ink], 60), look.ink, look.pale], 60), hatColor: distinct(coat, [wear.hatColor, ...colors, look.pale], 70) };
}

/** Coats of animals as light and dark pairs, in the tints of the palette */
function coatsOf(look: Look): readonly (readonly [string, string])[] {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  if (single) return [[by(0.62), by(0.9)], [by(0.34), by(0.72)], [by(0.86), by(0.98)], [by(0.2), by(0.6)], [by(0.5), by(0.84)]];
  const cream = lerpColor(near(look, 40, 0.86), pale, 0.45);
  return [[near(look, 26, 0.52), cream], [lerpColor(by(0.56), near(look, 30, 0.5), 0.2), lerpColor(by(0.86), cream, 0.4)], [cream, pale], [lerpColor(near(look, 22, 0.28), ink, 0.2), near(look, 32, 0.7)], [lerpColor(near(look, 34, 0.72), pale, 0.1), cream]];
}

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

/** The colours of a scene by their use */
interface Stock {
  white: string;
  line: string;
  gold: string;
  red: string;
  blue: string;
  green: string;
  wood: string;
  stone: string;
  pool: readonly string[];
  coats: readonly (readonly [string, string])[];
}

function stockOf(look: Look, tone: Tone): Stock {
  const { ink, pale } = look;
  const [red, gold, blue, green] = [tone(6, 0.54, 0.46), tone(45, 0.76, 0.8), tone(210, 0.44, 0.32), tone(150, 0.48, 0.54)];
  return {
    white: pale,
    line: toned(look, ink, 0.08),
    gold,
    red,
    blue,
    green,
    wood: tone(28, 0.44, 0.4),
    stone: lerpColor(ink, pale, 0.52),
    pool: [red, gold, blue, tone(330, 0.68, 0.64), green, tone(285, 0.46, 0.24), tone(24, 0.64, 0.7)],
    coats: coatsOf(look),
  };
}
const poolAt = ({ pool }: Stock, n: number) => pool[wrap(n, pool.length)];

/** Dressed for the scene, as a person or as an animal. `n` spreads the kinds, so that neighbours differ. */
function castOf(look: Look, stock: Stock, rand: Rand, behind: string, n: number, beasts: readonly Exclude<Kind, 'human'>[], people = 0.5): Wear {
  const [a, b] = rolls(rand, 2);
  const wear = wearOf(look, rand, behind, stock.pool);
  if (a < people || beasts.length === 0) return wear;
  const kind = beasts[wrap(n, beasts.length)];
  const [coat, mark] = stock.coats[Math.floor(b * stock.coats.length)];
  const green = near(look, 120, 0.56);
  const [skin, soft] = kind === 'frog' ? [green, light(look, green, 0.55)] : kind === 'hen' || kind === 'sheep' ? [lerpColor(look.pale, coat, 0.12), stock.coats[1][0]] : [coat, mark];
  return asBeast(look, wear, kind, distinct(behind, [skin, light(look, skin, 0.4), deep(look, skin, 0.4)], 45), soft, stock.pool);
}

interface Shed {
  stock: Stock;
  sky: string;
  grass: string;
  wood: string;
  glow: string;
  dark: string;
}

// ── Radios: they stand on y = 0, about 0.9 wide and 0.75 high ─────────

interface Case {
  body: string;
  cloth: string;
  mark: string;
}
const dial = (p: Pen, { glow }: Shed, x: number, y: number, r: number, turn: number) => {
  p.ball(glow, x, y, r, r, 0, 0.02);
  for (let k = 0; k < 7; k++) p.line(p.look.ink, 0.012, polar(r * 0.72, Math.PI + (k * Math.PI) / 6, x, y), polar(r * 0.9, Math.PI + (k * Math.PI) / 6, x, y));
  p.line(near(p.look, 5, 0.5), 0.026, [x, y], polar(r * 0.75, Math.PI * (1.2 + turn * 0.6), x, y));
};
const knob = (p: Pen, color: string, x: number, y: number, r = 0.045) => {
  p.ball(color, x, y, r, r, 0, 0.016);
  p.line(p.look.ink, 0.014, [x, y], [x + r * 0.5, y - r * 0.6]);
};
/** Cloth over the loudspeaker */
function speaker(p: Pen, { cloth, mark }: Case, shape: (c: Ctx) => void, [x, y, w, h]: readonly [number, number, number, number], kind: number) {
  p.form(cloth, shape, 0.02);
  p.clip(shape, () => {
    if (kind === 0) for (let i = 0; i < 9; i++) p.flat(mark, x + (i * w) / 8 - 0.014, y, 0.028, h);
    else if (kind === 1) for (let i = 0; i < 7; i++) p.flat(mark, x, y + (i * h) / 6 - 0.013, w, 0.026);
    else for (let i = -8; i < 9; i++) {
      p.line(mark, 0.016, [x + i * 0.075, y + h], [x + i * 0.075 + h, y]);
      p.line(mark, 0.016, [x + i * 0.075, y], [x + i * 0.075 + h, y + h]);
    }
  });
}
type Radio = (p: Pen, shed: Shed, c: Case, turn: number) => void;
const RADIOS: readonly Radio[] = [
  // Arched like a chapel
  (p, shed, c, turn) => {
    const arch = (w: number, h: number, low: number) => (g: Ctx) => {
      g.moveTo(-w, low);
      g.lineTo(-w, low - h * 0.45);
      g.bezierCurveTo(-w, low - h * 0.85, -w * 0.4, low - h, 0, low - h);
      g.bezierCurveTo(w * 0.4, low - h, w, low - h * 0.85, w, low - h * 0.45);
      g.lineTo(w, low);
      g.closePath();
    };
    p.form(c.body, arch(0.36, 0.86, 0));
    speaker(p, c, arch(0.25, 0.42, -0.36), [-0.25, -0.78, 0.5, 0.42], 0);
    dial(p, shed, 0, -0.2, 0.11, turn);
    for (const s of [-1, 1]) knob(p, c.mark, s * 0.22, -0.13);
    p.box(deep(p.look, c.body, 0.3), -0.4, -0.05, 0.8, 0.07, 0.02);
  },
  // Wide, with two knobs and a long scale
  (p, shed, c, turn) => {
    p.box(c.body, -0.48, -0.56, 0.96, 0.54, 0.09);
    speaker(p, c, (g) => g.roundRect(-0.41, -0.49, 0.46, 0.4, 0.04), [-0.41, -0.49, 0.46, 0.4], 2);
    p.box(shed.glow, 0.1, -0.48, 0.31, 0.17, 0.02);
    for (let k = 0; k < 6; k++) p.line(p.look.ink, 0.012, [0.14 + k * 0.046, -0.45], [0.14 + k * 0.046, -0.4 + (k % 2) * 0.03]);
    p.line(near(p.look, 5, 0.5), 0.024, [0.15 + turn * 0.2, -0.47], [0.15 + turn * 0.2, -0.33]);
    for (const x of [0.17, 0.33]) knob(p, c.mark, x, -0.18, 0.06);
  },
  // A ball on a foot
  (p, shed, c, turn) => {
    p.box(deep(p.look, c.body, 0.3), -0.2, -0.08, 0.4, 0.08, 0.02);
    p.ball(c.body, 0, -0.44, 0.39);
    speaker(p, c, (g) => g.arc(0, -0.44, 0.3, 0, TAU), [-0.3, -0.74, 0.6, 0.6], 1);
    dial(p, shed, 0, -0.44, 0.13, turn);
    for (const s of [-1, 1]) knob(p, c.mark, s * 0.24, -0.16, 0.04);
  },
  // To carry about, if one is strong
  (p, shed, c, turn) => {
    p.stroke(deep(p.look, c.body, 0.4), 0.05, (g) => g.arc(0, -0.5, 0.26, Math.PI, 0));
    p.box(c.body, -0.42, -0.54, 0.84, 0.54, 0.05);
    p.flat(c.mark, -0.42, -0.36, 0.84, 0.045);
    speaker(p, c, (g) => g.arc(-0.19, -0.18, 0.13, 0, TAU), [-0.32, -0.31, 0.26, 0.26], 1);
    dial(p, shed, 0.18, -0.18, 0.12, turn);
    for (const x of [-0.3, -0.18, -0.06, 0.06]) p.box(shed.glow, x, -0.48, 0.09, 0.07, 0.015, 0.014);
  },
  // With a horn
  (p, shed, c, turn) => {
    p.curve(p.look.ink, 0.12, [[0.2, -0.3], [0.3, -0.52], [0.1, -0.6]]);
    p.curve(c.mark, 0.08, [[0.2, -0.3], [0.3, -0.52], [0.1, -0.6]]);
    p.blob(c.cloth, [[0.12, -0.55], [-0.16, -0.36], [-0.44, -0.4], [-0.52, -0.66], [-0.38, -0.92], [-0.1, -0.82], [0.12, -0.66]]);
    p.blob(deep(p.look, c.cloth, 0.35), [[-0.3, -0.4], [-0.46, -0.48], [-0.48, -0.68], [-0.36, -0.86], [-0.22, -0.68]], 0.018);
    p.box(c.body, -0.32, -0.3, 0.68, 0.3, 0.03);
    dial(p, shed, -0.1, -0.13, 0.095, turn);
    for (const x of [0.12, 0.26]) knob(p, c.mark, x, -0.14);
  },
  // Round top with lamps, like in a dance hall
  (p, shed, c, turn) => {
    const top = (r: number) => (g: Ctx) => {
      g.moveTo(-r, 0);
      g.lineTo(-r, -0.52);
      g.arc(0, -0.52, r, Math.PI, 0);
      g.lineTo(r, 0);
      g.closePath();
    };
    p.form(c.body, top(0.39));
    p.form(c.mark, top(0.32), 0.018);
    p.form(shed.glow, top(0.26), 0.018);
    speaker(p, c, (g) => g.rect(-0.26, -0.34, 0.52, 0.34), [-0.26, -0.34, 0.52, 0.34], 0);
    dial(p, shed, 0, -0.54, 0.14, turn);
  },
  // All valves, no case
  (p, shed, c, turn) => {
    for (const [k, x] of [-0.3, -0.08, 0.14, 0.34].entries()) {
      p.box(lerpColor(shed.glow, p.look.pale, 0.2), x - 0.075, -0.66 - (k % 2) * 0.07, 0.15, 0.36, [0.075, 0.075, 0.02, 0.02], 0.02);
      p.curve(near(p.look, 20, 0.6), 0.024, [[x - 0.03, -0.36], [x - 0.02, -0.54], [x + 0.02, -0.54], [x + 0.03, -0.36]]);
      p.flat(shed.dark, x - 0.08, -0.36, 0.16, 0.06);
    }
    p.box(c.body, -0.46, -0.32, 0.92, 0.32, 0.03);
    for (const x of [-0.3, 0.3]) dial(p, shed, x, -0.15, 0.1, x > 0 ? turn : 1 - turn);
    speaker(p, c, (g) => g.arc(0, -0.16, 0.12, 0, TAU), [-0.12, -0.28, 0.24, 0.24], 2);
  },
  // A tall one on legs
  (p, shed, c, turn) => {
    for (const s of [-1, 1]) p.line(deep(p.look, c.body, 0.4), 0.05, [s * 0.22, -0.14], [s * 0.28, 0]);
    p.box(c.body, -0.3, -0.88, 0.6, 0.76, 0.05);
    speaker(p, c, (g) => g.roundRect(-0.22, -0.5, 0.44, 0.32, 0.03), [-0.22, -0.5, 0.44, 0.32], 2);
    dial(p, shed, -0.08, -0.68, 0.12, turn);
    for (const y of [-0.76, -0.62]) knob(p, c.mark, 0.17, y, 0.05);
  },
  // Made from the biscuit tin
  (p, shed, c, turn) => {
    p.box(c.body, -0.36, -0.6, 0.72, 0.6, 0.06);
    p.box(c.mark, -0.4, -0.68, 0.8, 0.13, 0.05);
    speaker(p, c, (g) => g.arc(-0.1, -0.27, 0.2, 0, TAU), [-0.3, -0.47, 0.4, 0.4], 1);
    dial(p, shed, 0.22, -0.38, 0.09, turn);
    knob(p, c.mark, 0.22, -0.16, 0.05);
    p.curve(near(p.look, 5, 0.5), 0.022, [[0.36, -0.3], [0.5, -0.4], [0.46, -0.16], [0.36, -0.12]]);
  },
];

// ── What was on yesterday: small brown pictures that ride on the waves ─────────

function memory(p: Pen, kind: number, brown: string, paper: string) {
  p.ball(paper, 0, 0, 0.24, 0.24, 0, 0.03);
  p.arc(brown, 0.018, 0, 0, 0.2, 0, TAU);
  if (kind === 0) { // Sun
    p.disc(brown, 0, 0, 0.075);
    for (let k = 0; k < 8; k++) p.line(brown, 0.024, polar(0.105, k * 0.785), polar(0.15, k * 0.785));
  } else if (kind === 1) { // The old mouse
    p.blob(brown, [[-0.12, 0.08], [-0.06, -0.04], [0.04, -0.04], [0.14, 0.05], [0.04, 0.09]], 0);
    for (const x of [-0.0, 0.05]) p.disc(brown, x, -0.05, 0.035);
    p.curve(brown, 0.018, [[-0.11, 0.07], [-0.16, 0.02], [-0.13, -0.05]]);
    p.disc(paper, 0.08, 0.02, 0.012);
  } else if (kind === 2) { // Rain
    p.blob(brown, [[-0.13, 0], [-0.08, -0.08], [0.02, -0.1], [0.1, -0.06], [0.13, 0.01], [0, 0.03]], 0);
    for (const x of [-0.08, 0, 0.08]) p.line(brown, 0.022, [x, 0.06], [x - 0.025, 0.13]);
  } else if (kind === 3) { // Trumpet
    p.line(brown, 0.034, [-0.13, 0], [0.05, 0]);
    p.facet(brown, [0.03, 0], [0.14, -0.09], [0.14, 0.09]);
    p.stroke(brown, 0.022, (c) => c.ellipse(-0.03, 0.02, 0.06, 0.05, 0, 0, TAU));
  } else { // Ball in the net
    p.arc(brown, 0.026, 0, 0, 0.09, 0, TAU);
    p.facet(brown, ...Array.from({ length: 5 }, (_, i) => polar(0.045, i * 1.257 - 1.57)));
    for (let k = 0; k < 5; k++) p.line(brown, 0.016, polar(0.05, k * 1.257 - 1.57), polar(0.09, k * 1.257 - 1.57));
  }
}

function tools(p: Pen, { stock }: Shed, steel: string) {
  // Saw, hammer, spanner
  p.poly(steel, [[-0.24, 0.02], [0.02, 0.08], [0.02, 0.13], [-0.24, 0.13]], 0.014);
  p.box(stock.red, -0.33, 0, 0.1, 0.14, 0.03, 0.014);
  p.line(stock.wood, 0.034, [0.15, 0.06], [0.15, 0.32]);
  p.box(steel, 0.07, 0, 0.16, 0.07, 0.015, 0.014);
  p.line(steel, 0.034, [0.32, 0.05], [0.32, 0.27]);
  p.arc(steel, 0.034, 0.32, 0.02, 0.04, 0.4, 5.2);
}

const WIDE = 2.56;
const HIGH = 2.3;
const [WALL, EAVE, RIDGE] = [1.12, -1.08, -1.6];

// scheme-mode: semantic — bg tints the garden outside, warm tints the rooms, foregrounds the radios and the waves
export const grandfatherShedRadio: PatternGenerator = {
  name: 'grandfather-shed-radio',
  displayName: 'Grandfather Shed Radio',
  description:
    'Grandfather has built a radio in the shed that only gets yesterday: he knows the weather already, the cat hears an old mouse, a neighbour at the window asks for last week, and two wires still have to be explained.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const roomSize = getParam(options, paramDefs, 'roomSize');
    const kinds = Math.round(getParam(options, paramDefs, 'radioKinds'));
    const listeners = getParam(options, paramDefs, 'listeners');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const tone = toneOf(look);
    const stock = stockOf(look, tone);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.19, 56);
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, RADIOS.length);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.024);

    const sky = lerpColor(tone([205, 150, 285, 45][Math.floor(hue * 4)], night ? 0.24 : 0.76, night ? 0.12 : 0.88), bg, night ? 0.35 : 0.25);
    const shed: Shed = {
      stock, sky,
      grass: lerpColor(tone(130, night ? 0.4 : 0.6, night ? 0.26 : 0.7), sky, 0.25),
      wood: night ? lerpColor(stock.wood, ink, 0.25) : stock.wood,
      glow: light(look, stock.gold, 0.5),
      dark: lerpColor(ink, pale, 0.12),
    };
    pen.flat(sky, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    const start = Math.floor(first * 70);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH + 0.8];
    const cloud = night ? light(look, sky, 0.1) : light(look, sky, 0.45);
    const plank = deep(look, shed.wood, 0.3);

    for (const row of repeats(offY, HIGH, hy, HIGH)) {
      const y = offY + row * HIGH;
      const shift = offX + wrap(row, 2) * WIDE * 0.5;
      const cols = repeats(shift, WIDE, hx, WIDE).filter((col) => see(shift + col * WIDE, y - 0.9, 1.9));
      pen.flat(shed.grass, -hx - 0.1, y, hx * 2 + 0.2, 0.2);
      pen.flat(deep(look, shed.grass, 0.18), -hx - 0.1, y + 0.17, hx * 2 + 0.2, 0.05);
      for (const col of cols) {
        // Between two sheds: a cloud, a fence, flowers
        const x = shift + (col + 0.5) * WIDE;
        for (const [dx, dy, r] of [[-0.16, -1.42, 0.12], [0, -1.48, 0.17], [0.18, -1.42, 0.13]]) pen.disc(cloud, x + dx, y + dy, r);
        pen.flat(cloud, x - 0.28, y - 1.42, 0.58, 0.12, 0.06);
        for (let k = -1; k < 2; k++) pen.poly(night ? lerpColor(ink, pale, 0.5) : pale, [[x + k * 0.1 - 0.035, y], [x + k * 0.1 - 0.035, y - 0.3], [x + k * 0.1, y - 0.36], [x + k * 0.1 + 0.035, y - 0.3], [x + k * 0.1 + 0.035, y]], 0.016);
        pen.flat(night ? lerpColor(ink, pale, 0.5) : pale, x - 0.16, y - 0.2, 0.32, 0.045);
      }
      for (const col of cols) {
        const x = shift + col * WIDE;
        const n = col * 3 + row * 5 + start;
        const random = place(row, col);
        const own = rolls(random, 8);
        const room = lerpColor(tone([40, 330, 200, 150][wrap(n, 4)], night ? 0.5 : 0.84, night ? 0.44 : 0.94), night ? ink : pale, night ? 0.35 : 0.2);
        const roof = distinct(sky, [poolAt(stock, n * 2 + 1), poolAt(stock, n * 2 + 2), ink], 60);
        const guests = [forkRand(random), forkRand(random), forkRand(random), forkRand(random)];
        pen.at(x, y, roomSize, (p) => {
          // Waves, as thick arcs that go out through the roof
          const mast: Dot = [0.16, RIDGE - 0.22];
          for (const [k, r] of [0.62, 0.44, 0.26].entries()) {
            const color = distinct(sky, [poolAt(stock, n + k * 2), poolAt(stock, n + k * 2 + 1), pale, ink], 70);
            p.arc(night ? deep(look, color, 0.2) : color, 0.09, mast[0], mast[1], r, Math.PI * 1.08, Math.PI * 1.92);
          }
          // Room, cut open
          const inside = (c: Ctx) => {
            c.moveTo(-WALL, 0);
            c.lineTo(-WALL, EAVE);
            c.lineTo(0, RIDGE);
            c.lineTo(WALL, EAVE);
            c.lineTo(WALL, 0);
            c.closePath();
          };
          p.form(room, inside);
          p.clip(inside, () => {
            if (p.pixel > 40) for (let k = -4; k < 5; k++) p.line(deep(look, room, night ? 0.25 : 0.1), 0.018, [k * 0.25, -1.7], [k * 0.25, 0]);
            // Light under the lamp
            p.facet(withAlpha(shed.glow, night ? 0.22 : 0.5), [-0.5, -1.12], [-0.34, -1.12], [0.1, 0], [-1, 0]);
            p.flat(shed.wood, -WALL, -0.08, WALL * 2, 0.1);
          });
          // The aerial goes up from the radio
          p.line(shed.dark, 0.035, [mast[0], -0.9], mast);
          for (const s of [-1, 1]) p.line(shed.dark, 0.03, [mast[0], mast[1] + 0.13], [mast[0] + s * 0.15, mast[1] - 0.02]);
          for (const s of [-1, 1]) p.box(shed.wood, s > 0 ? WALL - 0.05 : -WALL - 0.05, EAVE, 0.1, -EAVE, 0.01);
          for (const s of [-1, 1]) p.poly(roof, [[0, RIDGE - 0.15], [s * (WALL + 0.2), EAVE - 0.04], [s * (WALL + 0.2), EAVE + 0.09], [0, RIDGE + 0.02]]);
          p.ball(shed.dark, mast[0], mast[1], 0.045);

          // Window, with somebody who wants last week
          const view = night ? deep(look, sky, 0.1) : light(look, sky, 0.3);
          const [wx, wy] = [0.76, -0.92];
          p.box(view, wx - 0.2, wy - 0.02, 0.4, 0.42, 0.02);
          if (own[0] < listeners) p.clip((c) => c.rect(wx - 0.2, wy - 0.02, 0.4, 0.42), () => {
            const wear = castOf(look, stock, guests[0], view, n, ['goat', 'dog', 'hen', 'donkey', 'owl'], 0.6);
            p.at(wx + 0.02, wy + 0.95, 0.92, (q) => drawPerson(q, { ...wear, child: false }, { ...POSES.front, face: -1, mood: 'open' }));
          });
          p.stroke(shed.wood, 0.045, (c) => c.rect(wx - 0.2, wy - 0.02, 0.4, 0.42));
          p.box(light(look, shed.wood, 0.2), wx - 0.25, wy + 0.4, 0.5, 0.06, 0.01, 0.016);

          p.at(-0.76, -1.0, 0.92, (q) => tools(q, shed, lerpColor(ink, pale, night ? 0.7 : 0.55)));
          // Lamp
          p.line(shed.dark, 0.02, [-0.42, -1.42], [-0.42, -1.2]);
          p.poly(stock.red, [[-0.47, -1.24], [-0.37, -1.24], [-0.29, -1.12], [-0.55, -1.12]], 0.02);
          p.ball(shed.glow, -0.42, -1.1, 0.045, 0.035, 0, 0.012);

          // Bench and radio
          p.box(light(look, shed.wood, 0.15), -0.42, -0.34, 1.04, 0.07, 0.01);
          for (const bx of [-0.34, 0.5]) p.box(shed.wood, bx, -0.28, 0.06, 0.24, 0);
          const body = distinct(room, [poolAt(stock, n * 2), poolAt(stock, n * 2 + 3), ink, pale], 80);
          const cloth = distinct(body, [light(look, stock.wood, 0.5), pale, ink], 70);
          const kind = deck[wrap(col * 2 + row * 3, kinds)];
          p.at(0.1, -0.34, 0.92, (q) => RADIOS[kind](q, shed, { body, cloth, mark: distinct(cloth, [body, stock.gold, plank, pale], 60) }, own[1]));
          // Spare parts below
          p.box(stock.blue, 0.04, -0.2, 0.3, 0.16, 0.02);
          for (const [k, dx] of [0.1, 0.19, 0.28].entries()) p.box([stock.gold, stock.red, pale][k], dx - 0.025, -0.27, 0.05, 0.09, 0.01, 0.012);

          // Grandfather, with the two wires that are left
          const old = wearOf(look, guests[1], room, [poolAt(stock, n + 2), poolAt(stock, n + 4)]);
          p.at(-0.66, -0.06, 1, (q) => drawPerson(q, { ...old, style: 6, hair: light(look, stock.stone, 0.6), child: false, legs: 'trousers', hem: 0, hat: wrap(n, 3) ? 'beret' : 'none', hatColor: distinct(room, [poolAt(stock, n + 1), ink], 80), cloth: 4, sleeve: 1, build: 1.15 }, { ...POSES.hold, hands: [[0.2, -0.76], [0.26, -0.6]], mood: own[2] < 0.5 ? 'laugh' : 'open' }, {
            held: [(h) => {
              h.curve(distinct(room, [stock.red, ink], 60), 0.034, [[-0.06, 0.18], [0.03, 0.06], [0, -0.06], [0.08, -0.16]]);
              h.disc(stock.gold, 0.09, -0.17, 0.024);
            }, (h) => {
              h.curve(distinct(room, [stock.blue, ink], 60), 0.034, [[-0.04, 0.2], [0.05, 0.1], [0.04, -0.02], [0.13, -0.08]]);
              h.disc(stock.gold, 0.14, -0.08, 0.024);
            }],
          }));
          // Those who listen
          if (own[3] < listeners) {
            const wear = castOf(look, stock, guests[2], room, n + 1, ['bear', 'hare', 'pig', 'mouse'], 0.6);
            p.at(0.84, -0.06, 0.86, (q) => {
              q.box(stock.green, -0.12, -0.24, 0.3, 0.24, 0.02);
              drawPerson(q, { ...wear, child: true }, { ...POSES.sit, hands: [[0.12, -0.72], [0.3, -0.4]], mood: own[4] < 0.5 ? 'smile' : 'shut' });
            }, 0, true);
          }
          // The cat hears an old mouse
          if (own[5] < listeners) {
            const [coat, mark] = stock.coats[wrap(n, stock.coats.length)];
            const pet = wrap(n, 4) === 2 ? 'dog' : 'cat';
            p.at(-0.2, -0.04, 0.52, (q) => sitter(q, pet, distinct(room, [coat, deep(look, coat, 0.4), light(look, coat, 0.5)], 60), mark, stock.red, 'open', -0.12));
          }
          // Yesterday rides on the wave
          p.at(mast[0] + 0.52, mast[1] - 0.12, 1, (q) => memory(q, wrap(n * 2 + row, 5), lerpColor(stock.wood, ink, 0.45), lerpColor(pale, stock.gold, 0.25)));
        });
      }
    }
    ctx.restore();
  },
};
