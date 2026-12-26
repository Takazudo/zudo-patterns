import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'floorSize', label: 'Floor Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'footfall', label: 'Footfall', min: 0.45, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'surprises', label: 'Surprises', min: 0.15, max: 1, step: 0.05, defaultValue: 0.6 },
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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.96, 0.76, 0.6, 0.86, 0.68]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e', '#cfc6bd'] : tones([0.08, 0.3, 0.02, 0.4, 0.18, 0.5]),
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
    /** Draws everything in this one colour, for shadows */
    readonly flatColor?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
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
    const { ctx, look, pixel, flatColor } = this;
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
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = color.startsWith('#') ? deep(look, color, 0.72) : look.ink;
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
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
    ctx.strokeStyle = this.flatColor ?? color;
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

// ── People, one unit tall, feet at y = 0 ─────────

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  /** Hair: 0 short, 1 bun, 2 long, 3 tails, 4 curls, 5 bob, 6 bald with a fringe of hair, 7 side parting */
  style: number;
  /** 0 none, 1 moustache, 2 full, 3 none but the mouth sits lower */
  beard: number;
  cut: 'trousers' | 'skirt' | 'dress' | 'coat';
  /** 0 plain, 1 stripes, 2 dots, 3 waistcoat, 4 one broad stripe */
  cloth: number;
  /** Width of the body, 1 is slim */
  wide: number;
  child: boolean;
  specs: boolean;
}

/** Clothes that stand out from the skin and from what lies behind */
function wearOf(look: Look, rand: Rand, behind: string, colors: readonly string[] = look.brights): Wear {
  const own = rolls(rand, 16);
  const { pale, ink } = look;
  const clear = (color: string) => contrastRatio(color, behind) >= 1.3;
  const shown = colors.filter(clear);
  const pool = shown.length > 0 ? shown : [clear(pale) ? pale : ink];
  const skin = distinct(behind, [pick(look.skins, own[0]), ...look.skins], 40);
  const top = distinct(skin, [pick(pool, own[1]), pick(pool, own[2]), ...pool, pale, ink], 92);
  const low = distinct(top, [pick(pool, own[3]), clear(ink) ? lerpColor(ink, pale, 0.12) : pale, pick(pool, own[4]), pale, ink], 85);
  const cut = pick(['trousers', 'trousers', 'skirt', 'dress', 'coat', 'trousers'] as const, own[8]);
  const child = own[11] < 0.22;
  return {
    skin,
    hair: distinct(skin, [pick(look.hairs, own[5]), ...look.hairs, ink], 55),
    top,
    low,
    trim: distinct(top, [pick(pool, own[6]), pale, ink], 85),
    shoe: distinct(low, [clear(ink) ? ink : pale, pick(pool, own[7]), pale], 60),
    style: Math.floor(own[9] * 8),
    beard: cut === 'trousers' && !child && own[12] < 0.4 ? 1 + Math.floor(own[13] * 2) : 0,
    cut,
    cloth: Math.floor(own[10] * 5),
    wide: 0.95 + own[14] * 0.4,
    child,
    specs: own[15] < 0.16,
  };
}

type Mood = 'smile' | 'open' | 'closed' | 'sour' | 'laugh' | 'calm';

