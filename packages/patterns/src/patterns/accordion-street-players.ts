import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bellowsSize', label: 'Bellows Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'pull', label: 'Pull (squeezed to stretched)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'street', label: 'Street Life', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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
  legs: 'trousers' | 'shorts' | 'skirt' | 'bare';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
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
  /** Another head instead of a human one, with a radius of one */
  skull?: (pen: Pen) => void;
  /** Size of that head */
  skullSize?: number;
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
  });
  if (extra.chest) pen.at(neck[0], neck[1], 1, extra.chest, axis);
  const size = extra.skullSize ?? (wear.child ? 0.128 : 0.106);
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    if (extra.skull) extra.skull(head);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Woven, printed and painted patterns. The caller clips them to a shape. ─────────

type Motif = (c: Ctx, x: number, y: number, r: number, i: number, j: number) => void;
const rhomb: Motif = (c, x, y, r) => {
  c.moveTo(x, y - r);
  c.lineTo(x + r * 0.8, y);
  c.lineTo(x, y + r);
  c.lineTo(x - r * 0.8, y);
  c.closePath();
};
const spot: Motif = (c, x, y, r) => {
  c.moveTo(x + r, y);
  c.arc(x, y, r, 0, TAU);
};
const MOTIFS: Record<string, Motif> = {
  dots: (c, x, y, r) => spot(c, x, y, r * 0.62, 0, 0),
  diamonds: rhomb,
  checks: (c, x, y, r, i, j) => {
    if (wrap(i + j, 2) === 0) c.rect(x - r, y - r, r * 2, r * 2);
  },
  triangles: (c, x, y, r) => {
    c.moveTo(x, y - r * 0.8);
    c.lineTo(x + r * 0.86, y + r * 0.72);
    c.lineTo(x - r * 0.86, y + r * 0.72);
    c.closePath();
  },
  stars: (c, x, y, r) => {
    for (let k = 0; k < 16; k++) {
      const [a, q] = [(k / 16) * TAU - Math.PI / 2, k % 2 ? r * 0.44 : r * 0.96];
      if (k) c.lineTo(x + Math.cos(a) * q, y + Math.sin(a) * q);
      else c.moveTo(x + Math.cos(a) * q, y + Math.sin(a) * q);
    }
    c.closePath();
  },
  flowers: (c, x, y, r) => {
    for (let k = 0; k < 5; k++) spot(c, x + Math.cos((k / 5) * TAU - 1.57) * r * 0.56, y + Math.sin((k / 5) * TAU - 1.57) * r * 0.56, r * 0.36, 0, 0);
  },
  hearts: (c, x, y, r) => {
    c.moveTo(x, y + r * 0.8);
    c.bezierCurveTo(x - r * 1.5, y - r * 0.3, x - r * 0.6, y - r * 1.1, x, y - r * 0.35);
    c.bezierCurveTo(x + r * 0.6, y - r * 1.1, x + r * 1.5, y - r * 0.3, x, y + r * 0.8);
  },
  leaves: (c, x, y, r, i) => {
    const s = wrap(i, 2) ? 1 : -1;
    c.moveTo(x - r * 0.7 * s, y + r * 0.8);
    c.quadraticCurveTo(x - r * 0.9 * s, y - r * 0.6, x + r * 0.7 * s, y - r * 0.8);
    c.quadraticCurveTo(x + r * 0.9 * s, y + r * 0.6, x - r * 0.7 * s, y + r * 0.8);
  },
};

