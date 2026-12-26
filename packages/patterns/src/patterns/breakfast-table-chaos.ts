import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tableSize', label: 'Table Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'mishaps', label: 'Mishaps', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'family', label: 'Family', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── Animals ─────────

interface Tones {
  floor: string;
  tile: string;
  shade: string;
  wood: string;
  white: string;
  china: string;
  rim: string;
  line: string;
  silver: string;
  yolk: string;
  toast: string;
  jam: string;
  milk: string;
  tea: string;
  green: string;
  cloths: readonly string[];
}

// ── Things on the table, all seen from above ─────────

const plate = (pen: Pen, tones: Tones, x: number, y: number, r: number, band?: string) => {
  pen.disc(tones.shade, x + 0.02, y + 0.03, r);
  pen.ball(tones.china, x, y, r);
  if (band) pen.arc(band, r * 0.1, x, y, r * 0.84, 0, TAU);
  pen.arc(tones.rim, 0.016, x, y, r * 0.66, 0, TAU);
};

const cup = (pen: Pen, tones: Tones, x: number, y: number, color: string, drink: string, turn = 0) => pen.at(x, y, 1, (p) => {
  p.disc(tones.shade, 0.015, 0.025, 0.125);
  p.arc(color, 0.035, 0.13, 0, 0.05, -1.6, 1.6);
  p.ball(color, 0, 0, 0.12);
  p.disc(drink, 0, 0, 0.09);
  p.arc(light(pen.look, drink, 0.5), 0.014, 0, 0, 0.06, 3.4, 4.6);
}, turn);

const friedEgg = (pen: Pen, tones: Tones, x: number, y: number, s: number, turn = 0) => pen.at(x, y, s, (p) => {
  p.blob(tones.white, [[-0.16, -0.06], [-0.04, -0.14], [0.12, -0.12], [0.17, 0.02], [0.08, 0.13], [-0.06, 0.1], [-0.15, 0.08]], 0.012);
  p.disc(tones.yolk, 0.0, -0.01, 0.065);
  p.disc(light(pen.look, tones.yolk, 0.6), -0.02, -0.03, 0.018);
}, turn);

const toastSlice = (pen: Pen, tones: Tones, x: number, y: number, s: number, turn: number, top?: string) => pen.at(x, y, s, (p) => {
  const shape = (k: number) => (c: Ctx) => {
    c.moveTo(-0.13 * k, 0.15 * k);
    c.lineTo(0.13 * k, 0.15 * k);
    c.lineTo(0.13 * k, -0.02 * k);
    c.bezierCurveTo(0.22 * k, -0.18 * k, -0.22 * k, -0.18 * k, -0.13 * k, -0.02 * k);
    c.closePath();
  };
  p.at(0.02, 0.025, 1, (q) => q.form(tones.shade, shape(1.02), 0));
  p.form(deep(pen.look, tones.toast, 0.3), shape(1));
  p.form(top ?? light(pen.look, tones.toast, 0.4), shape(0.76), 0);
}, turn);

const spoon = (pen: Pen, tones: Tones, from: Dot, to: Dot) => {
  pen.line(deep(pen.look, tones.silver, 0.4), 0.05, from, to);
  pen.line(tones.silver, 0.03, from, to);
  pen.ball(tones.silver, to[0], to[1], 0.045, 0.065, Math.atan2(to[1] - from[1], to[0] - from[0]) + Math.PI / 2);
};
const knife = (pen: Pen, tones: Tones, from: Dot, to: Dot) => {
  const mid = between(from, to, 0.42);
  pen.line(deep(pen.look, tones.silver, 0.4), 0.075, mid, to);
  pen.line(tones.silver, 0.05, mid, to);
  pen.line(tones.wood, 0.06, from, mid);
};
const fork = (pen: Pen, tones: Tones, from: Dot, to: Dot) => pen.at(to[0], to[1], 1, (p) => {
  const long = Math.hypot(from[0] - to[0], from[1] - to[1]);
  p.line(tones.silver, 0.03, [0, 0.1], [0, long]);
  for (const x of [-0.035, 0, 0.035]) p.line(tones.silver, 0.018, [x, 0.08], [x, -0.03]);
  p.line(tones.silver, 0.03, [-0.035, 0.08], [0.035, 0.08]);
}, Math.atan2(from[1] - to[1], from[0] - to[0]) - Math.PI / 2);

/** A shiny pool: flat, a light edge and one highlight */
const puddle = (pen: Pen, color: string, points: readonly Dot[]) => {
  pen.blob(deep(pen.look, color, 0.16), points.map(([x, y]): Dot => [x + 0.012, y + 0.02]), 0);
  pen.blob(color, points, 0);
};

const bowl = (pen: Pen, tones: Tones, x: number, y: number, r: number, color: string, inside: string) => {
  pen.disc(tones.shade, x + 0.02, y + 0.03, r);
  pen.ball(color, x, y, r);
  pen.disc(inside, x, y, r * 0.8);
};
const RINGS: readonly Dot[] = [[-0.08, -0.04], [0.05, -0.09], [0.1, 0.03], [-0.02, 0.07], [-0.1, 0.06], [0.0, -0.01]];
const ring = (pen: Pen, color: string, x: number, y: number) => pen.arc(color, 0.022, x, y, 0.026, 0, TAU);

