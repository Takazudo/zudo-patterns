import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'passageWidth', label: 'Passage Width', min: 0.7, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'rooms', label: 'Rooms', min: 0.5, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'mice', label: 'Mice', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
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

// ── Small helpers ─────────

type Trace = (ctx: Ctx) => void;
const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];

// ── Mice, one unit tall with their ears, standing on y = 0 and looking to the right ─────────

interface Colors {
  look: Look;
  red: string;
  gold: string;
  green: string;
  blue: string;
  pink: string;
  plum: string;
  wood: string;
  cork: string;
  cream: string;
  metal: string;
  copper: string;
  dark: string;
  furs: readonly string[];
  cloths: readonly string[];
}

type Cover = 'none' | 'cap' | 'cook' | 'night' | 'thimble' | 'bow' | 'straw';

interface MousePose {
  /** Hands: the far one first */
  hands?: readonly [Dot, Dot];
  feet?: readonly [Dot, Dot];
  nod?: number;
  eye?: 'open' | 'shut' | 'wide' | 'mask';
  cover?: Cover;
  dress?: boolean;
  glasses?: boolean;
  /** Where the tail goes, from its root */
  tail?: readonly Dot[];
  held?: (pen: Pen) => void;
  /** Seen from behind */
  back?: boolean;
}

const TAILS: readonly (readonly Dot[])[] = [
  [[-0.12, -0.12], [-0.34, -0.04], [-0.5, -0.16], [-0.46, -0.34], [-0.36, -0.3]],
  [[-0.12, -0.12], [-0.3, -0.03], [-0.52, -0.05], [-0.66, -0.16]],
  [[-0.12, -0.12], [-0.32, -0.08], [-0.4, -0.28], [-0.56, -0.36], [-0.6, -0.26]],
];

function drawMouse(pen: Pen, box: Colors, k: number, { hands = [[0.2, -0.3], [0.16, -0.26]], feet = [[-0.07, 0], [0.09, 0]], nod = 0, eye = 'open', cover = 'none', dress = false, glasses = false, tail = nth(TAILS, k), held, back = false }: MousePose = {}) {
  const { look, pink } = box;
  const fur = nth(box.furs, k);
  const cloth = distinct(fur, [0, 2, 1, 3].map((i) => nth(box.cloths, k * 3 + Math.floor(k / 4) + i)), 95);
  const inner = lerpColor(fur, pink, 0.62);
  const line = distinct(fur, [look.ink, look.pale], 60);
  pen.curve(deep(look, inner, 0.55), 0.064, tail);
  pen.curve(inner, 0.036, tail);
  const arm = (hand: Dot, far: boolean) => {
    const start: Dot = [far ? 0.03 : -0.02, -0.42];
    const joint = elbow(start, hand, 0.16, 0.16, 1);
    pen.limb(far ? deep(look, cloth, 0.18) : cloth, [start, joint, hand], [0.05, 0.045, 0.036]);
    pen.ball(inner, hand[0], hand[1], 0.036);
  };
  arm(hands[0], true);
  for (const [x, y] of feet) {
    if (!dress) pen.limb(fur, [[x * 0.7, -0.14], [x, y - 0.05]], [0.05, 0.04]);
    pen.ball(inner, x + 0.035, y - 0.026, 0.075, 0.032);
  }
  const belly: Dot[] = dress
    ? [[-0.05, -0.5], [0.07, -0.5], [0.13, -0.32], [0.23, -0.07], [0, -0.03], [-0.23, -0.07], [-0.13, -0.32]]
    : [[-0.05, -0.5], [0.07, -0.5], [0.16, -0.28], [0.15, -0.12], [0, -0.07], [-0.15, -0.12], [-0.14, -0.3]];
  pen.blob(cloth, belly);
  const trim = distinct(cloth, [nth(box.cloths, k * 3 + 2), box.cream, look.ink], 80);
  if (pen.pixel > 40) pen.clip((c) => traceSmooth(c, belly), () => {
    if (k % 3 === 0) for (const y of [-0.4, -0.28, -0.16]) pen.line(trim, 0.036, [-0.3, y], [0.3, y]);
    else if (k % 3 === 1) for (let i = 0; i < 12; i++) pen.disc(trim, -0.13 + (i % 4) * 0.09 + (Math.floor(i / 4) % 2) * 0.045, -0.4 + Math.floor(i / 4) * 0.12, 0.02);
    else pen.flat(trim, -0.3, -0.17, 0.6, 0.06);
  });
  pen.at(0, -0.5, 1, (head) => {
    if (back) {
      for (const s of [-1, 1]) head.ball(fur, s * 0.16, -0.32, 0.14);
      head.ball(fur, 0, -0.16, 0.19, 0.18);
      if (cover === 'bow') for (const s of [-1, 1]) head.poly(cloth, [[0, -0.34], [s * 0.12, -0.41], [s * 0.12, -0.27]]);
      return;
    }
    head.ball(deep(look, fur, 0.14), 0.09, -0.35, 0.12, 0.13);
    head.blob(fur, [[0.3, -0.11], [0.18, -0.22], [0.03, -0.3], [-0.13, -0.24], [-0.19, -0.1], [-0.1, 0.02], [0.08, 0.04], [0.22, -0.02]]);
    head.disc(lerpColor(fur, pink, 0.4), 0.05, -0.03, 0.05, 0.035);
    head.ball(pink, 0.31, -0.11, 0.036, 0.032);
    head.arc(line, 0.017, 0.19, -0.05, 0.06, 0.4, 1.9);
    if (pen.pixel > 44) for (const a of [-0.5, 0, 0.5]) head.line(withAlpha(line, 0.7), 0.01, [0.2, -0.07], [0.32, -0.02 + a * 0.12]);
    const [ex, ey] = [0.13, -0.15];
    if (eye === 'mask') head.limb(box.dark, [[-0.12, -0.17], [0.05, -0.17], [0.2, -0.16]], [0.04, 0.055, 0.035], 0);
    if (eye === 'shut') head.arc(line, 0.02, ex, ey + 0.01, 0.03, Math.PI + 0.1, TAU - 0.1);
    else if (eye === 'wide') {
      head.disc(look.pale, ex, ey, 0.045);
      head.disc(line, ex + 0.01, ey, 0.026);
    } else if (eye === 'mask') head.disc(look.pale, ex, ey - 0.02, 0.026);
    else head.disc(line, ex, ey, 0.024, 0.028);
    if (glasses) {
      head.ball(lerpColor(box.blue, look.pale, 0.55), ex + 0.02, ey, 0.058, undefined, 0, 0.022);
      head.line(look.ink, 0.018, [ex - 0.04, ey], [-0.08, ey - 0.04]);
    }
    head.ball(fur, -0.09, -0.33, 0.145, 0.15);
    head.disc(inner, -0.08, -0.32, 0.09, 0.095);
    const color = distinct(fur, [nth(box.cloths, k + 2), nth(box.cloths, k + 4), box.cream], 80);
    if (cover === 'cap') {
      head.form(color, (c) => {
        c.moveTo(-0.1, -0.26);
        c.bezierCurveTo(-0.06, -0.44, 0.16, -0.42, 0.18, -0.24);
        c.closePath();
      });
      head.limb(color, [[0.14, -0.25], [0.29, -0.23]], [0.025, 0.015]);
    } else if (cover === 'cook') {
      for (const [x, y, r] of [[-0.05, -0.45, 0.09], [0.09, -0.47, 0.09], [0.02, -0.51, 0.1]]) head.ball(box.cream, x, y, r);
      head.box(box.cream, -0.09, -0.43, 0.22, 0.17, 0.02);
    } else if (cover === 'night') {
      head.limb(color, [[0.04, -0.28], [-0.06, -0.5], [-0.3, -0.42]], [0.12, 0.08, 0.02]);
      head.limb(box.cream, [[-0.09, -0.27], [0.17, -0.24]], [0.028, 0.028]);
      head.ball(box.cream, -0.31, -0.4, 0.045);
    } else if (cover === 'thimble') {
      head.box(box.metal, -0.08, -0.47, 0.22, 0.23, [0.09, 0.09, 0.02, 0.02]);
      for (let i = 0; i < 6; i++) head.disc(deep(look, box.metal, 0.4), -0.03 + (i % 3) * 0.06, -0.41 + Math.floor(i / 3) * 0.07, 0.013);
    } else if (cover === 'bow') for (const s of [-1, 1]) head.poly(color, [[-0.02, -0.42], [-0.02 + s * 0.12, -0.49], [-0.02 + s * 0.12, -0.35]]);
    else if (cover === 'straw') {
      head.ball(box.gold, 0.03, -0.28, 0.25, 0.05);
      head.form(box.gold, (c) => {
        c.moveTo(-0.1, -0.29);
        c.bezierCurveTo(-0.08, -0.46, 0.15, -0.46, 0.16, -0.29);
        c.closePath();
      });
    }
  }, nod);
  if (held) pen.at(hands[1][0], hands[1][1], 1, held);
  arm(hands[1], false);
}

// ── Things found in the big house ─────────

function match(pen: Pen, box: Colors, from: Dot, to: Dot, wide = 0.018) {
  pen.limb(lerpColor(box.cork, box.cream, 0.5), [from, to], [wide, wide]);
  pen.ball(box.red, to[0], to[1], wide * 1.7, wide * 1.4);
}

function spool(pen: Pen, box: Colors, x: number, y: number, w: number, h: number, thread: string) {
  pen.box(thread, x - w * 0.36, y - h * 0.86, w * 0.72, h * 0.72);
  for (let i = 1; i < 6; i++) pen.line(deep(box.look, thread, 0.3), 0.01, [x - w * 0.36, y - h * (0.14 + i * 0.12)], [x + w * 0.36, y - h * (0.1 + i * 0.12)]);
  for (const top of [y - h, y - h * 0.16]) pen.box(box.cork, x - w / 2, top, w, h * 0.16, 0.015);
}

