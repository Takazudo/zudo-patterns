import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'mapScale', label: 'Map Scale', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'attractions', label: 'Attractions', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'paths', label: 'Paths (narrow to broad)', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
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
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  /** Another head instead of the human one, with a radius of one */
  skull?: (pen: Pen) => void;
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
  const size = wear.child ? 0.128 : 0.106;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    if (extra.skull) extra.skull(head);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}
/** Ways to stand and sit. Seats are as high as the hip. */
const STANCES = {
  sit: { hip: [-0.02, -0.02], neck: [0, -0.35], hands: [[0.16, -0.12], [0.2, -0.1]], feet: [[0.27, 0.22], [0.3, 0.24]] },
  sitUp: { hip: [0, -0.02], neck: [0, -0.35], hands: [[-0.09, -0.05], [0.09, -0.05]], feet: [[-0.1, 0.26], [0.1, 0.26]], face: 0 },
  walk: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[-0.12, -0.5], [0.18, -0.54]], feet: [[-0.15, -0.03], [0.14, 0]] },
  hold: { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.2, -0.66], [0.24, -0.62]], feet: [[-0.07, 0], [0.09, 0]] },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.98], [0.2, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.28, -0.96]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  slide: { hip: [-0.08, -0.08], neck: [-0.14, -0.4], hands: [[-0.28, -0.66], [0.04, -0.7]], feet: [[0.32, -0.06], [0.33, -0.02]], arms: [-1, -1], mood: 'laugh' },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.26, -0.88], [0.28, -0.72]], feet: [[0.05, -0.1], [-0.02, 0]] },
} satisfies Record<string, Pose>;

// ── The stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Strong colours, or tones when the palette has one colour only */
  colors: string[];
  halfX: number;
  halfY: number;
}

/** Fills the ground and puts the origin into the middle. The pattern calls `ctx.restore()` at its end. */
function openStage(ctx: Ctx, options: PatternOptions, granularity: number, share: number, smallest: number, rim: number): Stage {
  const { bg, fgColors } = setupPatternRender(ctx, options);
  const look = lookOf(bg, fgColors);
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), look, colors: look.brights, halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

/** A line that rolls in on itself. It starts at (x, y) and first runs towards `angle`. */
function curl(x: number, y: number, r: number, angle: number, way: number, turns = 1.5): Dot[] {
  const [cx, cy] = polar(r, angle + (way * Math.PI) / 2, x, y);
  const steps = Math.ceil(turns * 9);
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    return polar(r * (1 - 0.8 * t), angle - (way * Math.PI) / 2 + way * t * turns * TAU, cx, cy);
  });
}

// ── The fair. Every attraction stands on (0, 0) and is about one unit wide. ─────────

interface Fair {
  look: Look;
  /** The meadow under it */
  ground: string;
  red: string;
  gold: string;
  blue: string;
  green: string;
  pink: string;
  wood: string;
  water: string;
  own: readonly number[];
  folk: (p: Pen, k: number, x: number, y: number, pose: Pose, size?: number, mirror?: boolean, extra?: Extras) => void;
}

const paint = (p: Pen, color: string, w: number, trace: (c: Ctx) => void) => {
  p.stroke(p.look.ink, w + p.rim * 2, trace);
  p.stroke(color, w, trace);
};

/** A flag on a pole */
function flag(p: Pen, color: string, x: number, y: number, tall: number, way = 1) {
  p.line(p.look.ink, 0.014, [x, y], [x, y - tall]);
  p.poly(color, [[x, y - tall], [x + way * 0.12, y - tall + 0.04], [x, y - tall + 0.08]]);
}

/** Stripes of an awning, with a scalloped edge */
function awning(p: Pen, a: string, b: string, x: number, y: number, w: number, h: number, count: number) {
  const step = w / count;
  for (let k = 0; k < count; k++) {
    p.form(k % 2 ? b : a, (c) => {
      c.moveTo(x + step * (k + 0.06) + (w / 2 - step * k) * 0.14, y);
      c.lineTo(x + step * (k + 1) + (w / 2 - step * (k + 1)) * 0.14, y);
      c.lineTo(x + step * (k + 1), y + h);
      c.arc(x + step * (k + 0.5), y + h, step / 2, 0, Math.PI);
      c.closePath();
    });
  }
}

function ghostTrain(p: Pen, { look, red, gold, blue, green, folk }: Fair) {
  const dark = lerpColor(blue, look.ink, 0.5);
  p.form(dark, (c) => {
    c.moveTo(-0.5, 0);
    c.lineTo(-0.52, -0.4);
    for (let k = 0; k < 5; k++) {
      c.lineTo(-0.52 + k * 0.208 + 0.07, -0.5 - (k === 2 ? 0.32 : (k % 2) * 0.12));
      c.lineTo(-0.52 + k * 0.208 + 0.208, -0.42 - (k === 1 || k === 2 ? 0.14 : 0));
    }
    c.lineTo(0.5, 0);
  });
  // A friendly ghost holds the tunnel
  p.form(look.pale, (c) => {
    c.moveTo(-0.36, -0.02);
    c.bezierCurveTo(-0.4, -0.5, -0.24, -0.72, 0, -0.72);
    c.bezierCurveTo(0.24, -0.72, 0.4, -0.5, 0.36, -0.02);
    c.closePath();
  });
  for (const side of [-1, 1]) {
    p.disc(look.ink, side * 0.12, -0.5, 0.05, 0.068);
    p.disc(look.pale, side * 0.12 + 0.016, -0.525, 0.018);
    p.disc(light(look, red, 0.3), side * 0.23, -0.4, 0.045, 0.03);
    p.limb(look.pale, [[side * 0.33, -0.3], [side * 0.48, -0.36], [side * 0.5, -0.54]], [0.06, 0.05, 0.04]);
  }
  const mouth = (c: Ctx) => {
    c.moveTo(-0.23, 0);
    c.lineTo(-0.23, -0.15);
    c.bezierCurveTo(-0.23, -0.37, 0.23, -0.37, 0.23, -0.15);
    c.lineTo(0.23, 0);
    c.closePath();
  };
  p.form(lerpColor(dark, look.ink, 0.6), mouth);
  p.clip(mouth, () => {
    for (const [x, y] of [[-0.12, -0.2], [0.09, -0.23]]) for (const side of [-1, 1]) p.disc(gold, x + side * 0.025, y, 0.014, 0.018);
  });
  // The train comes out
  paint(p, green, 0.02, (c) => {
    c.moveTo(-0.56, 0.02);
    c.lineTo(0.56, 0.02);
  });
  for (const [k, x] of [-0.36, -0.06, 0.24].entries()) {
    folk(p, k, x, -0.06, { ...STANCES.wave, hands: k === 1 ? [[-0.2, -0.98], [0.2, -1.04]] : [[-0.1, -0.62], [0.2, -1.04]], mood: k === 1 ? 'open' : 'laugh' }, 0.24);
    p.form([red, gold, red][k], (c) => {
      c.moveTo(x - 0.12, -0.13);
      c.lineTo(x + 0.12, -0.13);
      c.quadraticCurveTo(x + 0.13, 0.0, x + 0.08, 0.0);
      c.lineTo(x - 0.08, 0.0);
      c.quadraticCurveTo(x - 0.13, 0.0, x - 0.12, -0.13);
    });
    for (const side of [-1, 1]) p.ball(look.ink, x + side * 0.065, 0.005, 0.025);
  }
}