// ── People from above. The table lies in the direction of minus y. ─────────

interface Sitter {
  skin: string;
  hair: string;
  top: string;
  trim: string;
  cloth: number;
  style: number;
  size: number;
}

const HAIRS = 8;

function drawBody(pen: Pen, tones: Tones, { top, trim, cloth }: Sitter, chair: string) {
  pen.box(tones.shade, -0.3, -0.06, 0.64, 0.42, 0.1, 0);
  pen.box(chair, -0.32, -0.12, 0.64, 0.42, 0.1);
  pen.box(deep(pen.look, chair, 0.24), -0.34, 0.22, 0.68, 0.12, 0.06);
  const shoulders = (c: Ctx) => c.ellipse(0, 0.02, 0.34, 0.17, 0, 0, TAU);
  pen.form(top, shoulders);
  if (cloth) pen.clip(shoulders, () => {
    if (cloth === 1) for (const x of [-0.27, -0.16, -0.05, 0.06, 0.17, 0.28]) pen.flat(trim, x - 0.02, -0.3, 0.04, 0.6);
    else if (cloth === 2) for (const [x, y] of [[-0.24, 0.02], [-0.14, 0.1], [0.14, 0.1], [0.24, 0.02], [-0.16, -0.06], [0.16, -0.06], [0, 0.14]]) pen.disc(trim, x, y, 0.026);
    else for (const y of [-0.08, 0.06]) pen.flat(trim, -0.4, y, 0.8, 0.05);
  });
}

function drawArms(pen: Pen, { skin, top }: Sitter, hands: readonly [Dot, Dot]) {
  hands.forEach(([hx, hy], i) => {
    const s = i ? 1 : -1;
    const from: Dot = [s * 0.28, -0.02];
    const mid: Dot = [mix(from[0], hx, 0.5) + s * 0.1, mix(from[1], hy, 0.5)];
    pen.limb(skin, [from, mid, [hx, hy]], [0.05, 0.045, 0.035]);
    pen.limb(top, [from, mid, between(mid, [hx, hy], 0.35)], [0.075, 0.062, 0.055]);
    // Hand with a thumb and fingers
    const a = Math.atan2(hy - mid[1], hx - mid[0]);
    for (const k of [-0.5, 0, 0.5]) pen.limb(skin, [[hx, hy], polar(0.085, a + k * 0.8, hx, hy)], [0.026, 0.02]);
    pen.limb(skin, [[hx, hy], polar(0.07, a - s * 1.5, hx, hy)], [0.026, 0.02]);
    pen.ball(skin, hx, hy, 0.045, 0.045, 0, 0);
  });
}

function drawTop(pen: Pen, { skin, hair, style }: Sitter, trim: string, at: Dot = [0, -0.05], turn = 0) {
  pen.at(at[0], at[1], 1, (p) => {
    const lock = deep(p.look, hair, 0.24);
    for (const s of [-1, 1]) p.ball(skin, s * 0.185, -0.01, 0.035, 0.05);
    p.ball(skin, 0, -0.19, 0.035, 0.045);
    p.ball(skin, 0, -0.02, 0.185, 0.19);
    if (style === 6) {
      // Only a wreath is left
      p.arc(hair, 0.06, 0, 0, 0.165, -0.1, Math.PI + 0.1);
      p.disc(light(p.look, skin, 0.4), -0.05, -0.07, 0.045, 0.03);
      return;
    }
    if (style === 3) for (const s of [-1, 1]) {
      p.limb(hair, [[s * 0.15, 0.06], [s * 0.27, 0.13], [s * 0.3, 0.27]], [0.055, 0.05, 0.02]);
      p.ball(trim, s * 0.285, 0.18, 0.04);
    }
    if (style === 4) {
      for (let i = 0; i < 9; i++) p.ball(hair, ...polar(0.15, (i * TAU) / 9 + 0.2, 0, 0.02), 0.075);
      p.disc(hair, 0, 0.02, 0.15);
      return;
    }
    p.form(hair, (c) => {
      c.ellipse(0, 0.015, 0.19, 0.18, 0, Math.PI * 1.06, Math.PI * 1.94, true);
      c.quadraticCurveTo(0.1, -0.15, 0, -0.1);
      c.quadraticCurveTo(-0.1, -0.15, -0.181, -0.02);
      c.closePath();
    });
    if (style === 0) p.curve(lock, 0.02, [[0.03, -0.1], [0.05, 0.02], [0.02, 0.13]]);
    else if (style === 1) {
      p.ball(hair, 0, 0.1, 0.095);
      p.arc(lock, 0.018, 0, 0.1, 0.05, 0.4, 4.4);
    } else if (style === 2) {
      for (const [x, y] of [[-0.1, 0], [0, 0.03], [0.1, 0]]) p.line(lock, 0.018, [x * 0.3, -0.02], [x, y + 0.12]);
    } else if (style === 5) {
      // Curl papers
      for (const [x, y] of [[-0.1, -0.03], [0, -0.04], [0.1, -0.03], [-0.06, 0.08], [0.06, 0.08]]) p.box(trim, x - 0.045, y - 0.03, 0.09, 0.06, 0.025);
    } else if (style === 7) {
      // Has just got up
      for (const a of [0.3, 0.9, 1.5, 2.1, 2.8]) p.poly(hair, [polar(0.15, a - 0.2), polar(0.27, a), polar(0.15, a + 0.2)]);
      p.disc(hair, 0, 0.02, 0.15);
    }
  }, turn);
}

