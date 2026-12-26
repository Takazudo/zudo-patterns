import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'patternPlay', label: 'Pattern Play', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'voyage', label: 'Voyage', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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

// ── Small helpers ─────────

type Trace = (ctx: Ctx) => void;
const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];

// ── One outline for whales and ships ─────────

/** Width of a tile and distance of the rows. The keel of a ship is at 0, 0. */
const WIDE = 2.6;

const DOWN = 2.0;

/** A smooth line through all points, as many small steps */
function run(points: readonly Dot[], steps = 5): Dot[] {
  return sampleLimb(points, [0], steps).map(([x, y]): Dot => [x, y]);
}

const moved = (points: readonly Dot[], dx: number, dy: number) => points.map(([x, y]): Dot => [x + dx, y + dy]);
const back = <T,>(points: readonly T[]) => [...points].reverse();

/**
 * From mast to mast. It is the belly of the whale above, the upper part of both
 * ships' sails, and the upper edge of the tail between them. It is the same in
 * a mirror, so every second row can swim the other way.
 */
const BOWL_HALF: readonly Dot[] = [[0, -1.8], [0.13, -1.66], [0.32, -1.46], [0.6, -1.25], [0.94, -1.12]];

const BOWL = run([...BOWL_HALF, [1.3, -1.08], ...back(BOWL_HALF).map(([x, y]): Dot => [WIDE - x, y])]);
const TIP = 15;
const [BOWL_A, BOWL_B, BOWL_C] = [BOWL.slice(0, TIP + 1), BOWL.slice(TIP, BOWL.length - TIP), BOWL.slice(BOWL.length - TIP - 1)];

/** Tip of the tail to the bow, below the tail */
const FORE = run([[0.6, -1.25], [0.68, -1.09], [0.86, -0.95], [1.06, -0.88], [1.22, -0.78]]);

/** Bow, keel and stern: the back of the whale */
const HULL = run([[1.22, -0.78], [1.1, -0.48], [0.86, -0.2], [0.46, -0.02], [0, 0.03], [-0.5, 0], [-0.82, -0.14], [-0.98, -0.42]]);

const STERN = run([[-0.98, -0.42], [-1.05, -0.74]]);
const AFT = run([[-1.05, -0.74], [-0.98, -0.88], [-0.82, -0.98], [-0.68, -1.1], [-0.6, -1.25]]);

/** Face of a whale, and the end of the one before it */
const FACE = run([[-0.98, -0.42], [-1.12, -0.33], [-1.29, -0.14], [-1.36, 0.05], [-1.3, DOWN - 1.8]]);

const SHIP: readonly Dot[] = [...BOWL_A, ...FORE, ...HULL, ...STERN, ...AFT, ...moved(BOWL_C, -WIDE, 0)];

const WHALE: readonly Dot[] = [
  ...FACE,
  ...moved(BOWL, -WIDE / 2, DOWN),
  ...back(moved(FACE, WIDE, 0)),
  ...moved(STERN, WIDE, 0),
  ...moved(AFT, WIDE, 0),
  ...back(BOWL_B),
  ...FORE,
  ...HULL,
];

const along = (points: readonly Dot[]): Trace => (c) => {
  for (const point of points) c.lineTo(...point);
  c.closePath();
};

// ── Ornament ─────────

interface Port {
  look: Look;
  red: string;
  gold: string;
  green: string;
  blue: string;
  pink: string;
  plum: string;
  wood: string;
  cream: string;
}

type Fill = (pen: Pen, a: string, b: string, port: Port) => void;
type Box = readonly [number, number, number, number];

const each = ([x0, y0, x1, y1]: Box, step: number, draw: (x: number, y: number, i: number, j: number) => void, rise = step) => {
  for (let j = 0; y0 + j * rise <= y1; j++) for (let i = 0; x0 + (i + (j % 2) / 2) * step <= x1; i++) draw(x0 + (i + (j % 2) / 2) * step, y0 + j * rise, i, j);
};

const flower = (pen: Pen, color: string, heart: string, x: number, y: number, r: number, petals = 6) => {
  for (let i = 0; i < petals; i++) pen.disc(color, ...polar(r * 0.62, (i / petals) * TAU, x, y), r * 0.44);
  pen.disc(heart, x, y, r * 0.36);
};

const star = (pen: Pen, color: string, x: number, y: number, r: number, turn = -Math.PI / 2, rim = 0) => pen.poly(color, Array.from({ length: 10 }, (_, i) => polar(i % 2 ? r * 0.45 : r, (i / 10) * TAU + turn, x, y)), rim);
const SKIN: Box = [-1.4, -1.3, 2.1, 0.95];