function church(p: Pen, { look, red, gold, blue, folk }: Fair) {
  const wall = lerpColor(look.pale, gold, 0.16);
  p.box(wall, -0.1, -0.22, 0.32, 0.22);
  p.poly(red, [[-0.13, -0.21], [-0.05, -0.35], [0.2, -0.35], [0.26, -0.21]]);
  p.box(wall, -0.2, -0.36, 0.14, 0.36);
  p.poly(blue, [[-0.22, -0.35], [-0.13, -0.6], [-0.04, -0.35]]);
  p.ball(gold, -0.13, -0.615, 0.02);
  p.ball(look.pale, -0.13, -0.28, 0.04);
  p.line(look.ink, 0.01, [-0.13, -0.305], [-0.13, -0.28], [-0.112, -0.272]);
  for (const x of [0.0, 0.09, 0.18]) p.form(blue, (c) => {
    c.moveTo(x - 0.022, -0.06);
    c.lineTo(x - 0.022, -0.14);
    c.arc(x, -0.14, 0.022, Math.PI, TAU);
    c.lineTo(x + 0.022, -0.06);
    c.closePath();
  });
  folk(p, 0, 0.34, 0.02, STANCES.point, 0.22, true);
  folk(p, 1, -0.33, 0.02, STANCES.walk, 0.22);
}

function wheel(p: Pen, { look, red, gold, blue, green, folk, own }: Fair) {
  const [cx, cy, r] = [0, -0.47, 0.33];
  for (const side of [-1, 1]) p.limb(blue, [[0, cy], [side * 0.13, -0.24], [side * 0.24, 0]], [0.026, 0.026, 0.028]);
  paint(p, red, 0.032, (c) => {
    c.moveTo(cx + r, cy);
    c.arc(cx, cy, r, 0, TAU);
  });
  for (let k = 0; k < 8; k++) paint(p, k % 2 ? look.pale : gold, 0.014, (c) => {
    c.moveTo(cx, cy);
    c.lineTo(...polar(r - 0.02, (k / 8 + own[0]) * TAU, cx, cy));
  });
  p.ball(gold, cx, cy, 0.06);
  p.ball(red, cx, cy, 0.026);
  for (let k = 0; k < 8; k++) {
    const [x, y] = polar(r, (k / 8 + own[0]) * TAU, cx, cy);
    const tint = [green, gold, blue, red][k % 4];
    const { skins, hairs } = look;
    p.ball(hairs[k % hairs.length], x, y + 0.012, 0.034);
    p.ball(skins[(k * 2 + 1) % skins.length], x, y + 0.022, 0.026, 0.024, 0, 0.005);
    for (const side of [-1, 1]) p.disc(look.ink, x + side * 0.01, y + 0.02, 0.004);
    p.form(tint, (c) => {
      c.moveTo(x - 0.06, y + 0.045);
      c.lineTo(x + 0.06, y + 0.045);
      c.arc(x, y + 0.045, 0.06, 0, Math.PI);
    });
    p.form(tint, (c) => {
      c.moveTo(x - 0.066, y - 0.022);
      c.quadraticCurveTo(x, y - 0.085, x + 0.066, y - 0.022);
      c.closePath();
    });
  }
  folk(p, 0, -0.35, 0.03, STANCES.point, 0.22);
}

function bigTop(p: Pen, { look, red, gold, green, folk }: Fair) {
  const stripes = 8;
  for (let k = 0; k < stripes; k++) {
    const [a, b] = [-0.44 + (k * 0.88) / stripes, -0.44 + ((k + 1) * 0.88) / stripes];
    p.box(k % 2 ? look.pale : red, a * 0.92, -0.28, (b - a) * 0.92, 0.28);
    p.form(k % 2 ? look.pale : red, (c) => {
      c.moveTo(0, -0.68);
      c.quadraticCurveTo(a * 0.35, -0.4, a, -0.3);
      c.arc((a + b) / 2, -0.3, (b - a) / 2, Math.PI, 0, true);
      c.quadraticCurveTo(b * 0.35, -0.4, 0, -0.68);
    });
  }
  p.form(lerpColor(red, look.ink, 0.72), (c) => {
    c.moveTo(-0.1, 0);
    c.quadraticCurveTo(-0.09, -0.15, 0, -0.24);
    c.quadraticCurveTo(0.09, -0.15, 0.1, 0);
  });
  for (const side of [-1, 1]) p.form(gold, (c) => {
    c.moveTo(0, -0.24);
    c.quadraticCurveTo(side * 0.07, -0.12, side * 0.16, 0);
    c.lineTo(side * 0.08, 0);
    c.quadraticCurveTo(side * 0.07, -0.13, 0, -0.24);
  });
  flag(p, green, 0, -0.67, 0.16);
  folk(p, 0, 0.0, 0.04, { ...STANCES.wave }, 0.23);
  folk(p, 1, -0.28, 0.04, STANCES.walk, 0.22);
  folk(p, 2, 0.32, 0.04, STANCES.hold, 0.19, true);
}