// ── What happens in front of a chair. One is about 0.9 wide and 0.75 deep. ─────────

interface Place {
  things: (pen: Pen, tones: Tones, a: string, b: string) => void;
  hands: readonly [Dot, Dot];
  /** What the hands hold, drawn below the fingers */
  held?: (pen: Pen, tones: Tones, a: string, b: string) => void;
  after?: (pen: Pen, tones: Tones) => void;
  head?: Dot;
  turn?: number;
}

const CALM: readonly Place[] = [
  {
    things: (pen, tones, a, b) => {
      plate(pen, tones, 0, -0.5, 0.24, a);
      friedEgg(pen, tones, -0.05, -0.53, 0.9);
      for (const y of [-0.42, -0.38]) pen.curve(tones.jam, 0.03, [[-0.02, y], [0.06, y - 0.03], [0.14, y]]);
      cup(pen, tones, 0.36, -0.68, b, tones.tea);
    },
    hands: [[-0.28, -0.36], [0.27, -0.36]],
    held: (pen, tones) => {
      fork(pen, tones, [-0.29, -0.32], [-0.16, -0.52]);
      knife(pen, tones, [0.29, -0.28], [0.14, -0.5]);
    },
  },
  {
    things: (pen, tones, a, b) => {
      plate(pen, tones, 0.02, -0.52, 0.23, b);
      toastSlice(pen, tones, -0.02, -0.52, 0.9, -0.4, tones.jam);
      cup(pen, tones, -0.34, -0.66, a, tones.milk, 3);
    },
    hands: [[-0.2, -0.5], [0.2, -0.42]],
  },
];

