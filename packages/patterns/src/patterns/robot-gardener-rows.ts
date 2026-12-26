import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'robotSize', label: 'Robot Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wiring', label: 'Wiring', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'harvest', label: 'Harvest', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Small helpers ─────────

const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];

// ── Plants. The ground is y = 0, roots are below. ─────────

interface Garden {
  look: Look;
  red: string;
  orange: string;
  gold: string;
  green: string;
  lime: string;
  dark: string;
  blue: string;
  pink: string;
  plum: string;
  metal: string;
  cream: string;
  soil: string;
  wood: string;
  /** How much hangs on the plants */
  ripe: number;
}

function leaf(pen: Pen, color: string, x: number, y: number, long: number, wide: number, turn: number) {
  pen.at(x, y, 1, (p) => {
    p.form(color, (c) => {
      c.moveTo(0, 0);
      c.quadraticCurveTo(long * 0.4, -wide, long, 0);
      c.quadraticCurveTo(long * 0.4, wide, 0, 0);
    }, 0.018);
    if (p.pixel > 60) p.line(deep(p.look, color, 0.3), 0.012, [long * 0.1, 0], [long * 0.8, 0]);
  }, turn);
}

type Plant = (pen: Pen, garden: Garden, k: number) => void;

const PLANTS: Record<'cabbage' | 'beans' | 'tomatoes' | 'carrots' | 'beets' | 'corn' | 'pumpkin' | 'leeks' | 'sunflower', Plant> = {
  cabbage: (pen, { look, green, lime }) => {
    for (const [x, turn, color] of [[-0.05, -2.5, green], [0.05, -0.64, green], [-0.04, -2.0, green], [0.04, -1.14, green]] as const) leaf(pen, color, x, 0, 0.3, 0.13, turn);
    pen.ball(lime, 0, -0.15, 0.15, 0.15);
    pen.arc(deep(look, lime, 0.3), 0.016, 0.07, -0.13, 0.14, 2.4, 4.4);
    pen.arc(deep(look, lime, 0.3), 0.016, -0.09, -0.12, 0.14, -1.2, 0.6);
    for (const [x, turn] of [[-0.02, -2.9], [0.02, -0.24]]) leaf(pen, light(look, green, 0.2), x, 0.0, 0.25, 0.1, turn);
  },
  beans: (pen, { green, red, lime, wood, ripe }, k) => {
    pen.line(wood, 0.035, [0, 0.12], [0.02, -1.02]);
    pen.curve(green, 0.028, Array.from({ length: 13 }, (_, i): Dot => [Math.sin(i * 1.35 + k) * 0.07 + 0.01, -i * 0.082]));
    for (let i = 0; i < 6; i++) leaf(pen, i % 2 ? green : lime, 0.01, -0.14 - i * 0.15, 0.17, 0.09, i % 2 ? -0.4 : Math.PI + 0.4);
    for (let i = 0; i < 4; i++) if (i / 4 < ripe) pen.curve(i % 2 ? red : lime, 0.036, [[(i % 2 ? 1 : -1) * 0.05, -0.28 - i * 0.18], [(i % 2 ? 1 : -1) * 0.11, -0.2 - i * 0.18], [(i % 2 ? 1 : -1) * 0.1, -0.1 - i * 0.18]]);
  },
  tomatoes: (pen, { green, red, gold, wood, look, ripe }, k) => {
    pen.line(wood, 0.03, [0, 0.1], [0, -0.82]);
    pen.curve(green, 0.034, [[0, 0], [0.04, -0.3], [-0.02, -0.56], [0.02, -0.8]]);
    for (const [x, y, turn] of [[0.02, -0.24, -0.3], [0, -0.34, 3.5], [0.02, -0.5, -0.5], [-0.01, -0.62, 3.7], [0.02, -0.76, -0.9], [0, -0.78, 4.1]]) leaf(pen, green, x, y, 0.21, 0.09, turn);
    [[-0.11, -0.2], [0.12, -0.16], [0.15, -0.38], [-0.12, -0.47], [0.1, -0.62]].forEach(([x, y], i) => {
      if (i / 5 >= ripe) return;
      const color = (i + k) % 4 === 3 ? gold : red;
      pen.ball(color, x, y, 0.066);
      pen.disc(light(look, color, 0.6), x - 0.02, y - 0.025, 0.016);
      pen.line(green, 0.02, [x - 0.03, y - 0.06], [x + 0.03, y - 0.055]);
    });
  },
  carrots: (pen, { green, orange, look }, k) => {
    for (const [i, x] of [-0.16, 0.0, 0.16].entries()) {
      const long = 0.2 + ((i + k) % 3) * 0.04;
      pen.limb(orange, [[x, 0.01], [x + 0.01, long]], [0.055, 0.008], 0.02);
      for (const y of [0.05, 0.1]) pen.line(deep(look, orange, 0.35), 0.012, [x - 0.02, y], [x + 0.02, y + 0.005]);
      for (const t of [-0.6, -0.2, 0.2, 0.6]) {
        const tip = polar(0.24, -Math.PI / 2 + t, x, -0.01);
        pen.line(green, 0.022, [x, -0.01], tip);
        for (const s of [0.5, 0.75]) pen.line(green, 0.02, between([x, 0], tip, s), polar(0.06, -Math.PI / 2 + t * 2.4, ...between([x, 0], tip, s)));
      }
    }
  },
  beets: (pen, { green, plum, look }) => {
    for (const x of [-0.12, 0.13]) {
      for (const t of [-0.5, 0, 0.5]) {
        pen.line(plum, 0.026, [x, 0], polar(0.14, -Math.PI / 2 + t, x, 0));
        leaf(pen, green, ...polar(0.12, -Math.PI / 2 + t, x, 0), 0.2, 0.08, -Math.PI / 2 + t);
      }
      pen.line(plum, 0.02, [x, 0.12], [x + 0.02, 0.24]);
      pen.ball(plum, x, 0.05, 0.085, 0.08);
      pen.disc(light(look, plum, 0.45), x - 0.03, 0.02, 0.018);
    }
  },
  corn: (pen, { green, lime, gold, look, ripe }) => {
    pen.limb(green, [[0, 0.06], [0.01, -0.95]], [0.03, 0.018]);
    for (const [y, turn, long] of [[-0.12, -0.6, 0.34], [-0.2, 3.7, 0.34], [-0.42, -0.75, 0.32], [-0.52, 3.85, 0.32], [-0.72, -0.95, 0.24]]) leaf(pen, lime, 0, y, long, 0.05, turn);
    for (const [x, y, turn] of [[0.06, -0.4, 0.3], [-0.06, -0.6, -0.3]]) if (ripe > 0.3 || x > 0) pen.at(x, y, 1, (p) => {
      p.ball(gold, 0, -0.06, 0.05, 0.11);
      for (let i = 0; i < 6; i++) p.disc(deep(look, gold, 0.25), -0.02 + (i % 2) * 0.034, -0.12 + Math.floor(i / 2) * 0.05, 0.01);
      p.blob(green, [[-0.06, -0.06], [0, 0.0], [0.06, -0.07], [0.03, 0.08], [-0.03, 0.08]]);
    }, turn);
    for (const t of [-0.5, 0, 0.5]) pen.line(gold, 0.022, [0.01, -0.94], polar(0.12, -Math.PI / 2 + t, 0.01, -0.94));
  },
  pumpkin: (pen, { green, orange, look, gold }, k) => {
    const color = k % 3 === 2 ? gold : orange;
    pen.curve(green, 0.03, [[0.0, -0.36], [-0.2, -0.42], [-0.42, -0.1], [-0.52, -0.02]]);
    for (const s of [1, 0.62, 0.24]) for (const side of s === 0.24 ? [0] : [-1, 1]) pen.ball(color, side * s * 0.19, -0.18, 0.15, 0.19);
    pen.limb(green, [[0, -0.35], [0.03, -0.44]], [0.03, 0.026]);
    leaf(pen, green, -0.06, -0.4, 0.24, 0.13, 3.5);
    pen.disc(light(look, color, 0.55), -0.16, -0.26, 0.026, 0.045, 0.4);
  },
  leeks: (pen, { green, cream, lime }) => {
    for (const x of [-0.17, 0, 0.17]) {
      for (const t of [-0.55, 0.5, -0.2, 0.18]) leaf(pen, t > 0 ? green : lime, x, -0.16, 0.3, 0.045, -Math.PI / 2 + t);
      pen.box(cream, x - 0.035, -0.2, 0.07, 0.32, 0.03, 0.018);
      for (const t of [-0.4, 0, 0.4]) pen.line(cream, 0.012, [x, 0.12], [x + t * 0.08, 0.18]);
    }
  },
  sunflower: (pen, { green, gold, wood, orange }) => {
    pen.limb(green, [[0, 0.06], [-0.02, -0.5], [0.02, -0.9]], [0.026, 0.024, 0.02]);
    leaf(pen, green, 0, -0.26, 0.26, 0.11, -0.5);
    leaf(pen, green, 0, -0.42, 0.26, 0.11, 3.6);
    for (let i = 0; i < 12; i++) leaf(pen, i % 2 ? gold : orange, ...polar(0.08, (i / 12) * TAU, 0.02, -0.92), 0.14, 0.05, (i / 12) * TAU);
    pen.ball(wood, 0.02, -0.92, 0.1);
  },
};