/** The way to the toilet */
function labyrinth(p: Pen, { look, red, gold, green, blue, folk, ground }: Fair) {
  const [cx, cy, flatY] = [0, -0.28, 0.72];
  const sand = lerpColor(ground, look.pale, 0.6);
  p.ball(sand, cx, cy, 0.47, 0.47 * flatY);
  const hedge = (r: number, gap: number, wide: number) => {
    const trace = (c: Ctx) => c.ellipse(cx, cy, r, r * flatY, 0, gap + wide, gap + TAU - wide);
    p.stroke(look.ink, 0.066 + p.rim * 2, trace);
    p.stroke(lerpColor(green, look.ink, 0.28), 0.066, trace);
    p.ctx.translate(0, -0.03);
    p.stroke(look.ink, 0.05 + p.rim, trace);
    p.stroke(green, 0.05, trace);
    p.ctx.translate(0, 0.03);
  };
  hedge(0.44, 1.2, 0.2);
  hedge(0.31, 4.3, 0.28);
  hedge(0.18, 1.9, 0.44);
  // The dotted way with every wrong turn
  const way: Dot[] = [];
  const go = (r: number, a: number, b: number) => {
    for (let k = 0; k <= 12; k++) {
      const angle = mix(a, b, k / 12);
      way.push([cx + Math.cos(angle) * r, cy + Math.sin(angle) * r * flatY]);
    }
  };
  way.push([0.2, 0.08]);
  go(0.375, 1.2, 4.3);
  go(0.245, 4.3, 1.9);
  way.push([-0.03, -0.18]);
  p.ctx.setLineDash([0.026, 0.026]);
  p.stroke(red, 0.018, (c) => way.forEach(([x, y]) => c.lineTo(x, y)));
  p.ctx.setLineDash([]);
  p.box(blue, -0.075, -0.43, 0.15, 0.23);
  p.poly(red, [[-0.11, -0.42], [0, -0.53], [0.11, -0.42]]);
  p.box(lerpColor(look.pale, gold, 0.3), -0.045, -0.38, 0.09, 0.18);
  p.form(red, (c) => {
    c.moveTo(0, -0.3);
    c.bezierCurveTo(-0.05, -0.34, -0.02, -0.37, 0, -0.35);
    c.bezierCurveTo(0.02, -0.37, 0.05, -0.34, 0, -0.3);
  }, 0);
  folk(p, 0, 0.26, 0.08, { ...STANCES.run, mood: 'open' }, 0.22, true);
  folk(p, 1, -0.375, -0.14, { ...STANCES.stand, hands: [[-0.1, -0.86], [0.1, -0.86]], mood: 'open' }, 0.2);
  folk(p, 2, 0.24, -0.27, { ...STANCES.point }, 0.2, true);
}

/** A milk tooth was lost here, and the cross marks the place */
function lostTooth(p: Pen, { look, red, gold, green, folk, ground }: Fair) {
  p.blob(lerpColor(ground, gold, 0.5), [[-0.34, -0.1], [-0.2, -0.28], [0.08, -0.3], [0.32, -0.2], [0.34, 0], [0.04, 0.07], [-0.26, 0.05]]);
  for (const way of [-1, 1]) p.limb(red, [[-0.13 * way - 0.06, -0.21], [-0.055, -0.115], [0.13 * way - 0.06, -0.01]], [0.03, 0.034, 0.03]);
  p.form(look.pale, (c) => {
    const [x, y] = [0.2, -0.17];
    c.moveTo(x - 0.075, y - 0.02);
    c.bezierCurveTo(x - 0.09, y - 0.12, x - 0.02, y - 0.1, x, y - 0.085);
    c.bezierCurveTo(x + 0.02, y - 0.1, x + 0.09, y - 0.12, x + 0.075, y - 0.02);
    c.bezierCurveTo(x + 0.07, y + 0.05, x + 0.05, y + 0.12, x + 0.03, y + 0.09);
    c.bezierCurveTo(x + 0.02, y + 0.03, x - 0.02, y + 0.03, x - 0.03, y + 0.09);
    c.bezierCurveTo(x - 0.05, y + 0.12, x - 0.07, y + 0.05, x - 0.075, y - 0.02);
  });
  for (const side of [-1, 1]) p.disc(look.ink, 0.2 + side * 0.026, -0.19, 0.009);
  p.curve(look.ink, 0.01, [[0.18, -0.165], [0.2, -0.155], [0.22, -0.165]]);
  folk(p, 0, -0.3, -0.12, { ...STANCES.point, mood: 'laugh' }, 0.28);
  folk(p, 1, 0.38, 0.03, { hip: [-0.02, -0.3], neck: [0.14, -0.56], hands: [[0.24, -0.26], [0.34, -0.34]], feet: [[-0.12, 0], [0.12, 0]], mood: 'open' }, 0.26, true, { held: [null, (q) => {
    q.arc(q.look.ink, 0.05, 0.08, -0.06, 0.12, 0, TAU);
    q.line(q.look.ink, 0.05, [0, 0], [0.02, 0.02]);
  }] });
  p.form(green, (c) => {
    for (const [x, y] of [[-0.4, 0.05], [0.02, -0.34]]) for (const lean of [-0.6, 0, 0.6]) leafAt(c, x, y, 0.1, lean - Math.PI / 2);
  });
}