const MISHAPS: readonly Place[] = [
  {
    // The milk is on its way to the edge and has already arrived
    things: (pen, tones, a, b) => {
      plate(pen, tones, -0.3, -0.44, 0.15, b);
      puddle(pen, tones.milk, [[0.0, -0.76], [0.16, -0.7], [0.3, -0.56], [0.36, -0.34], [0.46, -0.2], [0.43, 0.02], [0.33, 0.04], [0.29, -0.16], [0.12, -0.28], [0.02, -0.44], [-0.1, -0.62]]);
      for (const [x, y, r] of [[0.4, 0.13, 0.04], [0.36, 0.24, 0.028]]) pen.disc(tones.milk, x, y, r, r * 1.3);
      pen.curve(light(pen.look, tones.milk, 0.9), 0.022, [[0.08, -0.6], [0.2, -0.48], [0.26, -0.36]]);
      pen.at(-0.12, -0.78, 1, (p) => {
        p.box(tones.shade, -0.26, -0.09, 0.4, 0.26, 0.08, 0);
        p.box(a, -0.28, -0.12, 0.38, 0.25, 0.09);
        p.arc(a, 0.045, -0.1, -0.14, 0.09, Math.PI, TAU);
        p.poly(a, [[0.08, -0.1], [0.2, 0.0], [0.08, 0.1]]);
        p.flat(light(pen.look, a, 0.5), -0.2, -0.05, 0.2, 0.05, 0.02);
      }, 0.5);
    },
    hands: [[-0.42, -0.2], [0.2, -0.52]],
  },
  {
    // The telephone is buttered on both sides
    things: (pen, tones, a, b) => {
      toastSlice(pen, tones, 0.34, -0.64, 0.86, 0.3);
      cup(pen, tones, -0.36, -0.68, b, tones.tea, 2.6);
      pen.at(-0.03, -0.5, 1, (p) => {
        p.box(tones.shade, -0.115, -0.17, 0.27, 0.42, 0.04, 0);
        p.box(tones.line, -0.14, -0.21, 0.27, 0.42, 0.045);
        p.flat(near(p.look, 205, 0.68), -0.112, -0.17, 0.214, 0.33, 0.02);
        for (const [x, y, k] of [[-0.06, -0.12, 0], [0.04, -0.12, 1], [-0.06, -0.03, 1], [0.04, 0.12, 0]]) p.flat(k ? a : tones.white, x - 0.03, y - 0.03, 0.06, 0.06, 0.015);
        puddle(p, tones.yolk, [[-0.06, -0.06], [0.05, -0.1], [0.11, 0.0], [0.05, 0.05], [0.07, 0.13], [-0.03, 0.1], [-0.09, 0.03]]);
        p.disc(light(p.look, tones.yolk, 0.7), 0.02, -0.04, 0.04, 0.02);
      }, -0.14);
    },
    hands: [[-0.17, -0.42], [0.25, -0.36]],
    held: (pen, tones) => knife(pen, tones, [0.29, -0.3], [0.05, -0.47]),
  },
  {
    // The homework: finished, and now with jam
    things: (pen, tones, a) => {
      pen.at(-0.02, -0.52, 1, (p) => {
        p.flat(tones.shade, -0.2, -0.23, 0.46, 0.54);
        p.box(tones.white, -0.23, -0.27, 0.46, 0.54, 0.01);
        for (let i = 0; i < 6; i++) p.flat(near(p.look, 210, 0.62), -0.19, -0.21 + i * 0.075, i % 3 === 2 ? 0.2 : 0.36, 0.018);
        p.poly(near(p.look, 30, 0.62), [[-0.14, 0.23], [0.0, 0.23], [-0.07, 0.12]], 0.012);
        puddle(p, tones.jam, [[0.02, -0.2], [0.17, -0.22], [0.24, -0.08], [0.15, 0.03], [0.17, 0.16], [0.04, 0.12], [-0.04, 0.0], [-0.05, -0.12]]);
        p.disc(light(p.look, tones.jam, 0.5), 0.05, -0.12, 0.035, 0.02, -0.4);
        for (const [x, y] of [[0.12, -0.04], [0.06, 0.05], [0.16, -0.14]]) p.disc(deep(p.look, tones.jam, 0.3), x, y, 0.022);
      }, 0.12);
      pen.at(0.32, -0.76, 1, (p) => {
        p.box(tones.jam, -0.14, -0.11, 0.24, 0.22, 0.05);
        p.box(tones.white, -0.09, -0.11, 0.1, 0.22, 0, 0);
        p.box(a, 0.08, -0.12, 0.07, 0.24, 0.02);
      }, 2.5);
    },
    hands: [[-0.17, -0.1], [0.27, -0.32]],
    held: (pen, tones) => pen.line(tones.yolk, 0.035, [0.34, -0.26], [0.18, -0.44]),
  },
  {
    // Asleep next to the bowl
    things: (pen, tones, a, b) => {
      bowl(pen, tones, 0.3, -0.62, 0.2, a, tones.milk);
      for (const [x, y] of RINGS) ring(pen, tones.toast, 0.3 + x, -0.62 + y);
      pen.at(-0.24, -0.74, 1, (p) => {
        p.box(tones.shade, -0.16, -0.12, 0.38, 0.3, 0.02, 0);
        p.box(b, -0.18, -0.15, 0.38, 0.3, 0.02);
        p.disc(tones.white, 0, 0, 0.09);
        ring(p, b, 0, 0);
      }, -0.4);
      for (const [x, y] of [[0.06, -0.82], [0.02, -0.66], [0.1, -0.52], [-0.02, -0.9], [0.14, -0.86]]) ring(pen, tones.toast, x, y);
    },
    hands: [[0.16, -0.36], [-0.16, -0.3]],
    head: [0, -0.34], turn: 0.5,
  },
  {
    // The tea is long over the brim
    things: (pen, tones, a, b) => {
      puddle(pen, tones.tea, [[-0.36, -0.62], [-0.2, -0.78], [0.02, -0.72], [0.08, -0.5], [-0.02, -0.36], [-0.08, -0.16], [-0.17, -0.14], [-0.2, -0.36], [-0.36, -0.46]]);
      cup(pen, tones, -0.14, -0.56, b, tones.tea, 2.4);
      for (const [x, y] of [[0.34, -0.84], [0.42, -0.72]]) toastSlice(pen, tones, x, y, 0.6, 0.6);
      pen.at(0.24, -0.5, 1, (p) => {
        p.disc(tones.shade, 0.03, 0.04, 0.2);
        p.limb(a, [[-0.12, -0.02], [-0.24, -0.05], [-0.33, -0.02]], [0.06, 0.04, 0.03]);
        p.arc(a, 0.045, 0.2, 0, 0.08, -1.5, 1.5);
        p.ball(a, 0, 0, 0.19);
        p.ball(light(p.look, a, 0.3), 0, 0, 0.1);
        p.ball(tones.white, 0, 0, 0.032);
      }, -0.1);
    },
    hands: [[-0.36, -0.2], [0.46, -0.44]],
  },
  {
    // Pancakes, and the syrup is never enough
    things: (pen, tones, a) => {
      plate(pen, tones, -0.04, -0.54, 0.25, a);
      for (const [x, y] of [[0.02, -0.51], [-0.02, -0.54], [-0.05, -0.57]]) pen.ball(tones.toast, x, y, 0.16);
      puddle(pen, deep(pen.look, tones.tea, 0.1), [[-0.14, -0.64], [0.02, -0.66], [0.08, -0.55], [0.04, -0.4], [0.02, -0.22], [-0.05, -0.2], [-0.06, -0.42], [-0.16, -0.5]]);
      pen.box(tones.yolk, -0.1, -0.62, 0.1, 0.09, 0.015);
      pen.disc(tones.jam, 0.36, -0.7, 0.07);
      pen.disc(tones.jam, 0.42, -0.58, 0.06);
    },
    hands: [[-0.33, -0.44], [0.3, -0.4]],
    held: (pen, tones) => fork(pen, tones, [0.32, -0.34], [0.1, -0.52]),
  },
];