const STANCES = {
  play: { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.27, -0.6], [0.27, -0.6]], feet: [[-0.13, 0], [0.13, 0]], arms: [1, -1], face: 0, mood: 'laugh' },
  sway: { hip: [-0.03, -0.45], neck: [0.04, -0.76], hands: [[-0.25, -0.62], [0.29, -0.6]], feet: [[-0.16, 0], [0.09, 0]], arms: [1, -1], face: 0, nod: -0.18, mood: 'shut' },
  haul: { hip: [0.1, -0.4], neck: [-0.05, -0.7], hands: [[-0.27, -0.62], [0.27, -0.6]], feet: [[-0.06, 0], [0.28, 0]], arms: [1, -1], face: 0, mood: 'puff' },
  lead: { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[0.17, -0.58], [0.34, -0.82]], feet: [[-0.14, -0.02], [0.11, 0]], arms: [1, -1], mood: 'laugh' },
  follow: { hip: [0, -0.45], neck: [-0.02, -0.77], hands: [[0.16, -0.72], [0.26, -0.82]], feet: [[-0.22, -0.1], [0.05, 0]], arms: [1, -1], mood: 'shut' },
  jump: { hip: [0, -0.52], neck: [0.02, -0.84], hands: [[-0.26, -1.0], [0.28, -1.02]], feet: [[-0.2, -0.16], [0.17, -0.12]], face: 0, mood: 'laugh' },
  child: { hip: [0, -0.42], neck: [0, -0.72], hands: [[-0.2, -0.92], [0.2, -0.94]], feet: [[-0.08, 0], [0.1, -0.03]], face: 0, mood: 'laugh' },
} satisfies Record<string, Pose>;

// ── Bellows ─────────

interface Spine {
  x: number;
  y: number;
  /** Unit normal, to the left of the way */
  nx: number;
  ny: number;
}

/** Even steps along a cubic curve */
function spineOf([a, b, c, d]: readonly [Dot, Dot, Dot, Dot], count: number): Spine[] {
  const at = (t: number): Dot => {
    const u = 1 - t;
    const k = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    return [a[0] * k[0] + b[0] * k[1] + c[0] * k[2] + d[0] * k[3], a[1] * k[0] + b[1] * k[1] + c[1] * k[2] + d[1] * k[3]];
  };
  const fine = Array.from({ length: 61 }, (_, i) => at(i / 60));
  const far = [0];
  for (let i = 1; i <= 60; i++) far.push(far[i - 1] + Math.hypot(fine[i][0] - fine[i - 1][0], fine[i][1] - fine[i - 1][1]));
  const result: Spine[] = [];
  for (let i = 0, j = 1; i <= count; i++) {
    const wanted = (i / count) * far[60];
    while (j < 60 && far[j] < wanted) j++;
    const t = (wanted - far[j - 1]) / (far[j] - far[j - 1] || 1);
    const [x, y] = between(fine[j - 1], fine[j], t);
    const [q0, q1] = [fine[Math.max(0, j - 2)], fine[Math.min(60, j + 1)]];
    const len = Math.hypot(q1[0] - q0[0], q1[1] - q0[1]) || 1;
    result.push({ x, y, nx: (q1[1] - q0[1]) / len, ny: -(q1[0] - q0[0]) / len });
  }
  return result;
}

interface Bellows {
  main: string;
  trim: string;
  edge: string;
  /** One of eight borders */
  border: number;
}