function button(pen: Pen, box: Colors, x: number, y: number, r: number, color: string) {
  pen.ball(color, x, y, r);
  pen.arc(deep(box.look, color, 0.25), r * 0.12, x, y, r * 0.72, 0, TAU);
  for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) pen.disc(box.dark, x + dx * r * 0.22, y + dy * r * 0.22, r * 0.12);
}

function bulb(pen: Pen, box: Colors, x: number, ceiling: number, drop: number, color = box.gold) {
  const y = ceiling + drop;
  pen.disc(withAlpha(box.gold, 0.28), x, y + 0.05, 0.17);
  pen.line(box.look.ink, 0.014, [x, ceiling], [x, y]);
  pen.ball(light(box.look, color, 0.5), x, y + 0.06, 0.04, 0.055);
  pen.box(box.dark, x - 0.022, y - 0.02, 0.044, 0.04, 0.008, 0);
}

function cheese(pen: Pen, box: Colors, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    p.poly(light(box.look, box.gold, 0.35), [[-0.5, -0.36], [0.24, -0.62], [0.5, -0.36]]);
    p.poly(box.gold, [[-0.5, -0.36], [0.5, -0.36], [0.5, 0], [-0.5, 0]]);
    for (const [hx, hy, r] of [[-0.28, -0.14, 0.08], [0.02, -0.24, 0.06], [0.26, -0.12, 0.1], [-0.04, -0.06, 0.04]]) p.disc(deep(box.look, box.gold, 0.3), hx, hy, r, r * 0.85);
  });
}

/** Postage stamps with small pictures of things, never of people */
function stamp(pen: Pen, box: Colors, x: number, y: number, w: number, kind: number, tilt = 0) {
  const { look } = box;
  const h = w * 1.2;
  pen.at(x, y, 1, (p) => {
    const teeth: Dot[] = [];
    const [across, down] = [7, 8];
    const side = (from: Dot, to: Dot, n: number, ox: number, oy: number) => {
      for (let i = 0; i < n; i++) for (const [t, out] of [[0.12, 1], [0.6, 1], [0.7, 0], [1, 0]]) {
        const [px, py] = between(from, to, (i + t) / n);
        teeth.push([px - ox * (1 - out), py - oy * (1 - out)]);
      }
    };
    const d = w * 0.05;
    side([-w / 2, -h / 2], [w / 2, -h / 2], across, 0, -d);
    side([w / 2, -h / 2], [w / 2, h / 2], down, d, 0);
    side([w / 2, h / 2], [-w / 2, h / 2], across, 0, d);
    side([-w / 2, h / 2], [-w / 2, -h / 2], down, -d, 0);
    p.poly(box.cream, teeth, 0.014);
    const sky = nth([light(look, box.blue, 0.5), light(look, box.pink, 0.45), light(look, box.green, 0.5), light(look, box.gold, 0.3), box.plum], kind);
    p.at(0, 0, w * 0.76, (q) => q.clip((c) => c.rect(-0.5, -0.62, 1, 1.24), () => {
      q.flat(sky, -0.5, -0.62, 1, 1.24);
      const type = wrapIndex(kind, 6);
      if (type === 0) { // Boat
        q.flat(box.blue, -0.5, 0.2, 1, 0.42);
        q.facet(box.red, [-0.34, 0.12], [0.34, 0.12], [0.2, 0.32], [-0.2, 0.32]);
        q.facet(look.pale, [-0.02, -0.44], [-0.02, 0.06], [-0.32, 0.06]);
        q.facet(box.gold, [0.04, -0.36], [0.04, 0.06], [0.28, 0.06]);
      } else if (type === 1) { // Flower
        q.line(box.green, 0.08, [0, 0.55], [0, 0]);
        for (let i = 0; i < 6; i++) q.disc(box.red, ...polar(0.2, i * (TAU / 6), 0, -0.14), 0.13);
        q.disc(box.gold, 0, -0.14, 0.12);
      } else if (type === 2) { // Mountains
        q.disc(box.gold, 0.24, -0.34, 0.13);
        q.facet(box.plum, [-0.5, 0.62], [-0.5, 0.2], [-0.16, -0.3], [0.3, 0.62]);
        q.facet(box.green, [-0.1, 0.62], [0.3, 0.02], [0.5, 0.3], [0.5, 0.62]);
      } else if (type === 3) { // Butterfly
        for (const s of [-1, 1]) {
          q.disc(box.blue, s * 0.2, -0.14, 0.2, 0.24, s * 0.5);
          q.disc(box.red, s * 0.17, 0.2, 0.15, 0.17);
        }
        q.line(box.dark, 0.08, [0, -0.26], [0, 0.32]);
      } else if (type === 4) { // Moon over a hill
        q.disc(box.cream, 0.1, -0.2, 0.2);
        q.disc(sky, 0.2, -0.26, 0.17);
        q.disc(box.green, 0, 0.8, 0.62, 0.5);
        q.facet(box.gold, [-0.3, -0.4], [-0.26, -0.3], [-0.34, -0.3]);
      } else { // Fish
        q.disc(box.red, -0.05, 0, 0.27, 0.17);
        q.facet(box.red, [0.14, 0], [0.4, -0.2], [0.4, 0.2]);
        q.disc(look.pale, -0.2, -0.04, 0.04);
        for (const y2 of [-0.42, 0.42]) q.line(box.blue, 0.05, [-0.4, y2], [0.4, y2]);
      }
    }));
  }, tilt);
}

function gear(pen: Pen, box: Colors, x: number, y: number, r: number, teeth: number, color: string, turn = 0) {
  pen.form(color, (c) => {
    for (let i = 0; i < teeth; i++) for (const [t, out] of [[0, 1], [0.34, 1], [0.5, 0.82], [0.84, 0.82]]) c.lineTo(...polar(r * out, ((i + t) / teeth) * TAU + turn, x, y));
    c.closePath();
  }, 0.018);
  pen.arc(deep(box.look, color, 0.3), r * 0.09, x, y, r * 0.55, 0, TAU);
  for (let i = 0; i < 5; i++) pen.line(deep(box.look, color, 0.3), r * 0.1, polar(r * 0.14, (i / 5) * TAU + turn, x, y), polar(r * 0.52, (i / 5) * TAU + turn, x, y));
  pen.ball(box.gold, x, y, r * 0.16, undefined, 0, 0.012);
}

// ── Rooms. The floor is y = 0, the middle x = 0, the ceiling at -h. ─────────

interface Den {
  box: Colors;
  h: number;
  own: readonly number[];
  wall: string;
  /** Number 0 is always at home, the others only when there are many mice */
  mouse: (pen: Pen, x: number, y: number, k: number, pose?: MousePose, size?: number, mirror?: boolean) => void;
}

interface Room {
  wide: number;
  high: number;
  /** Shape of the ceiling: 0 flat, 1 round, 2 cut corners */
  shape: number;
  /** Dark rooms have a deeper wall */
  dim?: boolean;
  /** A way down in the floor, at this place */
  lift?: number;
  draw: (pen: Pen, den: Den, wide: number) => void;
}

const M = 0.46;

/** Fills an opening with the room of the people outside, where everything is giant */
function bigRoom(pen: Pen, { box }: Den, area: Trace, x: number, w: number) {
  const { look, blue, cream, red, wood, gold } = box;
  pen.form(light(look, blue, 0.5), area, 0.03);
  pen.clip(area, () => {
    pen.flat(cream, x - w, -0.26, w * 2, 0.07);
    pen.flat(lerpColor(wood, box.cork, 0.5), x - w, -0.2, w * 2, 0.4);
    for (const k of [-0.13, -0.05]) pen.line(wood, 0.012, [x - w, k], [x + w, k]);
    // Legs of an armchair and a giant slipper
    pen.form(red, (c) => c.roundRect(x - 0.12, -1.0, w, 0.72, 0.12), 0.024);
    pen.line(deep(look, red, 0.3), 0.02, [x + 0.12, -0.92], [x + 0.12, -0.34]);
    for (const leg of [0.02, 0.42]) pen.poly(wood, [[x + leg - 0.05, -0.3], [x + leg + 0.05, -0.3], [x + leg + 0.03, -0.1], [x + leg - 0.03, -0.1]], 0.02);
    pen.box(box.metal, x - w * 0.36, -1.3, 0.05, 1.18, 0, 0.018);
    pen.poly(gold, [[x - w * 0.36 - 0.14, -0.62], [x - w * 0.36 - 0.05, -0.9], [x - w * 0.36 + 0.1, -0.9], [x - w * 0.36 + 0.2, -0.62]], 0.02);
  });
  pen.stroke(deep(look, box.cork, 0.5), 0.03, area);
}