/** Two children and one egg */
const DUEL = (pen: Pen, tones: Tones, a: string) => {
  pen.disc(tones.shade, 0.02, -0.6, 0.15);
  pen.ball(a, 0, -0.62, 0.145);
  pen.ball(tones.china, 0, -0.63, 0.1, 0.115);
  pen.disc(tones.yolk, 0, -0.64, 0.055);
  for (const [x, y] of [[-0.12, -0.84], [0.0, -0.88], [0.12, -0.84]]) pen.line(tones.yolk, 0.028, [x * 0.8, y + 0.06], [x * 1.2, y - 0.03]);
  for (const s of [-1, 1]) spoon(pen, tones, [s * 0.32, -0.42], [-s * 0.05, -0.68]);
};

/** Has everything under control */
function drawBaby(pen: Pen, tones: Tones, sitter: Sitter, chair: string, a: string, b: string) {
  const { skin, hair } = sitter;
  pen.box(tones.shade, -0.29, -0.2, 0.62, 0.62, 0.16, 0);
  pen.box(chair, -0.31, -0.24, 0.62, 0.62, 0.16);
  pen.ball(a, 0, -0.03, 0.22, 0.16);
  for (const s of [-1, 1]) pen.limb(skin, s < 0 ? [[-0.18, -0.06], [-0.32, -0.12], [-0.34, -0.3]] : [[0.18, -0.06], [0.3, -0.16], [0.22, -0.32]], [0.05, 0.045, 0.045]);
  pen.box(tones.white, -0.38, -0.62, 0.76, 0.3, 0.1);
  bowl(pen, tones, -0.02, -0.48, 0.12, b, tones.yolk);
  spoon(pen, tones, [-0.34, -0.3], [-0.4, -0.54]);
  // Looks straight up to us
  pen.at(0, 0.1, 0.23, (p) => {
    for (const s of [-1, 1]) p.ball(skin, s * 0.98, 0, 0.18, 0.22);
    p.ball(skin, 0, 0, 1, 0.94);
    p.curve(hair, 0.12, [[-0.12, -0.86], [0.12, -0.6], [0.26, -0.8], [0.06, -0.96]]);
    const dark = distinct(skin, [pen.look.ink, pen.look.pale], 90);
    for (const s of [-1, 1]) {
      p.disc(dark, s * 0.36, 0.04, 0.1, 0.13);
      p.disc(lerpColor(near(pen.look, 355, 0.62), skin, 0.4), s * 0.62, 0.32, 0.18, 0.13);
    }
    p.arc(dark, 0.09, 0, 0.26, 0.24, 0.3, Math.PI - 0.3);
  }, 0, false, 0.07);
  pen.poly(b, [[-0.14, 0.32], [0.14, 0.32], [0, 0.22]]);
}

// ── Animals, they were faster ─────────

function catFromAbove(pen: Pen, tones: Tones, fur: string, ham: boolean) {
  const { look } = pen;
  const dark = deep(look, fur, 0.42);
  pen.blob(tones.shade, [[-0.36, 0.06], [0, -0.12], [0.36, -0.06], [0.42, 0.18], [0, 0.24], [-0.34, 0.24]], 0);
  pen.limb(fur, [[-0.3, 0], [-0.52, 0.08], [-0.6, -0.12], [-0.5, -0.26]], [0.05, 0.045, 0.045, 0.03]);
  for (const [x, y] of [[-0.24, 0.16], [-0.2, -0.16], [0.22, 0.17], [0.24, -0.16]]) pen.limb(fur, [[x * 0.8, y * 0.5], [x + 0.06, y]], [0.05, 0.045]);
  const body: readonly Dot[] = [[-0.36, 0], [-0.24, -0.13], [0.02, -0.11], [0.26, -0.11], [0.32, 0], [0.26, 0.11], [0.02, 0.11], [-0.24, 0.13]];
  pen.blob(fur, body);
  for (const x of [-0.22, -0.1, 0.02, 0.14]) pen.line(dark, 0.032, [x, -0.09], [x + 0.02, 0.09]);
  if (ham) {
    // The ham
    pen.at(0.62, 0.02, 1, (p) => {
      p.limb(tones.white, [[0.12, 0.02], [0.3, 0.08]], [0.03, 0.03]);
      p.disc(tones.white, 0.32, 0.05, 0.036);
      p.disc(tones.white, 0.3, 0.12, 0.036);
      p.blob(near(look, 355, 0.6), [[-0.2, -0.04], [-0.06, -0.16], [0.12, -0.08], [0.16, 0.05], [0.02, 0.14], [-0.15, 0.1]]);
      p.blob(lerpColor(near(look, 355, 0.7), look.pale, 0.4), [[-0.14, -0.02], [-0.05, -0.09], [0.06, -0.03], [0.0, 0.06], [-0.11, 0.05]], 0);
    }, 0.3);
  }
  for (const s of [-1, 1]) pen.poly(fur, [[0.34, s * 0.05], [0.33, s * 0.19], [0.46, s * 0.12]]);
  pen.ball(fur, 0.42, 0, 0.13, 0.125);
  for (const s of [-1, 1]) {
    pen.arc(tones.line, 0.02, 0.47, s * 0.055, 0.028, -Math.PI / 2, Math.PI / 2);
    pen.line(tones.line, 0.012, [0.5, s * 0.06], [0.54, s * 0.2]);
  }
}

