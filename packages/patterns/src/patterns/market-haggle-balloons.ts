import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'balloonSize', label: 'Balloon Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bargaining', label: 'Bargaining', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'stalls', label: 'Stalls', min: 0.1, max: 1, step: 0.05, defaultValue: 0.75 },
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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86', '#7d4e37'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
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

type Paint = string | CanvasGradient;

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
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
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
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: Paint, ...points: Dot[]) {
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
    const trace = (more: number) => {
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
    if (rim > 0) {
      ctx.fillStyle = deep(look, color, 0.72);
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = color;
    trace(0);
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

// ── People, one unit tall, feet at y = 0, turned to the right ─────────

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

type Hat = 'none' | 'cap' | 'bobble' | 'brim' | 'band' | 'helmet' | 'scarf' | 'turban' | 'straw' | 'chef' | 'topper' | 'beret' | 'crown' | 'hood' | 'tarboosh';

type Mood = 'smile' | 'blow' | 'sleep' | 'wow' | 'sing' | 'grim';

interface Outfit {
  skin: string;
  hair: string;
  top: string;
  low: string;
  shoe: string;
  hat: string;
  trim: string;
  /** Hair, 0 to 6 */
  style: number;
  cap: Hat;
  dress: 'trousers' | 'skirt' | 'robe';
  /** Stripes on the shirt */
  striped: boolean;
}

function outfitOf(look: Look, rand: Rand, ground: string, hats: readonly Hat[] = ['none'], colors: readonly string[] = look.brights): Outfit {
  const [skinRoll, hairRoll, topRoll, lowRoll, shoeRoll, hatRoll, style, dress, capRoll, stripes] = rolls(rand, 10);
  const skin = distinct(ground, [pick(look.skins, skinRoll), ...look.skins], 45);
  const seen = (list: readonly string[]) => [...list.filter((color) => contrastRatio(color, ground) > 1.25), look.ink, look.pale];
  const top = distinct(skin, seen([pick(colors, topRoll), ...colors]), 85);
  const low = distinct(top, seen([pick(colors, lowRoll), look.ink, ...colors]), 85);
  const hair = distinct(skin, [pick(look.hairs, hairRoll), ...look.hairs, look.ink], 60);
  return {
    skin,
    hair,
    top,
    low,
    shoe: distinct(ground, [shoeRoll < 0.5 ? look.ink : top, look.ink, look.pale], 70),
    hat: distinct(hair, [pick(colors, hatRoll), ...colors, look.pale], 85),
    trim: distinct(top, [look.pale, low, look.ink], 80),
    style: Math.floor(style * 7),
    cap: pick(hats, capRoll),
    dress: dress < 0.36 ? 'skirt' : 'trousers',
    striped: stripes < 0.3,
  };
}

/** A head of radius one, looking to the right */
function drawHead(pen: Pen, { skin, hair, hat, trim, style, cap }: Outfit, mood: Mood) {
  const { look } = pen;
  const feature = lerpColor(skin, look.ink, 0.88);
  const hidden = cap === 'scarf' || cap === 'hood' || cap === 'turban';
  if (!hidden) {
    if (style === 1 || style === 6) pen.blob(hair, style === 1 ? [[-0.2, -1.1], [-1.05, -0.7], [-1.35, 0.2], [-1.25, 1.3], [-0.6, 1.4], [0, 0.8]] : [[-0.2, -1.1], [-1.05, -0.7], [-1.22, 0.2], [-1.05, 0.85], [-0.4, 0.92], [0, 0.6]]);
    if (style === 2) pen.ball(hair, -0.78, cap === 'none' ? -0.95 : 0.1, 0.46);
    if (style === 4) pen.limb(hair, [[-0.8, -0.4], [-1.5, -0.1], [-1.5, 0.7]], [0.32, 0.34, 0.12]);
  }
  pen.ball(skin, 0, 0, 0.98, 1);
  if (!hidden) {
    if (style === 5) {
      // A beard and little hair
      pen.form(hair, (c) => {
        c.moveTo(-0.62, 0.0);
        c.bezierCurveTo(-0.8, 0.9, -0.1, 1.42, 0.5, 1.24);
        c.bezierCurveTo(0.95, 1.1, 1.05, 0.7, 0.9, 0.36);
        c.quadraticCurveTo(0.4, 0.2, -0.05, 0.42);
        c.quadraticCurveTo(-0.3, 0.3, -0.62, 0.0);
      });
      pen.form(hair, (c) => {
        c.moveTo(-0.5, 0.15);
        c.quadraticCurveTo(-1.15, 0.2, -0.98, -0.42);
        c.quadraticCurveTo(-0.7, -0.6, -0.5, -0.3);
        c.closePath();
      });
    } else {
      pen.form(hair, (c) => {
        c.moveTo(0.86, -0.5);
        c.quadraticCurveTo(0.2, -0.42, -0.12, -0.3);
        c.quadraticCurveTo(-0.2, 0.05, -0.42, 0.25);
        c.quadraticCurveTo(-0.6, 0.6, -0.78, 0.62);
        c.quadraticCurveTo(-1.2, 0.1, -0.98, -0.5);
        c.quadraticCurveTo(-0.6, -1.2, 0.08, -1.13);
        c.quadraticCurveTo(0.7, -1.05, 0.86, -0.5);
      });
      if (style === 3 && cap === 'none') for (const [x, y] of [[-0.85, -0.3], [-0.6, -0.85], [-0.1, -1.1], [0.42, -0.95]] as const) pen.ball(hair, x, y, 0.34, 0.34, 0, 0);
    }
  }
  if (!hidden) pen.disc(lerpColor(skin, hair, 0.14), -0.3, 0.2, 0.17, 0.22);
  // Two eyes and a mouth
  if (mood === 'sleep') for (const x of [0.2, 0.7]) pen.arc(feature, 0.1, x, -0.06, 0.14, 0.2, Math.PI - 0.2);
  else {
    const wide = mood === 'wow' ? 1.25 : 1;
    pen.disc(feature, 0.28, -0.04, 0.09 * wide, 0.125 * wide);
    pen.disc(feature, 0.72, -0.04, 0.08 * wide, 0.125 * wide);
  }
  if (mood === 'grim' || mood === 'blow') pen.line(feature, 0.08, [0.12, -0.34], [0.38, -0.26]);
  pen.disc(lerpColor(skin, look.single ? look.ink : near(look, 8, 0.5), 0.34), mood === 'blow' ? 0.5 : 0.12, 0.34, mood === 'blow' ? 0.34 : 0.17, mood === 'blow' ? 0.3 : 0.13);
  if (style !== 5 || hidden) {
    if (mood === 'smile') pen.stroke(feature, 0.1, (c) => {
      c.moveTo(0.3, 0.46);
      c.quadraticCurveTo(0.55, 0.66, 0.76, 0.42);
    });
    else if (mood === 'grim') pen.line(feature, 0.1, [0.36, 0.52], [0.74, 0.48]);
    else if (mood === 'sleep') pen.disc(feature, 0.56, 0.48, 0.07, 0.06);
    else pen.disc(feature, 0.58, 0.5, mood === 'sing' ? 0.17 : 0.1, mood === 'sing' ? 0.2 : 0.12);
  }
  drawHat(pen, cap, hat, trim);
}

function drawHat(pen: Pen, cap: Hat, hat: string, trim: string) {
  const { look } = pen;
  const dome = (c: Ctx) => {
    c.moveTo(-1.08, -0.42);
    c.quadraticCurveTo(-1.02, -1.42, 0.02, -1.42);
    c.quadraticCurveTo(0.95, -1.38, 1.02, -0.52);
    c.closePath();
  };
  if (cap === 'cap' || cap === 'bobble') pen.form(hat, dome);
  if (cap === 'cap') pen.form(deep(look, hat, 0.2), (c) => {
    c.moveTo(0.3, -0.58);
    c.quadraticCurveTo(1.1, -0.72, 1.62, -0.36);
    c.quadraticCurveTo(1.0, -0.4, 0.3, -0.4);
    c.closePath();
  });
  if (cap === 'bobble') {
    pen.ball(light(look, hat, 0.4), -0.05, -1.5, 0.24);
    pen.box(light(look, hat, 0.3), -1.14, -0.66, 2.22, 0.3, 0.14);
  }
  if (cap === 'helmet') {
    pen.form(hat, dome);
    pen.box(hat, -1.2, -0.64, 2.7, 0.22, 0.1);
    pen.form(light(look, hat, 0.4), (c) => {
      c.moveTo(-0.2, -0.66);
      c.quadraticCurveTo(-0.3, -1.6, 0.0, -1.52);
      c.quadraticCurveTo(0.32, -1.6, 0.2, -0.66);
      c.closePath();
    }, 0);
  }
  if (cap === 'brim' || cap === 'topper') {
    const high = cap === 'topper' ? 1.0 : 0.6;
    pen.box(hat, -0.72, -0.62 - high, 1.44, high, [0.3, 0.3, 0, 0]);
    pen.flat(trim, -0.72, -0.86, 1.44, 0.2);
    pen.box(hat, -1.35, -0.72, 2.7, 0.2, 0.1);
  }
  if (cap === 'straw') {
    pen.form(hat, (c) => {
      c.moveTo(-0.7, -0.6);
      c.quadraticCurveTo(-0.6, -1.4, 0, -1.4);
      c.quadraticCurveTo(0.6, -1.4, 0.7, -0.6);
      c.closePath();
    });
    pen.ball(hat, 0, -0.58, 1.6, 0.26);
    pen.curve(trim, 0.14, [[-0.68, -0.78], [0, -0.68], [0.68, -0.78]]);
  }
  if (cap === 'band') pen.stroke(hat, 0.22, (c) => c.arc(0, 0, 1.02, Math.PI * 1.02, Math.PI * 1.86));
  if (cap === 'chef') {
    for (const [x, y] of [[-0.5, -1.35], [0.45, -1.35], [0, -1.6]] as const) pen.ball(look.pale, x, y, 0.5);
    pen.box(look.pale, -0.8, -1.2, 1.6, 0.72, 0.08);
  }
  if (cap === 'beret') {
    pen.ball(hat, -0.12, -0.9, 1.14, 0.44, -0.16);
    pen.line(hat, 0.14, [-0.1, -1.3], [-0.05, -1.5]);
  }
  if (cap === 'crown') pen.poly(hat, [[-0.85, -0.5], [-1, -1.5], [-0.45, -1.05], [0, -1.65], [0.45, -1.05], [1, -1.5], [0.85, -0.55]]);
  if (cap === 'tarboosh') {
    pen.poly(hat, [[-0.8, -0.5], [-0.6, -1.5], [0.6, -1.5], [0.82, -0.56]]);
    pen.curve(trim, 0.1, [[0, -1.5], [-0.6, -1.4], [-0.8, -0.8]]);
  }
  if (cap === 'scarf' || cap === 'hood') {
    pen.form(hat, (c) => {
      c.moveTo(0.82, -0.62);
      c.quadraticCurveTo(0.6, -1.3, -0.1, -1.24);
      c.bezierCurveTo(-1.3, -1.2, -1.5, 0.2, -1.1, 1.2);
      c.quadraticCurveTo(-0.3, 1.5, 0.3, 1.06);
      c.bezierCurveTo(-0.1, 0.9, -0.3, 0.4, -0.16, -0.2);
      c.quadraticCurveTo(0.1, -0.6, 0.82, -0.62);
    });
    if (cap === 'scarf') pen.curve(trim, 0.12, [[0.6, -0.8], [0, -0.78], [-0.44, -0.2], [-0.4, 0.6]]);
  }
  if (cap === 'turban') {
    pen.blob(hat, [[-1.2, -0.5], [-1.1, -1.2], [-0.2, -1.62], [0.8, -1.35], [1.14, -0.72], [0.9, -0.44], [0, -0.6]]);
    for (const [x, y] of [[-0.3, -1.5], [-0.8, -1.2]] as const) pen.curve(trim, 0.09, [[x, y], [x + 0.7, y + 0.4], [x + 1.6, y + 0.62]]);
    pen.disc(trim, 0.62, -1.02, 0.16);
  }
}

// ── Animals, about one unit long, feet at y = 0, turned to the right ─────────

function drawCat(pen: Pen, fur: string, dark: string, pose: 'sit' | 'sleep' | 'walk' | 'reach') {
  const { look } = pen;
  const head = (x: number, y: number, shut = false) => pen.at(x, y, 0.24, (h) => {
    h.poly(fur, [[-0.95, -0.2], [-0.85, -1.35], [-0.2, -0.85], [0.2, -0.85], [0.85, -1.35], [0.95, -0.2]]);
    h.ball(fur, 0, 0, 1.02, 0.86);
    h.facet(fur, [-0.8, -0.2], [-0.7, -0.95], [0.7, -0.95], [0.8, -0.2]);
    if (shut) for (const side of [-1, 1]) h.arc(dark, 0.12, side * 0.42, -0.08, 0.2, 0.2, Math.PI - 0.2);
    else for (const side of [-1, 1]) h.disc(dark, side * 0.42, -0.02, 0.13, 0.2);
    h.facet(near(look, 350, 0.6), [-0.13, 0.22], [0.13, 0.22], [0, 0.38]);
    if (h.pixel > 16) for (const side of [-1, 1]) for (const dy of [0.22, 0.42]) h.line(dark, 0.05, [side * 0.55, dy], [side * 1.25, dy + (dy - 0.32) * 0.8]);
  }, 0, false, 0.1);
  if (pose === 'sleep') {
    pen.ball(fur, 0, -0.24, 0.52, 0.25);
    for (const x of [-0.14, 0.04, 0.22]) pen.curve(dark, 0.04, [[x, -0.47 + Math.abs(x) * 0.05], [x + 0.05, -0.38], [x + 0.03, -0.3]]);
    pen.limb(fur, [[-0.42, -0.14], [-0.4, -0.03], [0.05, -0.02], [0.26, -0.05]], [0.06, 0.07, 0.065, 0.05]);
    head(0.4, -0.24, true);
  } else if (pose === 'sit') {
    pen.limb(fur, [[-0.24, -0.08], [-0.5, -0.06], [-0.56, -0.3], [-0.46, -0.42]], [0.06, 0.06, 0.055, 0.04]);
    pen.form(fur, (c) => {
      c.moveTo(-0.3, 0);
      c.bezierCurveTo(-0.46, -0.4, -0.12, -0.5, -0.04, -0.78);
      c.lineTo(0.22, -0.78);
      c.quadraticCurveTo(0.3, -0.4, 0.26, 0);
      c.closePath();
    });
    pen.line(dark, 0.02, [0.12, 0], [0.12, -0.26]);
    head(0.1, -0.88);
  } else if (pose === 'walk') {
    pen.limb(fur, [[-0.4, -0.42], [-0.62, -0.56], [-0.6, -0.86], [-0.48, -0.94]], [0.05, 0.05, 0.05, 0.035]);
    for (const [x, to] of [[-0.3, -0.38], [0.22, 0.32]]) pen.limb(deep(look, fur, 0.2), [[x, -0.34], [to, 0]], [0.07, 0.05]);
    pen.blob(fur, [[-0.42, -0.5], [0, -0.52], [0.36, -0.56], [0.36, -0.3], [0, -0.24], [-0.4, -0.26]]);
    for (const [x, to] of [[-0.28, -0.2], [0.26, 0.18]]) pen.limb(fur, [[x, -0.34], [to, 0]], [0.075, 0.05]);
    for (const x of [-0.2, -0.02, 0.16]) pen.line(dark, 0.04, [x, -0.52], [x + 0.02, -0.4]);
    head(0.46, -0.68);
  } else {
    // Stands on its hind legs with a paw up
    pen.limb(fur, [[-0.1, -0.12], [-0.4, -0.04], [-0.6, -0.16], [-0.58, -0.36]], [0.05, 0.05, 0.05, 0.035]);
    pen.limb(fur, [[-0.04, -0.2], [0, 0]], [0.11, 0.06]);
    pen.limb(fur, [[0.08, -0.7], [0.32, -0.98], [0.36, -1.18]], [0.06, 0.05, 0.055]);
    pen.limb(fur, [[-0.06, -0.24], [0.02, -0.52], [0.06, -0.78]], [0.17, 0.14, 0.11]);
    pen.limb(fur, [[0.06, -0.7], [0.24, -0.6], [0.32, -0.7]], [0.06, 0.05, 0.05]);
    head(0.02, -0.98);
  }
}

// ── Colours for things ─────────

interface Paints {
  wood: string;
  metal: string;
  leaf: string;
  moss: string;
  red: string;
  gold: string;
  blue: string;
  pink: string;
  plum: string;
  paper: string;
  dark: string;
  stone: string;
  /** Lamp light */
  glow: string;
}

function paintsOf(look: Look): Paints {
  const { ink, pale, single, night } = look;
  return {
    wood: lerpColor(near(look, 28, 0.42), ink, 0.12),
    metal: lerpColor(ink, pale, 0.52),
    leaf: near(look, 140, single ? 0.46 : 0.45),
    moss: near(look, 90, single ? 0.62 : 0.6),
    red: near(look, 6, single ? 0.34 : 0.46),
    gold: near(look, 42, single ? 0.78 : 0.7),
    blue: near(look, 212, single ? 0.52 : 0.4),
    pink: near(look, 350, single ? 0.72 : 0.66),
    plum: near(look, 300, single ? 0.28 : 0.34),
    paper: lerpColor(pale, ink, 0.03),
    dark: lerpColor(ink, pale, night ? 0.1 : 0.07),
    stone: lerpColor(ink, pale, 0.74),
    glow: lerpColor(near(look, 46, 0.88), pale, 0.3),
  };
}

// ── Goods, each in a square of one unit around the middle ─────────

type Good = (pen: Pen, p: Paints, look: Look) => void;

const hen: Good = (pen, p, look) => {
  const coat = light(look, p.wood, 0.72);
  for (const x of [-0.06, 0.1]) pen.curve(p.gold, 0.045, [[x, 0.24], [x, 0.44], [x + 0.1, 0.46]]);
  pen.blob(coat, [[-0.5, -0.3], [-0.4, 0.06], [-0.2, 0.28], [0.14, 0.3], [0.32, 0.08], [0.36, -0.26], [0.24, -0.42], [0.1, -0.34], [0.02, -0.06], [-0.2, -0.08], [-0.36, -0.34]]);
  pen.blob(deep(look, coat, 0.2), [[-0.24, 0.02], [0.06, 0], [0.1, 0.12], [-0.06, 0.2], [-0.24, 0.14]], 0.02);
  for (const [x, y, r] of [[0.16, -0.44, 0.06], [0.25, -0.47, 0.065], [0.33, -0.42, 0.05]] as const) pen.ball(p.red, x, y, r, r, 0, 0.018);
  pen.poly(p.gold, [[0.35, -0.32], [0.5, -0.25], [0.35, -0.2]], 0.02);
  pen.ball(p.red, 0.36, -0.13, 0.04, 0.07, 0, 0.018);
  pen.disc(look.ink, 0.27, -0.3, 0.03);
};

const melon: Good = (pen, p, look) => {
  const rind = p.leaf;
  pen.ball(rind, -0.08, 0, 0.42, 0.4);
  pen.clip((c) => c.ellipse(-0.08, 0, 0.4, 0.38, 0, 0, TAU), () => {
    for (const dx of [-0.32, -0.12, 0.1, 0.3]) pen.curve(deep(look, rind, 0.42), 0.055, [[-0.08 + dx * 0.4, -0.42], [-0.08 + dx * 1.2, 0], [-0.08 + dx * 0.4, 0.42]]);
  });
  pen.curve(p.wood, 0.045, [[-0.08, -0.38], [-0.04, -0.5], [0.06, -0.5]]);
  pen.poly(light(look, rind, 0.5), [[-0.02, 0.44], [0.24, -0.16], [0.52, 0.44]], 0.03);
  pen.facet(p.red, [0.05, 0.36], [0.24, -0.08], [0.45, 0.36]);
  for (const [x, y] of [[0.24, 0.1], [0.17, 0.27], [0.32, 0.27]]) pen.disc(p.dark, x, y, 0.024, 0.036);
};

const oilLamp: Good = (pen, p, look) => {
  pen.arc(p.gold, 0.07, -0.36, 0.06, 0.13, 1, 5.4);
  pen.blob(p.gold, [[-0.38, 0.0], [-0.2, -0.12], [0.1, -0.1], [0.3, -0.06], [0.5, -0.2], [0.44, 0.02], [0.2, 0.24], [-0.16, 0.24]]);
  pen.poly(p.gold, [[-0.1, 0.24], [0.14, 0.24], [0.24, 0.4], [-0.2, 0.4]]);
  pen.blob(deep(look, p.gold, 0.22), [[-0.2, -0.1], [-0.1, -0.24], [0.06, -0.24], [0.16, -0.1]], 0.02);
  pen.ball(p.red, -0.02, -0.3, 0.06);
  pen.blob(p.red, [[0.47, -0.2], [0.38, -0.36], [0.47, -0.56], [0.58, -0.36]], 0.02);
  pen.disc(light(look, p.gold, 0.7), 0.475, -0.32, 0.035, 0.06);
  pen.line(light(look, p.gold, 0.6), 0.035, [-0.24, 0.06], [0.02, 0.1]);
};

const tear: Good = (pen, p, look) => {
  const water = light(look, p.blue, 0.2);
  const drop = (x: number, y: number, r: number) => {
    pen.form(water, (c) => {
      c.moveTo(x, y - r * 1.8);
      c.bezierCurveTo(x + r * 0.35, y - r * 0.9, x + r, y - r * 0.4, x + r, y + r * 0.12);
      c.arc(x, y + r * 0.12, r, 0, Math.PI);
      c.bezierCurveTo(x - r, y - r * 0.4, x - r * 0.35, y - r * 0.9, x, y - r * 1.8);
    });
    pen.arc(look.pale, r * 0.16, x, y + r * 0.1, r * 0.62, 1.8, 3);
  };
  drop(0, 0.1, 0.32);
  drop(0.38, -0.28, 0.1);
  drop(-0.4, 0.3, 0.08);
};

const tinyCoin: Good = (pen, p) => {
  pen.ball(p.gold, 0, 0.06, 0.13);
  pen.arc(deep(pen.look, p.gold, 0.35), 0.025, 0, 0.06, 0.08, 0, TAU);
  for (let i = 0; i < 8; i++) pen.line(deep(pen.look, p.gold, 0.4), 0.03, [Math.cos(i * 0.785) * 0.24, 0.06 + Math.sin(i * 0.785) * 0.24], [Math.cos(i * 0.785) * 0.34, 0.06 + Math.sin(i * 0.785) * 0.34]);
};

const camel: Good = (pen, p, look) => {
  const hide = lerpColor(p.gold, light(look, p.wood, 0.5), 0.55);
  pen.curve(hide, 0.04, [[-0.42, -0.02], [-0.52, 0.1], [-0.5, 0.2]]);
  for (const [x, far] of [[-0.24, 1], [0.12, 1], [-0.34, 0], [0.2, 0]] as const) pen.limb(far ? deep(look, hide, 0.24) : hide, [[x, 0.06], [x + 0.02, 0.28], [x, 0.48]], [0.075, 0.045, 0.045]);
  pen.blob(hide, [[-0.44, 0.08], [-0.42, -0.1], [-0.3, -0.16], [-0.24, -0.4], [-0.14, -0.38], [-0.08, -0.16], [-0.02, -0.18], [0.04, -0.4], [0.14, -0.38], [0.2, -0.12], [0.28, 0.02], [0.16, 0.16], [-0.3, 0.18]]);
  pen.limb(hide, [[0.2, 0.02], [0.42, 0.06], [0.42, -0.26], [0.42, -0.38]], [0.1, 0.075, 0.055, 0.07]);
  pen.blob(hide, [[0.34, -0.48], [0.46, -0.5], [0.64, -0.38], [0.6, -0.28], [0.42, -0.28]]);
  pen.disc(look.ink, 0.46, -0.42, 0.024);
  pen.poly(p.red, [[-0.13, -0.3], [-0.04, -0.17], [0.03, -0.3], [0.07, 0.08], [-0.17, 0.08]], 0.02);
  for (const y of [-0.12, -0.02]) pen.line(p.gold, 0.03, [-0.13, y], [0.05, y]);
};

const carpet: Good = (pen, p, look) => {
  for (const side of [-1, 1]) for (let i = 0; i < 7; i++) pen.line(light(look, p.gold, 0.3), 0.03, [side * 0.5, -0.3 + i * 0.1], [side * 0.58, -0.3 + i * 0.1]);
  pen.box(p.red, -0.5, -0.36, 1, 0.72, 0.02);
  pen.box(p.dark, -0.42, -0.28, 0.84, 0.56, 0.01, 0);
  pen.box(p.red, -0.36, -0.22, 0.72, 0.44, 0.01, 0);
  pen.facet(p.gold, [-0.28, 0], [0, -0.18], [0.28, 0], [0, 0.18]);
  pen.facet(p.blue, [-0.16, 0], [0, -0.1], [0.16, 0], [0, 0.1]);
  for (const [x, y] of [[-0.28, -0.15], [0.28, -0.15], [-0.28, 0.15], [0.28, 0.15]]) pen.disc(look.pale, x, y, 0.035);
};

const teapot: Good = (pen, p, look) => {
  pen.arc(p.blue, 0.075, -0.36, 0.04, 0.17, 1.4, 5);
  pen.limb(p.blue, [[0.24, 0.16], [0.42, 0], [0.54, -0.22]], [0.1, 0.06, 0.05]);
  pen.blob(p.blue, [[-0.34, 0.08], [-0.24, -0.18], [0, -0.26], [0.24, -0.18], [0.34, 0.08], [0.2, 0.36], [-0.2, 0.36]]);
  pen.form(light(look, p.blue, 0.3), (c) => {
    c.moveTo(-0.2, -0.2);
    c.quadraticCurveTo(0, -0.44, 0.2, -0.2);
    c.closePath();
  }, 0.024);
  pen.ball(p.gold, 0, -0.38, 0.06);
  for (let i = 0; i < 5; i++) pen.disc(i % 2 ? p.gold : look.pale, -0.22 + i * 0.11, 0.08 + (i % 2) * 0.05, 0.036);
};

const hat: Good = (pen, p, look) => {
  pen.ball(p.plum, 0, 0.24, 0.52, 0.14);
  pen.form(p.plum, (c) => {
    c.moveTo(-0.3, 0.2);
    c.bezierCurveTo(-0.34, -0.5, -0.08, -0.4, 0, -0.32);
    c.bezierCurveTo(0.08, -0.4, 0.34, -0.5, 0.3, 0.2);
    c.quadraticCurveTo(0, 0.3, -0.3, 0.2);
  });
  pen.curve(p.gold, 0.1, [[-0.29, 0.12], [0, 0.2], [0.29, 0.12]]);
  pen.limb(look.pale, [[0.2, 0.12], [0.36, -0.2], [0.26, -0.5]], [0.03, 0.09, 0.02], 0.022);
};

const fiddle: Good = (pen, p, look) => pen.at(0, 0, 1, (own) => {
  own.box(p.dark, -0.04, -0.58, 0.08, 0.5, 0.02);
  own.blob(p.wood, [[-0.18, -0.2], [0, -0.26], [0.18, -0.2], [0.17, -0.06], [0.12, 0.04], [0.24, 0.2], [0.18, 0.42], [0, 0.48], [-0.18, 0.42], [-0.24, 0.2], [-0.12, 0.04], [-0.17, -0.06]]);
  own.ball(p.dark, 0, 0.12, 0.08);
  own.box(p.dark, -0.1, 0.27, 0.2, 0.04, 0.01, 0);
  for (const x of [-0.02, 0.02]) own.line(look.pale, 0.012, [x, -0.5], [x, 0.28]);
}, 0.6);

const goat: Good = (pen, p, look) => {
  const coat = light(look, p.stone, 0.62);
  for (const [x, far] of [[-0.18, 1], [0.14, 1], [-0.28, 0], [0.22, 0]] as const) pen.limb(far ? deep(look, coat, 0.22) : coat, [[x, 0.1], [x, 0.44]], [0.06, 0.04]);
  pen.blob(coat, [[-0.4, -0.1], [-0.1, -0.16], [0.24, -0.16], [0.32, 0.06], [0.2, 0.22], [-0.28, 0.22], [-0.4, 0.08]]);
  pen.poly(coat, [[-0.38, -0.08], [-0.5, -0.24], [-0.3, -0.12]], 0.02);
  pen.limb(coat, [[0.24, 0], [0.36, -0.26]], [0.12, 0.09]);
  for (const dx of [0, 0.08]) pen.limb(p.dark, [[0.3 + dx, -0.36], [0.22 + dx, -0.5], [0.08 + dx, -0.5]], [0.04, 0.03, 0.012], 0.018);
  pen.blob(coat, [[0.28, -0.4], [0.4, -0.42], [0.58, -0.24], [0.52, -0.14], [0.32, -0.18]]);
  pen.poly(coat, [[0.44, -0.16], [0.54, -0.16], [0.47, 0.02]], 0.02);
  pen.disc(look.ink, 0.42, -0.31, 0.024);
};

const fish: Good = (pen, p, look) => {
  const body = light(look, p.blue, 0.34);
  pen.poly(p.blue, [[-0.26, 0], [-0.54, -0.24], [-0.46, 0], [-0.54, 0.24]]);
  pen.blob(body, [[-0.34, 0], [-0.08, -0.2], [0.24, -0.2], [0.5, 0], [0.24, 0.2], [-0.08, 0.2]]);
  pen.poly(p.blue, [[-0.06, -0.19], [0.06, -0.36], [0.22, -0.2]], 0.02);
  pen.arc(p.blue, 0.03, 0.12, 0, 0.18, -1, 1);
  for (const x of [-0.16, -0.02]) pen.arc(p.blue, 0.024, x, 0, 0.1, -1, 1);
  pen.disc(look.ink, 0.34, -0.05, 0.035);
};

const eggs: Good = (pen, p, look) => {
  for (const [x, y] of [[-0.2, -0.06], [0.2, -0.06], [0, -0.14]]) pen.ball(light(look, p.wood, 0.7), x, y, 0.14, 0.19);
  pen.form(p.wood, (c) => {
    c.moveTo(-0.46, 0);
    c.lineTo(0.46, 0);
    c.quadraticCurveTo(0.4, 0.38, 0.22, 0.38);
    c.lineTo(-0.22, 0.38);
    c.quadraticCurveTo(-0.4, 0.38, -0.46, 0);
  });
  for (const y of [0.1, 0.22]) pen.line(deep(look, p.wood, 0.3), 0.03, [-0.36, y], [0.36, y]);
};

/** What the buyers have set their hearts on. One thing for each row of the market. */
const WISHES: readonly Good[] = [carpet, teapot, hat, fiddle];

/** What else can change hands */
const TRADES: readonly Good[] = [carpet, hen, teapot, camel, hat, melon, fiddle, fish, oilLamp, goat];

// ── Balloons ─────────

type Shape = 'round' | 'burst' | 'cloud' | 'wavy';

interface Offer { goods: readonly (Good | 'wish')[]; no?: readonly Good[]; crossed?: boolean; shape: Shape }

interface Hands { at: Dot; kind: 'fan' | 'point' | 'pinch' | 'flat' | 'fist'; fingers?: number; turn: number }

interface Side { offer: Offer; hands: readonly [Hands, Hands]; mood: Mood; nod?: number; cries?: boolean }

interface Step { buyer: Side; seller: Side; push: number; heat: number }

const hand = (kind: Hands['kind'], x: number, y: number, turn: number, fingers = 5): Hands => ({ at: [x, y], kind, turn, fingers });

/** The bargain from the first word to the handshake */
const STEPS: readonly Step[] = [
  {
    buyer: { offer: { goods: ['wish'], shape: 'round' }, hands: [hand('fist', -0.34, -0.06, 2.6), hand('point', 0.62, -0.62, -0.5)], mood: 'smile' },
    seller: { offer: { goods: [hen, hen, hen], shape: 'burst' }, hands: [hand('flat', 0.42, -0.2, -0.2), hand('fan', 0.6, -0.92, -1.3, 3)], mood: 'smile' },
    push: 0.06, heat: 0.4,
  },
  {
    buyer: { offer: { goods: [hen, hen, hen], crossed: true, shape: 'burst' }, hands: [hand('fan', 0.56, -0.98, -1.2), hand('fan', -0.5, -0.98, -1.95)], mood: 'wow' },
    seller: { offer: { goods: [hen, melon, hen], shape: 'wavy' }, hands: [hand('flat', 0.5, -0.34, -0.2), hand('fan', 0.56, -0.96, -1.4, 2)], mood: 'smile' },
    push: 0.18, heat: 0.9,
  },
  {
    buyer: { offer: { goods: [oilLamp], no: [melon], shape: 'round' }, hands: [hand('flat', 0.5, -0.24, -0.3), hand('flat', 0.62, -0.5, -0.35)], mood: 'smile' },
    seller: { offer: { goods: [oilLamp], crossed: true, shape: 'cloud' }, hands: [hand('fist', -0.32, -0.08, 2.6), hand('fan', 0.6, -0.66, -0.9)], mood: 'grim', nod: -0.3 },
    push: -0.1, heat: 0.5,
  },
  {
    buyer: { offer: { goods: [tear], shape: 'wavy' }, hands: [hand('flat', 0.5, -0.4, -0.6), hand('fan', 0.12, -0.36, -2.5)], mood: 'grim', cries: true, nod: 0.12 },
    seller: { offer: { goods: ['wish'], shape: 'cloud' }, hands: [hand('fan', 0.14, -0.3, -2.4), hand('fan', 0.04, -0.52, -2.7)], mood: 'wow' },
    push: 0.14, heat: 0.2,
  },
  {
    buyer: { offer: { goods: [tinyCoin], shape: 'round' }, hands: [hand('fist', -0.34, -0.06, 2.6), hand('pinch', 0.58, -0.92, -0.9)], mood: 'smile' },
    seller: { offer: { goods: [camel], shape: 'burst' }, hands: [hand('fan', -0.52, -1, -1.95), hand('fan', 0.6, -1, -1.2)], mood: 'wow' },
    push: -0.34, heat: 1,
  },
  {
    buyer: { offer: { goods: [goat], no: [camel], shape: 'wavy' }, hands: [hand('flat', 0.56, -0.24, -0.2), hand('point', 0.26, -0.72, -1.5)], mood: 'smile', nod: -0.1 },
    seller: { offer: { goods: [goat, eggs], no: [camel], shape: 'round' }, hands: [hand('fist', -0.32, -0.08, 2.6), hand('point', 0.56, -0.98, -1.4)], mood: 'smile' },
    push: 0.04, heat: 0.3,
  },
  {
    buyer: { offer: { goods: ['wish'], shape: 'round' }, hands: [hand('fan', -0.46, -0.98, -1.9), hand('flat', 0.74, -0.42, 0)], mood: 'smile' },
    seller: { offer: { goods: ['wish'], shape: 'round' }, hands: [hand('fan', -0.46, -0.98, -1.9), hand('flat', 0.74, -0.42, 0)], mood: 'smile' },
    push: 0, heat: 0,
  },
];

const DEAL = STEPS.length - 1;

function balloonLine(shape: Shape, cx: number, w: number, h: number, seam: (y: number) => number, side: number): Dot[] {
  const count = shape === 'burst' ? 34 : 120;
  return Array.from({ length: count }, (_, i): Dot => {
    const a = (i / count) * TAU;
    const [c, s] = [Math.cos(a), Math.sin(a)];
    const bump = shape === 'burst' ? (i % 2 ? 0.86 : 1.13) : shape === 'cloud' ? 0.93 + 0.15 * Math.abs(Math.sin(a * 5.5)) : shape === 'wavy' ? 1 + 0.045 * Math.sin(a * 11) : 1;
    const y = Math.sign(s) * Math.abs(s) ** 0.78 * h * bump;
    const x = cx + Math.sign(c) * Math.abs(c) ** 0.78 * w * bump;
    const wall = seam(y);
    return [side < 0 ? Math.min(x, wall - 0.035) : Math.max(x, wall + 0.035), y];
  });
}

function drawOffer(pen: Pen, p: Paints, offer: Offer, wish: Good, room: number) {
  const { look } = pen;
  const show = (good: Good | 'wish', x: number, y: number, size: number) => pen.at(x, y, size, (own) => (good === 'wish' ? wish : good)(own, p, look));
  const cross = (x: number, y: number, r: number, wide: number) => {
    for (const way of [-1, 1]) pen.line(look.pale, wide * 1.6, [x - r, y - way * r], [x + r, y + way * r]);
    for (const way of [-1, 1]) pen.line(p.red, wide, [x - r, y - way * r], [x + r, y + way * r]);
  };
  const { goods, no } = offer;
  if (no) {
    show(no[0], -0.58 * room, -0.3, 0.74);
    cross(-0.58 * room, -0.3, 0.3, 0.07);
    pen.poly(p.dark, [[-0.2, -0.16], [0.0, -0.16], [0.0, -0.27], [0.2, -0.07], [0.0, 0.13], [0.0, 0.02], [-0.2, 0.02]].map(([x, y]): Dot => [x * 1.1 - 0.12, y * 1.1 + 0.2]), 0.02);
    goods.forEach((good, i) => show(good, (goods.length > 1 ? 0.2 + i * 0.5 : 0.44) * room, goods.length > 1 ? (i ? 0.3 : -0.14) : 0.06, goods.length > 1 ? 0.78 : 1.02));
  } else if (goods.length === 3) {
    show(goods[1], 0, -0.3, 0.8);
    show(goods[0], -0.48 * room, 0.24, 0.8);
    show(goods[2], 0.48 * room, 0.24, 0.8);
  } else show(goods[0], 0, 0, 1.36);
  if (offer.crossed) cross(0, 0, goods.length > 1 ? 0.6 : 0.54, 0.12);
}

// ── People from the counter up. The counter is at y = 0. ─────────

function drawPalm(pen: Pen, skin: string, { kind, fingers = 5 }: Hands) {
  const finger = (angle: number, long: number, wide = 0.036) => pen.limb(skin, [[Math.cos(angle) * 0.05, Math.sin(angle) * 0.05], [Math.cos(angle) * long, Math.sin(angle) * long]], [wide, wide * 0.92], 0.022);
  if (kind === 'fan') {
    const open = Math.min(4, fingers);
    for (let i = 0; i < open; i++) finger(-0.56 + ((i + (4 - open) / 2) / 3) * 1.12, 0.24 - Math.abs(i - (open - 1) / 2) * 0.014);
    if (fingers > 4) finger(-1.35, 0.17);
  } else if (kind === 'point') finger(-0.06, 0.28);
  else if (kind === 'flat') {
    for (const [i, y] of [-0.05, 0, 0.05].entries()) pen.limb(skin, [[0.02, y], [0.23 - Math.abs(i - 1) * 0.02, y + 0.01]], [0.036, 0.034], 0.022);
    finger(-0.95, 0.17);
  } else if (kind === 'pinch') {
    pen.limb(skin, [[0.04, -0.06], [0.16, -0.17], [0.25, -0.07]], [0.036, 0.034, 0.028], 0.022);
    pen.limb(skin, [[0.04, 0.06], [0.16, 0.1], [0.25, 0.02]], [0.036, 0.034, 0.028], 0.022);
  }
  pen.ball(skin, 0, 0, 0.105, 0.1, 0, 0.022);
  if (kind === 'fist' || kind === 'point') for (const y of [-0.02, 0.035]) pen.line(deep(pen.look, skin, 0.4), 0.018, [0.03, y], [0.09, y]);
}

function drawBargainer(pen: Pen, wear: Outfit, side: Side) {
  const { look } = pen;
  const arm = (i: 0 | 1) => {
    const spec = side.hands[i];
    const start: Dot = i ? [-0.08, -0.48] : [0.14, -0.5];
    const wrist: Dot = [spec.at[0] - Math.cos(spec.turn) * 0.09, spec.at[1] - Math.sin(spec.turn) * 0.09];
    const joint = elbow(start, wrist, 0.4, 0.38, spec.at[0] < 0 ? -1 : 1);
    pen.limb(i ? wear.top : deep(look, wear.top, 0.18), [start, joint, between(joint, wrist, 0.86)], [0.125, 0.105, 0.09]);
    pen.limb(wear.trim, [between(joint, wrist, 0.74), between(joint, wrist, 0.9)], [0.095, 0.095], 0.022);
    pen.at(spec.at[0], spec.at[1], 1.12, (own) => drawPalm(own, wear.skin, spec), spec.turn);
  };
  const back = side.hands[0].at[0] < 0;
  arm(0);
  const torso = (c: Ctx) => {
    c.moveTo(-0.36, 0.3);
    c.bezierCurveTo(-0.38, -0.2, -0.4, -0.56, -0.1, -0.64);
    c.lineTo(0.12, -0.64);
    c.bezierCurveTo(0.36, -0.56, 0.36, -0.2, 0.36, 0.3);
    c.closePath();
  };
  pen.form(wear.top, torso);
  pen.clip(torso, () => {
    if (wear.striped) for (const y of [-0.42, -0.22, -0.02]) pen.line(wear.trim, 0.075, [-0.5, y], [0.5, y + 0.03]);
    else if (wear.dress === 'robe') pen.facet(wear.trim, [-0.02, -0.7], [0.14, -0.7], [0.24, 0.3], [0.1, 0.3]);
    else if (wear.dress === 'skirt') pen.facet(wear.low, [-0.16, -0.3], [0.26, -0.3], [0.32, 0.3], [-0.2, 0.3]);
  });
  pen.limb(wear.skin, [[0.02, -0.6], [0.04, -0.78]], [0.105, 0.1], 0);
  const nod = side.nod ?? 0;
  pen.at(0.06 + Math.sin(nod) * 0.3, -1.03, 0.31, (head) => {
    drawHead(head, wear, side.mood);
    if (side.cries) for (const y of [0.3, 0.8]) head.ball(light(look, near(look, 220, 0.5), 0.3), 0.66, y, 0.13, 0.19, 0, 0.05);
  }, nod);
  if (back && side.hands[0].at[1] < -0.5) arm(0);
  arm(1);
}

function parrot(pen: Pen, p: Paints, look: Look) {
  pen.poly(p.blue, [[-0.1, 0.1], [0.06, 0.1], [-0.06, 0.62], [-0.18, 0.58]]);
  pen.blob(p.leaf, [[-0.2, -0.12], [-0.12, -0.42], [0.1, -0.46], [0.22, -0.2], [0.14, 0.14], [-0.08, 0.22]]);
  pen.blob(p.red, [[-0.2, -0.1], [-0.02, -0.18], [0.04, 0.06], [-0.08, 0.32], [-0.18, 0.2]]);
  pen.ball(p.red, 0.04, -0.48, 0.2);
  pen.disc(look.pale, 0.12, -0.5, 0.09);
  pen.disc(look.ink, 0.13, -0.5, 0.038);
  pen.blob(p.gold, [[0.2, -0.6], [0.36, -0.5], [0.3, -0.32], [0.22, -0.4]], 0.022);
  for (const x of [0, 0.1]) pen.arc(p.gold, 0.035, x, 0.18, 0.04, 0, Math.PI);
}

/** Small goods on a counter, half a unit wide, standing on y = 0 */
const WARES: readonly Good[] = [
  (pen, p, look) => {
    for (const [x, y] of [[-0.16, -0.24], [0.02, -0.28], [0.18, -0.24], [-0.07, -0.38], [0.1, -0.4]]) pen.ball(p.red, x, y, 0.1);
    pen.poly(light(look, p.wood, 0.2), [[-0.3, -0.22], [0.3, -0.22], [0.24, 0], [-0.24, 0]]);
  },
  (pen, p) => {
    pen.blob(p.blue, [[-0.16, 0], [-0.22, -0.2], [-0.08, -0.36], [-0.1, -0.48], [0.1, -0.48], [0.08, -0.36], [0.22, -0.2], [0.16, 0]]);
    pen.line(p.gold, 0.05, [-0.18, -0.2], [0.18, -0.2]);
  },
  (pen, p, look) => {
    for (const [i, x] of [-0.16, 0, 0.16].entries()) pen.limb([p.gold, look.pale, p.gold][i], [[x, -0.04], [x + 0.02, -0.4]], [0.075, 0.05]);
    pen.line(p.red, 0.06, [-0.24, -0.16], [0.24, -0.16]);
  },
  (pen, p, look) => pen.at(0, -0.02, 1, (own) => {
    own.poly(p.gold, [[-0.3, 0], [0.3, 0], [0.3, -0.18], [-0.3, -0.36]]);
    for (const [x, y] of [[-0.18, -0.12], [0.02, -0.08], [0.16, -0.14]]) own.disc(deep(look, p.gold, 0.3), x, y, 0.04, 0.03);
  }),
  (pen, p) => {
    for (const [x, y] of [[-0.18, -0.1], [0.18, -0.1], [0, -0.28]]) {
      pen.ball(lerpColor(p.gold, p.red, 0.4), x, y, 0.16, 0.12);
      pen.line(p.leaf, 0.04, [x, y - 0.1], [x + 0.02, y - 0.17]);
    }
  },
  (pen, p) => {
    for (const [i, y] of [-0.07, -0.2, -0.33].entries()) pen.box([p.plum, p.leaf, p.red][i], -0.28 + i * 0.03, y - 0.06, 0.56 - i * 0.05, 0.13, 0.06);
  },
];

// scheme-mode: semantic
export const marketHaggleBalloons: PatternGenerator = {
  name: 'market-haggle-balloons',
  displayName: 'Market Haggle Balloons',
  description: 'Two people haggle over a market stall while their speech balloons shove each other: a carpet against three hens, a lamp, a tear, a very small coin and a camel, until both balloons hold the same thing and hands are shaken.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const balloonSize = getParam(options, paramDefs, 'balloonSize');
    const bargaining = getParam(options, paramDefs, 'bargaining');
    const stalls = getParam(options, paramDefs, 'stalls');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const p = paintsOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.108, 19) * balloonSize;
    const [slideX, slideY, firstStep, firstWish, firstHue] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const peopleAt = forkPlaces(rand);
    const wareAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.034);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [5.02, 4.14];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 1.8 + 1.3];
    const colors = look.brights;
    const hueAt = (k: number) => colors[wrap(k + Math.floor(firstHue * 7), colors.length)];
    const airOf = (row: number) => (night ? toned(look, lerpColor(bg, hueAt(row * 2), 0.4), 0.16) : toned(look, lerpColor(hueAt(row * 2), pale, 0.4), single ? 0.72 : 0.7));

    const first = Math.floor((-halfY - offY) / down) - 1;
    const last = Math.ceil((halfY + 3.6 - offY) / down) + 1;
    for (let row = first; row <= last; row++) {
      const y = row * down + offY;
      const air = airOf(row);
      const shift = offX + (wrap(row, 2) ? across / 2 : 0);
      const cols = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      // Air with far roofs, then the back cloth of the stalls
      pen.flat(air, -halfX - 1, y - down + 0.9, halfX * 2 + 2, down + 0.3);
      const far = night ? light(look, air, 0.1) : deep(look, air, 0.1);
      for (let k = cols[0] * 2 - 1; k <= cols[1] * 2 + 1; k++) {
        const [high, wide] = rolls(cellAt(row, k, 1), 2);
        const x = shift + (k * across) / 2 + across / 4;
        const [top, half] = [y - 2.6 - high * 0.9, 0.7 + wide * 0.5];
        if (wrap(k + row, 3)) pen.form(far, (c) => {
          c.moveTo(x - half, y);
          c.lineTo(x - half, top + 0.8);
          c.quadraticCurveTo(x - half * 0.3, top + 0.6, x, top);
          c.quadraticCurveTo(x + half * 0.3, top + 0.6, x + half, top + 0.8);
          c.lineTo(x + half, y);
          c.closePath();
        }, 0);
        else pen.form(far, (c) => {
          c.moveTo(x - half, y);
          c.lineTo(x - half, top + 0.9);
          c.arc(x, top + 0.9, half, Math.PI, 0);
          c.lineTo(x + half, y);
          c.closePath();
        }, 0);
      }

      const scenes: (() => void)[] = [];
      for (let col = cols[0]; col <= cols[1]; col++) {
        const [stepRoll, parrotRoll, jitter, hangRoll, catRoll] = rolls(cellAt(row, col, 2), 5);
        const x = shift + col * across + (jitter - 0.5) * 0.2;
        const chain = wrap(col + Math.floor(firstStep * STEPS.length) + row * 3, STEPS.length);
        const early = stepRoll > bargaining * 1.3;
        const index = early ? DEAL : chain;
        const wish = early ? TRADES[wrap(col * 3 + row + Math.floor(firstWish * 10), TRADES.length)] : WISHES[wrap(row + Math.floor(firstWish * WISHES.length), WISHES.length)];
        const step = STEPS[index];
        const cloth = toned(look, hueAt(col * 2 + row * 3 + 1), night ? 0.34 : single ? 0.5 : 0.42);
        const second = lerpColor(pale, cloth, 0.12);
        const back = night ? toned(look, cloth, 0.2) : light(look, cloth, 0.42);
        const wears = [0, 1].map((k) => outfitOf(look, peopleAt(row, col, k), back, k ? ['turban', 'none', 'scarf', 'cap', 'straw', 'none'] : ['none', 'scarf', 'none', 'beret', 'none', 'brim', 'tarboosh']));
        const heat = step.heat * mix(0.4, 1.2, bargaining);
        const ware = rolls(wareAt(row, col), 8);

        // Back of the stall with a striped edge
        pen.box(back, x - 2.2, y - 1.62, 4.4, 1.8, 0.02);
        for (const side of [-1, 1]) pen.box(p.wood, x + side * 2.2 - 0.05, y - 1.9, 0.1, 2.9, 0.02);
        for (let k = 0; k < 12; k++) {
          const [a, b] = [x - 2.28 + k * 0.38, x - 2.28 + (k + 1) * 0.38];
          pen.form(k % 2 ? second : cloth, (c) => {
            c.moveTo(a, y - 1.78);
            c.lineTo(b, y - 1.78);
            c.lineTo(b, y - 1.42);
            c.arc((a + b) / 2, y - 1.42, 0.19, 0, Math.PI);
            c.closePath();
          }, 0.024);
        }
        // Things that hang at the back
        if (hangRoll < stalls) for (const [k, dx] of [-0.3, 0.06, 0.4].entries()) pen.at(x + dx, y - 1.2, 1, (own) => {
          own.line(p.wood, 0.026, [0, -0.1], [0, 0.12]);
          if (wrap(k + col, 3) === 0) own.blob(p.gold, [[0, 0.1], [0.09, 0.2], [0.07, 0.36], [0, 0.42], [-0.07, 0.36], [-0.09, 0.2]]);
          else if (wrap(k + col, 3) === 1) for (const dy of [0.14, 0.26, 0.38]) own.ball(look.pale, dy === 0.26 ? 0.05 : -0.03, dy, 0.075);
          else own.poly(p.red, [[-0.06, 0.1], [0.06, 0.1], [0.12, 0.38], [-0.12, 0.38]], 0.024);
        });

        const reach = index === DEAL ? 0.86 : 1.2;
        const push = step.push * mix(0.5, 1.25, bargaining);
        for (const [k, side] of [step.buyer, step.seller].entries()) {
          const way = k ? 1 : -1;
          pen.at(x + way * reach, y + 0.02, 1, (own) => drawBargainer(own, wears[k], side), 0, way > 0);
        }
        // Counter
        pen.box(light(look, p.wood, 0.24), x - 2.3, y, 4.6, 0.14, 0.03);
        for (let k = 0; k < 10; k++) {
          const [a, b] = [x - 2.2 + k * 0.44, x - 2.2 + (k + 1) * 0.44];
          pen.form(k % 2 ? cloth : second, (c) => {
            c.moveTo(a, y + 0.13);
            c.lineTo(b, y + 0.13);
            c.lineTo(b, y + 0.74);
            c.quadraticCurveTo((a + b) / 2, y + 0.96, a, y + 0.74);
            c.closePath();
          }, 0.024);
        }
        const spots = index === DEAL ? [-1.75, 1.75, -1.3, 1.3] : [-0.28, 0.32, -1.95, 1.95];
        spots.forEach((dx, k) => {
          if (ware[k] < stalls * 1.15 && !(dx === -1.95 && catRoll < stalls * 0.4)) pen.at(x + dx, y, 0.94, (own) => WARES[wrap(Math.floor(ware[k + 4] * WARES.length) + k, WARES.length)](own, p, look));
        });
        if (index !== DEAL && catRoll < stalls * 0.4) pen.at(x - 1.94, y, 0.72, (own) => drawCat(own, light(look, p.wood, 0.3), p.dark, 'sit'));

        // The two balloons
        scenes.push(() => {
          const top = y - 2.7 - hangRoll * 0.16;
          const seam = (dy: number) => push * 0.75 + Math.sin(dy * 3.1 + stepRoll * 6) * 0.1 * (0.3 + heat) + dy * (jitter - 0.5) * 0.5;
          const tint = light(look, toned(look, hueAt(col * 2 + row * 3 + 4), night ? 0.8 : 0.78), 0.35);
          const paints = [index === DEAL ? tint : pale, tint];
          const shapes = [step.buyer.offer, step.seller.offer].map((offer, k) => {
            const way = k ? 1 : -1;
            // The winner takes the room of the other one
            const grow = 1 - way * push * 0.4;
            const calm = offer.shape === 'burst' && bargaining < 0.35 ? 'wavy' : offer.shape;
            return { offer, way, grow, line: balloonLine(calm, way * 1.1 + push * 0.5, 1.22 * grow, 0.94 * mix(1, grow, 0.6), seam, way) };
          });
          const trace = (line: readonly Dot[], way: number) => (c: Ctx) => {
            // Both parts must turn the same way round, or the tail would cut a hole
            const ring = way < 0 ? [...line].reverse() : line;
            ring.forEach(([dx, dy], i) => (i ? c.lineTo(x + dx, top + dy) : c.moveTo(x + dx, top + dy)));
            c.closePath();
            c.moveTo(x + way * 1.42, top + 0.6);
            c.quadraticCurveTo(x + way * 1.2, y - 1.62, x + way * (reach - 0.47), y - 1.3);
            c.quadraticCurveTo(x + way * 0.9, y - 1.64, x + way * 0.88, top + 0.6);
            c.closePath();
          };
          for (const [k, { line, way }] of shapes.entries()) {
            pen.ctx.save();
            pen.ctx.translate(0.07, 0.1);
            pen.stroke(withAlpha(ink, night ? 0.4 : 0.2), 0.03, trace(line, way));
            pen.ctx.fillStyle = withAlpha(ink, night ? 0.4 : 0.2);
            pen.ctx.fill();
            pen.ctx.restore();
            pen.stroke(ink, 0.1, trace(line, way));
            pen.ctx.fillStyle = paints[k];
            pen.ctx.fill('nonzero');
          }
          for (const { offer, way, grow } of shapes) {
            pen.at(x + way * 1.17 + push * 0.62, top, 0.94 * mix(1, grow, 0.8), (own) => drawOffer(own, p, offer, wish, 1));
          }
          // Sparks where they meet
          if (index === DEAL) pen.at(x, top - 0.86, 1, (own) => {
            own.form(p.red, (c) => {
              c.moveTo(0, 0.24);
              c.bezierCurveTo(-0.44, -0.08, -0.16, -0.36, 0, -0.12);
              c.bezierCurveTo(0.16, -0.36, 0.44, -0.08, 0, 0.24);
            });
          });
          else if (heat > 0.24) for (const way of [-1, 1]) for (let k = -1; k <= 1; k++) {
            const a = k * 0.5;
            const [sx, sy] = [x + seam(way * 0.8), top + way * 0.84];
            pen.line(night ? p.gold : ink, 0.07, [sx + Math.sin(a) * 0.16, sy + way * Math.cos(a) * 0.14], [sx + Math.sin(a) * (0.3 + heat * 0.16), sy + way * Math.cos(a) * (0.26 + heat * 0.18)]);
          }
          if (parrotRoll < bargaining * 0.42 && index !== DEAL) {
            const way = parrotRoll < bargaining * 0.21 ? 1 : -1;
            pen.at(x + way * 2.2, y - 2.06, 0.94, (own) => {
              parrot(own, p, look);
              own.at(way > 0 ? 0.62 : 0.62, -1.02, 1, (talk) => { // One more coin, says the parrot
                talk.form(light(look, p.gold, 0.5), (c) => {
                  c.ellipse(0, 0, 0.44, 0.38, 0, 0, TAU);
                });
                talk.poly(light(look, p.gold, 0.5), [[-0.3, 0.2], [-0.3, 0.44], [-0.1, 0.32]], 0);
                for (const dy of [0.16, 0.06, -0.04]) talk.ball(p.gold, -0.14, dy, 0.15, 0.07, 0, 0.022);
                talk.poly(p.red, [[0.1, 0.2], [0.1, -0.02], [0.02, -0.02], [0.17, -0.24], [0.32, -0.02], [0.24, -0.02], [0.24, 0.2]], 0.022);
              });
            }, 0, way < 0);
          }
        });
      }
      for (const draw of scenes) draw();
    }
    ctx.restore();
  },
};
