import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sweetSize', label: 'Sweet Size', min: 0.84, max: 1.12, step: 0.04, defaultValue: 1 },
  { type: 'slider', key: 'stripeKinds', label: 'Stripe Kinds', min: 2, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'acrobats', label: 'Acrobats', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;

type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

type Paint = string | CanvasGradient;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

/** The item at any place of an endless row, also before its start */
const ring = <T,>(list: readonly T[], index: number): T => list[wrapIndex(index, list.length)];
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
    skins: warm ? ['#f2c6a4', '#8f5c40', '#d9a07a', '#6f4532', '#c98c61', '#f0b994', '#a86f4c'] : tones([0.98, 0.7, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#a85f30', '#d9a24e', '#26211f'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);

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
    readonly rim = 0.012,
  ) {}
  /** The same drawing plane moved, turned and scaled. Small things get a slightly thinner rim. */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim / size ** 0.75) {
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
      ctx.lineWidth = Math.max(rim * 2, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.74) : look.ink);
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
    if (rim > 0) paint(deep(look, color, 0.74), Math.max(rim, 0.6 / pixel));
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

const wrap = (value: number, count: number) => ((value % count) + count) % count;

/** A colour for large quiet areas: it keeps the brightness of the paper */
const calm = (look: Look, hue: number, day: number, night: number, paper = 0.3) => lerpColor(near(look, hue, look.night ? night : day), look.bg, look.single ? 0 : paper);

interface Frame {
  pen: Pen;
  /** Half of the picture in drawing units; the origin is in its middle */
  halfX: number;
  halfY: number;
}

/** Puts the origin in the middle and sets the size of a unit. The caller restores the context. */
function openFrame(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): Frame {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

/** The numbers `i` for which `offset + i * step` lies within `half` plus a margin of the middle */
function span(half: number, step: number, offset: number, before = step, after = before): number[] {
  const from = Math.floor((-half - after - offset) / step);
  const to = Math.ceil((half + before - offset) / step);
  return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
}

// ── Sweets with arms ─────────

interface Shop {
  look: Look;
  line: string;
  white: string;
  ground: string;
  black: string;
  shine: string;
  colors: readonly string[];
}

const SWEETS = 12;

/** One of twelve sweets round zero, about 0.5 wide and 0.44 high. Returns the colour below the face. */
function sweet(pen: Pen, shop: Shop, kind: number, k: number): string {
  const { black, white, colors, look } = shop;
  const [a, b, c] = [ring(colors, k), ring(colors, k + 1), ring(colors, k + 3)];
  const layers = (list: readonly string[], w: number, h: number, upright = false) => {
    const trace = (z: Ctx) => z.roundRect(-w / 2, -h / 2, w, h, 0.035);
    pen.form(list[0], trace);
    pen.clip(trace, () => list.forEach((color, i) => {
      if (upright) pen.flat(color, -w / 2 + (i / list.length) * w, -h / 2, w / list.length + 0.004, h);
      else pen.flat(color, -w / 2, -h / 2 + (i / list.length) * h, w, h / list.length + 0.004);
    }));
    return list[Math.floor(list.length / 2)];
  };
  if (kind === 0) return layers([a, black, white, black, a], 0.46, 0.44);
  if (kind === 1) return layers([black, b, black, b, black], 0.5, 0.42, true);
  if (kind === 2) {
    // Black roll with a coloured heart
    pen.ball(black, 0, 0, 0.24);
    pen.ball(a, 0, 0, 0.17, 0.17, 0, 0);
    return a;
  }
  if (kind === 3) return layers([white, a, black, b, white], 0.44, 0.46);
  if (kind === 4) {
    // A spiral
    pen.ball(black, 0, 0, 0.25);
    pen.stroke(c, 0.045, (z) => {
      for (let i = 0; i <= 40; i++) z.lineTo(...polar(0.215 * (1 - i / 44), i * 0.42));
    });
    pen.disc(black, 0, 0, 0.1);
    return black;
  }
  if (kind === 5) {
    // Rolled in small sugar balls
    pen.ball(c, 0, 0, 0.23);
    for (let i = 0; i < 34; i++) pen.disc(i % 3 ? lerpColor(c, white, 0.45) : deep(look, c, 0.2), ...polar(0.215 * Math.sqrt((i + 0.5) / 34), i * 2.4), 0.021);
    return c;
  }
  if (kind === 6) {
    // Two halves at a slant
    const trace = (z: Ctx) => z.roundRect(-0.23, -0.22, 0.46, 0.44, 0.04);
    pen.form(b, trace);
    pen.clip(trace, () => {
      for (let i = -5; i < 6; i++) pen.poly(i % 2 ? black : white, [[i * 0.12 - 0.22, 0.24], [i * 0.12 - 0.1, 0.24], [i * 0.12 + 0.24, -0.24], [i * 0.12 + 0.12, -0.24]], 0);
      pen.flat(b, -0.25, -0.09, 0.5, 0.18);
    });
    return b;
  }
  if (kind === 7) {
    // A chequered block
    const trace = (z: Ctx) => z.roundRect(-0.23, -0.23, 0.46, 0.46, 0.03);
    pen.form(white, trace);
    pen.clip(trace, () => {
      for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) if ((i + j) % 2) pen.flat(j % 2 ? black : a, -0.23 + i * 0.115, -0.23 + j * 0.115, 0.115, 0.115);
    });
    pen.disc(white, 0, 0, 0.14, 0.1);
    return white;
  }
  if (kind === 8) {
    // Rings from the outside to the inside
    for (const [r, color] of [[0.25, a], [0.2, white], [0.155, black]] as const) pen.ball(color, 0, 0, r, r, 0, r > 0.24 ? undefined : 0);
    return black;
  }
  if (kind === 9) {
    // A tall roll that stands
    const trace = (z: Ctx) => z.roundRect(-0.17, -0.26, 0.34, 0.52, 0.05);
    pen.form(black, trace);
    pen.clip(trace, () => {
      for (const y of [-0.2, 0.13]) pen.flat(white, -0.2, y, 0.4, 0.05);
      for (const y of [-0.13, 0.2]) pen.flat(b, -0.2, y, 0.4, 0.05);
    });
    return black;
  }
  if (kind === 10) {
    // Like a tent: wedges
    const n = 10;
    pen.ball(white, 0, 0, 0.245);
    for (let i = 0; i < n; i += 2) pen.facet(i % 4 ? a : black, [0, 0], polar(0.24, (i / n) * TAU), polar(0.243, ((i + 0.5) / n) * TAU), polar(0.24, ((i + 1) / n) * TAU));
    pen.disc(white, 0, 0, 0.125);
    return white;
  }
  // Waves
  const trace = (z: Ctx) => z.roundRect(-0.24, -0.21, 0.48, 0.42, 0.05);
  pen.form(c, trace);
  pen.clip(trace, () => {
    for (const [y, color] of [[-0.15, black], [-0.09, white], [0.1, white], [0.16, black]] as const) pen.stroke(color, 0.05, (z) => {
      for (let i = 0; i <= 20; i++) z.lineTo(-0.26 + i * 0.026, y + Math.sin(i * 0.95) * 0.018);
    });
  });
  return c;
}

type Face = 'glad' | 'shut' | 'gasp' | 'proud';

function sweetFace(pen: Pen, shop: Shop, under: string, mood: Face) {
  const dark = distinct(under, [shop.line, shop.white], 120);
  for (const s of [-1, 1]) {
    if (mood === 'shut' || mood === 'proud') pen.arc(dark, 0.018, s * 0.062, -0.015, 0.024, mood === 'proud' ? 0.2 : Math.PI + 0.2, mood === 'proud' ? Math.PI - 0.2 : TAU - 0.2);
    else {
      pen.disc(shop.white, s * 0.062, -0.02, 0.034, 0.04);
      pen.disc(shop.line, s * 0.062 + 0.006, -0.014, 0.018, 0.022);
    }
  }
  if (mood === 'gasp') pen.disc(dark, 0, 0.06, 0.022, 0.03);
  else pen.arc(dark, 0.018, 0, 0.025, 0.045, 0.25, Math.PI - 0.25);
}

interface Trick {
  /** Middle of the sweet, then hands and feet; the rope is at zero */
  at: Dot;
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  turn?: number;
  mood: Face;
}

const TRICKS = {
  balance: { at: [0, -0.56], hands: [[-0.46, -0.66], [0.46, -0.7]], feet: [[-0.13, 0], [0.12, 0]], mood: 'glad' },
  oneLeg: { at: [0.02, -0.6], hands: [[-0.42, -0.88], [0.45, -0.52]], feet: [[0.0, 0], [0.38, -0.3]], turn: 0.18, mood: 'proud' },
  handstand: { at: [0, -0.5], hands: [[-0.13, 0], [0.13, 0]], feet: [[-0.28, -0.96], [0.2, -1.02]], turn: Math.PI, mood: 'glad' },
  sits: { at: [0, -0.26], hands: [[-0.34, -0.02], [0.3, -0.5]], feet: [[-0.09, 0.24], [0.12, 0.26]], mood: 'shut' },
  hangs: { at: [0, 0.55], hands: [[-0.13, 0.03], [0.13, 0.03]], feet: [[-0.14, 0.98], [0.16, 0.94]], mood: 'gasp' },
  kneesUp: { at: [0, 0.5], hands: [[-0.32, 0.86], [0.32, 0.86]], feet: [[-0.09, 0.0], [0.09, 0.0]], turn: Math.PI, mood: 'glad' },
  jump: { at: [0, -0.72], hands: [[-0.38, -1.02], [0.38, -1.02]], feet: [[-0.3, -0.36], [0.3, -0.36]], mood: 'glad' },
} satisfies Record<string, Trick>;

/** A sweet with thin arms and legs, white gloves and small shoes */
function acrobat(pen: Pen, shop: Shop, kind: number, k: number, trick: Trick, held?: (pen: Pen) => void) {
  const { line, white, colors } = shop;
  const [x, y] = trick.at;
  const over = Math.abs(trick.turn ?? 0) > 2 ? -1 : 1;
  const limbs = (front: boolean) => {
    for (const i of [0, 1] as const) {
      if ((i === 1) !== front) continue;
      const s = i ? 1 : -1;
      const hand = trick.hands[i];
      const foot = trick.feet[i];
      const from: Dot = [x + s * 0.2, y];
      pen.curve(line, 0.036, [from, [(from[0] + hand[0]) / 2 + s * 0.045, (from[1] + hand[1]) / 2 + 0.05], hand]);
      pen.ball(white, hand[0], hand[1], 0.045);
      const hip: Dot = [x + s * 0.09, y + over * 0.2];
      pen.curve(line, 0.036, [hip, [(hip[0] + foot[0]) / 2 + s * 0.04, (hip[1] + foot[1]) / 2], foot]);
      pen.ball(ring(colors, k + 2), foot[0] + 0.02, foot[1] - 0.015, 0.06, 0.036);
    }
  };
  limbs(false);
  if (held) pen.at(trick.hands[1][0], trick.hands[1][1], 1, held);
  pen.at(x, y, 1, (p) => {
    const under = sweet(p, shop, kind, k);
    sweetFace(p, shop, under, trick.mood);
  }, trick.turn ?? 0);
  limbs(true);
}

// scheme-mode: semantic — bg tints the ground, foregrounds become the layers of the sweets
export const liquoriceRopeWalkers: PatternGenerator = {
  name: 'liquorice-rope-walkers',
  displayName: 'Liquorice Rope Walkers',
  description:
    'The liquorice sweets give a performance on their own ropes: the striped one bends too far, one sticks and calls it art, a sugar ball bounces three times, and as the finale comes the hand of a child.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const sweetSize = getParam(options, paramDefs, 'sweetSize');
    const kinds = getParam(options, paramDefs, 'stripeKinds');
    const crowd = getParam(options, paramDefs, 'acrobats');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, firstStory, firstColor, wind] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openFrame(ctx, options, look, unitOf(options, getParam(options, paramDefs, 'granularity'), 0.3, 82), 0.0075);

    const line = lerpColor(ink, near(look, 260, 0.1), 0.15);
    const white = lerpColor(pale, near(look, 45, 0.95), 0.12);
    const tone = (hue: number, day: number, dark = day + 0.03) => near(look, hue, night ? dark : day);
    const ground = calm(look, 350, 0.89, 0.34, 0.3);
    const shop: Shop = {
      look, line, white, ground,
      black: lerpColor(ink, pale, night ? 0.02 : 0.05),
      shine: lerpColor(ink, pale, night ? 0.42 : 0.4),
      colors: single ? [near(look, 0, 0.5), near(look, 0, 0.74), near(look, 0, 0.62)] : [tone(345, 0.66), tone(46, 0.76), tone(205, 0.58), tone(22, 0.64), tone(165, 0.58), tone(300, 0.56)],
    };

    const [across, down] = [0.96, 1.64];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down * 0.7 + 0.35];
    pen.flat(ground, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const low = halfY + 0.1;
    // Paper of the sweet bag
    const faint = lerpColor(ground, night ? pale : white, night ? 0.06 : 0.45);
    for (const i of span(halfX + halfY, 0.6, offX, 0.6)) pen.poly(faint, [[offX + i * 0.6 - low, low], [offX + i * 0.6 + 0.3 - low, low], [offX + i * 0.6 + 0.3 + low, -low], [offX + i * 0.6 + low, -low]], 0);

    const wave = (row: number, x: number) => offY + row * down + Math.sin(((x - offX) / across) * (TAU / 7) + row * 2.1 + wind * 6) * 0.13;
    const rows = span(halfY, down, offY, 1.6, 1.3);

    // Thin ropes that cross behind everything
    for (const i of span(halfX + halfY * 0.6, across * 3.5, offX, 1.4)) for (const s of [-1, 1]) {
      const x = offX + (i * 3.5 + (s > 0 ? 1.7 : 0)) * across;
      const run = (c: Ctx) => {
        c.moveTo(x - s * low * 0.55, -low);
        c.lineTo(x + s * low * 0.55, low);
      };
      pen.stroke(lerpColor(ground, shop.black, night ? 0.6 : 0.5), 0.06, run);
      pen.stroke(lerpColor(ground, shop.black, night ? 0.25 : 0.25), 0.014, run);
    }

    const ropeAt = (row: number, kind: number) => {
      const along = (off: number) => (c: Ctx) => {
        for (const i of span(halfX, 0.12, 0, 0.3)) c.lineTo(i * 0.12, wave(row, i * 0.12) + off);
      };
      pen.stroke(line, 0.215, along(0.09));
      if (night) pen.stroke(shop.shine, 0.212, along(0.09));
      pen.stroke(shop.black, 0.19, along(0.09));
      if (kind === 0) {
        // Twisted
        for (const i of span(halfX, 0.13, offX, 0.3)) {
          const x = offX + i * 0.13;
          const y = wave(row, x) + 0.09;
          pen.curve(shop.shine, 0.026, [[x - 0.05, y + 0.08], [x + 0.005, y + 0.03], [x + 0.03, y - 0.03], [x + 0.085, y - 0.08]]);
        }
      } else if (kind === 1) {
        // A ribbon with grooves
        for (const off of [0.04, 0.09, 0.14]) pen.stroke(shop.shine, 0.016, along(off));
      } else {
        // Filled, with a coloured line
        pen.stroke(ring(shop.colors, row + Math.floor(firstColor * 6)), 0.066, along(0.09));
        pen.stroke(shop.shine, 0.014, along(0.02));
      }
    };

    for (const row of rows) {
      const shift = offX + wrap(row, 2) * 0.5 * across;
      const cols = span(halfX, across, shift, across * 1.65);
      const place = (col: number) => ({
        x: shift + col * across,
        story: wrap(col + row * 5 + Math.floor(firstStory * 14), 14),
        own: rolls(placeAt(row, col), 8),
        n: col * 5 + row * 7 + Math.floor(firstColor * 30),
      });
      const show = (px: number, k: number, n: number, trick: Trick, flip = false, held?: (p: Pen) => void, turn = 0) => pen.at(px, wave(row, px), sweetSize * 0.98, (p) => acrobat(p, shop, wrap(n + k, Math.min(SWEETS, kinds)), n + k, trick, held), turn, flip);

      // The ones that hang are half behind the rope
      for (const col of cols) {
        const { x, story, own, n } = place(col);
        if (own[0] < crowd && (story === 1 || story === 6 || story === 11)) show(x, 5, n, own[1] < 0.5 ? TRICKS.hangs : TRICKS.kneesUp, own[2] < 0.5);
      }
      ropeAt(row, wrap(row + Math.floor(firstStory * 3), 3));

      for (const col of cols) {
        const { x, story, own, n } = place(col);
        const flip = own[3] < 0.5;
        if (story === 0) {
          // The striped one bends, and goes on bending
          const y = wave(row, x);
          pen.at(x, y, sweetSize, (p) => {
            const spine: Dot[] = [];
            for (let i = 0; i <= 12; i++) spine.push(polar(0.36, Math.PI + (i / 12) * Math.PI, 0, -0.1));
            const trace = (c: Ctx) => {
              c.arc(0, -0.1, 0.47, Math.PI, TAU);
              c.lineTo(0.47, -0.02);
              c.lineTo(0.2, -0.02);
              c.lineTo(0.2, -0.1);
              c.arc(0, -0.1, 0.2, 0, Math.PI, true);
              c.lineTo(-0.2, -0.02);
              c.lineTo(-0.47, -0.02);
              c.closePath();
            };
            p.form(white, trace);
            p.clip(trace, () => {
              for (let i = 0; i < 13; i++) {
                const [a0, a1] = [Math.PI + (i / 13) * Math.PI, Math.PI + ((i + 1) / 13) * Math.PI];
                if (i % 2 === 0) p.poly(i % 4 ? ring(shop.colors, n) : shop.black, [polar(0.15, a0, 0, -0.08), polar(0.55, a0, 0, -0.08), polar(0.55, a1, 0, -0.08), polar(0.15, a1, 0, -0.08)], 0);
              }
            });
            for (const s of [-1, 1]) p.ball(ring(shop.colors, n + 2), s * 0.34, -0.01, 0.13, 0.045);
            p.disc(white, spine[6][0], spine[6][1] + 0.01, 0.14, 0.105);
            p.at(0, spine[6][1] + 0.0, 1, (q) => sweetFace(q, shop, white, 'gasp'));
            for (const s of [-1, 1]) {
              p.curve(line, 0.036, [[s * 0.36, -0.4], [s * 0.54, -0.46], [s * 0.6, -0.62]]);
              p.ball(white, s * 0.6, -0.63, 0.045);
              // It creaks
              for (const a of [0.0, 0.35]) p.line(line, 0.02, polar(0.55, -Math.PI / 2 + s * (0.25 + a), 0, -0.1), polar(0.64, -Math.PI / 2 + s * (0.25 + a), 0, -0.1));
            }
          });
        } else if (story === 3) {
          // Stuck, but with an attitude
          const y = wave(row, x);
          for (const s of [-1, 0, 1]) pen.limb(shop.black, [[x + s * 0.13, y + 0.01], [x + s * 0.09, y - 0.13], [x + s * 0.12, y - 0.24]], [0.055, 0.02, 0.05], 0);
          show(x, 0, n, { at: [0, -0.4], hands: [[-0.42, -0.72], [0.34, -0.2]], feet: [[-0.13, -0.05], [0.13, -0.05]], turn: 0.32, mood: 'proud' }, flip);
          pen.at(x, y - 0.4 * sweetSize, 1, (p) => {
            // A frame makes it so
            p.stroke(line, 0.085, (c) => c.rect(-0.43, -0.43, 0.86, 0.78));
            p.stroke(near(look, 46, 0.7), 0.055, (c) => c.rect(-0.43, -0.43, 0.86, 0.78));
          }, flip ? 0.04 : -0.04);
        } else if (story === 5) {
          // Once, twice, and a third time over two places
          const far = across * 1.55;
          const hop = (t: number): Dot => {
            const leg = Math.min(2, Math.floor(t * 3));
            const u = t * 3 - leg;
            const px = x - 0.4 + t * far;
            return [px, wave(row, px) - 0.2 - 4 * u * (1 - u) * [0.62, 0.42, 0.26][leg]];
          };
          for (let i = 0; i < 26; i++) pen.disc(line, ...hop(i / 26), 0.014);
          for (const t of [1 / 3, 2 / 3]) {
            const [px, py] = hop(t);
            for (const s of [-1, 1]) pen.line(line, 0.02, [px + s * 0.09, py + 0.16], [px + s * 0.17, py + 0.1]);
          }
          const ghost = [0.167, 0.5];
          for (const t of ghost) pen.at(...hop(t), 0.6 * sweetSize, (p) => {
            p.ball(lerpColor(ring(shop.colors, n), ground, 0.45), 0, 0, 0.22);
            for (let i = 0; i < 16; i++) p.disc(lerpColor(ground, white, 0.5), ...polar(0.2 * Math.sqrt((i + 0.5) / 16), i * 2.4), 0.022);
          });
          const [bx, by] = hop(0.83);
          pen.at(bx, by - 0.06, 0.95 * sweetSize, (p) => {
            for (const s of [-1, 1]) {
              p.curve(line, 0.036, [[s * 0.2, 0], [s * 0.33, -0.08], [s * 0.36, -0.24]]);
              p.ball(white, s * 0.36, -0.25, 0.045);
            }
            const under = sweet(p, shop, 5, n);
            sweetFace(p, shop, under, 'glad');
          });
        } else if (story === 6) {
          // Its own rope kept the place for the ball
        } else if (story === 9) {
          // The finale: a hand from above
          const y = wave(row, x);
          const skin = pick(look.skins, own[4]);
          pen.at(x + 0.05, y - 0.62, 1.12, (p) => {
            const cuff = ring(shop.colors, n + 1);
            const back = deep(look, skin, 0.1);
            // Fingers behind the sweet, then the sweet, then the thumb
            for (const [a, b, c] of [[[0.2, -0.52], [0.33, -0.3], [0.28, -0.1]], [[0.12, -0.52], [0.27, -0.24], [0.2, -0.01]]] as const) p.limb(back, [a, b, c], [0.07, 0.062, 0.05]);
            p.at(0.02, 0.1, 0.86, (q) => {
              const kind = wrap(n + 1, Math.min(SWEETS, kinds));
              for (const s of [-1, 1]) {
                q.curve(line, 0.036, [[s * 0.2, 0], [s * 0.36, 0.05], [s * 0.4, 0.2]]);
                q.ball(white, s * 0.4, 0.21, 0.045);
                q.curve(line, 0.036, [[s * 0.08, 0.2], [s * 0.13, 0.32], [s * 0.1, 0.42]]);
                q.ball(ring(shop.colors, n + 4), s * 0.1 + 0.02, 0.43, 0.06, 0.036);
              }
              sweetFace(q, shop, sweet(q, shop, kind, n + 1), 'gasp');
            });
            p.blob(skin, [[-0.16, -0.78], [0.2, -0.78], [0.27, -0.6], [0.24, -0.42], [0.06, -0.36], [-0.12, -0.42], [-0.2, -0.6]]);
            p.limb(skin, [[-0.0, -0.46], [0.07, -0.26], [0.09, -0.05]], [0.075, 0.066, 0.052]);
            p.disc(lerpColor(skin, white, 0.5), 0.093, -0.045, 0.028, 0.034);
            p.limb(skin, [[-0.12, -0.52], [-0.25, -0.34], [-0.17, -0.06]], [0.08, 0.07, 0.055]);
            p.disc(lerpColor(skin, white, 0.5), -0.165, -0.05, 0.03, 0.036);
            p.box(cuff, -0.22, -1.0, 0.46, 0.25, 0.04);
            for (let i = 0; i < 5; i++) p.line(deep(look, cuff, 0.3), 0.02, [-0.15 + i * 0.08, -0.97], [-0.15 + i * 0.08, -0.79]);
          });
        } else if (own[5] < crowd || story === 10) {
          const trick: Trick = story === 10 || story === 8 ? TRICKS.sits : ring([TRICKS.balance, TRICKS.oneLeg, TRICKS.handstand, TRICKS.jump, TRICKS.balance, TRICKS.sits], n + story);
          const pole = trick === TRICKS.balance && own[6] < 0.7;
          const brolly = trick === TRICKS.oneLeg;
          if (pole) {
            const y = wave(row, x);
            const [a, b]: [Dot, Dot] = [[x - 0.7, y - 0.6], [x + 0.7, y - 0.62]];
            pen.line(line, 0.05, a, b);
            pen.line(ring(shop.colors, n + 1), 0.026, a, b);
          }
          show(x, 0, n, trick, flip, brolly ? (h) => {
            h.line(line, 0.026, [0, 0.06], [0.02, -0.3]);
            for (let i = 0; i < 4; i++) h.poly(i % 2 ? white : ring(shop.colors, n + 1), [polar(0.24, Math.PI + (i / 4) * Math.PI, 0.02, -0.26), polar(0.24, Math.PI + ((i + 0.5) / 4) * Math.PI, 0.02, -0.26), polar(0.24, Math.PI + ((i + 1) / 4) * Math.PI, 0.02, -0.26), [0.02, -0.26]]);
          } : undefined);
          // And sometimes one more upon the first
          if (trick === TRICKS.balance && own[7] < 0.4 * crowd) {
            const y = wave(row, x);
            pen.at(x, y - 0.8 * sweetSize, 0.62 * sweetSize, (p) => acrobat(p, shop, wrap(n + 4, Math.min(SWEETS, kinds)), n + 4, TRICKS.balance), 0, flip);
          }
        }
      }
    }
    ctx.restore();
  },
};