function dogFromAbove(pen: Pen, tones: Tones, fur: string, spot: string) {
  pen.blob(tones.shade, [[-0.46, 0.06], [0, -0.12], [0.44, -0.06], [0.5, 0.2], [0, 0.26], [-0.44, 0.24]], 0);
  pen.limb(fur, [[-0.4, 0], [-0.6, 0.1]], [0.05, 0.03]);
  for (const [x, y] of [[-0.28, 0.2], [-0.28, -0.2], [0.26, 0.2], [0.26, -0.2]]) pen.limb(fur, [[x, y * 0.5], [x + 0.1, y]], [0.06, 0.05]);
  const body = (c: Ctx) => traceSmooth(c, [[-0.44, 0], [-0.3, -0.16], [0.04, -0.14], [0.34, -0.14], [0.4, 0], [0.34, 0.14], [0.04, 0.14], [-0.3, 0.16]]);
  pen.form(fur, body);
  pen.clip(body, () => {
    pen.disc(spot, -0.2, -0.08, 0.16, 0.12);
    pen.disc(spot, 0.16, 0.12, 0.12, 0.08);
  });
  pen.arc(tones.jam, 0.045, 0.28, 0, 0.13, -1.2, 1.2);
  for (const s of [-1, 1]) pen.limb(spot, [[0.42, s * 0.12], [0.44, s * 0.24]], [0.05, 0.06]);
  pen.ball(fur, 0.5, 0, 0.16, 0.14);
  pen.ball(fur, 0.65, 0, 0.09, 0.075);
  pen.disc(tones.line, 0.72, 0, 0.036, 0.042);
  for (const s of [-1, 1]) pen.disc(tones.line, 0.56, s * 0.06, 0.02);
}

// ── Tables ─────────

function drawCloth(pen: Pen, trace: (c: Ctx) => void, a: string, b: string, what: number, w: number, h: number) {
  pen.form(a, trace, 0.02);
  pen.clip(trace, () => {
    if (what === 0) {
      const cross = lerpColor(a, b, 0.5);
      for (let x = -Math.ceil(w / 0.36) * 0.36; x < w; x += 0.36) pen.flat(cross, x, -h, 0.18, h * 2);
      for (let y = -Math.ceil(h / 0.36) * 0.36; y < h; y += 0.36) {
        pen.flat(cross, -w, y, w * 2, 0.18);
        for (let x = -Math.ceil(w / 0.36) * 0.36; x < w; x += 0.36) pen.flat(b, x, y, 0.18, 0.18);
      }
    } else if (what === 1) for (let x = -Math.ceil(w / 0.4) * 0.4; x < w; x += 0.4) pen.flat(b, x, -h, 0.2, h * 2);
    else if (what === 2) {
      for (let j = -Math.ceil(h / 0.24); j * 0.24 < h; j++) for (let x = -Math.ceil(w / 0.3) * 0.3 + (j % 2) * 0.15; x < w; x += 0.3) pen.disc(b, x, j * 0.24, 0.05);
    } else for (const [size, k] of [[1, 0.6], [0.86, 0]]) pen.at(0, 0, size, (p) => p.form(k ? b : a, trace, 0));
  });
}

const WIDE = 4.6;
const DOWN = 3.24;
const ROUND = 1.32;
const HALF = 1.86;
const DEEP = 0.8;

interface Slot {
  x: number;
  y: number;
  turn: number;
}

