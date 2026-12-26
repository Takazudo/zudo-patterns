import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'caseSize', label: 'Case Size', min: 0.9, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'towerLife', label: 'Tower Life', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'harbour', label: 'Harbour', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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

/** Fur, feathers and horns of a kind, made from the palette */
function coatOf(look: Look, species: Species, roll = 0): Coat {
  const { ink, pale, single } = look;
  const n = (hue: number, level: number) => near(look, hue, level);
  const pink = single ? lerpColor(pale, ink, 0.4) : n(8, 0.66);
  const beak = single ? lerpColor(ink, pale, 0.5) : n(36, 0.7);
  const cream = single ? pale : lerpColor(pale, n(40, 0.8), 0.25);
  const grey = lerpColor(ink, pale, 0.58);
  const brown = lerpColor(n(24, 0.4), ink, 0.12);
  const make = (base: string, soft: string, mark: string, nose = pink): Coat => ({ species, base, soft, mark, pink: nose });
  switch (species) {
    case 'bear': return roll < 0.5 ? make(brown, light(look, brown, 0.55), ink) : roll < 0.75 ? make(cream, pale, brown) : make(lerpColor(ink, pale, 0.2), light(look, n(30, 0.6), 0.4), ink);
    case 'fox': case 'mongoose': return make(species === 'fox' ? n(18, 0.56) : lerpColor(n(30, 0.52), grey, 0.45), pale, ink);
    case 'cat': return roll < 0.35 ? make(n(28, 0.62), pale, n(20, 0.4)) : roll < 0.7 ? make(lerpColor(ink, pale, 0.16), pale, ink) : make(grey, pale, ink);
    case 'rabbit': return make(roll < 0.5 ? cream : light(look, brown, 0.3), pale, brown);
    case 'mouse': return make(grey, light(look, grey, 0.6), ink);
    case 'mole': return make(lerpColor(ink, pale, 0.25), light(look, grey, 0.4), ink);
    case 'pig': return make(light(look, pink, 0.4), pale, pink);
    case 'lion': return make(n(42, 0.72), cream, n(20, 0.42));
    case 'goat': return make(roll < 0.5 ? pale : light(look, brown, 0.35), cream, lerpColor(ink, n(36, 0.6), 0.55));
    case 'sheep': return make(lerpColor(ink, pale, 0.3), lerpColor(ink, pale, 0.45), pale);
    case 'cow': return make(roll < 0.5 ? pale : brown, light(look, pink, 0.5), cream);
    case 'dog': return make(roll < 0.5 ? cream : n(32, 0.6), pale, roll < 0.5 ? brown : lerpColor(ink, brown, 0.4));
    case 'monkey': return make(brown, light(look, n(30, 0.7), 0.45), ink);
    case 'elephant': return make(single ? grey : lerpColor(grey, n(215, 0.55), 0.35), pale, pale);
    case 'frog': return make(n(110, 0.56), light(look, n(90, 0.7), 0.4), ink);
    case 'croc': return make(n(130, 0.46), pale, ink);
    case 'badger': return make(grey, pale, lerpColor(ink, pale, 0.08));
    case 'penguin': return make(lerpColor(ink, pale, 0.12), pale, ink, beak);
    case 'owl': return make(light(look, brown, 0.15), cream, ink, beak);
    case 'duck': return make(roll < 0.5 ? pale : n(50, 0.8), pale, ink, beak);
    case 'hen': return make(roll < 0.6 ? pale : brown, pale, beak, n(4, 0.5));
    case 'camel': return make(lerpColor(n(36, 0.66), pale, 0.15), cream, lerpColor(brown, n(36, 0.6), 0.3));
    case 'horse': return make(roll < 0.5 ? brown : grey, light(look, roll < 0.5 ? brown : grey, 0.35), lerpColor(ink, pale, 0.1));
  }
}

/** A bird on y = 0 that looks to the right, about one unit high */
function bird(pen: Pen, { base, wing, beak, kind = 'pigeon', mood = 'awake' }: { base: string; wing: string; beak: string; kind?: 'pigeon' | 'gull' | 'hen'; mood?: 'awake' | 'sleep' }) {
  const { look } = pen;
  for (const x of [-0.08, 0.1]) pen.line(beak, 0.05, [x, -0.3], [x, -0.02], [x + 0.12, 0]);
  if (kind === 'hen') pen.blob(wing, [[-0.4, -0.5], [-0.85, -1.02], [-0.6, -1.05], [-0.5, -0.92], [-0.3, -0.96], [-0.1, -0.6]]);
  else pen.poly(wing, [[-0.3, -0.52], [-0.92, -0.34], [-0.86, -0.24], [-0.2, -0.28]]);
  const body: Dot[] = [[0.4, -0.96], [0.56, -0.78], [0.46, -0.46], [0.16, -0.24], [-0.24, -0.26], [-0.5, -0.5], [-0.1, -0.64], [0.12, -0.84], [0.2, -0.95]];
  pen.blob(base, body);
  pen.blob(wing, [[0.1, -0.58], [0.12, -0.4], [-0.2, -0.32], [-0.62, -0.44], [-0.3, -0.58]]);
  pen.poly(beak, [[0.53, -0.88], [0.76, -0.78], [0.52, -0.72]]);
  if (kind === 'hen') {
    for (const x of [0.22, 0.34, 0.46]) pen.ball(near(look, 4, 0.5), x, -0.99, 0.08);
    pen.ball(near(look, 4, 0.5), 0.54, -0.64, 0.06, 0.09);
  }
  const eye = distinct(base, [look.ink, look.pale], 95);
  if (mood === 'sleep') pen.arc(eye, 0.035, 0.4, -0.84, 0.06, 0.1, Math.PI);
  else pen.disc(eye, 0.4, -0.82, 0.045);
}