/** Backs of whales */
const HIDES: readonly Fill[] = [
  (pen, a, b) => each(SKIN, 0.27, (x, y, i) => pen.disc(b, x, y, i % 2 ? 0.036 : 0.056), 0.2),
  (pen, a, b) => { // Waves
    for (let j = 0; j < 14; j++) pen.stroke(b, 0.035, (c) => {
      for (let x = -1.5; x <= 2.2; x += 0.07) c.lineTo(x, -1.3 + j * 0.17 + Math.sin(x * 13) * 0.035);
    });
  },
  (pen, a, b) => each(SKIN, 0.36, (x, y, i, j) => star(pen, b, x, y, (i + j) % 3 ? 0.05 : 0.085, i), 0.24),
  (pen, a, b, { gold }) => each(SKIN, 0.38, (x, y) => flower(pen, b, gold, x, y, 0.095), 0.27),
  (pen, a, b) => { // Knitted jumper
    each(SKIN, 0.115, (x, y, i, j) => {
      const tone = j % 6 === 2 || ((i + j) % 4 === 0 && j % 6 > 3) ? b : light(pen.look, a, 0.16);
      for (const s of [-1, 1]) pen.line(tone, 0.034, [x + s * 0.04, y - 0.045], [x, y + 0.02]);
    }, 0.08);
  },
  (pen, a, b) => { // Patches with stitches
    each(SKIN, 0.44, (x, y, i, j) => {
      const tone = [b, light(pen.look, a, 0.3), deep(pen.look, a, 0.24)][(i * 2 + j) % 3];
      pen.flat(tone, x - 0.2, y - 0.14, 0.4, 0.28, 0.03);
      pen.ctx.setLineDash([0.035, 0.03]);
      pen.stroke(light(pen.look, tone, 0.5), 0.012, (c) => c.rect(x - 0.17, y - 0.11, 0.34, 0.22));
      pen.ctx.setLineDash([]);
    }, 0.3);
  },
  (pen, a, b) => each(SKIN, 0.22, (x, y) => pen.stroke(b, 0.024, (c) => {
    for (const r of [0.095, 0.05]) {
      c.moveTo(x + r, y);
      c.arc(x, y, r, 0, Math.PI);
    }
  }), 0.11),
];

const CLOTH: Box = [-1.05, -1.8, 1.2, -0.6];

/** Sails */
const SAILS: readonly Fill[] = [
  (pen, a, b) => { // Stripes that follow the wind
    for (let i = -4; i < 5; i += 2) pen.form(b, (c) => {
      const at = (k: number, y: number): Dot => [k * mix(0.03, 0.17, (y + 1.8) / 1.1), y];
      c.moveTo(...at(i, -1.8));
      c.quadraticCurveTo(at(i, -1.2)[0] - 0.03, -1.2, ...at(i, -0.6));
      c.lineTo(...at(i + 1, -0.6));
      c.quadraticCurveTo(at(i + 1, -1.2)[0] - 0.03, -1.2, ...at(i + 1, -1.8));
    }, 0);
  },
  (pen, a, b) => { // Battens
    for (let j = 0; j < 7; j++) {
      const y = -1.66 + j * 0.155;
      if (j % 2) pen.flat(b, -1.2, y, 2.4, 0.155);
      pen.curve(deep(pen.look, b, 0.4), 0.024, [[-1.1, y + 0.05], [0, y - 0.01], [1.2, y + 0.05]]);
    }
  },
  (pen, a, b, { gold, red, green }) => { // Mended many times
    each(CLOTH, 0.36, (x, y, i, j) => pen.box([a, b, light(pen.look, gold, 0.4), light(pen.look, green, 0.45), light(pen.look, red, 0.45)][(i * 3 + j * 2) % 5], x - 0.18, y - 0.13, 0.36, 0.26, 0, 0.014), 0.26);
  },
  (pen, a, b, { gold }) => { // Sun with rays
    for (let i = 0; i < 16; i++) pen.facet(i % 2 ? b : light(pen.look, b, 0.35), [0, -1.1], polar(1.6, (i / 16) * TAU, 0, -1.1), polar(1.6, ((i + 0.5) / 16) * TAU, 0, -1.1));
    pen.ball(gold, 0, -1.1, 0.23, undefined, 0, 0.022);
    for (const s of [-1, 1]) pen.disc(pen.look.ink, s * 0.08, -1.13, 0.022, 0.03);
    pen.arc(pen.look.ink, 0.02, 0, -1.09, 0.08, 0.4, Math.PI - 0.4);
  },
  (pen, a, b) => { // Checks
    each(CLOTH, 0.32, (x, y) => pen.flat(b, x - 0.08, y - 0.08, 0.16, 0.16), 0.16);
  },
  (pen, a, b) => { // A fish as crest
    for (const y of [-1.5, -0.74]) pen.flat(b, -1.2, y, 2.5, 0.09);
    pen.at(0, -1.06, 1, (p) => {
      p.poly(b, [[0.16, 0], [0.34, -0.13], [0.3, 0], [0.34, 0.13]], 0.018);
      p.blob(b, [[-0.3, 0.01], [-0.1, -0.15], [0.14, -0.07], [0.22, 0], [0.14, 0.08], [-0.1, 0.16]], 0.018);
      p.disc(p.look.pale, -0.17, -0.02, 0.032);
      for (const x of [-0.04, 0.06]) p.arc(p.look.pale, 0.018, x - 0.05, 0, 0.08, -0.8, 0.8);
    });
  },
  (pen, a, b, { gold }) => { // Tiny flowers
    each(CLOTH, 0.25, (x, y, i, j) => flower(pen, (i + j) % 2 ? b : light(pen.look, b, 0.4), gold, x, y, 0.06, 5), 0.19);
  },
];