// scheme-mode: semantic — bg becomes the kitchen floor, foregrounds cloths, cups and pyjamas
export const breakfastTableChaos: PatternGenerator = {
  name: 'breakfast-table-chaos',
  displayName: 'Breakfast Table Chaos',
  description:
    'Seven in the morning, seen from above: the milk runs to the edge, the cat has the ham, father butters his telephone, two spoons fight for one egg, the homework lies under the jam, and only the baby has everything under control.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tableSize = getParam(options, paramDefs, 'tableSize');
    const mishaps = getParam(options, paramDefs, 'mishaps');
    const family = getParam(options, paramDefs, 'family');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.262, 72);
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const placeAt = forkPlaces(rand);
    const seatAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = single ? [0.4, 0.58, 0.76].map((level) => toned(look, look.brights[0], level)) : look.brights;
    const pool = (colors.length < 3 ? [...colors, ...colors, ...colors] : colors).map((color, i) => toned(look, color, 0.56 + [0, 0.12, -0.08][i % 3]));
    const floor = night ? lerpColor(near(look, 220, 0.24), bg, 0.3) : lerpColor(near(look, 38, 0.8), bg, 0.42);
    const tones: Tones = {
      floor,
      tile: lerpColor(floor, night ? pale : near(look, 30, 0.6), night ? 0.05 : 0.1),
      shade: withAlpha(ink, night ? 0.34 : 0.2),
      wood: near(look, 28, 0.5),
      white: lerpColor(pale, near(look, 44, 0.9), 0.06),
      china: lerpColor(pale, near(look, 210, 0.8), 0.12),
      rim: lerpColor(pale, ink, 0.2),
      line: ink,
      silver: lerpColor(near(look, 215, 0.7), pale, 0.36),
      yolk: near(look, 48, 0.78),
      toast: near(look, 32, 0.66),
      jam: near(look, 355, 0.46),
      milk: lerpColor(pale, near(look, 215, 0.86), 0.1),
      tea: near(look, 26, 0.48),
      green: near(look, 130, 0.54),
      cloths: pool,
    };
    const base = new Pen(ctx, look, unit, 0.013);
    base.flat(floor, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const offX = (slideX - 0.5) * WIDE;
    const offY = (slideY - 0.5) * DOWN;
    const tile = 0.78;
    for (let j = Math.floor((-halfY - offY) / tile) - 1; j * tile + offY < halfY; j++) for (let i = Math.floor((-halfX - offX) / tile) - 1; i * tile + offX < halfX; i++) if (wrap(i + j, 2)) base.flat(tones.tile, i * tile + offX, j * tile + offY, tile, tile);

    const [r0, r1] = [Math.floor((-halfY - offY - 1.9) / DOWN), Math.ceil((halfY - offY + 1.9) / DOWN)];
    for (let row = r0; row <= r1; row++) {
      const slide = offX + (wrap(row, 2) ? WIDE / 2 : 0);
      const [c0, c1] = [Math.floor((-halfX - slide - 2.4) / WIDE), Math.ceil((halfX - slide + 2.4) / WIDE)];
      for (let col = c0; col <= c1; col++) {
        const [a, b, c, d, e] = rolls(placeAt(row, col), 5);
        const long = wrap(col + row, 2) === (hue < 0.5 ? 0 : 1);
        const at = (k: number) => pool[wrap(col + row * 2 + k, pool.length)];
        base.at(slide + col * WIDE, offY + row * DOWN, tableSize, (pen) => {
          const slots: Slot[] = long
            ? [...[-0.98, 0.1, 1.18].map((x): Slot => ({ x, y: DEEP + 0.16, turn: 0 })), { x: HALF + 0.16, y: 0, turn: -Math.PI / 2 }, ...[1.18, 0.1, -0.98].map((x): Slot => ({ x, y: -DEEP - 0.16, turn: Math.PI }))]
            : Array.from({ length: 5 }, (_, i): Slot => {
              const angle = 0.5 + d * 0.6 + (i * TAU) / 5;
              const [x, y] = polar(ROUND + 0.16, angle);
              return { x, y, turn: angle - Math.PI / 2 };
            });
          const babyAt = long ? 3 : Math.floor(a * 5);
          const duelAt = long ? wrap(4 + Math.floor(b * 5), 7) : wrap(babyAt + 2 + Math.floor(b * 2), 5);
          const sitters = slots.map((_, i): Sitter => {
            const [s1, s2, s3, s4, s5, s6] = rolls(seatAt(row, col, i), 6);
            const skin = pick(look.skins, s1);
            const top = distinct(skin, [pool[Math.floor(s2 * pool.length)], ...pool, pale, ink], 80);
            const style = Math.floor(s4 * HAIRS);
            return { skin, top, hair: distinct(skin, [style === 6 || s3 < 0.16 ? lerpColor(ink, pale, 0.7) : pick(look.hairs, s3), ...look.hairs, ink], 60), trim: distinct(top, [pool[Math.floor(s5 * pool.length)], pale, ink], 70), cloth: Math.floor(s6 * 4), style, size: 1 };
          });
          const present = slots.map((_, i) => rolls(seatAt(row, col, 20 + i), 1)[0] < family);
          const chair = tones.wood;
          const inSlot = (i: number, draw: (p: Pen) => void) => pen.at(slots[i].x, slots[i].y, 1, draw, slots[i].turn);
          const twins = (i: number): readonly (readonly [number, Sitter])[] => [[-0.27, { ...sitters[i], cloth: 1 }], [0.27, { ...sitters[i], top: sitters[i].trim, trim: sitters[i].top, style: 3, cloth: 2, hair: distinct(sitters[i].skin, [look.hairs[Math.floor(c * look.hairs.length)], ...look.hairs, ink], 60) }]];

          // Under the table: chairs and bodies
          slots.forEach((_, i) => inSlot(i, (p) => {
            if (i === babyAt) return;
            if (!present[i]) {
              p.box(tones.shade, -0.3, -0.06, 0.64, 0.42, 0.1, 0);
              p.box(chair, -0.32, -0.12, 0.64, 0.42, 0.1);
              p.box(deep(look, chair, 0.24), -0.34, 0.22, 0.68, 0.12, 0.06);
            } else if (i === duelAt) for (const [x, sitter] of twins(i)) p.at(x, 0, 0.74, (q) => drawBody(q, tones, sitter, chair));
            else drawBody(p, tones, sitters[i], chair);
          }));
          // Table and cloth
          const trace = (g: Ctx) => {
            if (long) g.roundRect(-HALF, -DEEP, HALF * 2, DEEP * 2, 0.16);
            else {
              const bows = 22;
              for (let i = 0; i < bows; i++) g.arc(...polar(ROUND - 0.06, (i * TAU) / bows), 0.19, (i * TAU) / bows - 1.4, (i * TAU) / bows + 1.4);
              g.closePath();
            }
          };
          pen.at(0.05, 0.08, 1, (p) => p.form(tones.shade, trace, 0));
          const cloth = wrap(col + row * 2 + Math.floor(first * 4), 4);
          const under = lerpColor(at(0), pale, cloth === 3 ? 0.35 : 0.68);
          drawCloth(pen, trace, under, lerpColor(at(0), pale, 0.2), cloth, long ? HALF : ROUND + 0.16, long ? DEEP : ROUND + 0.16);

          // What stands and lies in front of everybody
          // The children and the baby have their own story, so nothing comes twice at one table
          const plans = slots.map((_, i) => {
            const order = i - (i > babyAt ? 1 : 0) - (i > duelAt ? 1 : 0);
            const [m] = rolls(seatAt(row, col, 40 + i), 1);
            const serial = col * 2 + row * 5 + order + Math.floor(first * 6);
            return m < mishaps ? MISHAPS[wrap(serial, MISHAPS.length)] : CALM[wrap(serial, 2)];
          });
          const shades = (i: number) => [distinct(under, [at(i + 1), at(i + 2), ...pool], 60), distinct(under, [at(i + 2), at(i + 3), ...pool], 60)] as const;
          slots.forEach((_, i) => inSlot(i, (p) => {
            if (i === babyAt) return;
            if (i === duelAt) DUEL(p, tones, shades(i)[0]);
            else plans[i].things(p, tones, ...shades(i));
          }));
          // In the middle
          const fur = [near(look, 28, 0.62), lerpColor(ink, pale, 0.5), lerpColor(near(look, 40, 0.86), pale, 0.4)][Math.floor(e * 3)];
          if (long) pen.at(-HALF + 0.2, 0.1, 0.92, (p) => catFromAbove(p, tones, fur, true), -Math.PI / 2 + 0.2);
          else pen.at(-0.12, 0.02, 0.76, (p) => catFromAbove(p, tones, fur, true), 0.4 + d * 5);
          // Arms and heads above all of it
          slots.forEach((_, i) => inSlot(i, (p) => {
            const [k1, k2] = shades(i);
            if (i === babyAt) drawBaby(p, tones, sitters[i], lerpColor(chair, pale, 0.4), k1, k2);
            else if (!present[i]) return;
            else if (i === duelAt) for (const [x, sitter] of twins(i)) p.at(x, 0, 0.74, (q) => {
              drawArms(q, sitter, x < 0 ? [[-0.3, -0.34], [-0.04, -0.62]] : [[0.04, -0.62], [0.3, -0.34]]);
              drawTop(q, sitter, sitter.trim, [0, -0.05], x < 0 ? 0.2 : -0.2);
            });
            else {
              const { held, hands, head, turn, after } = plans[i];
              held?.(p, tones, k1, k2);
              drawArms(p, sitters[i], hands);
              after?.(p, tones);
              drawTop(p, sitters[i], sitters[i].trim, head, turn ?? (b - 0.5) * 0.4);
            }
          }));
          // On the floor
          if (!long) {
            pen.at(-1.98, 0.9 - b * 0.5, 0.86, (p) => dogFromAbove(p, tones, lerpColor(near(look, 36, 0.8), pale, 0.4), near(look, 26, 0.44)), -0.7);
            toastSlice(pen, tones, -1.5, 1.32, 0.8, 0.7, tones.jam);
          } else for (const s of [0, 1]) pen.at(-2.16 + s * 0.2, 0.3 + s * 0.09, 1, (p) => {
            // Slippers without an owner
            p.box(tones.shade, -0.06, -0.14, 0.16, 0.33, 0.08, 0);
            p.box(at(2), -0.08, -0.17, 0.16, 0.33, 0.08);
            p.box(light(look, at(2), 0.5), -0.05, 0.0, 0.1, 0.13, 0.05, 0);
          }, 0.2 + s * 0.3);
          if (c < 0.6) pen.at(2.12, -1.36, 0.8, (p) => {
            // Mice have breakfast too
            const grey = near(look, 230, 0.62);
            p.curve(grey, 0.03, [[-0.14, 0], [-0.3, 0.06], [-0.4, -0.04]]);
            p.blob(grey, [[-0.16, 0], [-0.06, -0.09], [0.1, -0.06], [0.2, 0], [0.1, 0.06], [-0.06, 0.09]]);
            for (const s of [-1, 1]) p.ball(grey, 0.06, s * 0.08, 0.05);
            p.disc(tones.jam, 0.21, 0, 0.022);
            p.poly(tones.yolk, [[0.28, -0.1], [0.5, 0.02], [0.28, 0.1]]);
          }, 2.6);
        });
      }
    }
    ctx.restore();
  },
};
