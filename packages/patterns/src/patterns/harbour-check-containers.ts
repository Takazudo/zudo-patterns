import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boxSize', label: 'Box Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'checkPlans', label: 'Check Plans', min: 1, max: 4, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'dockers', label: 'Dockers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Animals ─────────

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

// ── Checks ─────────

/** Fills a rectangle with a checked cloth of three colours. `s` is the size of one check. */
function plaid(pen: Pen, plan: number, [a, b, c]: readonly [string, string, string], s: number, x: number, y: number, w: number, h: number) {
  const { ctx } = pen;
  const [i0, i1] = [Math.floor(x / s), Math.ceil((x + w) / s)];
  const [j0, j1] = [Math.floor(y / s), Math.ceil((y + h) / s)];
  const fill = (color: string, trace: () => void) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    trace();
    ctx.fill();
  };
  const columns = (from: number, wide: number, every = 1) => {
    for (let i = i0; i < i1; i++) if (wrap(i, every) === 0) ctx.rect((i + from) * s, y, wide * s, h);
  };
  const rows = (from: number, wide: number, every = 1) => {
    for (let j = j0; j < j1; j++) if (wrap(j, every) === 0) ctx.rect(x, (j + from) * s, w, wide * s);
  };
  const crossings = (from: number, wide: number) => {
    for (let i = i0; i < i1; i++) for (let j = j0; j < j1; j++) ctx.rect((i + from) * s, (j + from) * s, wide * s, wide * s);
  };
  const half = lerpColor(a, b, 0.5);
  fill(a, () => ctx.rect(x, y, w, h));
  if (plan === 0 || plan === 1 || plan === 6) {
    const wide = plan === 1 ? 0.62 : 0.5;
    fill(half, () => columns(0, wide));
    fill(half, () => rows(0, wide));
    fill(b, () => crossings(0, wide));
    if (plan !== 0) {
      const at = plan === 1 ? 0.26 : 0.7;
      fill(c, () => columns(at, 0.1));
      fill(c, () => rows(at, 0.1));
    }
  } else if (plan === 2) {
    fill(b, () => columns(0.1, 0.13));
    fill(b, () => rows(0.1, 0.13));
    fill(c, () => columns(0.6, 0.06));
    fill(c, () => rows(0.6, 0.06));
  } else if (plan === 3) fill(b, () => {
    for (let i = i0; i < i1; i++) for (let j = j0; j < j1; j++) if (wrap(i + j, 2)) ctx.rect(i * s, j * s, s, s);
  });
  else if (plan === 4) {
    fill(b, () => {
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) if (wrap(i + j, 2)) {
        ctx.moveTo(i * s, (j - 1) * s);
        ctx.lineTo((i + 1) * s, j * s);
        ctx.lineTo(i * s, (j + 1) * s);
        ctx.lineTo((i - 1) * s, j * s);
        ctx.closePath();
      }
    });
    for (let i = i0 - (j1 - j0) - 2; i <= i1 + (j1 - j0) + 2; i++) if (wrap(i, 2)) for (const d of [-1, 1]) pen.line(c, s * 0.07, [i * s, (j0 - 1) * s], [(i + d * (j1 - j0 + 2)) * s, (j1 + 1) * s]);
  } else if (plan === 5) fill(b, () => {
    // Broken checks with four teeth
    for (let i = i0; i < i1; i++) for (let j = j0; j < j1; j++) for (const [k, [px, py]] of [[0, 0], [0.5, 0], [1, 0.5], [0.75, 0.5], [0.5, 0.25], [0.5, 0.5], [0.75, 0.75], [0.5, 1], [0.5, 0.75], [0.25, 0.5], [0, 0.5], [0.25, 0.25]].entries()) {
      if (k === 0) ctx.moveTo((i + px) * s, (j + py) * s);
      else ctx.lineTo((i + px) * s, (j + py) * s);
    }
  });
  else if (plan === 7) {
    fill(b, () => columns(0, 0.34));
    fill(c, () => columns(0.6, 0.12));
    fill(lerpColor(b, c, 0.5), () => rows(0.42, 0.2));
  } else if (plan === 8) {
    fill(half, () => columns(0, 0.18));
    fill(half, () => columns(0.3, 0.18));
    fill(b, () => rows(0, 0.18));
    fill(b, () => rows(0.3, 0.18));
    fill(c, () => crossings(0.68, 0.16));
  } else {
    fill(b, () => rows(0, 0.42));
    fill(c, () => {
      for (let i = i0; i < i1; i++) for (let j = j0; j < j1; j++) ctx.rect((i + 0.25 + (wrap(j, 2) ? 0.5 : 0)) * s, (j + 0.42) * s, s * 0.3, s * 0.58);
    });
  }
}