/** Sausages, and smoke that is high enough for contour lines */
function sausages(p: Pen, { look, red, gold, wood, folk, own }: Fair) {
  const cloud = lerpColor(look.pale, look.ink, look.night ? 0.1 : 0.06);
  const lineColor = look.single ? lerpColor(look.ink, look.pale, 0.4) : lerpColor(wood, red, 0.3);
  const sway = own[0] < 0.5 ? 1 : -1;
  const shape = (by: number): Dot[] => ([[0.0, -0.3], [0.1, -0.42], [0.3, -0.44], [0.4, -0.58], [0.3, -0.74], [0.1, -0.76], [-0.02, -0.86], [-0.2, -0.8], [-0.3, -0.66], [-0.2, -0.5], [-0.08, -0.44]] as Dot[]).map(([x, y]) => {
    const [mx, my] = [0.05, -0.62];
    return [(mx + (x - mx) * by) * sway, my + (y - my) * by];
  });
  p.blob(cloud, shape(1));
  for (const by of [0.8, 0.6, 0.4, 0.2]) p.curve(lineColor, 0.014, shape(by), true);
  p.box(wood, -0.24, -0.16, 0.48, 0.16, 0.01);
  for (const x of [-0.21, 0.19]) p.box(look.pale, x, -0.32, 0.02, 0.18);
  awning(p, red, look.pale, -0.28, -0.36, 0.56, 0.08, 7);
  folk(p, 0, 0, 0.0, { ...STANCES.hold, hands: [[-0.2, -0.78], [0.22, -0.8]], face: 0 }, 0.27);
  p.box(lerpColor(wood, look.pale, 0.2), -0.26, -0.13, 0.52, 0.13, 0.01);
  for (const [k, x] of [-0.17, -0.02, 0.13].entries()) {
    p.limb(lerpColor(red, wood, 0.4), [[x - 0.05, -0.155], [x, -0.142], [x + 0.05, -0.155]], [0.021, 0.021, 0.021]);
    p.curve(gold, 0.01, [[x - 0.03, -0.155], [x, -0.147 + (k % 2) * 0.004], [x + 0.03, -0.155]]);
  }
  for (const [k, x] of [-0.4, 0.38].entries()) folk(p, k + 1, x, 0.03, STANCES.hold, 0.23, k === 1, { held: [null, (q) => q.limb(red, [[-0.1, 0.02], [0.02, -0.03], [0.16, -0.05]], [0.045, 0.045, 0.045])] });
}

/** Mother on a bench is an island */
function island(p: Pen, { look, red, gold, green, wood, water, folk }: Fair) {
  const pond: Dot[] = [[-0.46, -0.2], [-0.3, -0.42], [0, -0.46], [0.32, -0.4], [0.47, -0.2], [0.36, 0.02], [0.04, 0.09], [-0.32, 0.03]];
  p.blob(water, pond);
  const inner = (by: number) => pond.map(([x, y]): Dot => [x * by, -0.19 + (y + 0.19) * by]);
  p.curve(lerpColor(water, look.pale, 0.5), 0.014, inner(0.84), true);
  p.curve(lerpColor(water, look.pale, 0.5), 0.014, inner(0.7), true);
  p.blob(lerpColor(gold, look.pale, 0.4), inner(0.56));
  p.blob(green, inner(0.44));
  p.box(wood, -0.15, -0.32, 0.3, 0.05, 0.012);
  p.box(wood, -0.15, -0.255, 0.3, 0.05, 0.012);
  for (const x of [-0.12, 0.1]) p.box(wood, x, -0.18, 0.024, 0.1);
  folk(p, 0, 0, -0.19, { ...STANCES.sitUp, mood: 'shut' }, 0.34);
  p.box(wood, -0.16, -0.19, 0.075, 0.03, 0.01);
  p.box(wood, 0.085, -0.19, 0.075, 0.03, 0.01);
  p.box(red, 0.12, -0.13, 0.1, 0.09, 0.02);
  p.arc(look.ink, 0.012, 0.17, -0.13, 0.03, Math.PI, TAU);
  // Two rubber rings try to reach her
  for (const [k, x, y, tint] of [[1, -0.35, -0.12, red], [2, 0.36, -0.15, gold]] as const) {
    folk(p, k, x, y + 0.06, { ...STANCES.wave }, 0.2);
    p.ball(tint, x, y, 0.066, 0.034);
    p.disc(lerpColor(water, look.pale, 0.24), x, y + 0.04, 0.08, 0.02);
  }
}

function carousel(p: Pen, { look, red, gold, blue, pink, folk }: Fair) {
  p.ball(gold, 0, -0.03, 0.42, 0.08);
  p.box(pink, -0.07, -0.44, 0.14, 0.42);
  for (const x of [-0.27, 0.0, 0.27]) {
    p.line(look.ink, 0.034, [x, -0.44], [x, -0.03]);
    p.line(gold, 0.018, [x, -0.44], [x, -0.03]);
    const y = x === 0 ? -0.12 : -0.17;
    folk(p, x < 0 ? 0 : x > 0 ? 1 : 2, x - 0.012, y - 0.045, { ...STANCES.sit, feet: [[0.1, 0.3], [0.1, 0.32]], mood: 'laugh' }, 0.24);
    const coat = x === 0 ? blue : look.pale;
    p.form(coat, (c) => {
      c.moveTo(x - 0.1, y - 0.03);
      c.quadraticCurveTo(x, y + 0.01, x + 0.06, y - 0.05);
      c.lineTo(x + 0.09, y - 0.12);
      c.lineTo(x + 0.15, y - 0.08);
      c.lineTo(x + 0.13, y - 0.05);
      c.quadraticCurveTo(x + 0.1, y - 0.05, x + 0.09, y + 0.03);
      c.lineTo(x + 0.13, y + 0.07);
      c.lineTo(x + 0.1, y + 0.09);
      c.lineTo(x + 0.04, y + 0.045);
      c.lineTo(x - 0.05, y + 0.045);
      c.lineTo(x - 0.1, y + 0.1);
      c.lineTo(x - 0.13, y + 0.08);
      c.closePath();
    });
    p.disc(look.ink, x + 0.108, y - 0.08, 0.008);
    p.curve(red, 0.024, [[x - 0.1, y - 0.02], [x - 0.15, y], [x - 0.14, y + 0.05]]);
  }
  const top = 8;
  for (let k = 0; k < top; k++) {
    const [a, b] = [-0.44 + (k * 0.88) / top, -0.44 + ((k + 1) * 0.88) / top];
    p.form(k % 2 ? look.pale : red, (c) => {
      c.moveTo(0, -0.66);
      c.quadraticCurveTo(a * 0.5, -0.5, a, -0.45);
      c.arc((a + b) / 2, -0.45, (b - a) / 2, Math.PI, 0, true);
      c.quadraticCurveTo(b * 0.5, -0.5, 0, -0.66);
    });
  }
  p.ball(gold, 0, -0.67, 0.035);
}

