import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'beanSize', label: 'Bean Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'squeeze', label: 'Squeeze', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'divers', label: 'Divers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.85 },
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
  /** A form with a darker crescent on the side away from the light */
  solid(color: string, trace: (ctx: Ctx) => void, dx: number, dy: number, dark = deep(this.look, color, 0.2), rim = this.rim) {
    const { ctx } = this;
    this.form(color, trace, rim);
    if (this.pixel * Math.max(Math.abs(dx), Math.abs(dy)) < 1) return;
    this.clip(trace, () => {
      ctx.beginPath();
      ctx.rect(-50, -50, 100, 100);
      ctx.translate(-dx, -dy);
      trace(ctx);
      ctx.fillStyle = dark;
      ctx.fill('evenodd');
    });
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
  /** An animal in clothes */
  beast?: Beast;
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

/** A mitten from far away, separate fingers close by */
function drawHand(pen: Pen, skin: string, from: Dot, [x, y]: Dot, side: number) {
  if (pen.pixel < 190) {
    pen.ball(skin, x, y, 0.031);
    return;
  }
  pen.at(x, y, 1, (hand) => {
    hand.limb(skin, [[0.004, side * 0.014], [0.022, side * 0.036]], [0.011, 0.009], 0.012);
    for (const k of [-1.5, -0.5, 0.5, 1.5]) hand.limb(skin, [[0.012, k * 0.0125], [0.05 - Math.abs(k) * 0.005, k * 0.0145]], [0.0085, 0.0075], 0.01);
    hand.ball(skin, 0.004, 0, 0.026, 0.027, 0, 0.01);
    hand.disc(skin, 0.012, 0, 0.022, 0.022);
  }, Math.atan2(y - from[1], x - from[0]));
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
    drawHand(pen, skin, joint, hands[i], (i ? 1 : -1) * (front ? 1 : way));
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
  if (wear.beast) beastTail(pen, wear.beast, at(1, -0.03 * way), way);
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
  const size = wear.beast ? 0.135 : wear.child ? 0.128 : 0.106;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    if (wear.beast) {
      drawBeast(head, wear.beast, mood, face);
      drawHat(head, wear.hat, wear.hatColor, true);
    } else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Animals. A head has a radius of one. ─────────

type Kind = 'cat' | 'dog' | 'bear' | 'mouse' | 'rabbit' | 'fox' | 'frog' | 'duck' | 'beaver' | 'otter' | 'lion' | 'pig' | 'sheep' | 'owl' | 'crocodile' | 'hedgehog' | 'mole' | 'goat';
interface Beast {
  kind: Kind;
  fur: string;
  /** Mane, spikes, stripes, wool */
  mark: string;
  /** Muzzle and belly */
  belly: string;
  /** Bill, inner ears, nose of a mole */
  warm: string;
}

function beastOf(look: Look, kind: Kind): Beast {
  const { ink, pale } = look;
  const brown = lerpColor(near(look, 24, 0.42), ink, 0.12);
  const sand = lerpColor(near(look, 38, 0.72), pale, 0.15);
  const green = near(look, 130, 0.52);
  const fur: Record<Kind, string> = {
    cat: near(look, 26, 0.62),
    dog: sand,
    bear: brown,
    mouse: lerpColor(ink, pale, 0.62),
    rabbit: lerpColor(pale, near(look, 30, 0.7), 0.16),
    fox: near(look, 14, 0.56),
    frog: green,
    duck: lerpColor(pale, near(look, 48, 0.8), 0.2),
    beaver: lerpColor(brown, near(look, 20, 0.5), 0.4),
    otter: lerpColor(brown, pale, 0.18),
    lion: near(look, 42, 0.7),
    pig: near(look, 350, 0.74),
    sheep: lerpColor(ink, pale, 0.34),
    owl: lerpColor(brown, sand, 0.4),
    crocodile: lerpColor(green, near(look, 90, 0.5), 0.5),
    hedgehog: lerpColor(sand, pale, 0.4),
    mole: lerpColor(ink, pale, 0.27),
    goat: lerpColor(ink, pale, 0.86),
  };
  const mark: Partial<Record<Kind, string>> = { lion: near(look, 18, 0.42), sheep: lerpColor(pale, ink, 0.06), hedgehog: lerpColor(brown, ink, 0.25), dog: brown };
  return {
    kind,
    fur: fur[kind],
    mark: mark[kind] ?? deep(look, fur[kind], 0.34),
    belly: lerpColor(fur[kind], pale, 0.66),
    warm: kind === 'duck' ? near(look, 32, 0.66) : near(look, 356, 0.66),
  };
}

function beastTail(pen: Pen, { kind, fur, mark, belly }: Beast, [x, y]: Dot, way: number) {
  const limb = (color: string, points: readonly Dot[], widths: readonly number[]) => pen.limb(color, points.map(([px, py]) => [x - px * way, y + py]), widths);
  if (kind === 'cat' || kind === 'otter') limb(fur, [[0, 0], [0.17, 0.05], [0.25, -0.1], [0.2, -0.25]], [0.03, 0.03, 0.028, 0.022]);
  else if (kind === 'fox') {
    limb(fur, [[0, 0], [0.16, 0.08], [0.28, -0.04], [0.3, -0.2]], [0.03, 0.06, 0.075, 0.02]);
    limb(belly, [[0.29, -0.13], [0.3, -0.2]], [0.045, 0.015]);
  } else if (kind === 'mouse' || kind === 'pig') limb(kind === 'pig' ? fur : belly, [[0, 0], [0.16, 0.1], [0.27, 0.0], [0.36, 0.06]], [0.012, 0.011, 0.009, 0.006]);
  else if (kind === 'lion' || kind === 'dog') {
    limb(fur, [[0, 0], [0.15, 0.02], [0.24, -0.12]], [0.022, 0.018, 0.016]);
    if (kind === 'lion') limb(mark, [[0.24, -0.1], [0.27, -0.2]], [0.04, 0.012]);
  } else if (kind === 'beaver') {
    limb(mark, [[0, 0.02], [0.14, 0.16], [0.24, 0.3]], [0.03, 0.075, 0.05]);
  } else if (kind === 'crocodile') limb(fur, [[0, 0], [0.12, 0.2], [0.26, 0.36], [0.42, 0.38]], [0.07, 0.055, 0.035, 0.008]);
}

/** From the front; `gaze` moves the features to the left (-1) or right (1) */
function drawBeast(pen: Pen, { kind, fur, mark, belly, warm }: Beast, mood: Mood = 'smile', gaze = 0) {
  const { look } = pen;
  const g = gaze * 0.2;
  const dark = distinct(fur, [look.ink, look.pale], 125);
  const inner = lerpColor(warm, fur, 0.25);
  const both = (draw: (side: number) => void) => [-1, 1].forEach(draw);
  const nose = distinct(belly, [look.ink, look.pale], 90);
  // Behind the head
  if (kind === 'cat' || kind === 'fox') both((s) => {
    pen.poly(fur, [[s * 0.2, -0.8], [s * 0.86, -1.5], [s * 0.98, -0.3]]);
    pen.poly(kind === 'fox' ? mark : inner, [[s * 0.45, -0.85], [s * 0.78, -1.2], [s * 0.86, -0.55]], 0);
  });
  else if (kind === 'bear' || kind === 'beaver' || kind === 'otter' || kind === 'lion') both((s) => {
    const [r, y] = kind === 'bear' ? [0.38, -0.76] : kind === 'lion' ? [0.32, -0.98] : [0.24, -0.78];
    if (kind !== 'lion') {
      pen.ball(fur, s * 0.74, y, r);
      pen.disc(inner, s * 0.74, y, r * 0.55);
    }
  });
  else if (kind === 'mouse') both((s) => {
    pen.ball(fur, s * 0.92, -0.78, 0.6);
    pen.disc(inner, s * 0.92, -0.76, 0.4);
  });
  else if (kind === 'rabbit') both((s) => {
    pen.limb(fur, [[s * 0.36, -0.7], [s * 0.42, -1.3], [s * (0.5 + (s > 0 ? 0.24 : 0)), -1.95]], [0.2, 0.27, 0.12]);
    pen.limb(inner, [[s * 0.38, -0.9], [s * 0.43, -1.3], [s * (0.48 + (s > 0 ? 0.2 : 0)), -1.8]], [0.07, 0.13, 0.05], 0);
  });
  else if (kind === 'pig') both((s) => pen.poly(fur, [[s * 0.3, -0.85], [s * 0.95, -1.25], [s * 0.96, -0.4]]));
  else if (kind === 'goat') both((s) => {
    pen.limb(mark, [[s * 0.3, -0.8], [s * 0.46, -1.35], [s * 0.86, -1.6]], [0.17, 0.12, 0.04]);
    pen.limb(fur, [[s * 0.75, -0.35], [s * 1.35, -0.2]], [0.2, 0.1]);
  });
  if (kind === 'lion') {
    pen.form(mark, (c) => {
      for (let i = 0; i <= 13; i++) {
        const a = (i / 13) * TAU;
        if (i) c.quadraticCurveTo(...polar(1.75, a - Math.PI / 13), ...polar(1.36, a));
        else c.moveTo(...polar(1.36, a));
      }
    });
    both((s) => pen.ball(fur, s * 0.8, -0.78, 0.28));
  }
  if (kind === 'hedgehog') pen.form(mark, (c) => {
    for (let i = 0; i <= 38; i++) c.lineTo(...polar(i % 2 ? 1.2 : 1.5, Math.PI * 0.8 + (i / 38) * Math.PI * 1.4, 0, 0));
    c.closePath();
  });
  if (kind === 'sheep') both((s) => pen.limb(fur, [[s * 0.75, -0.25], [s * 1.35, -0.05]], [0.18, 0.12]));
  if (kind === 'owl') both((s) => pen.poly(fur, [[s * 0.1, -0.85], [s * 0.85, -1.4], [s * 0.95, -0.4]]));

  // The head itself
  if (kind === 'crocodile') pen.ball(fur, 0, -0.1, 0.92, 0.85);
  else if (kind === 'frog') {
    pen.ball(fur, 0, 0.12, 1.12, 0.8);
    both((s) => pen.ball(fur, s * 0.56, -0.58, 0.38));
  } else if (kind === 'otter' || kind === 'beaver') pen.ball(fur, 0, 0, 1.02, 0.92);
  else if (kind === 'hedgehog') pen.ball(fur, g * 0.6, 0.12, 0.86, 0.84);
  else if (kind === 'goat' || kind === 'sheep') pen.ball(fur, 0, 0.05, 0.74, 0.98);
  else pen.ball(fur, 0, 0, 0.98, 0.95);

  if (kind === 'dog') {
    pen.disc(mark, g + 0.36, -0.14, 0.32, 0.38);
    both((s) => pen.limb(mark, [[s * 0.66, -0.72], [s * 1.08, -0.35], [s * 1.02, 0.4]], [0.2, 0.3, 0.2]));
  }
  if (kind === 'cat') for (const x of [-0.24, 0, 0.24]) pen.line(mark, 0.12, [x + g * 0.5, -0.86], [x * 0.8 + g * 0.5, -0.58]);
  if (kind === 'fox') both((s) => pen.blob(belly, [[s * 0.92, 0.12], [s * 0.4 + g, 0.3], [g * 0.5, 0.86], [s * 0.62, 0.72]], 0));
  if (kind === 'sheep') for (const [x, y, r] of [[-0.5, -0.78, 0.36], [0.5, -0.78, 0.36], [0, -1, 0.42], [0, -0.7, 0.4]]) pen.ball(mark, x, y, r, r, 0, r > 0.41 ? undefined : 0);
  if (kind === 'owl') both((s) => pen.ball(belly, s * 0.42 + g, -0.05, 0.44, 0.46, 0, 0.05));

  // Muzzle, nose, mouth
  const my = 0.42;
  if (kind === 'dog' || kind === 'bear' || kind === 'lion' || kind === 'otter' || kind === 'beaver') {
    pen.disc(belly, g, my, kind === 'otter' ? 0.62 : 0.5, kind === 'otter' ? 0.36 : 0.4);
    pen.disc(nose, g, my - 0.17, kind === 'dog' ? 0.21 : 0.17, 0.12);
  } else if (kind === 'cat' || kind === 'fox' || kind === 'rabbit' || kind === 'mouse') pen.disc(kind === 'cat' || kind === 'rabbit' ? warm : nose, g, my - 0.2, kind === 'mouse' ? 0.15 : 0.12, 0.09);
  else if (kind === 'pig') {
    pen.ball(deep(look, fur, 0.12), g, 0.26, 0.38, 0.28, 0, 0.06);
    both((s) => pen.disc(dark, g + s * 0.14, 0.26, 0.055, 0.09));
  } else if (kind === 'duck') {
    pen.ball(warm, g * 1.6, 0.36, 0.62, 0.26, 0, 0.07);
    pen.line(deep(look, warm, 0.6), 0.05, [g * 1.6 - 0.5, 0.38], [g * 1.6, 0.46], [g * 1.6 + 0.5, 0.38]);
    pen.limb(fur, [[0, -0.85], [0.12, -1.16], [0.34, -1.2]], [0.13, 0.1, 0.04]);
  } else if (kind === 'crocodile') {
    pen.ball(fur, g * 0.7, 0.55, 0.66, 0.56);
    both((s) => {
      pen.ball(fur, s * 0.5, -0.78, 0.33);
      pen.disc(dark, g * 0.7 + s * 0.22, 0.24, 0.07, 0.05);
      for (const k of [0.2, 0.42]) pen.poly(look.pale, [[g * 0.7 + s * (k - 0.09), 0.72], [g * 0.7 + s * (k + 0.09), 0.7], [g * 0.7 + s * k, 0.9]], 0.03);
    });
    pen.arc(dark, 0.07, g * 0.7, 0.5, 0.52, 0.15 * Math.PI, 0.85 * Math.PI);
  } else if (kind === 'owl') pen.poly(warm, [[g - 0.15, 0.08], [g + 0.15, 0.08], [g, 0.46]]);
  else if (kind === 'mole') {
    pen.limb(warm, [[g, 0.1], [g * 2.2, 0.42]], [0.26, 0.2]);
    pen.disc(deep(look, warm, 0.4), g * 2.2, 0.42, 0.1, 0.08);
  } else if (kind === 'hedgehog') {
    pen.ball(fur, g * 1.6, 0.4, 0.34, 0.26);
    pen.disc(nose, g * 2, 0.3, 0.16, 0.13);
  } else if (kind === 'goat' || kind === 'sheep') {
    if (kind === 'goat') pen.poly(mark, [[g - 0.2, 0.86], [g + 0.2, 0.86], [g, 1.5]]);
    both((s) => pen.disc(dark, g + s * 0.13, 0.42, 0.05, 0.07));
  }
  if (kind === 'beaver' || kind === 'rabbit' || kind === 'mouse') pen.box(look.pale, g - 0.13, my + 0.12, 0.26, kind === 'beaver' ? 0.32 : 0.22, 0.04, 0.04);
  if (kind !== 'duck' && kind !== 'owl' && kind !== 'crocodile') {
    const tone = kind === 'dog' || kind === 'bear' || kind === 'lion' || kind === 'otter' || kind === 'beaver' ? nose : dark;
    const y = kind === 'pig' ? 0.52 : kind === 'frog' ? 0.02 : kind === 'goat' || kind === 'sheep' ? 0.5 : kind === 'mole' ? 0.5 : kind === 'hedgehog' ? 0.44 : my - 0.06;
    if (mood === 'open') pen.disc(tone, g, y + 0.2, 0.13, 0.15);
    else if (kind === 'frog') pen.arc(tone, 0.08, g, y - 0.1, 0.66, 0.15 * Math.PI, 0.85 * Math.PI);
    else if (kind === 'pig' || kind === 'goat' || kind === 'sheep' || kind === 'mole' || kind === 'hedgehog') pen.arc(tone, 0.07, g, y, 0.24, 0.15 * Math.PI, 0.85 * Math.PI);
    else both((s) => pen.arc(tone, 0.065, g + s * 0.14, y, 0.15, 0.05 * Math.PI, (s < 0 ? 0.95 : 0.9) * Math.PI));
  }
  if ((kind === 'cat' || kind === 'mouse' || kind === 'otter') && pen.pixel > 9) both((s) => {
    for (const k of [-0.08, 0.1]) pen.line(dark, 0.035, [g + s * 0.55, my - 0.05 + k * 0.6], [g + s * 1.15, my - 0.1 + k * 2]);
  });
  // Eyes
  const [ex, ey] = kind === 'frog' ? [0.56, -0.6] : kind === 'crocodile' ? [0.5, -0.8] : kind === 'owl' ? [0.42, -0.05] : kind === 'goat' || kind === 'sheep' ? [0.34, -0.14] : kind === 'mole' ? [0.44, -0.12] : [0.42, -0.12];
  both((s) => {
    const x = s * ex + g * (kind === 'frog' || kind === 'crocodile' ? 0.5 : 1);
    const tone = kind === 'owl' ? nose : kind === 'dog' && s > 0 ? distinct(mark, [look.ink, look.pale], 90) : dark;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(tone, 0.09, x, ey + (mood === 'sleep' ? -0.06 : 0.07), 0.16, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(tone, x, ey, kind === 'owl' ? 0.17 : 0.115, kind === 'owl' ? 0.19 : 0.15);
  });
}
/** Swims to the right */
const fishPath = (r: number) => (c: Ctx) => {
  c.moveTo(r, 0);
  c.quadraticCurveTo(r * 0.3, -r * 0.8, -r * 0.45, -r * 0.08);
  c.lineTo(-r, -r * 0.5);
  c.quadraticCurveTo(-r * 0.75, 0, -r, r * 0.5);
  c.lineTo(-r * 0.45, r * 0.08);
  c.quadraticCurveTo(r * 0.3, r * 0.8, r, 0);
};

// ── Beans. A bean is two units long and lies along x. ─────────

interface Taste {
  base: string;
  mark: string;
  /** 0 plain, 1 speckles, 2 stripes, 3 half and half, 4 swirl, 5 a band */
  kind: number;
}

const beanPath = (c: Ctx) => {
  c.moveTo(-0.62, -0.5);
  c.bezierCurveTo(-0.25, -0.66, 0.25, -0.66, 0.62, -0.5);
  c.bezierCurveTo(1.16, -0.3, 1.12, 0.52, 0.62, 0.55);
  c.bezierCurveTo(0.35, 0.56, 0.24, 0.38, 0, 0.38);
  c.bezierCurveTo(-0.24, 0.38, -0.35, 0.56, -0.62, 0.55);
  c.bezierCurveTo(-1.12, 0.52, -1.16, -0.3, -0.62, -0.5);
};

/** A bean behind the others gets the colour of the syrup in `mist` */
function bean(pen: Pen, x: number, y: number, r: number, turn: number, { base, mark, kind }: Taste, mist?: string) {
  const { look, ctx } = pen;
  const tone = mist ? lerpColor(base, mist, 0.52) : base;
  pen.at(x, y, r, (p) => {
    p.form(tone, beanPath, 0.07);
    if (mist || p.pixel < 5) return;
    // Small beans stay plain, that is several times faster
    if (p.pixel >= 9) p.clip(beanPath, () => {
      const paint = lerpColor(mark, tone, 0.1);
      if (kind === 1) for (let i = 0; i < 12; i++) p.disc(paint, -0.85 + ((i * 0.37) % 1.7), -0.42 + ((i * 0.61) % 0.9), 0.05 + (i % 3) * 0.03);
      if (kind === 2) for (const k of [-0.7, -0.25, 0.2, 0.65]) p.line(paint, 0.16, [k - 0.1, -0.8], [k + 0.14, 0.8]);
      if (kind === 3) p.flat(paint, 0, -1, 2, 2);
      if (kind === 4) for (const k of [-0.5, 0, 0.5]) p.curve(paint, 0.1, [[-1.2, k], [-0.5, k - 0.18], [0.2, k + 0.12], [1.2, k - 0.12]]);
      if (kind === 5) p.flat(paint, -0.2, -1, 0.42, 2);
      // The side away from the light, as seen from outside the bean
      const [lx, ly] = [Math.sin(turn), Math.cos(turn)];
      ctx.beginPath();
      ctx.rect(-3, -3, 6, 6);
      ctx.translate(-lx * 0.18 - ly * 0.06, -ly * 0.18);
      beanPath(ctx);
      ctx.fillStyle = withAlpha(look.ink, 0.24);
      ctx.fill('evenodd');
    });
    // One spot of light
    const [hx, hy] = [-Math.sin(turn) * 0.28 - Math.cos(turn) * 0.34, -Math.cos(turn) * 0.28 + Math.sin(turn) * 0.34];
    p.disc(withAlpha(look.pale, 0.85), hx * 1.3, hy * 0.9, 0.2, 0.1, -turn - 0.5);
  }, turn);
}

// ── Divers. They swim to the right, about one unit long. ─────────

interface Suit extends Wear {
  brass: string;
  glass: string;
  hose: string;
}

/** Copper helmet with a round window; the pen has the head's radius */
function helmet(pen: Pen, suit: Suit, mood: Mood, face: -1 | 0 | 1) {
  const { look } = pen;
  pen.solid(suit.brass, (c) => c.arc(0, 0, 1.5, 0, TAU), -0.25, -0.25);
  pen.box(suit.brass, -1.15, 1.05, 2.3, 0.5, 0.2);
  for (const k of [-0.75, 0, 0.75]) pen.disc(deep(look, suit.brass, 0.5), k, 1.3, 0.1);
  const x = face * 0.35;
  pen.ball(deep(look, suit.brass, 0.3), x, 0, 1.08);
  pen.disc(suit.glass, x, 0, 0.92);
  pen.clip((c) => c.arc(x, 0, 0.92, 0, TAU), () => pen.at(x * 0.6, 0.12, 0.72, (p) => (suit.beast ? drawBeast(p, suit.beast, mood, face) : drawHead(p, suit, face, mood))));
  pen.arc(withAlpha(look.pale, 0.8), 0.12, x, 0, 0.76, 3.4, 4.3);
  if (face) pen.ball(suit.brass, -face * 0.95, 0, 0.32, 0.42);
  pen.box(suit.brass, -0.3, -1.82, 0.6, 0.36, 0.1);
}

function flipper(pen: Pen, color: string, [x, y]: Dot, turn: number) {
  pen.at(x, y, 1, (p) => {
    p.form(color, (c) => {
      c.moveTo(-0.03, -0.035);
      c.quadraticCurveTo(0.1, -0.05, 0.24, -0.09);
      c.quadraticCurveTo(0.27, 0, 0.24, 0.09);
      c.quadraticCurveTo(0.1, 0.05, -0.03, 0.035);
      c.closePath();
    });
    for (const k of [-0.03, 0.03]) p.line(deep(p.look, color, 0.4), 0.01, [0.08, k * 0.6], [0.21, k * 1.4]);
  }, turn);
}

interface DiverPose extends Pose {
  mask: -1 | 0 | 1;
}

function diver(pen: Pen, suit: Suit, pose: DiverPose, turn: number, held?: Extras['held']) {
  pen.at(0, 0, 1, (p) => {
    p.at(0, 0.6, 1, (body) => {
      const { feet } = pose;
      feet.forEach((foot, i) => {
        const knee = elbow(pose.hip, foot, 0.228, 0.222, pose.legs?.[i] ?? -1);
        flipper(body, suit.trim, foot, Math.atan2(foot[1] - knee[1], foot[0] - knee[0]) + (i ? -0.2 : 0.2));
      });
      drawPerson(body, { ...suit, beast: undefined, legs: 'trousers', sleeve: 0.95, hat: 'none' }, pose, {
        held,
        back: (q) => {
          q.box(suit.hose, -0.13, 0.03, 0.1, 0.27, 0.05, 0.02);
        },
        head: (q) => helmet(q, suit, pose.mood ?? 'smile', pose.mask),
      });
      feet.forEach((foot, i) => body.ball(suit.trim, foot[0], foot[1], 0.036));
    });
  }, turn);
}

const SWIM: DiverPose = { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[0.12, -1.06], [0.24, -0.98]], feet: [[-0.14, -0.03], [0.1, 0.02]], arms: [-1, 1], legs: [-1, -1], face: 0, mask: 1 };
const FLOAT: DiverPose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.26, -0.72], [0.26, -0.88]], feet: [[-0.27, -0.14], [0.17, 0.02]], legs: [1, 1], face: 0, mask: 0, mood: 'laugh' };