/** Folds as bold chevrons with a light and a dark flank, a zigzag outline and a patterned border on both sides */
function drawBellows(pen: Pen, spine: readonly Spine[], w: number, { main, trim, edge, border }: Bellows) {
  const { look } = pen;
  const n = spine.length - 1;
  const at = (i: number, side: number, along = 0): Dot => {
    const k = Math.max(0, Math.min(n, i + along));
    const j = Math.min(n - 1, Math.floor(k));
    const t = k - j;
    const [p, q] = [spine[j], spine[j + 1]];
    return [mix(p.x, q.x, t) + mix(p.nx, q.nx, t) * w * side, mix(p.y, q.y, t) + mix(p.ny, q.ny, t) * w * side];
  };
  const rim = (i: number) => (wrap(i, 2) ? 0.84 : 1.06);
  const outline = (c: Ctx) => {
    for (let i = 0; i <= n; i++) c.lineTo(...at(i, rim(i)));
    for (let i = n; i >= 0; i--) c.lineTo(...at(i, -rim(i)));
    c.closePath();
  };
  pen.form(main, outline, pen.rim * 1.5);
  const tones = [light(look, main, 0.3), deep(look, main, 0.26)];
  const low = [main, deep(look, main, 0.46)];
  const deepen = 0.95;
  const paint = (color: string, pick2: number, from: number, to: number) => {
    const { ctx } = pen;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = -1; i < n; i++) if (wrap(i, 2) === pick2) {
      const [a, b, c, d] = [at(i, from === 0 ? 0 : from, from === 0 ? deepen : 0), at(i + 1, from === 0 ? 0 : from, from === 0 ? deepen : 0), at(i + 1, to), at(i, to)];
      ctx.moveTo(...a);
      ctx.lineTo(...b);
      ctx.lineTo(...c);
      ctx.lineTo(...d);
      ctx.closePath();
    }
    ctx.fill();
  };
  pen.clip(outline, () => {
    for (const k of [0, 1]) {
      paint(tones[k], k, 0, 1.1);
      paint(low[k], k, 0, -1.1);
    }
    // The borders
    for (const side of [1, -1]) {
      const span = (color: string, k: number, a: number, b: number) => paint(color, k, side * a, side * b);
      if (border === 0) {
        span(trim, 0, 0.7, 1.1);
        span(edge, 1, 0.7, 1.1);
      } else if (border === 1) for (const k of [0, 1]) span(trim, k, 0.74, 1.1);
      else if (border === 2) {
        for (const k of [0, 1]) span(edge, k, 0.66, 1.1);
        for (let i = 0; i < n; i += 2) pen.disc(trim, ...at(i, side * 0.84, 0.5), w * 0.12);
      } else if (border === 3) for (let i = 0; i < n; i += 2) pen.facet(trim, at(i, side * 1.1), at(i + 2, side * 1.1), at(i + 1, side * 0.58));
      else if (border === 4) {
        for (const k of [0, 1]) span(trim, k, 0.62, 0.72);
        for (const k of [0, 1]) span(edge, k, 0.84, 1.1);
      } else if (border === 5) {
        for (const k of [0, 1]) span(edge, k, 0.6, 1.1);
        for (let i = 0; i < n; i += 2) pen.facet(trim, at(i, side * 0.84), at(i + 1, side * 1.04), at(i + 2, side * 0.84), at(i + 1, side * 0.64));
      } else if (border === 6) {
        span(trim, 0, 0.56, 0.8);
        span(trim, 1, 0.8, 1.1);
      } else for (let i = 0; i < n; i += 3) pen.form(trim, (c) => MOTIFS.flowers(c, ...at(i, side * 0.8, 0.5), w * 0.24, 0, 0), 0);
    }
    pen.stroke(withAlpha(look.ink, 0.3), 0.008, (c) => {
      for (let i = 0; i <= n; i++) {
        c.moveTo(...at(i, 1.1));
        c.lineTo(...at(i, 0, deepen));
        c.lineTo(...at(i, -1.1));
      }
    });
  });
  return at;
}

/** An end of the accordion: a box with keys or with buttons. The bellows start at its right side. */
function endBox(pen: Pen, color: string, trim: string, w: number, keys: boolean) {
  const { look } = pen;
  pen.box(color, -0.17, -w * 1.16, 0.19, w * 2.32, 0.045);
  pen.flat(light(look, color, 0.45), -0.15, -w * 1.08, 0.03, w * 2.1, 0.015);
  if (keys) {
    pen.box(lerpColor(look.pale, '#ffffff', 0.5), -0.24, -w * 1.02, 0.12, w * 2.04, 0.01, 0.008);
    const n = 8;
    for (let i = 1; i < n; i++) pen.line(look.ink, 0.007, [-0.24, -w * 1.02 + (i / n) * w * 2.04], [-0.12, -w * 1.02 + (i / n) * w * 2.04]);
    for (const i of [1, 2, 4, 5, 6]) pen.flat(look.ink, -0.19, -w * 1.02 + ((i - 0.22) / n) * w * 2.04, 0.07, (w * 2.04 * 0.44) / n);
  } else for (let i = 0; i < 5; i++) for (const x of [-0.125, -0.075]) pen.disc(i % 2 ? look.pale : trim, x + (i % 2) * 0.012, -w * 0.8 + i * w * 0.4, 0.018);
  pen.flat(trim, -0.03, -w * 1.1, 0.026, w * 2.2, 0.01);
}