/** A tower with a slide around it */
function slideTower(p: Pen, { look, red, gold, blue, green, folk }: Fair) {
  const half = (y: number) => 0.1 + (y + 0.62) * 0.1;
  p.poly(look.pale, [[-half(-0.62), -0.62], [half(-0.62), -0.62], [half(0), 0], [-half(0), 0]]);
  for (let k = 0; k < 5; k++) {
    const y = -0.58 + k * 0.125;
    p.poly(k % 2 ? gold : blue, [[-half(y), y], [half(y), y], [half(y + 0.062), y + 0.062], [-half(y + 0.062), y + 0.062]], 0.006);
  }
  p.poly(red, [[-0.16, -0.62], [0, -0.82], [0.16, -0.62]]);
  flag(p, green, 0, -0.8, 0.1, -1);
  p.form(look.ink, (c) => c.roundRect(-0.045, -0.6, 0.09, 0.1, [0.045, 0.045, 0, 0]), 0);
  const bands: readonly (readonly Dot[])[] = [
    [[-0.08, -0.52], [0.13, -0.48], [0.25, -0.38], [0.1, -0.33], [-0.1, -0.33]],
    [[-0.1, -0.33], [-0.27, -0.27], [-0.14, -0.19], [0.1, -0.19], [0.28, -0.14], [0.36, 0.0], [0.48, 0.02]],
  ];
  for (const band of bands) paint(p, red, 0.066, (c) => traceSmooth(c, band, false));
  for (const band of bands) p.curve(light(look, red, 0.5), 0.016, band);
  folk(p, 0, 0.24, -0.38, STANCES.slide, 0.22);
  folk(p, 1, -0.2, -0.26, STANCES.slide, 0.22);
  folk(p, 2, 0.35, -0.03, STANCES.slide, 0.24);
  folk(p, 3, -0.3, 0.03, STANCES.point, 0.22);
}

function flyingChairs(p: Pen, { look, red, gold, blue, green, folk }: Fair) {
  p.poly(green, [[-0.05, -0.5], [0.05, -0.5], [0.11, 0], [-0.11, 0]]);
  for (const y of [-0.12, -0.26, -0.4]) p.poly(gold, [[-0.1 - y * -0.12, y], [0.1 + y * 0.12, y], [0.1 + y * 0.12, y + 0.04], [-0.1 - y * 0.12, y + 0.04]], 0.006);
  const seats: readonly Dot[] = [[-0.45, -0.24], [-0.27, -0.14], [0.27, -0.14], [0.45, -0.24]];
  for (const [k, [x, y]] of seats.entries()) {
    for (const by of [-0.02, 0.02]) p.line(look.ink, 0.01, [x * 0.66 + by, -0.5], [x + by, y - 0.02]);
    folk(p, k, x, y, { ...STANCES.sit, hands: [[0.1, -0.5], [0.12, -0.48]], arms: [1, 1], mood: 'laugh' }, 0.25, x < 0);
    p.box([red, blue, gold, red][k], x - 0.055, y - 0.005, 0.11, 0.03, 0.01);
  }
  p.form(red, (c) => {
    c.moveTo(-0.36, -0.5);
    c.quadraticCurveTo(-0.1, -0.6, 0, -0.74);
    c.quadraticCurveTo(0.1, -0.6, 0.36, -0.5);
    c.quadraticCurveTo(0, -0.4, -0.36, -0.5);
  });
  for (let k = 0; k < 7; k++) p.ball(k % 2 ? look.pale : gold, -0.27 + k * 0.09, -0.485 + 0.028 * (1 - ((k - 3) / 3) ** 2), 0.025);
  p.ball(gold, 0, -0.75, 0.035);
}

/** Candy floss as high as a tree */
function candyFloss(p: Pen, { look, red, blue, pink, folk }: Fair) {
  p.poly(look.pale, [[-0.055, -0.36], [0.055, -0.36], [0.018, 0], [-0.018, 0]]);
  p.form(pink, (c) => {
    for (const [x, y, r] of [[-0.17, -0.42, 0.13], [0.17, -0.42, 0.13], [-0.13, -0.58, 0.14], [0.14, -0.58, 0.14], [0, -0.68, 0.13], [0, -0.46, 0.18]]) {
      c.moveTo(x + r, y);
      c.arc(x, y, r, 0, TAU);
    }
  });
  p.curve(light(look, pink, 0.6), 0.024, curl(0, -0.52, 0.17, 0.4, 1, 2));
  p.line(look.ink, 0.034, [0.2, 0.0], [0.26, -0.42]);
  p.line(blue, 0.018, [0.2, 0.0], [0.26, -0.42]);
  p.line(look.ink, 0.034, [0.3, 0.0], [0.36, -0.42]);
  p.line(blue, 0.018, [0.3, 0.0], [0.36, -0.42]);
  for (let k = 1; k < 7; k++) p.line(blue, 0.018, [0.2 + k * 0.01, -k * 0.065], [0.3 + k * 0.01, -k * 0.065]);
  folk(p, 0, 0.27, -0.24, { ...STANCES.climb, mood: 'laugh' }, 0.28, true);
  const floss: Extras = { held: [null, (q) => {
    q.line(red, 0.04, [0, 0.06], [0.02, -0.14]);
    q.ball(pink, 0.03, -0.26, 0.15, 0.16);
  }] };
  folk(p, 1, -0.32, 0.02, { ...STANCES.hold, mood: 'laugh' }, 0.25, false, floss);
  folk(p, 2, 0.06, 0.06, { ...STANCES.walk }, 0.21, false, floss);
}