const ROOMS: readonly Room[] = [
  { // The library of stamps
    wide: 1.75, high: 0.98, shape: 0,
    draw: (pen, den, w) => {
      const { box, own } = den;
      for (const [y, n, off] of [[-0.6, 5, 0], [-0.27, 3, 1]]) {
        for (let i = 0; i < n; i++) stamp(pen, box, -w / 2 + 0.2 + i * 0.25, y - 0.13, 0.19, i + off * 2 + Math.floor(own[1] * 6), i % 3 === 2 ? 0.12 : 0);
        pen.box(box.cork, -w / 2 + 0.05, y, n * 0.25 + 0.06, 0.04, 0.01);
      }
      for (const s of [-1, 1]) match(pen, box, [0.42 + s * 0.06, 0], [0.24 + s * 0.06, -0.72]);
      for (let i = 1; i < 6; i++) pen.line(box.wood, 0.02, [0.36 - i * 0.026, -i * 0.115], [0.48 - i * 0.026, -i * 0.115]);
      den.mouse(pen, 0.34, -0.34, 1, { hands: [[-0.1, -0.68], [0.06, -0.62]], cover: 'cap', tail: [[-0.1, -0.12], [-0.2, 0.06], [-0.1, 0.18], [0, 0.12]] }, M * 0.9, true);
      pen.box(box.cork, 0.58, -0.17, 0.2, 0.17, 0.02);
      den.mouse(pen, 0.68, -0.08, 0, { hands: [[-0.02, -0.26], [0.22, -0.24]], feet: [[0.14, 0.1], [0.2, 0.12]], glasses: true, nod: 0.2, dress: true, held: (p) => stamp(p, box, -0.02, -0.1, 0.3, 3, -0.2) }, M, true);
    },
  },
  { // The cinema at the keyhole
    wide: 1.85, high: 0.98, shape: 1, dim: true,
    draw: (pen, den) => {
      const { box } = den;
      const hole = (grow: number) => (c: Ctx) => {
        c.moveTo(0.6 + 0.07 + grow, -0.44);
        c.arc(0.6, -0.58, 0.17 + grow, 0.98, Math.PI - 0.98, true);
        c.lineTo(0.6 - 0.15 - grow, -0.1 + grow);
        c.lineTo(0.6 + 0.15 + grow, -0.1 + grow);
        c.closePath();
      };
      pen.facet(withAlpha(box.gold, 0.34), [0.55, -0.72], [0.55, -0.12], [-0.86, -0.02], [-0.86, -0.72]);
      pen.box(box.gold, 0.35, -0.86, 0.5, 0.86, 0.16);
      for (const y of [-0.8, -0.05]) pen.disc(deep(box.look, box.gold, 0.45), 0.6, y, 0.022);
      pen.clip(hole(0), () => {
        pen.flat(light(box.look, box.gold, 0.7), 0.3, -0.9, 0.6, 0.9);
        pen.flat(box.cork, 0.3, -0.22, 0.6, 0.3);
        pen.box(box.green, 0.5, -0.5, 0.4, 0.34, 0.06, 0.02);
        pen.poly(box.red, [[0.44, -0.62], [0.52, -0.74], [0.6, -0.74], [0.68, -0.62]], 0.016);
      });
      pen.stroke(box.look.ink, 0.032, hole(0.01));
      const seats: [number, number, MousePose][] = [
        [-0.62, -0.18, { hands: [[0.12, -0.3], [0.18, -0.36]], cover: 'bow', dress: true, held: (p) => { p.poly(box.red, [[-0.07, -0.08], [0.09, -0.08], [0.06, 0.1], [-0.04, 0.1]]); for (const x of [-0.04, 0.02, 0.07]) p.ball(box.cream, x, -0.1, 0.045); } }],
        [-0.24, -0.1, { hands: [[0.16, -0.62], [0.12, -0.58]], eye: 'wide' }],
        [0.12, -0.03, { hands: [[0.16, -0.24], [0.2, -0.22]], cover: 'cap' }],
      ];
      seats.forEach(([x, y, pose], i) => {
        spool(pen, box, x, 0, 0.24, 0.1 - y, nth(box.cloths, i + 1));
        den.mouse(pen, x, y - 0.06, i, { ...pose, feet: [[0.14, 0.08], [0.18, 0.1]] }, M * 0.94);
      });
    },
  },
  { // The lift
    wide: 1.05, high: 1.0, shape: 0, lift: 0.22,
    draw: (pen, den) => {
      const { box, h } = den;
      pen.line(box.wood, 0.05, [-0.02, -h + 0.22], [0.46, -h + 0.22]);
      pen.line(box.look.ink, 0.02, [0.22, -h + 0.2], [0.22, 0.1]);
      pen.at(0.22, -h + 0.22, 1, (p) => spool(p, box, 0, 0.16, 0.3, 0.32, box.red), Math.PI / 2);
      pen.box(box.dark, 0.0, -0.03, 0.44, 0.06, 0.01, 0.014);
      match(pen, box, [0, -h + 0.22], [-0.12, -h + 0.4], 0.02);
      den.mouse(pen, -0.26, 0, 0, { hands: [[0.24, -0.78], [0.3, -0.72]], cover: 'cap' }, M * 1.02);
      pen.box(box.cork, -0.46, -0.08, 0.1, 0.08, 0.01);
    },
  },
  { // The cheese vault and its alarm
    wide: 1.8, high: 1.0, shape: 2, dim: true,
    draw: (pen, den, w) => {
      const { box, h } = den;
      pen.at(-w / 2 + 0.36, -0.42, 1, (p) => {
        p.ball(deep(box.look, box.metal, 0.25), 0, 0, 0.36);
        p.ball(box.metal, 0.03, 0, 0.31);
        for (let i = 0; i < 8; i++) p.disc(deep(box.look, box.metal, 0.45), ...polar(0.26, (i / 8) * TAU, 0.03), 0.024);
        for (let i = 0; i < 4; i++) p.line(box.look.ink, 0.03, polar(0.14, (i / 4) * Math.PI + 0.4, 0.03), polar(-0.14, (i / 4) * Math.PI + 0.4, 0.03));
        p.ball(box.gold, 0.03, 0, 0.05);
      });
      pen.box(box.plum, 0.02, -0.2, 0.52, 0.2, 0.02);
      pen.box(box.cream, -0.02, -0.24, 0.6, 0.05, 0.02);
      cheese(pen, box, 0.28, -0.24, 0.42);
      // Threads with bells, tied across
      for (const [a, b, at] of [[[-0.14, -0.1], [0.84, -0.34], 0.9], [[-0.14, -0.36], [0.84, -0.12], 0.82], [[-0.16, -0.58], [0.84, -0.54], 0.12]] as const) {
        pen.line(box.red, 0.014, a, b);
        const [x, y] = between(a, b, at);
        pen.form(box.gold, (c) => {
          c.moveTo(x - 0.045, y + 0.08);
          c.quadraticCurveTo(x - 0.03, y, x, y);
          c.quadraticCurveTo(x + 0.03, y, x + 0.045, y + 0.08);
          c.closePath();
        }, 0.014);
      }
      // One comes from above, head first
      pen.line(box.cream, 0.016, [0.3, -h], [0.3, -h + 0.07]);
      pen.at(0.3, -h + 0.03, 1, (p) => den.mouse(p, 0, 0, 1, { hands: [[-0.1, -0.7], [0.12, -0.72]], feet: [[-0.05, 0], [0.05, 0]], eye: 'mask', tail: [[-0.1, -0.12], [-0.22, -0.02], [-0.06, 0.02], [0.02, 0.1]] }, M * 0.84), Math.PI);
      pen.box(box.cork, -0.36, -0.13, 0.16, 0.13, 0.02);
      den.mouse(pen, -0.28, -0.07, 0, { hands: [[0.16, -0.16], [0.1, -0.12]], feet: [[0.12, 0.09], [0.18, 0.1]], cover: 'thimble', eye: 'shut', nod: 0.3 }, M * 0.96);
    },
  },
  { // School
    wide: 1.8, high: 0.96, shape: 0,
    draw: (pen, den, w) => {
      const { box } = den;
      pen.box(box.wood, 0.02, -0.82, 0.66, 0.5, 0.02);
      const board = distinct(den.wall, [deep(box.look, box.green, 0.5), box.dark], 90);
      pen.box(board, 0.06, -0.78, 0.58, 0.42, 0.01, 0);
      const chalk = distinct(board, [box.cream, box.dark], 120);
      pen.at(0.33, -0.55, 0.15, (p) => {
        p.stroke(chalk, 0.13, (c) => {
          c.moveTo(-0.95, 0.1);
          c.lineTo(-0.9, -1.05);
          c.lineTo(-0.4, -0.7);
          c.lineTo(0.4, -0.7);
          c.lineTo(0.9, -1.05);
          c.lineTo(0.95, 0.1);
          c.bezierCurveTo(0.9, 1.1, -0.9, 1.1, -0.95, 0.1);
        });
        for (const s of [-1, 1]) {
          p.disc(chalk, s * 0.4, -0.1, 0.1, 0.16);
          for (const a of [-0.1, 0.14]) p.line(chalk, 0.07, [s * 0.6, 0.35 + a * 0.4], [s * 1.5, 0.25 + a * 1.6]);
        }
        p.line(chalk, 0.1, [-0.24, 0.42], [0, 0.56], [0.24, 0.42]);
      });
      den.mouse(pen, w / 2 - 0.2, 0, 0, { hands: [[0.3, -0.62], [0.24, -0.6]], glasses: true, dress: true, held: (p) => match(p, box, [-0.06, 0.02], [0.4, -0.16], 0.02) }, M * 1.08, true);
      [-0.68, -0.33, 0.02].forEach((x, i) => {
        den.mouse(pen, x - 0.05, -0.02, i + 1, { hands: i === 1 ? [[0.12, -0.78], [0.2, -0.22]] : [[0.18, -0.24], [0.2, -0.22]], nod: i === 0 ? 0.5 : -0.1, eye: i === 0 ? 'shut' : 'open', cover: i === 2 ? 'bow' : 'none' }, M * 0.74);
        pen.box(nth(box.cloths, i + 2), x + 0.0, -0.13, 0.18, 0.13, 0.012);
        pen.box(box.cream, x - 0.01, -0.15, 0.2, 0.035, 0.01);
      });
    },
  },
  { // The cat outside listens
    wide: 1.7, high: 0.98, shape: 0,
    draw: (pen, den, w) => {
      const { box } = den;
      const { look } = box;
      const hole = (c: Ctx) => {
        c.moveTo(-0.46, 0);
        c.lineTo(-0.46, -0.42);
        c.bezierCurveTo(-0.46, -0.98, 0.46, -0.98, 0.46, -0.42);
        c.lineTo(0.46, 0);
        c.closePath();
      };
      const coat = lerpColor(near(look, 42, 0.7), near(look, 10, 0.6), look.single ? 0 : 0.36);
      pen.form(light(look, box.blue, 0.4), hole, 0.03);
      pen.clip(hole, () => {
        pen.blob(coat, [[-0.6, 0.2], [-0.42, -0.42], [-0.3, -0.62], [0.24, -0.62], [0.48, -0.3], [0.6, 0.2]]);
        for (const s of [-1, 1]) {
          pen.poly(coat, [[s * 0.34, -0.42], [s * 0.3, -0.82], [s * 0.08, -0.6]]);
          pen.facet(box.pink, [s * 0.28, -0.52], [s * 0.27, -0.72], [s * 0.15, -0.6]);
        }
        pen.disc(coat, 0, -0.42, 0.33, 0.22);
        for (const x of [-0.07, 0, 0.07]) pen.line(deep(look, coat, 0.45), 0.034, [x, -0.6], [x * 0.7, -0.48]);
        pen.disc(light(look, coat, 0.7), 0, -0.16, 0.2, 0.13);
        for (const s of [-1, 1]) {
          pen.ball(light(look, box.green, 0.4), s * 0.17, -0.34, 0.09, 0.08, 0, 0.018);
          pen.disc(look.ink, s * 0.17 + 0.03, -0.34, 0.028, 0.068);
        }
        pen.poly(box.pink, [[-0.045, -0.24], [0.045, -0.24], [0, -0.19]], 0.014);
        pen.arc(look.ink, 0.018, -0.05, -0.19, 0.05, 0.2, 2.2);
        pen.arc(look.ink, 0.018, 0.05, -0.19, 0.05, 0.9, 2.9);
      });
      pen.stroke(deep(look, box.cork, 0.55), 0.034, hole);
      // Whiskers and one paw come in
      for (const s of [-1, 1]) for (const k of [-0.05, 0.04]) pen.line(distinct(coat, [look.pale, look.ink], 90), 0.014, [s * 0.16, -0.16], [s * 0.56, -0.18 + k * 2]);
      pen.limb(coat, [[0.12, 0.02], [0.16, -0.05]], [0.09, 0.09]);
      for (const x of [0.11, 0.18]) pen.line(deep(look, coat, 0.5), 0.014, [x, -0.09], [x, -0.03]);
      den.mouse(pen, -w / 2 + 0.2, 0, 0, { hands: [[0.24, -0.5], [0.3, -0.56]], eye: 'wide', nod: 0.1 }, M);
      den.mouse(pen, w / 2 - 0.19, 0, 1, { hands: [[0.08, -0.3], [0.32, -0.52]], eye: 'wide', cover: 'bow', dress: true }, M * 0.94, true);
    },
  },
  { // Kitchen
    wide: 1.5, high: 0.94, shape: 2,
    draw: (pen, den, w) => {
      const { box, h } = den;
      pen.box(box.cork, -w / 2 + 0.06, -0.66, 0.52, 0.035, 0.01);
      for (const [x, color] of [[-0.6, box.red], [-0.44, box.green], [-0.28, box.gold]] as const) {
        pen.box(light(box.look, color, 0.25), x - 0.055, -0.8, 0.11, 0.14, 0.02);
        pen.box(box.cork, x - 0.04, -0.84, 0.08, 0.045, 0.01);
      }
      for (const [x, y] of [[0.3, 0.2], [0.42, 0.16]]) {
        pen.curve(box.green, 0.016, [[0.36, -h + 0.03], [x + 0.02, -h + 0.08], [x, -h + y]]);
        pen.ball(box.red, x, -h + y + 0.05, 0.06);
      }
      // A thimble over a candle
      for (const x of [0.12, 0.5]) pen.line(box.metal, 0.03, [x, 0], [x, -0.26]);
      pen.box(box.metal, 0.06, -0.29, 0.5, 0.045, 0.01);
      pen.box(box.cream, 0.26, -0.1, 0.1, 0.1, 0.01);
      pen.blob(box.gold, [[0.31, -0.24], [0.35, -0.15], [0.31, -0.11], [0.27, -0.15]], 0.014);
      pen.poly(deep(box.look, box.metal, 0.15), [[0.14, -0.52], [0.48, -0.52], [0.44, -0.29], [0.18, -0.29]]);
      for (let i = 0; i < 8; i++) pen.disc(deep(box.look, box.metal, 0.5), 0.21 + (i % 4) * 0.07, -0.44 + Math.floor(i / 4) * 0.07, 0.014);
      pen.ball(box.red, 0.31, -0.52, 0.18, 0.035);
      for (const [x, y] of [[0.24, -0.62], [0.34, -0.7]]) pen.curve(withAlpha(box.cream, 0.85), 0.026, [[x, y + 0.05], [x + 0.03, y], [x, y - 0.06], [x + 0.03, y - 0.12]]);
      den.mouse(pen, -0.12, 0, 0, { hands: [[0.32, -0.64], [0.36, -0.7]], cover: 'cook', held: (p) => p.limb(box.cork, [[-0.04, -0.12], [0.18, 0.16]], [0.018, 0.018]) }, M * 1.1);
      pen.at(-0.5, 0, 1, (p) => {
        p.box(box.cork, -0.18, -0.2, 0.36, 0.05, 0.01);
        for (const x of [-0.13, 0.13]) p.line(box.wood, 0.03, [x, 0], [x, -0.15]);
        p.blob(box.red, [[-0.1, -0.2], [-0.12, -0.3], [0, -0.34], [0.12, -0.3], [0.1, -0.2]]);
        p.facet(box.green, [-0.08, -0.32], [0, -0.38], [0.08, -0.32], [0, -0.29]);
      });
      den.mouse(pen, 0.66, 0, 2, { hands: [[0.16, -0.24], [0.2, -0.3]], dress: true, held: (p) => { p.ball(box.cream, 0.02, 0, 0.13, 0.03); } }, M * 0.76, true);
    },
  },
  { // Bunks made of matchboxes
    wide: 1.6, high: 1.0, shape: 1, dim: true,
    draw: (pen, den) => {
      const { box } = den;
      [0, 1, 2].forEach((i) => {
        const [x, y] = [i === 2 ? 0.34 : -0.36, i === 1 ? -0.4 : 0];
        const cover = nth(box.cloths, i * 2 + 1);
        pen.at(x, y, 1, (p) => {
          p.box(box.cork, -0.36, -0.2, 0.72, 0.2, 0.02);
          p.limb(box.cream, [[-0.31, -0.19], [-0.14, -0.19]], [0.05, 0.05]);
          p.at(0.02, -0.21, 1, (q) => den.mouse(q, 0, 0, i, { eye: 'shut', cover: i === 1 ? 'none' : 'night', tail: [[-0.1, -0.1], [0, -0.1]] }, M * 0.8), -Math.PI / 2);
                    p.form(cover, (c) => {
            c.moveTo(-0.1, -0.16);
            c.quadraticCurveTo(-0.04, -0.4, 0.1, -0.36);
            c.quadraticCurveTo(0.26, -0.3, 0.33, -0.16);
            c.closePath();
          });
          for (let k = 0; k < 4; k++) p.disc(distinct(cover, [box.cream, box.gold], 80), 0.02 + k * 0.07, -0.27 + (k % 2) * 0.05, 0.02);
          p.box(nth(box.cloths, i + 3), -0.38, -0.17, 0.76, 0.17, 0.015);
          p.flat(lerpColor(box.wood, box.dark, 0.4), -0.34, -0.055, 0.68, 0.035);
          p.ball(box.gold, 0, -0.1, 0.028);
        });
      });
      for (const x of [-0.72, 0.0]) pen.line(box.wood, 0.04, [x, 0], [x, -0.42]);
      den.mouse(pen, 0.62, -0.2, 1, { hands: [[0.12, -0.3], [0.26, -0.4]], cover: 'night', dress: true, held: (p) => {
        p.disc(withAlpha(box.gold, 0.35), 0.03, -0.2, 0.2);
        p.box(box.cream, 0, -0.12, 0.06, 0.14, 0.01);
        p.blob(box.gold, [[0.03, -0.26], [0.065, -0.16], [0.03, -0.12], [-0.005, -0.16]], 0.014);
      } }, M * 0.8, true);
      pen.disc(box.cream, 0.34, -0.72, 0.08);
      pen.disc(den.wall, 0.38, -0.74, 0.07);
    },
  },
  { // Bath in a teacup
    wide: 1.35, high: 0.98, shape: 1,
    draw: (pen, den, w) => {
      const { box, h } = den;
      pen.line(deep(box.look, box.copper, 0.5), 0.1, [w / 2 + 0.05, -h * 0.72], [0.16, -h * 0.72], [0.16, -h * 0.6]);
      pen.line(box.copper, 0.066, [w / 2 + 0.05, -h * 0.72], [0.16, -h * 0.72], [0.16, -h * 0.6]);
      pen.ball(box.red, 0.34, -h * 0.79, 0.07, 0.03);
      for (const y of [-0.52, -0.42]) pen.blob(light(box.look, box.blue, 0.35), [[0.16, y - 0.045], [0.185, y], [0.16, y + 0.02], [0.135, y]], 0.012);
      den.mouse(pen, 0.0, -0.18, 0, { hands: [[0.24, -0.62], [-0.2, -0.76]], eye: 'shut', nod: -0.12, held: (p) => { p.limb(box.wood, [[0, 0.04], [0, -0.2]], [0.02, 0.02]); p.box(box.cream, -0.06, -0.3, 0.12, 0.08, 0.02); } }, M * 1.06);
      pen.arc(deep(box.look, box.cream, 0.6), 0.09, 0.4, -0.22, 0.1, -1.5, 1.6);
      pen.arc(box.cream, 0.056, 0.4, -0.22, 0.1, -1.5, 1.6);
      const cup = (c: Ctx) => {
        c.moveTo(-0.42, -0.38);
        c.bezierCurveTo(-0.38, -0.06, -0.22, -0.05, -0.16, -0.03);
        c.lineTo(0.16, -0.03);
        c.bezierCurveTo(0.22, -0.05, 0.38, -0.06, 0.42, -0.38);
        c.closePath();
      };
      pen.form(box.cream, cup);
      pen.clip(cup, () => {
        for (let i = 0; i < 7; i++) {
          pen.disc(box.blue, -0.36 + i * 0.12, -0.22, 0.034);
          pen.disc(box.red, -0.3 + i * 0.12, -0.14, 0.02);
        }
      });
      for (const [x, y, r] of [[-0.36, -0.4, 0.07], [-0.22, -0.43, 0.09], [-0.05, -0.41, 0.08], [0.12, -0.43, 0.09], [0.28, -0.41, 0.08], [0.38, -0.39, 0.05]]) pen.ball(box.look.pale, x, y, r, undefined, 0, 0.016);
      pen.ball(box.cream, 0, -0.015, 0.36, 0.03);
      for (const [x, y, r] of [[-0.44, -0.62, 0.04], [-0.3, -0.76, 0.055], [-0.5, -0.8, 0.03]]) pen.arc(box.blue, 0.014, x, y, r, 0, TAU);
      den.mouse(pen, -w / 2 + 0.15, 0, 1, { hands: [[0.16, -0.3], [0.2, -0.34]], held: (p) => { p.box(box.red, -0.02, -0.02, 0.16, 0.24, 0.02); p.line(box.cream, 0.03, [0, 0.14], [0.12, 0.14]); } }, M * 0.76);
    },
  },
  { // The tailor
    wide: 1.55, high: 0.95, shape: 0,
    draw: (pen, den, w) => {
      const { box } = den;
      // Clothes on a safety pin
      pen.line(box.look.ink, 0.045, [-w / 2 + 0.1, -0.74], [-0.02, -0.74]);
      pen.line(box.metal, 0.026, [-w / 2 + 0.1, -0.74], [-0.02, -0.74]);
      pen.ball(box.metal, -0.02, -0.74, 0.055);
      [0, 1, 2].forEach((i) => pen.at(-0.55 + i * 0.2, -0.72, 0.2, (p) => {
        const color = nth(box.cloths, i * 2);
        p.poly(color, i % 2 ? [[-0.2, 0], [0.2, 0], [0.5, 0.3], [0.32, 0.46], [0.24, 0.36], [0.24, 1], [-0.24, 1], [-0.24, 0.36], [-0.32, 0.46], [-0.5, 0.3]] : [[-0.2, 0], [0.2, 0], [0.18, 0.4], [0.5, 1.2], [-0.5, 1.2], [-0.18, 0.4]], 0.08);
        for (const y of [0.5, 0.8]) p.line(distinct(color, [box.cream, box.dark], 90), 0.08, [-0.2, y], [0.2, y]);
      }));
      spool(pen, box, -0.56, 0, 0.26, 0.3, box.blue);
      spool(pen, box, -0.3, 0, 0.2, 0.2, box.gold);
      const cloth: Dot[] = [[0.2, -0.24], [0.42, -0.3], [0.66, -0.24], [0.72, 0], [0.12, 0]];
      pen.box(box.cork, 0.2, -0.22, 0.46, 0.22, 0.02);
      pen.blob(box.pink, cloth);
      for (const [x, y] of [[0.26, -0.14], [0.42, -0.2], [0.58, -0.14], [0.34, -0.06], [0.52, -0.05]]) pen.disc(box.cream, x, y, 0.026);
      den.mouse(pen, 0.02, 0, 0, { hands: [[0.34, -0.5], [0.42, -0.66]], glasses: true, held: (p) => {
        p.curve(box.red, 0.018, [[0.02, -0.34], [0.3, -0.36], [0.36, -0.1], [0.5, 0.3]]);
        p.limb(box.metal, [[0.02, -0.38], [0.02, 0], [0.02, 0.44]], [0.024, 0.02, 0.004], 0.018);
        p.line(box.look.ink, 0.014, [0.02, -0.36], [0.02, -0.28]);
      } }, M * 1.04);
      button(pen, box, w / 2 - 0.2, -0.62, 0.15, box.red);
      den.mouse(pen, w / 2 - 0.16, 0, 1, { hands: [[-0.16, -0.6], [0.22, -0.6]], dress: true, cover: 'bow' }, M * 0.84, true);
    },
  },
  { // Dance music
    wide: 1.7, high: 0.98, shape: 1,
    draw: (pen, den) => {
      const { box, h } = den;
      const flags = [box.red, box.gold, box.blue, box.green, box.pink, box.cream];
      for (let i = 0; i < 9; i++) {
        const x = -0.6 + i * 0.15;
        const y = -h + 0.24 - ((x / 0.62) ** 2) * 0.06;
        pen.poly(nth(flags, i), [[x - 0.05, y], [x + 0.05, y], [x, y + 0.11]], 0.012);
      }
      pen.box(box.cork, 0.14, -0.1, 0.64, 0.1, 0.01);
      // Bass from a walnut shell
      pen.at(0.32, -0.1, 1, (p) => {
        p.limb(box.wood, [[0, -0.2], [0, -0.62]], [0.024, 0.018]);
        p.blob(box.copper, [[0, -0.38], [0.11, -0.32], [0.08, -0.22], [0.14, -0.08], [0, -0.02], [-0.14, -0.08], [-0.08, -0.22], [-0.11, -0.32]]);
        p.line(box.cream, 0.012, [0, -0.08], [0, -0.6]);
        p.disc(box.dark, 0, -0.2, 0.02);
      }, 0.12);
      den.mouse(pen, 0.5, -0.1, 0, { hands: [[0.2, -0.76], [0.3, -0.36]], eye: 'shut', cover: 'cap' }, M, true);
      den.mouse(pen, 0.74, -0.1, 1, { hands: [[0.24, -0.52], [0.26, -0.5]], held: (p) => p.poly(box.gold, [[-0.02, -0.04], [0.16, -0.1], [0.26, -0.18], [0.24, 0.1], [0.14, 0.02], [-0.02, 0]]) }, M * 0.9, true);
      den.mouse(pen, -0.5, 0, 2, { hands: [[0.26, -0.62], [0.32, -0.52]], feet: [[-0.1, 0], [0.16, -0.08]], nod: -0.12 }, M);
      den.mouse(pen, -0.18, 0, 3, { hands: [[0.3, -0.6], [0.32, -0.46]], feet: [[-0.14, -0.06], [0.06, 0]], dress: true, cover: 'bow', eye: 'shut' }, M * 0.96, true);
    },
  },
  { // Fishing for crumbs in the big room
    wide: 1.85, high: 0.98, shape: 0,
    draw: (pen, den, w) => {
      const { box } = den;
      const hole = (c: Ctx) => {
        c.moveTo(-0.3, 0);
        c.lineTo(-0.3, -0.42);
        c.bezierCurveTo(-0.3, -1.04, 0.82, -1.04, 0.82, -0.42);
        c.lineTo(0.82, 0);
        c.closePath();
      };
      bigRoom(pen, den, hole, 0.34, 1.1);
      pen.line(box.look.ink, 0.014, [0.24, -0.66], [0.24, -0.16]);
      pen.ball(box.cork, 0.24, -0.08, 0.15, 0.09);
      for (const [x, y] of [[0.18, -0.1], [0.27, -0.06], [0.3, -0.12]]) pen.disc(box.dark, x, y, 0.018);
      pen.box(box.cork, -0.56, -0.15, 0.2, 0.15, 0.02);
      den.mouse(pen, -0.46, -0.09, 0, { hands: [[0.24, -0.34], [0.3, -0.38]], feet: [[0.14, 0.1], [0.2, 0.12]], cover: 'straw', held: (p) => p.limb(box.wood, [[-0.16, 0.08], [0.5, -0.32], [1.2, -0.72]], [0.02, 0.016, 0.01]) }, M);
      den.mouse(pen, -w / 2 + 0.18, 0, 1, { hands: [[0.18, -0.3], [0.2, -0.26]], held: (p) => { p.box(box.metal, -0.04, -0.02, 0.18, 0.18, 0.02); p.ball(box.cork, 0.05, -0.03, 0.06); } }, M * 0.84);
    },
  },
  { // The garden under a lamp
    wide: 1.45, high: 0.92, shape: 2,
    draw: (pen, den, w) => {
      const { box, h } = den;
      bulb(pen, box, 0.3, -h, 0.12);
      pen.box(box.cork, -w / 2 + 0.05, -0.16, w - 0.5, 0.16, 0.02);
      pen.blob(deep(box.look, box.wood, 0.3), [[-0.66, -0.14], [-0.5, -0.22], [-0.1, -0.2], [0.24, -0.22], [0.3, -0.14]]);
      for (const [x, s, color] of [[-0.54, 1, box.red], [-0.36, 0.7, box.gold], [0.18, 0.8, box.red]] as const) pen.at(x, -0.18, s, (p) => {
        p.limb(box.cream, [[0, 0], [0.01, -0.2]], [0.04, 0.03]);
        p.form(color, (c) => {
          c.moveTo(-0.16, -0.18);
          c.bezierCurveTo(-0.12, -0.42, 0.14, -0.42, 0.18, -0.18);
          c.closePath();
        });
        for (const [x2, y2] of [[-0.06, -0.26], [0.06, -0.3], [0.09, -0.22]]) p.disc(box.cream, x2, y2, 0.02);
      });
      for (const [x, tall] of [[-0.18, 0.4], [-0.02, 0.52]]) {
        pen.curve(box.green, 0.03, [[x, -0.18], [x - 0.02, -0.18 - tall * 0.5], [x + 0.02, -0.18 - tall]]);
        for (const [s, t] of [[-1, 0.4], [1, 0.65], [-1, 0.9]]) pen.ball(box.green, x + s * 0.07, -0.18 - tall * t, 0.07, 0.035, -s * 0.5, 0.016);
      }
      den.mouse(pen, w / 2 - 0.22, 0, 0, { hands: [[0.3, -0.72], [0.36, -0.62]], cover: 'straw', held: (p) => {
        p.limb(light(box.look, box.blue, 0.4), [[-0.1, -0.08], [0.2, 0.0], [0.32, 0.05]], [0.05, 0.04, 0.014]);
        p.ball(box.red, -0.14, -0.1, 0.08, 0.06);
        p.disc(box.blue, 0.4, 0.14, 0.022, 0.034);
      } }, M, true);
    },
  },
  { // Behind the wall clock
    wide: 1.5, high: 1.0, shape: 0, dim: true,
    draw: (pen, den) => {
      const { box, h } = den;
      gear(pen, box, 0.3, -0.62, 0.3, 14, box.gold, 0.1);
      gear(pen, box, -0.1, -0.76, 0.18, 10, box.copper, 0.3);
      gear(pen, box, 0.62, -0.26, 0.17, 10, box.metal, 0.1);
      pen.line(box.wood, 0.034, [-0.5, -h], [-0.42, -0.3]);
      pen.ball(box.gold, -0.42, -0.26, 0.12);
      pen.disc(light(box.look, box.gold, 0.5), -0.45, -0.29, 0.04);
      den.mouse(pen, 0.08, 0, 0, { hands: [[0.3, -0.7], [0.36, -0.62]], cover: 'cap', held: (p) => { p.poly(box.red, [[-0.12, -0.1], [0.06, -0.1], [0.06, 0.08], [-0.12, 0.08]]); p.limb(box.red, [[0.04, -0.04], [0.24, -0.16]], [0.02, 0.01]); } }, M);
      den.mouse(pen, -0.42, -0.3, 1, { hands: [[-0.06, -0.62], [0.12, -0.56]], feet: [[-0.1, -0.02], [0.08, 0]], eye: 'shut' }, M * 0.76);
    },
  },
  { // Morning exercise
    wide: 1.3, high: 0.96, shape: 2,
    draw: (pen, den) => {
      const { box } = den;
      match(pen, box, [-0.46, -0.56], [0.3, -0.56], 0.022);
      for (const x of [-0.42, 0.22]) pen.ball(box.red, x, -0.56, 0.13);
      for (const x of [-0.42, 0.22]) {
        pen.curve(box.green, 0.018, [[x, -0.68], [x + 0.03, -0.75], [x + 0.09, -0.78]]);
        pen.disc(box.cream, x - 0.04, -0.61, 0.026, 0.035);
      }
      den.mouse(pen, -0.1, 0, 0, { hands: [[0.3, -1.12], [-0.24, -1.12]], feet: [[-0.14, 0], [0.12, 0]], eye: 'shut' }, M * 1.08);
      den.mouse(pen, 0.48, 0, 1, { hands: [[0.16, -0.4], [0.22, -0.46]], cover: 'cap', held: (p) => { p.ball(box.metal, 0.04, -0.04, 0.06); p.line(box.dark, 0.014, [0.04, -0.04], [0.06, -0.08]); } }, M * 0.92, true);
    },
  },
  { // Museum of the big ones
    wide: 1.65, high: 0.98, shape: 0,
    draw: (pen, den) => {
      const { box } = den;
      pen.at(-0.52, -0.1, 1, (p) => { // A key
        p.arc(deep(box.look, box.gold, 0.6), 0.1, 0, -0.62, 0.11, 0, TAU);
        p.arc(box.gold, 0.064, 0, -0.62, 0.11, 0, TAU);
        p.limb(box.gold, [[0, -0.5], [0, 0.02]], [0.032, 0.032]);
        for (const y of [-0.12, -0.02]) p.box(box.gold, 0.02, y - 0.03, 0.13, 0.06, 0.01);
      }, 0.12);
      pen.box(box.plum, -0.74, -0.1, 0.44, 0.1, 0.01);
      pen.box(box.plum, 0.42, -0.24, 0.34, 0.24, 0.01);
      pen.ball(box.blue, 0.59, -0.27, 0.16, 0.045);
      button(pen, box, 0.59, -0.42, 0.13, box.pink);
      const glass = (c: Ctx) => {
        c.moveTo(0.42, -0.25);
        c.lineTo(0.42, -0.5);
        c.bezierCurveTo(0.42, -0.76, 0.76, -0.76, 0.76, -0.5);
        c.lineTo(0.76, -0.25);
        c.closePath();
      };
      pen.form(withAlpha(box.cream, 0.3), glass, 0.018);
      pen.line(box.look.pale, 0.02, [0.48, -0.5], [0.52, -0.6]);
      for (const x of [-0.24, 0.32]) pen.line(box.gold, 0.03, [x, 0], [x, -0.2]);
      pen.curve(box.red, 0.03, [[-0.24, -0.2], [0.04, -0.1], [0.32, -0.2]]);
      den.mouse(pen, -0.1, 0, 0, { hands: [[0.36, -0.62], [0.06, -0.24]], dress: true, glasses: true, cover: 'bow' }, M);
      den.mouse(pen, 0.2, 0, 1, { hands: [[0.12, -0.24], [0.14, -0.2]], eye: 'wide', nod: -0.14 }, M * 0.7);
    },
  },
];