type Find = 'button' | 'red' | 'stuck' | 'shake' | 'chest' | 'lamp' | 'map' | 'fish' | 'cat';
const FINDS: readonly Find[] = ['button', 'red', 'shake', 'stuck', 'chest', 'lamp', 'cat', 'map', 'fish'];
/** Room that a find needs, half its width and height in units of a diver */
const ROOM: Record<Find, Dot> = { button: [0.62, 0.62], red: [0.55, 0.72], stuck: [0.4, 0.5], shake: [0.95, 0.6], chest: [0.98, 0.56], lamp: [0.75, 0.55], map: [0.6, 0.62], fish: [0.8, 0.5], cat: [0.6, 0.62] };

interface Sea {
  look: Look;
  suit: (k: number, kind?: Kind) => Suit;
  taste: (k: number) => Taste;
}

function drawFind(pen: Pen, find: Find, { look, suit, taste }: Sea) {
  const bubbles = (x: number, y: number) => [[0, 0, 0.05], [0.07, -0.13, 0.035], [-0.03, -0.23, 0.055]].forEach(([dx, dy, r]) => {
    pen.ball(withAlpha(look.pale, 0.35), x + dx, y + dy, r, r, 0, 0);
    pen.arc(look.pale, 0.014, x + dx, y + dy, r, 0, TAU);
  });
  const brass = near(look, 44, 0.72);
  if (find === 'button') {
    diver(pen, suit(0), FLOAT, -0.32, [null, (p) => {
      p.at(0.04, -0.1, 1, (b) => {
        b.ball(near(look, 205, 0.5), 0, 0, 0.13, 0.13, 0, 0.02);
        b.arc(pen.look.pale, 0.015, 0, 0, 0.095, 0, TAU);
        for (const [x, y] of [[-0.03, -0.03], [0.03, -0.03], [-0.03, 0.03], [0.03, 0.03]]) b.disc(look.ink, x, y, 0.014);
      });
    }]);
    bubbles(-0.38, -0.35);
  } else if (find === 'red') {
    diver(pen, suit(0), SWIM, 0.35, [null, (p) => bean(p, 0.02, -0.12, 0.13, 0.4, { base: near(look, 4, 0.5), mark: look.pale, kind: 0 })]);
    bubbles(-0.3, -0.42);
  } else if (find === 'stuck') {
    // Only the lower half is still to be seen
    const s = suit(0);
    for (const [k, side] of [[-0.16, 1], [0.18, -1]] as const) {
      const foot: Dot = [k, -0.38 + (side > 0 ? 0 : 0.08)];
      pen.limb(s.low, [[k * 0.35, 0.25], [k * 1.2, -0.05], foot], [0.075, 0.06, 0.045]);
      flipper(pen, s.trim, foot, -Math.PI / 2 - side * 0.35);
    }
    pen.limb(s.low, [[0, 0.24], [0, 0.45]], [0.11, 0.12]);
    for (const [x, t] of [[-0.42, -0.6], [0.4, 0.5]]) pen.arc(look.pale, 0.025, x, -0.3, 0.11, t - 1, t + 0.8);
  } else if (find === 'shake') {
    const reach: DiverPose = { ...FLOAT, hands: [[-0.2, -0.95], [0.36, -0.66]], arms: [1, 1], mask: 1, mood: 'smile' };
    pen.at(-0.42, 0.03, 1, (p) => diver(p, suit(0), reach, 0.2));
    pen.at(0.42, 0.03, 1, (p) => diver(p, suit(1), reach, 0.2), 0, true);
    for (const t of [-0.5, 0, 0.5]) pen.line(look.pale, 0.02, polar(0.13, t - Math.PI / 2, 0, -0.1), polar(0.21, t - Math.PI / 2, 0, -0.1));
  } else if (find === 'chest') {
    const wood = lerpColor(near(look, 24, 0.42), look.ink, 0.1);
    const black = lerpColor(look.ink, look.pale, 0.1);
    pen.at(-0.42, 0.18, 1, (p) => {
      p.box(wood, -0.38, -0.44, 0.76, 0.26, [0.12, 0.12, 0, 0], 0.025);
      p.flat(look.ink, -0.34, -0.22, 0.68, 0.14);
      for (const [x, y, t] of [[-0.22, -0.2, 0.3], [0.02, -0.26, -0.5], [0.22, -0.18, 0.2]]) {
        p.arc(lerpColor(look.ink, look.pale, 0.5), 0.09, x, y, 0.09, t, t + 5);
        p.arc(black, 0.06, x, y, 0.09, t, t + 5);
      }
      p.box(wood, -0.38, -0.1, 0.76, 0.36, 0.03, 0.025);
      for (const x of [-0.3, 0.22]) p.box(brass, x, -0.1, 0.08, 0.36, 0, 0.015);
      p.box(brass, -0.07, -0.13, 0.14, 0.15, 0.03, 0.015);
      p.disc(look.ink, 0, -0.06, 0.025);
    });
    pen.at(0.5, 0.0, 1, (p) => diver(p, suit(0), { ...FLOAT, hands: [[-0.1, -0.72], [0.22, -1.0]], arms: [-1, -1], mask: -1, mood: 'open' }, 0.3));
  } else if (find === 'lamp') {
    pen.poly(withAlpha(lerpColor(brass, look.pale, 0.5), 0.6), [[0.12, -0.28], [0.95, -0.55], [0.95, 0.35]], 0);
    diver(pen, suit(0), { ...SWIM, hands: [[0.08, -1.0], [0.05, -1.04]] }, 1.35, [null, (p) => {
      p.box(brass, -0.03, -0.15, 0.09, 0.18, 0.02, 0.018);
    }]);
    bubbles(0.2, -0.42);
  } else if (find === 'map') {
    diver(pen, suit(0), { ...FLOAT, hands: [[-0.17, -0.62], [0.17, -0.62]], mood: 'open' }, 0.16);
    pen.at(0.02, 0.04, 1, (p) => {
      p.poly(look.pale, [[-0.27, -0.13], [-0.09, -0.17], [0.09, -0.13], [0.27, -0.17], [0.27, 0.13], [0.09, 0.17], [-0.09, 0.13], [-0.27, 0.17]], 0.02);
      p.curve(near(look, 4, 0.48), 0.02, [[-0.2, 0.08], [-0.08, -0.05], [0.05, 0.05], [0.14, -0.04]]);
      p.at(0.18, -0.05, 0.055, (q) => bean(q, 0, 0, 1, 0.5, { base: near(look, 4, 0.48), mark: look.pale, kind: 0 }));
    }, 0.16);
  } else if (find === 'cat') {
    diver(pen, suit(0, 'cat'), FLOAT, 0.4, [(p) => bean(p, -0.02, -0.1, 0.12, -0.6, taste(2)), null]);
    bubbles(0.32, -0.4);
  } else {
    // A fish of wine gum has been here for years
    const gum = near(look, 14, 0.6);
    pen.at(-0.3, 0.02, 1, (p) => {
      p.solid(gum, fishPath(0.44), -0.06, -0.06);
      for (const k of [-0.14, -0.02, 0.1]) p.arc(deep(look, gum, 0.3), 0.022, k, 0, 0.13, -0.9, 0.9);
      p.disc(look.pale, 0.25, -0.06, 0.05);
      p.disc(look.ink, 0.26, -0.06, 0.028);
    });
    pen.at(0.46, 0, 1, (p) => diver(p, suit(0), { ...FLOAT, mask: -1, mood: 'open', hands: [[-0.24, -0.9], [0.24, -0.92]] }, -0.35));
  }
}