function duckPond(p: Pen, { look, red, gold, blue, water, wood, folk }: Fair) {
  p.ball(red, 0, -0.14, 0.4, 0.2);
  p.ball(water, 0, -0.16, 0.35, 0.155);
  for (const [k, [x, y]] of ([[-0.2, -0.19], [0.06, -0.24], [0.2, -0.13], [-0.05, -0.1]] as Dot[]).entries()) p.at(x, y, 0.13, (d) => {
    const tint = k === 3 ? blue : gold;
    d.form(tint, (c) => {
      c.moveTo(-0.5, -0.25);
      c.quadraticCurveTo(-0.2, -0.1, 0.1, -0.2);
      c.quadraticCurveTo(0.5, -0.2, 0.4, 0.1);
      c.quadraticCurveTo(0, 0.35, -0.35, 0.1);
      c.closePath();
    });
    d.ball(tint, 0.28, -0.42, 0.24);
    d.poly(red, [[0.48, -0.5], [0.72, -0.38], [0.46, -0.32]]);
    d.disc(look.ink, 0.32, -0.46, 0.045);
  }, 0, k % 2 === 1, 0.07);
  for (const [k, x, mirror] of [[0, -0.42, false], [1, 0.42, true]] as const) folk(p, k, x, 0.03, { ...STANCES.hold, hands: [[0.2, -0.74], [0.26, -0.76]] }, 0.29, mirror, { held: [null, (q) => {
    q.line(q.look.ink, 0.05, [-0.06, 0.04], [0.5, -0.4]);
    q.line(wood, 0.03, [-0.06, 0.04], [0.5, -0.4]);
    q.line(q.look.ink, 0.02, [0.5, -0.4], [0.54, 0.2]);
  }] });
  p.line(look.ink, 0.016, [-0.3, -0.62], [-0.3, -0.3]);
  p.line(look.ink, 0.016, [0.3, -0.62], [0.3, -0.3]);
  awning(p, blue, look.pale, -0.36, -0.68, 0.72, 0.09, 8);
}

/** The compass of a child: a windmill flower with a cockerel on it */
function compass(p: Pen, { look, red, gold, blue, folk }: Fair) {
  const cy = -0.3;
  p.ball(look.pale, 0, cy, 0.33);
  p.arc(blue, 0.024, 0, cy, 0.28, 0, TAU);
  for (let k = 0; k < 8; k++) {
    const angle = (k / 8) * TAU - Math.PI / 2;
    const long = k % 2 ? 0.19 : k === 0 ? 0.4 : 0.31;
    for (const side of [-1, 1]) p.poly(side < 0 ? (k % 2 ? blue : red) : k % 2 ? light(look, blue, 0.5) : gold, [[0, cy], polar(0.075, angle + side * 0.39, 0, cy), polar(long, angle, 0, cy)]);
  }
  p.ball(gold, 0, cy, 0.05);
  folk(p, 0, -0.38, 0.04, STANCES.point, 0.25);
  folk(p, 1, 0.38, 0.04, { ...STANCES.point }, 0.25, true);
}

function hammer(p: Pen, { look, red, gold, blue, wood, folk }: Fair) {
  p.box(look.pale, 0.05, -0.66, 0.13, 0.66, 0.02);
  for (let k = 0; k < 6; k++) p.flat(k % 2 ? gold : blue, 0.075, -0.6 + k * 0.095, 0.08, 0.06, 0.01);
  p.ball(red, 0.115, -0.38, 0.045);
  p.form(gold, (c) => {
    c.moveTo(0.02, -0.68);
    c.quadraticCurveTo(0.03, -0.82, 0.115, -0.84);
    c.quadraticCurveTo(0.2, -0.82, 0.21, -0.68);
    c.closePath();
  });
  p.ball(red, 0.115, -0.68, 0.025);
  p.box(red, -0.06, -0.05, 0.3, 0.06, 0.015);
  folk(p, 0, -0.26, 0.02, { hip: [0, -0.44], neck: [-0.02, -0.76], hands: [[0.04, -1.04], [0.12, -1.02]], feet: [[-0.16, 0], [0.15, 0]], mood: 'open' }, 0.36, false, { held: [null, (q) => {
    q.line(q.look.ink, 0.07, [-0.1, 0.02], [0.4, -0.12]);
    q.line(wood, 0.045, [-0.1, 0.02], [0.4, -0.12]);
    q.box(red, 0.36, -0.28, 0.18, 0.3, 0.03);
  }] });
  folk(p, 1, 0.36, 0.03, STANCES.wave, 0.24);
}

/** The biggest pumpkin, larger than its house */
function pumpkin(p: Pen, { look, red, gold, green, folk }: Fair) {
  const tint = look.single ? gold : lerpColor(gold, red, 0.45);
  for (const [x, w] of [[-0.26, 0.15], [0.26, 0.15], [-0.14, 0.17], [0.14, 0.17], [0, 0.17]] as const) p.ball(tint, x, -0.24, w, 0.25 - Math.abs(x) * 0.14);
  for (const x of [-0.07, 0.07]) p.curve(lerpColor(tint, look.ink, 0.3), 0.014, [[x, -0.42], [x * 1.7, -0.24], [x, -0.05]]);
  p.limb(green, [[0, -0.46], [0.01, -0.54], [0.08, -0.6]], [0.035, 0.028, 0.034]);
  p.form(green, (c) => leafAt(c, 0.02, -0.5, 0.22, -2.7));
  p.blob(red, [[-0.03, -0.22], [0.1, -0.26], [0.13, -0.17], [0.0, -0.13]], 0.009);
  for (const side of [-1, 1]) p.poly(red, [[0.05, -0.19], [0.05 + side * 0.13, -0.28], [0.05 + side * 0.14, -0.13]]);
  p.ball(gold, 0.05, -0.195, 0.032);
  folk(p, 0, 0.14, -0.46, { ...STANCES.wave }, 0.24);
  folk(p, 1, -0.42, 0.03, { ...STANCES.wave, mood: 'laugh' }, 0.27);
  folk(p, 2, 0.42, 0.03, STANCES.point, 0.2, true);
}

function leafAt(c: Ctx, x: number, y: number, long: number, angle: number) {
  c.moveTo(x, y);
  c.quadraticCurveTo(...polar(long * 0.6, angle - 0.6, x, y), ...polar(long, angle, x, y));
  c.quadraticCurveTo(...polar(long * 0.6, angle + 0.6, x, y), x, y);
}