// ── The street ─────────

/** A small house front, one unit high, standing on y = 0 */
function facade(pen: Pen, wall: string, roof: string, shutter: string, glass: string, w: number, kind: number, face = false) {
  const { look } = pen;
  const h = 0.86;
  pen.box(wall, -w / 2, -h, w, h, 0);
  if (kind === 0) pen.poly(roof, [[-w / 2 - 0.05, -h], [0, -h - 0.26], [w / 2 + 0.05, -h]]);
  else if (kind === 1) pen.poly(roof, [[-w / 2 - 0.04, -h], [-w / 2 + 0.06, -h - 0.17], [w / 2 - 0.06, -h - 0.17], [w / 2 + 0.04, -h]]);
  else pen.poly(roof, [[-w / 2, -h + 0.01], [-w / 2, -h - 0.1], [-w / 4, -h - 0.1], [-w / 4, -h - 0.18], [w / 4, -h - 0.18], [w / 4, -h - 0.1], [w / 2, -h - 0.1], [w / 2, -h + 0.01]]);
  const cols = w > 0.6 ? [-0.29, 0, 0.29] : [-0.25, 0.25];
  for (const y of [-0.74, -0.4]) for (const cx of cols) {
    const x = cx * w;
    if (y > -0.5 && cx === cols[cols.length - 1]) continue;
    const s = w > 0.6 ? 0.055 : 0.06;
    pen.box(glass, x - s, y - 0.02, s * 2, 0.17, [s, s, 0, 0], 0.008);
    pen.line(wall, 0.01, [x, y - 0.01], [x, y + 0.15]);
    for (const side of [-1, 1]) pen.box(shutter, x + side * s * 1.5 - s * 0.45, y, s * 0.9, 0.15, 0.004, 0.006);
  }
  const dx = cols[cols.length - 1] * w;
  pen.box(shutter, dx - 0.075, -0.3, 0.15, 0.3, [0.07, 0.07, 0, 0], 0.01);
  if (face) {
    for (const side of [-1, 1]) pen.disc(look.ink, cols[side < 0 ? 0 : cols.length - 1] * w, -0.66, 0.026, 0.034);
    pen.disc(look.ink, 0, -0.46, 0.03, 0.045);
  }
}

function snail(pen: Pen, body: string, shell: string, mark: string) {
  const { look } = pen;
  pen.limb(body, [[-0.5, -0.03], [0, -0.07], [0.34, -0.1], [0.5, -0.34]], [0.03, 0.09, 0.09, 0.075]);
  for (const x of [0.5, 0.6]) {
    pen.line(deep(look, body, 0.4), 0.03, [0.51, -0.4], [x + 0.02, -0.56]);
    pen.disc(look.ink, x + 0.02, -0.57, 0.035);
  }
  pen.arc(look.ink, 0.026, 0.52, -0.33, 0.05, 0.2, Math.PI * 0.8);
  // The shell is an accordion that has been rolled up
  pen.ball(shell, -0.04, -0.38, 0.34);
  for (let i = 0; i < 22; i++) pen.line(i % 2 ? mark : deep(look, shell, 0.4), 0.03, polar(0.2, (i / 22) * TAU, -0.04, -0.38), polar(0.33, (i / 22) * TAU + 0.1, -0.04, -0.38));
  pen.stroke(mark, 0.045, (c) => {
    for (let i = 0; i <= 24; i++) c.lineTo(...polar(0.02 + i * 0.0072, i * 0.45, -0.04, -0.38));
  });
}

