import { type ParamDef, type PatternGenerator, type PatternOptions, contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'glassSize', label: 'Glass Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'sand', label: 'Sand (just begun to nearly through)', min: 0, max: 1, step: 0.05, defaultValue: 0.45 },
  { type: 'slider', key: 'worlds', label: 'Worlds (lonely dunes to full of life)', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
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

interface Pose {
  hip: Dot;
  neck: Dot;
  /** The hand on the left (or behind), then the one on the right (or in front) */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** -1 looks left, 0 at us, 1 right */
  face: number;
  /** Seen from behind */
  back?: boolean;
  nod?: number;
  /** Which way elbows and knees bend, 1 or -1 */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
}
const STAND: Pose = { hip: [0, -0.47], neck: [0, -0.79], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.06, 0], [0.06, 0]], face: 0, arms: [1, -1], legs: [0, 0] };
const posed = (change: Partial<Pose>, base: Pose = STAND): Pose => ({ ...base, ...change });
type Mood = 'smile' | 'open' | 'closed' | 'sour' | 'laugh' | 'calm';

interface Extras {
  mood?: Mood;
  /** Drawn on the head (radius one), on the chest, or in the hands; the pen stands at that place */
  hat?: (pen: Pen) => void;
  torso?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  /** Between the body and the arm in front */
  lap?: (pen: Pen) => void;
}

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

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  const { look } = pen;
  const { skin, top, low, trim, shoe, cut, cloth, wide, child } = wear;
  const { hip, neck, hands, feet, face, back = false, nod = 0, arms = [1, -1], legs = [-1, -1] } = pose;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  /** A place on the torso: along the spine from neck (0) to hip (1), and across it */
  const on = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across * wide, neck[1] + uy * along - (ux / spine) * across * wide];
  const slim = 1 - Math.abs(face) * 0.3;
  const lean = Math.atan2(-ux, uy);
  const bare = cut === 'skirt' || cut === 'dress';
  const leg = (i: 0 | 1) => {
    const start = on(1, (i ? 1 : -1) * 0.036);
    const foot: Dot = [feet[i][0], feet[i][1] - 0.035];
    const knee = legs[i] ? elbow(start, foot, 0.225, 0.225, legs[i]) : between(start, foot, 0.5);
    pen.limb(bare ? skin : low, [start, knee, foot], bare ? [0.036, 0.031, 0.024] : [0.054, 0.046, 0.036]);
    const [x, y] = foot;
    if (Math.abs(face) < 0.3) pen.ball(shoe, x + (i ? 0.012 : -0.012), y + 0.014, 0.048, 0.03);
    else pen.form(shoe, (c) => {
      const w = face < 0 ? -1 : 1;
      c.moveTo(x - w * 0.042, y - 0.01);
      c.lineTo(x + w * 0.02, y - 0.014);
      c.quadraticCurveTo(x + w * 0.095, y, x + w * 0.09, y + 0.035);
      c.lineTo(x - w * 0.042, y + 0.035);
      c.closePath();
    });
  };
  const arm = (i: 0 | 1) => {
    const start = on(0.14, (i ? 1 : -1) * 0.076 * slim);
    const joint = elbow(start, hands[i], 0.16, 0.16, arms[i]);
    const reach = Math.min(1, 0.318 / Math.max(0.01, Math.hypot(hands[i][0] - start[0], hands[i][1] - start[1])));
    const hand = between(start, hands[i], reach);
    pen.limb(face && i === (face > 0 ? 0 : 1) ? deep(look, top, 0.16) : top, [start, joint, between(joint, hand, 0.74)], [0.042, 0.035, 0.031]);
    pen.ball(skin, hand[0], hand[1], 0.031);
    const held = extra.held?.[i];
    if (held) pen.at(hand[0], hand[1], 1, held);
  };
  const [rear, front] = (face < 0 ? [1, 0] : [0, 1]) as [0 | 1, 0 | 1];
  if (back) {
    arm(0);
    arm(1);
  } else if (face) arm(rear);
  leg(rear);
  leg(front);
  const [w0, w1] = [0.078 * slim, 0.072 * slim];
  const hem = cut === 'dress' ? 0.3 : cut === 'coat' ? 0.24 : cut === 'skirt' ? 0.22 : 0;
  const flare = cut === 'coat' ? 0.105 : 0.16;
  const sway = (feet[0][0] + feet[1][0]) / 2 - hip[0];
  const skirt = (c: Ctx, from: number) => {
    const y = hip[1] + hem;
    c.moveTo(...on(from, -w1 * 0.95));
    c.quadraticCurveTo(hip[0] - 0.085 * wide, hip[1] + 0.02, hip[0] - flare * wide + sway * 0.6, y);
    c.quadraticCurveTo(hip[0] + sway * 0.6, y + 0.04, hip[0] + flare * wide + sway * 0.6, y);
    c.quadraticCurveTo(hip[0] + 0.085 * wide, hip[1] + 0.02, ...on(from, w1 * 0.95));
    c.closePath();
  };
  const shoulders = (c: Ctx) => {
    c.moveTo(...on(0.06, -w0));
    c.quadraticCurveTo(...on(-0.02, -w0 * 0.9), ...on(-0.03, -0.026));
    c.lineTo(...on(-0.03, 0.026));
    c.quadraticCurveTo(...on(-0.02, w0 * 0.9), ...on(0.06, w0));
  };
  const trunk = (c: Ctx) => {
    shoulders(c);
    if (hem && cut !== 'skirt') {
      const [y, mid] = [hip[1] + hem, hip[0] + sway * 0.6];
      c.quadraticCurveTo(...on(0.5, w0 * 1.02), ...on(0.74, w1 * 0.94));
      c.quadraticCurveTo(hip[0] + 0.088 * wide, hip[1] + 0.03, mid + flare * wide, y);
      c.quadraticCurveTo(mid, y + 0.04, mid - flare * wide, y);
      c.quadraticCurveTo(hip[0] - 0.088 * wide, hip[1] + 0.03, ...on(0.74, -w1 * 0.94));
    } else {
      c.quadraticCurveTo(...on(0.5, w0 * 1.04), ...on(1.04, w1 * 1.04));
      c.quadraticCurveTo(...on(1.1, 0), ...on(1.04, -w1 * 1.04));
    }
    c.quadraticCurveTo(...on(0.5, -w0 * 1.02), ...on(0.06, -w0));
    c.closePath();
  };
  pen.form(top, trunk);
  if (pen.pixel > 45) pen.clip(trunk, () => {
    if (cloth === 1) for (const t of [0.2, 0.44, 0.68, 0.92]) pen.line(trim, 0.026, on(t, -0.13), on(t, 0.13));
    if (cloth === 2) for (let i = 0; i < 15; i++) pen.disc(trim, ...on(0.12 + Math.floor(i / 3) * 0.21, ((i % 3) - 1) * 0.055 + (Math.floor(i / 3) % 2) * 0.026), 0.012);
    if (cloth === 3 && !back) pen.facet(trim, on(0, -0.045 + face * 0.02), on(0, 0.045 + face * 0.02), on(0.6, face * 0.03));
    if (cloth === 4) pen.facet(trim, on(0.32, -0.13), on(0.32, 0.13), on(0.56, 0.13), on(0.56, -0.13));
  });
  if (cut === 'skirt') pen.form(low, (c) => skirt(c, 0.78));
  if (cut === 'dress') pen.clip(trunk, () => pen.curve(trim, 0.024, [[hip[0] - flare * wide * 1.1 + sway * 0.6, hip[1] + hem - 0.035], [hip[0] + sway * 0.6, hip[1] + hem - 0.012], [hip[0] + flare * wide * 1.1 + sway * 0.6, hip[1] + hem - 0.035]]));
  if (cut === 'coat') {
    pen.line(deep(look, top, 0.45), 0.012, on(0.7, 0), [hip[0] + sway * 0.6, hip[1] + hem + 0.015]);
    pen.line(trim, 0.024, on(0.86, -w1), on(0.86, w1));
  }
  if (extra.torso) pen.at(neck[0], neck[1], 1, extra.torso, lean);
  extra.lap?.(pen);
  pen.limb(skin, [on(0.04, 0), [neck[0] + Math.sin(lean) * 0.03, neck[1] - 0.04]], [0.028, 0.027], 0);
  const size = child ? 0.128 : 0.1;
  const tilt = lean * 0.6 + nod;
  const crown = (): void => pen.at(neck[0] + Math.sin(tilt) * size * 1.15 + face * 0.014, neck[1] + 0.012 - Math.cos(tilt) * size * 1.15, size, (head) => drawHead(head, wear, face, back, extra.mood ?? 'smile', extra.hat), tilt, false, Math.max(0.1, pen.rim / size));
  crown();
  if (!back) {
    if (!face) arm(0);
    arm(face ? front : 1);
  }
}