// ── Parts of robots ─────────

function wheel(pen: Pen, { look, metal }: Garden, x: number, y: number, r: number, color: string) {
  pen.ball(look.ink, x, y, r, undefined, 0, 0);
  for (let i = 0; i < 10; i++) pen.disc(look.ink, ...polar(r * 0.98, (i / 10) * TAU, x, y), r * 0.18);
  pen.ball(metal, x, y, r * 0.6, undefined, 0, 0);
  pen.disc(color, x, y, r * 0.32);
}

/** A tube with ribs */
function tube(pen: Pen, color: string, points: readonly Dot[], wide = 0.05) {
  const { look } = pen;
  pen.curve(deep(look, color, 0.72), wide + 0.026, points);
  pen.curve(color, wide, points);
  if (pen.pixel > 60) {
    const spots = sampleLimb(points, [0], 5);
    spots.forEach(([x, y], i) => {
      if (i === 0 || i === spots.length - 1) return;
      const a = Math.atan2(spots[i + 1][1] - spots[i - 1][1], spots[i + 1][0] - spots[i - 1][0]) + Math.PI / 2;
      pen.line(deep(look, color, 0.35), 0.012, polar(wide * 0.42, a, x, y), polar(-wide * 0.42, a, x, y));
    });
  }
}

function claw(pen: Pen, garden: Garden, x: number, y: number, turn: number, color = garden.metal) {
  pen.at(x, y, 1, (p) => {
    for (const s of [-1, 1]) p.limb(color, [[0, 0], [0.06, s * 0.055], [0.13, s * 0.02]], [0.022, 0.02, 0.01], 0.02);
    p.ball(garden.gold, 0, 0, 0.035);
  }, turn);
}

/** Eyes are dials, the mouth is a slot. `gaze` turns the needles. */
function face(pen: Pen, garden: Garden, x: number, y: number, size: number, on: string, { gaze = 0, mouth = 'smile', shut = false, gap = 0.5 }: { gaze?: number; mouth?: 'smile' | 'slot' | 'sing'; shut?: boolean; gap?: number } = {}) {
  const { look, cream, gold } = garden;
  const line = distinct(on, [look.ink, look.pale], 90);
  pen.at(x, y, size, (p) => {
    for (const s of [-1, 1]) {
      if (shut) {
        p.arc(line, 0.09, s * gap, 0, 0.2, 0.15, Math.PI - 0.15);
        continue;
      }
      p.ball(cream, s * gap, 0, 0.32, undefined, 0, 0.09);
      if (p.pixel > 12) for (let i = 0; i < 5; i++) p.line(look.ink, 0.04, polar(0.2, Math.PI * (1 + i / 4), s * gap, 0), polar(0.26, Math.PI * (1 + i / 4), s * gap, 0));
      p.line(garden.red, 0.07, [s * gap, 0], polar(0.24, gaze - Math.PI / 2, s * gap, 0));
      p.disc(look.ink, s * gap, 0, 0.11);
    }
    if (mouth === 'smile') {
      p.stroke(line, 0.1, (c) => c.arc(0, 0.22, 0.42, 0.2 * Math.PI, 0.8 * Math.PI));
    } else if (mouth === 'sing') {
      p.ball(look.ink, 0, 0.6, 0.2, 0.24, 0, 0.05);
      p.disc(garden.red, 0, 0.7, 0.12, 0.08);
    } else {
      p.box(look.ink, -0.42, 0.46, 0.84, 0.24, 0.12, 0);
      for (const dx of [-0.22, 0, 0.22]) p.line(gold, 0.06, [dx, 0.52], [dx, 0.64]);
    }
  }, 0, false, 0.08);
}

function rivets(pen: Pen, color: string, spots: readonly Dot[]) {
  if (pen.pixel > 50) for (const [x, y] of spots) pen.disc(deep(pen.look, color, 0.4), x, y, 0.014);
}

function antenna(pen: Pen, garden: Garden, x: number, y: number, tall: number, color: string) {
  pen.line(garden.look.ink, 0.022, [x, y], [x, y - tall]);
  pen.disc(withAlpha(color, 0.3), x, y - tall, 0.075);
  pen.ball(color, x, y - tall, 0.036);
}

function track(pen: Pen, garden: Garden, x: number, w: number) {
  const { look, metal } = garden;
  pen.box(look.ink, x - w / 2, -0.17, w, 0.17, 0.085, 0);
  for (let i = 0; i < 4; i++) pen.ball(metal, x - w / 2 + 0.085 + (i / 3) * (w - 0.17), -0.085, 0.05, undefined, 0, 0);
}

function legs(pen: Pen, garden: Garden, x: number, y: number, spread: number, color: string) {
  for (const s of [-1, 1]) {
    tube(pen, garden.metal, [[x + s * spread * 0.6, y], [x + s * spread * 0.9, y / 2], [x + s * spread, -0.05]], 0.045);
    pen.form(color, (c) => {
      c.moveTo(x + s * spread - 0.08, 0);
      c.bezierCurveTo(x + s * spread - 0.08, -0.1, x + s * spread + 0.11, -0.1, x + s * spread + 0.12, 0);
      c.closePath();
    });
  }
}

const drops = (pen: Pen, color: string, spots: readonly Dot[]) => {
  for (const [x, y] of spots) pen.blob(color, [[x, y - 0.045], [x + 0.022, y], [x, y + 0.02], [x - 0.022, y]], 0.01);
};