// ── The scene ─────────

/** At least eight strong tones, neighbours differ in hue or in brightness */
function poolOf(look: Look, levels: readonly number[] = [0.5, 0.66, 0.38]): string[] {
  const base = look.single ? [look.brights[0]] : look.brights;
  const pool: string[] = [];
  for (let i = 0; pool.length < Math.max(8, base.length); i++) {
    const round = Math.floor(i / base.length);
    pool.push(toned(look, base[i % base.length], levels[(i + round) % levels.length]));
  }
  return pool;
}

/** Someone for the scene: a person, or an animal in clothes with the chance `wild` */
function anyone(look: Look, rand: Rand, behind: string, pool: readonly string[], beasts: readonly Exclude<Kind, 'human'>[] = [], wild = 0): Wear {
  const [chance, kind, coat] = rolls(rand, 3);
  const wear = wearOf(look, rand, behind, pool);
  if (chance >= wild || beasts.length === 0) return wear;
  const [fur, mark] = pick(coatsOf(look), coat);
  return asBeast(look, wear, pick(beasts, kind), distinct(behind, [fur, light(look, fur, 0.4), deep(look, fur, 0.4)], 40), mark, pool);
}

const posed = (pose: Pose, change: Partial<Pose>): Pose => ({ ...pose, ...change });

interface Port {
  sky: string;
  haze: string;
  sea: string;
  quay: string;
  steel: string;
  room: string;
  glow: string;
  pool: readonly string[];
}

// ── Containers, 1.6 wide and 0.8 high, from their upper left corner ─────────

const W = 1.6;
const H = 0.8;

function frame(pen: Pen, color: string) {
  const { look } = pen;
  const rail = deep(look, color, 0.22);
  pen.flat(rail, 0, 0, W, 0.075);
  pen.flat(rail, 0, H - 0.075, W, 0.075);
  for (const x of [0, W - 0.075]) pen.flat(rail, x, 0, 0.075, H);
  for (const x of [0, W - 0.11]) for (const y of [0, H - 0.09]) pen.flat(deep(look, color, 0.55), x, y, 0.11, 0.09);
}

/** 0 plain, 1 a round mark, 2 a crossed one, 3 double doors */
function container(pen: Pen, color: string, sign: number, chalk: string) {
  const { look } = pen;
  pen.box(color, 0, 0, W, H);
  if (sign === 3) {
    pen.flat(light(look, color, 0.12), 0.09, 0.09, W / 2 - 0.1, H - 0.18);
    pen.flat(light(look, color, 0.12), W / 2 + 0.01, 0.09, W / 2 - 0.1, H - 0.18);
    for (const x of [0.32, 0.6, 1, 1.28]) {
      pen.line(deep(look, color, 0.5), 0.035, [x, 0.1], [x, H - 0.1]);
      pen.line(deep(look, color, 0.5), 0.04, [x, 0.46], [x + 0.11, 0.46]);
    }
  } else {
    const ribs = pen.pixel > 34 ? 11 : 6;
    const step = (W - 0.16) / ribs;
    for (let i = 0; i < ribs; i++) {
      pen.flat(deep(look, color, 0.24), 0.08 + i * step, 0.08, step * 0.3, H - 0.16);
      pen.flat(light(look, color, 0.2), 0.08 + i * step + step * 0.3, 0.08, step * 0.24, H - 0.16);
    }
  }
  if (sign === 1) pen.arc(chalk, 0.12, W / 2, H / 2, 0.2, 0, TAU);
  if (sign === 2) for (const s of [-1, 1]) pen.line(chalk, 0.12, [W / 2 - 0.2, H / 2 - 0.2 * s], [W / 2 + 0.2, H / 2 + 0.2 * s]);
  frame(pen, color);
}

type Room = 'band' | 'mice' | 'garden' | 'nap' | 'bath' | 'chess';
const ROOMS: readonly Room[] = ['band', 'mice', 'garden', 'nap', 'bath', 'chess'];

