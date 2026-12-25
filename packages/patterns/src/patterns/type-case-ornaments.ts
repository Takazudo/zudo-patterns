import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';


const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'caseSize', label: 'Case Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'variety', label: 'Variety', min: 0.1, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'printing', label: 'Printing', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.8 }),
];
const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Motifs shrink more slowly than the control grows, so they stay readable at its
 * far end. The backing scale is folded in here, so the oversample law is `none`.
 */
const zoomOf = (granularity: number, options: PatternOptions) => (granularity > 1 ? granularity ** 0.68 : granularity) * getOversampleScale(options);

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
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86', '#6d4430'] : tones([0.98, 0.7, 0.84]),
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
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
    ctx.fill();
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string, ...points: Dot[]) {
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
      ctx.fillStyle = deep(look, color, 0.72);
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

// ── The ornaments: one flat colour with cuts, in a square one unit wide around (0, 0) ─────────

const steelOf = ({ pale, ink }: Look) => lerpColor(pale, ink, 0.34);
const on = (r: number, turn: number, x = 0, y = 0): Dot => [x + Math.cos(turn) * r, y + Math.sin(turn) * r];
type Ornament = (pen: Pen, a: string, cut: string) => void;

/** A leaf from (x, y) along `turn`, with its vein cut out */
function cutLeaf(pen: Pen, a: string, cut: string, x: number, y: number, long: number, turn: number, wide = 0.34) {
  pen.at(x, y, long, (leaf) => {
    leaf.form(a, (c) => {
      c.moveTo(0, 0);
      c.bezierCurveTo(0.25, -wide * 1.3, 0.7, -wide, 1, 0);
      c.bezierCurveTo(0.7, wide, 0.25, wide * 1.3, 0, 0);
    }, 0);
    leaf.line(cut, 0.07, [0.16, 0], [0.76, 0]);
  }, turn);
}
const ORNAMENTS: readonly Ornament[] = [
  // Swallow
  (pen, a, cut) => {
    pen.blob(a, [[-0.42, -0.02], [-0.32, -0.13], [-0.12, -0.12], [0.12, 0.02], [0.24, 0.14], [0.02, 0.14], [-0.22, 0.12]], 0);
    pen.form(a, (c) => {
      c.moveTo(-0.16, -0.06);
      c.bezierCurveTo(-0.06, -0.34, 0.12, -0.46, 0.4, -0.46);
      c.bezierCurveTo(0.24, -0.32, 0.16, -0.16, 0.12, 0.06);
      c.closePath();
      c.moveTo(-0.14, 0.06);
      c.bezierCurveTo(-0.16, 0.24, -0.08, 0.38, 0.06, 0.48);
      c.bezierCurveTo(0.04, 0.34, 0.08, 0.22, 0.12, 0.1);
      c.closePath();
      c.moveTo(0.14, 0.06);
      c.lineTo(0.48, 0.12);
      c.lineTo(0.26, 0.16);
      c.lineTo(0.42, 0.34);
      c.lineTo(0.12, 0.14);
      c.closePath();
      c.moveTo(-0.4, -0.05);
      c.lineTo(-0.5, 0.0);
      c.lineTo(-0.39, 0.03);
      c.closePath();
    }, 0);
    pen.disc(cut, -0.31, -0.045, 0.025);
    for (const k of [0, 1, 2]) pen.curve(cut, 0.022, [[-0.02 + k * 0.06, -0.08 + k * 0.02], [0.06 + k * 0.05, -0.24 + k * 0.02], [0.2 + k * 0.03, -0.36 + k * 0.03]]);
  },
  // Rose with eight petals
  (pen, a, cut) => {
    for (let i = 0; i < 8; i++) {
      const [x, y] = on(0.3, (i / 8) * TAU);
      pen.disc(a, x, y, 0.17, 0.135, (i / 8) * TAU);
    }
    for (let i = 0; i < 8; i++) pen.line(cut, 0.024, on(0.2, (i / 8) * TAU), on(0.36, (i / 8) * TAU));
    pen.disc(cut, 0, 0, 0.16);
    pen.disc(a, 0, 0, 0.115);
    for (let i = 0; i < 6; i++) pen.disc(cut, ...on(0.06, i * 1.05), 0.018);
  },
  // Hare that runs
  (pen, a, cut) => {
    pen.blob(a, [[-0.34, 0.02], [-0.22, -0.16], [0.02, -0.15], [0.2, -0.12], [0.24, 0.04], [0.04, 0.1], [-0.16, 0.14]], 0);
    pen.ball(a, 0.3, -0.13, 0.12, 0.09, 0.3, 0);
    pen.limb(a, [[0.24, -0.18], [0.1, -0.33], [-0.08, -0.38]], [0.04, 0.045, 0.014], 0);
    pen.limb(a, [[0.28, -0.2], [0.2, -0.38], [0.06, -0.47]], [0.036, 0.04, 0.012], 0);
    pen.limb(a, [[-0.24, 0.04], [-0.3, 0.2], [-0.48, 0.3]], [0.1, 0.05, 0.028], 0);
    pen.limb(a, [[-0.16, 0.08], [-0.14, 0.24], [-0.32, 0.36]], [0.08, 0.045, 0.026], 0);
    pen.limb(a, [[0.18, 0.02], [0.34, 0.12], [0.48, 0.1]], [0.055, 0.035, 0.022], 0);
    pen.limb(a, [[0.12, 0.04], [0.26, 0.2], [0.42, 0.22]], [0.05, 0.034, 0.022], 0);
    pen.ball(a, -0.4, -0.06, 0.065, 0.055, 0, 0);
    pen.disc(cut, 0.32, -0.15, 0.021);
    pen.curve(cut, 0.024, [[-0.26, -0.02], [-0.14, 0.02], [-0.12, 0.12]]);
    for (const x of [-0.42, -0.1, 0.24]) pen.curve(a, 0.03, [[x, 0.46], [x + 0.03, 0.38], [x + 0.09, 0.34]]);
  },
  // Owl
  (pen, a, cut) => {
    pen.blob(a, [[-0.27, -0.42], [-0.12, -0.36], [0, -0.38], [0.12, -0.36], [0.27, -0.42], [0.3, -0.14], [0.3, 0.16], [0.14, 0.38], [-0.14, 0.38], [-0.3, 0.16], [-0.3, -0.14]], 0);
    for (const s of [-1, 1]) {
      pen.disc(cut, s * 0.125, -0.2, 0.105);
      pen.disc(a, s * 0.125, -0.2, 0.066);
      pen.disc(cut, s * 0.125, -0.2, 0.024);
      pen.curve(cut, 0.024, [[s * 0.22, -0.02], [s * 0.18, 0.16], [s * 0.09, 0.3]]);
      pen.limb(a, [[s * 0.1, 0.36], [s * 0.1, 0.43]], [0.03, 0.04], 0);
    }
    pen.poly(cut, [[-0.035, -0.14], [0.035, -0.14], [0, -0.06]], 0);
    for (const [x, y] of [[-0.05, 0.04], [0.05, 0.04], [0, 0.12], [-0.06, 0.2], [0.06, 0.2], [0, 0.28]]) pen.arc(cut, 0.022, x, y - 0.03, 0.036, 0.2, Math.PI - 0.2);
    pen.line(a, 0.05, [-0.42, 0.45], [0.42, 0.45]);
  },
  // Fish with scales
  (pen, a, cut) => {
    pen.blob(a, [[-0.48, 0.02], [-0.24, -0.22], [0.06, -0.2], [0.26, 0], [0.06, 0.22], [-0.24, 0.24]], 0);
    pen.poly(a, [[0.18, 0], [0.48, -0.26], [0.4, 0], [0.48, 0.26]], 0);
    pen.poly(a, [[-0.18, -0.2], [0.02, -0.36], [0.1, -0.16]], 0);
    pen.poly(a, [[-0.12, 0.2], [0.0, 0.34], [0.08, 0.16]], 0);
    pen.disc(cut, -0.33, -0.04, 0.04);
    pen.curve(cut, 0.028, [[-0.2, -0.17], [-0.15, 0], [-0.2, 0.19]]);
    for (const [x, y] of [[-0.05, -0.08], [-0.05, 0.04], [-0.05, 0.15], [0.05, -0.03], [0.05, 0.08], [0.14, 0.02]]) pen.arc(cut, 0.024, x, y, 0.05, -1.3, 1.3);
    for (const y of [-0.12, 0, 0.12]) pen.line(cut, 0.02, [0.32, y * 0.6], [0.42, y * 1.2]);
  },
  // Sun with a face
  (pen, a, cut) => {
    for (let i = 0; i < 16; i++) {
      const turn = (i / 16) * TAU;
      const far = i % 2 ? 0.4 : 0.5;
      if (i % 2) pen.curve(a, 0.05, [on(0.26, turn), on(0.33, turn + 0.08), on(far, turn - 0.03)]);
      else pen.poly(a, [on(0.25, turn - 0.16), on(far, turn), on(0.25, turn + 0.16)], 0);
    }
    pen.disc(a, 0, 0, 0.26);
    pen.arc(cut, 0.02, 0, 0, 0.215, 0, TAU);
    for (const s of [-1, 1]) pen.arc(cut, 0.026, s * 0.08, -0.03, 0.04, Math.PI * 1.1, Math.PI * 1.9);
    pen.curve(cut, 0.024, [[0, -0.02], [0.025, 0.045], [-0.01, 0.055]]);
    pen.arc(cut, 0.026, 0, 0.06, 0.075, 0.4, Math.PI - 0.4);
  },
  // Sailing ship
  (pen, a, cut) => {
    pen.form(a, (c) => {
      c.moveTo(-0.44, 0.14);
      c.lineTo(0.38, 0.14);
      c.lineTo(0.48, 0.04);
      c.lineTo(0.38, 0.3);
      c.quadraticCurveTo(0, 0.38, -0.32, 0.3);
      c.closePath();
    }, 0);
    for (const [x, y, w, h] of [[-0.2, -0.24, 0.24, 0.32], [0.09, -0.34, 0.28, 0.2], [0.09, -0.1, 0.32, 0.2]]) pen.form(a, (c) => {
      c.moveTo(x - w / 2, y);
      c.lineTo(x + w / 2, y);
      c.quadraticCurveTo(x + w * 0.68, y + h * 0.5, x + w / 2, y + h);
      c.quadraticCurveTo(x, y + h * 0.8, x - w / 2, y + h);
      c.quadraticCurveTo(x - w * 0.3, y + h * 0.5, x - w / 2, y);
    }, 0);
    for (const [x, y] of [[-0.2, -0.34], [0.09, -0.46]]) {
      pen.line(a, 0.026, [x, y], [x, 0.16]);
      pen.poly(a, [[x, y], [x - 0.13, y + 0.03], [x, y + 0.07]], 0);
    }
    pen.line(cut, 0.022, [-0.36, 0.2], [0.36, 0.2]);
    for (let i = 0; i < 5; i++) pen.disc(cut, -0.24 + i * 0.12, 0.255, 0.018);
    pen.curve(a, 0.035, [[-0.48, 0.44], [-0.36, 0.38], [-0.24, 0.44], [-0.12, 0.38], [0, 0.44], [0.12, 0.38], [0.24, 0.44], [0.36, 0.38], [0.48, 0.44]]);
  },
  // Pineapple
  (pen, a, cut) => {
    pen.disc(a, 0, 0.16, 0.22, 0.29);
    pen.clip((c) => c.ellipse(0, 0.16, 0.22, 0.29, 0, 0, TAU), () => {
      for (const k of [-0.24, -0.12, 0, 0.12, 0.24]) for (const s of [-1, 1]) pen.line(cut, 0.02, [k - 0.2 * s, -0.08], [k + 0.2 * s, 0.42]);
    });
    for (const [turn, long] of [[-1.57, 0.36], [-1.05, 0.3], [-2.09, 0.3], [-0.55, 0.26], [-2.59, 0.26]]) cutLeaf(pen, a, cut, 0, -0.1, long, turn, 0.24);
  },
  // Butterfly
  (pen, a, cut) => {
    for (const s of [-1, 1]) {
      pen.blob(a, [[s * 0.03, -0.06], [s * 0.18, -0.36], [s * 0.42, -0.42], [s * 0.48, -0.2], [s * 0.3, 0.02], [s * 0.06, 0.04]], 0);
      pen.blob(a, [[s * 0.04, 0.05], [s * 0.26, 0.04], [s * 0.36, 0.2], [s * 0.26, 0.4], [s * 0.12, 0.3]], 0);
      pen.disc(cut, s * 0.34, -0.26, 0.062);
      pen.disc(a, s * 0.34, -0.26, 0.028);
      pen.disc(cut, s * 0.23, 0.2, 0.05);
      pen.curve(cut, 0.02, [[s * 0.08, -0.05], [s * 0.16, -0.14], [s * 0.22, -0.26]]);
      pen.curve(a, 0.024, [[s * 0.01, -0.2], [s * 0.05, -0.36], [s * 0.14, -0.44]]);
    }
    pen.ball(a, 0, 0.02, 0.036, 0.26, 0, 0);
    for (const y of [0.02, 0.1, 0.18]) pen.line(cut, 0.016, [-0.03, y], [0.03, y]);
  },
  // A hand that points, as printers love it
  (pen, a, cut) => {
    pen.box(a, -0.5, -0.16, 0.16, 0.36, 0.02, 0);
    for (const y of [-0.06, 0.02, 0.1]) pen.line(cut, 0.02, [-0.46, y], [-0.38, y]);
    pen.blob(a, [[-0.3, -0.14], [-0.1, -0.2], [0.08, -0.14], [0.12, 0.06], [0.06, 0.22], [-0.16, 0.24], [-0.32, 0.18]], 0);
    pen.limb(a, [[0, -0.1], [0.24, -0.1], [0.47, -0.1]], [0.062, 0.05, 0.042], 0);
    pen.limb(a, [[-0.14, -0.14], [-0.04, -0.27], [0.1, -0.28]], [0.065, 0.052, 0.04], 0);
    for (const [y, x] of [[0.0, 0.19], [0.1, 0.17], [0.19, 0.12]]) {
      pen.limb(a, [[-0.02, y], [x, y]], [0.05, 0.048], 0);
      pen.line(cut, 0.02, [-0.03, y - 0.052], [x + 0.01, y - 0.052]);
      pen.arc(cut, 0.018, x - 0.12, y, 0.045, -1.2, 1.2);
    }
    pen.line(cut, 0.018, [0.4, -0.115], [0.45, -0.115]);
  },
  // Hot air balloon
  (pen, a, cut) => {
    pen.form(a, (c) => {
      c.moveTo(-0.09, 0.2);
      c.bezierCurveTo(-0.46, -0.06, -0.34, -0.5, 0, -0.5);
      c.bezierCurveTo(0.34, -0.5, 0.46, -0.06, 0.09, 0.2);
      c.closePath();
    }, 0);
    for (const k of [-0.2, -0.07, 0.07, 0.2]) pen.curve(cut, 0.022, [[k * 0.25, -0.47], [k * 1.25, -0.2], [k * 0.4, 0.18]]);
    pen.curve(cut, 0.03, [[-0.32, -0.12], [0, -0.06], [0.32, -0.12]]);
    for (const s of [-1, 1]) pen.line(a, 0.022, [s * 0.08, 0.2], [s * 0.065, 0.34]);
    pen.box(a, -0.09, 0.33, 0.18, 0.14, 0.02, 0);
    for (const y of [0.375, 0.42]) pen.line(cut, 0.016, [-0.07, y], [0.07, y]);
  },
  // Teapot with steam
  (pen, a, cut) => {
    pen.disc(a, -0.02, 0.12, 0.27, 0.22);
    pen.stroke(a, 0.06, (c) => c.ellipse(-0.3, 0.1, 0.12, 0.14, 0, 1.2, 5.1));
    pen.limb(a, [[0.18, 0.16], [0.34, 0.06], [0.44, -0.12]], [0.08, 0.05, 0.034], 0);
    pen.box(a, -0.18, -0.14, 0.32, 0.06, 0.03, 0);
    pen.disc(a, -0.02, -0.18, 0.05);
    pen.box(a, -0.17, 0.31, 0.3, 0.05, 0.02, 0);
    pen.curve(cut, 0.024, [[-0.24, 0.05], [-0.13, 0.0], [-0.02, 0.05], [0.09, 0.0], [0.2, 0.05]]);
    for (let i = 0; i < 5; i++) pen.disc(cut, -0.02 + Math.cos(i * 1.257) * 0.055, 0.17 + Math.sin(i * 1.257) * 0.055, 0.026);
    for (const x of [0.36, 0.46]) pen.curve(a, 0.024, [[x, -0.2], [x - 0.04, -0.29], [x + 0.02, -0.37], [x - 0.02, -0.46]]);
  },
  // Grapes
  (pen, a, cut) => {
    [[-0.2, -0.06], [0, -0.06], [0.2, -0.06], [-0.1, 0.1], [0.1, 0.1], [0, 0.26], [0, 0.42]].forEach(([x, y], i) => {
      pen.disc(a, x, y, i === 6 ? 0.07 : 0.1);
      pen.arc(cut, 0.02, x - 0.01, y - 0.01, 0.055, Math.PI, Math.PI * 1.5);
    });
    pen.curve(a, 0.034, [[0, -0.14], [0.02, -0.3], [-0.04, -0.46]]);
    cutLeaf(pen, a, cut, 0.02, -0.26, 0.42, -0.35, 0.42);
    cutLeaf(pen, a, cut, 0.0, -0.24, 0.42, Math.PI + 0.3, 0.42);
  },
  // Old key
  (pen, a, cut) => {
    for (let i = 0; i < 3; i++) {
      const [x, y] = on(0.13, (i / 3) * TAU - Math.PI / 2, 0, -0.28);
      pen.disc(a, x, y, 0.115);
      pen.disc(cut, x, y, 0.05);
    }
    pen.disc(a, 0, -0.28, 0.08);
    pen.box(a, -0.035, -0.2, 0.07, 0.66, 0.02, 0);
    pen.box(a, -0.075, -0.1, 0.15, 0.05, 0.02, 0);
    pen.box(a, 0.0, 0.22, 0.2, 0.09, 0.01, 0);
    pen.box(a, 0.0, 0.36, 0.24, 0.09, 0.01, 0);
    pen.box(cut, 0.1, 0.22, 0.03, 0.05, 0, 0);
    pen.box(cut, 0.13, 0.4, 0.03, 0.05, 0, 0);
  },
  // Elephant
  (pen, a, cut) => {
    pen.blob(a, [[-0.44, -0.02], [-0.34, -0.26], [-0.06, -0.3], [0.18, -0.24], [0.2, 0.08], [0.0, 0.16], [-0.38, 0.16]], 0);
    for (const x of [-0.34, -0.2, 0.02, 0.15]) pen.limb(a, [[x, 0.08], [x, 0.38]], [0.075, 0.062], 0);
    pen.ball(a, 0.26, -0.14, 0.17, 0.18, 0, 0);
    pen.limb(a, [[0.36, -0.08], [0.45, 0.1], [0.42, 0.26], [0.49, 0.32]], [0.07, 0.05, 0.036, 0.022], 0);
    pen.blob(cut, [[0.08, -0.26], [0.24, -0.28], [0.24, -0.02], [0.12, 0.08], [0.04, -0.08]], 0);
    pen.blob(a, [[0.09, -0.23], [0.21, -0.25], [0.21, -0.03], [0.13, 0.05], [0.07, -0.08]], 0);
    pen.disc(cut, 0.32, -0.17, 0.022);
    pen.curve(cut, 0.03, [[0.36, 0.0], [0.3, 0.06], [0.33, 0.13]]);
    pen.blob(cut, [[-0.32, -0.24], [-0.06, -0.28], [-0.04, 0.0], [-0.3, 0.02]], 0);
    pen.blob(a, [[-0.29, -0.21], [-0.09, -0.24], [-0.07, -0.03], [-0.27, -0.01]], 0);
    pen.disc(cut, -0.18, -0.12, 0.045);
    pen.curve(a, 0.026, [[-0.42, -0.08], [-0.49, 0.04], [-0.46, 0.16]]);
  },
  // Star with a compass in it
  (pen, a, cut) => {
    pen.arc(a, 0.035, 0, 0, 0.35, 0, TAU);
    for (const [far, near2, shift] of [[0.33, 0.1, Math.PI / 4], [0.5, 0.12, 0]] as const) for (let i = 0; i < 4; i++) {
      const turn = shift + (i / 4) * TAU;
      pen.poly(a, [[0, 0], on(near2, turn - Math.PI / 4), on(far, turn), on(near2, turn + Math.PI / 4)], 0);
      pen.poly(cut, [on(0.03, turn + 0.3), on(near2 * 0.82, turn + Math.PI / 4 - 0.12), on(far * 0.86, turn + 0.025)], 0);
    }
    pen.disc(cut, 0, 0, 0.045);
  },
  // Sprig with berries
  (pen, a, cut) => {
    pen.curve(a, 0.034, [[-0.4, 0.42], [-0.18, 0.12], [0.08, -0.1], [0.32, -0.38]]);
    for (const [x, y, turn, long] of [[-0.26, 0.22, -1.85, 0.32], [-0.2, 0.15, 0.28, 0.34], [-0.04, 0.0, -1.95, 0.32], [0.04, -0.06, 0.18, 0.34], [0.18, -0.2, -2.0, 0.26], [0.22, -0.26, 0.05, 0.27], [0.3, -0.36, -0.86, 0.2]]) cutLeaf(pen, a, cut, x, y, long, turn);
    for (const [x, y] of [[0.02, 0.24], [0.1, 0.18], [0.12, 0.28], [-0.36, -0.12], [-0.28, -0.18]]) pen.disc(a, x, y, 0.04);
  },
  // Cat curled up on a cushion
  (pen, a, cut) => {
    pen.blob(a, [[-0.42, 0.1], [-0.3, -0.14], [-0.02, -0.22], [0.26, -0.14], [0.4, 0.08], [0.2, 0.2], [-0.24, 0.2]], 0);
    for (const x of [-0.3, -0.12]) pen.poly(a, [[x - 0.05, -0.1], [x, -0.3], [x + 0.07, -0.12]], 0);
    pen.ball(a, -0.2, -0.02, 0.18, 0.15, 0, 0);
    pen.arc(cut, 0.022, -0.2, -0.02, 0.19, -0.7, 1.7);
    for (const s of [-1, 1]) pen.arc(cut, 0.02, -0.21 + s * 0.07, -0.03, 0.032, 0.2, Math.PI - 0.2);
    pen.disc(cut, -0.21, 0.03, 0.017);
    pen.curve(cut, 0.026, [[0.36, 0.08], [0.12, 0.15], [-0.08, 0.13]]);
    for (const x of [0.08, 0.18, 0.28]) pen.curve(cut, 0.024, [[x, -0.17], [x + 0.03, -0.1], [x + 0.02, -0.03]]);
    pen.box(a, -0.46, 0.24, 0.92, 0.16, 0.07, 0);
    for (let i = 0; i < 6; i++) pen.disc(cut, -0.35 + i * 0.14, 0.32, 0.022);
  },
];
/** Little pieces that make borders when they stand in a row */
const BORDERS: readonly Ornament[] = [
  (pen, a, cut) => {
    pen.stroke(a, 0.13, (c) => {
      for (let i = 0; i <= 30; i++) c.lineTo(...on(0.05 + i * 0.0115, 0.6 + i * 0.24));
    });
    pen.disc(cut, 0, 0, 0.03);
    pen.disc(a, 0.36, -0.36, 0.08);
  },
  (pen, a, cut) => {
    cutLeaf(pen, a, cut, -0.44, 0.3, 0.95, -0.6);
    pen.disc(a, 0.3, 0.3, 0.1);
    pen.disc(a, -0.3, -0.3, 0.1);
  },
  (pen, a, cut) => {
    for (let i = 0; i < 6; i++) pen.disc(a, ...on(0.27, i * 1.047), 0.16);
    pen.disc(cut, 0, 0, 0.12);
  },
  (pen, a, cut) => {
    pen.poly(a, [[0, -0.48], [0.48, 0], [0, 0.48], [-0.48, 0]], 0);
    pen.poly(cut, [[0, -0.27], [0.27, 0], [0, 0.27], [-0.27, 0]], 0);
    pen.disc(a, 0, 0, 0.12);
  },
  (pen, a, cut) => {
    pen.form(a, (c) => {
      c.moveTo(-0.46, 0.4);
      c.bezierCurveTo(-0.46, -0.62, 0.46, -0.62, 0.46, 0.4);
      c.closePath();
    }, 0);
    for (const k of [-0.24, 0, 0.24]) pen.line(cut, 0.05, [0, 0.36], [k, -0.16 + Math.abs(k) * 0.4]);
  },
];

// ── Blocks, seen from above; the light comes from the upper left ─────────

interface Stock {
  face: string;
  /** Ink that is still on the raised picture */
  inked: string;
  wood: boolean;
}
/** A solid block w × h around (0, 0); the picture on it is raised and reads backwards */
function drawBlock(pen: Pen, { face, inked, wood }: Stock, w: number, h: number, picture: Ornament, wear: number) {
  const { look, pixel } = pen;
  const edge = Math.min(w, h) * 0.06;
  pen.flat(withAlpha(look.ink, look.night ? 0.42 : 0.26), -w / 2 + edge * 0.9, -h / 2 + edge * 1.3, w, h, edge * 0.6);
  // Worn corners are cut off
  const nick = edge * (0.5 + wear * 1.1);
  const outline = (c: Ctx, by: number) => {
    const [x, y] = [w / 2 - by, h / 2 - by];
    c.moveTo(-x + nick, -y);
    c.lineTo(x - nick * 0.5, -y);
    c.lineTo(x, -y + nick * 0.6);
    c.lineTo(x, y - nick);
    c.lineTo(x - nick, y);
    c.lineTo(-x + nick * 0.4, y);
    c.lineTo(-x, y - nick * 0.5);
    c.lineTo(-x, -y + nick);
    c.closePath();
  };
  pen.form(deep(look, face, 0.38), (c) => outline(c, 0));
  pen.form(light(look, face, 0.45), (c) => {
    c.moveTo(-w / 2, h / 2);
    c.lineTo(-w / 2, -h / 2);
    c.lineTo(w / 2, -h / 2);
    c.lineTo(w / 2 - edge, -h / 2 + edge);
    c.lineTo(-w / 2 + edge, h / 2 - edge);
    c.closePath();
  }, 0);
  const deck = wood ? face : lerpColor(face, look.ink, 0.12);
  pen.form(deck, (c) => outline(c, edge), 0);
  if (wood && pixel * w > 24) for (const k of [-0.32, -0.12, 0.1, 0.3]) pen.curve(deep(look, face, 0.16), Math.min(w, h) * 0.012, [[-w * 0.44, h * k], [-w * 0.1, h * (k + 0.03)], [w * 0.2, h * (k - 0.02)], [w * 0.44, h * (k + 0.02)]]);
  const size = Math.min(w, h) * 0.8;
  const low = deep(look, deck, 0.55);
  pen.at(size * 0.022, size * 0.034, size, (one) => picture(one, low, low), 0, true);
  pen.at(0, 0, size, (one) => picture(one, inked, deck), 0, true);
  if (wear > 0.55) {
    pen.line(light(look, deck, 0.5), size * 0.012, [-w * 0.36, h * 0.38], [-w * 0.12, h * 0.42]);
    pen.disc(deck, w * 0.22, -h * 0.16, size * 0.022, size * 0.013, 0.6);
  }
}
/** A mouse asleep in an empty compartment, one unit long */
function drawSleeper(pen: Pen, fur: string) {
  const { look } = pen;
  pen.curve(near(look, 350, 0.6), 0.055, [[0.36, 0.1], [0.4, 0.36], [0.06, 0.42], [-0.26, 0.36]]);
  pen.ball(fur, 0.08, 0.04, 0.36, 0.28);
  pen.curve(deep(look, fur, 0.35), 0.03, [[0.0, 0.18], [0.16, 0.08], [0.2, -0.08]]);
  for (const [x, y] of [[-0.16, -0.22], [-0.34, -0.14]]) {
    pen.ball(fur, x, y, 0.12);
    pen.disc(near(look, 350, 0.68), x, y, 0.07);
  }
  pen.blob(fur, [[-0.08, -0.12], [-0.24, -0.12], [-0.46, 0.1], [-0.4, 0.18], [-0.12, 0.2], [0.0, 0.06]]);
  pen.disc(look.ink, -0.46, 0.11, 0.035);
  pen.arc(look.ink, 0.022, -0.28, 0.06, 0.04, 0.2, Math.PI - 0.2);
}

// ── Printing ─────────

/** A fresh print: the picture the right way round in a border */
function drawPrint(pen: Pen, picture: Ornament, border: Ornament, ink1: string, ink2: string, plain: boolean) {
  const { look } = pen;
  const paper = look.pale;
  const [w, h] = [0.86, 1.06];
  pen.poly(withAlpha(look.ink, look.night ? 0.42 : 0.24), [[-w / 2 + 0.05, -h / 2 + 0.07], [w / 2 + 0.05, -h / 2 + 0.07], [w / 2 + 0.07, h / 2 + 0.03], [-w / 2 + 0.04, h / 2 + 0.07]], 0);
  // One corner curls up
  pen.poly(paper, [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2 - 0.16], [w / 2 - 0.16, h / 2], [-w / 2, h / 2]]);
  pen.poly(deep(look, paper, 0.16), [[w / 2, h / 2 - 0.16], [w / 2 - 0.16, h / 2], [w / 2 - 0.15, h / 2 - 0.13]]);
  const step = 0.108;
  if (!plain) {
    for (let i = 0; i < 7; i++) for (const s of [-1, 1]) pen.at((i - 3) * step, s * 0.42, 0.092, (one) => border(one, ink2, paper), s > 0 ? Math.PI : 0);
    for (let i = 0; i < 6; i++) for (const s of [-1, 1]) if (s < 0 || i < 5) pen.at(s * step * 3, (i - 2.5) * step * 1.1 , 0.092, (one) => border(one, ink2, paper), (s * Math.PI) / 2);
  }
  pen.at(0, -0.01, plain ? 0.76 : 0.54, (one) => picture(one, ink1, paper));
}
function drawRoller(pen: Pen, color: string, grip: string) {
  const { look } = pen;
  const steel = steelOf(look);
  // A slab of stone with the stripe it has just laid
  pen.flat(withAlpha(look.ink, look.night ? 0.42 : 0.24), -0.47, -0.78, 1.05, 1.14, 0.03);
  pen.box(light(look, steel, 0.62), -0.53, -0.85, 1.06, 1.14, 0.03);
  pen.flat(look.pale, -0.5, -0.82, 1, 0.03, 0.015);
  pen.poly(color, [[-0.34, -0.62], [0.34, -0.62], [0.33, 0.1], [-0.33, 0.1]], 0);
  for (const [x, y] of [[-0.3, -0.7], [-0.12, -0.74], [0.08, -0.69], [0.26, -0.72]]) pen.box(color, x - 0.05, y, 0.1, 0.12, 0.02, 0);
  pen.flat(withAlpha(look.ink, look.night ? 0.42 : 0.26), -0.34, 0.12, 0.8, 0.28, 0.06);
  pen.limb(steel, [[-0.46, 0.17], [-0.46, 0.44], [0, 0.46]], [0.022, 0.022, 0.022]);
  pen.limb(steel, [[0.46, 0.17], [0.46, 0.44], [0, 0.46]], [0.022, 0.022, 0.022]);
  pen.box(look.ink, -0.45, 0.13, 0.9, 0.08, 0.02, 0);
  pen.box(color, -0.38, 0.03, 0.76, 0.28, 0.06);
  pen.box(light(look, color, 0.5), -0.32, 0.075, 0.6, 0.045, 0.02, 0);
  pen.box(deep(look, color, 0.3), -0.36, 0.23, 0.72, 0.06, 0.03, 0);
  pen.limb(grip, [[0, 0.46], [0, 0.62], [0, 1.02]], [0.05, 0.075, 0.07]);
  pen.limb(light(look, grip, 0.4), [[-0.025, 0.62], [-0.025, 0.92]], [0.014, 0.014], 0);
  pen.box(steel, -0.06, 0.48, 0.12, 0.06, 0.01);
}
function drawTin(pen: Pen, color: string, label: Ornament) {
  const { look } = pen;
  const steel = steelOf(look);
  pen.disc(withAlpha(look.ink, look.night ? 0.42 : 0.24), 0.07, 0.09, 0.46);
  pen.ball(steel, 0, 0, 0.46);
  pen.ball(deep(look, color, 0.35), 0, 0, 0.39);
  pen.blob(color, Array.from({ length: 9 }, (_, i) => on(0.32 + (i % 2) * 0.045, (i / 9) * TAU, 0.01, 0.02)), 0);
  pen.curve(light(look, color, 0.5), 0.035, [[-0.2, 0.06], [-0.12, -0.14], [0.06, -0.2]]);
  // The knife that stirs it, and the lid
  pen.limb(steel, [[0.02, 0.04], [0.42, -0.42]], [0.045, 0.045]);
  pen.limb(near(look, 24, 0.42), [[0.44, -0.44], [0.72, -0.76]], [0.05, 0.06]);
  pen.at(-0.42, 0.5, 1, (lid) => {
    lid.ball(steel, 0, 0, 0.36);
    lid.ball(color, 0, 0, 0.28);
    lid.at(0, 0, 0.4, (one) => label(one, look.pale, color));
  }, -0.3);
}
/** Ornaments lined up in a setting stick */
function drawStick(pen: Pen, stock: Stock, border: Ornament, picture: Ornament) {
  const { look } = pen;
  const steel = distinct(stock.face, [steelOf(look), light(look, steelOf(look), 0.5)], 40);
  pen.flat(withAlpha(look.ink, look.night ? 0.42 : 0.26), -0.66, -0.16, 1.44, 0.5, 0.03);
  pen.box(steel, -0.74, -0.24, 1.44, 0.48, 0.03);
  pen.flat(deep(look, steel, 0.4), -0.68, -0.18, 1.32, 0.33);
  for (let i = 0; i < 5; i++) pen.at(-0.54 + i * 0.235, -0.02, 1, (one) => drawBlock(one, stock, 0.22, 0.3, i === 2 ? picture : border, 0.2), 0, false, 0.008);
  pen.box(light(look, steel, 0.4), 0.52, -0.3, 0.1, 0.54, 0.02);
  pen.ball(near(look, 44, 0.66), 0.57, -0.24, 0.05);
  pen.box(light(look, steel, 0.3), -0.76, 0.16, 1.48, 0.1, 0.03);
}

