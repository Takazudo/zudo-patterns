import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tunnelWidth', label: 'Tunnel Width', min: 0.85, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crocodiles', label: 'Crocodiles', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lidViews', label: 'Views through Lids', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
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
  /** Darker tones that were mixed already: every rim needs one */
  mixed: Map<string, string>;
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
    mixed: new Map(),
  };
}

function deep({ ink, mixed }: Look, color: string, by = 0.3): string {
  const key = `${color}${by}`;
  const known = mixed.get(key);
  if (known) return known;
  const tone = lerpColor(color, ink, by);
  mixed.set(key, tone);
  return tone;
}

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
  legs: 'trousers' | 'shorts' | 'skirt' | 'gown' | 'bare';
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
  if (wear.legs === 'gown') {
    // Down to the ankles
    const [x0, x1] = [Math.min(feet[0][0], feet[1][0]) - 0.09, Math.max(feet[0][0], feet[1][0]) + 0.09];
    const hem = Math.max(feet[0][1], feet[1][1]) - 0.01;
    const gown = (c: Ctx) => {
      c.moveTo(...at(0.72, -0.062 * build));
      c.bezierCurveTo(hip[0] - 0.13 * build, hip[1] + 0.06, x0 + 0.04, hem - 0.2, x0, hem);
      c.quadraticCurveTo((x0 + x1) / 2, hem + 0.05, x1, hem);
      c.bezierCurveTo(x1 - 0.04, hem - 0.2, hip[0] + 0.13 * build, hip[1] + 0.06, ...at(0.72, 0.062 * build));
      c.closePath();
    };
    pen.form(low, gown);
    if (pixel > 60) pen.clip(gown, () => {
      for (const y of [0.05, 0.11]) pen.stroke(trim, 0.022, (c) => {
        c.moveTo(x0 - 0.02, hem - y);
        c.quadraticCurveTo((x0 + x1) / 2, hem + 0.05 - y, x1 + 0.02, hem - y);
      });
    });
  }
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

type Stance = 'stand' | 'wave' | 'point' | 'walk' | 'run' | 'sit' | 'show' | 'climb' | 'kneel' | 'cheer' | 'bow' | 'think' | 'carry' | 'hold';

const STANCES: Record<Stance, Pose> = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.46], [0.22, -1.02]], feet: [[-0.08, 0], [0.08, 0]], face: 0, mood: 'laugh' },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -1.03], [0.2, -1.05]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.3, -0.92]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  walk: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.17, -0.52], [-0.15, -0.5]], feet: [[-0.17, -0.03], [0.15, 0]] },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  sit: { hip: [0, -0.24], neck: [-0.01, -0.56], hands: [[0.19, -0.33], [0.21, -0.36]], feet: [[0.22, -0.01], [0.25, 0]] },
  show: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.24, -0.66], [0.27, -0.7]], feet: [[-0.07, 0], [0.09, 0]], arms: [-1, -1] },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.16, -1.02], [0.17, -0.8]], feet: [[0.12, -0.2], [0.1, 0]], arms: [-1, -1] },
  kneel: { hip: [-0.02, -0.24], neck: [0.08, -0.55], hands: [[0.28, -0.32], [0.31, -0.28]], feet: [[-0.2, -0.02], [0.1, 0]] },
  bow: { hip: [-0.06, -0.45], neck: [0.2, -0.64], hands: [[0.32, -0.36], [0.36, -0.4]], feet: [[-0.09, 0], [0.05, 0]] },
  think: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.1, -0.56], [0.1, -0.79]], feet: [[-0.07, 0], [0.07, 0]], arms: [-1, 1], mood: 'puff' },
  carry: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.17, -1.04], [0.17, -1.04]], feet: [[-0.08, 0], [0.08, 0]], face: 0 },
  hold: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.58], [0.1, -0.58]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
};

// ── Animals. A head has a radius of one. ─────────

type Kind = 'cat' | 'dog' | 'bear' | 'mouse' | 'rabbit' | 'fox' | 'frog' | 'duck' | 'beaver' | 'otter' | 'lion' | 'pig' | 'sheep' | 'owl' | 'crocodile' | 'hedgehog' | 'mole' | 'goat' | 'elephant' | 'tiger' | 'monkey' | 'horse' | 'zebra' | 'cow' | 'walrus' | 'penguin';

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