/** A nook with stores, for a wall with fewer rooms */
const STORE: Room = {
  wide: 1.1, high: 0.72, shape: 1,
  draw: (pen, { box, own }, w) => {
    const heap = [[-0.3, -0.1], [-0.08, -0.1], [0.14, -0.1], [-0.19, -0.26], [0.03, -0.26]];
    const kind = Math.floor(own[2] * 4);
    if (kind === 0) for (const [x, y] of heap) { // Acorns
      pen.ball(box.cork, x, y, 0.1, 0.11);
      pen.form(box.wood, (c) => {
        c.moveTo(x - 0.12, y - 0.03);
        c.bezierCurveTo(x - 0.1, y - 0.17, x + 0.1, y - 0.17, x + 0.12, y - 0.03);
        c.closePath();
      });
    } else if (kind === 1) { // Buttons
      heap.forEach(([x, y], i) => button(pen, box, x, y, 0.1, nth(box.cloths, i + Math.floor(own[1] * 6))));
      button(pen, box, 0.38, -0.16, 0.16, nth(box.cloths, Math.floor(own[3] * 6)));
    } else if (kind === 2) { // Spools
      for (const [i, x] of [-0.42, -0.14, 0.14, 0.42].entries()) spool(pen, box, x, 0, 0.23, i % 2 ? 0.2 : 0.3, nth(box.cloths, i + Math.floor(own[1] * 6)));
      spool(pen, box, 0.14, -0.3, 0.2, 0.2, box.cream);
    } else { // Cheese for bad times
      cheese(pen, box, -w / 5, 0, 0.5);
      cheese(pen, box, w / 5, 0, 0.42);
      cheese(pen, box, -w / 5 + 0.03, -0.3, 0.34);
    }
  },
};