/** A container without its long side: somebody has moved in */
function openBox(pen: Pen, port: Port, color: string, room: Room, rand: Rand) {
  const { look } = pen;
  const { pool } = port;
  const wall = room === 'garden' ? lerpColor(near(look, 200, 0.8), look.pale, 0.3) : room === 'bath' ? lerpColor(near(look, 180, 0.76), look.pale, 0.3) : port.room;
  const floor = 0.72;
  const coats = coatsOf(look);
  pen.box(wall, 0, 0, W, H);
  const one = (x: number, size: number, pose: Pose, kinds: readonly Exclude<Kind, 'human'>[], extra?: Extras, mirror = false) => {
    const wear = anyone(look, rand, wall, pool, kinds, 1);
    pen.at(x, floor, size, (p) => drawPerson(p, wear, pose, extra), 0, mirror, 0.03);
  };
  const lamp = (x: number, tone: string) => {
    pen.disc(lerpColor(wall, port.glow, 0.5), x, 0.24, 0.24);
    pen.line(look.ink, 0.02, [x, 0.06], [x, 0.17]);
    pen.poly(tone, [[x - 0.05, 0.15], [x + 0.05, 0.15], [x + 0.12, 0.25], [x - 0.12, 0.25]]);
  };
  if (room === 'band') {
    for (let i = 0; i < 6; i++) pen.flat(lerpColor(wall, pool[1], 0.3), 0.1 + i * 0.25, 0.06, 0.12, 0.68);
    const brass = near(look, 45, 0.68);
    one(0.34, 0.58, posed(POSES.hold, { mood: 'open' }), ['fox', 'cat', 'dog'], { held: [null, (h) => h.limb(brass, [[-0.04, -0.12], [0.16, -0.14], [0.34, -0.16]], [0.014, 0.024, 0.1])] });
    one(0.86, 0.58, posed(POSES.front, { hands: [[-0.16, -0.6], [0.14, -0.6]], mood: 'laugh' }), ['bear', 'pig'], { held: [null, null], chest: (c) => {
      c.box(pool[0], -0.14, 0.12, 0.28, 0.2, 0.02);
      for (let i = 0; i < 4; i++) c.flat(look.pale, -0.09 + i * 0.05, 0.12, 0.024, 0.2);
    } });
    pen.box(pool[2], 1.16, 0.5, 0.32, 0.22, 0.05);
    pen.flat(look.pale, 1.16, 0.55, 0.32, 0.05);
    one(1.36, 0.48, posed(POSES.cheer, { hands: [[-0.26, -0.7], [0.2, -0.96]], mood: 'open' }), ['frog', 'hen']);
    pen.box(pool[2], 1.2, 0.54, 0.3, 0.18, 0.05);
    pen.flat(look.pale, 1.2, 0.6, 0.3, 0.05);
  } else if (room === 'mice') {
    lamp(0.8, pool[0]);
    for (const x of [0.24, 1.2]) {
      pen.box(near(look, 200, 0.76), x, 0.16, 0.2, 0.2, 0.02);
      pen.line(look.pale, 0.02, [x + 0.1, 0.16], [x + 0.1, 0.36]);
    }
    one(0.46, 0.5, posed(POSES.sit, { mood: 'smile' }), ['mouse']);
    one(1.14, 0.5, posed(POSES.sit, { mood: 'laugh' }), ['mouse'], undefined, true);
    pen.box(near(look, 28, 0.42), 0.58, 0.54, 0.44, 0.05);
    pen.line(near(look, 28, 0.3), 0.05, [0.8, 0.58], [0.8, floor]);
    pen.poly(near(look, 48, 0.8), [[0.7, 0.54], [0.92, 0.54], [0.92, 0.43]]);
    one(0.2, 0.34, POSES.wave, ['mouse']);
    one(1.42, 0.36, POSES.cheer, ['mouse']);
  } else if (room === 'garden') {
    pen.disc(near(look, 48, 0.82), 1.32, 0.22, 0.11);
    pen.flat(near(look, 120, 0.42), 0, 0.6, W, 0.2);
    for (const [x, k] of [[0.34, 0], [0.62, 1], [1.4, 0]]) {
      pen.line(near(look, 120, 0.34), 0.035, [x, 0.64], [x, 0.34]);
      for (let i = 0; i < 6; i++) pen.disc(pool[(k + 1) % pool.length], ...polar(0.075, (i * TAU) / 6, x, 0.3), 0.055);
      pen.disc(port.glow, x, 0.3, 0.05);
    }
    pen.at(1.02, 0.7, 0.42, (p) => sitter(p, 'hen', coats[2][0], coats[2][1], pool[0]), 0, false, 0.03);
  } else if (room === 'nap') {
    lamp(1.3, pool[2]);
    pen.curve(pool[1], 0.03, [[0.1, 0.2], [0.72, 0.5], [1.34, 0.2]]);
    pen.blob(pool[1], [[0.26, 0.3], [0.7, 0.46], [1.18, 0.3], [1, 0.58], [0.72, 0.65], [0.42, 0.58]]);
    pen.at(0.36, 0.36, 0.15, (p) => beastHead(p, 'bear', coats[0][0], coats[0][1], 0, 'sleep'), -0.5, false, 0.1);
    pen.ball(coats[0][0], 1.12, 0.3, 0.07, 0.09, 0.4);
  } else if (room === 'bath') {
    for (let i = 0; i < 7; i++) pen.line(lerpColor(wall, look.pale, 0.6), 0.02, [i * 0.24 + 0.1, 0.06], [i * 0.24 + 0.1, 0.72]);
    pen.at(0.72, 0.5, 0.2, (p) => beastHead(p, 'pig', near(look, 5, 0.74), light(look, near(look, 5, 0.74), 0.3), 0, 'shut'), 0, false, 0.1);
    pen.box(look.pale, 0.3, 0.52, 0.94, 0.2, [0.03, 0.03, 0.12, 0.12]);
    for (const [x, r] of [[0.4, 0.07], [0.52, 0.09], [0.92, 0.09], [1.06, 0.07], [1.15, 0.05]]) pen.ball(lerpColor(look.pale, near(look, 200, 0.8), 0.24), x, 0.5, r);
    pen.curve(port.steel, 0.045, [[1.36, 0.72], [1.36, 0.2], [1.22, 0.16], [1.14, 0.24]]);
  } else {
    lamp(0.8, pool[1]);
    one(0.36, 0.56, posed(POSES.sit, { hands: [[0.24, -0.5], [0.26, -0.5]] }), ['goat', 'sheep', 'owl']);
    one(1.24, 0.56, posed(POSES.sit, { hands: [[0.14, -0.46], [0.1, -0.74]], arms: [1, 1] }), ['donkey', 'dog', 'fox'], undefined, true);
    plaid(pen, 3, [look.pale, look.ink, look.ink], 0.055, 0.6, 0.48, 0.385, 0.055);
    pen.line(near(look, 28, 0.36), 0.05, [0.8, 0.56], [0.8, floor]);
    for (const [x, tone] of [[0.68, look.ink], [0.78, pool[0]], [0.92, look.ink]] as const) pen.ball(tone, x, 0.44, 0.03, 0.05);
  }
  pen.flat(deep(look, color, 0.4), 0, floor, W, 0.05);
  frame(pen, color);
}