/** A swing boat */
function swingBoat(p: Pen, { look, red, gold, blue, green, folk, own }: Fair) {
  for (const side of [-1, 1]) p.limb(green, [[0, -0.7], [side * 0.18, -0.35], [side * 0.32, 0]], [0.026, 0.026, 0.03]);
  p.ctx.save();
  p.ctx.translate(0, -0.7);
  p.ctx.rotate(own[0] < 0.5 ? 0.42 : -0.42);
  for (const x of [-0.24, 0.24]) {
    p.line(look.ink, 0.034, [0, 0], [x, 0.4]);
    p.line(gold, 0.018, [0, 0], [x, 0.4]);
  }
  for (const [k, x] of [-0.2, 0, 0.2].entries()) folk(p, k, x, 0.6, { ...STANCES.wave, mood: k === 1 ? 'open' : 'laugh' }, 0.24);
  p.form(red, (c) => {
    c.moveTo(-0.42, 0.36);
    c.quadraticCurveTo(-0.3, 0.45, 0, 0.45);
    c.quadraticCurveTo(0.3, 0.45, 0.42, 0.36);
    c.quadraticCurveTo(0.34, 0.62, 0, 0.63);
    c.quadraticCurveTo(-0.34, 0.62, -0.42, 0.36);
  });
  for (const x of [-0.2, 0, 0.2]) p.ball(x ? look.pale : blue, x, 0.53, 0.035);
  p.ctx.restore();
  p.ball(gold, 0, -0.7, 0.05);
}

/** Books of prizes: bears to be won */
function prizeStall(p: Pen, { look, gold, blue, pink, wood, folk, red }: Fair) {
  p.box(lerpColor(blue, look.ink, 0.4), -0.34, -0.46, 0.68, 0.46, 0.01);
  for (const [k, x] of [-0.22, 0, 0.22].entries()) p.at(x, -0.27, 0.15, (q) => {
    const tint = [pink, gold, look.pale][k];
    q.ball(tint, 0, 0.1, 0.42, 0.42);
    for (const side of [-1, 1]) q.ball(tint, side * 0.32, -0.72, 0.16);
    q.ball(tint, 0, -0.45, 0.44, 0.4);
    q.disc(look.ink, -0.15, -0.5, 0.05);
    q.disc(look.ink, 0.15, -0.5, 0.05);
    q.disc(look.ink, 0, -0.36, 0.075, 0.055);
  }, 0, false, 0.06);
  folk(p, 0, 0.12, 0.02, { ...STANCES.wave }, 0.26);
  p.box(wood, -0.38, -0.15, 0.76, 0.15, 0.01);
  for (let k = 0; k < 5; k++) p.disc(k % 2 ? gold : look.pale, -0.28 + k * 0.14, -0.075, 0.036);
  awning(p, gold, red, -0.4, -0.58, 0.8, 0.1, 8);
  folk(p, 1, -0.22, 0.06, { ...STANCES.point }, 0.26);
  folk(p, 2, 0.42, 0.05, STANCES.hold, 0.22, true, { held: [null, (q) => q.ball(red, 0.04, -0.03, 0.08)] });
}

const RIDES: readonly (readonly [(p: Pen, fair: Fair) => void, number])[] = [
  [ghostTrain, 1.16], [church, 0.86], [labyrinth, 1.0], [slideTower, 0.9], [island, 0.98], [bigTop, 0.96], [lostTooth, 1.02], [wheel, 1.02], [sausages, 0.98],
  [carousel, 0.94], [hammer, 0.88], [duckPond, 0.98], [candyFloss, 0.92], [swingBoat, 0.9], [compass, 0.94], [flyingChairs, 0.96], [pumpkin, 0.96], [prizeStall, 0.9],
];