/** Compartments of one drawer: column, row, width, height on a grid of six by four; the first is the largest */
const PLANS: readonly (readonly (readonly [number, number, number, number])[])[] = [
  [[0, 0, 3, 3], [3, 0, 1, 1], [4, 0, 1, 1], [5, 0, 1, 1], [3, 1, 2, 2], [5, 1, 1, 2], [0, 3, 2, 1], [2, 3, 1, 1], [3, 3, 3, 1]],
  [[3, 1, 3, 3], [0, 0, 2, 2], [2, 0, 1, 1], [3, 0, 2, 1], [5, 0, 1, 1], [2, 1, 1, 2], [0, 2, 1, 1], [1, 2, 1, 1], [0, 3, 3, 1]],
  [[0, 1, 3, 3], [0, 0, 1, 1], [1, 0, 2, 1], [3, 0, 3, 1], [3, 1, 1, 1], [3, 2, 1, 2], [4, 1, 2, 2], [4, 3, 1, 1], [5, 3, 1, 1]],
  [[3, 0, 3, 3], [0, 0, 3, 1], [0, 1, 1, 2], [1, 1, 2, 2], [0, 3, 1, 1], [1, 3, 1, 1], [2, 3, 1, 1], [3, 3, 2, 1], [5, 3, 1, 1]],
];