/** A dog that sleeps, about one unit long */
function sleeper(pen: Pen, coat: string, ear: string) {
  const { look } = pen;
  pen.limb(coat, [[-0.4, -0.12], [-0.6, -0.1], [-0.68, -0.26]], [0.05, 0.04, 0.025]);
  pen.blob(coat, [[-0.46, 0], [-0.46, -0.24], [-0.2, -0.38], [0.14, -0.32], [0.3, -0.16], [0.28, 0]]);
  pen.limb(coat, [[0.08, -0.05], [0.32, -0.03]], [0.05, 0.045]);
  pen.blob(coat, [[0.16, -0.36], [0.36, -0.42], [0.5, -0.28], [0.68, -0.2], [0.66, -0.07], [0.4, -0.04], [0.2, -0.1]]);
  pen.blob(ear, [[0.26, -0.4], [0.12, -0.32], [0.1, -0.08], [0.24, -0.06], [0.34, -0.26]]);
  pen.disc(look.ink, 0.67, -0.19, 0.045, 0.036);
  pen.arc(distinct(coat, [look.ink, look.pale], 80), 0.024, 0.46, -0.24, 0.045, 0.2, Math.PI - 0.2);
}

type Way = 'arch' | 'sag' | 'wave' | 'swell';
const WAYS: readonly Way[] = ['arch', 'sag', 'swell', 'wave'];
const [ACROSS, DOWN] = [1.5, 1.6];