interface Paints {
  red: string;
  rose: string;
  orange: string;
  yellow: string;
  green: string;
  leaf: string;
  blue: string;
  sky: string;
  violet: string;
  bone: string;
  dark: string;
  grey: string;
  wood: string;
  brass: string;
}

function paintsOf(look: Look): Paints {
  const { ink, pale } = look;
  return {
    red: near(look, 6, 0.44),
    rose: near(look, 350, 0.68),
    orange: near(look, 24, 0.58),
    yellow: near(look, 45, 0.76),
    green: near(look, 150, 0.4),
    leaf: near(look, 120, 0.6),
    blue: near(look, 214, 0.38),
    sky: near(look, 205, 0.76),
    violet: near(look, 290, 0.38),
    bone: lerpColor(pale, near(look, 45, 0.8), 0.2),
    dark: lerpColor(ink, pale, 0.08),
    grey: lerpColor(ink, pale, 0.6),
    wood: look.single ? toned(look, look.brights[0], 0.5) : lerpColor(near(look, 40, 0.5), near(look, 8, 0.44), 0.5),
    brass: near(look, 44, 0.7),
  };
}

// ── Inhabitants and their things. The ground is y = 0, a glass is two units wide. ─────────

/** What a scene needs besides the pen */
interface World {
  c: Paints;
  sand: string;
  /** Clothes of two people */
  wear: readonly [Wear, Wear];
  roll: number;
  /** How high the falling sand has piled up */
  peak: number;
}
type Scene = (p: Pen, w: World) => void;

const TALL = 0.66;
const person = (p: Pen, wear: Wear, x: number, y: number, pose: Partial<Pose>, extra: Extras = {}, mirror = false, size = TALL) =>
  p.at(x, y, size, (q) => drawPerson(q, wear, posed(pose), extra), 0, mirror, p.rim / size);

function camel(p: Pen, x: number, y: number, size: number, color: string, cloth: string, load: string | null, turn = 0) {
  p.at(x, y, size, (q) => {
    const back = deep(q.look, color, 0.18);
    q.limb(back, [[-0.17, -0.3], [-0.2, -0.14], [-0.13, -0.01]], [0.04, 0.026, 0.024]);
    q.limb(back, [[0.18, -0.3], [0.22, -0.14], [0.27, -0.01]], [0.04, 0.026, 0.024]);
    q.limb(color, [[-0.24, -0.38], [-0.34, -0.3], [-0.33, -0.2]], [0.018, 0.014, 0.022]);
    q.limb(color, [[0.24, -0.4], [0.36, -0.4], [0.4, -0.58], [0.42, -0.68]], [0.075, 0.055, 0.042, 0.045]);
    q.blob(color, [[-0.28, -0.4], [-0.16, -0.52], [-0.02, -0.7], [0.12, -0.52], [0.28, -0.46], [0.26, -0.26], [0, -0.22], [-0.24, -0.25]]);
    q.limb(color, [[-0.22, -0.3], [-0.26, -0.14], [-0.22, -0.01]], [0.046, 0.028, 0.026]);
    q.limb(color, [[0.14, -0.3], [0.13, -0.14], [0.18, -0.01]], [0.046, 0.028, 0.026]);
    q.blob(color, [[0.36, -0.74], [0.45, -0.77], [0.6, -0.7], [0.58, -0.62], [0.4, -0.62]]);
    q.disc(q.look.ink, 0.46, -0.71, 0.018);
    q.facet(color, [0.36, -0.73], [0.35, -0.82], [0.41, -0.75]);
    q.form(cloth, (c) => { c.moveTo(-0.12, -0.57); c.quadraticCurveTo(-0.02, -0.74, 0.08, -0.57); c.lineTo(0.13, -0.34); c.lineTo(-0.17, -0.34); c.closePath(); });
    q.line(q.look.pale, 0.03, [-0.14, -0.4], [0.11, -0.4]);
    if (load) q.box(load, -0.15, -0.86, 0.24, 0.2, 0.05);
  }, turn, false, p.rim / size);
}
function palm(p: Pen, c: Paints, x: number, y: number, tall: number, lean: number) {
  p.limb(c.wood, [[x, y], [x + lean * 0.3, y - tall * 0.5], [x + lean, y - tall]], [0.05, 0.036, 0.03]);
  for (const a of [-2.9, -2.3, -1.4, -0.8, -0.2]) p.at(x + lean, y - tall, 0.55, (q) => q.form(Math.abs(a + 1.5) > 1 ? c.green : c.leaf, (k) => { k.moveTo(0, 0); k.quadraticCurveTo(0.5, -0.34, 1, 0.2); k.quadraticCurveTo(0.5, 0.02, 0, 0); }), a < -1.57 ? a + Math.PI : a, a < -1.57, p.rim / 0.38);
  for (const s of [-1, 1]) p.disc(c.orange, x + lean + s * 0.04, y - tall + 0.04, 0.035);
}
function cactus(p: Pen, c: Paints, x: number, y: number, tall: number, bloom = true) {
  p.limb(c.green, [[x - 0.05, y - tall * 0.42], [x - 0.18, y - tall * 0.44], [x - 0.19, y - tall * 0.74]], [0.045, 0.045, 0.042]);
  p.limb(c.green, [[x + 0.05, y - tall * 0.3], [x + 0.18, y - tall * 0.34], [x + 0.19, y - tall * 0.58]], [0.045, 0.045, 0.042]);
  p.limb(c.green, [[x, y + 0.02], [x, y - tall]], [0.082, 0.076]);
  for (const d of [-0.03, 0.03]) p.line(c.leaf, 0.014, [x + d, y - 0.04], [x + d, y - tall + 0.02]);
  if (bloom) for (const [a, b] of [[x, y - tall - 0.08], [x + 0.19, y - tall * 0.58 - 0.05]]) { for (const t of [-0.05, 0, 0.05]) p.disc(c.rose, a + t, b + Math.abs(t) * 0.4, 0.035, 0.045); }
}
function parasol(p: Pen, x: number, y: number, tall: number, size: number, color: string, turn = 0) {
  p.at(x, y, 1, (q) => {
    q.line(q.look.ink, 0.045, [0, 0], [0, -tall]);
    q.line(q.look.pale, 0.02, [0, 0], [0, -tall]);
    const dome = (c: Ctx) => { c.moveTo(-size, -tall + 0.04); c.bezierCurveTo(-size * 0.8, -tall - size * 0.74, size * 0.8, -tall - size * 0.74, size, -tall + 0.04); for (let k = 0; k < 4; k++) c.quadraticCurveTo(size - (k + 0.5) * size * 0.5, -tall - 0.04, size - (k + 1) * size * 0.5, -tall + 0.04); c.closePath(); };
    q.form(color, dome);
    q.clip(dome, () => { for (const s of [-0.62, 0, 0.62]) q.form(q.look.pale, (c) => { c.moveTo(0, -tall - size * 0.56); c.lineTo(s * size - size * 0.14, -tall + 0.1); c.lineTo(s * size + size * 0.14, -tall + 0.1); c.closePath(); }, 0); });
  }, turn);
}
function castle(p: Pen, w: World, tall: number) {
  const { sand, c } = w;
  const wall = deep(p.look, sand, 0.1);
  const tower = (x: number, wide: number, high: number, flag: string | null) => {
    if (flag) { p.line(p.look.ink, 0.022, [x, -high], [x, -high - 0.24]); p.facet(flag, [x, -high - 0.25], [x + 0.17, -high - 0.19], [x, -high - 0.12]); }
    p.form(wall, (k) => { k.moveTo(x - wide, 0.04); k.lineTo(x - wide * 0.86, -high); for (let i = 0; i < 5; i++) { k.lineTo(x - wide * 0.86 + (i / 5) * wide * 1.72, -high - (i % 2 ? 0 : 0.06)); k.lineTo(x - wide * 0.86 + ((i + 1) / 5) * wide * 1.72, -high - (i % 2 ? 0 : 0.06)); } k.lineTo(x + wide, 0.04); k.closePath(); });
    p.box(deep(p.look, sand, 0.6), x - 0.03, -high * 0.72, 0.06, 0.1, [0.03, 0.03, 0, 0], 0);
  };
  tower(-0.4, 0.16, 0.42 * tall, c.red);
  tower(0.4, 0.16, 0.48 * tall, c.blue);
  tower(0, 0.24, 0.66 * tall, c.green);
  p.box(wall, -0.46, -0.22 * tall, 0.92, 0.26 * tall, 0.01);
  p.box(deep(p.look, sand, 0.6), -0.09, -0.16 * tall, 0.18, 0.2 * tall, [0.09, 0.09, 0, 0], 0);
  for (const [x, y] of [[-0.3, -0.1], [0.28, -0.12]]) p.disc(p.look.pale, x, y * tall, 0.04, 0.03);
}
const bones = (p: Pen, x: number, y: number, size: number, turn: number) => p.at(x, y, size, (q) => {
  const bone = q.look.pale;
  q.limb(bone, [[-0.2, 0], [0.1, -0.02], [0.46, 0.01]], [0.03, 0.026, 0.02]);
  for (let k = 0; k < 5; k++) q.limb(bone, [[-0.1 + k * 0.105, -0.17 + k * 0.022], [-0.07 + k * 0.105, 0], [-0.1 + k * 0.105, 0.17 - k * 0.022]], [0.013, 0.02, 0.013]);
  q.poly(bone, [[0.44, 0], [0.64, -0.17], [0.58, 0], [0.64, 0.17]]);
  q.form(bone, (c) => { c.moveTo(-0.16, -0.15); c.quadraticCurveTo(-0.42, -0.14, -0.52, 0.02); c.lineTo(-0.36, 0.04); c.lineTo(-0.46, 0.1); c.quadraticCurveTo(-0.3, 0.16, -0.16, 0.14); c.closePath(); });
  q.disc(q.look.ink, -0.3, -0.03, 0.045);
}, turn, false, p.rim / size);