// ── In the passages ─────────

type Walker = (pen: Pen, den: Den, size: number) => void;

const WALKERS: readonly Walker[] = [
  (pen, den, size) => den.mouse(pen, 0, 0, 0, { hands: [[0.26, -0.94], [-0.2, -0.94]], feet: [[-0.14, 0], [0.16, -0.02]], held: (p) => cheese(p, den.box, 0.22, -0.02, 0.52) }, size * 0.78),
  (pen, den, size) => [0, 1, 2].forEach((i) => den.mouse(pen, 0.2 - i * 0.19, 0, i, { hands: [[0.2, -0.24], [0.26, -0.2]], feet: [[-0.12, 0], [0.14, -0.02]], cover: i === 1 ? 'bow' : 'none', tail: TAILS[1] }, size * (i ? 0.52 : 0.62))),
  (pen, den, size) => {
    const { box } = den;
    pen.at(0.17, 0, 1, (p) => {
      p.box(box.red, -0.13, -0.24, 0.27, 0.15, 0.02);
      for (const [x, y] of [[-0.06, -0.27], [0.05, -0.28], [0.0, -0.33]]) p.ball(box.gold, x, y, 0.055);
      for (const x of [-0.07, 0.08]) button(p, box, x, -0.06, 0.06, box.blue);
    });
    den.mouse(pen, -0.14, 0, 0, { hands: [[0.34, -0.4], [0.38, -0.38]], feet: [[-0.16, 0], [0.12, -0.02]] }, size * 0.88);
  },
  (pen, den, size) => den.mouse(pen, 0, 0, 0, { hands: [[0.14, -0.3], [0.32, -0.42]], feet: [[-0.14, 0], [0.14, -0.02]], dress: true, held: (p) => {
    const { box } = den;
    p.disc(withAlpha(box.gold, 0.4), 0.04, 0.12, 0.2);
    p.line(box.dark, 0.02, [0, 0], [0.04, 0.04]);
    p.box(box.gold, -0.02, 0.04, 0.12, 0.16, 0.03);
  } }, size * 0.9),
  (pen, den, size) => {
    den.mouse(pen, -0.17, 0, 0, { hands: [[0.12, -0.3], [0.3, -0.66]], cover: 'cap' }, size * 0.86);
    den.mouse(pen, 0.17, 0, 1, { hands: [[0.12, -0.3], [0.28, -0.56]], cover: 'bow', dress: true }, size * 0.82, true);
  },
  (pen, den, size) => den.mouse(pen, 0, 0, 0, { hands: [[0.3, -0.5], [0.22, -0.44]], feet: [[-0.26, -0.08], [0.2, -0.1]], tail: TAILS[1], held: (p) => {
    p.box(den.box.cream, -0.02, -0.12, 0.26, 0.18, 0.01);
    p.line(den.box.look.ink, 0.014, [-0.02, -0.12], [0.11, -0.02], [0.24, -0.12]);
    p.disc(den.box.red, 0.11, -0.02, 0.03);
  } }, size * 0.88),
];