/** Fingers from above that are about to take a bean */
function giantHand(pen: Pen, skin: string, cuff: string, trim: string) {
  const { look } = pen;
  const finger = (points: readonly Dot[], w: number) => {
    pen.limb(skin, points, [w * 1.15, w * 1.05, w, w * 0.85], 0.03);
    const [[ax, ay], [bx, by]] = [points[points.length - 2], points[points.length - 1]];
    const t = Math.atan2(by - ay, bx - ax);
    pen.at(bx, by, 1, (p) => p.ball(lerpColor(skin, look.pale, 0.45), 0.01, 0, w * 0.55, w * 0.45, 0, 0.012), t);
  };
  finger([[0.38, -0.5], [0.56, -0.2], [0.55, 0.08], [0.47, 0.24]], 0.12);
  finger([[0.16, -0.45], [0.3, -0.05], [0.3, 0.2], [0.22, 0.38]], 0.13);
  pen.blob(skin, [[-0.42, -1.5], [0.42, -1.5], [0.5, -0.75], [0.42, -0.35], [0, -0.22], [-0.38, -0.42], [-0.5, -0.8]], 0.03);
  finger([[-0.08, -0.42], [0.04, 0], [0.04, 0.25], [-0.05, 0.42]], 0.135);
  finger([[-0.38, -0.7], [-0.52, -0.3], [-0.42, 0.02], [-0.25, 0.22]], 0.14);
  pen.box(cuff, -0.62, -2.6, 1.24, 1.45, 0.08, 0.03);
  pen.box(trim, -0.68, -1.32, 1.36, 0.26, 0.08, 0.03);
}