// ── The harbour. One quay is one row: three containers high, sky and ships above. ─────────

const SKY = 1.5;
const QUAY = 0.52;
const ROW = SKY + H * 3 + QUAY;
/** Columns of one harbour, then it begins again with other contents */
const BLOCK = 6;

function ship(pen: Pen, port: Port, color: string, rand: Rand) {
  const { look } = pen;
  const own = rolls(rand, 8);
  for (let i = 0; i < 6; i++) for (let j = 0; j < 1 + Math.floor(own[i] * 2.6); j++) pen.box(port.pool[(i * 3 + j * 2) % port.pool.length], -1.02 + i * 0.36, -0.26 - (j + 1) * 0.2, 0.34, 0.2);
  pen.box(look.pale, 1.2, -1.02, 0.5, 0.8, 0.04);
  for (const y of [-0.9, -0.66]) for (const x of [1.27, 1.43, 1.57]) pen.flat(port.glow, x, y, 0.09, 0.11);
  pen.box(color, 1.34, -1.3, 0.22, 0.28);
  for (const [x, y, r] of [[1.5, -1.42, 0.1], [1.66, -1.52, 0.13]]) pen.disc(lerpColor(port.sky, look.pale, 0.55), x, y, r);
  pen.poly(color, [[-1.5, -0.34], [1.86, -0.3], [1.66, 0.2], [-1.16, 0.2]]);
  pen.facet(look.pale, [-1.44, -0.24], [1.83, -0.2], [1.8, -0.11], [-1.38, -0.14]);
}