// ── Cloth, tiles and other ornament ─────────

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

function cloud(pen: Pen, color: string, x: number, y: number, r: number, edge?: string) {
  pen.form(color, (c) => {
    c.moveTo(x - r * 2.4, y);
    c.arc(x - r * 1.5, y - r * 0.4, r * 0.8, Math.PI * 0.85, Math.PI * 1.6);
    c.arc(x - r * 0.1, y - r * 0.9, r * 1.15, Math.PI * 1.1, Math.PI * 1.85);
    c.arc(x + r * 1.4, y - r * 0.45, r * 0.8, Math.PI * 1.45, Math.PI * 0.15);
    c.closePath();
  }, edge ? pen.rim : 0, edge);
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

// ── Bears without clothes, about one unit tall, on y = 0 ─────────

interface BearPose {
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  head?: Dot;
  face?: -1 | 0 | 1;
  mood?: Mood;
  nod?: number;
  /** Leaves out legs and lower body, for bears that stand in something */
  sunk?: boolean;
}

function bear(pen: Pen, coat: Coat, pose: BearPose, seated = false) {
  const { look } = pen;
  const { base, soft } = coat;
  const { hands, feet, face = 0, mood, nod = 0, sunk = false } = pose;
  const drop = seated ? 0 : -0.14;
  const head = pose.head ?? [face * 0.05, -0.74 + drop];
  if (!seated && !sunk) for (const [i, [x, y]] of feet.entries()) {
    pen.limb(base, [[(i ? 0.1 : -0.1), drop - 0.1], [x, y - 0.05]], [0.11, 0.088]);
    pen.ball(base, x + (face || (i ? 1 : -1)) * 0.03, y - 0.035, 0.1, 0.06);
  }
  if (!sunk) pen.ball(base, -0.25 * (face || 0), drop - 0.12, 0.06);
  pen.blob(base, [[-0.13, drop - 0.58], [0.13, drop - 0.58], [0.25, drop - 0.3], [0.26, drop - 0.06], [0, drop + 0.02], [-0.26, drop - 0.06], [-0.25, drop - 0.3]]);
  pen.disc(soft, face * 0.06, drop - 0.24, 0.155, 0.2);
  if (seated) for (const [i, [x, y]] of feet.entries()) {
    pen.limb(base, [[(i ? 0.14 : -0.14), -0.08], [x, y - 0.02]], [0.1, 0.085]);
    pen.ball(base, x, y - 0.03, 0.085, 0.1);
    pen.disc(soft, x, y - 0.03, 0.045, 0.055);
  }
  for (const [i, [x, y]] of hands.entries()) {
    const from: Dot = [(i ? 0.17 : -0.17) * (face ? 0.6 : 1), drop - 0.46];
    const mid: Dot = [mix(from[0], x, 0.5) + (i ? 0.045 : -0.045) * (face ? 0 : 1), mix(from[1], y, 0.5) + 0.03];
    pen.limb(i || !face ? base : deep(look, base, 0.14), [from, mid, [x, y]], [0.08, 0.072, 0.062]);
  }
  pen.at(head[0], head[1], 0.24, (p) => beastHead(p, coat, face, mood), nod, false, 0.09);
}

// ── Cases. The front stands on y = 0, and depth goes up to the right. ─────────

const DEPTH: Dot = [0.17, -0.1];

interface Leather {
  front: string;
  print: Print;
  mark: string;
  strap: string;
  brass: string;
}

type CaseKind = 'case' | 'trunk' | 'hatbox' | 'bag' | 'room';

/** Pictures of places on round, square and slanted stickers */
function sticker(pen: Pen, kind: number, x: number, y: number, r: number, a: string, b: string) {
  const { look } = pen;
  pen.at(x, y, r, (p) => {
    const trace = (c: Ctx) => { if (kind % 3 === 0) c.arc(0, 0, 1, 0, TAU); else if (kind % 3 === 1) c.roundRect(-1.15, -0.8, 2.3, 1.6, 0.2); else c.ellipse(0, 0, 1.3, 0.85, 0, 0, TAU); };
    p.form(look.pale, trace);
    p.ctx.save();
    p.ctx.scale(0.8, 0.8);
    p.clip(trace, () => {
      p.flat(a, -2, -2, 4, 4);
      if (kind % 6 === 0) { // Sun over the sea
        p.disc(look.pale, 0.1, -0.1, 0.5);
        p.flat(b, -2, 0.2, 4, 2);
      } else if (kind % 6 === 1) { // Mountains
        p.facet(b, [-1.3, 0.9], [-0.4, -0.6], [0.4, 0.9]);
        p.facet(look.pale, [-0.63, -0.2], [-0.4, -0.6], [-0.18, -0.2]);
        p.facet(deep(look, b, 0.3), [-0.2, 0.9], [0.6, -0.3], [1.4, 0.9]);
      } else if (kind % 6 === 2) { // A sail
        p.facet(look.pale, [-0.05, -0.75], [-0.05, 0.25], [0.65, 0.25]);
        p.facet(b, [-0.8, 0.35], [0.9, 0.35], [0.55, 0.75], [-0.5, 0.75]);
      } else if (kind % 6 === 3) { // A palm
        p.limb(b, [[0, 0.95], [0.12, 0.2], [0, -0.35]], [0.14, 0.1, 0.08], 0);
        for (const t of [-2.7, -2, -1.1, -0.4, 0.2, 2.9]) p.limb(b, [[0, -0.35], polar(0.75, t, 0, -0.25)], [0.13, 0.03], 0);
      } else if (kind % 6 === 4) p.form(look.pale, (c) => starTrace(c, 0, 0, 0.75), 0);
      else { // A fish
        p.disc(look.pale, 0.1, 0, 0.62, 0.36);
        p.facet(look.pale, [-0.4, 0], [-0.95, -0.35], [-0.95, 0.35]);
        p.disc(b, 0.42, -0.07, 0.08);
      }
    });
    p.ctx.restore();
  }, (kind % 5 - 2) * 0.12, false, 0.12);
}

/** The front is open and shows a room when `room` is given */
function luggage(pen: Pen, kind: CaseKind, x: number, w: number, h: number, leather: Leather, room?: (p: Pen, w: number, h: number) => void) {
  const { look } = pen;
  const { front, print, mark, strap, brass } = leather;
  const [dx, dy] = DEPTH;
  if (kind === 'hatbox') {
    const [rx, ry] = [w / 2, 0.075];
    const mx = x + dx * 0.45;
    const wall = (c: Ctx) => {
      c.moveTo(mx - rx, -h);
      c.lineTo(mx - rx, -0.05);
      c.ellipse(mx, -0.05, rx, ry, 0, Math.PI, 0, true);
      c.lineTo(mx + rx, -h);
      c.closePath();
    };
    printed(pen, front, wall, [mx - rx, -h - 0.05, mx + rx, 0.05], print, mark, 0.11);
    pen.clip(wall, () => pen.flat(withAlpha(look.ink, 0.2), mx + rx * 0.52, -h, rx, h + 0.1));
    pen.form(strap, (c) => { c.moveTo(mx - rx - 0.015, -h); c.lineTo(mx - rx - 0.015, -h + 0.08); c.ellipse(mx, -h + 0.08, rx + 0.015, ry, 0, Math.PI, 0, true); c.lineTo(mx + rx + 0.015, -h); c.closePath(); });
    pen.ball(light(look, strap, 0.3), mx, -h, rx + 0.015, ry);
    for (const s of [-1, 1]) pen.blob(mark, [[mx, -h], [mx + s * 0.13, -h - 0.08], [mx + s * 0.16, -h + 0.02]]);
    return;
  }
  const [l, r] = [x - w / 2, x + w / 2];
  const hull = (c: Ctx) => {
    if (kind === 'bag') {
      c.moveTo(l, -0.03);
      c.quadraticCurveTo(l - 0.02, -h * 0.5, l + w * 0.12, -h);
      c.lineTo(r - w * 0.12, -h);
      c.quadraticCurveTo(r + 0.02, -h * 0.5, r, -0.03);
      c.quadraticCurveTo(x, 0.02, l, -0.03);
      c.closePath();
    } else c.roundRect(l, -h, w, h, kind === 'trunk' ? 0.015 : 0.05);
  };
  const side = deep(look, front, 0.36);
  if (kind === 'bag') pen.poly(side, [[r - w * 0.12, -h], [r - w * 0.12 + dx * 0.6, -h + dy * 0.6], [r + dx * 0.7, dy * 0.7], [r - 0.01, -0.03]]);
  else {
    pen.poly(side, [[r - 0.03, 0], [r + dx, dy], [r + dx, -h + dy], [r - 0.03, -h]]);
    pen.poly(light(look, front, 0.3), [[l + 0.02, -h + 0.01], [l + dx, -h + dy], [r + dx, -h + dy], [r - 0.01, -h + 0.01]]);
    pen.line(strap, 0.024, [r + dx * 0.5, dy * 0.5 - 0.02], [r + dx * 0.5, -h + dy * 0.5]);
  }
  printed(pen, front, hull, [l, -h, r, 0], print, mark, 0.12);
  if (room) {
    const inner: Area = [l + 0.045, -h + 0.045, r - 0.045, -0.04];
    const wall = night(look) ? lerpColor(front, look.ink, 0.45) : lerpColor(front, look.pale, 0.62);
    const trace = (c: Ctx) => c.roundRect(inner[0], inner[1], inner[2] - inner[0], inner[3] - inner[1], 0.02);
    pen.form(wall, trace);
    pen.clip(trace, () => {
      printArea(pen, print === 'plain' ? 'dots' : print, inner, lerpColor(wall, mark, 0.3), 0.075);
      pen.flat(deep(look, wall, 0.42), inner[0], -0.085, w, 0.06);
      pen.at(x, -0.06, 1, (p) => room(p, inner[2] - inner[0], h - 0.105));
    });
    pen.stroke(deep(look, front, 0.72), 0.012, trace);
  } else if (kind === 'trunk') {
    for (const t of [0.2, 0.8]) pen.box(strap, l + w * t - 0.03, -h - 0.005, 0.06, h + 0.01, 0.005);
    pen.box(strap, l - 0.005, -h * 0.68, w + 0.01, 0.045, 0.004);
    pen.box(brass, x - 0.04, -h * 0.72, 0.08, 0.1, 0.012);
    for (const [cx, cy] of [[l, -h], [r - 0.07, -h], [l, -0.07], [r - 0.07, -0.07]]) pen.box(brass, cx, cy, 0.07, 0.07, 0.012);
  } else if (kind === 'case') {
    for (const t of [0.22, 0.78]) {
      pen.box(strap, l + w * t - 0.022, -h, 0.044, h, 0.004);
      pen.box(brass, l + w * t - 0.032, -h * 0.72, 0.064, 0.055, 0.01);
    }
    for (const [cx, cy, a] of [[l, -h, 0], [r, -h, 1], [r, 0, 2], [l, 0, 3]] as const) pen.clip(hull, () => pen.ball(strap, cx, cy, 0.095, 0.095, a));
    pen.stroke(deep(look, strap, 0.5), 0.05, (c) => { c.moveTo(x - 0.1, -h * 0.62); c.lineTo(x - 0.08, -h * 0.74); c.lineTo(x + 0.08, -h * 0.74); c.lineTo(x + 0.1, -h * 0.62); });
    pen.stroke(strap, 0.03, (c) => { c.moveTo(x - 0.1, -h * 0.62); c.lineTo(x - 0.08, -h * 0.74); c.lineTo(x + 0.08, -h * 0.74); c.lineTo(x + 0.1, -h * 0.62); });
  } else {
    pen.box(brass, l + w * 0.1, -h - 0.02, w * 0.8, 0.045, 0.015);
    pen.arc(deep(look, strap, 0.5), 0.05, x, -h, 0.12, Math.PI, TAU);
    pen.arc(strap, 0.03, x, -h, 0.12, Math.PI, TAU);
    pen.box(brass, x - 0.035, -h - 0.03, 0.07, 0.07, 0.012);
  }
}
const night = (look: Look) => look.night;

interface Life {
  look: Look;
  tone: (k: number) => string;
  wood: string;
  steel: string;
  glow: string;
  folk: (p: Pen, k: number, x: number, y: number, size: number, pose: Pose, change?: Partial<Wear>, extra?: Extras, mirror?: boolean) => void;
}

/** What goes on in an open case. The floor is y = 0. */
const ROOMS: readonly ((p: Pen, life: Life, w: number, h: number) => void)[] = [
  (p, { folk, steel, wood, glow, tone }, w, h) => { // A stove, and dinner is nearly ready
    p.box(steel, w * 0.16, -0.17, 0.2, 0.17, 0.01);
    p.box(glow, w * 0.16 + 0.04, -0.12, 0.12, 0.07, 0.01);
    p.limb(steel, [[w * 0.16 + 0.16, -0.17], [w * 0.16 + 0.16, -h]], [0.022, 0.022]);
    p.box(tone(1), w * 0.16 + 0.01, -0.235, 0.11, 0.065, 0.01);
    for (const x of [0.03, 0.08]) p.curve(p.look.pale, 0.012, [[w * 0.16 + x, -0.26], [w * 0.16 + x + 0.015, -0.3], [w * 0.16 + x, -0.34]]);
    folk(p, 1, -0.02, 0, 0.36, posed('hold', { hands: [[0.24, -0.66], [0.3, -0.62]] }), { hat: 'baker', hatColor: p.look.pale });
    p.box(wood, -w * 0.46, -0.3, 0.16, 0.02);
    for (const [k, x] of [-0.42, -0.35].entries()) p.box(tone(k + 2), w * x, -0.36, 0.04, 0.06, 0.008);
  },
  (p, { folk, glow, tone, wood }, w, h) => { // The dance hall
    for (let k = 0; k < 7; k++) p.disc(k % 2 ? glow : tone(k), -w * 0.42 + k * w * 0.14, -h + 0.05 + Math.sin((k / 6) * Math.PI) * 0.03, 0.018);
    folk(p, 2, -0.09, 0, 0.36, posed('hold', { hands: [[0.24, -0.72], [0.34, -0.98]], mood: 'laugh' }));
    folk(p, 3, 0.13, 0, 0.35, posed('hold', { hands: [[0.24, -0.6], [0.28, -1.0]], mood: 'shut' }), { legs: 'skirt' }, {}, true);
    p.box(wood, w * 0.3, -0.13, 0.11, 0.13, 0.01);
    p.form(glow, (c) => { c.moveTo(w * 0.36, -0.13); c.quadraticCurveTo(w * 0.4, -0.2, w * 0.32, -0.32); c.lineTo(w * 0.47, -0.27); c.quadraticCurveTo(w * 0.44, -0.16, w * 0.39, -0.13); c.closePath(); });
  },
  (p, { folk, tone, wood }, w, h) => { // Asleep in a hammock
    p.curve(wood, 0.014, [[-w * 0.48, -h * 0.86], [-0.2, -0.13]]);
    p.curve(wood, 0.014, [[w * 0.48, -h * 0.86], [0.2, -0.13]]);
    p.at(-0.07, -0.12, 0.36, (q) => folk(q, 4, 0, 0, 1, posed('floor', { neck: [-0.3, -0.14], hip: [0.02, -0.06], hands: [[0.02, -0.2], [0.06, -0.2]], feet: [[0.52, -0.16], [0.5, -0.12]], mood: 'sleep' }), { hat: 'none' }));
    printed(p, tone(1), (c) => { c.moveTo(-0.24, -0.17); c.quadraticCurveTo(0, 0.05, 0.24, -0.17); c.quadraticCurveTo(0.2, 0, 0, 0); c.quadraticCurveTo(-0.2, 0, -0.24, -0.17); }, [-0.25, -0.2, 0.25, 0.02], 'stripes', p.look.pale, 0.06);
  },
  (p, { folk, tone, wood, glow }, w, h) => { // The library with one reader
    for (const y of [-h * 0.44, -h * 0.86]) {
      p.box(wood, -w * 0.5, y, w * 0.44, 0.02);
      for (let k = 0; k < 7; k++) p.box(tone(k), -w * 0.48 + k * 0.045, y - 0.1 + (k % 3) * 0.015, 0.036, 0.1 - (k % 3) * 0.015);
    }
    p.box(tone(2), 0.06, -0.24, 0.22, 0.24, [0.05, 0.05, 0.01, 0.01]);
    folk(p, 5, 0.14, -0.1, 0.36, posed('sit', { hands: [[0.17, -0.2], [0.2, -0.16]], nod: 0.12 }), {}, { held: [null, (q) => q.poly(p.look.pale, [[-0.1, 0], [-0.1, -0.2], [0.02, -0.16], [0.14, -0.2], [0.14, 0], [0.02, 0.04]])] });
    p.line(p.look.ink, 0.01, [0.3, -h], [0.3, -h + 0.06]);
    p.form(glow, (c) => { c.moveTo(0.24, -h + 0.11); c.quadraticCurveTo(0.3, -h + 0.01, 0.36, -h + 0.11); c.closePath(); });
  },
  (p, { folk, tone, steel, look }, w) => { // Bath day
    folk(p, 6, 0.02, -0.06, 0.36, posed('sitFront', { hands: [[-0.24, -0.3], [0.24, -0.62]], mood: 'laugh' }), { sleeve: 0, top: tone(3) }, { held: [null, (q) => { q.limb(q.look.pale, [[0, 0.1], [0, -0.1]], [0.03, 0.04]); }] });
    p.box(look.pale, -0.24, -0.16, 0.5, 0.15, [0.02, 0.02, 0.08, 0.08]);
    for (const [x, r] of [[-0.18, 0.05], [-0.08, 0.06], [0.05, 0.055], [0.15, 0.05]]) p.ball(light(look, near(look, 205, 0.8), 0.6), x, -0.17, r);
    p.limb(steel, [[w * 0.42, 0], [w * 0.42, -0.3], [w * 0.3, -0.3]], [0.012, 0.012]);
    p.ball(near(look, 45, 0.7), -0.32, -0.04, 0.05, 0.04);
  },
  (p, { folk, look, wood }) => { // Packed a penguin
    for (const [x, r] of [[-0.3, 0.09], [-0.18, 0.11], [0, 0.1], [0.18, 0.11], [0.31, 0.09]]) p.disc(look.pale, x, 0.02, r * 1.3, r);
    const coat = coatOf(look, 'penguin');
    p.at(0.14, -0.03, 0.34, (q) => {
      q.blob(coat.base, [[-0.12, -0.6], [0.12, -0.6], [0.24, -0.25], [0.16, 0], [-0.16, 0], [-0.24, -0.25]]);
      q.disc(coat.soft, 0, -0.26, 0.14, 0.23);
      for (const s of [-1, 1]) q.limb(coat.base, [[s * 0.17, -0.5], [s * 0.32, -0.36], [s * 0.34, -0.24]], [0.05, 0.05, 0.02]);
      q.at(0, -0.72, 0.21, (r) => beastHead(r, coat, 0), 0, false, 0.1);
    }, 0, false, 0.04);
    folk(p, 7, -0.16, 0, 0.32, posed('hold', { hands: [[0.24, -0.52], [0.28, -0.46]], mood: 'laugh' }), { child: true, style: 5, legs: 'skirt' }, { held: [null, (q) => { q.limb(near(look, 210, 0.6), [[-0.02, 0], [0.12, -0.02]], [0.03, 0.02]); q.disc(wood, 0, 0, 0.01); }] });
  },
  (p, { folk, tone, wood }, w) => { // Tea for two
    p.ball(tone(0), 0, -0.17, 0.13, 0.025);
    p.limb(wood, [[0, -0.16], [0, 0]], [0.014, 0.02]);
    p.box(p.look.pale, -0.045, -0.24, 0.08, 0.06, 0.02);
    for (const s of [-1, 1]) {
      p.box(wood, s * w * 0.3 - 0.06, -0.12, 0.12, 0.12, 0.01);
      folk(p, 8 + s, s * w * 0.3, -0.11, 0.36, posed('sit', { hands: [[0.2, -0.3], [0.22, -0.26]], mood: s > 0 ? 'laugh' : 'smile' }), {}, {}, s > 0);
    }
  },
  (p, { folk, tone, wood, look }, w, h) => { // Plants, and one who waters them
    for (const [k, x] of [-0.38, 0.12, 0.34].entries()) {
      p.box(near(look, 18, 0.5), w * x - 0.05, -0.1, 0.1, 0.1, [0, 0, 0.02, 0.02]);
      for (let i = 0; i < 5; i++) p.limb(near(look, 130, 0.4 + (i % 2) * 0.12), [[w * x, -0.1], polar(0.12, -Math.PI * (0.15 + i * 0.175), w * x, -0.12), polar(0.2 + (k % 2) * 0.05, -Math.PI * (0.1 + i * 0.2), w * x, -0.12)], [0.012, 0.026, 0.004]);
    }
    folk(p, 11, -0.12, 0, 0.36, posed('hold'), {}, { held: [null, (q) => { q.box(tone(1), -0.02, -0.08, 0.14, 0.15, 0.02); q.limb(tone(1), [[0.1, 0.02], [0.24, -0.1]], [0.016, 0.02]); }] });
    p.line(wood, 0.01, [-w * 0.2, -h], [-w * 0.2, -h + 0.05]);
  },
];

// scheme-mode: semantic — bg tints sky and quay, foregrounds for leather, rooms and clothes
export const suitcaseTowerTravellers: PatternGenerator = {
  name: 'suitcase-tower-travellers',
  displayName: 'Suitcase Tower Travellers',
  description:
    'While they wait for the ship the travellers live in towers of suitcases: one cooks on a balcony, a trunk is a dance hall, somebody needs the lowest case now, a label hunter collects seas, and a small girl has packed a penguin.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const caseSize = getParam(options, paramDefs, 'caseSize');
    const towerLife = getParam(options, paramDefs, 'towerLife');
    const harbour = getParam(options, paramDefs, 'harbour');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const dark = look.night;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37, 66);
    const [slideX, slideY, firstRoom, roomStep, firstTone] = rolls(forkRand(rand), 5);
    const stride = pick([1, 3, 5, 7], roomStep);
    const towerAt = forkPlaces(rand);
    const caseAt = forkPlaces(rand);
    const folkAt = forkPlaces(rand);
    const quayAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.012);

    const colors = look.brights;
    const toneAt = (k: number, level: number) => toned(look, colors[wrap(Math.floor(firstTone * colors.length) + k, colors.length)], level);
    const across = 1.32;
    const down = 2.42;
    const wide = halfX + 0.1;
    const [offX, offY] = [(slideX - 0.5) * across, 0.92 + (slideY - 0.5) * 0.4];
    const sky = dark ? lerpColor(bg, near(look, 215, 0.3), 0.35) : lerpColor(bg, near(look, 205, 0.74), single ? 0.25 : 0.62);
    const sea = near(look, 205, dark ? 0.4 : 0.56);
    const stone = lerpColor(lerpColor(ink, pale, dark ? 0.34 : 0.7), bg, 0.3);
    const wood = single ? toned(look, colors[0], 0.3) : near(look, 26, 0.42);
    const steel = lerpColor(ink, pale, 0.5);
    const glow = near(look, 46, 0.82);
    const brass = near(look, 44, 0.66);
    const straps = [lerpColor(wood, ink, 0.2), lerpColor(ink, wood, 0.15), light(look, wood, 0.35)];

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const base = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const [c0, c1] = span(halfX, shift, across);
      const top = base - down + 0.3;
      pen.flat(sky, -wide, top - 0.02, wide * 2, down);
      for (let col = c0; col <= c1; col++) {
        const [a, b, size] = rolls(quayAt(row, col, 1), 3);
        cloud(pen, dark ? lerpColor(sky, pale, 0.14) : lerpColor(sky, pale, 0.7), shift + (col + a) * across, top + 0.28 + b * 0.5, 0.09 + size * 0.05);
      }
      // The sea with ships that are not yet the right one
      const seaTop = base - 0.52;
      const ships = Math.floor(c0 / 2);
      for (let k = ships; k <= Math.ceil(c1 / 2); k++) {
        const [there, a, tint, way] = rolls(quayAt(row, k, 2), 4);
        if (there > harbour) continue;
        pen.at(shift + (k * 2 + a) * across, seaTop + 0.09, 0.95, (p) => {
          const hull = toneAt(Math.floor(tint * 9), 0.46);
          for (const [i, x] of [-0.12, 0.1].entries()) {
            p.box(near(look, 6, 0.5), x, -0.62, 0.11, 0.3, 0.01);
            p.flat(ink, x, -0.62, 0.11, 0.07);
            for (let s = 0; s < 3; s++) p.disc(withAlpha(dark ? light(look, sky, 0.3) : lerpColor(ink, sky, 0.6), 0.85), x - 0.02 - s * 0.13, -0.7 - s * 0.075 - i * 0.02, 0.06 + s * 0.025);
          }
          p.box(pale, -0.36, -0.34, 0.68, 0.15, 0.01);
          for (let s = 0; s < 6; s++) p.disc(sea, -0.29 + s * 0.11, -0.265, 0.026);
          p.poly(hull, [[-0.62, -0.2], [0.68, -0.22], [0.52, 0.08], [-0.52, 0.08]]);
          p.poly(pale, [[-0.605, -0.16], [0.665, -0.175], [0.65, -0.13], [-0.59, -0.115]], 0);
        }, 0, way < 0.5);
      }
      pen.flat(sea, -wide, seaTop, wide * 2, 0.6);
      const [w0, w1] = span(halfX, shift, 0.34);
      const crest = light(look, sea, 0.45);
      for (let j = 0; j < 3; j++) for (let i = w0; i <= w1; i++) pen.curve(crest, 0.013, [[shift + (i + (j % 2) * 0.5) * 0.34, seaTop + 0.1 + j * 0.12], [shift + (i + (j % 2) * 0.5) * 0.34 + 0.07, seaTop + 0.08 + j * 0.12], [shift + (i + (j % 2) * 0.5) * 0.34 + 0.15, seaTop + 0.1 + j * 0.12]]);

      // The quay
      pen.box(stone, -wide - 0.1, base - 0.15, wide * 2 + 0.2, 0.33, 0);
      const joint = lerpColor(stone, ink, 0.22);
      const [q0, q1] = span(halfX, shift, 0.3);
      pen.line(joint, 0.01, [-wide, base + 0.01], [wide, base + 0.01]);
      for (let i = q0; i <= q1; i++) for (const [j, y] of [-0.15, 0.01].entries()) pen.line(joint, 0.01, [shift + (i + j * 0.5) * 0.3, base + y], [shift + (i + j * 0.5) * 0.3 - 0.05, base + y + 0.16]);
      pen.flat(lerpColor(stone, ink, 0.4), -wide, base + 0.17, wide * 2, 0.15);

      for (let col = c0; col <= c1; col++) {
        const [w0r, topRoll, actor, ladder, sway, gull] = rolls(towerAt(row, col), 6);
        const x0 = shift + (col + 0.5) * across;
        const folkOf = (level: number): Life['folk'] => (p, k, x, y, size, pose, change = {}, extra = {}, mirror = false) => {
          const own = folkAt(row, col, level * 20 + k);
          const wear = wearOf(look, own, sky, colors.map((color) => toned(look, color, dark ? 0.6 : 0.46)));
          const [hat] = rolls(own, 1);
          p.at(x, y, size, (q) => drawPerson(q, { ...wear, hat: pick<Hat>(['none', 'cap', 'none', 'straw', 'scarf', 'none', 'turban'], hat), ...change }, pose, extra), 0, mirror, 0.024);
        };
        pen.at(x0, base - 0.02, caseSize, (p) => {
          p.poly(withAlpha(ink, 0.2), [[-0.5, 0.02], [0.52, 0.02], [0.78, -0.11], [-0.2, -0.11]], 0);
          const count = 4;
          let y = 0;
          let x = 0;
          for (let level = 0; level < count; level++) {
            const [roll, a, b, shapeRoll, printRoll, strapRoll, tint, stick, stick2, there] = rolls(caseAt(row, col, level), 10);
            const serial = (col + row * 5) * 4 + level;
            const last = level === count - 1;
            const open = wrap(level + col + row + Math.floor(firstRoom * 4), 2) === 0 && there < towerLife * 1.1;
            const kind: CaseKind = open ? 'room' : last ? (shapeRoll < 0.5 ? 'hatbox' : 'bag') : shapeRoll < 0.55 ? 'case' : 'trunk';
            const w = open ? 0.9 + a * 0.08 : last ? 0.44 + a * 0.14 : 0.78 + a * 0.2;
            const h = open ? 0.5 : last ? 0.28 + b * 0.08 : 0.24 + b * 0.12;
            x += level ? (roll - 0.5) * 0.12 : (w0r - 0.5) * 0.06;
            const front = toneAt(serial + col + row + Math.floor(tint * 2), pick([0.42, 0.56, 0.68], tint));
            const mark = distinct(front, [toneAt(serial + 1, 0.72), pale, ink], 85);
            const leather: Leather = { front, print: pick(['plain', ...PRINTS], printRoll), mark: lerpColor(front, mark, 0.62), strap: distinct(front, [pick(straps, strapRoll), ...straps, pale], 60), brass };
            p.at(x, y, 1, (q) => {
              const life: Life = { look, tone: (k) => toneAt(serial + k, 0.54), wood, steel, glow, folk: folkOf(level) };
              const index = wrap((Math.floor(serial / 2)) * stride + Math.floor(firstRoom * ROOMS.length), ROOMS.length);
              luggage(q, kind, 0, w, h, leather, open ? (r, rw, rh) => ROOMS[index](r, life, rw, rh) : undefined);
              if (kind === 'case' || kind === 'trunk') {
                sticker(q, Math.floor(stick * 18), -w * 0.36, -h * 0.4, 0.072, toneAt(serial + 2, 0.6), toneAt(serial + 4, 0.4));
                if (h > 0.29) sticker(q, Math.floor(stick2 * 18), w * 0.35, -h * 0.4, 0.064, toneAt(serial + 3, 0.66), toneAt(serial + 1, 0.4));
              }
              if (open) { // A rail makes a balcony of it
                for (let i = 0; i <= 8; i++) q.line(brass, 0.01, [-w / 2 + (i * w) / 8, 0], [-w / 2 + (i * w) / 8, -0.09]);
                q.limb(brass, [[-w / 2 - 0.01, -0.095], [w / 2 + 0.01, -0.095]], [0.01, 0.01]);
              }
            });
            y -= h;
          }
          // On the roof
          const roof = folkOf(8);
          const ry = y + 0.0;
          if (topRoll < towerLife) {
            if (topRoll < 0.22) roof(p, 1, x, ry - 0.02, 0.36, posed('look'), {}, { held: [null, (q) => q.limb(brass, [[-0.04, 0], [0.3, -0.08]], [0.03, 0.05])] });
            else if (topRoll < 0.42) roof(p, 2, x, ry - 0.02, 0.36, posed('wave'), {}, { held: [null, (q) => q.poly(pale, [[0, 0], [0.18, -0.14], [0.24, 0.02], [0.08, 0.1]])] });
            else if (topRoll < 0.6) {
              roof(p, 3, x + 0.02, ry - 0.02, 0.36, posed('floor', { mood: 'shut', hands: [[0.1, -0.3], [0.14, -0.66]] }), {}, { held: [null, (q) => {
                q.limb(wood, [[0, 0.1], [0, -0.55]], [0.012, 0.012]);
                q.form(toneAt(col, 0.52), (c) => { c.moveTo(-0.4, -0.5); c.quadraticCurveTo(-0.3, -0.85, 0, -0.86); c.quadraticCurveTo(0.3, -0.85, 0.4, -0.5); for (let s = 0; s < 4; s++) c.quadraticCurveTo(0.3 - s * 0.2, -0.6, 0.2 - s * 0.2, -0.5); c.closePath(); });
              }] });
            } else {
              const cat = coatOf(look, 'cat', sway);
              p.at(x, ry - 0.01, 0.3, (q) => {
                q.limb(cat.base, [[-0.2, -0.05], [-0.42, -0.02], [-0.4, 0.24]], [0.06, 0.05, 0.04]);
                q.blob(cat.base, [[-0.2, -0.3], [0.1, -0.42], [0.22, -0.2], [0.2, 0], [-0.24, 0], [-0.3, -0.16]]);
                q.at(0.1, -0.55, 0.2, (r) => beastHead(r, cat, 0, 'shut'), 0, false, 0.1);
              }, 0, false, 0.04);
            }
          }
          // Around the foot of the tower
          const by = folkOf(9);
          if (actor < towerLife * 0.42) { // The lowest one is needed now
            by(p, 1, -0.82, 0.07, 0.42, posed('pull', { hands: [[0.36, -0.4], [0.3, -0.36]] }), {}, { held: [null, (q) => q.limb(straps[0], [[-0.05, 0], [0.42, 0.02]], [0.02, 0.02])] });
          } else if (actor < towerLife * 0.8) { // Collects seas from the labels
            for (const s of [-0.72, -0.58]) p.limb(wood, [[s + 0.02, 0.05], [s + 0.12, -0.8]], [0.013, 0.013]);
            for (let k = 0; k < 7; k++) p.limb(wood, [[-0.7 + k * 0.014, -0.04 - k * 0.11], [-0.56 + k * 0.014, -0.04 - k * 0.11]], [0.01, 0.01]);
            by(p, 2, -0.6, -0.3 - ladder * 0.12, 0.42, posed('climb'), {}, { back: (q) => { q.box(toneAt(col + 2, 0.5), -0.2, 0.06, 0.14, 0.24, 0.04); q.at(-0.13, 0.12, 1, (r) => sticker(r, Math.floor(gull * 18), 0, 0, 0.06, sea, toneAt(col, 0.4))); } });
          }
        });
        // On the quay in front
        const [there, dx, what, pull] = rolls(quayAt(row, col, 3), 4);
        const px = x0 + across * 0.5 + (dx - 0.5) * 0.14;
        const by = folkOf(10);
        // Nobody stands where the next tower is being pulled at
        if (there < harbour && rolls(towerAt(row, col + 1), 3)[2] >= towerLife * 0.42) {
          pen.disc(withAlpha(ink, 0.18), px, base + 0.12, 0.17, 0.025);
          if (what < 0.36) {
            by(pen, 1, px, base + 0.12, 0.5, posed('walk', { hands: [[-0.14, -0.44], [0.12, -0.44]] }), {}, { held: [null, (q) => q.at(0.02, 0.05, 1, (r) => { r.arc(ink, 0.024, 0, 0, 0.045, Math.PI, TAU); printed(r, toneAt(col + 1, 0.5), (c) => c.roundRect(-0.17, 0, 0.34, 0.24, 0.03), [-0.17, 0, 0.17, 0.24], pick(PRINTS, pull), pale, 0.08); })] }, pull < 0.5);
          } else if (what < 0.6) by(pen, 2, px, base + 0.12, 0.5, posed('look'), {}, {}, pull < 0.5);
          else if (what < 0.8) {
            by(pen, 3, px + 0.07, base + 0.12, 0.38, posed('wave'), { child: true });
            by(pen, 4, px - 0.1, base + 0.12, 0.5, posed('point'), {}, {}, pull < 0.5);
          } else {
            pen.box(lerpColor(ink, steel, 0.4), px - 0.055, base - 0.05, 0.11, 0.16, 0.02);
            pen.ball(lerpColor(ink, steel, 0.4), px, base - 0.06, 0.09, 0.035);
            for (const y of [0.0, 0.03]) pen.arc(light(look, wood, 0.5), 0.02, px, base + y, 0.065, 0.1, Math.PI - 0.1);
            pen.at(px, base - 0.09, 0.2, (p) => bird(p, { base: pale, wing: lerpColor(ink, pale, 0.62), beak: near(look, 40, 0.64), kind: 'gull' }), 0, pull < 0.5, 0.05);
          }
        }
        if (gull < harbour * 0.7) {
          const [gx, gy] = [x0 + across * 0.5 + (sway - 0.5) * 0.3, base - 1.75 + ladder * 0.5];
          pen.limb(pale, [[gx - 0.16, gy - 0.05], [gx - 0.06, gy - 0.05], [gx, gy]], [0.006, 0.018, 0.02]);
          pen.limb(pale, [[gx + 0.16, gy - 0.07], [gx + 0.06, gy - 0.06], [gx, gy]], [0.006, 0.018, 0.02]);
          pen.ball(pale, gx + 0.02, gy + 0.008, 0.055, 0.024, 0.1);
        }
      }
    }
    ctx.restore();
  },
};