const longneck = (p: Pen, c: Paints, color: string) => {
  p.limb(color, [[-0.3, -0.32], [-0.62, -0.2], [-0.84, -0.04]], [0.14, 0.07, 0.02]);
  for (const x of [-0.24, 0.14]) p.limb(deep(p.look, color, 0.18), [[x + 0.06, -0.24], [x + 0.08, 0]], [0.07, 0.065]);
  p.limb(color, [[0.16, -0.36], [0.36, -0.54], [0.36, -0.82], [0.5, -0.94]], [0.15, 0.09, 0.065, 0.07]);
  p.ball(color, -0.04, -0.34, 0.34, 0.2);
  for (const x of [-0.24, 0.14]) p.limb(color, [[x, -0.24], [x, 0]], [0.075, 0.07]);
  p.ball(color, 0.52, -0.93, 0.12, 0.08);
  p.disc(p.look.ink, 0.52, -0.96, 0.02);
  p.arc(p.look.ink, 0.018, 0.57, -0.92, 0.05, 0.4, 1.9);
  for (const [x, y] of [[-0.2, -0.42], [-0.04, -0.46], [0.1, -0.4], [-0.1, -0.32]]) p.disc(c.yellow, x, y, 0.035);
};

interface Pair {
  sky: 'day' | 'dusk' | 'night' | 'noon';
  /** How the upper sand rises to the right */
  slope?: number;
  /** Time stands still, or the sand goes up */
  flow?: 'still' | 'up';
  above: Scene;
  below: Scene;
}