/** Straddles two columns. The ground is y = 0, the beam lies over the stack. */
function crane(pen: Pen, port: Port, color: string, load: () => void, at: number, drop: number, driver: Wear) {
  const { look } = pen;
  const top = -H * 3 - 0.98;
  const [x0, x1] = [-0.12, W * 2 + 0.12];
  const dark = deep(look, color, 0.3);
  for (const x of [x0, x1]) {
    pen.box(color, x - 0.09, top, 0.18, -top);
    for (let y = top + 0.3; y < -0.4; y += 0.5) pen.line(dark, 0.045, [x - 0.06, y], [x + 0.06, y + 0.22]);
    pen.box(dark, x - 0.22, -0.16, 0.44, 0.13, 0.04);
    for (const s of [-1, 1]) pen.ball(look.ink, x + s * 0.12, -0.04, 0.07);
  }
  pen.box(color, x0 - 0.7, top - 0.12, x1 - x0 + 1.4, 0.22, 0.03);
  for (let x = x0 - 0.56; x < x1 + 0.5; x += 0.3) pen.line(dark, 0.045, [x, top + 0.05], [x + 0.15, top - 0.08]);
  pen.line(port.steel, 0.03, [at - 0.3, top], [at - 0.34, top + drop]);
  pen.line(port.steel, 0.03, [at + 0.3, top], [at + 0.34, top + drop]);
  pen.box(dark, at - 0.36, top + 0.02, 0.72, 0.15, 0.04);
  pen.at(at - W / 2, top + drop, 1, () => load());
  pen.box(port.steel, at - 0.5, top + drop - 0.06, 1, 0.08, 0.02);
  // The driver sits in the cabin at the end
  const cab = x0 - 0.1;
  pen.box(dark, cab - 0.32, top - 0.62, 0.64, 0.56, 0.06);
  pen.box(lerpColor(port.sky, look.pale, 0.55), cab - 0.24, top - 0.55, 0.48, 0.34, 0.04);
  pen.clip((c) => c.rect(cab - 0.24, top - 0.55, 0.48, 0.34), () => pen.at(cab, top + 0.1, 0.6, (p) => drawPerson(p, driver, POSES.front), 0, false, 0.03));
}