// scheme-mode: semantic — quiet house fronts toned from the bg, foregrounds for bellows and clothes
export const accordionStreetPlayers: PatternGenerator = {
  name: 'accordion-street-players',
  displayName: 'Accordion Street Players',
  description:
    'An accordion so long that it needs a street: its bold pleats bend from player to player past shutters and lamps. A dog lies in a fold, one pulls and a house comes closer, a couple dances on the pleats, a baby is the smallest key, and a snail answers.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bellowsSize = getParam(options, paramDefs, 'bellowsSize');
    const pull = getParam(options, paramDefs, 'pull');
    const street = getParam(options, paramDefs, 'street');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.38, 132);
    const seed = rolls(forkRand(rand), 10);
    const placeAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const houseAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(seed[0] - 0.5) * ACROSS, 0.5 + (seed[1] - 0.5) * 0.3];
    const reach = halfX + 0.3;
    const white = lerpColor(pale, '#ffffff', 0.4);
    const paints = single ? [0.42, 0.66, 0.28].map((level) => toned(look, brights[0], level)) : brights.map((color) => toned(look, color, night ? 0.56 : 0.48));
    const gold = near(look, 45, night ? 0.74 : 0.7);
    const quiet = (color: string, by: number, level: number) => (night ? toned(look, lerpColor(bg, color, by), level * 0.42) : lerpColor(bg, toned(look, color, level), by));
    const [hueShift, wayShift] = [Math.floor(seed[2] * paints.length), Math.floor(seed[3] * 4)];
    const storyShift = Math.floor(seed[4] * 7);

    for (let row = Math.floor((-halfY - offY) / DOWN) - 1; row <= Math.ceil((halfY - offY) / DOWN) + 1; row++) {
      const y = offY + row * DOWN;
      const top = y - DOWN + 0.22;
      if (top - 0.35 > halfY || y + 0.3 < -halfY) continue;
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;

      // ── Sky, house fronts and stones
      const hue = paints[wrap(row + hueShift, paints.length)];
      pen.flat(quiet(hue, 0.16, 0.7), -reach, top, reach * 2, DOWN);
      const plot = 0.62;
      for (let i = Math.floor((-reach - shift) / plot) - 1; i * plot + shift < reach + 0.4; i++) {
        const own = rolls(houseAt(row, i), 5);
        const tone = paints[wrap(i * 2 + row, paints.length)];
        const wall = quiet(tone, single ? 0.24 : 0.36, 0.8);
        pen.at(shift + i * plot + 0.06, y - 0.12, 0.92 + own[0] * 0.16, (p) => facade(p, wall, quiet(paints[wrap(i + 1, paints.length)], single ? 0.42 : 0.56, 0.62), quiet(paints[wrap(i + row + 2, paints.length)], single ? 0.4 : 0.55, 0.64), night && own[1] < 0.6 ? lerpColor(gold, bg, 0.25) : quiet(near(look, 215, 0.5), 0.5, 0.55), 0.56 + own[2] * 0.14, Math.floor(own[3] * 3)));
      }
      const stone = quiet(near(look, 30, 0.6), 0.3, 0.62);
      pen.flat(stone, -reach, y - 0.13, reach * 2, 0.36);
      pen.flat(lerpColor(stone, ink, 0.2), -reach, y - 0.135, reach * 2, 0.02);
      pen.stroke(lerpColor(stone, ink, night ? 0.35 : 0.14), 0.012, (c) => {
        for (let j = 0; j < 4; j++) for (let i = Math.floor((-reach - shift) / 0.13); i * 0.13 + shift < reach; i++) {
          const [sx, sy] = [shift + (i + (j % 2) / 2) * 0.13, y - 0.05 + j * 0.075];
          c.moveTo(sx, sy);
          c.quadraticCurveTo(sx + 0.065, sy - 0.05, sx + 0.13, sy);
        }
      });

      const [first, last] = [Math.floor((-halfX - shift) / ACROSS) - 1, Math.ceil((halfX - shift) / ACROSS) + 1];
      const spots = Array.from({ length: last - first + 2 }, (_, i) => {
        const col = first + i;
        const own = rolls(placeAt(row, col), 12);
        return { col, own, x: shift + col * ACROSS, house: wrap(col * 2 + row * 3 + storyShift, 7) === 3 && own[0] < street };
      });
      const hold = 0.385;
      const w = 0.17 * bellowsSize;

      // Lamps stand behind the bellows
      for (const { x } of spots) {
        const lx = x + ACROSS / 2 + 0.16;
        const iron = lerpColor(ink, near(look, 150, 0.3), 0.2);
        if (night) pen.disc(withAlpha(gold, 0.16), lx, y - 1.02, 0.3);
        pen.line(night ? lerpColor(iron, pale, 0.3) : iron, 0.028, [lx, y - 0.04], [lx, y - 0.94]);
        pen.poly(gold, [[lx - 0.05, y - 0.94], [lx + 0.05, y - 0.94], [lx + 0.08, y - 1.12], [lx - 0.08, y - 1.12]]);
        pen.poly(night ? lerpColor(iron, pale, 0.3) : iron, [[lx - 0.1, y - 1.11], [lx + 0.1, y - 1.11], [lx, y - 1.2]]);
      }

      for (let i = 0; i < spots.length - 1; i++) {
        const [here, next] = [spots[i], spots[i + 1]];
        const { col, own } = here;
        const way = WAYS[wrap(col + row * 2 + wayShift, 4)];
        const from: Dot = [here.x + hold, y - hold];
        const to: Dot = [next.x - hold, y - hold];
        const rise = (0.75 + own[1] * 0.18) * (0.8 + pull * 0.3);
        const spread = 0.14 + pull * 0.24;
        const guide: readonly [Dot, Dot, Dot, Dot] = way === 'arch' ? [from, [from[0] - 0.06, from[1] - rise], [to[0] + 0.06, to[1] - rise], to]
          : way === 'sag' ? [from, [from[0] + 0.12, from[1] + 0.27], [to[0] - 0.12, to[1] + 0.27], to]
            : way === 'wave' ? [from, [from[0] + 0.3, from[1] - 0.72], [to[0] - 0.3, to[1] + 0.42], to]
              : [from, [from[0] + 0.12, from[1] - 0.42], [to[0] - 0.12, to[1] - 0.42], to];
        const main = paints[wrap(col * 2 + row + hueShift, paints.length)];
        const others = [paints[wrap(col + row + 1, paints.length)], gold, white, ink];
        const trim = distinct(main, [gold, white, ink], 110);
        const edge = distinct(trim, [distinct(main, others, 90), ink, white], 80);
        const length = way === 'arch' ? 1.75 : way === 'wave' ? 1.0 : 0.95;
        const folds = 2 * Math.round(length / (0.055 + spread * 0.18) / 2 / Math.max(0.8, bellowsSize ** 0.5));
        const spine = spineOf(guide, folds);

        // Shadow on the stones
        pen.disc(withAlpha(ink, 0.2), (from[0] + to[0]) / 2, y + 0.03, 0.46, 0.05);
        const box = distinct(main, [paints[wrap(col + 3, paints.length)], ink, pale], 80);
        drawBellows(pen, spine, w, { main, trim, edge, border: wrap(col * 3 + row * 5 + Math.floor(seed[5] * 8), 8) });
        const end = spine[spine.length - 1];
        const crowd = (k: number) => crowdAt(row, col, k);
        const dress = (k: number) => {
          const roll = crowd(k);
          const wear = wearOf(look, roll, main, paints);
          const hat = roll();
          wear.hat = hat < 0.18 ? 'cap' : hat < 0.34 ? 'straw' : hat < 0.46 ? 'scarf' : hat < 0.56 ? 'top' : hat < 0.68 ? 'bow' : 'none';
          return wear;
        };
        const baby = own[2] < 0.5 * street ? (tilt: number) => pen.at(...polar(0.2, tilt + Math.PI, ...from), 0.3, (b) => {
          const skin = pick(look.skins, own[3]);
          b.ball(white, 0, 0.12, 0.17, 0.2, 0, 0.03);
          b.at(0, -0.17, 0.2, (h) => {
            h.ball(skin, 0, 0, 1, 1);
            const line = distinct(skin, [ink, pale], 55);
            for (const side of [-1, 1]) h.disc(line, side * 0.34, 0, 0.1, 0.13);
            h.arc(line, 0.1, 0, 0.3, 0.26, 0.3, Math.PI - 0.3);
            h.curve(distinct(skin, [...look.hairs, ink], 60), 0.14, [[-0.1, -0.95], [0.1, -1.3], [0.34, -1.05]]);
          }, 0, false, 0.14);
          for (const side of [-1, 1]) b.limb(white, [[side * 0.13, 0.04], [side * 0.26, -0.08]], [0.045, 0.04], 0.02);
        }) : undefined;
        const tilt = Math.atan2(-spine[0].nx, spine[0].ny) + Math.PI;
        pen.at(from[0], from[1], 1, (p) => endBox(p, box, trim, w, true), tilt);
        baby?.(tilt);
        pen.at(to[0], to[1], 1, (p) => endBox(p, box, trim, w, false), Math.atan2(end.nx, -end.ny) + Math.PI);

        // ── Those who use the bellows as a street
        const middle = spine[Math.round(spine.length / 2)];
        const live = own[4] < street;
        const back = -w * 1.0;
        if (way === 'arch' && live) {
          const [mx, my] = [middle.x, middle.y + back];
          pen.at(mx - 0.1, my + 0.01, 0.42, (p) => drawPerson(p, dress(1), STANCES.lead), 0.03, false, 0.03);
          pen.at(mx + 0.13, my + 0.01, 0.42, (p) => drawPerson(p, { ...dress(2), legs: 'skirt' }, STANCES.follow), -0.03, true, 0.03);
        } else if (way === 'sag' && live) {
          const coat = pick([lerpColor(near(look, 28, 0.5), pale, 0.35), lerpColor(ink, pale, 0.86), lerpColor(ink, pale, 0.45)], own[5]);
          pen.at(middle.x, middle.y + back + 0.035, 0.46, (p) => sleeper(p, coat, lerpColor(coat, ink, 0.45)), 0, own[6] < 0.5, 0.03);
          for (const [k, z] of [0.05, 0.07, 0.09].entries()) pen.stroke(night ? pale : ink, 0.012, (c) => c.arc(middle.x + 0.2 + k * 0.07, middle.y + back - 0.22 - k * 0.1, z * 0.5, 0, TAU));
        } else if (way === 'swell' && live) {
          pen.at(middle.x - 0.05, middle.y + back, 0.42, (p) => drawPerson(p, dress(3), STANCES.jump), 0, false, 0.03);
          pen.at(middle.x + 0.22, middle.y + back + 0.02, 0.33, (p) => {
            const wear = dress(4);
            wear.child = true;
            drawPerson(p, wear, STANCES.child);
          }, 0.1, false, 0.034);
        }
        if (own[7] < street * 0.55) pen.at(here.x + ACROSS / 2 - 0.1, y + 0.17, 0.3, (p) => snail(p, lerpColor(near(look, 35, 0.6), pale, 0.4), paints[wrap(col + 1, paints.length)], white), 0, own[8] < 0.5, 0.035);
        else if (own[7] < street * 0.85 && way !== 'sag') pen.at(here.x + ACROSS / 2 + 0.02, y + 0.12, 0.5, (p) => {
          const wear = dress(5);
          wear.child = own[9] < 0.5;
          drawPerson(p, wear, own[9] < 0.5 ? STANCES.child : STANCES.jump);
        }, 0, false, 0.026);
      }

      // ── The players, and a house that has been pulled closer
      for (const { x, col, own, house } of spots) {
        pen.disc(withAlpha(ink, 0.22), x + 0.03, y + 0.035, 0.24, 0.035);
        if (house) {
          const tone = paints[wrap(col + 1, paints.length)];
          pen.at(x, y + 0.02, 0.74, (p) => facade(p, light(look, tone, 0.62), paints[wrap(col + 3, paints.length)], deep(look, tone, 0.1), night ? gold : lerpColor(near(look, 210, 0.6), pale, 0.4), 0.56, 0, true), 0.1, false, 0.018);
          for (const k of [0, 1, 2]) pen.line(night ? pale : ink, 0.013, [x - 0.27 - k * 0.02, y - 0.14 + k * 0.06], [x - 0.42 - k * 0.03, y - 0.15 + k * 0.06]);
          continue;
        }
        const roll = crowdAt(row, col, 0);
        const wear = wearOf(look, roll, quiet(hue, 0.3, 0.8), paints);
        const hat = roll();
        wear.hat = hat < 0.2 ? 'cap' : hat < 0.36 ? 'straw' : hat < 0.5 ? 'scarf' : hat < 0.62 ? 'top' : hat < 0.74 ? 'turban' : 'none';
        pen.at(x, y + 0.03, 0.72, (p) => drawPerson(p, wear, STANCES[own[10] < 0.4 ? 'play' : own[10] < 0.75 ? 'sway' : 'haul']), 0, false, 0.02);
      }
      // Notes between the roofs
      for (const { x, own } of spots) if (own[11] < street) {
        const [nx, ny] = [x + 0.24 + own[3] * 0.2, top + 0.2 + own[5] * 0.14];
        const note = night ? pale : ink;
        for (const dx of [0, 0.11]) {
          pen.ball(note, nx + dx, ny, 0.032, 0.025, -0.35, 0);
          pen.line(note, 0.015, [nx + dx + 0.028, ny], [nx + dx + 0.028, ny - 0.14]);
        }
        pen.line(note, 0.03, [nx + 0.028, ny - 0.135], [nx + 0.138, ny - 0.135]);
      }
    }
    ctx.restore();
  },
};