function beastTail(pen: Pen, { kind, fur, mark, belly }: Beast, [x, y]: Dot, way: number) {
  const limb = (color: string, points: readonly Dot[], widths: readonly number[]) => pen.limb(color, points.map(([px, py]) => [x - px * way, y + py]), widths);
  if (kind === 'cat' || kind === 'otter' || kind === 'tiger' || kind === 'monkey') limb(fur, [[0, 0], [0.17, 0.05], [0.25, -0.1], [0.2, -0.25]], [0.03, 0.03, 0.028, 0.022]);
  else if (kind === 'fox') {
    limb(fur, [[0, 0], [0.16, 0.08], [0.28, -0.04], [0.3, -0.2]], [0.03, 0.06, 0.075, 0.02]);
    limb(belly, [[0.29, -0.13], [0.3, -0.2]], [0.045, 0.015]);
  } else if (kind === 'mouse' || kind === 'pig') limb(kind === 'pig' ? fur : belly, [[0, 0], [0.16, 0.1], [0.27, 0.0], [0.36, 0.06]], [0.012, 0.011, 0.009, 0.006]);
  else if (kind === 'lion' || kind === 'dog') {
    limb(fur, [[0, 0], [0.15, 0.02], [0.24, -0.12]], [0.022, 0.018, 0.016]);
    if (kind === 'lion') limb(mark, [[0.24, -0.1], [0.27, -0.2]], [0.04, 0.012]);
  } else if (kind === 'beaver') {
    limb(mark, [[0, 0.02], [0.14, 0.16], [0.24, 0.3]], [0.03, 0.075, 0.05]);
  } else if (kind === 'horse' || kind === 'zebra') limb(mark, [[0, 0], [0.14, 0.04], [0.18, 0.26]], [0.025, 0.05, 0.015]);
  else if (kind === 'elephant' || kind === 'cow') limb(fur, [[0, 0], [0.13, 0.05], [0.16, 0.22]], [0.014, 0.012, 0.02]);
  else if (kind === 'crocodile') limb(fur, [[0, 0], [0.12, 0.2], [0.26, 0.36], [0.42, 0.38]], [0.07, 0.055, 0.035, 0.008]);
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
  if (kind === 'elephant') both((s) => {
    pen.blob(fur, [[s * 0.6, -0.8], [s * 1.5, -1.05], [s * 2.05, -0.35], [s * 1.7, 0.6], [s * 1.1, 0.85], [s * 0.7, 0.3]]);
    pen.blob(inner, [[s * 0.8, -0.55], [s * 1.42, -0.75], [s * 1.75, -0.25], [s * 1.5, 0.35], [s * 1.1, 0.5]], 0);
  });
  else if (kind === 'tiger' || kind === 'monkey') both((s) => {
    const [x, y, r] = kind === 'tiger' ? [0.72, -0.78, 0.36] : [1.02, -0.05, 0.36];
    pen.ball(fur, s * x, y, r);
    pen.disc(kind === 'tiger' ? inner : belly, s * x, y, r * 0.58);
  });
  else if (kind === 'horse' || kind === 'zebra') both((s) => pen.at(s * 0.42, -0.7, 1, (p) => {
    p.form(fur, leafPath(0.95, 0.42));
    p.form(inner, leafPath(0.7, 0.22), 0);
  }, -Math.PI / 2 + s * 0.28));
  else if (kind === 'cow') both((s) => {
    pen.limb(lerpColor(look.pale, fur, 0.15), [[s * 0.45, -0.75], [s * 0.95, -1.0], [s * 0.95, -1.5]], [0.17, 0.14, 0.04]);
    pen.blob(fur, [[s * 0.7, -0.45], [s * 1.2, -0.62], [s * 1.55, -0.3], [s * 1.15, -0.08]]);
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
  else if (kind === 'horse' || kind === 'zebra' || kind === 'cow') {
    const wide = kind === 'cow' ? 0.86 : 0.74;
    const skull = (c: Ctx) => traceSmooth(c, [[0, -0.98], [wide * 0.86, -0.7], [wide, -0.1], [0.58, 0.62], [0.5, 1.0], [0, 1.16], [-0.5, 1.0], [-0.58, 0.62], [-wide, -0.1], [-wide * 0.86, -0.7]]);
    pen.form(fur, skull);
    pen.clip(skull, () => {
      if (kind === 'zebra') both((s) => {
        for (const [k, y] of [-0.75, -0.42, 0.2, 0.46].entries()) pen.limb(mark, [[s * 1, y - 0.1], [s * (k > 1 ? 0.3 : 0.22), y + 0.12]], [0.1, 0.02], 0);
      });
      if (kind === 'cow') pen.blob(mark, [[0.1, -1], [0.9, -0.9], [0.95, 0.1], [0.4, 0.3], [0.1, -0.2]], 0);
      if (kind === 'horse') pen.limb(belly, [[g * 0.5, -0.5], [g, 0.6]], [0.1, 0.14], 0);
    });
    if (kind !== 'cow') pen.blob(mark, [[-0.3, -0.95], [0, -1.3], [0.3, -0.98], [0.16, -0.5], [0, -0.3], [-0.18, -0.52]]);
  }
  else pen.ball(fur, 0, 0, 0.98, 0.95);

  if (kind === 'dog') {
    pen.disc(mark, g + 0.36, -0.14, 0.32, 0.38);
    both((s) => pen.limb(mark, [[s * 0.66, -0.72], [s * 1.08, -0.35], [s * 1.02, 0.4]], [0.2, 0.3, 0.2]));
  }
  if (kind === 'tiger') {
    for (const x of [-0.26, 0, 0.26]) pen.limb(mark, [[x + g * 0.5, -0.92], [x * 0.7 + g * 0.5, -0.5]], [0.08, 0.02], 0);
    both((s) => {
      for (const y of [-0.02, 0.3]) pen.limb(mark, [[s * 0.94, y], [s * 0.62, y + 0.06]], [0.08, 0.02], 0);
    });
  }
  if (kind === 'monkey') {
    both((s) => pen.disc(belly, s * 0.32 + g, -0.14, 0.4, 0.42));
    pen.disc(belly, g, 0.36, 0.66, 0.46);
  }
  if (kind === 'penguin') {
    both((s) => pen.disc(belly, s * 0.34 + g, -0.06, 0.42, 0.46));
    pen.disc(belly, g, 0.42, 0.5, 0.42);
  }
  if (kind === 'cat') for (const x of [-0.24, 0, 0.24]) pen.line(mark, 0.12, [x + g * 0.5, -0.86], [x * 0.8 + g * 0.5, -0.58]);
  if (kind === 'fox') both((s) => pen.blob(belly, [[s * 0.92, 0.12], [s * 0.4 + g, 0.3], [g * 0.5, 0.86], [s * 0.62, 0.72]], 0));
  if (kind === 'sheep') for (const [x, y, r] of [[-0.5, -0.78, 0.36], [0.5, -0.78, 0.36], [0, -1, 0.42], [0, -0.7, 0.4]]) pen.ball(mark, x, y, r, r, 0, r > 0.41 ? undefined : 0);
  if (kind === 'owl') both((s) => pen.ball(belly, s * 0.42 + g, -0.05, 0.44, 0.46, 0, 0.05));

  // Muzzle, nose, mouth
  const my = 0.42;
  if (kind === 'dog' || kind === 'bear' || kind === 'lion' || kind === 'otter' || kind === 'beaver' || kind === 'tiger') {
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
  } else if (kind === 'elephant') {
    both((s) => pen.limb(look.pale, [[g + s * 0.36, 0.5], [g + s * 0.56, 0.98]], [0.11, 0.05]));
    pen.limb(fur, [[g, 0.12], [g * 1.4, 0.8], [g * 1.6 + 0.08, 1.4], [g * 1.6 + 0.46, 1.62]], [0.34, 0.27, 0.2, 0.15]);
    for (const y of [0.55, 0.82, 1.09]) pen.line(deep(look, fur, 0.3), 0.055, [g * 1.35 - 0.15, y], [g * 1.35 + 0.17, y + 0.02]);
  } else if (kind === 'horse' || kind === 'zebra' || kind === 'cow') {
    pen.disc(kind === 'cow' ? lerpColor(warm, look.pale, 0.35) : kind === 'zebra' ? mark : deep(look, fur, 0.3), g * 0.5, 0.78, 0.54, 0.36);
    both((s) => pen.disc(kind === 'zebra' ? look.pale : dark, g * 0.5 + s * 0.22, 0.7, 0.07, 0.09));
  } else if (kind === 'walrus') {
    both((s) => pen.limb(look.pale, [[g + s * 0.3, 0.55], [g + s * 0.34, 1.5]], [0.13, 0.05]));
    both((s) => {
      pen.ball(belly, g + s * 0.3, 0.42, 0.4, 0.33);
      for (const [x, y] of [[0.2, 0.36], [0.42, 0.34], [0.32, 0.5]]) pen.disc(nose, g + s * x, y, 0.04);
    });
    pen.disc(nose, g, 0.2, 0.17, 0.12);
  } else if (kind === 'monkey') {
    both((s) => pen.disc(dark, g + s * 0.08, 0.22, 0.045, 0.04));
  } else if (kind === 'penguin') pen.poly(warm, [[g * 1.4 - 0.2, 0.16], [g * 1.4 + 0.2, 0.16], [g * 1.6, 0.5]], 0.07);
  else if (kind === 'crocodile') {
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
  if (kind !== 'duck' && kind !== 'owl' && kind !== 'crocodile' && kind !== 'elephant' && kind !== 'walrus' && kind !== 'penguin') {
    const tone = kind === 'dog' || kind === 'bear' || kind === 'lion' || kind === 'otter' || kind === 'beaver' || kind === 'tiger' || kind === 'monkey' ? nose : kind === 'zebra' ? look.pale : dark;
    const y = kind === 'pig' ? 0.52 : kind === 'horse' || kind === 'zebra' || kind === 'cow' ? 0.76 :  kind === 'frog' ? 0.02 : kind === 'goat' || kind === 'sheep' ? 0.5 : kind === 'mole' ? 0.5 : kind === 'hedgehog' ? 0.44 : my - 0.06;
    if (mood === 'open') pen.disc(tone, g, y + 0.2, 0.13, 0.15);
    else if (kind === 'frog') pen.arc(tone, 0.08, g, y - 0.1, 0.66, 0.15 * Math.PI, 0.85 * Math.PI);
    else if (kind === 'pig' || kind === 'horse' || kind === 'zebra' || kind === 'cow' || kind === 'monkey' || kind === 'goat' || kind === 'sheep' || kind === 'mole' || kind === 'hedgehog') pen.arc(tone, 0.07, g, y, 0.24, 0.15 * Math.PI, 0.85 * Math.PI);
    else both((s) => pen.arc(tone, 0.065, g + s * 0.14, y, 0.15, 0.05 * Math.PI, (s < 0 ? 0.95 : 0.9) * Math.PI));
  }
  if ((kind === 'cat' || kind === 'mouse' || kind === 'otter') && pen.pixel > 9) both((s) => {
    for (const k of [-0.08, 0.1]) pen.line(dark, 0.035, [g + s * 0.55, my - 0.05 + k * 0.6], [g + s * 1.15, my - 0.1 + k * 2]);
  });
  // Eyes
  const [ex, ey] = kind === 'frog' ? [0.56, -0.6] : kind === 'crocodile' ? [0.5, -0.8] : kind === 'owl' ? [0.42, -0.05] : kind === 'goat' || kind === 'sheep' ? [0.34, -0.14] : kind === 'mole' ? [0.44, -0.12] : kind === 'horse' || kind === 'zebra' ? [0.46, -0.16] : kind === 'monkey' || kind === 'penguin' ? [0.32, -0.12] : [0.42, -0.12];
  both((s) => {
    const x = s * ex + g * (kind === 'frog' || kind === 'crocodile' ? 0.5 : 1);
    const tone = kind === 'owl' || kind === 'monkey' || kind === 'penguin' ? nose : kind === 'cow' && s > 0 ? distinct(mark, [look.pale, look.ink], 90) : kind === 'dog' && s > 0 ? distinct(mark, [look.ink, look.pale], 90) : dark;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(tone, 0.09, x, ey + (mood === 'sleep' ? -0.06 : 0.07), 0.16, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(tone, x, ey, kind === 'owl' ? 0.17 : 0.115, kind === 'owl' ? 0.19 : 0.15);
  });
}

// ── Small things, about one unit large ─────────

const starPath = (points: number, outer: number, inner: number, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) c.lineTo(...polar(i % 2 ? inner : outer, turn + (i / points) * Math.PI));
  c.closePath();
};

/** Points to the right, starts at the origin */
const leafPath = (long: number, wide: number) => (c: Ctx) => {
  c.moveTo(0, 0);
  c.quadraticCurveTo(long * 0.4, -wide, long, 0);
  c.quadraticCurveTo(long * 0.4, wide, 0, 0);
};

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
    elephant: lerpColor(ink, pale, 0.56),
    tiger: lerpColor(near(look, 14, 0.62), near(look, 42, 0.76), 0.5),
    monkey: lerpColor(brown, near(look, 20, 0.5), 0.3),
    horse: lerpColor(near(look, 22, 0.5), brown, 0.35),
    zebra: lerpColor(pale, ink, 0.03),
    cow: lerpColor(pale, ink, 0.05),
    walrus: lerpColor(near(look, 16, 0.5), lerpColor(ink, pale, 0.5), 0.5),
    penguin: lerpColor(ink, pale, 0.16),
  };
  const mark: Partial<Record<Kind, string>> = { lion: near(look, 18, 0.42), sheep: lerpColor(pale, ink, 0.06), hedgehog: lerpColor(brown, ink, 0.25), dog: brown, tiger: ink, zebra: lerpColor(ink, pale, 0.04), cow: lerpColor(ink, pale, 0.14), horse: lerpColor(brown, ink, 0.5) };
  return {
    kind,
    fur: fur[kind],
    mark: mark[kind] ?? deep(look, fur[kind], 0.34),
    belly: lerpColor(fur[kind], pale, 0.66),
    warm: kind === 'duck' || kind === 'penguin' ? near(look, 32, 0.66) : near(look, 356, 0.66),
  };
}

/** An animal as a person: same body, own head and tail */
function dressed(look: Look, rand: Rand, behind: string, kind: Kind, colors?: readonly string[]): Wear {
  const beast = beastOf(look, kind);
  const wear = wearOf(look, rand, behind, colors);
  const top = distinct(beast.fur, [wear.top, wear.trim, ...look.brights, look.pale, look.ink], 85);
  const low = [wear.low, wear.hatColor, ...look.brights, look.ink].filter((color) => distinct(beast.fur, [color, look.pale], 75) === color);
  return { ...wear, beast, skin: beast.fur, top, low: distinct(top, [...low, look.ink, look.pale], 85), hat: 'none', hatColor: wear.top };
}

/** The plane around the middle of the picture, in drawing units. The caller ends it with `ctx.restore()`. */
function stageOf(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number, rim: number) {
  const { width, height } = options;
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { unit, pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

/** A person or, with the given chance, one of the animals. Draws one number from `rand`. */
function castOf(look: Look, rand: Rand, behind: string, colors: readonly string[], chance: number, kinds: readonly Kind[]): Wear {
  const own = forkRand(rand);
  const [animal, which] = [own(), own()];
  return animal < chance ? dressed(look, own, behind, pick(kinds, which), colors) : wearOf(look, own, behind, colors);
}
function face(pen: Pen, tone: string, x: number, y: number, r: number, mood: Mood, turn = 0) {
  pen.at(x, y, r, (p) => {
    const eye = distinct(tone, [p.look.ink, p.look.pale], 100);
    p.ball(tone, 0, 0, 1);
    p.disc(light(p.look, tone, 0.45), -0.36, -0.44, 0.28, 0.2);
    for (const s of [-1, 1]) {
      if (mood === 'sleep') p.arc(eye, 0.12, s * 0.36, -0.02, 0.18, 0.2, Math.PI - 0.2);
      else if (mood === 'laugh') p.arc(eye, 0.12, s * 0.36, 0.06, 0.18, Math.PI + 0.2, TAU - 0.2);
      else p.disc(eye, s * 0.36, 0, 0.12, 0.17);
    }
    if (mood === 'open') p.disc(eye, 0, 0.45, 0.2, 0.25);
    else p.arc(eye, 0.12, 0, 0.24, 0.24, 0.35, Math.PI - 0.35);
  }, turn);
}

/** At least five tones around one brightness, however poor the palette is */
function paintsOf(look: Look, level: number): string[] {
  const tones = [...new Set(look.brights.map((color) => toned(look, color, level)))];
  if (look.single || tones.length < 3) return [0, 0.16, -0.14, 0.28, -0.22].map((more) => toned(look, look.brights[0], Math.max(0.12, Math.min(0.92, level + more))));
  return tones.length < 5 ? [...tones, ...tones.slice(0, 5 - tones.length).map((color) => toned(look, color, Math.min(0.9, level + 0.2)))] : tones;
}

/** An endless maze without dead areas: every block of cells is a perfect maze, with one door to the block on the right and one to the block below. */
function mazeOf(rand: Rand, size: number) {
  const streamAt = forkPlaces(rand);
  const blocks = new Map<string, { right: boolean[]; down: boolean[] }>();
  const blockAt = (bx: number, by: number) => {
    const key = `${bx},${by}`;
    const known = blocks.get(key);
    if (known) return known;
    const own = streamAt(bx, by);
    const [right, down] = [Array<boolean>(size * size).fill(false), Array<boolean>(size * size).fill(false)];
    const path = [Math.floor(own() * size * size)];
    const seen = new Set(path);
    while (path.length > 0) {
      const here = path[path.length - 1];
      const [x, y] = [here % size, Math.floor(here / size)];
      const next = [x > 0 ? here - 1 : -1, x < size - 1 ? here + 1 : -1, y > 0 ? here - size : -1, y < size - 1 ? here + size : -1].filter((cell) => cell >= 0 && !seen.has(cell));
      if (next.length === 0) {
        path.pop();
        continue;
      }
      const to = pick(next, own());
      if (Math.abs(to - here) === 1) right[Math.min(here, to)] = true;
      else down[Math.min(here, to)] = true;
      seen.add(to);
      path.push(to);
    }
    right[Math.floor(own() * size) * size + size - 1] = true;
    down[(size - 1) * size + Math.floor(own() * size)] = true;
    const block = { right, down };
    blocks.set(key, block);
    return block;
  };
  const cell = (x: number, y: number) => wrap(y, size) * size + wrap(x, size);
  return {
    /** Whether the way from a cell to the one on its right is free */
    right: (x: number, y: number) => blockAt(Math.floor(x / size), Math.floor(y / size)).right[cell(x, y)],
    /** Whether the way from a cell to the one below is free */
    down: (x: number, y: number) => blockAt(Math.floor(x / size), Math.floor(y / size)).down[cell(x, y)],
  };
}

const WIDE = 1.85;
const TALL = 1.62;
/** Rows of tunnels between two streets */
const FLOORS = 3;
const STREET = 1.25;
/** Crocodiles until the same story comes again */
const ROUND = 10;

interface Town {
  look: Look;
  dark: string;
  white: string;
  wood: string;
  steel: string;
  gold: string;
  water: string;
}

function rat(pen: Pen, { dark, white }: Town, tone: string, warm: string) {
  pen.curve(warm, 0.03, [[-0.2, -0.06], [-0.36, -0.02], [-0.42, -0.14], [-0.52, -0.12]]);
  pen.blob(tone, [[-0.24, -0.02], [-0.22, -0.2], [0, -0.27], [0.2, -0.2], [0.36, -0.08], [0.24, 0]]);
  pen.ball(warm, 0.1, -0.26, 0.075);
  const eye = distinct(tone, [dark, white], 90);
  pen.disc(eye, 0.21, -0.15, 0.022, 0.028);
  pen.disc(warm, 0.35, -0.09, 0.03);
}

function ring(pen: Pen, gold: string, gem: string, r: number) {
  const { look } = pen;
  pen.stroke(deep(look, gold, 0.6), r * 0.62, (c) => c.arc(0, 0, r, 0, TAU));
  pen.stroke(gold, r * 0.4, (c) => c.arc(0, 0, r, 0, TAU));
  pen.poly(gem, [[-r * 0.6, -r * 1.35], [0, -r * 0.8], [r * 0.6, -r * 1.35], [r * 0.3, -r * 1.8], [-r * 0.3, -r * 1.8]], 0.014);
}

/** A sign with an arrow and a picture, no words */
function sign(pen: Pen, { dark, white, wood }: Town, tone: string, picture: number) {
  pen.limb(wood, [[0, 0], [0, -0.75]], [0.028, 0.028]);
  pen.poly(tone, [[-0.27, -0.86], [0.2, -0.86], [0.36, -0.71], [0.2, -0.56], [-0.27, -0.56]]);
  const mark = distinct(tone, [white, dark], 90);
  if (picture === 0) for (const x of [-0.12, 0.02, 0.16]) pen.poly(mark, [[x - 0.05, -0.8], [x + 0.04, -0.71], [x - 0.05, -0.62]], 0);
  else if (picture === 1) { // A loaf
    pen.ball(mark, 0, -0.71, 0.17, 0.09, 0, 0);
    for (const x of [-0.07, 0.03]) pen.line(tone, 0.025, [x, -0.75], [x + 0.03, -0.67]);
  } else for (const y of [-0.77, -0.67]) pen.curve(mark, 0.035, [[-0.18, y], [-0.09, y - 0.035], [0, y], [0.09, y - 0.035], [0.18, y]]);
}

export const sewerCrocodileMaze: PatternGenerator = {
  name: 'sewer-crocodile-maze',
  displayName: 'Sewer Crocodile Maze',
  description:
    'Under the town the crocodiles have built a better one, with signs, benches and a baker. One is afraid of rats, one gives lost rings back, and a boy who looks through a lid in the street is waved at.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tunnelWidth = getParam(options, paramDefs, 'tunnelWidth');
    const crocodiles = getParam(options, paramDefs, 'crocodiles');
    const lidViews = getParam(options, paramDefs, 'lidViews');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const { pen, halfX, halfY } = stageOf(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.178, 38, 0.02);
    const [slideX, slideY, firstTone] = rolls(forkRand(rand), 3);
    const maze = mazeOf(rand, 4);
    const placeAt = forkPlaces(rand);
    const thingAt = forkPlaces(rand);

    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.45);
    const dark = lerpColor(ink, near(look, 200, 0.2), 0.2);
    const brick = single ? toned(look, look.brights[0], 0.34) : lerpColor(near(look, 14, night ? 0.32 : 0.44), dark, night ? 0.3 : 0.12);
    const mortar = lerpColor(brick, ink, 0.3);
    const rim = lerpColor(brick, pale, 0.34);
    const air = single ? toned(look, look.brights[0], night ? 0.68 : 0.9) : night ? lerpColor(near(look, 48, 0.74), dark, 0.32) : lerpColor(pale, near(look, 48, 0.86), 0.42);
    const back = lerpColor(air, brick, 0.15);
    const water = single ? toned(look, look.brights[0], 0.56) : toned(look, near(look, 158, 0.5), night ? 0.46 : 0.54);
    const town: Town = { look, dark, white, wood: near(look, 28, 0.44), steel: lerpColor(ink, pale, 0.6), gold: near(look, 44, 0.7), water };
    const greens = single ? [toned(look, look.brights[0], 0.44), toned(look, look.brights[0], 0.3)] : [toned(look, near(look, 120, 0.4), 0.44), lerpColor(toned(look, near(look, 95, 0.5), 0.5), near(look, 60, 0.5), 0.25), toned(look, near(look, 150, 0.4), 0.38)];
    const cloths = [...paintsOf(look, 0.5), ...paintsOf(look, 0.7), white].map((tone) => distinct(air, [distinct(greens[0], [tone, near(look, 8, 0.5), white], 80), tone], 40));
    const sky = single ? toned(look, look.brights[0], night ? 0.22 : 0.8) : night ? lerpColor(ink, near(look, 225, 0.34), 0.5) : lerpColor(pale, near(look, 205, 0.76), 0.5);
    const paint = (i: number, not: string) => distinct(not, [cloths[wrap(i, cloths.length)], ...cloths, white, dark], 85);

    const period = FLOORS * TALL + STREET;
    const offX = (slideX - 0.5) * WIDE * 6;
    const offY = (slideY - 0.5) * period;
    const [col0, col1] = [Math.floor((-halfX - offX) / WIDE) - 1, Math.ceil((halfX - offX) / WIDE) + 1];
    const cellX = (col: number) => offX + (col + 0.5) * WIDE;
    const [town0, town1] = [Math.floor((-halfY - offY) / period) - 1, Math.ceil((halfY - offY) / period)];

    // Brickwork, few and bold
    pen.flat(brick, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    for (let j = Math.floor((-halfY - offY) / 0.27) - 1; j * 0.27 + offY < halfY + 0.3; j++) for (let i = Math.floor((-halfX - offX) / 0.56) - 1; i * 0.56 + offX < halfX + 0.6; i++) {
      const [a] = rolls(thingAt(i, j, 9), 1);
      if (a < 0.42) pen.box(a < 0.2 ? mortar : lerpColor(brick, pale, 0.1), offX + (i + (wrap(j, 2) ? 0.5 : 0)) * 0.56, offY + j * 0.27, 0.48, 0.2, 0.03, 0);
    }

    const high = 1.12 * tunnelWidth;
    const shaft = 0.66 * tunnelWidth;
    interface Cell { col: number; row: number; x: number; y: number }
    const cells: Cell[] = [];
    for (let block = town0; block <= town1; block++) for (let level = 0; level < FLOORS; level++) for (let col = col0; col <= col1; col++) {
      const y = offY + block * period + STREET + (level + 0.5) * TALL;
      if (y + TALL < -halfY || y - TALL > halfY) continue;
      cells.push({ col, row: block * FLOORS + level, x: cellX(col), y });
    }
    const isTop = (row: number) => wrap(row, FLOORS) === 0;
    const isLow = (row: number) => wrap(row, FLOORS) === FLOORS - 1;
    /** Ways between tunnels. A street cuts the shafts. */
    const downAt = (col: number, row: number) => !isLow(row) && maze.down(col, row);
    /** A lid in the street over every fourth tunnel */
    const lidAt = (col: number, row: number) => isTop(row) && wrap(col + row, 4) === 1;
    const rightAt = (col: number, row: number) => maze.right(col, row) || wrap(col * 2 + row, 5) === 0;
    const base = high / 2;

    const dig = (color: string, more: number) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      for (const { col, row, x, y } of cells) {
        ctx.roundRect(x - WIDE * 0.4 - more, y - high / 2 - more, WIDE * 0.8 + more * 2, high + more * 2, 0.36 + more);
        if (rightAt(col, row)) ctx.rect(x, y - high / 2 - more, WIDE, high + more * 2);
        if (downAt(col, row)) ctx.rect(x - shaft / 2 - more, y, shaft + more * 2, TALL);
        if (lidAt(col, row)) ctx.rect(x - shaft / 2 - more, y - TALL / 2 - 0.12, shaft + more * 2, TALL / 2);
      }
      ctx.fill();
    };
    dig(dark, 0.15);
    dig(rim, 0.115);
    dig(air, 0);
    // Stones of the arch
    if (pen.pixel > 30) for (const { col, row, x, y } of cells) if (!lidAt(col, row) && !(downAt(col, row - 1) && !isTop(row))) for (let i = -2; i < 3; i++) pen.line(dark, 0.022, [x + i * 0.27, y - high / 2 - 0.11], [x + i * 0.27, y - high / 2 - 0.005]);
    for (const { col, row, x, y } of cells) {
      const [a, b] = rolls(thingAt(col, row, 1), 2);
      for (let i = 0; i < 2; i++) pen.box(back, x - 0.55 + i * 0.62 + a * 0.2, y - 0.28 + b * 0.16 + i * 0.13, 0.3, 0.13, 0.02, 0);
      // Water with a light edge
      const floor = y + base;
      const [w0, w1] = [x - (rightAt(col - 1, row) ? WIDE / 2 : WIDE * 0.4), x + (rightAt(col, row) ? WIDE / 2 : WIDE * 0.4)];
      const surface = (c: Ctx) => {
        c.moveTo(w0, floor - 0.2);
        for (let i = 1; i <= 8; i++) c.lineTo(mix(w0, w1, i / 8), floor - 0.2 + (i % 2 ? -0.02 : 0.02) * (i === 8 ? 0 : 1));
      };
      pen.form(water, (c) => {
        surface(c);
        c.lineTo(w1, floor - (rightAt(col, row) ? 0 : 0.2));
        if (!rightAt(col, row)) c.quadraticCurveTo(w1, floor, w1 - 0.3, floor);
        c.lineTo(w0 + (rightAt(col - 1, row) ? 0 : 0.3), floor);
        if (!rightAt(col - 1, row)) c.quadraticCurveTo(w0, floor, w0, floor - 0.2);
      }, 0);
      pen.stroke(light(look, water, 0.55), 0.035, surface);
      for (const s of [0.24, 0.66]) pen.line(light(look, water, 0.3), 0.03, [mix(w0, w1, s), floor - 0.09], [mix(w0, w1, s) + 0.24, floor - 0.09]);
    }

    // Ladders, then a footbridge along every tunnel
    for (const { col, row, x, y } of cells) {
      const ladder = (y0: number, y1: number) => {
        for (const s of [-1, 1]) pen.limb(town.steel, [[x + s * 0.17, y0], [x + s * 0.17, y1]], [0.026, 0.026]);
        for (let k = y0 + 0.1; k < y1; k += 0.2) pen.line(town.steel, 0.045, [x - 0.17, k], [x + 0.17, k]);
      };
      if (downAt(col, row)) ladder(y + base - 0.24, y + TALL + base - 0.25);
      if (lidAt(col, row)) ladder(y - TALL / 2 - 0.06, y + base - 0.25);
    }
    for (const { col, row, x, y } of cells) {
      const deck = y + base - 0.24;
      const [a, b] = [rightAt(col - 1, row) ? WIDE / 2 + 0.01 : WIDE * 0.39, rightAt(col, row) ? WIDE / 2 + 0.01 : WIDE * 0.39];
      pen.box(town.wood, x - a, deck, a + b, 0.075, 0.02, 0.016);
      for (const s of [-0.45, 0.45]) pen.line(deep(look, town.wood, 0.3), 0.05, [x + s * WIDE, deck + 0.08], [x + s * WIDE, y + base - 0.04]);
    }

    const STAY = [
      'baker', 'afraid', 'rings', 'bench', 'boat', 'wave', 'lamp', 'fish', 'letter', 'swim',
    ] as const;
    for (const { col, row, x, y } of cells) {
      const index = col + row * 3;
      const own = rolls(placeAt(col, row), 6);
      const deck = y + base - 0.24;
      const floor = y + base;
      const story = STAY[wrap(index + Math.floor(firstTone * 10), ROUND)];
      const lid = lidAt(col, row);
      const croc = (k: number, more: Partial<Wear> = {}): Wear => {
        const beast: Beast = { ...beastOf(look, 'crocodile'), fur: greens[wrap(index + k, greens.length)] };
        const wear = wearOf(look, placeAt(col, row, 5 + k), air, cloths);
        const top = paint(index * 2 + k, beast.fur);
        return { ...wear, beast, skin: beast.fur, top, low: paint(index * 2 + k + 3, top), trim: distinct(top, [white, town.gold, dark], 80), hat: 'none', hatColor: paint(index + k + 1, beast.fur), legs: own[1] < 0.3 ? 'skirt' : 'trousers', cloth: wrap(index + k, 5), ...more };
      };
      const mirror = own[2] < 0.5;
      const size = 0.92 * (0.5 + tunnelWidth * 0.5);
      const put = (dx: number, dy: number, s: number, draw: (p: Pen) => void, flip = mirror) => pen.at(x + dx, dy, s, draw, 0, flip);
      const side = mirror ? -1 : 1;
      if (own[0] * 0.99 >= crocodiles) {
        if (own[3] < 0.5) put(0.2, deck, 0.95, (p) => sign(p, town, paint(index, air), Math.floor(own[4] * 3)));
        continue;
      }
      if (lid) { // Waves back up through the open lid
        put(-side * 0.42, deck, size, (p) => drawPerson(p, croc(0), { ...STANCES.wave, hands: [[-0.15, -0.46], [0.3, -0.96]], arms: [1, 1] }));
        continue;
      }
      if (story === 'baker') {
        put(-side * 0.42, deck, size, (p) => drawPerson(p, croc(0, { hat: 'baker', hatColor: white, top: white, trim: town.gold, cloth: 3 }), { ...STANCES.show, hands: [[0.24, -0.5], [0.27, -0.54]], mood: 'laugh' }));
        put(side * 0.24, deck, 1, (p) => {
          p.box(paint(index + 2, air), -0.3, -0.34, 0.78, 0.34, 0.03);
          for (let i = 0; i < 4; i++) p.flat(white, -0.28 + i * 0.2, -0.32, 0.08, 0.3);
          p.box(town.wood, -0.36, -0.4, 0.9, 0.08, 0.02);
          for (const [i, bx] of [-0.2, 0.08, 0.36].entries()) {
            p.ball(near(look, 32, 0.6), bx, -0.47, 0.13, 0.08);
            for (const s of [-0.05, 0.03]) p.line(deep(look, near(look, 32, 0.6), 0.4), 0.02, [bx + s, -0.51], [bx + s + 0.03 + i * 0.001, -0.44]);
          }
        });
      } else if (story === 'afraid') { // On a stool, because of one rat
        put(-side * 0.3, deck, 1, (p) => {
          for (const s of [-0.12, 0.12]) p.line(town.wood, 0.045, [s * 1.2, 0], [s, -0.2]);
          p.box(town.wood, -0.18, -0.25, 0.36, 0.06, 0.02);
        });
        put(-side * 0.3, deck - 0.24, size * 0.76, (p) => drawPerson(p, croc(0, { legs: 'skirt' }), { ...STANCES.cheer, arms: [-1, 1], mood: 'open' }));
        put(side * 0.4, deck, 1, (p) => rat(p, town, lerpColor(ink, pale, 0.55), near(look, 350, 0.7)), !mirror);
      } else if (story === 'rings') { // Lost property
        put(-side * 0.36, deck, size, (p) => drawPerson(p, croc(0, { hat: 'cap' }), { ...STANCES.show, hands: [[0.18, -0.52], [0.36, -0.8]], arms: [-1, -1], mood: 'laugh' }, { held: [null, (q) => q.at(0.04, -0.09, 1, (r) => ring(r, town.gold, near(look, 350, 0.56), 0.085))] }));
        put(side * 0.42, deck, 1, (p) => {
          for (const [i, [dx, dy]] of ([[-0.13, -0.32], [0.05, -0.37], [0.18, -0.3]] as const).entries()) p.at(dx, dy, 1, (q) => ring(q, i === 1 ? town.steel : town.gold, [near(look, 210, 0.5), near(look, 130, 0.5), near(look, 350, 0.5)][i], 0.065), (i - 1) * 0.4);
          p.box(paint(index + 4, air), -0.27, -0.28, 0.54, 0.28, 0.03);
          p.at(0, -0.14, 0.1, (q) => q.form(white, starPath(5, 1, 0.45), 0));
        });
      } else if (story === 'bench') {
        put(0, deck, 1, (p) => {
          p.box(town.wood, -0.62, -0.55, 1.24, 0.08, 0.02);
          p.box(town.wood, -0.62, -0.42, 1.24, 0.08, 0.02);
          for (const s of [-0.5, 0.5]) p.line(dark, 0.05, [s, 0], [s, -0.5]);
          for (const [k, s] of [-1, 1].entries()) p.at(s * 0.3, 0.0, size * 0.92, (q) => drawPerson(q, croc(k, k ? { hat: 'bow', legs: 'skirt' } : { hat: 'top', hatColor: dark }), { ...STANCES.sit, hip: [0, -0.27], neck: [0, -0.57], hands: [[0.12, -0.3], [0.17, -0.36]], face: 1, mood: k ? 'shut' : 'smile' }, { held: [null, k ? null : (r) => {
            r.poly(white, [[-0.04, -0.16], [0.14, -0.2], [0.18, 0.02], [0, 0.06]], 0.016);
            for (const l of [-0.1, -0.03]) r.line(lerpColor(white, dark, 0.45), 0.014, [0, l], [0.13, l - 0.03]);
          }] }), 0, k === 1);
          p.box(town.wood, -0.62, -0.26, 1.24, 0.08, 0.02);
        });
      } else if (story === 'boat') { // Rows below, with an umbrella
        put(0, floor - 0.16, 1.04, (p) => {
          p.at(-0.08, -0.12, 0.8, (q) => drawPerson(q, croc(0, { hat: 'straw', hatColor: town.gold }), { ...STANCES.sit, hip: [0, -0.1], neck: [0.02, -0.42], hands: [[0.24, -0.24], [0.28, -0.26]], feet: [[0.26, 0.02], [0.3, 0.04]], mood: 'laugh' }));
          p.limb(town.wood, [[0.06, -0.36], [0.5, 0.06]], [0.02, 0.05]);
          p.form(paint(index + 1, water), (c) => {
            c.moveTo(-0.66, -0.26);
            c.quadraticCurveTo(0, -0.12, 0.66, -0.26);
            c.quadraticCurveTo(0.5, 0.12, 0.3, 0.12);
            c.lineTo(-0.32, 0.12);
            c.quadraticCurveTo(-0.54, 0.1, -0.66, -0.26);
          });
          p.curve(white, 0.04, [[-0.58, -0.13], [0, -0.02], [0.58, -0.13]]);
        });
      } else if (story === 'lamp') {
        put(-side * 0.2, deck, size, (p) => drawPerson(p, croc(0, { hat: 'helmet', hatColor: town.gold }), { ...STANCES.walk, hands: [[0.17, -0.5], [0.26, -0.56]] }, { held: [null, (q) => {
          q.ball(withAlpha(near(look, 50, 0.86), 0.5), 0.05, 0.12, 0.2, 0.2, 0, 0);
          q.arc(dark, 0.025, 0.05, 0.04, 0.05, Math.PI, TAU);
          q.box(near(look, 50, 0.84), -0.02, 0.04, 0.14, 0.17, 0.03);
          q.flat(dark, -0.035, 0.19, 0.17, 0.04);
        }] }));
        put(side * 0.52, deck, 0.85, (p) => sign(p, town, paint(index + 1, air), 2));
      } else if (story === 'fish') { // Fishes from the bridge
        put(-side * 0.32, deck, size, (p) => drawPerson(p, croc(0, { hat: 'straw', hatColor: town.gold }), { ...STANCES.sit, hip: [0.06, -0.04], neck: [0.02, -0.36], hands: [[0.24, -0.2], [0.28, -0.24]], feet: [[0.26, 0.17], [0.31, 0.19]], mood: 'shut' }, { held: [null, (q) => {
          q.curve(town.wood, 0.03, [[-0.08, 0.04], [0.2, -0.18], [0.42, -0.3]]);
          q.line(dark, 0.014, [0.42, -0.3], [0.44, 0.34]);
          q.limb(town.gold, [[0.44, 0.3], [0.5, 0.38], [0.42, 0.42]], [0.03, 0.05, 0.03]);
        }] }));
      } else if (story === 'letter') { // The post comes here as well
        put(-side * 0.12, deck, size, (p) => drawPerson(p, croc(0, { hat: 'cap', hatColor: near(look, 48, 0.72), legs: 'shorts' }), { ...STANCES.run, mood: 'smile' }, { chest: (q) => {
          q.line(town.wood, 0.03, [-0.08, 0.05], [0.12, 0.3]);
          q.box(town.wood, 0.0, 0.24, 0.24, 0.18, 0.03);
        }, held: [null, (q) => {
          q.box(white, -0.06, -0.1, 0.24, 0.16, 0.015);
          q.line(near(look, 4, 0.5), 0.02, [-0.05, -0.09], [0.06, 0.0], [0.17, -0.09]);
        }] }));
      } else if (story === 'swim') { // Has got the ring of somebody
        put(0, floor - 0.16, 1, (p) => {
          const beast = croc(0);
          p.limb(beast.skin, [[-0.75, 0.0], [-0.5, -0.05], [-0.2, -0.08], [0.1, -0.1]], [0.02, 0.07, 0.12, 0.13]);
          for (let i = 0; i < 5; i++) p.poly(deep(look, beast.skin, 0.25), [[-0.5 + i * 0.12, -0.12 - i * 0.015], [-0.45 + i * 0.12, -0.24 - i * 0.015], [-0.39 + i * 0.12, -0.13 - i * 0.015]], 0.012);
          p.ball(near(look, 8, 0.52), 0.12, -0.1, 0.27, 0.13);
          p.ball(white, 0.12, -0.12, 0.13, 0.05);
          p.at(0.3, -0.34, 0.2, (q) => drawBeast(q, beast.beast!, 'laugh', 0.6));
          p.limb(town.steel, [[0.46, -0.3], [0.52, -0.62]], [0.02, 0.02]);
          p.line(light(look, water, 0.55), 0.04, [-0.7, 0.04], [0.75, 0.04]);
        });
        if (own[5] < 0.7) put(0.55 * side, deck, 0.85, (p) => sign(p, town, paint(index, air), Math.floor(own[4] * 3)));
      } else put(0, deck, size, (p) => drawPerson(p, croc(0, { hat: 'bobble' }), { ...STANCES.wave, arms: [1, 1] }));
    }

    // The street above, small and unaware
    for (let block = town0; block <= town1; block++) {
      const top = offY + block * period;
      const ground = top + STREET - 0.22;
      if (ground + 0.5 < -halfY || top - 0.2 > halfY) continue;
      const row = block * FLOORS;
      pen.flat(sky, -halfX - 1, top, halfX * 2 + 2, STREET - 0.2);
      for (let k = Math.floor((-halfX - offX) / 0.92) - 1; k * 0.92 + offX < halfX + 1; k++) {
        const [a, b, c] = rolls(thingAt(k, block, 2), 3);
        const x = offX + k * 0.92;
        const tone = lerpColor(cloths[wrap(k * 2 + block, cloths.length)], sky, 0.42);
        const h = 0.5 + a * 0.26;
        pen.box(tone, x + 0.03, ground - h, 0.86, h, 0, 0.014);
        pen.poly(lerpColor(brick, sky, 0.3), b < 0.5 ? [[x - 0.03, ground - h], [x + 0.46, ground - h - 0.24], [x + 0.95, ground - h]] : [[x - 0.02, ground - h], [x + 0.1, ground - h - 0.16], [x + 0.82, ground - h - 0.16], [x + 0.94, ground - h]], 0.014);
        for (const wx of [0.16, 0.56]) pen.flat(c < 0.5 === wx < 0.3 ? near(look, 50, 0.84) : lerpColor(tone, dark, 0.45), x + wx, ground - h + 0.12, 0.18, 0.22, [0.08, 0.08, 0, 0]);
      }
      pen.box(lerpColor(town.steel, night ? dark : white, 0.25), -halfX - 1, ground, halfX * 2 + 2, 0.13, 0);
      for (let col = col0; col <= col1; col++) {
        const x = cellX(col);
        if (lidAt(col, row)) {
          const own = rolls(placeAt(col, row, 3), 3);
          pen.flat(dark, x - shaft / 2 - 0.02, ground - 0.01, shaft + 0.04, 0.16);
          if (own[0] * 0.99 >= lidViews) {
            pen.box(town.steel, x - shaft / 2 - 0.06, ground - 0.05, shaft + 0.12, 0.09, 0.03);
            continue;
          }
          // The lid is pushed aside, a boy looks down
          pen.at(x + shaft / 2 + 0.24, ground - 0.02, 1, (p) => {
            p.ball(town.steel, 0, -0.03, 0.27, 0.075);
            for (const s of [-0.12, 0, 0.12]) p.line(dark, 0.025, [s - 0.02, -0.06], [s + 0.02, 0]);
          });
          const child: Wear = { ...wearOf(look, placeAt(col, row, 4), sky, cloths), child: true, hat: 'cap', legs: 'shorts' };
          pen.at(x - shaft / 2 - 0.12, ground + 0.02, 0.86, (p) => drawPerson(p, child, { hip: [-0.22, -0.2], neck: [0.12, -0.3], hands: [[0.2, -0.02], [0.4, -0.52]], feet: [[-0.34, 0], [-0.1, 0]], arms: [1, 1], nod: 0.34, mood: 'laugh' }));
        } else if (wrap(col + row, 4) === 3) {
          const [a, b] = rolls(placeAt(col, row, 3), 2);
          pen.at(x, ground + 0.02, 0.66, (p) => drawPerson(p, castOf(look, placeAt(col, row, 4), sky, cloths, 0, []), a < 0.5 ? { ...STANCES.walk, mood: 'shut' } : { ...STANCES.stand, face: 1 }), 0, b < 0.5);
        }
      }
    }
    ctx.restore();
  },
};