// ── People on board ─────────

type Job = 'fish' | 'watch' | 'steer' | 'cook' | 'wave' | 'play' | 'scrub';

/** A sailor behind the rail; the pen stands on the deck. The person is about 0.42 high. */
function sailor(pen: Pen, wear: Wear, job: Job, port: Port) {
  const { look, gold, wood, cream, red } = port;
  const hand = (x: number, y: number, from: Dot = [0.04, -0.2], side = 1) => {
    pen.limb(wear.top, [from, elbow(from, [x, y], 0.09, 0.09, side)], [0.026, 0.024], 0.014);
    pen.limb(wear.skin, [elbow(from, [x, y], 0.09, 0.09, side), [x, y]], [0.02, 0.022], 0.014);
  };
  pen.form(wear.top, (c) => {
    c.moveTo(-0.075, 0.06);
    c.quadraticCurveTo(-0.09, -0.21, 0, -0.23);
    c.quadraticCurveTo(0.09, -0.21, 0.075, 0.06);
    c.closePath();
  }, 0.016);
  for (const y of [-0.15, -0.09, -0.03]) pen.line(wear.trim, 0.016, [-0.068, y], [0.068, y]);
  pen.at(0, -0.31, 0.092, (head) => drawHead(head, wear, job === 'wave' || job === 'play' ? 0 : 1, job === 'play' ? 'laugh' : 'smile'), 0, false, 0.14);
  if (job === 'fish') {
    hand(0.15, -0.16);
    pen.curve(look.ink, 0.022, [[0.1, -0.13], [0.34, -0.36], [0.52, -0.4]]);
    pen.curve(wood, 0.012, [[0.1, -0.13], [0.34, -0.36], [0.52, -0.4]]);
  } else if (job === 'watch') {
    hand(0.13, -0.29);
    pen.limb(gold, [[0.1, -0.31], [0.32, -0.36]], [0.018, 0.032], 0.014);
  } else if (job === 'steer') {
    pen.at(0.18, -0.13, 1, (wheel) => {
      for (let i = 0; i < 4; i++) wheel.line(wood, 0.02, polar(0.13, (i / 4) * Math.PI), polar(-0.13, (i / 4) * Math.PI));
      wheel.arc(look.ink, 0.04, 0, 0, 0.09, 0, TAU);
      wheel.arc(wood, 0.024, 0, 0, 0.09, 0, TAU);
    });
    hand(0.14, -0.2);
  } else if (job === 'cook') {
    pen.box(lerpColor(look.ink, look.pale, 0.5), 0.1, -0.12, 0.2, 0.18, 0.03, 0.016);
    pen.disc(cream, 0.2, -0.12, 0.09, 0.02);
    for (const x of [0.16, 0.24]) pen.curve(look.pale, 0.014, [[x, -0.16], [x + 0.02, -0.21], [x - 0.01, -0.26], [x + 0.02, -0.31]]);
    hand(0.17, -0.19);
  } else if (job === 'wave') {
    hand(0.16, -0.38, [0.05, -0.19], -1);
    hand(-0.13, -0.08, [-0.05, -0.19], 1);
  } else if (job === 'play') { // Squeeze box
    for (let i = 0; i < 6; i++) pen.box(i % 2 ? cream : red, -0.1 + i * 0.034, -0.17 - Math.sin((i / 5) * Math.PI) * 0.02, 0.034, 0.12, 0, 0.01);
    for (const s of [-1, 1]) pen.box(wood, s * 0.125 - 0.022, -0.18, 0.044, 0.14, 0.01, 0.014);
    for (const s of [-1, 1]) pen.ball(wear.skin, s * 0.15, -0.11, 0.022, undefined, 0, 0.012);
  } else { // Scrubs the rail
    hand(0.2, -0.04);
    pen.box(gold, 0.15, -0.04, 0.12, 0.045, 0.01, 0.014);
  }
}

// ── Ships ─────────

interface Craft {
  sail: string;
  mark: string;
  hull: string;
  trim: string;
  cloth: number;
  build: number;
  plain: boolean;
  crew: readonly { wear: Wear; job: Job; x: number }[];
  cat: boolean;
}

const deckAt = (x: number) => -0.6 + 0.13 * Math.max(0, 1 - ((x - 0.05) / 0.95) ** 2) * -1 + 0.24 * (1 - Math.min(1, Math.abs(x) / 1.1) ** 2);

