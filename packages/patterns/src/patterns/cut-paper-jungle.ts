import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'leafSize', label: 'Leaf Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'layers', label: 'Layers', min: 5, max: 8, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'wildlife', label: 'Wildlife', min: 0.55, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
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
}

interface Kit {
  look: Look;
  ink: string;
  white: string;
  shade: string;
  orange: string;
  gold: string;
  red: string;
  pink: string;
  blue: string;
  violet: string;
  green: string;
  brown: string;
  grey: string;
}
type Trace = (c: Ctx) => void;
/** A piece of paper with its small shadow. `turn` is the way the piece lies, so that the light stays in place */
function cut({ ctx }: Pen, { shade }: Kit, color: string, trace: Trace, drop = 0.018, turn = 0) {
  if (drop > 0) {
    const [ox, oy] = [drop * 0.6, drop];
    ctx.save();
    ctx.translate(ox * Math.cos(turn) + oy * Math.sin(turn), oy * Math.cos(turn) - ox * Math.sin(turn));
    ctx.fillStyle = shade;
    ctx.beginPath();
    trace(ctx);
    ctx.fill();
    ctx.restore();
  }
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx);
  ctx.fill();
}
const smooth = (...points: Dot[]): Trace => (c) => traceSmooth(c, points);
const sharp = (...points: Dot[]): Trace => (c) => {
  points.forEach((point, i) => (i ? c.lineTo(...point) : c.moveTo(...point)));
  c.closePath();
};
const oval = (x: number, y: number, rx: number, ry = rx, turn = 0): Trace => (c) => c.ellipse(x, y, rx, ry, turn, 0, TAU);
/** A strip with a changing width, cut in one piece */
const strip = (points: readonly Dot[], widths: readonly number[]): Trace => (c) => {
  const line = sampleLimb(points, widths, 7);
  const last = line.length - 1;
  const heading = (i: number) => Math.atan2(line[Math.min(last, i + 1)][1] - line[Math.max(0, i - 1)][1], line[Math.min(last, i + 1)][0] - line[Math.max(0, i - 1)][0]);
  line.forEach(([x, y, w], i) => {
    const a = heading(i);
    if (i) c.lineTo(x + Math.sin(a) * w, y - Math.cos(a) * w);
    else c.moveTo(x + Math.sin(a) * w, y - Math.cos(a) * w);
  });
  const end = heading(last);
  c.arc(line[last][0], line[last][1], line[last][2], end - Math.PI / 2, end + Math.PI / 2);
  for (let i = last; i >= 0; i--) {
    const a = heading(i);
    c.lineTo(line[i][0] - Math.sin(a) * line[i][2], line[i][1] + Math.cos(a) * line[i][2]);
  }
  c.closePath();
};

// ── Leaves. The stalk is at (0, 0), the tip near (0, −1) ─────────