function mole(pen: Pen, garden: Garden, x: number, y: number, size: number, hat: string | null, mirror = false) {
  const { look, pink, cream } = garden;
  const fur = lerpColor(garden.plum, look.ink, 0.45);
  pen.at(x, y, size, (p) => {
    p.form(fur, (c) => {
      c.moveTo(-0.34, 0);
      c.bezierCurveTo(-0.4, -0.76, 0.3, -0.8, 0.36, 0);
      c.closePath();
    });
    p.blob(fur, [[0.1, -0.52], [0.36, -0.44], [0.54, -0.32], [0.38, -0.24], [0.12, -0.24]]);
    p.ball(pink, 0.54, -0.33, 0.07, 0.06);
    for (const dx of [0.14, 0.3]) p.ball(look.ink, dx, -0.46, 0.075, 0.075, 0, 0.03);
    p.line(look.ink, 0.04, [0.12, -0.48], [-0.1, -0.52]);
    for (const dx of [0.12, 0.28]) p.line(cream, 0.022, [dx, -0.49], [dx + 0.04, -0.46]);
    p.limb(pink, [[-0.02, -0.1], [0.2, -0.06]], [0.09, 0.07]);
    if (hat) {
      p.form(hat, (c) => {
        c.moveTo(-0.24, -0.54);
        c.bezierCurveTo(-0.2, -0.86, 0.2, -0.84, 0.22, -0.55);
        c.closePath();
      });
      p.limb(hat, [[0.16, -0.57], [0.4, -0.55]], [0.03, 0.02]);
    }
  }, 0, mirror, 0.04);
}

// ── Jobs in the garden. Each act is about as wide as it says and stands on y = 0. ─────────

interface Act {
  wide: number;
  /** Where the robot takes its power from the ground */
  plug: number;
  /** Hovers, so there is only a landing place */
  flies?: boolean;
  draw: (pen: Pen, garden: Garden, robot: (x: number, draw: (pen: Pen) => void, mirror?: boolean) => void, own: readonly number[]) => void;
}