/** A head of radius one. `face` turns it from -1 to 1. */
function drawHead(pen: Pen, wear: Pick<Wear, 'skin' | 'hair' | 'style' | 'beard' | 'specs'>, face: number, back: boolean, mood: Mood, hat?: (pen: Pen) => void) {
  const { look } = pen;
  const { skin, hair, style, beard, specs } = wear;
  const way = face < 0 ? -1 : 1;
  const sheen = light(look, hair, 0.22);
  if (style === 1) pen.ball(hair, -face * 0.5, -1.16, 0.46, 0.42);
  if (style === 3) for (const side of face ? [-way] : [-1, 1]) {
    pen.blob(hair, [[side * 0.8, -0.35], [side * 1.5, -0.45], [side * 1.72, 0.3], [side * 1.42, 0.95], [side * 1.05, 0.3]]);
    pen.ball(look.pale, side * 0.98, -0.16, 0.16, 0.2, 0, 0.05);
  }
  if (!back) {
    if (style === 2) pen.blob(hair, [[0, -1.1], [1.06, -0.6], [1.18, 0.5], [1.06, 1.36], [0, 1.2], [-1.06, 1.36], [-1.18, 0.5], [-1.06, -0.6]]);
    if (style === 5) pen.blob(hair, [[0, -1.1], [1.06, -0.6], [1.22, 0.2], [1.02, 0.72], [-1.02, 0.72], [-1.22, 0.2], [-1.06, -0.6]]);
    if (style === 4) for (let i = 0; i < 11; i++) pen.ball(hair, Math.cos(i * 0.4 + 2.72) * 0.94, -0.16 + Math.sin(i * 0.4 + 2.72) * 0.94, 0.38, 0.38, 0, pen.rim * 0.8);
  }
  for (const side of [-1, 1]) if (!face || side !== way) pen.ball(skin, side * 0.96 - face * 0.16, 0.1, 0.17, 0.22);
  pen.blob(skin, [[0, -1], [0.78, -0.68], [0.96, 0.06], [0.68, 0.74], [0, 1.02], [-0.68, 0.74], [-0.96, 0.06], [-0.78, -0.68]]);
  if (back) {
    const drop = style === 2 ? 1.36 : style === 5 ? 0.8 : style === 6 ? 0.5 : 0.62;
    if (style === 4) for (const [x, y, r] of [[-0.6, -0.6, 0.5], [0, -0.82, 0.52], [0.6, -0.6, 0.5], [-0.84, 0, 0.42], [0.84, 0, 0.42], [-0.5, 0.42, 0.44], [0.5, 0.42, 0.44], [0, 0.1, 0.7]]) pen.ball(hair, x, y, r, r, 0, pen.rim * 0.8);
    else pen.blob(hair, [[0, -1.12], [0.86, -0.74], [1.05, 0], [0.9, drop * 0.8], [0, drop], [-0.9, drop * 0.8], [-1.05, 0], [-0.86, -0.74]]);
    if (style !== 4) for (const x of [-0.45, 0, 0.45]) pen.curve(sheen, 0.06, [[x * 0.5, -0.8], [x * 1.3, -0.1], [x * 1.2, drop * 0.72]]);
    hat?.(pen);
    return;
  }
  const s = face * 0.3;
  if (style === 6) for (const side of [-1, 1]) pen.blob(hair, [[side * 0.86, -0.4], [side * 1.12, 0], [side * 1.0, 0.36], [side * 0.8, 0.1]]);
  else pen.form(hair, (c) => {
    c.moveTo(-1.02, 0.08);
    c.bezierCurveTo(-1.2, -1.38, 1.2, -1.38, 1.02, 0.08);
    if (style === 7) {
      c.quadraticCurveTo(0.94, -0.36, 0.72, -0.44);
      c.quadraticCurveTo(0, -0.34, -0.4 + s, -0.74);
      c.quadraticCurveTo(-0.86, -0.4, -1.02, 0.08);
    } else {
      c.quadraticCurveTo(0.9, -0.36, 0.42 + s, -0.5);
      c.quadraticCurveTo(-0.5 + s, -0.56, -0.8 + s * 0.6, -0.24);
      c.quadraticCurveTo(-0.94, -0.12, -1.02, 0.08);
    }
  });
  const line = distinct(skin, [look.ink, look.pale], 55);
  const blush = lerpColor(skin, look.single ? look.ink : near(look, 6, 0.5), 0.24);
  const [a, b] = [s - 0.35 * (1 + (face > 0 ? 0 : -Math.abs(face) * 0.3)), s + 0.35 * (1 + (face < 0 ? 0 : -Math.abs(face) * 0.3))];
  const eyeY = 0.02;
  for (const x of [a, b]) {
    pen.disc(blush, x + (x < s ? -0.2 : 0.2) * (1 - Math.abs(face) * 0.5), 0.36, 0.17, 0.12);
    if (mood === 'closed' || mood === 'laugh') pen.arc(line, 0.09, x, eyeY + (mood === 'laugh' ? 0.08 : -0.06), 0.14, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
    else pen.disc(line, x, eyeY, 0.1, 0.13);
    if (specs) {
      pen.form(withAlpha(near(look, 200, 0.75), 0.45), (c) => c.ellipse(x, eyeY + 0.02, 0.26, 0.26, 0, 0, TAU), 0.09, line);
    }
  }
  if (specs) pen.line(line, 0.08, [a + 0.24, eyeY], [b - 0.24, eyeY]);
  pen.disc(lerpColor(skin, look.ink, 0.2), s * 1.35, 0.22, 0.1, 0.075);
  const y = beard ? 0.7 : 0.56;
  if (beard === 2) {
    pen.blob(hair, [[-0.96, 0.16], [-0.66, 0.5], [s, 0.36], [0.66, 0.5], [0.96, 0.16], [0.84, 0.94], [s, 1.4], [-0.84, 0.94]]);
    pen.disc(skin, s, 0.68, 0.3, 0.17);
  }
  if (beard === 1) for (const side of [-1, 1]) pen.limb(hair, [[s + side * 0.05, 0.4], [s + side * 0.34, 0.46], [s + side * 0.6, 0.26]], [0.12, 0.12, 0.04], 0.05);
  if (mood === 'open') pen.disc(line, s, y + 0.02, 0.15, 0.17);
  else if (mood === 'laugh') pen.form(line, (c) => {
    c.moveTo(s - 0.3, y - 0.1);
    c.quadraticCurveTo(s, y - 0.02, s + 0.3, y - 0.1);
    c.quadraticCurveTo(s, y + 0.44, s - 0.3, y - 0.1);
  }, 0);
  else if (mood === 'sour') pen.arc(line, 0.09, s, y + 0.2, 0.22, 1.2 * Math.PI, 1.8 * Math.PI);
  else if (mood === 'calm') pen.line(line, 0.09, [s - 0.16, y], [s + 0.16, y]);
  else pen.arc(line, 0.09, s, y - 0.2, 0.26, 0.16 * Math.PI, 0.84 * Math.PI);
  hat?.(pen);
}

// ── A view from below. Heights are in the unit of the floor: a grown-up is 1.6 tall. ─────────

/** Somebody stands at `base`; everything above the glass gets smaller and slides along `lean`. */
interface Stand {
  base: Dot;
  /** Where the toes point */
  facing: number;
  lean: Dot;
}
interface Spot {
  at: Dot;
  scale: number;
}
function above({ base, facing, lean }: Stand, side: number, ahead: number, height: number): Spot {
  const scale = 1 / (1 + 1.05 * height);
  const [c, s] = [Math.cos(facing), Math.sin(facing)];
  const slide = height / 1.6;
  return { at: [base[0] + (c * ahead - s * side) * scale + lean[0] * slide, base[1] + (s * ahead + c * side) * scale + lean[1] * slide], scale };
}

const SOLE: readonly Dot[] = [[0.03, -0.5], [0.15, -0.42], [0.2, -0.25], [0.165, -0.04], [0.115, 0.12], [0.13, 0.32], [0.08, 0.46], [-0.02, 0.5], [-0.11, 0.42], [-0.12, 0.26], [-0.085, 0.1], [-0.125, -0.1], [-0.155, -0.28], [-0.09, -0.45]];
const sole = (ctx: Ctx, grow = 1) => traceSmooth(ctx, SOLE.map(([x, y]) => [x * grow, y * grow] as const));

interface Shoe {
  upper: string;
  rubber: string;
  tread: string;
}
/** One shoe from below: length one, toes up. The upper shows as a rim around the sole. */
type Footwear = (pen: Pen, shoe: Shoe, skin: string) => void;

const FOOTWEAR: Record<string, Footwear> = {
  boot(pen, { upper, rubber, tread }) {
    pen.form(upper, (c) => sole(c, 1.1), 0.03);
    pen.form(rubber, (c) => sole(c), 0.02);
    pen.clip((c) => sole(c, 0.88), () => {
      for (let i = 0; i < 5; i++) for (const side of [-1, 1]) pen.line(tread, 0.052, [side * 0.015 + 0.02, -0.4 + i * 0.105], [side * 0.2 + 0.02, -0.45 + i * 0.105]);
      for (let i = 0; i < 3; i++) pen.line(tread, 0.05, [-0.2, 0.25 + i * 0.09], [0.2, 0.25 + i * 0.09]);
    });
  },
  sneaker(pen, { upper, rubber, tread }) {
    pen.form(upper, (c) => sole(c, 1.09), 0.03);
    pen.form(rubber, (c) => sole(c), 0.02);
    pen.clip((c) => sole(c, 0.9), () => {
      for (let i = -6; i < 7; i++) if (i < 0 || i > 1) pen.stroke(tread, 0.026, (c) => {
        for (let k = -4; k <= 4; k++) c.lineTo(k * 0.055, i * 0.075 + (k % 2 ? 0.028 : -0.012));
      });
    });
    pen.disc(tread, 0.025, -0.25, 0.095);
    pen.disc(rubber, 0.025, -0.25, 0.062);
    pen.disc(upper, 0.025, -0.25, 0.032);
    pen.disc(upper, 0.01, 0.06, 0.045, 0.028);
  },
  leather(pen, { upper, rubber, tread }) {
    pen.form(upper, (c) => sole(c, 1.07), 0.03);
    const hide = light(pen.look, rubber, 0.3);
    pen.form(hide, (c) => sole(c), 0.02);
    pen.stroke(tread, 0.012, (c) => sole(c, 0.86));
    pen.box(rubber, -0.115, 0.22, 0.24, 0.26, [0.03, 0.03, 0.11, 0.11], 0.02);
    for (const [x, y] of [[-0.06, 0.29], [0.07, 0.29], [-0.055, 0.4], [0.06, 0.4], [0.005, 0.44]] as const) pen.disc(tread, x, y, 0.014);
    // The sole has a hole, and the sock shows
    pen.ball(tread, 0.03, -0.24, 0.062, 0.075, 0.3, 0.018);
    pen.disc(upper, 0.03, -0.235, 0.04, 0.05);
  },
  heel(pen, { upper, rubber }) {
    pen.form(upper, (c) => traceSmooth(c, [[0.02, -0.52], [0.13, -0.38], [0.15, -0.2], [0.08, 0.04], [0.07, 0.26], [0.085, 0.4], [0, 0.48], [-0.09, 0.38], [-0.06, 0.2], [-0.075, 0], [-0.11, -0.2], [-0.08, -0.38]]), 0.03);
    pen.form(light(pen.look, rubber, 0.5), (c) => traceSmooth(c, [[0.02, -0.47], [0.1, -0.36], [0.115, -0.2], [0.05, -0.02], [-0.04, -0.03], [-0.085, -0.2], [-0.055, -0.36]]), 0.018);
    pen.ball(rubber, 0.002, 0.36, 0.05, 0.052, 0, 0.02);
    pen.disc(light(pen.look, rubber, 0.5), -0.012, 0.347, 0.018);
  },
  bare(pen, _shoe, skin) {
    const [warm, line] = [lerpColor(skin, pen.look.single ? pen.look.ink : near(pen.look, 8, 0.55), 0.28), deep(pen.look, skin, 0.35)];
    for (const [x, y, r] of [[-0.085, -0.45, 0.066], [0.02, -0.462, 0.043], [0.095, -0.43, 0.038], [0.155, -0.38, 0.034], [0.2, -0.31, 0.03]] as const) {
      pen.ball(skin, x, y, r, r * 1.1, 0, 0.022);
      pen.disc(warm, x, y + r * 0.1, r * 0.6, r * 0.66);
    }
    pen.form(skin, (c) => traceSmooth(c, [[-0.1, -0.38], [0.03, -0.41], [0.16, -0.34], [0.2, -0.2], [0.17, -0.02], [0.125, 0.16], [0.13, 0.34], [0.05, 0.48], [-0.06, 0.45], [-0.1, 0.3], [-0.05, 0.1], [-0.09, -0.1], [-0.15, -0.26]]), 0.025);
    pen.disc(warm, 0.02, -0.25, 0.14, 0.095, 0.2);
    pen.disc(warm, 0.015, 0.34, 0.08, 0.095);
    pen.curve(line, 0.012, [[-0.02, -0.08], [0.02, 0.04], [0.02, 0.16]]);
  },
  sock(pen, { upper, rubber, tread }, skin) {
    pen.form(upper, (c) => sole(c, 1.04), 0.03);
    pen.clip((c) => sole(c, 1.02), () => {
      for (let i = -1; i < 4; i++) pen.line(tread, 0.05, [-0.25, i * 0.1], [0.25, i * 0.1]);
      pen.disc(rubber, 0, 0.42, 0.2, 0.14);
      pen.disc(rubber, 0, -0.5, 0.25, 0.14);
    });
    // One toe looks out
    pen.ball(skin, -0.055, -0.41, 0.062, 0.07, 0, 0.022);
    pen.disc(lerpColor(skin, pen.look.ink, 0.14), -0.055, -0.4, 0.035, 0.04);
  },
  welly(pen, { upper, tread }) {
    pen.form(upper, (c) => sole(c, 1.12), 0.03);
    pen.form(light(pen.look, upper, 0.35), (c) => sole(c, 0.96), 0.016);
    pen.clip((c) => sole(c, 0.84), () => {
      for (let i = 0; i < 12; i++) if (i !== 6 && i !== 7) pen.curve(deep(pen.look, upper, 0.35), 0.026, [[-0.22, -0.44 + i * 0.08], [0, -0.47 + i * 0.08], [0.22, -0.44 + i * 0.08]]);
    });
    pen.disc(tread, 0.01, 0.075, 0.045, 0.03);
  },
  roller(pen, { upper, rubber, tread }) {
    pen.form(upper, (c) => sole(c, 1.04), 0.03);
    pen.box(lerpColor(rubber, pen.look.pale, 0.55), -0.06, -0.38, 0.14, 0.78, 0.05, 0.02);
    for (const y of [-0.27, 0.3]) {
      pen.line(deep(pen.look, rubber, 0.4), 0.05, [-0.17, y], [0.19, y]);
      for (const x of [-0.19, 0.21]) {
        pen.box(tread, x - 0.055, y - 0.1, 0.11, 0.2, 0.05, 0.022);
        pen.flat(light(pen.look, tread, 0.5), x - 0.02, y - 0.08, 0.03, 0.16, 0.015);
      }
    }
    pen.ball(tread, 0.02, -0.5, 0.075, 0.055, 0, 0.022);
  },
  skate(pen, { upper, rubber }) {
    pen.form(upper, (c) => sole(c, 0.98), 0.03);
    pen.form(light(pen.look, upper, 0.3), (c) => sole(c, 0.78), 0);
    for (const y of [-0.24, 0.27]) pen.box(lerpColor(rubber, pen.look.pale, 0.4), -0.07, y - 0.06, 0.16, 0.12, 0.03, 0.018);
    pen.box(lerpColor(pen.look.pale, rubber, 0.12), -0.016, -0.62, 0.046, 1.2, 0.02, 0.02);
    pen.flat(lerpColor(pen.look.pale, rubber, 0.5), 0.012, -0.58, 0.012, 1.1);
  },
  flipper(pen, { upper, rubber }) {
    pen.form(upper, (c) => traceSmooth(c, [[-0.08, 0.42], [0.06, 0.42], [0.12, 0.2], [0.15, -0.05], [0.33, -0.6], [0.2, -0.76], [0.1, -0.7], [0, -0.8], [-0.1, -0.7], [-0.2, -0.76], [-0.33, -0.6], [-0.15, -0.05], [-0.12, 0.2]]), 0.03);
    for (const x of [-0.17, 0, 0.17]) pen.line(deep(pen.look, upper, 0.3), 0.03, [x * 0.3, 0], [x * 1.15, -0.62]);
    pen.ball(rubber, 0, 0.24, 0.09, 0.14, 0, 0.02);
  },
};
type Kind = keyof typeof FOOTWEAR;
const PLAIN: readonly Kind[] = ['boot', 'sneaker', 'leather', 'heel', 'bare', 'sock', 'welly', 'sneaker', 'boot', 'heel', 'roller', 'leather'];

interface Guest {
  wear: Wear;
  kind: Kind;
  shoe: Shoe;
  own: readonly number[];
}

/** The body above the feet, from the head down to the ankles */
function drawBody(pen: Pen, stand: Stand, { wear, kind, own }: Guest, feet: readonly [Dot, Dot], hands?: readonly [Dot, Dot], held?: (pen: Pen, hand: Dot, scale: number) => void) {
  const { look } = pen;
  const tall = wear.child ? 0.66 : 1;
  const up = (side: number, ahead: number, height: number) => above(stand, side, ahead, height * tall);
  const [hip, chest] = [up(0, 0, 0.84), up(0, 0, 1.3)];
  const along = Math.atan2(stand.lean[1], stand.lean[0]);
  const front = Math.cos(stand.facing - along) > 0;
  const width = (wear.child ? 0.8 : 1) * wear.wide;
  const reach = Math.hypot(chest.at[0] - hip.at[0], chest.at[1] - hip.at[1]);
  // The head looks down at us, or shows its hair
  const headSize = 0.071 * (wear.child ? 1.12 : 1);
  const neck: Dot = [chest.at[0] + Math.cos(along) * 0.055, chest.at[1] + Math.sin(along) * 0.055];
  pen.limb(wear.skin, [chest.at, neck], [0.03, 0.028], 0);
  const glance = Math.max(-0.7, Math.min(0.7, Math.sin(stand.facing - along) * 1.4));
  pen.at(neck[0] + Math.cos(along) * headSize * 0.82, neck[1] + Math.sin(along) * headSize * 0.82, headSize, (head) => drawHead(head, wear, glance, !front, pick(['smile', 'open', 'smile', 'calm', 'laugh'] as const, own[0])), along + Math.PI / 2 + (own[1] - 0.5) * 0.5, false, 0.1);
  // Trunk, a little wider at the shoulders
  const trunk = wear.top;
  pen.limb(trunk, [chest.at, hip.at], [0.086 * width, 0.098 * width]);
  if (wear.cloth === 1 || wear.cloth === 4) for (const t of wear.cloth === 1 ? [0.05, 0.35, 0.65, 0.95] : [0.45]) {
    const [x, y] = between(chest.at, hip.at, t);
    const half = 0.082 * width;
    pen.line(wear.trim, wear.cloth === 1 ? 0.018 : 0.05, [x - Math.sin(along) * half, y + Math.cos(along) * half], [x + Math.sin(along) * half, y - Math.cos(along) * half]);
  }
  for (const i of [0, 1] as const) {
    const side = i ? 1 : -1;
    // Arms hang beside the trunk, seen across the lean
    const [ax, ay] = [-Math.sin(along) * side, Math.cos(along) * side];
    const shoulder: Dot = [chest.at[0] + ax * 0.08 * width, chest.at[1] + ay * 0.08 * width];
    const swing = 0.05 + own[2 + i] * 0.07;
    const hand: Dot = hands?.[i] ?? [hip.at[0] + ax * (0.115 * width + swing) + Math.cos(along) * (own[4 + i] - 0.4) * reach * 0.8, hip.at[1] + ay * (0.115 * width + swing) + Math.sin(along) * (own[4 + i] - 0.4) * reach * 0.8];
    const joint = elbow(shoulder, hand, 0.1, 0.1, i ? -1 : 1);
    pen.limb(deep(look, trunk, 0.12), [shoulder, joint, hand], [0.03, 0.03, 0.028]);
    pen.ball(wear.skin, hand[0] + (hand[0] - joint[0]) * 0.2, hand[1] + (hand[1] - joint[1]) * 0.2, 0.026);
    if (i && held) held(pen, hand, hip.scale);
  }
  // Hem of the coat, with its dark inside, or a skirt over leggings
  const skirt = wear.cut === 'skirt' || wear.cut === 'dress';
  const hem = up(0, 0, skirt ? 0.56 : wear.cut === 'coat' ? 0.6 : 0.8);
  const hemSize = (skirt ? 0.3 : wear.cut === 'coat' ? 0.235 : 0.195) * hem.scale * width;
  const cloth = wear.cut === 'skirt' ? wear.low : trunk;
  const legColor = skirt ? distinct(cloth, [deep(look, wear.trim, 0.2), look.ink, look.pale], 80) : wear.low;
  if (skirt || wear.cut === 'coat') pen.limb(cloth, [hip.at, hem.at], [0.108 * width, hemSize]);
  if (skirt) {
    const folds = 11;
    pen.form(cloth, (c) => traceSmooth(c, Array.from({ length: folds * 2 }, (_, i) => polar(hemSize * (i % 2 ? 1.1 : 0.96), (i / folds / 2) * TAU, ...hem.at))));
  } else pen.ball(cloth, hem.at[0], hem.at[1], hemSize, hemSize * 0.94);
  pen.disc(deep(look, cloth, 0.5), hem.at[0], hem.at[1], hemSize * 0.86, hemSize * 0.8);
  for (const i of [0, 1] as const) {
    const side = i ? 1 : -1;
    const [thigh, knee] = [up(side * 0.1, 0, 0.76), up((side * 0.1 + feet[i][0]) / 2, 0.05 + feet[i][1] / 2, 0.44)];
    const ankle = up(feet[i][0], feet[i][1] - 0.05, 0.05);
    const w = width * (kind === 'welly' ? 1.1 : 1);
    pen.limb(legColor, [thigh.at, knee.at, ankle.at], [0.042 * w, 0.048 * w, 0.056 * w]);
    if (kind === 'welly' || kind === 'boot') {
      const top = up(feet[i][0], feet[i][1] - 0.05, 0.3);
      pen.limb(deep(look, pick([wear.trim, look.ink], own[6]), 0.1), [top.at, ankle.at], [0.054 * w, 0.06 * w]);
    }
  }
}

/** Soles on the glass, with the soft shade of their contact */
function drawSoles(pen: Pen, stand: Stand, guest: Guest, feet: readonly [Dot, Dot], turns: readonly [number, number] = [-0.14, 0.14]) {
  const length = guest.wear.child ? 0.225 : 0.305;
  for (const i of [0, 1] as const) {
    const { at } = above(stand, feet[i][0], feet[i][1], 0);
    pen.at(at[0], at[1], length, (p) => {
      p.form(withAlpha(p.look.ink, 0.13), (c) => sole(c, 1.36), 0);
      p.form(withAlpha(p.look.ink, 0.16), (c) => sole(c, 1.2), 0);
      FOOTWEAR[guest.kind](p, guest.shoe, guest.wear.skin);
    }, stand.facing + Math.PI / 2 + turns[i], !i);
  }
}

const strideOf = (own: readonly number[], child: boolean): [Dot, Dot] => {
  const [gap, step] = [child ? 0.085 : 0.115, (own[7] - 0.5) * (child ? 0.14 : 0.24)];
  return [[-gap, step], [gap, -step]];
};

// ── Special visitors: what is above the glass first, then what touches it ─────────

interface Scene {
  pen: Pen;
  stand: Stand;
  own: readonly number[];
  guest: (roll: number, change?: Partial<Wear>, kind?: Kind) => Guest;
  color: (index: number) => string;
}
interface Special {
  body: (scene: Scene) => void;
  touch: (scene: Scene) => void;
}
const shade = (pen: Pen, x: number, y: number, rx: number, ry = rx) => {
  pen.disc(withAlpha(pen.look.ink, 0.12), x, y, rx * 1.28, ry * 1.28);
  pen.disc(withAlpha(pen.look.ink, 0.15), x, y, rx * 1.12, ry * 1.12);
};
/** Runs a drawing in the frame of a stand: toes up, one unit is one unit of the floor */
const framed = ({ pen, stand }: Scene, height: number, draw: (pen: Pen) => void) => {
  const { at, scale } = above(stand, 0, 0, height);
  pen.at(at[0], at[1], scale, draw, stand.facing + Math.PI / 2);
};
const furOf = ({ pen, own }: Scene) => pick(pen.look.hairs.slice(1), own[8]);
const pad = (pen: Pen, x: number, y: number, r: number, fur: string, bean: string, turn = 0) => pen.at(x, y, r, (p) => {
  shade(p, 0, 0, 1);
  p.blob(fur, [[0, -1.05], [0.72, -0.86], [1, -0.1], [0.72, 0.8], [0, 0.98], [-0.72, 0.8], [-1, -0.1], [-0.72, -0.86]], 0.09);
  p.blob(bean, [[0, -0.12], [0.5, 0.3], [0.36, 0.66], [0, 0.56], [-0.36, 0.66], [-0.5, 0.3]], 0);
  for (const [px, py] of [[-0.62, -0.16], [-0.24, -0.58], [0.24, -0.58], [0.62, -0.16]] as const) p.disc(bean, px, py, 0.17, 0.23, px * 0.5);
}, turn);

const pairOf = (scene: Scene): [Guest, Stand, [Dot, Dot], Guest, Stand, [Dot, Dot]] => {
  const { stand, own } = scene;
  const [c, s] = [Math.cos(stand.facing), Math.sin(stand.facing)];
  const place = (ahead: number, turn: number, shift: number): Stand => ({ base: [stand.base[0] + c * ahead - s * shift, stand.base[1] + s * ahead + c * shift], facing: stand.facing + turn, lean: [stand.lean[0] - c * ahead * 0.5 - s * shift * -0.4, stand.lean[1] - s * ahead * 0.5 + c * shift * -0.4] });
  const lead = scene.guest(own[9], { cut: 'trousers', child: false }, 'leather');
  const other = scene.guest(own[10], { cut: 'dress', child: false, beard: 0 }, 'heel');
  return [lead, place(-0.17, 0, -0.03), [[-0.09, 0.06], [0.1, -0.05]], other, place(0.17, Math.PI, 0.03), [[-0.08, -0.03], [0.09, 0.07]]];
};

const SPECIALS: readonly Special[] = [
  { // Somebody has noticed us and lies flat
    body(scene) {
      const { pen, own } = scene;
      const { wear } = scene.guest(own[9], { child: false, cut: 'trousers', specs: false });
      framed(scene, 0, (p) => {
        const { look } = p;
        shade(p, 0, 0.1, 0.2, 0.26);
        for (const side of [-1, 1]) {
          p.limb(wear.low, [[side * 0.07, 0.26], [side * 0.1, 0.44], [side * 0.13, 0.6]], [0.075, 0.066, 0.05]);
          p.ball(wear.shoe, side * 0.145, 0.655, 0.045, 0.075, side * -0.2);
        }
        p.blob(wear.top, [[0, -0.14], [0.15, -0.1], [0.18, 0.02], [0.14, 0.26], [0, 0.31], [-0.14, 0.26], [-0.18, 0.02], [-0.15, -0.1]]);
        for (let i = 0; i < 4; i++) p.curve(wear.trim, 0.022, [[-0.145, -0.02 + i * 0.075], [0, 0.005 + i * 0.075], [0.145, -0.02 + i * 0.075]]);
      });
      void pen;
    },
    touch(scene) {
      const { wear } = scene.guest(scene.own[9], { child: false, cut: 'trousers', specs: false });
      framed(scene, 0, (p) => {
        const { look } = p;
        const press = light(look, wear.skin, 0.35);
        for (const side of [-1, 1]) {
          p.limb(wear.top, [[side * 0.14, -0.05], [side * 0.27, -0.08], [side * 0.235, -0.2]], [0.052, 0.046, 0.04]);
        }
        p.disc(withAlpha(look.ink, 0.14), 0, -0.24, 0.17, 0.175);
        p.at(0, -0.24, 0.135, (head) => {
          drawHead(head, { ...wear, beard: 0, specs: false }, 0, false, 'open');
          // The nose is flat against the glass
          head.ball(press, 0, 0.24, 0.24, 0.17, 0, 0.05);
          const line = distinct(wear.skin, [look.ink, look.pale], 55);
          for (const side of [-1, 1]) {
            head.disc(line, side * 0.35, 0.0, 0.13, 0.17);
            head.arc(line, 0.08, side * 0.36, -0.16, 0.2, 1.2 * Math.PI, 1.8 * Math.PI);
          }
        }, 0, false, 0.08);
        for (const side of [-1, 1]) p.at(side * 0.215, -0.265, 0.062, (hand) => {
          for (const [x, y, turn] of [[-0.55, -1.05, -0.24], [-0.18, -1.24, -0.08], [0.2, -1.22, 0.08], [0.56, -1.0, 0.24]] as const) hand.limb(wear.skin, [[x * 0.85, -0.3], [x + turn * 0.5, y]], [0.2, 0.17], 0.12);
          hand.limb(wear.skin, [[-0.5, 0.35], [-1.05, -0.2]], [0.22, 0.18], 0.12);
          hand.ball(wear.skin, 0, 0.1, 0.78, 0.74, 0, 0.12);
          hand.disc(press, 0, 0.12, 0.5, 0.46);
          for (const [x, y] of [[-0.62, -1.1], [-0.2, -1.28], [0.23, -1.26], [0.62, -1.05]] as const) hand.disc(press, x, y, 0.12, 0.14);
        }, side * -0.12, side > 0);
      });
    },
  },
  { // A dog looks down
    body(scene) {
      const fur = furOf(scene);
      framed(scene, 0.42, (p) => {
        p.limb(deep(p.look, fur, 0.15), [[0, 0.3], [0.1, 0.44], [0.26, 0.47]], [0.045, 0.035, 0.018]);
        p.blob(fur, [[0, -0.32], [0.19, -0.22], [0.2, 0.04], [0.2, 0.26], [0, 0.36], [-0.2, 0.26], [-0.2, 0.04], [-0.19, -0.22]]);
        p.blob(light(p.look, fur, 0.4), [[0, -0.28], [0.12, -0.18], [0.1, 0.06], [0.11, 0.24], [0, 0.29], [-0.11, 0.24], [-0.1, 0.06], [-0.12, -0.18]], 0);
      });
    },
    touch(scene) {
      const { pen, stand, own, color } = scene;
      const { look } = pen;
      const fur = furOf(scene);
      const bean = lerpColor(look.ink, fur, 0.12);
      for (const [x, y] of [[-0.13, -0.2], [0.13, -0.2], [-0.15, 0.16], [0.15, 0.16]] as const) {
        const [foot, joint] = [above(stand, x, -y, 0), above(stand, x * 0.9, -y * 0.86, 0.36)];
        pen.limb(fur, [joint.at, foot.at], [0.05, 0.048]);
        pad(pen, foot.at[0], foot.at[1], 0.068, fur, bean, stand.facing + Math.PI / 2);
      }
      framed(scene, 0.12, (p) => {
        p.box(color(3), -0.11, -0.27, 0.22, 0.05, 0.025);
        p.at(0, -0.36, 0.17, (h) => {
          for (const side of [-1, 1]) h.blob(deep(look, fur, 0.35), [[side * 0.62, -0.5], [side * 1.16, -0.34], [side * 1.3, 0.36], [side * 1.0, 0.76], [side * 0.72, 0.2]], 0.07);
          h.blob(fur, [[0, -0.92], [0.66, -0.7], [0.86, 0], [0.6, 0.7], [0, 0.94], [-0.6, 0.7], [-0.86, 0], [-0.66, -0.7]], 0.07);
          h.blob(light(look, fur, 0.55), [[0, -0.7], [0.18, -0.2], [0.52, 0.16], [0.42, 0.7], [0, 0.9], [-0.42, 0.7], [-0.52, 0.16], [-0.18, -0.2]], 0);
          for (const side of [-1, 1]) {
            h.disc(look.ink, side * 0.42, -0.22, 0.12, 0.15);
            h.disc(look.pale, side * 0.42 - 0.04, -0.27, 0.045);
          }
          h.ball(look.ink, 0, 0.18, 0.27, 0.2, 0, 0);
          h.disc(withAlpha(look.pale, 0.5), -0.08, 0.11, 0.09, 0.05);
          h.curve(look.ink, 0.06, [[-0.3, 0.52], [-0.14, 0.62], [0, 0.46], [0.14, 0.62], [0.3, 0.52]]);
          if (own[11] < 0.7) h.blob(look.single ? lerpColor(look.ink, look.pale, 0.6) : near(look, 355, 0.55), [[-0.13, 0.6], [0.13, 0.6], [0.16, 0.95], [0, 1.08], [-0.16, 0.95]], 0.06);
        });
      });
    },
  },
  { // A cat sits on the glass like a loaf
    body: () => undefined,
    touch(scene) {
      const fur = furOf(scene);
      const { look } = scene.pen;
      const bean = look.single ? lerpColor(look.ink, look.pale, 0.55) : lerpColor(near(look, 355, 0.65), look.pale, 0.15);
      framed(scene, 0, (p) => {
        shade(p, 0, 0, 0.2, 0.27);
        p.limb(deep(look, fur, 0.18), [[0.08, 0.22], [0.24, 0.26], [0.27, 0.06], [0.23, -0.06]], [0.045, 0.045, 0.04, 0.03]);
        for (const side of [-1, 1]) {
          p.poly(fur, [[side * 0.05, -0.27], [side * 0.145, -0.37], [side * 0.15, -0.22]]);
          p.facet(bean, [side * 0.082, -0.275], [side * 0.132, -0.33], [side * 0.134, -0.245]);
        }
        p.ball(fur, 0, -0.2, 0.15, 0.13);
        const fluff = Array.from({ length: 44 }, (_, i) => polar(i % 2 ? 1 : 0.94, (i / 44) * TAU)).map(([x, y]) => [x * 0.195 * (1 + 0.1 * y), y * 0.255 + 0.02] as const);
        p.poly(fur, fluff);
        p.blob(light(look, fur, 0.45), [[0, -0.15], [0.1, -0.08], [0.12, 0.1], [0.06, 0.2], [-0.06, 0.2], [-0.12, 0.1], [-0.1, -0.08]], 0);
        for (const [x, y, turn] of [[-0.065, -0.12, 0.3], [0.065, -0.12, -0.3], [-0.08, 0.15, 2.7], [0.08, 0.15, -2.7]] as const) pad(p, x, y, 0.05, light(look, fur, 0.62), bean, turn);
        // The chin rests at the edge, seen from below
        p.ball(light(look, fur, 0.55), 0, -0.262, 0.062, 0.045);
        p.disc(bean, 0, -0.29, 0.016, 0.011);
        for (const side of [-1, 1]) for (const k of [-1, 1]) p.line(look.night ? look.pale : look.ink, 0.004, [side * 0.05, -0.27], [side * 0.19, -0.29 + k * 0.022]);
      });
    },
  },
  { // A couple dances
    body(scene) {
      const [a, sa, fa, b, sb, fb] = pairOf(scene);
      const [ha, hb] = [above(sa, 0, 0.1, 1.05).at, above(sb, 0, 0.1, 1.05).at];
      const reach = (stand: Stand, side: number): Dot => above(stand, side * 0.62, 0.32, 1.1).at;
      drawBody(scene.pen, sb, b, fb, [hb, reach(sb, 1)]);
      drawBody(scene.pen, sa, a, fa, [reach(sa, -1), ha]);
    },
    touch(scene) {
      const [a, sa, fa, b, sb, fb] = pairOf(scene);
      drawSoles(scene.pen, sa, a, fa);
      drawSoles(scene.pen, sb, b, fb);
      framed(scene, 0, (p) => {
        for (const side of [-1, 1]) p.stroke(withAlpha(p.look.night ? p.look.pale : p.look.ink, 0.45), 0.01, (c) => c.arc(0, 0, 0.42, side * 0.5 - (side < 0 ? Math.PI * 0.1 : 0), side * 0.5 + (side > 0 ? Math.PI * 0.1 : 0)));
      });
    },
  },
  { // A chair with chewing gum, and the one who sits on it
    body(scene) {
      const { stand, own } = scene;
      const guest = scene.guest(own[9], { child: false, cut: 'trousers' }, 'sneaker');
      const { pen, color } = scene;
      const { look } = pen;
      const sitter: Stand = { ...stand, base: above(stand, 0, -0.06, 0).at };
      const [hip, chest] = [above(sitter, 0, 0, 0.62), above(sitter, 0, 0, 1.12)];
      const along = Math.atan2(stand.lean[1], stand.lean[0]);
      pen.limb(guest.wear.top, [chest.at, hip.at], [0.1, 0.12]);
      pen.at(chest.at[0] + Math.cos(along) * 0.12, chest.at[1] + Math.sin(along) * 0.12, 0.076, (head) => drawHead(head, guest.wear, 0.3, false, 'calm'), along + Math.PI / 2, false, 0.1);
      const wood = look.single ? look.brights[0] : toned(look, near(look, 28, 0.42), 0.42);
      framed(scene, 0.46, (p) => {
        p.box(deep(look, wood, 0.25), -0.215, 0.17, 0.43, 0.1, 0.04);
        p.box(wood, -0.23, -0.23, 0.46, 0.46, 0.05);
        for (const t of [-0.13, 0, 0.13]) p.line(deep(look, wood, 0.25), 0.008, [t, -0.2], [t, 0.2]);
        for (const y of [-0.18, 0.18]) p.box(deep(look, wood, 0.18), -0.2, y - 0.022, 0.4, 0.044, 0.01, 0.006);
        // Chewing gum of many years
        for (const [i, [x, y, r]] of ([[-0.08, -0.06, 0.04], [0.05, 0.02, 0.05], [-0.03, 0.09, 0.03], [0.11, -0.1, 0.034], [0.13, 0.09, 0.026]] as const).entries()) {
          const gum = i % 2 ? light(look, color(5), 0.35) : look.single ? look.pale : light(look, near(look, 350, 0.6), 0.3);
          p.blob(gum, [[x - r, y], [x - r * 0.3, y - r * 0.8], [x + r * 0.8, y - r * 0.6], [x + r, y + r * 0.3], [x + r * 0.1, y + r * 0.9], [x - r * 0.7, y + r * 0.6]]);
          p.disc(withAlpha(look.pale, 0.6), x - r * 0.3, y - r * 0.25, r * 0.22);
        }
      });
      for (const side of [-1, 1]) {
        const [seat, knee, ankle] = [above(stand, side * 0.1, 0.1, 0.5), above(stand, side * 0.1, 0.42, 0.42), above(stand, side * 0.1, 0.36, 0.05)];
        pen.limb(guest.wear.low, [seat.at, knee.at, ankle.at], [0.06, 0.066, 0.058]);
      }
    },
    touch(scene) {
      const { pen, stand, own } = scene;
      const { look } = pen;
      const metal = lerpColor(look.ink, look.pale, 0.55);
      for (const [x, y] of [[-0.21, 0.2], [0.21, 0.2], [-0.21, -0.22], [0.21, -0.22]] as const) {
        const [foot, top] = [above(stand, x * 1.1, y * 1.1, 0), above(stand, x * 0.92, y * 0.92, 0.45)];
        pen.limb(metal, [top.at, foot.at], [0.018, 0.026]);
        shade(pen, foot.at[0], foot.at[1], 0.042);
        pen.ball(look.ink, foot.at[0], foot.at[1], 0.04);
        pen.disc(metal, foot.at[0], foot.at[1], 0.02);
      }
      drawSoles(pen, { ...stand, base: above(stand, 0, 0.42, 0).at }, scene.guest(own[9], { child: false, cut: 'trousers' }, 'sneaker'), [[-0.1, 0], [0.1, 0.03]]);
    },
  },
  { // A dropped ice cream
    body: () => undefined,
    touch(scene) {
      const { color, own } = scene;
      const { look } = scene.pen;
      const [one, two] = [light(look, color(1), 0.3), light(look, color(4), 0.45)];
      framed(scene, 0, (p) => {
        const splat = Array.from({ length: 11 }, (_, i) => polar(0.13 + 0.075 * ((own[(i % 6) + 2] + i * 0.37) % 1), ((i + own[7]) / 11) * TAU));
        p.form(withAlpha(look.ink, 0.15), (c) => traceSmooth(c, splat.map(([x, y]) => [x * 1.12, y * 1.12] as const)), 0);
        const waffle = look.single ? look.brights[0] : near(look, 36, 0.6);
        p.at(0.02, -0.06, 1, (cone) => {
          cone.poly(waffle, [[-0.09, -0.02], [0.09, -0.02], [0.02, -0.34], [-0.02, -0.34]]);
          for (const k of [0, 1, 2, 3]) {
            cone.line(deep(look, waffle, 0.35), 0.008, [-0.08 + k * 0.01, -0.05 - k * 0.07], [0.07 - k * 0.018, -0.1 - k * 0.07]);
            cone.line(deep(look, waffle, 0.35), 0.008, [0.08 - k * 0.01, -0.05 - k * 0.07], [-0.07 + k * 0.018, -0.1 - k * 0.07]);
          }
        }, 0.4);
        p.blob(one, splat, 0.008);
        p.ball(two, -0.02, 0.015, 0.105, 0.1);
        p.disc(light(look, two, 0.5), -0.03, 0.01, 0.07, 0.066);
        for (const [x, y] of [[0.22, 0.08], [-0.21, -0.1], [0.12, 0.21]] as const) p.ball(one, x, y, 0.022, 0.018, 0, 0.007);
        for (let i = 0; i < 9; i++) p.at(...polar(0.03 + (i % 3) * 0.045, i * 2.2, -0.02, 0.01), 0.02, (q) => q.box(color(i), -0.5, -0.2, 1, 0.4, 0.2, 0), i * 1.3);
      });
    },
  },
  { // A skateboard, its picture seen best from here
    body(scene) {
      const { pen, stand, own } = scene;
      const guest = scene.guest(own[9], { cut: 'trousers' }, 'sneaker');
      drawBody(pen, { ...stand, facing: stand.facing + Math.PI / 2 }, guest, [[-0.19, 0.0], [0.17, 0.0]]);
    },
    touch(scene) {
      const { color, own } = scene;
      const { look } = scene.pen;
      const deck = color(2);
      const paint = distinct(deck, [color(4), color(5), look.pale], 90);
      framed(scene, 0.06, (p) => {
        const board = (c: Ctx) => c.roundRect(-0.115, -0.4, 0.23, 0.8, 0.11);
        for (const y of [-0.19, 0.17]) p.at(-0.02, y, 0.25, (q) => q.form(color(6), (c) => sole(c, 0.95), 0.03), -Math.PI / 2);
        p.form(deck, board);
        p.clip(board, () => {
          if (own[12] < 0.5) for (let i = -5; i < 6; i++) p.curve(i % 2 ? paint : light(look, deck, 0.5), 0.03, [[-0.14, i * 0.09], [-0.04, i * 0.09 - 0.05], [0.04, i * 0.09 + 0.05], [0.14, i * 0.09]]);
          else {
            for (let i = 0; i < 12; i++) p.facet(i % 2 ? paint : deck, [0, 0], polar(0.5, (i / 12) * TAU), polar(0.5, ((i + 1) / 12) * TAU));
          }
          p.ball(look.pale, 0, 0, 0.085);
          for (const side of [-1, 1]) p.disc(look.ink, side * 0.03, -0.015, 0.013, 0.018);
          p.arc(look.ink, 0.011, 0, 0.005, 0.04, 0.15 * Math.PI, 0.85 * Math.PI);
        });
        for (const y of [-0.25, 0.25]) {
          p.box(lerpColor(look.ink, look.pale, 0.5), -0.1, y - 0.022, 0.2, 0.044, 0.01);
          for (const x of [-0.12, 0.12]) {
            shade(p, x, y, 0.036, 0.05);
            p.box(look.pale, x - 0.034, y - 0.05, 0.068, 0.1, 0.026);
            p.flat(lerpColor(look.pale, look.ink, 0.25), x - 0.01, y - 0.045, 0.02, 0.09, 0.01);
          }
        }
      });
    },
  },
  { // A duck crosses
    body(scene) {
      const { look } = scene.pen;
      framed(scene, 0.2, (p) => {
        const white = lerpColor(look.pale, look.brights[0], 0.08);
        p.blob(white, [[0, -0.18], [0.14, -0.08], [0.15, 0.1], [0.05, 0.24], [0, 0.3], [-0.05, 0.24], [-0.15, 0.1], [-0.14, -0.08]]);
        p.limb(white, [[0, -0.12], [0, -0.24]], [0.06, 0.05]);
        p.ball(white, 0, -0.27, 0.075, 0.07);
        const bill = look.single ? look.brights[0] : near(look, 38, 0.62);
        p.blob(bill, [[-0.045, -0.31], [0.045, -0.31], [0.055, -0.4], [0, -0.43], [-0.055, -0.4]]);
        for (const side of [-1, 1]) p.disc(look.ink, side * 0.052, -0.29, 0.012);
        for (const side of [-1, 1]) p.curve(lerpColor(white, look.ink, 0.3), 0.01, [[side * 0.1, -0.04], [side * 0.11, 0.08], [side * 0.05, 0.18]]);
      });
    },
    touch(scene) {
      const { pen, stand } = scene;
      const web = pen.look.single ? pen.look.brights[1] : near(pen.look, 26, 0.55);
      for (const [x, y, turn] of [[-0.09, 0.04, 0.3], [0.09, -0.1, -0.24]] as const) {
        const { at } = above(stand, x, y, 0);
        pen.at(at[0], at[1], 0.085, (p) => {
          shade(p, 0, -0.1, 0.9);
          p.form(web, (c) => {
            c.moveTo(0, 0.8);
            c.lineTo(-0.95, -0.55);
            c.quadraticCurveTo(-0.5, -0.5, -0.36, -0.86);
            c.quadraticCurveTo(0, -0.62, 0.36, -0.86);
            c.quadraticCurveTo(0.5, -0.5, 0.95, -0.55);
            c.closePath();
          }, 0.09);
          for (const tip of [[-0.78, -0.45], [-0.3, -0.7], [0.3, -0.7], [0.78, -0.45]] as const) p.line(deep(p.look, web, 0.35), 0.08, [0, 0.55], tip);
        }, stand.facing + Math.PI / 2 + turn);
      }
    },
  },
  { // A diver in flippers
    body(scene) {
      const { pen, stand, own, color } = scene;
      const guest = scene.guest(own[9], { cut: 'trousers', child: false }, 'flipper');
      drawBody(pen, stand, guest, [[-0.13, 0], [0.13, 0]]);
      void color;
    },
    touch(scene) {
      const { pen, stand, own } = scene;
      drawSoles(pen, stand, scene.guest(own[9], { cut: 'trousers', child: false }, 'flipper'), [[-0.13, 0], [0.13, 0]], [-0.24, 0.24]);
      for (const [x, y, r] of [[0.3, 0.16, 0.022], [-0.3, 0.02, 0.016], [0.02, -0.26, 0.02], [0.24, -0.2, 0.012]] as const) {
        const { at } = above(stand, x, y, 0);
        pen.ball(light(pen.look, near(pen.look, 205, 0.7), 0.5), at[0], at[1], r, r, 0, 0.005);
      }
    },
  },
  { // A snail on its own silver road
    body(scene) {
      framed(scene, 0, (p) => p.curve(withAlpha(p.look.pale, 0.55), 0.06, [[0, 0.1], [0.05, 0.3], [-0.06, 0.5], [0.04, 0.72]]));
    },
    touch(scene) {
      const { color } = scene;
      const { look } = scene.pen;
      framed(scene, 0, (p) => {
        const flesh = lerpColor(look.pale, look.single ? look.brights[0] : near(look, 32, 0.5), 0.45);
        p.at(0.07, 0.02, 0.125, (s) => {
          s.ball(color(1), 0, 0, 1, 1, 0, 0.06);
          s.stroke(light(look, color(1), 0.5), 0.15, (c) => {
            for (let i = 0; i < 40; i++) c.lineTo(...polar(0.82 - i * 0.02, i * 0.36));
          });
        });
        shade(p, -0.02, 0.0, 0.07, 0.2);
        for (const side of [-1, 1]) {
          p.limb(flesh, [[side * 0.03, -0.2], [side * 0.06, -0.29]], [0.011, 0.008]);
          p.ball(look.ink, side * 0.062, -0.3, 0.014, 0.014, 0, 0);
        }
        p.form(flesh, (c) => traceSmooth(c, Array.from({ length: 26 }, (_, i) => {
          const a = (i / 26) * TAU;
          return [-0.01 + Math.cos(a) * (0.072 + (i % 2) * 0.008) * (1 - 0.25 * Math.sin(a)), Math.sin(a) * 0.215 + 0.0] as const;
        })));
        for (let i = 0; i < 6; i++) p.curve(lerpColor(flesh, look.ink, 0.2), 0.009, [[-0.05, -0.1 + i * 0.045], [-0.01, -0.085 + i * 0.045], [0.03, -0.1 + i * 0.045]]);
        p.arc(look.ink, 0.007, -0.01, -0.175, 0.02, 0.1 * Math.PI, 0.9 * Math.PI);
      });
    },
  },
  { // A mop and a bucket
    body(scene) {
      const { pen, stand, own } = scene;
      const guest = scene.guest(own[9], { cut: 'trousers', child: false }, 'welly');
      const mop = above(stand, 0.34, 0.2, 0).at;
      drawBody(pen, stand, guest, strideOf(own, false));
      const grip = above(stand, 0.14, 0.05, 1.1).at;
      pen.limb(pen.look.single ? pen.look.brights[0] : near(pen.look, 34, 0.5), [grip, mop], [0.012, 0.02]);
    },
    touch(scene) {
      const { pen, stand, own, color } = scene;
      const { look } = pen;
      drawSoles(pen, stand, scene.guest(own[9], { cut: 'trousers', child: false }, 'welly'), strideOf(own, false));
      const [mop, pail] = [above(stand, 0.34, 0.2, 0).at, above(stand, -0.32, -0.12, 0).at];
      pen.at(mop[0], mop[1], 0.13, (p) => {
        shade(p, 0, 0, 1);
        for (let i = 0; i < 13; i++) p.limb(i % 2 ? look.pale : lerpColor(look.pale, look.ink, 0.16), [[0, 0], polar(0.55, i * 0.483 + 0.1), polar(1.08, i * 0.483)], [0.14, 0.17, 0.12], 0.06);
        p.ball(color(2), 0, 0, 0.32, 0.32, 0, 0.06);
      });
      for (let i = 0; i < 8; i++) {
        const [x, y] = polar(0.17 + (i % 3) * 0.03, i * 0.8, ...mop);
        pen.ball(withAlpha(look.pale, 0.8), x, y, 0.014 + (i % 3) * 0.009, undefined, 0, 0);
      }
      shade(pen, pail[0], pail[1], 0.1);
      pen.ball(color(3), pail[0], pail[1], 0.115);
      pen.ball(deep(look, color(3), 0.2), pail[0], pail[1], 0.085, 0.085, 0, 0.006);
      pen.disc(color(3), pail[0], pail[1], 0.07);
    },
  },
];

// scheme-mode: semantic
export const glassFloorSoles: PatternGenerator = {
  name: 'glass-floor-soles',
  displayName: 'Glass Floor Soles',
  description: 'The world from below through a glass floor: soles of boots, heels and bare feet, skates and wheels, a dog who looks down, a dropped ice cream, a chair with chewing gum, a dancing couple and somebody who lies flat because they have noticed you.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const [places, details, order, joints] = [forkRand(rand), forkPlaces(rand), forkRand(rand), forkPlaces(rand)];
    const [slideX, slideY, firstColor] = rolls(rand, 3);
    const floorSize = getParam(options, paramDefs, 'floorSize');
    const footfall = getParam(options, paramDefs, 'footfall');
    const surprises = getParam(options, paramDefs, 'surprises');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), floorSize * 0.68, 185);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // The sky far above, then its clouds
    const blue = near(look, 205, night ? 0.3 : 0.72);
    const sky = lerpColor(bg, blue, night ? 0.42 : 0.55);
    const cloud = lerpColor(sky, pale, night ? 0.13 : 0.5);
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0075);
    const cell = 1.1;
    for (let row = Math.floor(-halfY / cell) - 1; row <= halfY / cell + 1; row++) for (let col = Math.floor(-halfX / cell) - 1; col <= halfX / cell + 1; col++) {
      const own = rolls(joints(col, row, 1), 6);
      const [x, y] = [(col + own[0]) * cell, (row + own[1]) * cell];
      for (let i = 0; i < 5; i++) pen.disc(cloud, x + (i - 2) * 0.12, y + (i % 2 ? -0.035 : 0.02), 0.11 + ((own[2] * 7 + i * 0.37) % 1) * 0.08, 0.07 + ((own[3] * 5 + i * 0.61) % 1) * 0.05);
    }
    // Glass plates: joints with a light edge, and broad glints
    const plate = 0.74;
    const [ox, oy] = [(slideX - 0.5) * plate, (slideY - 0.5) * plate];
    const [c0, c1] = [Math.floor((-halfX - ox) / plate) - 1, Math.ceil((halfX - ox) / plate)];
    const [r0, r1] = [Math.floor((-halfY - oy) / plate) - 1, Math.ceil((halfY - oy) / plate)];
    const glints = () => {
      for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
        const own = rolls(joints(col, row), 4);
        if (own[0] > 0.6) continue;
        const [x, y] = [ox + col * plate, oy + row * plate];
        pen.clip((c) => c.rect(x + 0.02, y + 0.02, plate - 0.04, plate - 0.04), () => {
          const from = own[1] * plate;
          for (const [start, wide] of [[from, 0.11], [from + 0.16, 0.035]]) pen.facet(withAlpha(pale, night ? 0.07 : 0.22), [x + start, y], [x + start + wide, y], [x + start + wide - 0.5, y + plate], [x + start - 0.5, y + plate]);
        });
      }
    };
    glints();
    const joint = night ? lerpColor(sky, pale, 0.3) : lerpColor(sky, ink, 0.3);
    for (const [first, last, off, far] of [[c0, c1, ox, halfY], [r0, r1, oy, halfX]] as const) for (let i = first; i <= last + 1; i++) {
      const t = off + i * plate;
      const across = off === ox && far === halfY && first === c0;
      const line = (shift: number, color: string, wide: number) => (across ? pen.line(color, wide, [t + shift, -far], [t + shift, far]) : pen.line(color, wide, [-far, t + shift], [far, t + shift]));
      line(0, joint, 0.026);
      line(-0.009, lerpColor(joint, pale, 0.45), 0.006);
    }
    for (let row = r0; row <= r1 + 1; row++) for (let col = c0; col <= c1 + 1; col++) {
      pen.ball(lerpColor(joint, pale, 0.35), ox + col * plate, oy + row * plate, 0.03, 0.03, 0, 0.007);
      pen.disc(joint, ox + col * plate, oy + row * plate, 0.012);
    }

    // Everybody who is on the floor
    const granularity = Math.min(width, height) / unit;
    const items = tossLayout(places, { width, height, granularity, gap: 0.015, tiers: [{ radius: 0.31, jitter: 0.08, fill: 0.8 }, { radius: 0.185, jitter: 0.1, fill: 1 }, { radius: 0.045, jitter: 0.3, fill: 0.16 }] });
    const deck = Array.from({ length: SPECIALS.length }, (_, i) => i).map((i) => [order(), i] as const).sort((a, b) => a[0] - b[0]).map(([, i]) => i);
    const small = [2, 5, 7, 9];
    const colors = brights.filter((color) => contrastRatio(color, sky) >= 1.25);
    const pool = colors.length > 1 ? colors : [...brights, night ? pale : ink];
    const cast = items.map((item) => {
      const [x, y] = [(item.x - width / 2) / unit, (item.y - height / 2) / unit];
      const own = rolls(item.rand, 16);
      const far = Math.hypot(x, y);
      const away = far < 0.05 ? own[13] * TAU : Math.atan2(-y, -x);
      const reach = Math.max(0.3, Math.min(0.42, far * 0.6));
      const turn = away + (own[14] - 0.5) * 1.5 + (own[15] < 0.26 ? Math.PI : 0);
      const stand: Stand = { base: [x - Math.cos(away) * 0.05, y - Math.sin(away) * 0.05], facing: turn, lean: [Math.cos(away) * reach, Math.sin(away) * reach] };
      // Neighbours differ, and a larger canvas shows the same people in the same places
      const serial = item.tier === 0 ? Math.floor(x / 0.6 + 0.5) + Math.floor(y / 0.52 + 0.5) * 3 : Math.floor(x / 0.36 + 0.5) + Math.floor(y / 0.36 + 0.5) * 2;
      const color = (index: number) => pool[wrap(index + serial + Math.floor(firstColor * 7), pool.length)];
      const guest = (roll: number, change: Partial<Wear> = {}, kind?: Kind): Guest => {
        const own2 = rolls(details(Math.floor(roll * 4096)), 8);
        const wear = { ...wearOf(look, details(Math.floor(roll * 65536)), sky, pool), ...change };
        const chosen = kind ?? pick(PLAIN, own2[0]);
        const upper = distinct(sky, [pool[wrap(serial + Math.floor(own2[1] * 5), pool.length)], ...pool, ink], 80);
        const rubber = distinct(upper, [lerpColor(ink, pale, 0.14), lerpColor(pale, ink, 0.1), pool[Math.floor(own2[2] * pool.length)]], 90);
        const tread = distinct(rubber, [pick([pale, lerpColor(ink, pale, 0.4)], own2[3]), pale, ink], 80);
        return { wear, kind: chosen, shoe: { upper, rubber, tread }, own };
      };
      const special = item.tier === 0 ? SPECIALS[deck.filter((i) => !small.includes(i))[wrap(serial, deck.length - small.length)]] : SPECIALS[small[wrap(serial, small.length)]];
      const isSpecial = own[12] < (item.tier === 0 ? surprises * 1.25 : surprises * 0.36);
      return { item, scene: { pen, stand, own, guest, color } satisfies Scene, special: isSpecial ? special : undefined, here: item.tier === 2 || (own[11] * 7) % 1 < 0.08 + footfall };
    });
    const walkers = cast.filter(({ item, here }) => item.tier < 2 && here);
    const plainStride = (scene: Scene, guest: Guest) => strideOf(scene.own, guest.wear.child);
    for (const { scene, special } of walkers) {
      if (special) special.body(scene);
      else {
        const guest = scene.guest(scene.own[9]);
        drawBody(pen, scene.stand, guest, plainStride(scene, guest));
      }
    }
    // Lost things lie on the glass
    for (const { item, scene } of cast) {
      if (item.tier < 2) continue;
      const { own, color } = scene;
      const [x, y] = [(item.x - width / 2) / unit, (item.y - height / 2) / unit];
      if (own[1] > footfall) continue;
      pen.at(x, y, 0.028, (p) => {
        const paint = color(Math.floor(own[2] * 5));
        const kind = Math.floor(own[0] * 5);
        shade(p, 0, 0, 0.9);
        if (kind === 0) {
          p.blob(paint, [[0, -1.3], [0.7, -0.4], [0.5, 0.5], [0, 1], [-0.5, 0.5], [-0.7, -0.4]], 0.16);
          p.line(deep(look, paint, 0.4), 0.12, [0, -0.9], [0, 1.5]);
        } else if (kind === 1) {
          p.ball(paint, 0, 0, 1, 1, 0, 0.16);
          for (const [bx, by] of [[-0.3, -0.3], [0.3, -0.3], [-0.3, 0.3], [0.3, 0.3]]) p.disc(deep(look, paint, 0.5), bx, by, 0.16);
        } else if (kind === 2) {
          p.ball(near(look, 45, 0.6), 0, 0, 0.9, 0.9, 0, 0.16);
          p.stroke(deep(look, near(look, 45, 0.6), 0.3), 0.12, (c) => c.arc(0, 0, 0.55, 0, TAU));
        } else if (kind === 3) p.blob(light(look, near(look, 350, 0.6), 0.3), [[-0.9, 0], [-0.3, -0.7], [0.6, -0.6], [0.9, 0.2], [0.2, 0.8], [-0.6, 0.6]], 0.16);
        else {
          p.box(paint, -1.3, -0.7, 2.6, 1.4, 0.15, 0.16);
          p.line(pale, 0.14, [0.6, -0.5], [0.6, 0.5]);
          p.disc(pale, -0.4, 0, 0.32);
        }
      }, own[3] * TAU);
    }
    for (const { scene, special } of walkers) {
      if (special) special.touch(scene);
      else {
        const guest = scene.guest(scene.own[9]);
        drawSoles(pen, scene.stand, guest, plainStride(scene, guest));
      }
    }
    ctx.restore();
  },
};