const railOf = (more = 0): Dot[] => Array.from({ length: 15 }, (_, i) => {
  const x = -1.12 + (i / 14) * 2.42;
  return [x, deckAt(x) - more];
});

function drawShip(pen: Pen, { sail, mark, hull, trim, cloth, build, plain, crew, cat }: Craft, port: Port) {
  const { look, wood, cream, gold, red, green, pink } = port;
  const outline = along(SHIP);
  pen.ctx.save();
  pen.ctx.beginPath();
  outline(pen.ctx);
  pen.ctx.clip();
  // Air behind the crew, then three groups of sails
  pen.flat(lerpColor(sail, look.ink, 0.42), -1.2, -1.9, 2.6, 2);
  const canvas = (points: readonly Dot[], color: string, draw?: () => void) => {
    const trace = (c: Ctx) => traceSmooth(c, points);
    pen.form(color, trace, 0.026);
    pen.clip(trace, () => draw?.());
  };
  const fill = () => {
    if (!plain) SAILS[cloth](pen, sail, mark, port);
  };
  const soft = lerpColor(sail, mark, 0.32);
  canvas([[0.36, -1.62], [0.6, -1.32], [0.82, -1.0], [1.3, -0.78], [0.86, -0.72], [0.42, -0.74], [0.5, -1.1]], soft, () => {
    for (let i = 0; i < 4; i++) pen.curve(deep(look, soft, 0.18), 0.014, [[0.4, -0.8 - i * 0.16], [0.7, -0.86 - i * 0.11], [1.1, -0.84 - i * 0.05]]);
  });
  canvas([[-0.36, -1.62], [-0.64, -1.3], [-0.78, -1.04], [-1.12, -0.82], [-0.84, -0.7], [-0.42, -0.76], [-0.5, -1.1]], soft, () => {
    for (let i = 0; i < 4; i++) pen.curve(deep(look, soft, 0.18), 0.014, [[-0.4, -0.8 - i * 0.16], [-0.7, -0.86 - i * 0.11], [-1.1, -0.84 - i * 0.05]]);
  });
  canvas([[0, -1.96], [0.42, -1.5], [0.56, -1.2], [0.58, -0.88], [0.5, -0.76], [0, -0.7], [-0.5, -0.76], [-0.58, -0.88], [-0.56, -1.2], [-0.42, -1.5]], sail, () => {
    fill();
    pen.disc(withAlpha(look.ink, 0.12), 0.62, -1.1, 0.26, 0.7);
  });
  pen.curve(wood, 0.032, [[-0.6, -1.23], [0, -1.27], [0.6, -1.23]]);
  pen.line(look.ink, 0.05, [0, -0.72], [0, -0.3]);
  pen.line(wood, 0.028, [0, -0.72], [0, -0.3]);
  // Shrouds
  for (const s of [-1, 1]) for (const k of [0, 1]) pen.line(withAlpha(look.ink, 0.6), 0.011, [s * 0.5, -0.8], [s * (0.72 + k * 0.14), -0.42]);
  for (const { wear, job, x } of crew) pen.at(x, deckAt(x) + 0.06, 1, (p) => sailor(p, wear, job, port), 0, x > 0.4 && job !== 'fish');
  if (cat) pen.at(-0.5, deckAt(-0.5) + 0.02, 0.22, (p) => { // Ship's cat
    p.curve(look.ink, 0.12, [[0.3, -0.1], [0.66, -0.2], [0.6, -0.6]]);
    p.blob(look.ink, [[-0.34, 0.1], [-0.28, -0.5], [0, -0.7], [0.3, -0.4], [0.38, 0.1]], 0);
    p.ball(look.ink, -0.08, -0.82, 0.3, 0.26, 0, 0);
    for (const s of [-1, 1]) p.facet(look.ink, [-0.08 + s * 0.06, -1.0], [-0.08 + s * 0.28, -1.2], [-0.08 + s * 0.3, -0.84]);
    for (const s of [-1, 1]) p.disc(gold, -0.08 + s * 0.12, -0.84, 0.06, 0.07);
  });
  // Hull
  const body = (c: Ctx) => {
    for (const point of railOf()) c.lineTo(...point);
    c.lineTo(1.4, 0.1);
    c.lineTo(-1.3, 0.1);
    c.closePath();
  };
  pen.form(hull, body, 0.026);
  pen.clip(body, () => {
    const dark = deep(look, hull, 0.3);
    if (build !== 4) for (const k of [0.13, 0.25, 0.36, 0.46]) pen.curve(dark, 0.013, railOf(-k));
    if (build === 0) { // Portholes
      for (let i = 0; i < 6; i++) {
        const x = -0.72 + i * 0.29;
        pen.ball(trim, x, deckAt(x) + 0.18, 0.07, undefined, 0, 0.018);
        pen.ball(light(look, port.blue, 0.5), x, deckAt(x) + 0.18, 0.042, undefined, 0, 0.01);
      }
    } else if (build === 1) { // Round shields
      for (let i = 0; i < 9; i++) {
        const x = -0.84 + i * 0.22;
        const y = deckAt(x) + 0.12;
        pen.ball([trim, cream, gold][i % 3], x, y, 0.1, undefined, 0, 0.02);
        const second = [red, green, red][i % 3];
        for (const turn of [0, Math.PI]) pen.form(second, (c) => {
          c.moveTo(x, y);
          c.arc(x, y, 0.09, turn, turn + Math.PI / 2);
          c.closePath();
        }, 0);
        pen.ball(trim, x, y, 0.026, undefined, 0, 0.012);
      }
    } else if (build === 2) { // Windows with flower boxes
      for (let i = 0; i < 4; i++) {
        const x = -0.6 + i * 0.4;
        const y = deckAt(x) + 0.09;
        pen.box(gold, x - 0.08, y, 0.16, 0.14, 0.02, 0.018);
        pen.line(look.ink, 0.012, [x, y], [x, y + 0.14]);
        pen.line(look.ink, 0.012, [x - 0.08, y + 0.07], [x + 0.08, y + 0.07]);
        pen.box(wood, x - 0.1, y + 0.13, 0.2, 0.05, 0.01, 0.014);
        for (const dx of [-0.06, 0, 0.06]) flower(pen, dx ? pink : red, gold, x + dx, y + 0.12, 0.034, 5);
      }
    } else if (build === 3) { // Band of waves
      pen.stroke(trim, 0.17, (c) => traceSmooth(c, railOf(-0.17), false));
      for (let i = 0; i < 13; i++) {
        const x = -0.98 + i * 0.17;
        pen.arc(cream, 0.022, x, deckAt(x) + 0.2, 0.062, Math.PI, 0);
        pen.disc(cream, x, deckAt(x) + 0.19, 0.016);
      }
    } else { // Folded from paper
      pen.facet(light(look, hull, 0.4), [-1.2, -0.8], [0, -0.42], [0, 0.1], [-1, 0.1]);
      pen.facet(deep(look, hull, 0.14), [0, -0.42], [1.4, -0.9], [0.9, 0.1], [0, 0.1]);
      pen.line(dark, 0.016, [0, -0.42], [0, 0.1]);
      for (let i = 0; i < 6; i++) pen.line(dark, 0.013, [-0.84 + i * 0.03, -0.4 + i * 0.07], [-0.14, -0.33 + i * 0.07]);
      for (let i = 0; i < 5; i++) pen.line(dark, 0.013, [0.14, -0.33 + i * 0.07], [0.82 - i * 0.06, -0.42 + i * 0.07]);
    }
    pen.flat(withAlpha(look.ink, 0.16), -1.3, -0.1, 2.6, 0.2);
  });
  pen.stroke(deep(look, trim, 0.7), 0.085, (c) => traceSmooth(c, railOf(), false));
  pen.stroke(trim, 0.052, (c) => traceSmooth(c, railOf(), false));
  pen.ctx.restore();
}