const PAIRS: readonly Pair[] = [
  { sky: 'dusk', slope: 0.34, // The caravan had better hurry
    above: (p, w) => {
      camel(p, -0.42, 0.13, 0.62, w.c.orange, w.c.blue, w.c.rose, -0.26);
      camel(p, 0.14, -0.05, 0.62, w.c.yellow, w.c.red, w.c.leaf, -0.26);
      person(p, w.wear[0], 0.68, -0.23, { feet: [[-0.13, 0.04], [0.15, -0.05]], hands: [[-0.2, -0.62], [0.24, -0.7]], face: 1, neck: [0.06, -0.78] }, { mood: 'open' }, false, 0.52);
    },
    below: (p, w) => {
      p.poly(w.c.red, [[-0.86, 0.02], [-0.56, -0.46], [-0.24, 0.02]]);
      p.facet(p.look.pale, [-0.7, 0.02], [-0.56, -0.44], [-0.6, 0.02]);
      p.facet(w.c.dark, [-0.5, 0.02], [-0.56, -0.3], [-0.38, 0.02]);
      palm(p, w.c, 0.6, 0, 0.62, -0.1);
      p.disc(w.c.sky, 0.56, 0.05, 0.24, 0.05);
    } },
  { sky: 'day', // At the beach
    above: (p, w) => {
      parasol(p, -0.36, 0.02, 0.62, 0.42, w.c.red, -0.1);
      p.line(w.c.wood, 0.05, [-0.02, -0.04], [0.36, -0.12], [0.62, -0.36]);
      person(p, w.wear[0], 0.36, 0.0, { hip: [0, -0.2], neck: [0.26, -0.43], hands: [[0.1, -0.24], [0.34, -0.7]], feet: [[-0.44, -0.1], [-0.4, -0.08]], legs: [1, 1], face: -1, arms: [-1, 1] }, { mood: 'calm' }, false, 0.6);
      p.ball(w.c.yellow, -0.68, -0.09, 0.1);
      p.arc(w.c.blue, 0.035, -0.68, -0.09, 0.055, -1.4, 1.4);
    },
    below: (p, w) => {
      // Somebody is under the cone, up to the neck
      p.at(0, -w.peak - 0.06, 0.125, (h) => drawHead(h, w.wear[1], 0, false, 'laugh', (hat) => { for (const s of [-1, 1]) hat.disc(p.look.ink, s * 0.38, -0.1, 0.32, 0.24); hat.line(p.look.ink, 0.12, [-0.3, -0.14], [0.3, -0.14]); }), 0, false, p.rim / 0.125);
      p.blob(w.sand, [[-0.24, -w.peak + 0.14], [-0.12, -w.peak + 0.06], [0, -w.peak + 0.035], [0.12, -w.peak + 0.06], [0.24, -w.peak + 0.14], [0, -w.peak + 0.24]], 0);
      p.ball(w.c.red, -0.6, -0.13, 0.15, 0.1);
      for (const s of [-1, 1]) { p.limb(w.c.red, [[-0.6 + s * 0.13, -0.16], [-0.6 + s * 0.23, -0.24]], [0.024, 0.02]); p.arc(w.c.red, 0.045, -0.6 + s * 0.25, -0.3, 0.055, s > 0 ? -1 : -4.6, s > 0 ? 3.4 : 0.2); p.disc(p.look.pale, -0.6 + s * 0.05, -0.23, 0.032); p.disc(p.look.ink, -0.6 + s * 0.05, -0.23, 0.015); }
      p.poly(w.c.blue, [[0.48, -0.24], [0.76, -0.24], [0.72, 0], [0.52, 0]]);
      p.arc(p.look.ink, 0.022, 0.62, -0.24, 0.13, Math.PI, TAU);
    } },
  { sky: 'noon', // The castle moves out
    above: (p, w) => castle(p, w, 0.86),
    below: (p, w) => {
      p.at(-0.5, -0.02, 0.62, (q) => castle(q, w, 1), 0, false, p.rim / 0.62);
      person(p, w.wear[1], 0.56, 0, { feet: [[-0.06, 0], [0.08, 0]], hands: [[-0.24, -0.5], [0.12, -0.36]], face: -1, nod: -0.1 }, { mood: 'laugh', held: [(g) => { g.line(p.look.ink, 0.035, [0, -0.2], [-0.06, 0.32]); g.poly(w.c.red, [[-0.12, 0.28], [0, 0.3], [-0.03, 0.46], [-0.12, 0.44]]); }, null] }, false, 0.6);
    } },
  { sky: 'dusk', flow: 'up', // Not on my shift
    above: (p, w) => {
      p.line(w.c.wood, 0.05, [-0.4, 0.06], [0, -0.62], [0.4, 0.06]);
      p.ball(w.c.grey, 0, -0.52, 0.08);
      p.curve(p.look.ink, 0.025, [[0.0, 0.5], [0.0, -0.1], [-0.07, -0.5], [0.05, -0.59], [0.3, -0.36], [0.46, -0.3]]);
      person(p, w.wear[0], 0.66, 0.01, { hip: [0.06, -0.44], neck: [0.12, -0.75], feet: [[-0.1, 0], [0.12, 0]], hands: [[-0.2, -0.46], [-0.12, -0.52]], face: -1, arms: [-1, -1] }, { mood: 'sour' }, false, 0.62);
      p.blob(w.sand, [[-0.9, 0.06], [-0.66, -0.24], [-0.44, 0.06]]);
    },
    below: (p, w) => {
      person(p, w.wear[1], -0.42, 0.02, { hip: [-0.03, -0.44], neck: [0.05, -0.74], feet: [[-0.13, 0], [0.12, 0]], hands: [[0.24, -0.44], [0.36, -0.62]], face: 1, arms: [-1, -1] }, { mood: 'open', hat: (h) => { h.form(w.c.yellow, (c) => { c.arc(0, -0.3, 1.02, Math.PI, 0); c.lineTo(1.3, -0.24); c.lineTo(-1.02, -0.24); c.closePath(); }); }, held: [null, (g) => { g.line(p.look.ink, 0.035, [-0.3, 0.26], [0.1, -0.1]); g.poly(w.c.grey, [[0.06, -0.14], [0.14, -0.04], [0.28, -0.14], [0.2, -0.26]]); }] });
      for (const [x, y, r] of [[-0.02, -0.72, 0.05], [0.03, -0.86, 0.045], [-0.03, -0.98, 0.04], [0.02, -1.1, 0.035]]) p.disc(w.sand, x, y, r);
      p.poly(w.c.red, [[0.4, -0.2], [0.8, -0.2], [0.72, 0.01], [0.48, 0.01]]);
      p.disc(w.sand, 0.6, -0.21, 0.19, 0.06);
    } },
  { sky: 'day', // The lake was here a minute ago
    above: (p, w) => {
      p.blob(w.c.sky, [[-0.86, 0.05], [-0.4, -0.05], [0.3, -0.04], [0.84, 0.04], [0.5, 0.15], [-0.5, 0.15]]);
      p.at(0.1, -0.42, 0.5, (q) => {
        q.poly(w.c.orange, [[-0.44, 0], [-0.76, -0.22], [-0.68, 0.02], [-0.72, 0.24]]);
        q.blob(w.c.orange, [[-0.5, 0], [-0.2, -0.22], [0.2, -0.2], [0.48, 0.02], [0.18, 0.2], [-0.2, 0.18]]);
        q.disc(p.look.pale, 0.26, -0.05, 0.075);
        q.disc(p.look.ink, 0.28, -0.05, 0.04);
        for (const x of [-0.2, 0]) q.arc(deep(p.look, w.c.orange, 0.4), 0.03, x, 0, 0.11, -1.2, 1.2);
      }, -0.5, false, p.rim / 0.5);
      for (const [x, y] of [[-0.24, -0.16], [-0.12, -0.26], [0.36, -0.14]]) p.blob(w.c.sky, [[x, y - 0.07], [x + 0.035, y], [x, y + 0.03], [x - 0.035, y]]);
      for (const x of [-0.7, 0.68]) { p.line(w.c.green, 0.035, [x, 0.03], [x - 0.02, -0.4]); p.line(w.c.green, 0.035, [x + 0.07, 0.03], [x + 0.1, -0.28]); p.box(w.c.wood, x - 0.055, -0.5, 0.07, 0.17, 0.035); }
    },
    below: (p, w) => {
      bones(p, -0.44, -0.22, 0.62, -0.32);
      cactus(p, w.c, 0.6, 0.02, 0.52);
    } },
  { sky: 'dusk', flow: 'still', // Tea stops the time
    above: (p, w) => {
      person(p, w.wear[0], -0.56, 0.02, { hip: [0, -0.26], neck: [0.0, -0.58], feet: [[0.18, 0], [0.24, 0]], hands: [[0.1, -0.32], [0.3, -0.5]], face: 1, legs: [-1, -1] }, { mood: 'calm', held: [null, (g) => { g.form(p.look.pale, (c) => { c.arc(0.03, -0.05, 0.065, 0, Math.PI); c.closePath(); }); }] }, false, 0.7);
      person(p, w.wear[1], 0.56, 0.02, { hip: [0, -0.26], neck: [0.0, -0.58], feet: [[0.18, 0], [0.24, 0]], hands: [[0.1, -0.32], [0.26, -0.36]], face: 1, legs: [-1, -1] }, { mood: 'smile' }, true, 0.7);
      p.line(w.c.wood, 0.05, [0, 0.03], [0, -0.26]);
      p.ball(p.look.pale, 0, -0.27, 0.25, 0.05);
      p.at(0, -0.29, 0.34, (q) => {
        q.arc(p.look.ink, 0.08, -0.32, -0.26, 0.15, 1.4, 5);
        q.form(w.c.red, (c) => { c.moveTo(0.24, -0.22); c.lineTo(0.56, -0.46); c.lineTo(0.5, -0.3); c.lineTo(0.24, -0.02); c.closePath(); });
        q.ball(w.c.red, 0, -0.24, 0.32, 0.26);
        q.ball(p.look.pale, 0, -0.52, 0.07);
      }, 0, false, p.rim / 0.34);
    },
    below: (p, w) => {
      p.at(-0.52, -0.02, 1, (q) => {
        const fur = w.c.dark;
        q.limb(fur, [[-0.14, -0.03], [-0.3, -0.06], [-0.32, -0.24]], [0.04, 0.036, 0.026]);
        q.blob(fur, [[-0.17, 0.01], [-0.14, -0.22], [0, -0.32], [0.13, -0.22], [0.17, 0.01]]);
        for (const s of [-1, 1]) q.poly(fur, [[s * 0.04, -0.46], [s * 0.15, -0.6], [s * 0.17, -0.4]]);
        q.ball(fur, 0, -0.38, 0.17, 0.14);
        for (const s of [-1, 1]) q.arc(p.look.pale, 0.02, s * 0.07, -0.39, 0.035, Math.PI + 0.2, TAU - 0.2);
      });
      p.form(p.look.pale, (c) => { c.moveTo(-0.32, -0.12); c.lineTo(-0.14, -0.12); c.quadraticCurveTo(-0.15, 0, -0.23, 0); c.quadraticCurveTo(-0.31, 0, -0.32, -0.12); });
      // The clock has stopped too
      p.ball(w.c.brass, 0.56, -0.24, 0.25);
      p.ball(p.look.pale, 0.56, -0.24, 0.19, 0.19, 0, p.rim * 0.6);
      for (let k = 0; k < 12; k++) p.line(p.look.ink, 0.014, polar(0.15, k * 0.5236, 0.56, -0.24), polar(0.17, k * 0.5236, 0.56, -0.24));
      p.line(p.look.ink, 0.028, [0.56, -0.24], [0.5, -0.34]);
      p.line(p.look.ink, 0.022, [0.56, -0.24], [0.69, -0.28]);
      for (const s of [-1, 1]) p.ball(w.c.brass, 0.56 + s * 0.13, -0.5, 0.06, 0.05, s * 0.5);
    } },
  { sky: 'noon', // Before and after
    above: (p, w) => {
      palm(p, w.c, 0.74, 0.02, 0.52, -0.04);
      p.at(-0.12, 0.02, 0.78, (q) => longneck(q, w.c, w.c.leaf), 0, false, p.rim / 0.78);
    },
    below: (p, w) => {
      p.at(-0.48, -0.05, 0.62, (q) => {
        const bone = p.look.pale;
        q.limb(bone, [[-0.62, 0.04], [-0.3, -0.2], [0.02, -0.26], [0.3, -0.12], [0.5, -0.32]], [0.018, 0.03, 0.035, 0.03, 0.03]);
        for (let k = 0; k < 6; k++) q.limb(bone, [[-0.26 + k * 0.09, -0.24], [-0.32 + k * 0.095, -0.06], [-0.26 + k * 0.09, 0.08]], [0.016, 0.018, 0.012]);
        q.blob(bone, [[0.44, -0.44], [0.62, -0.44], [0.8, -0.3], [0.62, -0.24], [0.46, -0.28]]);
        q.disc(p.look.ink, 0.58, -0.37, 0.035);
      }, 0, false, p.rim / 0.62);
      person(p, w.wear[0], 0.56, 0.01, { hip: [0.06, -0.24], neck: [-0.02, -0.52], feet: [[-0.16, 0], [0.2, 0]], hands: [[-0.28, -0.26], [-0.02, -0.12]], legs: [1, -1], face: -1, arms: [-1, 1], nod: -0.2 }, { mood: 'open', hat: (h) => { h.ball(w.c.wood, 0, -0.52, 1.4, 0.26); h.form(w.c.wood, (c) => { c.moveTo(-0.74, -0.56); c.quadraticCurveTo(-0.6, -1.3, 0, -1.2); c.quadraticCurveTo(0.6, -1.3, 0.74, -0.56); c.closePath(); }); }, held: [(g) => { g.line(w.c.red, 0.05, [0.06, -0.06], [-0.08, 0.06]); g.line(p.look.pale, 0.08, [-0.08, 0.06], [-0.13, 0.11]); }, null] }, false, 0.72);
    } },
  { sky: 'night', // One small step
    above: (big, w) => big.at(0, 0, 0.84, (p) => {
      for (const s of [-1, 1]) p.poly(w.c.red, [[s * 0.12, -0.3], [s * 0.34, 0.02], [s * 0.14, -0.06]]);
      p.form(p.look.pale, (c) => { c.moveTo(-0.14, -0.06); c.bezierCurveTo(-0.26, -0.5, -0.08, -0.78, 0, -0.88); c.bezierCurveTo(0.08, -0.78, 0.26, -0.5, 0.14, -0.06); c.closePath(); });
      p.form(w.c.red, (c) => { c.moveTo(-0.115, -0.68); c.quadraticCurveTo(-0.06, -0.82, 0, -0.88); c.quadraticCurveTo(0.06, -0.82, 0.115, -0.68); c.closePath(); });
      p.ball(w.c.sky, 0, -0.46, 0.075);
      p.ball(w.c.orange, -0.64, -0.5, 0.13);
      p.at(-0.64, -0.5, 1, (q) => q.stroke(w.c.yellow, 0.025, (c) => c.ellipse(0, 0, 0.22, 0.06, 0, -0.4, Math.PI + 0.4)), -0.3);
      for (const [x, y] of [[0.5, -0.6], [0.72, -0.34], [-0.42, -0.22], [0.36, -0.26]]) for (const t of [0, 1.57]) p.line(w.c.yellow, 0.018, polar(0.045, t, x, y), polar(-0.045, t, x, y));
    }, 0, false, big.rim / 0.84),
    below: (p, w) => {
      p.line(p.look.pale, 0.025, [-0.7, 0.02], [-0.7, -0.62]);
      p.poly(w.c.red, [[-0.7, -0.62], [-0.38, -0.58], [-0.38, -0.4], [-0.7, -0.42]]);
      const suit: Wear = { ...w.wear[0], top: p.look.pale, low: p.look.pale, trim: w.c.red, shoe: w.c.grey, cut: 'trousers', cloth: 4, wide: 1.4, beard: 0, specs: false, style: 0 };
      person(p, suit, 0.5, 0.0, { hands: [[-0.24, -0.86], [0.2, -0.5]], feet: [[-0.12, 0], [0.12, 0]] }, { mood: 'smile', hat: (h) => { h.stroke(p.look.pale, 0.3, (c) => c.arc(0, 0, 1.3, 0, TAU)); h.arc(p.look.ink, 0.08, 0, 0, 1.46, 0, TAU); h.arc(p.look.pale, 0.16, 0, 0, 0.98, -2.8, -2); } }, false, 0.6);
      for (const [x, r] of [[-0.3, 0.13], [0.84, 0.1]]) p.ball(deep(p.look, w.sand, 0.25), x, 0.05, r, r * 0.35);
    } },
  { sky: 'day', // A pyramid takes time
    above: (p, w) => {
      p.poly(w.c.yellow, [[-0.9, 0.05], [-0.36, -0.66], [0.2, 0.05]]);
      p.facet(deep(p.look, w.c.yellow, 0.26), [-0.36, -0.65], [0.19, 0.04], [-0.16, 0.04]);
      for (const y of [-0.46, -0.28, -0.1]) p.line(deep(p.look, w.c.yellow, 0.4), 0.018, [-0.36 - (y + 0.66) * 0.74, y], [-0.36 + (y + 0.66) * 0.76, y]);
      p.box(w.c.orange, 0.2, -0.22, 0.24, 0.22, 0.01);
      person(p, w.wear[1], 0.7, 0.01, { hip: [0.0, -0.4], neck: [-0.16, -0.66], feet: [[-0.1, 0], [0.24, 0]], hands: [[-0.36, -0.42], [-0.34, -0.34]], face: -1, arms: [1, 1], legs: [1, 1] }, { mood: 'sour' }, false, 0.6);
    },
    below: (p, w) => {
      // The guard would like a lamp of its own
      const cloth = p.look.pale;
      p.at(-0.54, 0.02, 0.72, (q) => {
        q.limb(cloth, [[-0.06, -0.4], [-0.08, 0]], [0.075, 0.06]);
        q.limb(cloth, [[0.06, -0.4], [0.12, -0.02]], [0.075, 0.06]);
        q.limb(cloth, [[0.0, -0.72], [0.0, -0.38]], [0.13, 0.12]);
        q.limb(cloth, [[0.06, -0.72], [0.28, -0.66], [0.42, -0.7]], [0.055, 0.045, 0.04]);
        q.limb(cloth, [[-0.08, -0.72], [-0.16, -0.5]], [0.05, 0.04]);
        q.ball(cloth, 0, -0.94, 0.15, 0.16);
        for (const y of [-1.02, -0.86, -0.7, -0.6, -0.5, -0.4, -0.26, -0.12]) q.line(w.c.grey, 0.018, [-0.1, y], [0.1, y + 0.05]);
        q.flat(p.look.ink, -0.11, -0.99, 0.23, 0.07, 0.03);
        for (const s of [-1, 1]) q.disc(w.c.yellow, s * 0.05 + 0.02, -0.955, 0.024);
        q.limb(w.c.wood, [[0.44, -0.62], [0.44, -0.8]], [0.02, 0.026]);
        q.blob(w.c.orange, [[0.44, -1.02], [0.51, -0.86], [0.44, -0.79], [0.37, -0.86]]);
      }, 0, false, p.rim / 0.72);
      for (const [x, tall, color] of [[0.42, 0.3, w.c.orange], [0.72, 0.36, w.c.blue]] as const) {
        p.form(color, (c) => { c.moveTo(x - 0.06, 0.02); c.quadraticCurveTo(x - 0.17, -tall * 0.6, x - 0.07, -tall); c.lineTo(x + 0.07, -tall); c.quadraticCurveTo(x + 0.17, -tall * 0.6, x + 0.06, 0.02); c.closePath(); });
        p.line(p.look.pale, 0.028, [x - 0.09, -tall * 0.62], [x + 0.09, -tall * 0.62]);
        p.box(w.c.wood, x - 0.08, -tall - 0.07, 0.16, 0.08, 0.02);
      }
    } },
  { sky: 'day', // The race
    above: (p, w) => {
      p.limb(w.c.wood, [[-0.56, 0.04], [-0.54, -0.34]], [0.06, 0.045]);
      for (const [x, y, r] of [[-0.72, -0.44, 0.17], [-0.38, -0.42, 0.18], [-0.55, -0.58, 0.2]]) p.ball(w.c.green, x, y, r);
      p.at(0.26, 0.0, 1, (q) => {
        const fur = p.look.pale;
        q.ball(fur, -0.32, -0.08, 0.06);
        q.ball(fur, -0.08, -0.13, 0.27, 0.14);
        q.limb(fur, [[-0.2, -0.05], [-0.02, 0.0]], [0.05, 0.036]);
        q.limb(fur, [[0.26, -0.24], [0.1, -0.36], [-0.08, -0.36]], [0.035, 0.045, 0.025]);
        q.limb(fur, [[0.28, -0.28], [0.16, -0.46], [0.02, -0.52]], [0.035, 0.045, 0.025]);
        q.ball(fur, 0.28, -0.16, 0.14, 0.115);
        q.arc(p.look.ink, 0.022, 0.29, -0.18, 0.035, 0.2, 2.9);
        q.disc(w.c.rose, 0.41, -0.15, 0.025);
      });
    },
    below: (p, w) => {
      for (const x of [-0.84, -0.14]) p.line(p.look.ink, 0.03, [x, 0.03], [x, -0.52]);
      for (let k = 0; k < 6; k++) p.facet(k % 2 ? w.c.red : w.c.yellow, [-0.83 + k * 0.114, -0.51], [-0.72 + k * 0.114, -0.51], [-0.775 + k * 0.114, -0.38]);
      p.line(p.look.ink, 0.02, [-0.84, -0.515], [-0.14, -0.515]);
      p.at(0.5, 0.02, 1, (q) => {
        const skin = w.c.leaf;
        q.limb(skin, [[-0.2, -0.13], [-0.36, -0.16], [-0.42, -0.26]], [0.06, 0.045, 0.05]);
        q.ball(skin, -0.45, -0.28, 0.095, 0.075);
        q.disc(p.look.ink, -0.48, -0.3, 0.017);
        q.arc(p.look.ink, 0.017, -0.49, -0.27, 0.035, 0.6, 2.2);
        for (const x of [-0.18, 0.14]) q.limb(skin, [[x, -0.1], [x - 0.03, -0.01]], [0.05, 0.045]);
        const shell = (c: Ctx) => { c.moveTo(-0.28, -0.08); c.bezierCurveTo(-0.24, -0.44, 0.24, -0.44, 0.28, -0.08); c.closePath(); };
        q.form(w.c.green, shell);
        q.clip(shell, () => { for (const [x, y] of [[0, -0.26], [-0.16, -0.16], [0.16, -0.16]]) q.poly(w.c.yellow, [[x - 0.06, y], [x - 0.03, y - 0.055], [x + 0.03, y - 0.055], [x + 0.06, y], [x + 0.03, y + 0.055], [x - 0.03, y + 0.055]], 0.012); });
      });
    } },
];
/** Hardly anybody at home */
const LONELY: readonly Pair[] = [
  { sky: 'noon',
    above: (p, w) => { cactus(p, w.c, -0.44, 0.02, 0.56, w.roll < 0.6); p.disc(w.c.red, 0.34, -0.56, 0.12); },
    below: (p, w) => { cactus(p, w.c, 0.56, 0.02, 0.4); for (const [x, y] of [[-0.6, -0.02], [-0.42, 0.02]]) p.ball(w.c.grey, x, y, 0.1, 0.07); } },
  { sky: 'day', // An ostrich that wants to know
    above: (p, w) => {
      const leg = w.c.rose;
      for (const x of [-0.16, 0.0]) p.limb(leg, [[x, -0.34], [x + 0.06, -0.17], [x, 0.02]], [0.026, 0.022, 0.02]);
      p.limb(leg, [[0.12, -0.44], [0.34, -0.44], [0.42, -0.2], [0.42, 0.06]], [0.06, 0.045, 0.036, 0.036]);
      for (const [x, y, t] of [[-0.38, -0.56, 0.7], [-0.42, -0.44, 0.2], [-0.38, -0.34, -0.3]]) p.ball(p.look.pale, x, y, 0.14, 0.075, t);
      p.ball(w.c.dark, -0.1, -0.44, 0.3, 0.19);
      for (const [x, y] of [[-0.2, -0.46], [-0.06, -0.4], [-0.1, -0.52]]) p.arc(w.c.grey, 0.022, x, y, 0.07, 0.2, 2.6);
      p.disc(w.sand, 0.42, 0.04, 0.12, 0.035);
    },
    below: (p, w) => {
      p.limb(w.c.rose, [[-0.5, 0.06], [-0.52, -0.2], [-0.46, -0.42]], [0.04, 0.036, 0.04]);
      p.ball(w.c.rose, -0.44, -0.48, 0.12, 0.1);
      p.form(w.c.orange, (c) => { c.moveTo(-0.36, -0.54); c.lineTo(-0.18, -0.47); c.lineTo(-0.36, -0.42); c.closePath(); });
      for (const x of [-0.48, -0.38]) { p.ball(p.look.pale, x, -0.53, 0.05, 0.055, 0, p.rim * 0.7); p.disc(p.look.ink, x + 0.015, -0.525, 0.024); }
      for (const t of [-0.5, 0, 0.5]) p.line(w.c.dark, 0.02, [-0.46, -0.57], [-0.46 + t * 0.14, -0.68]);
      p.disc(w.sand, -0.5, 0.04, 0.13, 0.035);
      for (const [x, y] of [[0.5, 0], [0.68, 0.02], [0.6, -0.05]]) p.ball(p.look.pale, x, y, 0.075, 0.095);
    } },
  { sky: 'night', // Post
    above: (p, w) => {
      p.disc(w.c.yellow, 0.42, -0.5, 0.15);
      p.disc(lerpColor(near(p.look, 230, 0.24), p.look.ink, 0.25), 0.48, -0.54, 0.13);
      p.at(-0.3, -0.06, 0.62, (q) => {
        const glass = (c: Ctx) => { c.moveTo(-0.44, -0.18); c.lineTo(0.16, -0.18); c.quadraticCurveTo(0.26, -0.16, 0.3, -0.07); c.lineTo(0.5, -0.07); c.lineTo(0.5, 0.07); c.lineTo(0.3, 0.07); c.quadraticCurveTo(0.26, 0.16, 0.16, 0.18); c.lineTo(-0.44, 0.18); c.closePath(); };
        q.form(w.c.leaf, glass);
        q.box(p.look.pale, -0.3, -0.08, 0.42, 0.16, 0.06);
        q.line(w.c.red, 0.05, [-0.09, -0.08], [-0.09, 0.08]);
        q.box(w.c.wood, 0.46, -0.06, 0.14, 0.12, 0.02);
      }, -0.42, false, p.rim / 0.62);
    },
    below: (p, w) => {
      p.ball(w.c.red, -0.5, -0.13, 0.17, 0.11);
      for (const s of [-1, 1]) { p.limb(w.c.red, [[-0.5 + s * 0.14, -0.16], [-0.5 + s * 0.24, -0.26]], [0.026, 0.022]); p.disc(p.look.pale, -0.5 + s * 0.06, -0.25, 0.036); p.disc(p.look.ink, -0.5 + s * 0.05, -0.27, 0.017); }
      p.poly(p.look.pale, [[-0.78, -0.62], [-0.24, -0.62], [-0.22, -0.32], [-0.76, -0.32]]);
      p.blob(w.c.red, [[-0.5, -0.4], [-0.6, -0.5], [-0.55, -0.56], [-0.5, -0.52], [-0.45, -0.56], [-0.4, -0.5]], 0);
      p.limb(w.c.leaf, [[0.62, 0], [0.62, -0.2]], [0.1, 0.09]);
      p.limb(w.c.leaf, [[0.62, -0.2], [0.62, -0.34]], [0.04, 0.036]);
    } },
];