// scheme-mode: semantic
export const villageFairPlan: PatternGenerator = {
  name: 'village-fair-plan',
  displayName: 'Village Fair Plan',
  description:
    'The map of the fair as children draw it. The ghost train is larger than the church, the way to the toilet is a labyrinth, a red cross marks the place of a lost tooth, the smoke of the sausages has contour lines of its own, and mother is a small island on a bench.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const mapScale = getParam(options, paramDefs, 'mapScale');
    const attractions = getParam(options, paramDefs, 'attractions');
    const paths = getParam(options, paramDefs, 'paths');
    const { pen, look, colors, halfX, halfY } = openStage(ctx, options, getParam(options, paramDefs, 'granularity') / mapScale, 0.47, 128, 0.0095);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    const [wide, high] = [1.08, 0.94];
    const [offX, offY] = [(slideX - 0.5) * wide, high * 0.5 + (slideY - 0.5) * 0.3];
    const grey = (level: number) => lerpColor(ink, pale, level);
    const tone = (at: number, level: number, flat: number) => (single ? grey(flat) : near(look, at, level));
    const base = {
      look,
      red: tone(6, 0.5, 0.42),
      gold: tone(44, 0.72, 0.8),
      blue: tone(212, 0.44, 0.34),
      green: tone(130, 0.46, 0.5),
      pink: tone(338, 0.7, 0.86),
      wood: single ? grey(0.62) : lerpColor(near(look, 28, 0.44), grey(0.4), 0.3),
      water: single ? grey(night ? 0.36 : 0.66) : lerpColor(near(look, 196, 0.6), pale, night ? 0 : 0.2),
    };
    const field = (roll: number) => {
      const tint = single ? grey(night ? 0.16 + roll * 0.1 : 0.92 - roll * 0.12) : near(look, pick([92, 130, 60, 160], roll), 0.6);
      return single ? tint : lerpColor(toned(look, tint, night ? 0.24 : 0.78), night ? ink : pale, night ? 0.14 : 0.16);
    };
    const road = single ? grey(night ? 0.5 : 1) : night ? lerpColor(near(look, 38, 0.6), ink, 0.42) : lerpColor(near(look, 38, 0.82), pale, 0.55);
    const roadEdge = lerpColor(road, ink, night ? 0.6 : 0.62);

    const [r0, r1] = [Math.floor((-halfY - offY) / high) - 1, Math.ceil((halfY - offY) / high) + 1];
    const shiftOf = (row: number) => offX + wrap(row, 2) * wide * 0.5;
    const cols = (row: number) => [Math.floor((-halfX - shiftOf(row)) / wide) - 1, Math.ceil((halfX - shiftOf(row)) / wide) + 1];
    // The street that runs below a row, at the place x
    const streetY = (row: number, x: number) => offY + row * high + 0.12 + Math.sin(((x - offX) / wide) * TAU * 0.5 + row * 2.1) * 0.05;

    // Fields, each in its own green
    for (let row = r0; row <= r1; row++) {
      const [c0, c1] = cols(row);
      for (let col = c0; col <= c1; col++) {
        const own = rolls(cellAt(row, col), 3);
        const left = shiftOf(row) + (col - 0.5) * wide;
        pen.form(field(own[0]), (c) => {
          for (let k = 0; k <= 8; k++) c.lineTo(left + (k / 8) * (wide + 0.01), streetY(row - 1, left + (k / 8) * wide));
          c.lineTo(left + wide + 0.01, offY + row * high + 0.24);
          c.lineTo(left, offY + row * high + 0.24);
        }, 0);
        // Tufts of grass
        for (let k = 0; k < 6; k++) {
          const [a, b] = rolls(cellAt(row, col, 10 + k), 2);
          const [x, y] = [shiftOf(row) + (col - 0.44 + a * 0.88) * wide, offY + row * high - 0.02 - b * 0.7];
          for (const lean of [-0.022, 0, 0.022]) pen.line(lerpColor(field(own[0]), base.green, 0.6), 0.011, [x + lean * 0.4, y], [x + lean, y - 0.04]);
        }
      }
    }

    // Streets: first all edges, then all surfaces, so that they join
    const streets = (trace: (c: Ctx) => void) => {
      const across = 0.15 * paths;
      pen.stroke(roadEdge, across + 0.03, trace);
      pen.stroke(road, across, trace);
      ctx.setLineDash([0.034, 0.05]);
      pen.stroke(lerpColor(road, ink, 0.5), 0.013, trace);
      ctx.setLineDash([]);
    };
    streets((c) => {
      for (let row = r0; row <= r1; row++) {
        const [c0, c1] = cols(row);
        for (let col = c0; col <= c1; col++) {
          const x = shiftOf(row) + (col + 0.5) * wide;
          for (let k = 0; k <= 12; k++) c[k ? 'lineTo' : 'moveTo'](x + (k / 12 - 1) * wide, streetY(row, x + (k / 12 - 1) * wide));
          const [top, low] = [streetY(row - 1, x), streetY(row, x)];
          const bend = (wrap(col + row, 2) ? 1 : -1) * 0.07;
          c.moveTo(x, top);
          c.bezierCurveTo(x + bend, mix(top, low, 0.33), x - bend, mix(top, low, 0.66), x, low);
        }
      }
    });

    for (let row = r0; row <= r1; row++) {
      const [c0, c1] = cols(row);
      for (let col = c0; col <= c1; col++) {
        const own = rolls(cellAt(row, col, 1), 8);
        const [x, y] = [shiftOf(row) + col * wide, offY + row * high - 0.04];
        const [ride, size] = RIDES[wrap(col + row * 7 + Math.floor(first * RIDES.length), RIDES.length)];
        const folk: Fair['folk'] = (p, k, px, py, pose, tall = 0.24, mirror = false, extra = {}) => {
          const wear = wearOf(look, crowdAt(row, col, k + 1), field(0), colors.map((color) => toned(look, color, night ? 0.56 : 0.46)));
          p.at(px, py, tall, (q) => drawPerson(q, { ...wear, hat: (['none', 'straw', 'none', 'cap', 'bobble', 'none'] as const)[wrap(k * 2 + col + row, 6)], child: tall < 0.215 }, pose, extra), 0, mirror, 0.0095 / tall);
        };
        // Trees at the corners
        const tree = (tx: number, ty: number, tall: number, tint: string) => {
          pen.box(base.wood, tx - 0.014, ty - tall * 0.4, 0.028, tall * 0.4);
          pen.form(tint, (c) => {
            for (const [dx, dy, r] of [[-0.26, -0.5, 0.24], [0.26, -0.5, 0.24], [0, -0.76, 0.28], [0, -0.5, 0.26]]) {
              c.moveTo(tx + dx * tall + r * tall, ty + dy * tall);
              c.arc(tx + dx * tall, ty + dy * tall, r * tall, 0, TAU);
            }
          });
        };
        tree(x - 0.4, y - 0.5, 0.2 + own[3] * 0.05, base.green);
        tree(x + 0.41, y - 0.53, 0.18 + own[4] * 0.06, lerpColor(base.green, base.gold, 0.35));
        if (own[0] < attractions) pen.at(x, y - 0.03, size, (p) => ride(p, { ...base, ground: field(own[1]), own: own.slice(2), folk }), 0, false, 0.0095 / size);
        else {
          for (const [dx, dy] of [[-0.22, -0.3], [0.05, -0.38], [0.26, -0.24], [-0.08, -0.12], [0.2, -0.02]]) tree(x + dx, y + dy, 0.24, dx > 0.1 ? base.green : lerpColor(base.green, ink, 0.2));
          folk(pen, 0, x - 0.26, y - 0.02, STANCES.walk);
        }
      }
      // Visitors on the street
      for (let col = c0; col <= c1; col++) for (const k of [0, 1, 2]) {
        const own = rolls(crowdAt(row, col, 20 + k), 3);
        const px = shiftOf(row) + (col - 0.42 + k * 0.33 + own[0] * 0.14) * wide;
        const wear = wearOf(look, crowdAt(row, col, 30 + k), road, colors.map((color) => toned(look, color, night ? 0.6 : 0.42)));
        const tall = [0.21, 0.23, 0.18][k];
        const balloon: Extras = { held: [null, (q) => {
          q.line(ink, 0.025, [0, 0], [0.06, -0.5]);
          q.ball([base.red, base.gold, base.blue][wrap(col, 3)], 0.07, -0.68, 0.16, 0.19);
        }] };
        pen.at(px, streetY(row, px) + 0.045, tall, (q) => drawPerson(q, { ...wear, hat: k === 1 ? 'straw' : 'none', child: k === 2 }, k === 2 ? STANCES.run : STANCES.walk, k === 1 && own[2] < 0.6 ? balloon : {}), 0, own[1] < 0.5, 0.0095 / tall);
      }
    }
    ctx.restore();
  },
};