interface Leaf {
  trace: Trace;
  /** Veins, cut out */
  slits: Trace;
  half: number;
}
const slit = (c: Ctx, a: Dot, b: Dot, wide: number) => {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const far = Math.hypot(dx, dy) || 1;
  const [mx, my] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const [ox, oy] = [(-dy / far) * wide, (dx / far) * wide];
  c.moveTo(...a);
  c.quadraticCurveTo(mx + ox, my + oy, ...b);
  c.quadraticCurveTo(mx - ox, my - oy, ...a);
  c.closePath();
};
const LEAVES: readonly Leaf[] = [
  { // A comb
    half: 0.34,
    trace: (c) => {
      const teeth = 9;
      const reach = (k: number) => 0.36 * Math.sin(Math.PI * Math.min(1, 0.24 + (k / teeth) * 0.72)) + 0.03;
      c.moveTo(-0.018, 0.04);
      for (let k = 0; k < teeth; k++) {
        const y = -0.1 - k * 0.092;
        c.lineTo(-0.024, y);
        c.quadraticCurveTo(-reach(k) * 0.7, y - 0.03, -reach(k), y - 0.17);
        c.quadraticCurveTo(-reach(k) * 0.6, y - 0.1, -0.024, y - 0.066);
      }
      c.lineTo(0, -1.04);
      for (let k = teeth - 1; k >= 0; k--) {
        const y = -0.1 - k * 0.092;
        c.lineTo(0.024, y - 0.066);
        c.quadraticCurveTo(reach(k) * 0.6, y - 0.1, reach(k), y - 0.17);
        c.quadraticCurveTo(reach(k) * 0.7, y - 0.03, 0.024, y);
      }
      c.lineTo(0.018, 0.04);
      c.closePath();
    },
    slits: (c) => slit(c, [0, -0.02], [0, -0.92], 0.012),
  },
  { // A hand
    half: 0.4,
    trace: (c) => {
      for (let k = 0; k < 7; k++) {
        const a = -Math.PI / 2 + (k - 3) * 0.56;
        const long = 0.58 - Math.abs(k - 3) * 0.055;
        const [tx, ty] = polar(long, a, 0, -0.42);
        const [lx, ly] = polar(long * 0.55, a - 0.24, 0, -0.42);
        const [rx, ry] = polar(long * 0.55, a + 0.24, 0, -0.42);
        c.moveTo(0, -0.36);
        c.quadraticCurveTo(lx, ly, tx, ty);
        c.quadraticCurveTo(rx, ry, 0, -0.36);
        c.closePath();
      }
      c.moveTo(-0.02, 0.04);
      c.lineTo(-0.02, -0.4);
      c.lineTo(0.02, -0.4);
      c.lineTo(0.02, 0.04);
      c.closePath();
    },
    slits: (c) => {
      for (let k = 0; k < 7; k++) {
        const a = -Math.PI / 2 + (k - 3) * 0.56;
        slit(c, polar(0.08, a, 0, -0.42), polar(0.44 - Math.abs(k - 3) * 0.04, a, 0, -0.42), 0.011);
      }
    },
  },
  { // A sword
    half: 0.15,
    trace: (c) => {
      c.moveTo(-0.03, 0.04);
      c.bezierCurveTo(-0.2, -0.24, -0.17, -0.62, 0, -1.04);
      c.bezierCurveTo(0.17, -0.62, 0.2, -0.24, 0.03, 0.04);
      c.closePath();
    },
    slits: (c) => {
      slit(c, [0, -0.04], [0, -0.92], 0.012);
      for (let k = 0; k < 6; k++) for (const s of [-1, 1]) slit(c, [s * 0.02, -0.16 - k * 0.11], [s * (0.115 - k * 0.009), -0.25 - k * 0.115], 0.011);
    },
  },
  { // With windows
    half: 0.38,
    trace: (c) => {
      const side = (s: number) => {
        const deepAt = [[0.4, -0.3], [0.42, -0.46], [0.36, -0.62], [0.26, -0.78]] as const;
        return deepAt.flatMap(([x, y], k): Dot[] => [[s * x, y + 0.055], [s * x * 1.04, y - 0.03], [s * (k < 3 ? 0.13 : 0.08), y - 0.075]]);
      };
      const points: Dot[] = [[0, -0.12], [-0.14, 0.02], [-0.33, -0.08], ...side(-1), [-0.12, -0.96], [0, -1.04], [0.12, -0.96], ...side(1).reverse(), [0.33, -0.08], [0.14, 0.02]];
      c.moveTo(...points[0]);
      const n = points.length;
      for (let i = 1; i <= n; i++) {
        const [a, b] = [points[i % n], points[(i + 1) % n]];
        c.quadraticCurveTo(a[0], a[1], (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
      }
      c.closePath();
    },
    slits: (c) => {
      slit(c, [0, -0.1], [0, -0.92], 0.013);
      for (let k = 0; k < 4; k++) for (const s of [-1, 1]) {
        slit(c, [s * 0.03, -0.19 - k * 0.16], [s * (0.3 - k * 0.04), -0.25 - k * 0.165], 0.013);
        if (k < 3) c.ellipse(s * 0.1, -0.29 - k * 0.165, 0.034, 0.018, s * -0.3, 0, TAU);
        c.closePath();
      }
    },
  },
  { // Torn by the wind
    half: 0.24,
    trace: (c) => {
      const wide = (t: number) => 0.27 * Math.sin(Math.PI * (0.13 + t * 0.8)) ** 0.7;
      c.moveTo(0, 0.04);
      for (let k = 0; k < 6; k++) {
        const [a, b] = [k / 6, (k + 0.86) / 6];
        c.lineTo(-wide(a), -0.06 - a * 0.92);
        c.quadraticCurveTo(-wide((a + b) / 2) * 1.12, -0.06 - ((a + b) / 2) * 0.92, -wide(b), -0.09 - b * 0.92);
        c.lineTo(-wide(b) * 0.36, -0.03 - b * 0.92);
      }
      c.lineTo(0, -1.04);
      for (let k = 5; k >= 0; k--) {
        const [a, b] = [k / 6, (k + 0.86) / 6];
        c.lineTo(wide(b) * 0.36, -0.03 - b * 0.92);
        c.lineTo(wide(b), -0.09 - b * 0.92);
        c.quadraticCurveTo(wide((a + b) / 2) * 1.12, -0.06 - ((a + b) / 2) * 0.92, wide(a), -0.06 - a * 0.92);
      }
      c.closePath();
    },
    slits: (c) => slit(c, [0, -0.02], [0, -0.94], 0.016),
  },
];

// ── Animals, about half a unit large ─────────

type Beast = (p: Pen, kit: Kit, n: number) => void;
const eye = (p: Pen, kit: Kit, x: number, y: number, r: number, ring = kit.white) => {
  p.disc(ring, x, y, r);
  p.disc(kit.ink, x + r * 0.12, y + r * 0.08, r * 0.55);
  p.disc(kit.white, x + r * 0.34, y - r * 0.2, r * 0.2);
};
const tiger: Beast = (p, kit) => {
  const { orange, ink, white, pink, gold } = kit;
  for (const s of [-1, 1]) {
    cut(p, kit, orange, oval(s * 0.19, -0.23, 0.085));
    p.disc(white, s * 0.19, -0.225, 0.045);
  }
  cut(p, kit, orange, smooth([-0.2, -0.22], [0, -0.27], [0.2, -0.22], [0.27, -0.02], [0.2, 0.17], [0, 0.23], [-0.2, 0.17], [-0.27, -0.02]));
  // Stripes, each one snip
  for (const s of [-1, 1]) for (const [x, y, dx, dy] of [[0.27, -0.05, -0.12, 0.02], [0.262, 0.05, -0.1, 0.0], [0.21, 0.155, -0.07, -0.05], [0.21, -0.2, -0.07, 0.07]] as const) p.facet(ink, [s * x, y - 0.024], [s * (x + dx), y + dy], [s * x, y + 0.024]);
  for (const x of [-0.055, 0, 0.055]) p.facet(ink, [x - 0.018, -0.262 + Math.abs(x) * 0.2], [x * 0.7, -0.15 - Math.abs(x) * 0.4], [x + 0.018, -0.262 + Math.abs(x) * 0.2]);
  for (const s of [-1, 1]) cut(p, kit, white, oval(s * 0.068, 0.105, 0.088, 0.07), 0.006);
  p.facet(pink, [-0.045, 0.028], [0.045, 0.028], [0, 0.075]);
  p.line(ink, 0.014, [0, 0.07], [0, 0.11]);
  for (const s of [-1, 1]) {
    p.arc(ink, 0.014, s * 0.04, 0.108, 0.04, 0.3, 2.84);
    cut(p, kit, gold, smooth([s * 0.05, -0.055], [s * 0.1, -0.1], [s * 0.17, -0.07], [s * 0.11, -0.02]), 0);
    p.disc(ink, s * 0.108, -0.062, 0.022, 0.032);
    for (const y of [0.09, 0.125]) p.disc(ink, s * 0.1, y, 0.007);
  }
};
const tapir: Beast = (p, kit) => {
  const { ink, white, grey } = kit;
  const dark = lerpColor(ink, grey, 0.25);
  for (const [x, s] of [[-0.2, 1], [0.12, 1], [-0.1, 0], [0.2, 0]] as const) cut(p, kit, s ? dark : lerpColor(dark, grey, 0.3), strip([[x, 0.02], [x + 0.01, 0.2]], [0.05, 0.04]), 0.008);
  cut(p, kit, dark, smooth([-0.34, -0.04], [-0.2, -0.18], [0.04, -0.2], [0.22, -0.15], [0.36, -0.06], [0.45, 0.08], [0.47, 0.2], [0.42, 0.215], [0.36, 0.13], [0.24, 0.08], [0, 0.12], [-0.24, 0.1]));
  // The white saddle is another piece of paper
  cut(p, kit, white, smooth([-0.33, -0.05], [-0.2, -0.18], [0.03, -0.195], [0.06, -0.05], [0.02, 0.105], [-0.2, 0.1], [-0.3, 0.06]), 0.008);
  cut(p, kit, dark, smooth([0.2, -0.12], [0.2, -0.24], [0.27, -0.2], [0.28, -0.1]), 0.008);
  p.disc(grey, 0.232, -0.165, 0.02, 0.035);
  eye(p, kit, 0.33, -0.005, 0.02);
};
const monkey: Beast = (p, kit, n) => {
  const { brown, look, ink, gold, orange } = kit;
  const fur = n % 3 === 1 ? orange : n % 3 === 2 ? kit.grey : brown;
  const face = light(look, fur, 0.62);
  const down = n % 2 === 1;
  // Hangs on an arm, or on the tail with the head below
  if (down) cut(p, kit, fur, strip([[0.0, -0.03], [0.05, 0.02], [0.02, 0.1], [-0.04, 0.17], [0, 0.24]], [0.02, 0.022, 0.024, 0.026, 0.03]), 0.012);
  else {
    cut(p, kit, fur, strip([[0.0, -0.02], [0.02, 0.09], [-0.02, 0.2]], [0.03, 0.026, 0.032]), 0.012);
    cut(p, kit, fur, strip([[-0.02, 0.4], [-0.15, 0.43], [-0.21, 0.35], [-0.15, 0.29], [-0.11, 0.34]], [0.022, 0.02, 0.018, 0.016, 0.012]), 0.012);
  }
  p.at(0, down ? 0.36 : 0.3, 1, (q) => {
    cut(q, kit, fur, strip([[0.02, 0.06], [0.13, 0.07], [0.13, 0.17]], [0.035, 0.03, 0.026]), 0.012);
    cut(q, kit, fur, strip([[-0.02, 0.07], [0.0, 0.17], [-0.05, 0.25]], [0.035, 0.03, 0.026]), 0.012);
    cut(q, kit, fur, oval(0, 0, 0.09, 0.12), 0.012);
    cut(q, kit, face, oval(0.02, 0.02, 0.05, 0.075), 0);
    cut(q, kit, fur, strip([[0.04, -0.07], [0.15, -0.05], [0.2, -0.13]], [0.03, 0.026, 0.024]), 0.012);
    cut(q, kit, gold, strip([[0.17, -0.2], [0.235, -0.18], [0.25, -0.11]], [0.008, 0.022, 0.008]), 0.008);
    q.at(-0.02, -0.15, 1, (h) => {
      for (const s of [-1, 1]) cut(h, kit, face, oval(s * 0.105, 0.0, 0.035), 0.008);
      cut(h, kit, fur, oval(0, 0, 0.1, 0.095), 0.012);
      for (const s of [-1, 1]) cut(h, kit, face, oval(s * 0.03, -0.012, 0.04, 0.045), 0);
      cut(h, kit, face, oval(0, 0.04, 0.065, 0.042), 0);
      for (const s of [-1, 1]) h.disc(ink, s * 0.032, -0.012, 0.014, 0.018);
      h.arc(ink, 0.012, 0, 0.032, 0.032, 0.4, 2.74);
    }, down ? Math.PI : 0);
  }, down ? Math.PI + 0.15 : 0.1);
};
const parrot: Beast = (p, kit) => {
  const { red, gold, blue, violet, orange, green, pink, white, ink, grey, brown } = kit;
  cut(p, kit, brown, strip([[-0.32, 0.24], [0, 0.2], [0.32, 0.23]], [0.018, 0.024, 0.014]));
  // Nothing but scraps
  const scraps: readonly (readonly [string, ...Dot[]])[] = [
    [blue, [-0.05, 0.16], [0.05, 0.14], [0.1, 0.52], [0.02, 0.48]], [gold, [-0.02, 0.17], [-0.1, 0.13], [-0.12, 0.46], [-0.04, 0.5]], [violet, [-0.03, 0.16], [0.03, 0.16], [0.01, 0.58], [-0.05, 0.54]],
    [red, [-0.13, -0.08], [0.1, -0.12], [0.02, 0.08]], [orange, [-0.13, -0.09], [0.02, 0.08], [-0.1, 0.17], [-0.17, 0.05]], [pink, [0.02, 0.06], [0.12, -0.1], [0.14, 0.06], [0.04, 0.19], [-0.1, 0.16]],
    [green, [0.04, -0.09], [0.17, -0.05], [0.13, 0.08]], [blue, [0.05, 0.02], [0.18, 0.0], [0.14, 0.15]], [gold, [0.06, 0.1], [0.17, 0.09], [0.11, 0.24]],
    [red, [-0.14, -0.1], [-0.1, -0.27], [0.03, -0.3], [0.1, -0.2], [0.1, -0.09]], [violet, [0.02, -0.3], [0.08, -0.42], [0.1, -0.24]], [gold, [-0.02, -0.29], [0.0, -0.4], [0.07, -0.28]],
  ];
  for (const [color, ...points] of scraps) cut(p, kit, color, sharp(...points), 0.01);
  p.stroke(white, 0.011, (c) => {
    const nicks: readonly (readonly [Dot, Dot])[] = [[[-0.1, -0.02], [-0.02, 0.03]], [[-0.13, 0.03], [-0.05, 0.08]], [[0.06, -0.04], [0.13, -0.02]], [[0.08, 0.05], [0.14, 0.05]]];
    for (const [a, b] of nicks) {
      c.moveTo(...a);
      c.lineTo(...b);
    }
  });
  cut(p, kit, white, smooth([-0.12, -0.18], [-0.05, -0.25], [0.02, -0.19], [-0.05, -0.12]), 0.006);
  p.disc(ink, -0.05, -0.19, 0.02);
  cut(p, kit, ink, smooth([-0.11, -0.24], [-0.2, -0.22], [-0.21, -0.1], [-0.15, -0.14], [-0.1, -0.13]), 0.008);
  for (const x of [-0.05, 0.04]) for (const d of [-0.014, 0.014]) p.line(grey, 0.014, [x + d, 0.17], [x + d, 0.23]);
};
const toucan: Beast = (p, kit) => {
  const { ink, white, orange, gold, red, blue, brown } = kit;
  cut(p, kit, brown, strip([[-0.3, 0.2], [0, 0.22], [0.28, 0.17]], [0.012, 0.022, 0.016]));
  cut(p, kit, ink, sharp([-0.1, 0.06], [0.02, 0.12], [-0.12, 0.42], [-0.2, 0.36]));
  cut(p, kit, ink, smooth([-0.14, 0.08], [-0.1, -0.12], [0.02, -0.22], [0.13, -0.17], [0.14, -0.03], [0.08, 0.13], [-0.03, 0.18]));
  cut(p, kit, white, smooth([0.04, -0.14], [0.13, -0.14], [0.135, -0.03], [0.09, 0.05], [0.03, -0.02]), 0);
  cut(p, kit, orange, smooth([0.1, -0.2], [0.24, -0.23], [0.38, -0.16], [0.42, -0.03], [0.36, -0.08], [0.24, -0.1], [0.12, -0.1]), 0.012);
  cut(p, kit, gold, smooth([0.12, -0.19], [0.24, -0.21], [0.34, -0.16], [0.24, -0.165]), 0);
  p.facet(ink, [0.36, -0.125], [0.42, -0.03], [0.4, -0.12]);
  p.disc(blue, 0.07, -0.13, 0.034);
  p.disc(ink, 0.075, -0.13, 0.017);
  for (const k of [0, 1, 2]) p.line(lerpColor(ink, white, 0.3), 0.012, [-0.08 + k * 0.03, 0.02 + k * 0.03], [-0.03 + k * 0.03, 0.08 + k * 0.03]);
  p.facet(red, [0.0, 0.14], [-0.05, 0.2], [-0.07, 0.13]);
};
const snake: Beast = (p, kit) => {
  const { gold, red, ink, look } = kit;
  const line: Dot[] = [[-0.1, -0.5], [0.12, -0.42], [0.06, -0.22], [-0.14, -0.14], [-0.16, 0.04], [0.04, 0.1], [0.14, 0.24], [0.04, 0.36]];
  const wide = [0.03, 0.045, 0.052, 0.055, 0.055, 0.052, 0.046, 0.05];
  cut(p, kit, gold, strip(line, wide), 0.02);
  for (const [i, [x, y, w]] of sampleLimb(line, wide, 4).entries()) if (i % 2 && i < 27) {
    p.facet(i % 4 === 1 ? red : ink, [x, y - w * 0.95], [x + w * 0.95, y], [x, y + w * 0.95], [x - w * 0.95, y]);
    p.disc(look.pale, x, y, w * 0.28);
  }
  cut(p, kit, gold, smooth([0.08, 0.3], [0.03, 0.31], [-0.05, 0.4], [-0.04, 0.46], [0.04, 0.45], [0.1, 0.38]), 0.012);
  p.stroke(red, 0.012, (c) => {
    c.moveTo(-0.04, 0.45);
    c.lineTo(-0.1, 0.52);
    c.lineTo(-0.15, 0.52);
    c.moveTo(-0.1, 0.52);
    c.lineTo(-0.1, 0.57);
  });
  eye(p, kit, 0.03, 0.375, 0.018);
};
const sloth: Beast = (p, kit) => {
  const { brown, ink, look } = kit;
  const fur = light(look, brown, 0.35);
  cut(p, kit, brown, strip([[-0.4, -0.18], [0, -0.21], [0.4, -0.16]], [0.02, 0.028, 0.02]));
  cut(p, kit, fur, smooth([-0.22, 0.0], [-0.1, 0.1], [0.12, 0.1], [0.22, -0.02], [0.1, -0.08], [-0.1, -0.08]));
  for (const [a, b] of [[[-0.2, 0.0], [-0.24, -0.2]], [[-0.07, 0.0], [-0.08, -0.22]], [[0.19, -0.01], [0.24, -0.19]]] as const) {
    cut(p, kit, fur, strip([a, b], [0.042, 0.03]), 0.01);
    for (const d of [-0.018, 0.004, 0.024]) p.line(look.pale, 0.012, [b[0] + d, b[1] - 0.012], [b[0] + d, b[1] + 0.035]);
  }
  cut(p, kit, fur, oval(-0.24, 0.07, 0.105, 0.1), 0.012);
  cut(p, kit, light(look, fur, 0.6), oval(-0.25, 0.08, 0.08, 0.07), 0);
  for (const s of [-1, 1]) {
    p.disc(ink, -0.25 + s * 0.042, 0.075, 0.03, 0.015, s * 0.5);
    p.disc(look.pale, -0.25 + s * 0.036, 0.07, 0.007);
  }
  p.disc(ink, -0.25, 0.1, 0.014, 0.01);
  p.arc(ink, 0.011, -0.25, 0.098, 0.036, 0.5, 2.64);
};
const frog: Beast = (p, kit) => {
  const { red, blue, ink, white, look } = kit;
  for (const s of [-1, 1]) {
    cut(p, kit, blue, strip([[s * 0.08, 0.06], [s * 0.2, 0.0], [s * 0.15, 0.13], [s * 0.23, 0.14]], [0.04, 0.036, 0.022, 0.012]), 0.01);
    for (const d of [-0.03, 0, 0.03]) p.disc(blue, s * 0.245, 0.14 + d, 0.017);
  }
  cut(p, kit, red, smooth([-0.13, 0.06], [-0.13, -0.06], [0, -0.1], [0.13, -0.06], [0.13, 0.06], [0, 0.13]));
  for (const s of [-1, 1]) {
    cut(p, kit, red, oval(s * 0.075, -0.09, 0.047), 0.006);
    eye(p, kit, s * 0.075, -0.095, 0.032, kit.gold);
    p.disc(light(look, red, 0.5), s * 0.05, 0.05, 0.02);
  }
  p.arc(ink, 0.013, 0, -0.05, 0.08, 0.35, 2.79);
  p.disc(white, 0, 0.085, 0.014);
};
const chameleon: Beast = (p, kit) => {
  const { green, look, pink, gold, violet, brown, ink } = kit;
  const skin = light(look, green, 0.4);
  cut(p, kit, brown, strip([[-0.42, 0.17], [0, 0.15], [0.4, 0.19]], [0.016, 0.024, 0.016]));
  p.stroke(skin, 0.05, (c) => {
    c.moveTo(-0.17, 0.02);
    for (let i = 0; i <= 26; i++) c.lineTo(...polar(0.11 - i * 0.0036, -1.2 - i * 0.38, -0.27, 0.14));
  });
  cut(p, kit, skin, smooth([-0.22, 0.03], [-0.1, -0.13], [0.06, -0.13], [0.17, -0.02], [0.05, 0.1], [-0.1, 0.1]));
  cut(p, kit, skin, sharp([0.08, -0.05], [0.14, -0.21], [0.3, -0.05], [0.31, 0.01], [0.16, 0.07]), 0.01);
  for (const [k, color] of [pink, gold, violet].entries()) p.facet(color, [-0.13 + k * 0.08, -0.11 + Math.abs(k - 1) * 0.012], [-0.08 + k * 0.08, -0.12 + Math.abs(k - 1) * 0.012], [-0.12 + k * 0.08, 0.07]);
  for (const x of [-0.09, 0.06]) cut(p, kit, skin, strip([[x, 0.06], [x + 0.02, 0.14]], [0.028, 0.022]), 0.006);
  cut(p, kit, gold, oval(0.19, -0.05, 0.05), 0.006);
  p.disc(ink, 0.2, -0.045, 0.018);
  p.curve(ink, 0.012, [[0.2, 0.025], [0.26, 0.012], [0.305, -0.01]]);
};
const crocodile: Beast = (p, kit) => {
  const { green, look, white, ink } = kit;
  const skin = deep(look, green, 0.3);
  cut(p, kit, skin, (c) => {
    c.moveTo(-0.42, 0.07);
    for (let k = 0; k < 8; k++) {
      c.lineTo(-0.36 + k * 0.066, -0.0 - Math.sin((k / 7) * 3) * 0.03);
      c.lineTo(-0.335 + k * 0.066, -0.05 - Math.sin((k / 7) * 3) * 0.05);
    }
    c.lineTo(0.16, -0.02);
    c.quadraticCurveTo(0.2, -0.1, 0.25, -0.02);
    c.lineTo(0.42, 0.01);
    c.quadraticCurveTo(0.5, 0.0, 0.5, 0.07);
    c.closePath();
  }, 0.01);
  eye(p, kit, 0.205, -0.035, 0.024, kit.gold);
  for (let k = 0; k < 6; k++) p.facet(white, [0.26 + k * 0.038, 0.05], [0.295 + k * 0.038, 0.05], [0.278 + k * 0.038, 0.085]);
  p.disc(ink, 0.47, 0.015, 0.009);
};
const flamingo: Beast = (p, kit) => {
  const { pink, look, ink, orange } = kit;
  p.line(orange, 0.018, [0.0, 0.05], [0.01, 0.33]);
  p.line(orange, 0.018, [0.04, 0.05], [0.12, 0.16], [0.03, 0.2]);
  cut(p, kit, pink, smooth([-0.18, 0.03], [-0.06, -0.09], [0.1, -0.07], [0.14, 0.02], [0.06, 0.09], [-0.08, 0.08]));
  cut(p, kit, pink, strip([[0.1, -0.01], [0.21, -0.08], [0.13, -0.2], [0.09, -0.3], [0.17, -0.37]], [0.035, 0.028, 0.023, 0.022, 0.034]), 0.01);
  cut(p, kit, light(look, pink, 0.4), smooth([-0.18, 0.03], [-0.06, -0.05], [0.05, -0.03], [-0.02, 0.05]), 0.006);
  cut(p, kit, ink, smooth([0.19, -0.39], [0.25, -0.36], [0.25, -0.29], [0.205, -0.33]), 0);
  p.disc(ink, 0.17, -0.38, 0.011);
};
const elephant: Beast = (p, kit) => {
  const { grey, look, pink, white, ink } = kit;
  for (const s of [-1, 1]) {
    cut(p, kit, grey, smooth([s * 0.14, -0.2], [s * 0.34, -0.28], [s * 0.46, -0.1], [s * 0.38, 0.12], [s * 0.2, 0.1]));
    cut(p, kit, light(look, pink, 0.2), smooth([s * 0.2, -0.14], [s * 0.33, -0.2], [s * 0.4, -0.08], [s * 0.34, 0.06], [s * 0.22, 0.04]), 0);
  }
  cut(p, kit, light(look, grey, 0.14), smooth([-0.18, -0.2], [0, -0.28], [0.18, -0.2], [0.2, 0.0], [0.1, 0.12], [-0.1, 0.12], [-0.2, 0.0]));
  for (const s of [-1, 1]) cut(p, kit, white, strip([[s * 0.1, 0.09], [s * 0.15, 0.19], [s * 0.23, 0.21]], [0.026, 0.02, 0.006]), 0.01);
  cut(p, kit, light(look, grey, 0.14), strip([[0, 0.02], [0.0, 0.2], [0.05, 0.36], [0.17, 0.38], [0.2, 0.28]], [0.075, 0.06, 0.046, 0.036, 0.03]), 0.014);
  for (const y of [0.1, 0.17, 0.24, 0.31]) p.line(deep(look, grey, 0.25), 0.011, [-0.03 + (y > 0.2 ? 0.02 : 0), y], [0.03 + (y > 0.2 ? 0.02 : 0), y + 0.004]);
  for (const s of [-1, 1]) {
    p.disc(ink, s * 0.1, -0.06, 0.02, 0.026);
    p.disc(white, s * 0.1 + 0.007, -0.07, 0.007);
  }
};
const butterfly: Beast = (p, kit, n) => {
  const colors = [kit.blue, kit.pink, kit.gold, kit.orange];
  const [a, b] = [colors[n % 4], colors[(n + 2) % 4]];
  for (const s of [-1, 1]) {
    cut(p, kit, a, smooth([s * 0.01, -0.01], [s * 0.06, -0.12], [s * 0.15, -0.11], [s * 0.13, -0.01]), 0.012);
    cut(p, kit, b, smooth([s * 0.01, 0.0], [s * 0.11, 0.01], [s * 0.1, 0.1], [s * 0.03, 0.08]), 0.012);
    p.disc(kit.white, s * 0.095, -0.065, 0.02);
    p.line(kit.ink, 0.008, [0, -0.05], [s * 0.035, -0.11]);
  }
  p.limb(kit.ink, [[0, -0.05], [0, 0.07]], [0.012, 0.009], 0);
};

interface Place {
  beast: Beast;
  /** From the middle of the clearing */
  x: number;
  y: number;
  size: number;
  /** How far in front: 0 is in the clearing, 1 lies on top of everything */
  depth: number;
  /** Round window that leaves do not cover: middle and radius */
  clear: readonly [number, number, number];
  mirror?: boolean;
}
const PLACES: readonly Place[] = [
  { beast: flamingo, x: -0.24, y: 0.0, size: 0.94, depth: 0, clear: [0, 0, 0.1] },
  { beast: crocodile, x: -0.12, y: 0.37, size: 0.72, depth: 0, clear: [0.1, 0, 0.1] },
  { beast: tapir, x: 0.26, y: 0.13, size: 0.88, depth: 0, clear: [0.1, 0, 0.2], mirror: true },
  { beast: toucan, x: -0.72, y: -0.3, size: 0.92, depth: 0.3, clear: [0.16, -0.12, 0.19] },
  { beast: snake, x: 0.7, y: -0.18, size: 0.9, depth: 0.45, clear: [0, 0.2, 0.2] },
  { beast: tiger, x: -1.02, y: 0.3, size: 1.12, depth: 0.6, clear: [0, -0.02, 0.16] },
  { beast: monkey, x: 0.28, y: -0.86, size: 1.0, depth: 0.75, clear: [0, 0.2, 0.15] },
  { beast: monkey, x: -0.22, y: -0.84, size: 1.0, depth: 0.75, clear: [0, 0.2, 0.15], mirror: true },
  { beast: monkey, x: 0.03, y: -0.9, size: 0.82, depth: 0.75, clear: [0, 0.2, 0.12] },
  { beast: parrot, x: 1.06, y: 0.22, size: 1.0, depth: 0.75, clear: [-0.05, -0.08, 0.18] },
  { beast: elephant, x: 1.62, y: -0.32, size: 1.12, depth: 0.85, clear: [0, 0.03, 0.2] },
  { beast: sloth, x: -0.98, y: -0.6, size: 0.96, depth: 0.85, clear: [-0.16, 0.04, 0.15] },
  { beast: frog, x: -0.42, y: 0.8, size: 1.0, depth: 1, clear: [0, 0, 0] },
  { beast: chameleon, x: 0.5, y: 0.82, size: 1.0, depth: 1, clear: [0, 0, 0] },
  { beast: butterfly, x: -1.42, y: -0.18, size: 1.0, depth: 1, clear: [0, 0, 0] },
  { beast: butterfly, x: 1.02, y: -0.66, size: 1.0, depth: 1, clear: [0, 0, 0] },
];

// scheme-mode: semantic — bg tints the glade, foregrounds dye leaves and animals
export const cutPaperJungle: PatternGenerator = {
  name: 'cut-paper-jungle',
  displayName: 'Cut Paper Jungle',
  description:
    'A jungle cut from painted paper: leaves like combs, hands and swords lie in layers around a clearing, a tiger waits behind the fourth layer, a tapir drinks, a parrot is made of scraps, monkeys hang from the sheet and the moon is a hole.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const leafSize = getParam(options, paramDefs, 'leafSize');
    const layers = Math.round(getParam(options, paramDefs, 'layers')) - 2;
    const wildlife = getParam(options, paramDefs, 'wildlife');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.44, 105);
    const [slideX, slideY, firstHue, flip] = rolls(forkRand(rand), 4);
    const beastAt = forkPlaces(rand);
    const leafAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const base = brights[0];
    const hued = (hue: number, level: number) => (single ? toned(look, base, level) : near(look, hue, level));
    const kit: Kit = {
      look,
      ink: lerpColor(ink, base, 0.06),
      white: lerpColor(pale, '#ffffff', 0.3),
      shade: withAlpha(lerpColor(ink, '#000000', 0.3), night ? 0.5 : 0.34),
      orange: hued(24, 0.64),
      gold: hued(46, 0.78),
      red: hued(4, 0.56),
      pink: hued(345, 0.74),
      blue: hued(212, 0.62),
      violet: hued(275, 0.6),
      green: hued(125, 0.52),
      brown: hued(28, 0.46),
      grey: lerpColor(pale, hued(225, 0.4), 0.5),
    };

    // Clearings lie in rows, each row moved by half a step
    const [WIDE, HIGH, RX, RY] = [3.24, 2.16, 1.28, 0.88];
    const [offX, offY] = [(slideX - 0.5) * 2.4, (slideY - 0.5) * 0.5];
    const glades: { x: number; y: number; row: number; column: number }[] = [];
    for (let row = Math.floor((-halfY - offY - 1.6) / HIGH); offY + row * HIGH < halfY + 1.6; row++) {
      const left = offX + (wrap(row, 2) ? WIDE / 2 : 0);
      for (let column = Math.floor((-halfX - left - 2.2) / WIDE); left + column * WIDE < halfX + 2.2; column++) glades.push({ x: left + column * WIDE, y: offY + row * HIGH, row, column });
    }
    /** Way to the middle of the closest clearing, 1 on its rim */
    const nearest = (x: number, y: number) => {
      const row = Math.round((y - offY) / HIGH);
      let best = { d: 9, cx: 0, cy: 0 };
      for (let r = row - 1; r <= row + 1; r++) {
        const left = offX + (wrap(r, 2) ? WIDE / 2 : 0);
        const cx = left + Math.round((x - left) / WIDE) * WIDE;
        const cy = offY + r * HIGH;
        const d = Math.hypot((x - cx) / RX, (y - cy) / RY);
        if (d < best.d) best = { d, cx, cy };
      }
      return best;
    };

    // The sheet at the back, with a hole that is the moon
    const deepest = night ? (single ? 0.9 : 0.42) : 0.86;
    const sky = single ? toned(look, base, deepest) : toned(look, lerpColor(near(look, [46, 200, 340][Math.floor(firstHue * 3)], 0.7), pale, 0.4), deepest);
    const hill = hued(150, night ? (single ? 0.8 : 0.32) : 0.74);
    const water = hued(205, night ? 0.5 : 0.62);
    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    // Who is there, and which places leaves keep free
    const free: { x: number; y: number; r: number; depth: number }[] = [];
    const cast = glades.flatMap(({ x, y, row, column }) => {
      const other = wrap(row + column + Math.floor(flip * 2), 2) === 1;
      return PLACES.flatMap((place, k) => {
        const own = rolls(beastAt(row, column, k), 4);
        if (own[0] > wildlife) return [];
        const s = other ? -1 : 1;
        const [px, py] = [x + s * (place.x + (own[1] - 0.5) * 0.08), y + place.y + (own[2] - 0.5) * 0.05];
        const m = (place.mirror ? -1 : 1) * s;
        const [cx, cy, r] = place.clear;
        if (r > 0) free.push({ x: px + m * cx * place.size, y: py + cy * place.size, r: r * place.size, depth: place.depth });
        return [{ ...place, x: px, y: py, mirror: m < 0, n: k + row + column * 2 + Math.floor(own[3] * 4) }];
      });
    });
    const show = (from: number, to: number) => {
      for (const { beast, x, y, size, depth, mirror, n } of cast) {
        if (depth < from || depth >= to || Math.abs(x) > halfX + 0.6 || Math.abs(y) > halfY + 0.7) continue;
        pen.at(x, y, size, (p) => beast(p, kit, wrap(n, 12)), 0, mirror);
      }
    };
    for (const { x, y, row, column } of glades) {
      const s = wrap(row + column + Math.floor(flip * 2), 2) === 1 ? -1 : 1;
      if (Math.abs(x) > halfX + 1.3 || Math.abs(y) > halfY + 1.2) continue;
      pen.at(x, y, 1, (p) => {
        const [mx, my, mr] = [0.3, -0.3, 0.2];
        const bright = lerpColor(pale, '#ffffff', 0.5);
        p.disc(bright, mx, my, mr);
        // The sheet throws its shadow into the hole
        p.form(lerpColor(bright, ink, 0.3), (c) => {
          c.arc(mx, my, mr, 0, TAU);
          c.moveTo(mx + 0.02 + mr, my + 0.032);
          c.arc(mx + 0.02, my + 0.032, mr, TAU, 0, true);
        }, 0);
        p.disc(sky, mx + 0.3, my + 0.5, 0.01);
        // Far away
        cut(p, kit, lerpColor(hill, sky, 0.45), smooth([-1.2, 0.0], [-0.8, -0.16], [-0.4, -0.04], [0.0, -0.12], [0.4, 0.0], [0.8, -0.14], [1.2, 0], [1.2, 0.6], [-1.2, 0.6]), 0.014);
        for (const [tx, ty, h] of [[-0.46, 0.02, 0.36], [0.0, -0.02, 0.26], [0.62, 0, 0.32]] as const) {
          const tone = lerpColor(hill, sky, 0.14);
          cut(p, kit, tone, strip([[tx, ty + 0.05], [tx + 0.02, ty - h * 0.5], [tx - 0.01, ty - h]], [0.016, 0.012, 0.01]), 0.01);
          cut(p, kit, tone, (c) => {
            for (let k = 0; k < 7; k++) {
              const [ex, ey] = polar(0.15, -2.95 + k * 0.46, tx - 0.01, ty - h + 0.03);
              slit(c, [tx - 0.01, ty - h], [ex, ey + Math.abs(k - 3) * 0.016], 0.034);
            }
          }, 0.01);
        }
        cut(p, kit, hill, smooth([-1.2, 0.14], [-0.6, 0.1], [0, 0.17], [0.6, 0.11], [1.2, 0.15], [1.2, 0.8], [-1.2, 0.8]), 0.014);
        cut(p, kit, water, smooth([-0.66, 0.4], [-0.4, 0.27], [0.0, 0.31], [0.34, 0.27], [0.62, 0.4], [0.3, 0.54], [-0.3, 0.54]), 0);
        p.stroke(light(look, water, 0.5), 0.014, (c) => {
          for (const [wx, wy] of [[-0.42, 0.37], [0.02, 0.36], [0.36, 0.37], [-0.2, 0.46], [0.2, 0.46]] as const) {
            c.moveTo(wx - 0.07, wy);
            c.quadraticCurveTo(wx - 0.03, wy - 0.025, wx, wy);
            c.quadraticCurveTo(wx + 0.03, wy + 0.025, wx + 0.07, wy);
          }
        });
      }, 0, s < 0);
    }
    show(0, 0.001);

    // Sheets of leaves, from the light ones behind to the dark ones in front
    const GRID = 0.32;
    for (let layer = 0; layer < layers; layer++) {
      const t = layer / (layers - 1);
      const rim = mix(0.62, 1, t);
      const level = night ? (single ? mix(0.85, 0.3, t) : mix(0.42, 0.2, t)) : mix(0.68, 0.24, t);
      const far = layer === layers - 1 ? 9 : rim + 0.62;
      const sheet = hued([150, 125, 170, 135][layer % 4], level * 0.9);
      // The sheet itself, with its holes
      cut(pen, kit, sheet, (c) => {
        c.rect(-halfX - 0.3, -halfY - 0.3, halfX * 2 + 0.6, halfY * 2 + 0.6);
        for (const { x, y } of glades) {
          c.moveTo(x + RX * (rim + 0.32), y);
          c.ellipse(x, y, RX * (rim + 0.32), RY * (rim + 0.32), 0, TAU, 0, true);
        }
      }, 0.02);
      const list: { x: number; y: number; d: number; turn: number; own: number[]; long: number }[] = [];
      for (let row = Math.floor((-halfY - offY - 0.7) / GRID); offY + row * GRID < halfY + 0.7; row++) for (let column = Math.floor((-halfX - offX - 0.7) / GRID); offX + column * GRID < halfX + 0.7; column++) {
        const own = rolls(leafAt(row, column, layer), 7);
        const [x, y] = [offX + (column + (row % 2 ? 0.5 : 0) + (own[0] - 0.5) * 0.5) * GRID, offY + (row + (own[1] - 0.5) * 0.5) * GRID];
        const { d, cx, cy } = nearest(x, y);
        if (d < rim + 0.1 || d > far) continue;
        const long = (0.62 + own[2] * 0.26) * leafSize * (0.86 + t * 0.2);
        const turn = Math.atan2(cx - x, y - cy) + (own[3] - 0.5) * 1.3;
        // Faces stay free: a smaller leaf may still fit
        const [dx, dy] = [Math.sin(turn), -Math.cos(turn)];
        const fits = (size: number) => !free.some((spot) => {
          if (spot.depth > t + 0.001) return false;
          const along = Math.max(-0.5 * size, Math.min(0.5 * size, (spot.x - x) * dx + (spot.y - y) * dy));
          return Math.hypot(spot.x - x - dx * along, spot.y - y - dy * along) < spot.r + LEAVES[Math.floor(own[4] * LEAVES.length)].half * size * 0.6;
        });
        const size = [long, long * 0.72, long * 0.5].find(fits);
        if (size) list.push({ x, y, d, turn, own, long: size });
      }
      list.sort((a, b) => a.d - b.d);
      for (const { x, y, turn, own, long } of list) {
        const { trace, slits } = LEAVES[Math.floor(own[4] * LEAVES.length)];
        const accent = own[5] > 0.86;
        const color = hued(accent ? [350, 28, 275][Math.floor(own[6] * 3)] : [130, 165, 95, 200, 140][Math.floor(own[6] * 5)], level * (accent ? 1.15 : 0.86 + own[5] * 0.4) + (accent ? 0.08 : 0));
        pen.at(x - Math.sin(turn) * long * 0.5, y + Math.cos(turn) * long * 0.5, long, (p) => {
          cut(p, kit, color, trace, 0.03, turn);
          // Strokes of the brush that painted the paper
          p.stroke(light(look, color, night ? 0.14 : 0.2), 0.018, (c) => {
            for (const [sx, sy] of [[-0.06, -0.3], [0.05, -0.42], [-0.05, -0.58], [0.06, -0.24], [0.04, -0.7]] as const) {
              c.moveTo(sx, sy);
              c.lineTo(sx * 0.9, sy - 0.1);
            }
          });
          p.form(deep(look, color, 0.45), slits, 0);
        }, turn);
      }
      show(layer === 0 ? 0.001 : t - 0.5 / (layers - 1) + 0.001, layer === layers - 1 ? 9 : t + 0.5 / (layers - 1) + 0.001);
    }
    ctx.restore();
  },
};