// ── The glass: two units high and a bit narrower, the neck at the origin ─────────

const PLATE = 0.84;
/** One bulb; `side` -1 is the upper one */
const bulb = (side: number) => (c: Ctx) => {
  c.moveTo(-0.032, 0);
  c.bezierCurveTo(-0.07, side * 0.12, -0.63, side * 0.3, -0.63, side * 0.6);
  c.bezierCurveTo(-0.63, side * 0.76, -0.58, side * PLATE, -0.5, side * PLATE);
  c.lineTo(0.5, side * PLATE);
  c.bezierCurveTo(0.58, side * PLATE, 0.63, side * 0.76, 0.63, side * 0.6);
  c.bezierCurveTo(0.63, side * 0.3, 0.07, side * 0.12, 0.032, 0);
  c.closePath();
};

export const hourglassTinyDeserts: PatternGenerator = {
  name: 'hourglass-tiny-deserts',
  displayName: 'Hourglass Tiny Deserts',
  description:
    'Every hourglass holds two small worlds of sand that belong together: a caravan that climbs, a beach with a parasol, a castle that moves out, a digger who sends sand back up, and one glass where time stands still for tea. Some are being turned.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const glassSize = getParam(options, paramDefs, 'glassSize');
    const sandParam = getParam(options, paramDefs, 'sand');
    const worlds = getParam(options, paramDefs, 'worlds');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const c = paintsOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.315, 62) * glassSize;
    const [slideX, slideY, firstPair, tone, hue] = rolls(forkRand(rand), 5);
    const glassAt = forkPlaces(rand);
    const wearRand = forkRand(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // Diamonds on the wall, two triangles each, like the glasses
    const paint = look.brights[Math.floor(tone * look.brights.length)];
    const wall = single ? lerpColor(bg, night ? pale : ink, 0.1) : night ? lerpColor(bg, toned(look, paint, 0.3), 0.5) : lerpColor(pale, toned(look, paint, 0.7), 0.42);
    pen.flat(wall, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    const [dw, dh] = [0.33, 0.55];
    const [up, down] = [lerpColor(wall, night ? pale : ink, 0.05), lerpColor(wall, night ? ink : pale, 0.22)];
    for (let row = Math.floor(-halfY / dh) - 1; row <= halfY / dh + 1; row++) for (let col = Math.floor(-halfX / dw) - 1; col <= halfX / dw + 1; col++) {
      const [x, y] = [(col + (wrap(row, 2) ? 0.5 : 0)) * dw, row * dh];
      pen.facet(up, [x - dw / 2, y], [x, y - dh / 2], [x + dw / 2, y]);
      pen.facet(down, [x - dw / 2, y], [x, y + dh / 2], [x + dw / 2, y]);
    }

    const people = Array.from({ length: 10 }, (): Wear => {
      const wear = wearOf(look, wearRand, single ? pale : c.sky);
      return { ...wear, child: false, cut: wear.cut === 'coat' ? 'trousers' : wear.cut, wide: Math.max(1.05, wear.wide) };
    });
    const skies = {
      day: single ? lerpColor(ink, pale, 0.86) : light(look, c.sky, 0.4),
      dusk: single ? lerpColor(ink, pale, 0.8) : light(look, c.rose, 0.45),
      noon: single ? pale : lerpColor(pale, c.yellow, 0.24),
      night: single ? lerpColor(ink, pale, 0.14) : lerpColor(near(look, 230, 0.24), ink, 0.25),
    };
    const sands = single ? [lerpColor(ink, pale, 0.62), lerpColor(ink, pale, 0.5)] : [near(look, 44, 0.76), lerpColor(near(look, 30, 0.68), c.yellow, 0.4), near(look, 16, 0.64), lerpColor(near(look, 44, 0.8), pale, 0.4)];

    const frame = (p: Pen, kind: number, color: string, front: boolean) => {
      const metal = kind === 1;
      const dark = deep(look, color, 0.3);
      if (!front) {
        for (const x of [-0.42, 0.42]) p.box(dark, x - 0.026, -PLATE, 0.052, PLATE * 2, 0.01);
        return;
      }
      for (const s of [-1, 1]) {
        const x = s * 0.735;
        if (metal) {
          p.box(color, x - 0.024, -PLATE, 0.048, PLATE * 2, 0.01);
          for (const y of [-0.5, 0, 0.5]) p.ball(color, x, y, 0.046, 0.032);
        } else {
          p.form(color, (k) => {
            const turned = [[0.036, -PLATE], [0.05, -0.72], [0.026, -0.64], [0.052, -0.4], [0.03, -0.12], [0.056, 0], [0.03, 0.12], [0.052, 0.4], [0.026, 0.64], [0.05, 0.72], [0.036, PLATE]];
            turned.forEach(([w, y], i) => (i ? k.quadraticCurveTo(x + turned[i - 1][0], (turned[i - 1][1] + y) / 2, x + w, y) : k.moveTo(x + w, y)));
            for (const [i, [w, y]] of [...turned].reverse().entries()) { if (i) k.quadraticCurveTo(x - turned[turned.length - i][0], (turned[turned.length - i][1] + y) / 2, x - w, y); else k.lineTo(x - w, y); }
            k.closePath();
          });
          p.line(light(look, color, 0.35), 0.014, [x - 0.014, -0.5], [x - 0.014, -0.28]);
          p.line(light(look, color, 0.35), 0.014, [x - 0.014, 0.28], [x - 0.014, 0.5]);
        }
      }
      for (const s of [-1, 1]) {
        const y = s * PLATE;
        p.box(color, -0.81, s > 0 ? y : y - 0.075, 1.62, 0.075, metal ? 0.035 : 0.012);
        p.box(dark, -0.74, s > 0 ? y + 0.075 : y - 0.12, 1.48, 0.045, 0.012);
        p.line(light(look, color, 0.4), 0.014, [-0.76, (s > 0 ? y : y - 0.075) + 0.02], [0.6, (s > 0 ? y : y - 0.075) + 0.02]);
        if (kind === 2) for (let k = 0; k < 9; k++) p.poly(pale, [[-0.64 + k * 0.16, (s > 0 ? y : y - 0.075) + 0.02], [-0.615 + k * 0.16, (s > 0 ? y : y - 0.075) + 0.042], [-0.64 + k * 0.16, (s > 0 ? y : y - 0.075) + 0.064], [-0.665 + k * 0.16, (s > 0 ? y : y - 0.075) + 0.042]], 0);
        if (kind !== 1) for (const x of [-0.72, 0.72]) p.ball(c.brass, x, s * (PLATE + 0.155), 0.05, 0.045);
        else p.ball(color, 0, s * (PLATE + 0.14), 0.09, 0.04);
      }
    };

    const glasses: { order: number; draw: () => void }[] = [];
    const [across, high] = [1.76, 2.28];
    const [reachX, reachY] = [Math.ceil(halfX / across) + 2, Math.ceil(halfY / high) + 2];
    const step = pick([3, 7], hue);
    for (let col = -reachX; col <= reachX; col++) for (let row = -reachY; row <= reachY; row++) {
      const own = rolls(glassAt(row, col), 16);
      const x = (col + (slideX - 0.5) * 0.7 + (own[0] - 0.5) * 0.08) * across;
      const y = (row + (wrap(col, 2) ? 0.5 : 0) + (slideY - 0.5) * 0.7 + (own[1] - 0.5) * 0.08) * high;
      if (Math.abs(x) > halfX + 1.45 || Math.abs(y) > halfY + 1.4) continue;
      const serial = col * step + row * 4 + Math.floor(firstPair * PAIRS.length);
      const alive = own[2] < 0.12 + worlds * 0.9;
      const pair = alive ? PAIRS[wrap(serial, PAIRS.length)] : LONELY[wrap(col * 2 + row, LONELY.length)];
      const turned = own[3] < 0.17;
      const turn = turned ? (own[4] < 0.5 ? -1 : 1) * (0.42 + own[5] * 0.5) : (own[5] - 0.5) * 0.06;
      const sky = skies[pair.sky];
      const done = Math.max(0, Math.min(1, sandParam * 0.8 + own[9] * 0.25));
      const peak = mix(0.08, 0.2, done);
      const world: World = { c, peak: peak / 0.55, sand: distinct(sky, [sands[wrap(serial, sands.length)], ...sands], 70), roll: own[6], wear: [people[Math.floor(own[7] * 10)], people[(Math.floor(own[7] * 10) + 1 + Math.floor(own[8] * 8)) % 10]] };
      const kind = wrap(col + row * 2, 3);
      const framed = kind === 1 ? c.brass : kind === 0 ? c.wood : toned(look, look.brights[wrap(serial, look.brights.length)], 0.42);

      const inside = (p: Pen) => {
        const { sand } = world;
        const shade = deep(look, sand, 0.16);
        const level = mix(-0.46, -0.32, done);
        const floor = mix(0.75, 0.66, done);
        p.clip(bulb(-1), () => {
          p.flat(sky, -0.7, -0.9, 1.4, 0.95);
          if (turned) return;
          const rise = (pair.slope ?? 0) * 0.55;
          const tops: Dot[] = [[-0.75, level + rise * 1.25], [-0.36, level + rise * 0.6 + 0.004], [-0.09, level + 0.012 + rise * 0.1], [0, level + 0.05], [0.09, level + 0.012 - rise * 0.1], [0.36, level - rise * 0.6 + 0.004], [0.75, level - rise * 1.25]];
          p.form(sand, (k) => { traceSmooth(k, tops, false); k.lineTo(0.75, 0.1); k.lineTo(-0.75, 0.1); k.closePath(); });
          for (const d of [0.08, 0.15, 0.22]) p.curve(shade, 0.013, [[-0.62, level + d + rise], [-0.2, level + d + 0.03], [0, level + d + 0.09], [0.2, level + d + 0.03], [0.62, level + d - rise]]);
          p.at(0, level, 0.55, (q) => pair.above(q, world), 0, false, 0.011 / 0.55);
        });
        p.clip(bulb(1), () => {
          p.flat(sky, -0.7, -0.05, 1.4, 0.95);
          if (turned) return;
          if (pair.flow !== 'still') p.line(sand, 0.026, [0, -0.02], [0, floor - peak + 0.02]);
          p.form(sand, (k) => { traceSmooth(k, [[-0.8, floor + 0.03], [-0.36, floor + 0.004], [-0.17, floor - peak * 0.55], [0, floor - peak], [0.17, floor - peak * 0.55], [0.36, floor + 0.004], [0.8, floor + 0.03]], false); k.lineTo(0.8, 1); k.lineTo(-0.8, 1); k.closePath(); });
          p.curve(shade, 0.013, [[-0.6, floor + 0.08], [-0.26, floor + 0.05], [0, floor - peak * 0.4], [0.26, floor + 0.05], [0.6, floor + 0.08]]);
          p.at(0, floor, 0.55, (q) => pair.below(q, world), 0, false, 0.011 / 0.55);
          if (pair.flow === 'still') for (let k = 0; k < 5; k++) p.disc(sand, Math.sin(k * 2.4) * 0.025, 0.05 + k * 0.075, 0.017);
        });
        if (turned) {
          // The sand stays level and everybody loses hold
          for (const s of [-1, 1]) p.clip(bulb(s), () => {
            p.at(0, s * 0.56, 1, (q) => {
              const amount = s < 0 ? mix(0.1, -0.06, done) : mix(-0.02, 0.12, 1 - done);
              q.form(sand, (k) => { k.moveTo(-1.4, amount); for (let i = 0; i <= 12; i++) k.lineTo(-1 + i / 6, amount + Math.sin(i * 1.7 + own[10] * 6) * 0.018); k.lineTo(1.4, amount); k.lineTo(1.4, 1.4); k.lineTo(-1.4, 1.4); k.closePath(); });
              for (let k = 0; k < 9; k++) q.disc(sand, Math.sin(k * 2.7 + own[10] * 9) * 0.42, amount - 0.05 - ((k * 0.37 + own[11]) % 1) * 0.26, 0.014 + (k % 3) * 0.006);
            }, -turn);
          });
          p.at(0, -0.56, 0.55, (q) => {
            person(q, world.wear[0], -0.12, 0.26, { hands: [[-0.28, -1.0], [0.3, -0.92]], feet: [[-0.2, -0.06], [0.24, -0.1]], arms: [-1, 1], legs: [1, -1] }, { mood: 'open' }, false, 0.72);
          }, -turn * 0.4 + 0.5, false, 0.011 / 0.55);
          p.at(0, 0.6, 0.55, (q) => {
            const loose = wrap(serial, 5);
            if (loose === 0) camel(q, 0, 0.1, 0.8, c.orange, c.blue, null, 2.5);
            else if (loose === 1) parasol(q, 0.1, 0.3, 0.62, 0.42, c.red, 0.9);
            else if (loose === 2) bones(q, 0, -0.1, 0.8, 0.9);
            else if (loose === 3) q.at(0, 0.1, 0.8, (r) => castle(r, world, 1), -0.6, false, q.rim / 0.8);
            else q.at(0, 0.2, 0.8, (r) => longneck(r, c, c.leaf), 0.8, false, q.rim / 0.8);
          }, 0, false, 0.011 / 0.55);
        }
      };

      glasses.push({ order: turned ? 1 + own[12] : own[12], draw: () => pen.at(x, y, turned ? 0.94 : 0.98, (p) => {
        p.at(0.05, 0.06, 1, (q) => { q.flat(withAlpha(ink, night ? 0.4 : 0.2), -0.79, -1, 1.6, 1.98, 0.05); });
        frame(p, kind, framed, false);
        inside(p);
        for (const s of [-1, 1]) {
          const edge = distinct(sky, [pale, ink], 60);
          p.stroke(ink, 0.034, bulb(s));
          p.stroke(lerpColor(edge, sky, 0.25), 0.014, bulb(s));
          // Light in the glass, in flat shapes
          p.clip(bulb(s), () => {
            p.form(withAlpha(pale, 0.5), (k) => { k.moveTo(-0.57, s * 0.7); k.quadraticCurveTo(-0.6, s * 0.44, -0.36, s * 0.27); k.lineTo(-0.28, s * 0.27); k.quadraticCurveTo(-0.51, s * 0.45, -0.49, s * 0.7); k.closePath(); }, 0);
            p.form(withAlpha(pale, 0.42), (k) => { k.moveTo(0.53, s * 0.56); k.lineTo(0.575, s * 0.56); k.lineTo(0.56, s * 0.72); k.lineTo(0.51, s * 0.74); k.closePath(); }, 0);
          });
        }
        p.box(kind === 1 ? framed : c.brass, -0.075, -0.045, 0.15, 0.09, 0.03);
        frame(p, kind, framed, true);
        if (turned) for (const s of [-1, 1]) for (const [k, r] of [1.2, 1.28].entries()) p.arc(night ? pale : ink, 0.02, 0, 0, r, (s > 0 ? 0 : Math.PI) + Math.PI / 2 - Math.sign(turn) * (0.6 - k * 0.08) - 0.13, (s > 0 ? 0 : Math.PI) + Math.PI / 2 - Math.sign(turn) * (0.6 - k * 0.08) + 0.13);
      }, turn) });
    }
    glasses.sort((a, b) => a.order - b.order);
    for (const { draw } of glasses) draw();
    ctx.restore();
  },
};