// scheme-mode: semantic — bg for the wall, foregrounds for beans, suits and lids
export const jellyBeanJarDivers: PatternGenerator = {
  name: 'jelly-bean-jar-divers',
  displayName: 'Jelly Bean Jar Divers',
  description:
    'Tiny divers in copper helmets search through glass jars packed with shining jelly beans: one has found a button, two shake hands in the deep, a treasure chest holds only liquorice, and a hand is on its way.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const beanSize = getParam(options, paramDefs, 'beanSize');
    const squeeze = getParam(options, paramDefs, 'squeeze');
    const divers = getParam(options, paramDefs, 'divers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.24, 38);
    const [slideX, slideY, firstFind, wallRoll, lidRoll, strideRoll] = rolls(forkRand(rand), 6);
    const jarAt = forkPlaces(rand);
    const beanAt = forkPlaces(rand);
    const diverAt = forkPlaces(rand);
    const stride = pick([1, 2, 4, 5], strideRoll);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.025);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.72, 4.1];
    const [offX, offY] = [(slideX - 0.5) * across, 0.05 + (slideY - 0.5) * 0.9];
    const colors = single ? [0.36, 0.52, 0.66, 0.8, 0.92].map((level) => toned(look, look.brights[0], level)) : look.brights;
    const wallHue = colors[Math.floor(wallRoll * colors.length)];
    const wall = night ? toned(look, lerpColor(bg, wallHue, 0.4), 0.15) : lerpColor(bg, wallHue, single ? 0.1 : 0.28);
    const wallMark = night ? toned(look, lerpColor(bg, wallHue, 0.5), 0.23) : lerpColor(bg, wallHue, single ? 0.24 : 0.46);
    const wood = lerpColor(near(look, 26, night ? 0.44 : 0.4), ink, 0.1);
    const candy = single ? colors : [...colors.map((color) => toned(look, color, 0.62)), ...colors.map((color) => toned(look, color, 0.46)), lerpColor(pale, colors[0], 0.1)];
    const tasteOf = (a: number, b: number, c: number): Taste => {
      const base = pick(candy, a);
      const kind = c < 0.42 ? 0 : 1 + Math.floor(((c - 0.42) / 0.58) * 5);
      return { base, mark: distinct(base, [pick(candy, b), pale, ink], 90), kind };
    };

    pen.flat(wall, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    for (let i = Math.floor((-halfX - offX) / 0.34) - 1; i * 0.34 + offX < halfX + 0.3; i++) pen.flat(wallMark, offX + i * 0.34, -halfY - 1, 0.15, halfY * 2 + 2);

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down); row++) {
      const cy = offY + row * down;
      const floor = cy + 1.62;
      const shift = offX + wrap(row, 2) * across * 0.5;
      // Shelf
      pen.box(wood, -halfX - 1, floor - 0.02, halfX * 2 + 2, 0.34, 0);
      pen.flat(light(look, wood, 0.3), -halfX - 1, floor, halfX * 2 + 2, 0.08);
      pen.flat(withAlpha(ink, 0.3), -halfX - 1, floor + 0.34, halfX * 2 + 2, 0.16);
      for (let col = Math.floor((-halfX - shift) / across) - 1; (col - 0.6) * across + shift < halfX; col++) {
        const x = shift + col * across;
        if (Math.abs(x) > halfX + across * 0.6 || cy - 2.6 > halfY || floor < -halfY) continue;
        const own = jarAt(row, col);
        const [openRoll, lidTint, handX, skinRoll, cuffTint, labelRoll] = rolls(own, 6);
        const open = wrap(col + row * 2 + Math.floor(lidRoll * 3), 3) === 0;
        const [w, top, bottom] = [1.2, -1.36, 1.6];
        const jar = (c: Ctx) => {
          c.moveTo(-0.86, top - 0.3);
          c.lineTo(-0.86, top - 0.12);
          c.bezierCurveTo(-0.9, top + 0.1, -w, top + 0.06, -w, top + 0.5);
          c.lineTo(-w, bottom - 0.3);
          c.quadraticCurveTo(-w, bottom, -w + 0.3, bottom);
          c.lineTo(w - 0.3, bottom);
          c.quadraticCurveTo(w, bottom, w, bottom - 0.3);
          c.lineTo(w, top + 0.5);
          c.bezierCurveTo(w, top + 0.06, 0.9, top + 0.1, 0.86, top - 0.12);
          c.lineTo(0.86, top - 0.3);
          c.closePath();
        };
        pen.at(x, cy, 1, (p) => {
          p.disc(withAlpha(ink, 0.3), 0.1, bottom + 0.06, 1.3, 0.09);
          const hue = colors[wrap(col * 2 + row + Math.floor(wallRoll * 5) + 1, colors.length)];
          const syrup = night ? toned(look, lerpColor(bg, hue, 0.5), 0.2) : toned(look, lerpColor(pale, hue, 0.42), 0.8);
          p.form(lerpColor(wall, pale, 0.5), jar, 0.05);
          // Where the divers are: two or three to a jar, on places of their own
          const spots = [[-0.5, -0.62], [0.5, 0.18], [-0.46, 0.95]].map(([sx, sy], k) => {
            const roll = rolls(diverAt(row, col, k), 3);
            const find = FINDS[wrap((col * 3 + row * 7 + k) * stride + Math.floor(firstFind * FINDS.length), FINDS.length)];
            const [rx, ry] = ROOM[find];
            const size = 0.74;
            const reach = w - rx * size - 0.06;
            return { find, rx: rx * size, ry: ry * size, size, x: Math.max(-reach, Math.min(reach, sx + (roll[0] - 0.5) * 0.3)), y: sy + (roll[1] - 0.5) * 0.14, there: k === 1 || roll[2] < divers, mirror: roll[2] * 7 % 1 < 0.5, k };
          }).filter((spot) => spot.there);
          const level = top + (open ? 0.5 : 0.1);
          p.clip(jar, () => {
            p.flat(syrup, -w, level + 0.12, w * 2, 4);
            const r = 0.185 * beanSize;
            const [sx, sy] = [r * mix(2.05, 1.55, squeeze), r * mix(1.62, 1.22, squeeze)];
            for (const layer of [0, 1]) {
              const n = Math.ceil(w / sx) + 1;
              for (let j = Math.floor(level / sy); j * sy < bottom + r; j++) for (let i = -n; i <= n; i++) {
                const [a, b, c, dx, dy, t] = rolls(beanAt(row, col, layer, i, j), 6);
                const bx = (i + (wrap(j, 2) + layer) / 2) * sx + (dx - 0.5) * r * 0.5;
                const by = (j + layer * 0.5) * sy + (dy - 0.5) * r * 0.45;
                if (by < level + 0.16 + Math.sin(bx * 2.6 + col) * 0.07 || Math.abs(bx) > w + r) continue;
                const turn = t * TAU;
                const free = spots.every((s) => {
                  const d = Math.hypot((bx - s.x) / (s.rx + r * (layer ? 0.55 : 0.1)), (by - s.y) / (s.ry + r * (layer ? 0.55 : 0.1)));
                  return d > (s.find === 'stuck' && by > s.y ? 0.3 : 1);
                });
                if (!free) continue;
                bean(p, bx, by, r * mix(0.96, 1.1, squeeze), turn, tasteOf(a, b, c), layer ? undefined : syrup);
              }
            }
            for (const s of spots) {
              p.at(s.x, s.y, s.size, (q) => {
                const own2 = diverAt(row, col, s.k, 1);
                const wears = [0, 1].map(() => wearOf(look, own2, syrup, colors.map((color) => toned(look, color, night ? 0.62 : 0.42))));
                const metal = rolls(own2, 2);
                drawFind(q, s.find, {
                  look,
                  taste: (k) => tasteOf(metal[0], metal[1], k / 5),
                  suit: (k, kind) => ({
                    ...wears[k],
                    cloth: 0,
                    hat: 'none',
                    beast: kind ? beastOf(look, kind) : undefined,
                    low: wears[k].top,
                    trim: distinct(wears[k].top, [near(look, 48, 0.8), near(look, 4, 0.55), pale], 100),
                    brass: near(look, metal[k] < 0.5 ? 36 : 46, 0.68),
                    glass: lerpColor(near(look, 200, 0.72), pale, 0.35),
                    hose: near(look, 44, 0.6),
                  }),
                });
              }, 0, s.mirror);
            }
            // A few beans lie in front of the one that is stuck
            for (const s of spots) if (s.find === 'stuck') for (const k of [-1.1, 0, 1.1]) bean(p, s.x + k * r * 1.5, s.y + 0.32 + Math.abs(k) * 0.03, r * 1.05, k + 0.4, tasteOf(wrap(k * 0.37 + openRoll, 1), handX, labelRoll));
          });
          // Glass: light along the sides
          p.clip(jar, () => {
            p.stroke(withAlpha(pale, 0.34), 0.13, jar);
            p.line(withAlpha(pale, 0.62), 0.07, [-1.02, -0.72], [-1.02, 0.75]);
            p.line(withAlpha(pale, 0.62), 0.07, [-1.02, 0.95], [-1.02, 1.08]);
            p.line(withAlpha(pale, 0.4), 0.045, [1.04, -0.6], [1.04, 1.1]);
          });
          p.stroke(lerpColor(ink, wall, 0.15), 0.035, jar);
          const lid = colors[Math.floor(lidTint * colors.length)];
          const drawLid = (q: Pen) => {
            const cloth = toned(look, lid, 0.48);
            q.solid(cloth, (c) => c.roundRect(-1, -0.2, 2, 0.4, 0.1), -0.12, -0.08);
            if (q.pixel > 40) for (let k = -9; k <= 9; k++) q.line(deep(look, cloth, 0.35), 0.02, [k * 0.1, -0.1], [k * 0.1, 0.17]);
            q.ball(near(look, 44, 0.7), 0, -0.3, 0.17, 0.14);
          };
          if (!open) p.at(0, top - 0.34, 1, drawLid);
          else {
            p.stroke(lerpColor(ink, wall, 0.15), 0.1, (c) => c.ellipse(0, top - 0.32, 0.88, 0.06, 0, 0, TAU));
            p.stroke(lerpColor(pale, wall, 0.2), 0.05, (c) => c.ellipse(0, top - 0.32, 0.88, 0.06, 0, 0, TAU));
            const cuff = toned(look, colors[Math.floor(cuffTint * colors.length)], 0.46);
            p.clip((c) => c.rect(-1.3, -2.5, 2.6, 3), () => p.at((handX - 0.5) * 0.3, top - 0.12, 0.72, (q) => giantHand(q, pick(look.skins, skinRoll), cuff, distinct(cuff, [pale, ink])), 0, skinRoll < 0.5, 0.03));
          }
        });
        // Between the jars: a scoop's worth of beans on the shelf
        for (const k of [0, 1, 2]) {
          const [a, b, c, t] = rolls(beanAt(row, col, 9, k), 4);
          bean(pen, x + across / 2 + (k - 1) * 0.17, floor - 0.08 - (k === 1 ? 0.12 : 0), 0.13, k === 1 ? 0.3 : (t - 0.5) * 0.4, tasteOf(a, b, c));
        }
      }
    }
    ctx.restore();
  },
};