const ACTS: readonly Act[] = [
  { // Head like a watering can
    wide: 1.55, plug: -0.42,
    draw: (pen, garden, robot) => {
      const { look, blue, gold, red, metal } = garden;
      for (const x of [0.24, 0.6]) pen.at(x, 0, 1, (p) => PLANTS.cabbage(p, garden, 0));
      robot(-0.42, (p) => {
        track(p, garden, 0, 0.44);
        p.box(red, -0.19, -0.54, 0.38, 0.38, 0.05);
        p.box(light(look, red, 0.5), -0.11, -0.46, 0.22, 0.13, 0.02);
        for (const x of [-0.05, 0.02, 0.08]) p.disc(nth([gold, blue, garden.green], Math.round(x * 20 + 1)), x, -0.4, 0.022);
        p.line(look.ink, 0.05, [0, -0.54], [0, -0.6]);
        // The can
        p.stroke(deep(look, blue, 0.7), 0.085, (c) => c.arc(-0.2, -0.78, 0.16, 0.5 * Math.PI, 1.6 * Math.PI));
        p.stroke(blue, 0.05, (c) => c.arc(-0.2, -0.78, 0.16, 0.5 * Math.PI, 1.6 * Math.PI));
        p.poly(blue, [[0.18, -0.74], [0.44, -0.98], [0.48, -0.93], [0.2, -0.64]]);
        p.poly(metal, [[0.4, -1.04], [0.58, -0.92], [0.5, -0.86], [0.43, -0.9]]);
        p.poly(blue, [[-0.23, -0.98], [0.2, -0.98], [0.25, -0.6], [-0.28, -0.6]]);
        p.ball(deep(look, blue, 0.3), -0.02, -0.98, 0.21, 0.05);
        face(p, garden, 0.0, -0.82, 0.15, blue, { gaze: 0.9 });
        tube(p, metal, [[0.18, -0.42], [0.36, -0.36], [0.42, -0.24]]);
        claw(p, garden, 0.42, -0.24, 1.2);
        drops(p, light(look, blue, 0.45), [[0.6, -0.82], [0.68, -0.72], [0.58, -0.64], [0.74, -0.56], [0.64, -0.5], [0.82, -0.42], [0.54, -0.44]]);
      });
    },
  },
  { // Sings for the beans
    wide: 1.6, plug: -0.46,
    draw: (pen, garden, robot) => {
      const { look, gold, plum, pink, green, metal } = garden;
      for (const [x, k] of [[0.22, 0], [0.46, 2], [0.7, 4]]) pen.at(x, 0, 1, (p) => PLANTS.beans(p, garden, k), [0.07, -0.05, 0.08][k / 2]);
      robot(-0.46, (p) => {
        wheel(p, garden, 0, -0.13, 0.13, gold);
        p.line(metal, 0.05, [0, -0.13], [0, -0.3]);
        p.poly(plum, [[-0.15, -0.6], [0.15, -0.6], [0.2, -0.26], [-0.2, -0.26]]);
        for (const y of [-0.5, -0.43, -0.36]) p.line(light(look, plum, 0.4), 0.02, [-0.09, y], [0.09, y]);
        // A horn on its head
        p.limb(gold, [[-0.1, -0.9], [-0.16, -1.02], [-0.02, -1.1]], [0.03, 0.035, 0.05]);
        p.form(gold, (c) => {
          c.moveTo(-0.04, -1.13);
          c.quadraticCurveTo(0.12, -1.16, 0.2, -1.3);
          c.lineTo(0.26, -0.94);
          c.quadraticCurveTo(0.14, -1.04, -0.02, -1.05);
          c.closePath();
        });
        p.ball(deep(look, gold, 0.35), 0.23, -1.12, 0.05, 0.18, -0.12);
        p.box(plum, -0.21, -0.94, 0.42, 0.32, 0.09);
        face(p, garden, 0.02, -0.84, 0.15, plum, { gaze: 0.4, mouth: 'sing' });
        tube(p, metal, [[0.16, -0.52], [0.34, -0.62], [0.42, -0.8]]);
        claw(p, garden, 0.42, -0.8, -0.9);
        tube(p, metal, [[-0.16, -0.52], [-0.34, -0.46], [-0.24, -0.36]]);
        claw(p, garden, -0.24, -0.36, 0.3);
        for (const [x, y, color] of [[0.4, -1.2, pink], [0.56, -1.06, green], [0.62, -1.28, gold]] as const) {
          p.line(look.ink, 0.026, [x + 0.04, y], [x + 0.05, y - 0.13], [x + 0.11, y - 0.1]);
          p.ball(color, x, y, 0.045, 0.034, -0.4, 0.016);
        }
      });
    },
  },
  { // In love with the scarecrow of pans
    wide: 1.6, plug: -0.46,
    draw: (pen, garden, robot) => {
      const { look, red, pink, metal, wood, gold, green, cream } = garden;
      pen.at(0.44, 0, 1, (p) => {
        p.line(wood, 0.05, [0, 0.14], [0, -0.7]);
        p.line(wood, 0.04, [-0.36, -0.52], [0.36, -0.56]);
        // Ladle and whisk for hands
        p.ball(metal, -0.4, -0.5, 0.075);
        for (const t of [-0.5, 0, 0.5]) p.stroke(metal, 0.018, (c) => c.ellipse(0.46, -0.57, 0.11, 0.028 + Math.abs(t) * 0.09, 0, 0, TAU));
        p.ball(deep(look, metal, 0.2), 0, -0.4, 0.19);
        p.ball(metal, 0, -0.4, 0.14);
        p.box(look.ink, -0.03, -0.22, 0.06, 0.18, 0.02, 0);
        p.box(red, -0.2, -0.9, 0.4, 0.26, [0.02, 0.02, 0.1, 0.1]);
        for (const s of [-1, 1]) p.line(look.ink, 0.03, [s * 0.2, -0.84], [s * 0.27, -0.84]);
        p.ball(metal, 0, -0.93, 0.23, 0.05);
        p.ball(look.ink, 0, -1.0, 0.035);
        for (const s of [-1, 1]) {
          p.disc(cream, s * 0.085, -0.8, 0.05);
          p.disc(gold, s * 0.085, -0.8, 0.026);
        }
        p.arc(cream, 0.024, 0, -0.77, 0.075, 0.2 * Math.PI, 0.8 * Math.PI);
        // A bird that does not mind
        p.ball(gold, 0.32, -0.64, 0.07, 0.055);
        p.ball(gold, 0.37, -0.7, 0.04);
        p.poly(red, [[0.4, -0.71], [0.45, -0.69], [0.4, -0.68]], 0.01);
      });
      robot(-0.4, (p) => {
        legs(p, garden, 0, -0.26, 0.12, pink);
        p.ball(pink, 0, -0.42, 0.2, 0.21);
        // A heart for a gauge
        p.form(red, (c) => {
          c.moveTo(0.02, -0.32);
          c.bezierCurveTo(-0.16, -0.46, -0.04, -0.56, 0.02, -0.47);
          c.bezierCurveTo(0.08, -0.56, 0.2, -0.46, 0.02, -0.32);
        });
        p.box(pink, -0.2, -0.92, 0.42, 0.28, 0.13);
        antenna(p, garden, -0.1, -0.92, 0.12, red);
        antenna(p, garden, 0.12, -0.92, 0.12, red);
        face(p, garden, 0.04, -0.83, 0.14, pink, { shut: true });
        for (const x of [-0.12, 0.2]) p.disc(withAlpha(red, 0.4), x, -0.76, 0.034, 0.024);
        tube(p, metal, [[0.16, -0.46], [0.3, -0.42], [0.36, -0.54]]);
        for (const [x, y, color] of [[0.3, -0.74, gold], [0.4, -0.78, red], [0.46, -0.7, cream]] as const) {
          p.line(green, 0.024, [0.37, -0.54], [x, y]);
          for (let i = 0; i < 5; i++) p.disc(color, ...polar(0.035, i * 1.257, x, y), 0.028);
          p.disc(look.ink, x, y, 0.016);
        }
        claw(p, garden, 0.36, -0.54, -1.4);
        for (const [x, y, s] of [[0.36, -1.04, 1], [0.54, -1.16, 0.7]]) p.form(red, (c) => {
          c.moveTo(x, y + 0.05 * s);
          c.bezierCurveTo(x - 0.11 * s, y - 0.04 * s, x - 0.03 * s, y - 0.09 * s, x, y - 0.04 * s);
          c.bezierCurveTo(x + 0.03 * s, y - 0.09 * s, x + 0.11 * s, y - 0.04 * s, x, y + 0.05 * s);
        }, 0.012);
      });
    },
  },
  { // Moles ride on the cart
    wide: 1.7, plug: 0.52,
    draw: (pen, garden, robot) => {
      const { look, green, gold, red, blue, metal, wood } = garden;
      robot(0, (p) => {
        mole(p, garden, -0.42, -0.36, 0.5, red);
        mole(p, garden, -0.1, -0.36, 0.44, gold);
        p.box(wood, -0.68, -0.4, 0.82, 0.22, 0.03);
        for (const x of [-0.5, -0.27, -0.04]) p.line(deep(look, wood, 0.4), 0.016, [x, -0.38], [x, -0.2]);
        p.line(metal, 0.05, [0.12, -0.26], [0.3, -0.26]);
        for (const x of [-0.5, -0.06]) wheel(p, garden, x, -0.13, 0.13, red);
        p.box(green, 0.24, -0.56, 0.48, 0.42, [0.06, 0.14, 0.04, 0.04]);
        for (const y of [-0.42, -0.34, -0.26]) p.line(deep(look, green, 0.4), 0.02, [0.52, y], [0.66, y]);
        wheel(p, garden, 0.32, -0.16, 0.16, gold);
        wheel(p, garden, 0.66, -0.11, 0.11, gold);
        p.line(look.ink, 0.06, [0.38, -0.56], [0.38, -0.66]);
        p.form(green, (c) => {
          c.moveTo(0.14, -0.64);
          c.bezierCurveTo(0.14, -1.0, 0.62, -1.0, 0.62, -0.64);
          c.closePath();
        });
        face(p, garden, 0.42, -0.8, 0.14, green, { gaze: 0.6 });
        antenna(p, garden, 0.3, -0.9, 0.12, blue);
        p.line(look.ink, 0.04, [0.62, -0.56], [0.62, -0.7]);
        for (const [x, y, r] of [[0.66, -0.8, 0.05], [0.74, -0.9, 0.07]]) p.disc(withAlpha(look.pale, 0.8), x, y, r);
      });
    },
  },
  { // Pulls the big carrot
    wide: 1.4, plug: -0.4,
    draw: (pen, garden, robot) => {
      const { look, orange, green, gold, blue, metal } = garden;
      pen.at(0.34, 0, 1, (p) => {
        p.ball(garden.soil, 0, 0.0, 0.26, 0.06, 0, 0);
        p.limb(orange, [[0.05, -0.52], [0.03, -0.24], [0, 0.22]], [0.13, 0.12, 0.02]);
        for (const [x, y] of [[-0.04, -0.4], [0.08, -0.3], [-0.03, -0.18], [0.05, -0.06]]) p.line(deep(look, orange, 0.4), 0.016, [x - 0.03, y], [x + 0.03, y + 0.01]);
        for (const t of [-0.9, -0.55, -0.15, 0.25]) p.limb(green, [[0.05, -0.56], polar(0.38, -Math.PI / 2 + t, 0.05, -0.54)], [0.024, 0.034]);
      }, 0.1);
      robot(-0.4, (p) => {
        for (const [x, foot] of [[0.04, 0.24], [-0.04, -0.12]]) {
          tube(p, metal, [[x, -0.32], [(x + foot) / 2 + 0.04, -0.2], [foot, -0.05]], 0.05);
          p.box(gold, foot - 0.07, -0.07, 0.18, 0.07, 0.03);
        }
        p.at(-0.02, -0.3, 1, (q) => {
          q.box(gold, -0.18, -0.34, 0.36, 0.38, 0.07);
          rivets(q, gold, [[-0.13, -0.29], [0.13, -0.29], [-0.13, -0.01], [0.13, -0.01]]);
          q.ball(garden.cream, 0, -0.15, 0.09);
          q.line(garden.red, 0.022, [0, -0.15], [0.05, -0.2]);
          q.line(look.ink, 0.05, [0, -0.34], [0, -0.4]);
          q.box(gold, -0.21, -0.68, 0.42, 0.28, 0.06);
          face(q, garden, 0.03, -0.58, 0.14, gold, { gaze: 1.4, mouth: 'slot' });
          antenna(q, garden, -0.1, -0.68, 0.1, blue);
        }, -0.3);
        tube(p, metal, [[0.06, -0.5], [0.3, -0.58], [0.62, -0.68]]);
        tube(p, metal, [[0.0, -0.44], [0.3, -0.46], [0.62, -0.6]]);
        claw(p, garden, 0.62, -0.68, -0.1);
        claw(p, garden, 0.62, -0.6, -0.1);
        drops(p, light(look, blue, 0.5), [[-0.36, -0.94], [-0.46, -0.84], [0.02, -1.1]]);
      });
    },
  },
  { // Picks tomatoes with a long arm
    wide: 1.6, plug: -0.4,
    draw: (pen, garden, robot) => {
      const { look, red, blue, wood, cream, metal, ripe } = garden;
      for (const [x, k] of [[0.3, 1], [0.66, 2]]) pen.at(x, 0, 1.06, (p) => PLANTS.tomatoes(p, garden, k));
      robot(-0.4, (p) => {
        track(p, garden, 0, 0.46);
        // Basket on the back
        for (let i = 0; i < 5; i++) if (i / 5 < ripe) p.ball(red, -0.36 + (i % 3) * 0.1, -0.66 - (i > 2 ? 0.08 : 0), 0.06);
        p.poly(wood, [[-0.46, -0.64], [-0.12, -0.64], [-0.16, -0.34], [-0.4, -0.34]]);
        for (const y of [-0.56, -0.46]) p.line(light(look, wood, 0.4), 0.018, [-0.42, y], [-0.16, y]);
        p.box(cream, -0.14, -0.6, 0.32, 0.44, 0.05);
        for (const y of [-0.5, -0.42]) p.box(blue, -0.06, y, 0.16, 0.045, 0.01, 0.012);
        p.line(look.ink, 0.05, [0.02, -0.6], [0.02, -0.68]);
        p.box(blue, -0.18, -0.94, 0.42, 0.27, 0.05);
        face(p, garden, 0.05, -0.85, 0.14, blue, { gaze: 1.0 });
        // A lazy tongs
        for (let i = 0; i < 4; i++) for (const s of [-1, 1]) p.line(deep(look, metal, 0.6), 0.036, [0.18 + i * 0.09, -0.46 - s * 0.05 - i * 0.03], [0.27 + i * 0.09, -0.49 + s * 0.05 - i * 0.03]);
        for (let i = 0; i < 4; i++) for (const s of [-1, 1]) p.line(metal, 0.02, [0.18 + i * 0.09, -0.46 - s * 0.05 - i * 0.03], [0.27 + i * 0.09, -0.49 + s * 0.05 - i * 0.03]);
        claw(p, garden, 0.55, -0.58, -0.3);
        p.ball(red, 0.68, -0.62, 0.06);
      });
    },
  },
  { // Measures the pumpkin
    wide: 1.6, plug: 0.52,
    draw: (pen, garden, robot) => {
      const { look, gold, green, cream, red, metal } = garden;
      pen.at(-0.32, 0, 1.5, (p) => PLANTS.pumpkin(p, garden, 0));
      pen.stroke(deep(look, cream, 0.6), 0.075, (c) => c.ellipse(-0.32, -0.26, 0.52, 0.09, 0, 0, Math.PI));
      pen.stroke(cream, 0.05, (c) => c.ellipse(-0.32, -0.26, 0.52, 0.09, 0, 0, Math.PI));
      for (let i = 1; i < 12; i++) {
        const a = (i / 12) * Math.PI;
        pen.line(red, 0.014, [-0.32 + Math.cos(a) * 0.52, -0.26 + Math.sin(a) * 0.09 - 0.02], [-0.32 + Math.cos(a) * 0.52, -0.26 + Math.sin(a) * 0.09 + 0.012]);
      }
      robot(0.52, (p) => {
        legs(p, garden, 0, -0.24, 0.12, green);
        p.form(green, (c) => {
          c.moveTo(-0.2, -0.24);
          c.lineTo(-0.2, -0.5);
          c.bezierCurveTo(-0.2, -0.64, 0.2, -0.64, 0.2, -0.5);
          c.lineTo(0.2, -0.24);
          c.closePath();
        });
        p.box(cream, -0.1, -0.44, 0.2, 0.13, 0.02);
        p.curve(red, 0.02, [[-0.07, -0.34], [-0.03, -0.4], [0.02, -0.34], [0.07, -0.41]]);
        p.line(look.ink, 0.05, [0, -0.6], [0, -0.68]);
        p.ball(green, 0, -0.82, 0.2, 0.16);
        // A flat cap
        p.form(red, (c) => {
          c.moveTo(-0.17, -0.92);
          c.bezierCurveTo(-0.14, -1.08, 0.16, -1.08, 0.18, -0.92);
          c.closePath();
        });
        p.limb(red, [[-0.1, -0.93], [-0.28, -0.91]], [0.024, 0.016]);
        face(p, garden, -0.04, -0.83, 0.13, green, { gaze: -1.0 });
        tube(p, metal, [[-0.18, -0.46], [-0.3, -0.42], [-0.34, -0.28]]);
        claw(p, garden, -0.34, -0.28, 2.2);
        tube(p, metal, [[0.18, -0.46], [0.32, -0.52], [0.26, -0.66]]);
        claw(p, garden, 0.26, -0.66, -1.9);
        p.line(gold, 0.03, [0.23, -0.7], [0.12, -0.84]);
      });
    },
  },
  { // Flies from flower to flower with a brush
    wide: 1.5, plug: -0.42, flies: true,
    draw: (pen, garden, robot) => {
      const { look, gold, blue, metal, pink, cream } = garden;
      for (const [x, s] of [[0.1, 0.94], [0.56, 0.78]]) pen.at(x, 0, s, (p) => PLANTS.sunflower(p, garden, 0));
      robot(-0.36, (p) => {
        p.at(0, -0.36, 1, (q) => {
          q.line(look.ink, 0.03, [0, -0.5], [0, -0.62]);
          for (const s of [-1, 1]) q.ball(light(look, metal, 0.3), s * 0.19, -0.63, 0.19, 0.03, s * -0.06);
          q.ball(gold, 0, -0.62, 0.035);
          q.ball(gold, 0, -0.26, 0.22, 0.25);
          q.clip((c) => c.ellipse(0, -0.26, 0.22, 0.25, 0, 0, TAU), () => {
            for (const y of [-0.16, -0.05]) q.flat(look.ink, -0.3, y, 0.6, 0.055);
          });
          face(q, garden, 0.05, -0.34, 0.14, gold, { gaze: 0.8 });
          for (const s of [-1, 1]) q.ball(withAlpha(cream, 0.8), -0.24, -0.34 + s * 0.05, 0.12, 0.05, s * 0.4);
          tube(q, metal, [[0.18, -0.22], [0.26, -0.3], [0.32, -0.42]], 0.035);
          q.line(look.ink, 0.034, [0.3, -0.42], [0.38, -0.52]);
          q.limb(pink, [[0.38, -0.52], [0.43, -0.58]], [0.034, 0.016]);
        }, 0.1);
        p.arc(withAlpha(blue, 0.6), 0.018, -0.02, -1.02, 0.42, 1.2 * Math.PI, 1.4 * Math.PI);
        for (const [x, y] of [[-0.36, -0.5], [-0.44, -0.4], [-0.4, -0.28]]) p.disc(withAlpha(look.ink, 0.35), x, y, 0.016);
      });
    },
  },
  { // Holds a parasol over the salad
    wide: 1.6, plug: 0.5,
    draw: (pen, garden, robot) => {
      const { look, red, cream, metal, plum, gold } = garden;
      for (const x of [-0.5, -0.12]) pen.at(x, 0, 0.94, (p) => PLANTS.cabbage(p, garden, 1));
      robot(0.44, (p) => {
        wheel(p, garden, -0.12, -0.11, 0.11, red);
        wheel(p, garden, 0.14, -0.11, 0.11, red);
        p.box(cream, -0.18, -0.58, 0.36, 0.42, 0.18);
        // A fan in its chest
        p.ball(plum, 0, -0.38, 0.12);
        for (let i = 0; i < 4; i++) p.ball(gold, ...polar(0.055, i * (TAU / 4) + 0.3, 0, -0.38), 0.05, 0.026, i * (TAU / 4) + 0.3, 0.01);
        p.line(look.ink, 0.05, [0, -0.58], [0, -0.64]);
        p.box(cream, -0.22, -0.9, 0.42, 0.27, 0.08);
        face(p, garden, -0.04, -0.81, 0.14, cream, { gaze: -1.0 });
        tube(p, metal, [[-0.16, -0.48], [-0.32, -0.44], [-0.42, -0.56]]);
        p.line(look.ink, 0.04, [-0.42, -0.5], [-0.62, -1.14]);
        p.at(-0.62, -1.12, 1, (q) => {
          const dome = (c: Ctx) => {
            c.moveTo(-0.5, 0.12);
            c.bezierCurveTo(-0.4, -0.22, 0.4, -0.22, 0.5, 0.12);
            for (let i = 0; i < 5; i++) c.quadraticCurveTo(0.4 - i * 0.2, 0.04, 0.3 - i * 0.2, 0.12);
            c.closePath();
          };
          q.form(red, dome);
          q.clip(dome, () => {
            for (const s of [-0.3, 0.1]) q.poly(cream, [[0, -0.2], [s, 0.2], [s + 0.2, 0.2]], 0.012);
          });
          q.ball(gold, 0, -0.16, 0.034);
        }, -0.24);
        claw(p, garden, -0.43, -0.56, -1.7);
      });
    },
  },
  { // Eats what is left over
    wide: 1.4, plug: -0.34,
    draw: (pen, garden, robot) => {
      const { look, lime, green, red, orange, gold, metal, soil, pink } = garden;
      pen.form(soil, (c) => {
        c.moveTo(0.12, 0.02);
        c.bezierCurveTo(0.24, -0.34, 0.5, -0.36, 0.68, 0.02);
        c.closePath();
      });
      for (const [x, y, color] of [[0.3, -0.18, orange], [0.42, -0.25, red], [0.52, -0.14, gold], [0.4, -0.08, green]] as const) pen.ball(color, x, y, 0.05, 0.03, x * 5, 0.014);
      pen.curve(deep(look, pink, 0.6), 0.06, [[0.5, -0.24], [0.54, -0.34], [0.62, -0.32], [0.64, -0.42]]);
      pen.curve(pink, 0.038, [[0.5, -0.24], [0.54, -0.34], [0.62, -0.32], [0.64, -0.42]]);
      pen.disc(look.ink, 0.645, -0.42, 0.01);
      robot(-0.3, (p) => {
        legs(p, garden, 0, -0.2, 0.15, lime);
        p.poly(lime, [[-0.28, -0.8], [0.28, -0.8], [0.22, -0.16], [-0.22, -0.16]]);
        for (const x of [-0.12, 0.0, 0.12]) p.line(deep(look, lime, 0.3), 0.018, [x, -0.3], [x * 0.94, -0.2]);
        // The mouth is a flap
        p.box(look.ink, -0.16, -0.5, 0.32, 0.15, 0.04, 0);
        p.ball(red, 0.02, -0.38, 0.08, 0.03, 0, 0);
        p.poly(orange, [[0.06, -0.48], [0.2, -0.54], [0.18, -0.46]], 0.014);
        face(p, garden, 0.0, -0.65, 0.17, lime, { gaze: 1.1, mouth: 'smile', gap: 0.52 });
        p.box(look.ink, -0.16, -0.5, 0.32, 0.15, 0.04, 0);
        for (const x of [-0.1, 0, 0.1]) p.box(garden.cream, x - 0.035, -0.5, 0.07, 0.05, 0.01, 0.008);
        // The lid
        p.box(green, -0.32, -0.88, 0.64, 0.09, 0.04);
        p.arc(look.ink, 0.034, 0, -0.88, 0.08, Math.PI, TAU);
        tube(p, metal, [[0.24, -0.56], [0.46, -0.62], [0.52, -0.46]]);
        claw(p, garden, 0.52, -0.46, 1.4);
        p.ball(orange, 0.55, -0.32, 0.06, 0.035, 0.5);
        tube(p, metal, [[-0.24, -0.56], [-0.4, -0.5], [-0.38, -0.32]]);
        claw(p, garden, -0.38, -0.32, 1.7);
      });
    },
  },
  { // An old one takes a nap and recharges
    wide: 1.5, plug: 0.3,
    draw: (pen, garden, robot) => {
      const { look, orange, metal, gold, blue, wood, cream } = garden;
      pen.at(-0.46, 0, 1, (p) => PLANTS.leeks(p, garden, 0));
      robot(0.28, (p) => {
        p.poly(orange, [[-0.2, 0], [0.2, 0], [0.24, -0.26], [-0.24, -0.26]]);
        p.box(orange, -0.27, -0.32, 0.54, 0.08, 0.02);
        const old = lerpColor(metal, garden.wood, 0.22);
        for (const [x, foot] of [[-0.1, -0.36], [0.02, -0.26]]) {
          tube(p, metal, [[x, -0.36], [foot - 0.02, -0.34], [foot, -0.05]], 0.05);
          p.box(blue, foot - 0.12, -0.07, 0.18, 0.07, 0.03);
        }
        p.box(old, -0.2, -0.72, 0.4, 0.4, 0.05);
        rivets(p, old, [[-0.15, -0.67], [0.15, -0.67], [-0.15, -0.37], [0.15, -0.37]]);
        // Battery, half full
        p.box(cream, -0.1, -0.6, 0.2, 0.11, 0.02);
        for (const k of [0, 1]) p.flat(garden.green, -0.085 + k * 0.055, -0.58, 0.04, 0.07);
        p.at(-0.02, -0.72, 1, (q) => {
          q.box(old, -0.22, -0.32, 0.42, 0.28, 0.05);
          face(q, garden, -0.04, -0.22, 0.14, old, { shut: true, mouth: 'slot' });
          // Somebody has moved in on the top
          q.blob(wood, [[-0.18, -0.32], [-0.2, -0.4], [0.18, -0.4], [0.16, -0.32]]);
          for (const [x, c] of [[-0.08, blue], [0.0, gold], [0.08, blue]] as const) q.ball(light(look, c, 0.4), x, -0.41, 0.04, 0.05);
        }, -0.16);
        tube(p, metal, [[-0.18, -0.6], [-0.26, -0.46], [-0.1, -0.4]]);
        tube(p, metal, [[0.18, -0.6], [0.28, -0.46], [0.08, -0.4]]);
      });
    },
  },
  { // Sows, one hole after the other
    wide: 1.5, plug: -0.44,
    draw: (pen, garden, robot) => {
      const { look, blue, gold, red, metal, green, cream, lime } = garden;
      for (const [i, x] of [0.06, 0.26, 0.46, 0.66].entries()) {
        pen.disc(deep(look, garden.soil, 0.4), x, 0.01, 0.05, 0.022);
        if (i > 1) for (const t of [-0.6, 0.6]) leaf(pen, lime, x, 0, 0.09 + i * 0.02, 0.035, -Math.PI / 2 + t);
      }
      robot(-0.44, (p) => {
        for (const x of [-0.14, 0.14]) wheel(p, garden, x, -0.12, 0.12, blue);
        p.box(garden.plum, -0.23, -0.64, 0.46, 0.46, 0.04);
        for (let i = 0; i < 6; i++) {
          p.box(nth([gold, cream, green, red, blue, cream], i), -0.19 + (i % 2) * 0.2, -0.6 + Math.floor(i / 2) * 0.13, 0.18, 0.1, 0.01, 0.014);
          p.disc(look.ink, -0.1 + (i % 2) * 0.2, -0.55 + Math.floor(i / 2) * 0.13, 0.014);
        }
        p.line(look.ink, 0.05, [0, -0.64], [0, -0.7]);
        p.form(garden.plum, (c) => {
          c.moveTo(-0.21, -0.68);
          c.bezierCurveTo(-0.21, -1.02, 0.23, -1.02, 0.23, -0.68);
          c.closePath();
        });
        face(p, garden, 0.04, -0.82, 0.13, garden.plum, { gaze: 1.6 });
        antenna(p, garden, 0, -0.93, 0.1, gold);
        tube(p, metal, [[0.22, -0.48], [0.44, -0.54], [0.5, -0.3]]);
        p.poly(metal, [[0.44, -0.32], [0.56, -0.32], [0.5, -0.02]]);
        tube(p, metal, [[0.22, -0.4], [0.5, -0.62], [0.7, -0.48]]);
        claw(p, garden, 0.7, -0.48, 1.4);
        for (const [x, y] of [[0.72, -0.28], [0.69, -0.18], [0.73, -0.08]]) p.ball(gold, x, y, 0.018, 0.026, 0, 0.01);
      });
    },
  },
];