// scheme-mode: semantic — bg lines the compartments, foregrounds for wood, metal, inks and paper
export const typeCaseOrnaments: PatternGenerator = {
  name: 'type-case-ornaments',
  displayName: 'Type Case Ornaments',
  description:
    'A letterpress case full of ornament blocks. Metal and wood, solid and worn, carry a raised bird, ship, owl or pointing hand the wrong way round, and fresh prints show the same picture the right way. Ink rollers, tins, a sleeping mouse.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const caseSize = getParam(options, paramDefs, 'caseSize');
    const variety = getParam(options, paramDefs, 'variety');
    const printing = getParam(options, paramDefs, 'printing');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = Math.min(width, height) / granularity;
    const [slideX, slideY, firstPlan, firstPicture, firstBorder] = rolls(forkRand(rand), 5);
    const drawerAt = forkPlaces(rand);
    const cellAt = forkPlaces(rand);
    const printAt = forkPlaces(rand);
    const wrap = (value: number, count: number) => ((value % count) + count) % count;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.004);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = look.single ? [look.brights[0], ink, look.brights[1]] : look.brights;
    const cell = 0.112 * caseSize;
    const frame = 0.036;
    const [across, down] = [cell * 6 + frame, cell * 4 + frame];
    const wood = look.single ? toned(look, look.brights[0], look.night ? 0.42 : 0.5) : near(look, 26, look.night ? 0.46 : 0.48);
    const kinds = Math.max(2, Math.round(ORNAMENTS.length * variety));
    const pictureFor = (n: number) => ORNAMENTS[(wrap(n, kinds) * 5 + Math.floor(firstPicture * ORNAMENTS.length)) % ORNAMENTS.length];
    const edges = Math.max(1, Math.round(BORDERS.length * variety));
    const borderFor = (n: number) => BORDERS[(wrap(n, edges) + Math.floor(firstBorder * BORDERS.length)) % BORDERS.length];
    const shade = withAlpha(ink, look.night ? 0.4 : 0.24);

    pen.flat(wood, -halfX, -halfY, halfX * 2, halfY * 2);
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    const drawers: { row: number; col: number; x: number; y: number }[] = [];
    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down); row++) for (let col = Math.floor((-halfX - offX) / across) - 2; col <= Math.ceil((halfX - offX) / across); col++) drawers.push({ row, col, x: offX + (col + wrap(row, 2) * 0.5) * across, y: offY + row * down });

    const stockFor = (sort: number, tint: number, lining: string): Stock => {
      const isWood = sort < 0.42;
      const face = distinct(lining, isWood ? [near(look, 30, 0.66), light(look, wood, 0.4), wood] : sort < 0.8 ? [steelOf(look), deep(look, steelOf(look), 0.3)] : [near(look, 44, 0.66), steelOf(look)], 55);
      const inked = isWood || tint > 0.45 ? distinct(face, [toned(look, pick(colors, tint), look.night ? 0.36 : 0.34), ink], 110) : distinct(face, [light(look, face, 0.75), ink], 90);
      return { face, inked, wood: isWood };
    };

    for (const { row, col, x, y } of drawers) {
      const [planRoll] = rolls(drawerAt(row, col), 1);
      const [serial, edge] = [col * 8 - row, col * 7 + row * 4];
      const plan = PLANS[wrap(col + row * 2 + Math.floor(firstPlan * PLANS.length + planRoll * 1.4), PLANS.length)];
      // The frame of the drawer: light on two sides, dark on the others
      pen.box(light(look, wood, 0.12), x, y, across, down, 0.006, 0.006);
      pen.flat(light(look, wood, 0.45), x + 0.004, y + 0.004, across - 0.008, 0.006);
      pen.flat(light(look, wood, 0.45), x + 0.004, y + 0.004, 0.006, down - 0.008);
      const [ox, oy] = [x + frame / 2, y + frame / 2];
      plan.forEach(([cx, cy, cw, ch], k) => {
        const [hueRoll, sort, tint, wear, jitter, lean, kindRoll, emptyRoll] = rolls(cellAt(row, col, k), 8);
        const wall = 0.0052;
        const [rx, ry, rw, rh] = [ox + cx * cell + wall, oy + cy * cell + wall, cw * cell - wall * 2, ch * cell - wall * 2];
        if (rx > halfX || rx + rw < -halfX || ry > halfY || ry + rh < -halfY) return;
        const hue = pick(colors, hueRoll);
        const lining = look.night ? toned(look, lerpColor(bg, hue, 0.36), 0.17 + (k % 3) * 0.035) : lerpColor(bg, hue, 0.16 + (k % 3) * 0.12);
        pen.box(lining, rx, ry, rw, rh, 0.004, 0.0045);
        // The walls throw their shadow on the lining
        pen.form(shade, (c) => {
          c.moveTo(rx, ry);
          c.lineTo(rx + rw, ry);
          c.lineTo(rx + rw, ry + 0.011);
          c.lineTo(rx + 0.011, ry + 0.011);
          c.lineTo(rx + 0.011, ry + rh);
          c.lineTo(rx, ry + rh);
          c.closePath();
        }, 0);
        const [mx, my] = [rx + rw / 2, ry + rh / 2];
        const stock = stockFor(sort, tint, lining);
        const turn = (lean - 0.5) * 0.07;
        const small = cell * 0.76;
        pen.clip((c) => c.rect(rx, ry, rw, rh), () => {
          if (cw >= 2 && ch >= 2) pen.at(mx + 0.003, my + 0.004, 1, (one) => drawBlock(one, stock, rw * (cw === 3 ? 0.84 : 0.82), rh * (cw === 3 ? 0.84 : 0.82), pictureFor(k === 0 ? serial : serial + 4), wear), k ? turn : turn * 0.5, false, 0.0042);
          else if (cw + ch > 2) {
            // Border pieces side by side, or two or three small pictures
            const count = Math.max(cw, ch);
            const pieces = kindRoll < 0.5 ? count : count * 2;
            const step = (count * cell - 0.02) / pieces;
            const picture = kindRoll < 0.5 ? pictureFor(serial + 5 + k * 2) : borderFor(edge + k);
            for (let i = 0; i < pieces; i++) {
              if (kindRoll >= 0.5 && emptyRoll > 0.6 && i === pieces - 1) continue;
              const along = (i - (pieces - 1) / 2) * step;
              const rows = kindRoll < 0.5 ? [0] : [-0.24, 0.24];
              for (const r of rows) {
                const [bx, by] = cw > ch ? [along, r * cell] : [r * cell, along];
                const size = kindRoll < 0.5 ? small : cell * 0.4;
                pen.at(mx + bx, my + by + 0.002, 1, (one) => drawBlock(one, stock, size, size, picture, wear * 0.8), turn * (i % 2 ? -1 : 1), false, 0.0038);
              }
            }
          } else if (emptyRoll < 0.07) pen.at(mx, my, cell * 0.78, (one) => drawSleeper(one, distinct(lining, [steelOf(look), near(look, 26, 0.5), ink], 60)), 0, jitter < 0.5, 0.045);
          else if (kindRoll < 0.6) pen.at(mx, my + 0.003, 1, (one) => drawBlock(one, stock, small, small, pictureFor(serial + 2 + k), wear), turn * 1.6, false, 0.0038);
          else {
            // Small sorts thrown in
            const border = borderFor(edge + k);
            for (const [dx, dy, t] of [[-0.24, -0.2, 0.2], [0.2, -0.26, -0.5], [-0.18, 0.22, 0.9], [0.24, 0.2, 0.1], [0.0, -0.02, -0.3]]) pen.at(mx + dx * cell, my + dy * cell, 1, (one) => drawBlock(one, stock, cell * 0.36, cell * 0.36, border, 0.2), t + lean, false, 0.0034);
          }
        });
      });
    }
    // Brass corners, and a holder that shows what is in the drawer
    for (const { row, col, x, y } of drawers) {
      const [, , brassRoll] = rolls(drawerAt(row, col), 3);
      const brass = near(look, 44, 0.66);
      for (const s of [0, 1]) pen.disc(brass, x + (s ? across - 0.018 : 0.018), y + 0.018, 0.0075);
      if (brassRoll > 0.8) continue;
      const [bx, by] = [x + across / 2, y + down - 0.002];
      pen.box(brass, bx - 0.05, by - 0.021, 0.1, 0.042, 0.007);
      pen.flat(pale, bx - 0.038, by - 0.015, 0.076, 0.03, 0.002);
      for (const k of [-1, 0, 1]) pen.at(bx + k * 0.0235, by, 0.021, (one) => borderFor(col * 7 + row * 4 + k + 1)(one, ink, pale));
    }

    // Prints and tools lie on top, beside the block they come from
    for (const { row, col, x, y } of drawers) {
      const [there, kindRoll, tint, second, lean, dx, dy, plainRoll] = rolls(printAt(row, col), 8);
      if (there > printing * 1.08) continue;
      const [planRoll] = rolls(drawerAt(row, col), 1);
      const [serial, edge] = [col * 8 - row, col * 7 + row * 4];
      const plan = PLANS[wrap(col + row * 2 + Math.floor(firstPlan * PLANS.length + planRoll * 1.4), PLANS.length)];
      const [cx, cy] = plan[0];
      const mx = x + frame / 2 + (cx === 0 ? 4.62 : 1.38) * cell + (dx - 0.5) * 0.03;
      const my = y + frame / 2 + (cy === 0 ? 2.2 : 1.8) * cell + (dy - 0.5) * 0.04;
      const color = distinct(pale, [toned(look, pick(colors, tint), 0.38), ink], 120);
      const other = distinct(pale, [toned(look, pick(colors, second), 0.46), ink], 110);
      const kind = wrap(col * 2 + row * 3 + Math.floor(kindRoll * 2), 6);
      const turn = (lean - 0.5) * 0.5;
      const s = cell * 3.05;
      if (kind === 1) pen.at(mx, my - cell * 0.2, s * 0.92, (one) => drawRoller(one, color, near(look, 24, 0.42)), turn * 1.4, false, 0.014);
      else if (kind === 3 && kindRoll < 0.6) pen.at(mx, my, s * 0.72, (one) => drawTin(one, color, borderFor(edge)), turn, false, 0.018);
      else if (kind === 4 && kindRoll < 0.7) pen.at(mx, my, s * 0.78, (one) => drawStick(one, stockFor(0.7, tint, pale), borderFor(edge + 1), pictureFor(serial)), turn + (cx === 0 ? 0.3 : -0.3), false, 0.014);
      else pen.at(mx, my, s, (one) => drawPrint(one, pictureFor(serial), borderFor(edge + 1), color, other, plainRoll < 0.3), turn, false, 0.0125);
    }
    ctx.restore();
  },
};