// ── Whales ─────────

interface Beast {
  skin: string;
  mark: string;
  belly: string;
  hide: number;
  plain: boolean;
  mood: number;
  /** Bow tie, glasses, barnacles, scarf, plaster, sleeping mask, sea stars, moustache */
  gear: number;
  eats: boolean;
}

function drawWhale(pen: Pen, { skin, mark, belly, hide, plain, mood, gear, eats }: Beast, port: Port) {
  const { look, red, gold, blue, pink, cream, green } = port;
  const outline = along(WHALE);
  pen.ctx.save();
  pen.ctx.beginPath();
  outline(pen.ctx);
  pen.ctx.clip();
  pen.flat(skin, -1.6, -1.5, 4, 2.7);
  if (!plain) HIDES[hide](pen, skin, mark, port);
  // Calm skin where the face is
  pen.blob(skin, [[-1.5, -0.5], [-0.86, -0.4], [-0.5, 0.02], [-0.42, 0.4], [-0.8, 0.7], [-1.6, 0.4]], 0);
  // Belly with its grooves
  const throat: Dot[] = [[-1.42, 0.3], [-1.1, 0.44], [-0.72, 0.5], [-0.3, 0.52], [0.2, 0.52], [0.7, 0.42], [1.14, 0.16]];
  const under = (c: Ctx) => {
    traceSmooth(c, throat, false);
    c.lineTo(1.4, 1.1);
    c.lineTo(-1.5, 1.1);
    c.closePath();
  };
  pen.form(belly, under, 0.022);
  pen.clip(under, () => {
    for (let i = 1; i < 6; i++) pen.curve(deep(look, belly, 0.26), 0.018, throat.map(([x, y]): Dot => [x * (1 - i * 0.05), y + i * 0.085]));
  });
  pen.stroke(withAlpha(look.ink, 0.14), 0.14, (c) => moved(BOWL, -WIDE / 2, DOWN).forEach((point) => c.lineTo(...point)));
  // Tail
  pen.curve(deep(look, skin, 0.4), 0.022, [[1.4, -0.86], [1.38, -0.98], [1.3, -1.08]]);
  for (const s of [-1, 1]) pen.curve(deep(look, skin, 0.4), 0.016, [[1.4 + s * 0.08, -0.92], [1.4 + s * 0.28, -1.03], [1.4 + s * 0.46, -1.12]]);
  // Flipper
  const fin: Dot[] = [[-0.34, 0.34], [-0.1, 0.3], [0.16, 0.44], [0.34, 0.68], [0.1, 0.68], [-0.2, 0.56]];
  pen.blob(deep(look, skin, 0.2), fin);
  pen.curve(deep(look, skin, 0.5), 0.014, [[-0.02, 0.44], [0.12, 0.52], [0.22, 0.62]]);
  // Face: the mouth runs into the throat
  const line = distinct(skin, [look.ink, look.pale], 100);
  const [ex, ey] = [-0.86, 0.13];
  pen.disc(lerpColor(skin, pink, 0.6), ex + 0.17, ey + 0.17, 0.085, 0.055);
  if (mood === 0 || gear === 5) pen.arc(line, 0.032, ex, ey - 0.02, 0.075, 0.15, Math.PI - 0.15);
  else if (mood === 1) pen.arc(line, 0.032, ex, ey + 0.04, 0.075, Math.PI + 0.15, -0.15);
  else {
    pen.ball(look.pale, ex, ey, 0.088, 0.096, 0, 0.022);
    pen.disc(look.ink, ex - 0.018, ey + 0.01, 0.05, 0.06);
    pen.disc(look.pale, ex - 0.036, ey - 0.02, 0.018);
    pen.curve(line, 0.022, [[ex - 0.09, ey - 0.13], [ex, ey - 0.16], [ex + 0.09, ey - 0.12]]);
  }
  pen.curve(line, 0.03, [[-0.72, 0.49], [-0.64, 0.45], [-0.6, 0.38]]);
  if (eats) { // Soup from above
    pen.blob(deep(look, red, 0.6), [[-1.36, 0.27], [-1.14, 0.3], [-0.98, 0.44], [-1.1, 0.52], [-1.32, 0.42]], 0.02);
    pen.blob(red, [[-1.24, 0.42], [-1.1, 0.4], [-1.02, 0.46], [-1.14, 0.51]], 0);
  }
  // What it wears
  if (gear === 0) pen.at(-0.76, 0.66, 1, (p) => {
    for (const s of [-1, 1]) {
      p.blob(red, [[0, 0], [s * 0.15, -0.13], [s * 0.27, -0.11], [s * 0.26, 0.12], [s * 0.14, 0.12]]);
      for (const [x, y] of [[0.14, -0.03], [0.2, 0.05]]) p.disc(cream, s * x, y, 0.02);
    }
    p.ball(red, 0, 0, 0.055, 0.065);
  }, 0.24);
  else if (gear === 1) {
    pen.stroke(look.ink, 0.05, (c) => c.arc(ex, ey, 0.14, 0, TAU));
    pen.stroke(gold, 0.028, (c) => c.arc(ex, ey, 0.14, 0, TAU));
    pen.curve(gold, 0.026, [[ex + 0.14, ey], [ex + 0.36, ey - 0.03], [ex + 0.46, ey + 0.04]]);
    pen.curve(gold, 0.026, [[ex - 0.14, ey], [ex - 0.26, ey - 0.02], [ex - 0.36, ey + 0.02]]);
  } else if (gear === 2) for (const [x, y, r] of [[-1.12, -0.14, 0.055], [-1.0, -0.22, 0.045], [-1.2, 0.0, 0.04], [-0.98, -0.09, 0.035], [0.98, -0.22, 0.05], [1.1, -0.34, 0.04]]) {
    pen.ball(cream, x, y, r, undefined, 0, 0.018);
    pen.disc(deep(look, cream, 0.55), x, y, r * 0.42);
  } else if (gear === 3) { // Scarf round the tail
    pen.limb(red, [[1.0, -0.42], [1.24, -0.36], [1.7, -0.46]], [0.065, 0.075, 0.065]);
    for (let i = 0; i < 6; i++) pen.line(cream, 0.028, [1.04 + i * 0.1, -0.44 + Math.sin(i) * 0.01], [1.05 + i * 0.1, -0.33]);
    pen.poly(red, [[1.06, -0.36], [1.2, -0.33], [1.16, -0.06], [1.0, -0.1]]);
    pen.line(cream, 0.028, [1.03, -0.18], [1.17, -0.15]);
  } else if (gear === 4) for (const turn of [0.6, -0.9]) pen.at(-0.42, -0.0 + 0.16, 1, (p) => {
    p.box(cream, -0.13, -0.045, 0.26, 0.09, 0.04, 0.018);
    for (const x of [-0.08, 0.08]) p.disc(deep(look, cream, 0.35), x, 0, 0.012);
  }, turn);
  else if (gear === 5) {
    pen.line(look.ink, 0.045, [-1.4, 0.02], [-0.4, 0.16]);
    pen.box(blue, ex - 0.15, ey - 0.1, 0.3, 0.17, 0.08);
    for (let i = 0; i < 3; i++) pen.disc(gold, ex - 0.08 + i * 0.08, ey - 0.02, 0.018);
  } else if (gear === 6) for (const [x, y, r, tone] of [[-0.46, 0.2, 0.11, red], [0.92, 0.0, 0.1, gold], [-1.02, -0.18, 0.08, gold]] as const) star(pen, tone, x, y, r, 0.2 + x, 0.02);
  else if (gear === 7) for (const s of [-1, 1]) pen.form(look.ink, (c) => {
    const x = -0.96;
    c.moveTo(x, 0.36);
    c.bezierCurveTo(x + s * 0.1, 0.29, x + s * 0.16, 0.48, x + s * 0.27, 0.38);
    c.bezierCurveTo(x + s * 0.25, 0.54, x + s * 0.08, 0.52, x, 0.43);
  }, 0.018, look.pale);
  if (gear !== 3 && mood === 2) { // A ribbon round the tail for the parade
    pen.limb(green, [[1.02, -0.5], [1.3, -0.45], [1.66, -0.52]], [0.035, 0.04, 0.035]);
    for (const s of [-1, 1]) pen.blob(green, [[1.32, -0.47], [1.32 + s * 0.12, -0.58], [1.32 + s * 0.2, -0.5], [1.32 + s * 0.12, -0.4]], 0.02);
    pen.ball(gold, 1.32, -0.47, 0.035, undefined, 0, 0.018);
  }
  pen.ctx.restore();
}