/** The sun panel and the pump. The current comes from here. */
function station(pen: Pen, garden: Garden, k: number) {
  const { look, metal, blue, gold, red, green, cream } = garden;
  pen.line(look.ink, 0.07, [-0.24, 0.02], [-0.24, -0.6]);
  pen.line(metal, 0.04, [-0.24, 0.02], [-0.24, -0.6]);
  pen.at(-0.24, -0.78, 1, (p) => {
    p.poly(metal, [[-0.38, 0.24], [0.26, 0.24], [0.4, -0.24], [-0.24, -0.24]]);
    const cell = deep(look, blue, 0.35);
    for (let j = 0; j < 3; j++) for (let i = 0; i < 4; i++) {
      const [x, y] = [-0.355 + i * 0.156 + (2 - j) * 0.046, -0.215 + j * 0.146];
      p.facet((i + j) % 4 === 1 ? light(look, cell, 0.35) : cell, [x + 0.042, y], [x + 0.184, y], [x + 0.142, y + 0.132], [x, y + 0.132]);
    }
  }, -0.12);
  // Pump
  pen.box(red, 0.12, -0.5, 0.42, 0.5, 0.05);
  pen.ball(cream, 0.33, -0.34, 0.12);
  pen.line(red, 0.026, [0.33, -0.34], polar(0.085, -2.2 + k * 0.7, 0.33, -0.34));
  pen.disc(look.ink, 0.33, -0.34, 0.02);
  for (const [i, color] of [green, gold, red].entries()) {
    if (i !== 2) pen.disc(withAlpha(color, 0.35), 0.22 + i * 0.11, -0.13, 0.06);
    pen.ball(color, 0.22 + i * 0.11, -0.13, 0.034);
  }
  pen.limb(metal, [[0.33, -0.5], [0.33, -0.6], [0.44, -0.68]], [0.026, 0.026, 0.026]);
  pen.ball(gold, 0.46, -0.69, 0.045);
}