const DOWN = 1.42;

/** One stretch of the way: a room or the passage behind it */
interface Part {
  x0: number;
  x1: number;
  floor: number;
  /** Floor at the far end, for a passage */
  end: number;
  high: number;
  room?: Room;
  key: number;
}

function roomTrace(w: number, h: number, shape: number, grow = 0): Trace {
  const [x, top] = [w / 2 + grow, -h - grow];
  return (c) => {
    c.moveTo(-x, grow);
    if (shape === 1) {
      c.lineTo(-x, top + 0.4);
      c.bezierCurveTo(-x, top + 0.12, -x + 0.16, top, -x + 0.42, top);
      c.lineTo(x - 0.42, top);
      c.bezierCurveTo(x - 0.16, top, x, top + 0.12, x, top + 0.4);
    } else if (shape === 2) {
      c.lineTo(-x, top + 0.24);
      c.lineTo(-x + 0.26, top);
      c.lineTo(x - 0.26, top);
      c.lineTo(x, top + 0.24);
    } else c.roundRect(-x, top, x * 2, h + grow * 2, [0.07, 0.07, 0.01, 0.01]);
    if (shape) {
      c.lineTo(x, grow);
      c.closePath();
    }
  };
}

// scheme-mode: semantic
export const mouseWallPassages: PatternGenerator = {
  name: 'mouse-wall-passages',
  displayName: 'Mouse Wall Passages',
  description:
    'Behind the torn wallpaper the mice have built a town of passages: a library of stamps, a cinema at the keyhole, a thread spool lift, a cheese vault with bells and a school. Outside, the cat is listening.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const passageWidth = getParam(options, paramDefs, 'passageWidth');
    const roomShare = getParam(options, paramDefs, 'rooms');
    const mice = getParam(options, paramDefs, 'mice');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.222, 60);
    const scene = rolls(forkRand(rand), 10);
    const deck = forkRand(rand);
    const partAt = forkPlaces(rand);
    const tearAt = forkPlaces(rand);
    const flowerAt = forkPlaces(rand);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.024);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const at = (hue: number, level: number) => near(look, hue, level);

    const [red, gold, green, blue, pink, plum] = [at(6, 0.5), at(46, 0.76), at(140, 0.5), at(212, 0.46), at(345, 0.68), at(285, 0.4)];
    const box: Colors = {
      look, red, gold, green, blue, pink, plum,
      wood: at(24, 0.34),
      cork: lerpColor(lerpColor(at(36, 0.66), at(14, 0.5), 0.36), pale, 0.14),
      cream: lerpColor(pale, gold, 0.08),
      metal: lerpColor(ink, pale, 0.66),
      copper: at(20, 0.52),
      dark: lerpColor(ink, plum, 0.16),
      furs: [lerpColor(ink, pale, 0.56), lerpColor(nth(look.hairs, 3), pale, single ? 0.5 : 0.24), lerpColor(pale, ink, 0.1), lerpColor(ink, pale, 0.4), lerpColor(at(34, 0.7), pale, 0.4)],
      cloths: [red, gold, blue, green, pink, plum],
    };
    const paper = night ? toned(look, lerpColor(bg, blue, 0.5), 0.2) : lerpColor(lerpColor(bg, pale, 0.3), nth([green, blue, pink], scene[0] * 3), single ? 0.14 : 0.42);
    const bloom = night ? toned(look, nth([pink, gold, green], scene[0] * 3), 0.36) : lerpColor(nth([red, pink, plum], scene[0] * 3), paper, 0.42);
    const leaf = night ? toned(look, green, 0.3) : lerpColor(green, paper, 0.5);
    const brick = night ? toned(look, at(12, 0.4), 0.3) : at(12, 0.42);
    const mortar = night ? toned(look, lerpColor(bg, brick, 0.4), 0.14) : lerpColor(brick, pale, 0.5);
    const cavity = night ? toned(look, lerpColor(ink, at(20, 0.3), 0.6), 0.12) : lerpColor(ink, at(20, 0.3), 0.55);
    const walls = [gold, pink, green, blue, at(30, 0.7)].map((color) => lerpColor(pale, color, night ? 0.34 : 0.26));
    const dims = [plum, blue, at(20, 0.4)].map((color) => toned(look, color, night ? 0.42 : 0.36));

    // The front of the wall: big flowers on their stems
    pen.flat(paper, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [flowerX, flowerY] = [0.62, 0.54];
    for (let j = Math.floor(-halfY / flowerY) - 1; j * flowerY < halfY + 0.4; j++) for (let i = Math.floor(-halfX / flowerX) - 1; i * flowerX < halfX + 0.4; i++) {
      const [x, y] = [(i + wrapIndex(j, 2) * 0.5) * flowerX, j * flowerY];
      const turn = flowerAt(i, j)() * 0.5;
      pen.curve(leaf, 0.02, [[x, y + 0.34], [x + 0.05, y + 0.2], [x, y]]);
      for (const s of [-1, 1]) pen.disc(leaf, x + s * 0.09, y + 0.2, 0.09, 0.04, -s * 0.6);
      for (let k = 0; k < 6; k++) pen.disc(bloom, ...polar(0.09, (k / 6) * TAU + turn, x, y), 0.062);
      pen.disc(paper, x, y, 0.045);
    }

    // The way of the mice, row after row
    const shuffle = <T,>(list: readonly T[]) => list.map((item) => ({ item, order: deck() })).sort((a, b) => a.order - b.order).map(({ item }) => item);
    const programme = shuffle(ROOMS).map((room) => ({ room, gap: 0.5 + deck() * 0.36 }));
    const total = programme.reduce((sum, { room, gap }) => sum + room.wide + gap, 0);
    const walk = 0.5 * passageWidth;
    const drop = (scene[1] - 0.5) * DOWN;
    const firstRow = Math.floor((-halfY - drop) / DOWN) - 1;
    const rows: { row: number; y: number; parts: Part[] }[] = [];
    for (let row = firstRow; (row - 1) * DOWN + drop < halfY + 0.3; row++) {
      const y = row * DOWN + drop;
      const parts: Part[] = [];
      const start = -wrapIndex(row * 382 + Math.floor(scene[2] * 1000), 1000) / 1000 * total;
      const floorAt = (lap: number, i: number) => (partAt(row, lap, i, 1)() - 0.5) * 0.3;
      for (let lap = Math.floor((-halfX - 2 - start) / total); start + lap * total < halfX + 2; lap++) {
        let x = start + lap * total;
        programme.forEach(({ room, gap }, i) => {
          const key = lap * programme.length + i;
          const [floor, next] = [floorAt(lap, i), i + 1 < programme.length ? floorAt(lap, i + 1) : floorAt(lap + 1, 0)];
          const inside = partAt(row, lap, i, 2)() < roomShare * 1.06 ? room : STORE;
          const [x0, x1] = [x, x + room.wide];
          x = x1 + gap;
          if (x < -halfX - 0.4 || x0 > halfX + 0.4) return;
          parts.push({ x0, x1, floor, end: floor, high: inside.high, room: inside, key });
          parts.push({ x0: x1, x1: x, floor, end: next, high: walk, key });
        });
      }
      rows.push({ row, y, parts });
    }

    // Shafts: from a passage or a lift down to whatever lies below
    interface Shaft { x: number; from: number; to: number; lift: boolean; roof: boolean; key: number; row: number }
    const shafts: Shaft[] = [];
    rows.forEach(({ row, y, parts }, r) => {
      const below = rows[r + 1];
      parts.forEach((part) => {
        const own = partAt(row, part.key, 5)();
        const lift = part.room?.lift;
        if (part.room ? lift === undefined : own > 0.42) return;
        const x = lift === undefined ? (part.x0 + part.x1) / 2 : (part.x0 + part.x1) / 2 + lift;
        const from = y + (part.floor + part.end) / 2;
        const goal = below?.parts.find((other) => x >= other.x0 && x < other.x1);
        const roof = goal ? below.y + (goal.floor + goal.end) / 2 - goal.high : from + DOWN;
        shafts.push({ x, from, to: roof + 0.06, lift: lift !== undefined, roof: goal?.room !== undefined, key: part.key, row });
      });
    });
    const shaftWide = 0.4 * passageWidth;

    /** Everything that is open, piece by piece, `grow` further out and with a torn edge of `tear`. One path for all would be very slow to fill. */
    const openings = (grow: number, tear: number, which: number) => {
      const pieces: { corners: readonly Dot[]; key: number; row: number }[] = [];
      for (const { row, y, parts } of rows) for (const { x0, x1, floor, end, high, key, room } of parts) {
        const [a, b] = [y + floor, y + end];
        pieces.push({ corners: [[x0 - grow, a - high - grow], [x1 + grow, b - high - grow], [x1 + grow, b + grow], [x0 - grow, a + grow]], key: key * 2 + (room ? 0 : 1), row });
      }
      const half = shaftWide / 2 + grow;
      for (const { x, from, to, key, row } of shafts) pieces.push({ corners: [[x - half, from - 0.1], [x + half, from - 0.1], [x + half, to + grow], [x - half, to + grow]], key: key * 2 + 5001, row });
      return pieces.map(({ corners, key, row }) => {
        const jag = tearAt(row, key, which);
        const edge: Dot[] = corners.flatMap((corner, i) => {
          const next = nth(corners, i + 1);
          const steps = tear > 0 ? Math.max(1, Math.round(Math.hypot(next[0] - corner[0], next[1] - corner[1]) / 0.16)) : 1;
          return Array.from({ length: steps }, (_, k): Dot => {
            const [px, py] = between(corner, next, k / steps);
            return [px + (jag() - 0.5) * tear, py + (jag() - 0.5) * tear];
          });
        });
        const [xs, ys] = [corners.map(([x]) => x), corners.map(([, y]) => y)];
        return { edge, left: Math.min(...xs) - tear, right: Math.max(...xs) + tear, top: Math.min(...ys) - tear, low: Math.max(...ys) + tear };
      });
    };
    const lay = (color: string, pieces: ReturnType<typeof openings>, dx = 0, dy = 0) => {
      for (const { edge } of pieces) pen.facet(color, ...edge.map(([x, y]): Dot => [x + dx, y + dy]));
    };
    const torn = openings(0.185, 0.07, 1);
    lay(lerpColor(paper, ink, night ? 0.4 : 0.22), torn, 0.02, 0.035);
    lay(night ? lerpColor(pale, ink, 0.22) : lerpColor(pale, bg, 0.1), torn);
    const [bw, bh] = [0.27, 0.115];
    const tones = [deep(look, brick, 0.16), light(look, brick, 0.13), brick];
    for (const { edge, left, right, top, low } of openings(0.145, 0.06, 2)) pen.clip((c) => {
      for (const point of edge) c.lineTo(...point);
      c.closePath();
    }, () => {
      pen.flat(mortar, left, top, right - left, low - top);
      tones.forEach((tone, kind) => {
        ctx.fillStyle = tone;
        ctx.beginPath();
        for (let j = Math.floor(top / bh); j * bh < low; j++) for (let i = Math.floor(left / bw) - 1; i * bw < right; i++) {
          if (Math.min(2, Math.floor(wrapIndex(i * 5 + j * 3 + ((i * j) % 4), 7) / 2)) === kind) ctx.rect((i + wrapIndex(j, 2) * 0.5) * bw + 0.012, j * bh + 0.012, bw - 0.024, bh - 0.024);
        }
        ctx.fill();
      });
      // Water pipes and beams
      for (const { row, y } of rows) {
        if (y + 0.3 < top || y - 1.3 > low) continue;
        const [high, turn] = rolls(tearAt(row, 0, 9), 2);
        const line = y - 1.06 - high * 0.08;
        for (const [color, wide] of [[deep(look, box.copper, 0.55), 0.09], [box.copper, 0.06], [light(look, box.copper, 0.4), 0.014]] as const) pen.line(color, wide, [left - 0.1, line], [right + 0.1, line]);
        for (let i = Math.floor(left / 1.3) - 1; i * 1.3 < right; i++) pen.box(box.copper, (i + turn) * 1.3, line - 0.055, 0.08, 0.11, 0.015, 0.018);
        pen.box(box.wood, left - 0.1, y + 0.16, right - left + 0.2, 0.12, 0, 0.022);
      }
    });

    // The way itself
    lay(lerpColor(ink, cavity, 0.3), openings(0.02, 0, 3));
    lay(cavity, openings(0, 0, 3));
    const denOf = (own: readonly number[], key: number, wall: string, h: number, always = false): Den => ({
      box, h, own, wall,
      mouse: (p, x, y, k, pose, size = M, mirror = false) => {
        if (k > 0 && own[4 + k] > mice * 1.12) return;
        if (k === 0 && always && own[4] > mice * 1.05) return;
        p.at(x, y, size, (q) => drawMouse(q, box, key * 4 + k, pose), 0, mirror);
      },
    });

    for (const { x, from, to, lift, key, row } of shafts) {
      if (lift) {
        // A matchbox on a thread
        const own = rolls(partAt(row, key, 6), 9);
        const y = Math.min(to - 0.08, from + 0.5);
        pen.line(light(look, box.metal, 0.3), 0.02, [x, from], [x, y - 0.3]);
        pen.box(red, x - 0.17, y - 0.34, 0.34, 0.36, 0.02);
        pen.box(lerpColor(pale, gold, 0.3), x - 0.14, y - 0.3, 0.28, 0.28, 0.01, 0.014);
        const den = denOf(own, key + 1, paper, 0.4);
        pen.clip((c) => c.rect(x - 0.14, y - 0.3, 0.28, 0.28), () => {
          den.mouse(pen, x - 0.05, y - 0.0, 0, { cover: 'cap' }, 0.27);
          den.mouse(pen, x + 0.09, y - 0.0, 1, { cover: 'bow', dress: true }, 0.24, true);
        });
        continue;
      }
      const reach = shaftWide * 0.24;
      for (const s of [-1, 1]) pen.line(box.cork, 0.026, [x + s * reach, from - 0.03], [x + s * reach, to + 0.02]);
      for (let y = from + 0.05; y < to; y += 0.11) pen.line(box.cork, 0.024, [x - reach, y], [x + reach, y]);
    }

    for (const { row, y, parts } of rows) for (const part of parts) {
      const { x0, x1, floor, end, high, room, key } = part;
      const own = rolls(partAt(row, key, 3), 12);
      const [x, w] = [(x0 + x1) / 2, x1 - x0];
      const hash = wrapIndex(key * 3 + row * 5 + Math.floor(scene[3] * 9), 15);
      if (!room) {
        // Passage: a floor of planks or steps, a lamp and somebody on the way
        const rise = end - floor;
        const steps = Math.max(1, Math.round(Math.abs(rise) / 0.045));
        const tread = lerpColor(box.cork, cavity, 0.25);
        for (let k = 0; k < steps; k++) {
          const sx = x0 + (k / steps) * w;
          pen.box(tread, sx, y + floor + (rise * (k + 0.5)) / steps - 0.01, w / steps, 0.045, 0, 0.012);
        }
        if (shafts.some((shaft) => shaft.row === row && shaft.key === key)) pen.box(cavity, x - shaftWide * 0.36, y + (floor + end) / 2 - 0.02, shaftWide * 0.72, 0.08, 0, 0);
        const roof = y + (floor + end) / 2 - high;
        pen.curve(ink, 0.014, [[x0, y + floor - high + 0.03], [x, roof + 0.09], [x1, y + end - high + 0.03]]);
        [0.22, 0.5, 0.78].forEach((t, i) => {
          const [bx, by] = [mix(x0, x1, t), mix(y + floor, y + end, t) - high + 0.06 + 0.04 * Math.sin(t * Math.PI)];
          pen.disc(withAlpha(gold, 0.28), bx, by + 0.03, 0.09);
          pen.ball(nth([gold, red, green, blue, pink], i + hash), bx, by + 0.03, 0.026, 0.036, 0, 0.012);
        });
        const den = denOf(own, hash, cavity, high, true);
        pen.at(mix(x0, x1, 0.4 + own[1] * 0.2), y + mix(floor, end, 0.5) - 0.01, 1, (p) => nth(WALKERS, hash + Math.floor(own[2] * 2))(p, den, Math.min(0.46, walk * 0.92)), Math.atan2(rise, w) * 0.6, own[3] < 0.5);
        continue;
      }
      const wall = room.dim ? nth(dims, hash) : nth(walls, hash);
      pen.at(x, y + floor, 1, (p) => {
        const area = roomTrace(w, high, room.shape);
        p.form(wall, area, 0.05, ink);
        p.clip(area, () => {
          const tint = lerpColor(wall, room.dim ? ink : nth(box.cloths, hash), room.dim ? 0.14 : 0.13);
          if (hash % 3 === 0) for (let k = -8; k < 9; k++) p.flat(tint, k * 0.16 - 0.04, -high, 0.07, high);
          else if (hash % 3 === 1) for (let j = 0; j < 7; j++) for (let k = -7; k < 8; k++) p.disc(tint, (k + (j % 2) / 2) * 0.15, -0.1 - j * 0.14, 0.024);
          else for (let j = 0; j < 7; j++) for (let k = -5; k < 6; k++) p.facet(tint, [(k + (j % 2) / 2) * 0.2, -0.13 - j * 0.15], [(k + (j % 2) / 2) * 0.2 + 0.035, -0.07 - j * 0.15], [(k + (j % 2) / 2) * 0.2, -0.01 - j * 0.15], [(k + (j % 2) / 2) * 0.2 - 0.035, -0.07 - j * 0.15]);
          p.flat(deep(look, wall, 0.2), -w / 2, -0.035, w, 0.05);
        });
        const den = denOf(own, hash, wall, high);
        room.draw(p, den, w);
        p.box(box.cork, -w / 2 - 0.03, -0.005, w + 0.06, 0.055, 0.01, 0.018);
        if (room.lift !== undefined) p.box(cavity, room.lift - shaftWide / 2, -0.012, shaftWide, 0.07, 0, 0);
      });
    }
    // Where a ladder comes through a ceiling
    for (const { x, to, lift, roof } of shafts) if (roof && !lift) {
      const reach = shaftWide * 0.24;
      pen.box(cavity, x - shaftWide / 2, to - 0.1, shaftWide, 0.09, 0, 0);
      for (const s of [-1, 1]) pen.line(box.cork, 0.026, [x + s * reach, to - 0.12], [x + s * reach, to + 0.06]);
      pen.line(box.cork, 0.024, [x - reach, to + 0.02], [x + reach, to + 0.02]);
    }
    ctx.restore();
  },
};