/** Water from the blowhole, over the edge of the tile */
function spout(pen: Pen, water: string, edge: string) {
  const jets: readonly (readonly Dot[])[] = [
    [[-1.07, -0.41], [-1.1, -0.58], [-1.2, -0.68], [-1.31, -0.62], [-1.34, -0.5]],
    [[-1.05, -0.41], [-1.05, -0.62], [-0.97, -0.74], [-0.86, -0.72], [-0.81, -0.62]],
  ];
  for (const [color, more] of [[edge, 0.022], [water, 0]] as const) for (const jet of jets) pen.limb(color, jet, [0.022, 0.03, 0.036, 0.034, 0.02].map((w) => w + more), 0);
  for (const [x, y] of [[-1.37, -0.38], [-1.08, -0.82], [-0.78, -0.5]]) pen.ball(water, x, y, 0.022, 0.032, 0, 0.022);
}

const JOBS: readonly (readonly (readonly [Job, number])[])[] = [
  [['fish', 0.62], ['steer', -0.78]],
  [['cook', -0.72], ['watch', 0.3]],
  [['play', -0.32], ['wave', 0.4]],
  [['watch', 0.62], ['scrub', -0.3], ['steer', -0.82]],
  [['wave', -0.62], ['fish', 0.5]],
  [['cook', -0.7], ['fish', 0.66]],
];