const DOWN = 1.62;

/** Depth of the soil, then of the path with the cables */
const SOIL = 0.24;

const PATH = 0.2;

// scheme-mode: semantic
export const robotGardenerRows: PatternGenerator = {
  name: 'robot-gardener-rows',
  displayName: 'Robot Gardener Rows',
  description:
    'Robots tend a vegetable garden: one has a watering can for a head, one sings to the beans, one is in love with a scarecrow made of pans, and moles ride along. Cables and hoses join them all to a small sun panel.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const robotSize = getParam(options, paramDefs, 'robotSize');
    const wiring = getParam(options, paramDefs, 'wiring');
    const harvest = getParam(options, paramDefs, 'harvest');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.218, 56);
    const scene = rolls(forkRand(rand), 10);
    const deck = forkRand(rand);
    const actAt = forkPlaces(rand);
    const rootAt = forkPlaces(rand);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.024);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const at = (hue: number, level: number) => near(look, hue, level);

    const green = at(140, 0.5);
    const garden: Garden = {
      look,
      red: at(6, 0.52),
      orange: lerpColor(at(10, 0.6), at(44, 0.74), single ? 0.5 : 0.42),
      gold: at(46, 0.78),
      green,
      lime: lerpColor(light(look, green, 0.3), at(46, 0.78), single ? 0.4 : 0.24),
      dark: deep(look, green, 0.5),
      blue: at(208, 0.52),
      pink: at(345, 0.72),
      plum: at(285, 0.46),
      metal: lerpColor(ink, pale, 0.68),
      cream: night ? lerpColor(pale, ink, 0.08) : pale,
      soil: night ? toned(look, at(24, 0.4), 0.28) : at(22, 0.3),
      wood: lerpColor(at(28, 0.5), at(10, 0.42), 0.4),
      ripe: harvest,
    };
    const skies = [at(205, 0.7), at(50, 0.8), at(140, 0.7), at(345, 0.74)].map((color) => (night ? toned(look, lerpColor(bg, color, 0.4), 0.15) : lerpColor(lerpColor(bg, pale, 0.4), color, single ? 0.12 : 0.36)));
    const board = night ? toned(look, lerpColor(bg, green, 0.6), 0.22) : deep(look, at(150, 0.42), 0.34);
    const wires = [garden.gold, garden.red, light(look, garden.blue, 0.3)];

    const shuffle = <T,>(list: readonly T[]) => list.map((item) => ({ item, order: deck() })).sort((a, b) => a.order - b.order).map(({ item }) => item);
    const kinds = shuffle(Object.keys(PLANTS) as (keyof typeof PLANTS)[]);
    // Acts, with a bit of vegetable in between and a sun panel after every fourth
    const programme: { wide: number; act?: Act; plant?: keyof typeof PLANTS }[] = shuffle(ACTS).flatMap((act, i) => [
      { wide: act.wide, act },
      ...(i % 4 === 1 ? [{ wide: 1.2 }] : [{ wide: 0.62, plant: nth(kinds, i) }]),
    ]);
    const total = programme.reduce((sum, { wide }) => sum + wide, 0);

    const cable = (p: Pen, color: string, points: readonly Dot[], wide = 0.034) => {
      p.stroke(deep(look, color, 0.7), wide + 0.026, (c) => {
        c.moveTo(...points[0]);
        for (let i = 1; i < points.length - 1; i++) c.arcTo(...points[i], ...points[i + 1], 0.06);
        c.lineTo(...points[points.length - 1]);
      });
      p.stroke(color, wide, (c) => {
        c.moveTo(...points[0]);
        for (let i = 1; i < points.length - 1; i++) c.arcTo(...points[i], ...points[i + 1], 0.06);
        c.lineTo(...points[points.length - 1]);
      });
    };
    const drop = (scene[0] - 0.5) * DOWN;
    for (let row = Math.floor((-halfY - drop) / DOWN); (row - 0.95) * DOWN + drop < halfY; row++) {
      const y = row * DOWN + drop;
      const sky = nth(skies, row + scene[1] * 4);
      const [left, wide] = [-halfX - 0.1, halfX * 2 + 0.2];
      pen.flat(sky, left, y - DOWN + SOIL + PATH - 0.02, wide, DOWN);
      // Hedge far behind
      const hedge = night ? toned(look, lerpColor(sky, green, 0.5), 0.2) : lerpColor(sky, green, 0.26);
      ctx.fillStyle = hedge;
      ctx.beginPath();
      for (let i = Math.floor(left / 0.4) - 1; i * 0.4 < halfX + 0.4; i++) {
        const [r, dy] = [0.24 + rootAt(row, i, 1)() * 0.08, 0.26];
        ctx.moveTo(i * 0.4 + r, y - dy);
        ctx.arc(i * 0.4, y - dy, r, 0, TAU);
      }
      ctx.rect(left, y - 0.3, wide, 0.32);
      ctx.fill();

      // Soil with roots, stones and worms
      pen.flat(garden.soil, left, y, wide, SOIL);
      pen.line(deep(look, garden.soil, 0.4), 0.03, [left, y], [left + wide, y]);
      for (let i = Math.floor(left / 0.3) - 1; i * 0.3 < halfX + 0.3; i++) {
        const own = rolls(rootAt(row, i), 4);
        const x = (i + own[0]) * 0.3;
        pen.disc(own[2] < 0.5 ? light(look, garden.soil, 0.24) : deep(look, garden.soil, 0.36), x, y + 0.08 + own[1] * 0.12, 0.018 + own[3] * 0.02, 0.014 + own[3] * 0.012);
      }
      // The path is a circuit board
      const track_ = y + SOIL;
      pen.flat(board, left, track_, wide, PATH);
      pen.line(deep(look, board, 0.4), 0.024, [left, track_], [left + wide, track_]);
      const lanes = [track_ + 0.055, track_ + 0.105, track_ + 0.155];
      const many = 1 + Math.round(wiring * 2);
      for (let k = 0; k < many; k++) pen.line(deep(look, wires[k], 0.7), 0.05, [left, lanes[k]], [left + wide, lanes[k]]);
      for (let k = 0; k < many; k++) pen.line(wires[k], 0.026, [left, lanes[k]], [left + wide, lanes[k]]);

      const start = -(((((row * 0.382 + scene[2]) % 1) + 1) % 1) * total);
      const visit: { x: number; key: number; i: number }[] = [];
      for (let lap = Math.floor((-halfX - 2 - start) / total); start + lap * total < halfX + 2; lap++) {
        let x = start + lap * total;
        programme.forEach((part, i) => {
          const middle = x + part.wide / 2;
          x += part.wide;
          if (Math.abs(middle) - part.wide * 0.7 < halfX) visit.push({ x: middle, key: lap * programme.length + i, i });
        });
      }
      // Cables that come from the row above go behind everything
      for (const { x, i } of visit) if (!programme[i].act && !programme[i].plant) {
        cable(pen, wires[0], [[x + 0.33, y - DOWN + SOIL + 0.06], [x + 0.33, y - 0.4]]);
        pen.ball(wires[0], x + 0.33, y - DOWN + SOIL + 0.055, 0.045);
      }
      for (const { x, key, i } of visit) {
        const { act, plant } = programme[i];
        const own = rolls(actAt(row, key), 10);
        const mirror = act !== undefined && own[0] < 0.5;
        pen.at(x, y, 1, (p) => {
          if (plant) PLANTS[plant](p, garden, key + 9);
          else if (!act) station(p, garden, own[1] * 3);
          else act.draw(p, garden, (rx, draw, turned = false) => p.at(rx, 0, robotSize, draw, 0, turned), own);
        }, 0, mirror);
        if (plant) {
          if (own[2] < harvest * 0.5) pen.at(x + 0.02, y + SOIL + PATH - 0.02, 0.6, (p) => { // Crate at the edge of the path
            for (let k = 0; k < 5; k++) p.ball(nth([garden.red, garden.orange, garden.gold, garden.lime], k + key), -0.2 + k * 0.1, -0.28 - (k % 2) * 0.05, 0.09);
            p.box(garden.wood, -0.3, -0.26, 0.6, 0.26, 0.02);
            for (const dy of [-0.18, -0.09]) p.line(deep(look, garden.wood, 0.45), 0.02, [-0.28, dy], [0.28, dy]);
          });
          else if (own[3] < 0.4) mole(pen, garden, x + 0.3, y + 0.03, 0.3, null, own[4] < 0.5);
          continue;
        }
        const side = mirror ? -1 : 1;
        const feed = x + (act ? act.plug * side : 0.33);
        const lane = act ? Math.min(many - 1, Math.floor(own[5] * 2)) : 0;
        // From the lane up through the soil to a socket behind the robot
        if (act) {
          const way = side * (act.plug < 0 ? 1 : -1);
          const back = feed - way * 0.27;
          if (act.flies) {
            pen.box(garden.metal, feed - 0.18, y - 0.05, 0.36, 0.06, 0.02);
            cable(pen, wires[lane], [[feed, lanes[lane]], [feed, y - 0.01]]);
            pen.ball(wires[lane], feed, lanes[lane], 0.038);
          } else for (const [k, up, more] of [[lane, 0.11, 0], [2, 0.24, 0.1]]) {
            if (more > 0 && (many < 3 || own[6] > wiring * 1.1)) continue;
            const from = back - way * more;
            cable(pen, wires[k], [[from, lanes[k]], [from, y - up], [feed - way * 0.19, y - up]]);
            pen.ball(wires[k], from, lanes[k], 0.038);
            pen.box(ink, feed - way * 0.17 - 0.04, y - up - 0.042, 0.08, 0.084, 0.02, 0);
          }
        } else {
          for (const [k, dx] of [[0, 0], [1, 0.11], [2, -0.11]]) if (k < many) {
            cable(pen, wires[k], [[x + 0.33 + dx, y - 0.03], [x + 0.33 + dx, lanes[k]]]);
            pen.ball(wires[k], x + 0.33 + dx, lanes[k], 0.042);
          }
        }
        // Sockets with a lamp
        if (own[7] < wiring) {
          const spot = x + (own[8] - 0.5) * 0.5;
          const lamp = nth([garden.green, garden.gold, garden.red], key);
          pen.box(garden.cream, spot - 0.09, track_ + 0.03, 0.18, 0.14, 0.03);
          for (const dx of [-0.045, 0]) pen.disc(ink, spot + dx, track_ + 0.1, 0.014, 0.024);
          pen.disc(withAlpha(lamp, 0.4), spot + 0.05, track_ + 0.1, 0.045);
          pen.disc(lamp, spot + 0.05, track_ + 0.1, 0.022);
        }
      }
    }
    ctx.restore();
  },
};