// scheme-mode: semantic — bg tints sky and quay, foregrounds in strict order for the containers
export const harbourCheckContainers: PatternGenerator = {
  name: 'harbour-check-containers',
  displayName: 'Harbour Check Containers',
  description:
    'The harbour is packed like a checked blanket: a crane plays noughts and crosses with the containers, one box is full of music, a family of mice has moved into another, and the inspector looks for the box he is sitting on.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boxSize = getParam(options, paramDefs, 'boxSize');
    const plans = Math.round(getParam(options, paramDefs, 'checkPlans'));
    const dockers = getParam(options, paramDefs, 'dockers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.158, 44) * boxSize;
    const [slideX, slideY, firstRoom, firstPlan] = rolls(forkRand(rand), 4);
    const boxAt = forkPlaces(rand);
    const deckAt = forkPlaces(rand);
    const craneAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.022);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const pool = poolOf(look, [0.44, 0.66, 0.54]);
    const sky = night ? lerpColor(near(look, 220, 0.24), bg, 0.4) : lerpColor(near(look, 200, 0.84), bg, 0.5);
    const port: Port = {
      sky,
      haze: lerpColor(sky, pale, night ? 0.1 : 0.4),
      sea: near(look, 205, night ? 0.34 : 0.5),
      quay: lerpColor(lerpColor(ink, pale, night ? 0.3 : 0.62), near(look, 35, 0.6), 0.2),
      steel: lerpColor(ink, pale, 0.24),
      room: lerpColor(near(look, 44, 0.86), pale, 0.35),
      glow: near(look, 48, 0.86),
      pool,
    };
    const offX = (slideX - 0.5) * W * BLOCK;
    const offY = slideY * 1.6 - 2.2;
    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const [b0, b1] = [Math.floor((-halfX - offX - 2) / (W * BLOCK)), Math.floor((halfX - offX + 2) / (W * BLOCK))];
    for (let row = Math.floor((-halfY - offY) / ROW) - 1; row * ROW + offY < halfY; row++) {
      const top = offY + row * ROW;
      if (top + ROW < -halfY) continue;
      const base = top + SKY + H * 3;
      const shift = offX + wrap(row, 2) * W * 3;
      // Sky, sea and the ships
      pen.flat(sky, -halfX - 0.1, top - 0.02, halfX * 2 + 0.2, SKY + 0.1);
      pen.flat(port.sea, -halfX - 0.1, top + 1.12, halfX * 2 + 0.2, 1.4);
      for (let x = Math.floor(-halfX / 0.4) - 1; x * 0.4 < halfX + 0.4; x++) pen.arc(light(look, port.sea, 0.3), 0.035, x * 0.4 + 0.1, top + 1.18, 0.16, 0.15 * Math.PI, 0.85 * Math.PI);
      for (let block = b0 - 1; block <= b1 + 1; block++) {
        const x0 = shift + block * W * BLOCK;
        if (x0 > halfX + 2 || x0 + W * BLOCK < -halfX - 2) continue;
        const [a, b, c, d, e] = rolls(craneAt(row, block), 5);
        pen.at(x0 + W * (3.6 + a), top + 1.2, 0.86, (p) => ship(p, port, pool[wrap(block + row, pool.length)], craneAt(row, block, 1)));
        pen.disc(port.haze, x0 + W * 1.2 + b, top + 0.42, 0.62, 0.14);
        pen.disc(port.haze, x0 + W * 1.35 + b, top + 0.32, 0.34, 0.16);

        // The stack: columns 0 to 2 are the game, the others are full or one lower
        const heights = [3, 3, 3, 3, d < 0.5 ? 3 : 2, d < 0.5 ? 2 : 3];
        const game = Array.from({ length: 9 }, (_, i) => (rolls(boxAt(row, block, i), 1)[0] < 0.5 ? 1 : 2));
        const hole = Math.floor(c * 3);
        const plan = plans === 4 ? wrap(row + block + Math.floor(firstPlan * 3), 3) : plans - 1;
        const tones = [0, 1, 2, 3].map((k) => pool[wrap(k + Math.floor(firstPlan * pool.length) + (plans > 2 ? row * 2 + block : 0), pool.length)]);
        for (let i = 0; i < BLOCK; i++) for (let j = 0; j < heights[i]; j++) {
          const x = x0 + i * W;
          const y = base - (j + 1) * H;
          if (x > halfX + 0.1 || x + W < -halfX - 0.1 || y > halfY || y + H < -halfY) continue;
          // One place of the game is still free
          if (i === hole && j === 2) continue;
          const color = plan === 0 ? tones[(i + j) % 2] : plan === 1 ? (i % 2 ? (j % 2 ? tones[2] : tones[0]) : j % 2 ? tones[0] : tones[1]) : pool[wrap(i + j * 3 + block * 5 + row, pool.length)];
          const open = i > 2 && (i + j * 2 + block + row) % 3 === 0;
          pen.at(x, y, 1, (p) => (open
            ? openBox(p, port, color, ROOMS[wrap(i + j * 5 + block * 2 + row * 3 + Math.floor(firstRoom * 6), ROOMS.length)], boxAt(row, block, 20 + i * 3 + j))
            : container(p, color, i < 3 ? game[i * 3 + j] : (i + j) % 4 === 1 ? 3 : 0, distinct(color, [pale, ink], 110))));
        }

        // On top of the stack: the inspector, and somebody who has lunch
        const who = deckAt(row, block);
        const [r1, r2] = rolls(who, 2);
        const inspector = Object.assign(anyone(look, who, sky, pool), { hat: 'fedora', hem: 0.55, legs: 'trousers' });
        const crest = (i: number) => base - heights[i] * H;
        pen.at(x0 + W * 4.35, crest(4) + 0.24, 0.8, (p) => drawPerson(p, inspector, posed(POSES.sit, { hands: [[0.14, -0.36], [0.2, -0.76]], nod: 0.16, arms: [1, 1] }), {
          held: [null, (h) => {
            h.line(ink, 0.03, [0, 0.02], [0.04, -0.06]);
            h.ball(lerpColor(sky, pale, 0.6), 0.09, -0.14, 0.095);
            h.arc(near(look, 45, 0.6), 0.03, 0.09, -0.14, 0.095, 0, TAU);
          }],
        }), 0, r1 < 0.5);
        if (r2 < dockers) pen.at(x0 + W * 5.5, crest(5), 0.42, (p) => sitter(p, pick(['cat', 'dog'] as const, r1), ...pick(coatsOf(look), r2), pool[0]), 0, false, 0.034);
      }

      // The quay
      pen.flat(port.quay, -halfX - 0.1, base, halfX * 2 + 0.2, QUAY + 0.02);
      pen.flat(deep(look, port.quay, 0.3), -halfX - 0.1, base + QUAY - 0.12, halfX * 2 + 0.2, 0.14);
      for (let i = Math.floor((-halfX - shift) / 0.4) - 1; i * 0.4 + shift < halfX + 0.4; i++) if (wrap(i, 2)) pen.flat(near(look, 48, 0.76), i * 0.4 + shift, base + QUAY - 0.2, 0.4, 0.07);

      for (let block = b0 - 1; block <= b1 + 1; block++) {
        const x0 = shift + block * W * BLOCK;
        if (x0 > halfX + 2 || x0 + W * BLOCK < -halfX - 2) continue;
        const [, , c, , , f] = rolls(craneAt(row, block), 6);
        const hole = Math.floor(c * 3);
        const color = near(look, wrap(row + block, 2) ? 8 : 45, 0.54);
        const box = pool[wrap(block * 3 + row + 2, pool.length)];
        const start = hole === 2 ? 1 : 0;
        const load = () => container(new Pen(ctx, look, unit, 0.022), box, f < 0.5 ? 1 : 2, distinct(box, [pale, ink], 110));
        pen.at(x0 + start * W, base + 0.14, 1, (p) => crane(p, port, color, load, (hole - start + 0.5) * W, 0.42, Object.assign(anyone(look, craneAt(row, block, 7), pale, pool, ['dog', 'bear', 'hen'], 0.5), { hat: 'helmet' })));

        for (let i = 0; i < 9; i++) {
          const mine = deckAt(row, block, 1 + i);
          const [chance, dx, job, turn, tone] = rolls(mine, 5);
          const wear = Object.assign(anyone(look, mine, port.quay, pool, ['dog', 'bear', 'pig', 'goat', 'cat', 'otter'], 0.42), { hat: job < 0.7 ? 'helmet' : 'cap' });
          const x = x0 + ((i + 0.3 + dx * 0.4) / 9) * W * BLOCK;
          if (chance > dockers || x < -halfX - 1 || x > halfX + 1) continue;
          const thing = pool[Math.floor(tone * pool.length)];
          const what = (i * 2 + block + Math.floor(job * 2)) % 6;
          const floor = base + 0.28 + (i % 2) * 0.07;
          pen.disc(deep(look, port.quay, 0.22), x, floor, 0.26, 0.04);
          pen.at(x, floor, 0.84, (p) => {
            if (what === 0) drawPerson(p, wear, posed(POSES.walk, { hands: [[0.24, -0.56], [0.26, -0.54]] }), { chest: (q) => {
              q.box(thing, 0.08, 0.1, 0.3, 0.26, 0.01);
              q.flat(light(look, thing, 0.5), 0.2, 0.1, 0.06, 0.26);
            } });
            else if (what === 1) drawPerson(p, wear, POSES.point);
            else if (what === 2) {
              // A trolley with crates
              p.box(thing, 0.3, -0.4, 0.34, 0.28);
              p.box(light(look, thing, 0.4), 0.34, -0.62, 0.26, 0.22);
              p.line(port.steel, 0.035, [0.24, -0.62], [0.28, -0.08], [0.66, -0.08]);
              p.ball(ink, 0.34, -0.05, 0.05);
              p.ball(ink, 0.58, -0.05, 0.05);
              drawPerson(p, wear, posed(POSES.walk, { hands: [[0.22, -0.6], [0.25, -0.6]] }));
            } else if (what === 3) drawPerson(p, wear, POSES.wave);
            else if (what === 4) {
              p.box(thing, -0.16, -0.26, 0.32, 0.26, 0.02);
              drawPerson(p, wear, posed(POSES.sit, { hands: [[0.16, -0.36], [0.14, -0.6]], mood: 'shut' }), { held: [null, (h) => h.box(pale, -0.03, -0.05, 0.08, 0.09, 0.015)] });
            } else drawPerson(p, wear, posed(POSES.run, { mood: 'open' }));
          }, 0, turn < 0.5, 0.027);
        }
      }
    }
    ctx.restore();
  },
};