// scheme-mode: semantic
export const whaleAndShipTiles: PatternGenerator = {
  name: 'whale-and-ship-tiles',
  displayName: 'Whale and Ship Tiles',
  description:
    'Whales and sailing ships fit into each other without a gap: every keel lies on the back of a whale, and every tail stands between two sails. Sailors fish, a cook feeds both, and one whale wears a bow tie.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const patternPlay = getParam(options, paramDefs, 'patternPlay');
    const voyage = getParam(options, paramDefs, 'voyage');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.262 * tileSize, 50);
    const scene = rolls(forkRand(rand), 8);
    const tileAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.028);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const at = (hue: number, level: number) => near(look, hue, level);
    const port: Port = {
      look,
      red: at(4, 0.5),
      gold: at(46, 0.74),
      green: at(140, 0.45),
      blue: at(212, 0.5),
      pink: at(350, 0.68),
      plum: at(285, 0.42),
      wood: at(24, 0.38),
      cream: lerpColor(pale, at(46, 0.8), 0.14),
    };
    // Whales are deep and cool, ships light and warm, so both outlines read from far away
    const skins = single
      ? [0.3, 0.42, 0.24, 0.36].map((level) => lerpColor(ink, pale, level))
      : [at(212, 0.36), at(185, 0.4), at(275, 0.38), at(225, 0.27), at(155, 0.36), lerpColor(ink, pale, 0.42)];
    const sails = single
      ? [0.94, 0.82, 1, 0.88].map((level) => lerpColor(ink, pale, level))
      : [port.cream, light(look, at(46, 0.8), 0.4), pale, light(look, at(12, 0.7), 0.5), port.cream, light(look, at(150, 0.7), 0.62)];
    const marks = single ? [0.6, 0.68, 0.55].map((level) => lerpColor(ink, pale, level)) : [port.red, port.gold, at(18, 0.6), port.green, at(212, 0.55), port.pink];
    const hulls = single ? [0.62, 0.72, 0.55].map((level) => lerpColor(ink, pale, level)) : [at(18, 0.42), port.red, at(40, 0.58), at(24, 0.34), port.green, at(8, 0.62)];

    const [slideX, slideY] = [(scene[0] - 0.5) * WIDE, (scene[1] - 0.5) * DOWN];
    const lines: [number, number, boolean][] = [];
    const spouts: [number, number, boolean][] = [];
    const [first, last] = [Math.floor((-halfY - slideY - 1) / DOWN), Math.ceil((halfY - slideY + 1.9) / DOWN)];
    for (let row = first; row <= last; row++) {
      const mirror = wrapIndex(row, 2) === 1;
      const y = row * DOWN + slideY;
      // Every row stands half a tile further
      const shift = slideX + (wrapIndex(row, 2) * WIDE) / 2;
      for (let col = Math.floor((-halfX - shift) / WIDE) - 1; (col - 1) * WIDE + shift < halfX; col++) {
        const x = shift + col * WIDE;
        const reach = (from: number, to: number) => (mirror ? x - to < halfX && x - from > -halfX : x + from < halfX && x + to > -halfX);
        const own = rolls(tileAt(row, col), 14);
        const n = col * 2 + row * 3;
        if (reach(-1.1, 1.26) && y > -halfY - 0.1 && y - 1.85 < halfY) {
          const sail = nth(sails, n + scene[2] * 12);
          const hull = nth(hulls, col + row * 2 + scene[3] * 12);
          const mark = distinct(sail, [nth(marks, col * 2 + row + scene[4] * 12), ...marks, ink], 80);
          const trim = distinct(hull, [port.cream, port.gold, port.red, ink], 90);
          const party = nth(JOBS, n + scene[5] * 6);
          const crew = party.map(([job, place], k): { wear: Wear; job: Job; x: number } => {
            const wear = wearOf(look, wearAt(row, col, k), lerpColor(sail, ink, 0.42));
            const hat = job === 'cook' ? 'baker' : (['cap', 'bobble', 'band', 'none', 'cap'] as const)[wrapIndex(n + k * 2, 5)];
            return { wear: { ...wear, hat, hatColor: job === 'cook' ? pale : wear.hatColor, style: wear.style === 6 && k ? 7 : wear.style }, job, x: place };
          }).filter((_, k) => own[k] < voyage * 1.2);
          pen.at(x, y, 1, (p) => drawShip(p, {
            sail,
            mark,
            hull,
            trim,
            cloth: wrapIndex(col * 3 + row * 2 + Math.floor(scene[6] * 7), SAILS.length),
            build: wrapIndex(col + row * 2 + Math.floor(scene[7] * 5), 5),
            plain: own[4] > patternPlay * 1.15,
            crew,
            cat: own[5] < voyage * 0.5 && !party.some(([, place]) => place < -0.25 && place > -0.7),
          }, port), 0, mirror);
          lines.push([x, y, mirror]);
        }
        if (reach(-1.42, 2.05) && y + 0.95 > -halfY && y - 1.3 < halfY) {
          const skin = nth(skins, col * 3 + row * 2 + scene[2] * 12);
          const cook = nth(JOBS, n + scene[5] * 6)[0][0] === 'cook' && own[0] < voyage * 1.2;
          const dressed = own[7] < voyage * 1.1;
          pen.at(x, y, 1, (p) => drawWhale(p, {
            skin,
            mark: distinct(skin, [nth([light(look, skin, 0.4), port.gold, port.pink, light(look, skin, 0.62), port.blue], n + own[8] * 2), pale], 70),
            belly: light(look, lerpColor(skin, port.cream, 0.4), 0.52),
            hide: wrapIndex(col * 2 + row * 3 + Math.floor(scene[6] * 7), HIDES.length),
            plain: own[9] > patternPlay,
            mood: Math.floor(own[10] * 5),
            gear: dressed ? wrapIndex(col * 3 + row * 5 + Math.floor(scene[7] * 8), 8) : 8,
            eats: cook,
          }, port), 0, mirror);
          if (own[11] < voyage * 0.75) spouts.push([x, y, mirror]);
        }
      }
    }
    // Every line of the plane belongs to one ship or to one face
    const bold = Math.max(0.05, 1.5 / unit);
    for (const [x, y, mirror] of lines) pen.at(x, y, 1, (p) => {
      p.stroke(ink, bold, along(SHIP));
      p.stroke(ink, bold, (c) => FACE.forEach((point) => c.lineTo(...point)));
      p.stroke(ink, bold, (c) => BOWL_B.forEach((point) => c.lineTo(...point)));
    }, 0, mirror);
    const water = night ? lerpColor(at(195, 0.7), pale, 0.4) : lerpColor(pale, at(200, 0.6), 0.25);
    for (const [x, y, mirror] of spouts) pen.at(x, y, 1, (p) => spout(p, water, ink), 0, mirror);
    ctx.restore();
  },
};
