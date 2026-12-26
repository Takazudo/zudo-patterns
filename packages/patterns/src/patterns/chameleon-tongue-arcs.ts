import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'chameleonSize', label: 'Chameleon Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'reach', label: 'Reach of the Tongues', min: 0.5, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'branches', label: 'Leaves on the Branches', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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

/** The outline of a limb as a path, for fills and for ornament inside it */
function tube(points: readonly Dot[], widths: readonly number[], steps = 8): (ctx: Ctx) => void {
  const spots = sampleLimb(points, widths, steps);
  const last = spots.length - 1;
  const heading = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  return (ctx) => {
    spots.forEach(([x, y, w], i) => {
      const spot: Dot = [x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w];
      if (i) ctx.lineTo(...spot);
      else ctx.moveTo(...spot);
    });
    ctx.arc(spots[last][0], spots[last][1], spots[last][2], heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
    for (let i = last; i >= 0; i--) ctx.lineTo(spots[i][0] - Math.sin(heading[i]) * spots[i][2], spots[i][1] + Math.cos(heading[i]) * spots[i][2]);
    ctx.arc(spots[0][0], spots[0][1], spots[0][2], heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
    ctx.closePath();
  };
}

interface Wood {
  look: Look;
  line: string;
  red: string;
  yellow: string;
  blue: string;
  green: string;
  brown: string;
  tongue: string;
}

// ── Tongues ─────────

type Spot = [number, number, number];
interface Tongue {
  spots: Spot[];
  color: string;
  bounds: [number, number, number, number];
}

function tongueOf(points: readonly Dot[], thick: number, color: string): Tongue {
  const widths = points.map((_, i) => thick * (1 - 0.7 * (i / (points.length - 1)) ** 0.8));
  const spots = sampleLimb(points, widths, Math.ceil(54 / (points.length - 1)));
  const [xs, ys] = [spots.map(([x]) => x), spots.map(([, y]) => y)];
  return { spots, color, bounds: [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)] };
}

/** A part of a tongue, with its rim along the sides only */
function lick(pen: Pen, { spots, color }: Tongue, from = 0, to = spots.length - 1) {
  const { ctx, look, pixel } = pen;
  const side = (more: number, i: number): Dot => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(spots.length - 1, i + 1)]];
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const [x, y, w] = spots[i];
    const out = more < 0 ? more - w : more + w;
    return [x - Math.sin(angle) * out, y + Math.cos(angle) * out];
  };
  const paint = (fill: string, more: number) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    for (let i = from; i <= to; i++) ctx.lineTo(...side(more + 0.0001, i));
    for (let i = to; i >= from; i--) ctx.lineTo(...side(-more - 0.0001, i));
    ctx.closePath();
    ctx.fill();
  };
  paint(deep(look, color, 0.72), Math.max(0.016, 1.1 / pixel));
  paint(color, 0);
  // A light edge, because tongues are wet
  pen.stroke(light(look, color, 0.5), 0.013, (c) => {
    for (let i = from; i <= to; i++) c.lineTo(spots[i][0], spots[i][1] - spots[i][2] * 0.4);
  });
}

/** Tongues over and under each other in turn */
function weave(pen: Pen, tongues: readonly Tongue[]) {
  for (const tongue of tongues) {
    const [x, y, w] = tongue.spots[0];
    pen.ball(tongue.color, x, y, w, w, 0, 0.032);
    lick(pen, tongue);
  }
  for (let a = 0; a < tongues.length; a++) for (let b = a; b < Math.min(tongues.length, a + 5); b++) {
    const [one, two] = [tongues[a], tongues[b]];
    if (one.bounds[1] < two.bounds[0] || two.bounds[1] < one.bounds[0] || one.bounds[3] < two.bounds[2] || two.bounds[3] < one.bounds[2]) continue;
    let count = 0;
    for (let i = 0; i < one.spots.length - 1; i++) for (let j = a === b ? i + 6 : 0; j < two.spots.length - 1; j++) {
      const [p, q, r, s] = [one.spots[i], one.spots[i + 1], two.spots[j], two.spots[j + 1]];
      if (Math.max(p[0], q[0]) < Math.min(r[0], s[0]) || Math.max(r[0], s[0]) < Math.min(p[0], q[0])) continue;
      const cross = (o: Spot, u: Spot, v: Spot) => (u[0] - o[0]) * (v[1] - o[1]) - (u[1] - o[1]) * (v[0] - o[0]);
      if (cross(p, q, r) * cross(p, q, s) >= 0 || cross(r, s, p) * cross(r, s, q) >= 0) continue;
      if (count++ % 2 === 0) lick(pen, one, Math.max(0, i - 3), Math.min(one.spots.length - 1, i + 4));
    }
  }
}

// ── Chameleons, feet on y = 0, looking to the right ─────────

const MOUTH: Dot = [0.7, -0.385];

const skinMarks = (p: Pen, kind: number, a: string, b: string) => {
  const line = (color: string, width: number, x: number) => p.curve(color, width, [[x + 0.05, -0.75], [x - 0.03, -0.5], [x + 0.03, -0.3], [x - 0.02, 0]]);
  if (kind === 0) for (let i = 0; i < 6; i++) line(i % 2 ? b : a, 0.07, -0.42 + i * 0.145);
  else if (kind === 1) for (let i = 0; i < 24; i++) p.disc(i % 3 ? a : b, -0.4 + (i % 8) * 0.112 + (Math.floor(i / 8) % 2) * 0.056, -0.5 + Math.floor(i / 8) * 0.15, 0.042);
  else if (kind === 2) for (let i = 0; i < 6; i++) {
    const x = -0.36 + i * 0.145;
    p.facet(a, [x - 0.075, -0.33], [x, -0.48], [x + 0.075, -0.33], [x, -0.18]);
    p.facet(b, [x - 0.034, -0.33], [x, -0.4], [x + 0.034, -0.33], [x, -0.26]);
  } else if (kind === 3) for (const [y, color] of [[-0.52, a], [-0.4, b], [-0.28, a], [-0.16, b]] as const) p.stroke(color, 0.05, (c) => {
    for (let i = 0; i <= 24; i++) c.lineTo(-0.46 + i * 0.04, y + Math.sin(i * 0.95) * 0.026);
  });
  else if (kind === 4) for (const [x, y, r] of [[-0.3, -0.3, 0.1], [-0.08, -0.42, 0.12], [0.14, -0.34, 0.1], [0, -0.2, 0.075], [-0.2, -0.5, 0.06], [0.18, -0.52, 0.06]]) {
    p.disc(a, x, y, r);
    p.disc(b, x, y, r * 0.55);
  } else if (kind === 5) for (let row = 0; row < 5; row++) for (let i = 0; i < 9; i++) p.facet((row + i) % 2 ? a : b, [-0.46 + i * 0.1, -0.6 + row * 0.1], [-0.41 + i * 0.1, -0.5 + row * 0.1], [-0.51 + i * 0.1, -0.5 + row * 0.1]);
  else for (let i = 0; i < 7; i++) p.curve(i % 2 ? b : a, 0.04, [[-0.5 + i * 0.13, -0.64], [-0.4 + i * 0.13, -0.38], [-0.52 + i * 0.13, -0.1]]);
};

function chameleon(p: Pen, coat: string, a: string, b: string, kind: number, gaze: number, open: boolean, { look, line }: Wood) {
  const shade = deep(look, coat, 0.2);
  // The far legs
  for (const x of [-0.24, 0.14]) p.limb(shade, [[x + 0.06, -0.24], [x + 0.13, -0.12], [x + 0.1, 0.01]], [0.055, 0.04, 0.034], 0.022);
  // The curled tail
  const curl: Dot[] = [[-0.3, -0.26], [-0.46, -0.12]];
  for (let i = 0; i < 9; i++) curl.push(polar(0.2 - i * 0.02, 0.5 + i * 0.86, -0.63, -0.18));
  const widths = curl.map((_, i) => 0.085 - i * 0.0062);
  const tail = tube(curl, widths, 5);
  p.limb(coat, curl, widths, 0.024);
  p.clip(tail, () => curl.slice(1).forEach(([x, y], i) => i % 2 === 0 && p.disc(a, x, y, 0.05)));
  // A comb along the back
  const back: Dot[] = [[-0.36, -0.42], [-0.26, -0.52], [-0.15, -0.6], [-0.03, -0.64], [0.09, -0.64], [0.2, -0.6]];
  for (const [x, y] of back) p.poly(b, [[x - 0.045, y + 0.06], [x - 0.02, y - 0.05], [x + 0.055, y + 0.05]], 0.018);
  const body = (c: Ctx) => traceSmooth(c, [[-0.44, -0.24], [-0.36, -0.42], [-0.16, -0.57], [0.06, -0.61], [0.26, -0.54], [0.36, -0.34], [0.22, -0.16], [-0.02, -0.11], [-0.3, -0.12]]);
  p.form(coat, body, 0.026);
  p.clip(body, () => {
    skinMarks(p, kind, a, b);
    p.disc(withAlpha(look.ink, 0.13), -0.04, -0.04, 0.5, 0.13);
  });
  for (const x of [-0.27, 0.13]) {
    p.limb(coat, [[x, -0.23], [x - 0.07, -0.1], [x, 0]], [0.075, 0.048, 0.038], 0.024);
    p.limb(coat, [[x - 0.045, 0.02], [x + 0.065, 0.02]], [0.036, 0.036], 0.022);
    p.line(deep(look, coat, 0.6), 0.016, [x + 0.01, -0.005], [x + 0.01, 0.05]);
  }
  // Head with its helmet
  const head = (c: Ctx) => {
    c.moveTo(0.2, -0.3);
    c.quadraticCurveTo(0.12, -0.56, 0.24, -0.86);
    c.quadraticCurveTo(0.44, -0.76, 0.58, -0.58);
    c.quadraticCurveTo(0.72, -0.52, 0.76, -0.42);
    if (open) c.lineTo(0.56, -0.39);
    c.quadraticCurveTo(0.74, -0.34, 0.68, -0.29);
    c.quadraticCurveTo(0.46, -0.16, 0.2, -0.3);
    c.closePath();
  };
  p.form(coat, head, 0.026);
  p.clip(head, () => {
    p.curve(b, 0.05, [[0.24, -0.88], [0.26, -0.66], [0.2, -0.44]]);
    p.curve(a, 0.04, [[0.34, -0.8], [0.35, -0.68], [0.31, -0.56]]);
    p.disc(lerpColor(coat, look.single ? look.pale : a, 0.35), 0.5, -0.24, 0.22, 0.06);
  });
  if (!open) p.curve(deep(look, coat, 0.7), 0.022, [[0.44, -0.33], [0.58, -0.35], [0.72, -0.385]]);
  // An eye on a turret looks wherever it likes
  p.ball(light(look, coat, 0.34), 0.45, -0.52, 0.115, 0.115, 0, 0.022);
  p.stroke(deep(look, coat, 0.2), 0.014, (c) => c.arc(0.45, -0.52, 0.082, 0, TAU));
  const [ex, ey] = polar(0.045, gaze, 0.45, -0.52);
  p.ball(look.pale, ex, ey, 0.052, 0.052, 0, 0.014);
  p.disc(line, ...polar(0.012, gaze, ex, ey), 0.027);
}

// ── What they catch; the tongue sticks to the origin ─────────

const CATCHES: readonly ((p: Pen, wood: Wood) => void)[] = [
  (p, { look, red, green, line }) => {
    p.curve(line, 0.024, [[-0.1, 0.14], [-0.04, 0], [0.04, -0.12]]);
    p.curve(line, 0.024, [[0.12, 0.12], [0.1, 0], [0.04, -0.12]]);
    p.blob(green, [[0.04, -0.12], [0.16, -0.2], [0.28, -0.14], [0.16, -0.08]], 0.02);
    for (const [x, y] of [[-0.11, 0.16], [0.13, 0.15]]) {
      p.ball(red, x, y, 0.105, 0.1, 0, 0.022);
      p.disc(light(look, red, 0.7), x - 0.035, y - 0.035, 0.022);
    }
  },
  // A button
  (p, { look, blue }) => {
    p.ball(blue, 0.04, 0, 0.16, 0.16, 0, 0.024);
    p.stroke(light(look, blue, 0.5), 0.022, (c) => c.arc(0.04, 0, 0.115, 0, TAU));
    for (const [x, y] of [[-0.03, -0.03], [0.03, -0.03], [-0.03, 0.03], [0.03, 0.03]]) p.disc(deep(look, blue, 0.75), 0.04 + x * 1.2, y * 1.2, 0.02);
  },
  // The kite of somebody else
  (p, { look, red, yellow, blue }) => {
    p.at(0.06, -0.12, 1, (q) => {
      const tail: Dot[] = [[-0.0, 0.3], [-0.1, 0.42], [0.02, 0.54], [-0.08, 0.68], [0.02, 0.8]];
      q.curve(deep(look, red, 0.5), 0.02, tail);
      for (const [x, y] of tail.slice(1)) for (const s of [-1, 1]) q.poly(s < 0 ? blue : yellow, [[x, y], [x + s * 0.09, y - 0.045], [x + s * 0.09, y + 0.045]], 0.016);
      q.poly(red, [[0, -0.36], [0.24, -0.06], [0, 0.32], [-0.24, -0.06]], 0.024);
      q.facet(yellow, [0, -0.34], [0.22, -0.06], [0, -0.06]);
      q.facet(yellow, [0, 0.3], [-0.22, -0.06], [0, -0.06]);
      q.line(deep(look, red, 0.6), 0.016, [0, -0.35], [0, 0.3]);
      q.line(deep(look, red, 0.6), 0.016, [-0.23, -0.06], [0.23, -0.06]);
    }, 0.5);
  },
  // The fly with the helmet is out of reach and not impressed
  (p, { look, line, red, blue }) => {
    p.at(0.36, -0.04, 1.15, (q) => {
      for (const s of [-1, 1]) q.ball(lerpColor(look.pale, blue, 0.16), s * 0.15, -0.09, 0.14, 0.065, s * -0.5, 0.016);
      const fur = look.single ? toned(look, look.brights[0], 0.5) : lerpColor(look.ink, look.pale, 0.42);
      q.ball(fur, 0, 0.08, 0.09, 0.12, 0, 0.02);
      for (const y of [0.07, 0.13]) q.line(deep(look, fur, 0.4), 0.02, [-0.07, y], [0.07, y]);
      for (const s of [-1, 1]) q.line(line, 0.016, [s * 0.07, 0.04], [s * 0.14, 0.09], [s * -0.03, 0.055]);
      q.ball(fur, 0, -0.08, 0.115, 0.1, 0, 0.02);
      for (const s of [-1, 1]) {
        q.ball(look.pale, s * 0.055, -0.065, 0.05, 0.045, 0, 0.014);
        q.disc(line, s * 0.055 - 0.012, -0.055, 0.018);
        q.line(fur, 0.04, [s * 0.1, -0.1], [s * 0.012, -0.095]);
        q.line(line, 0.014, [s * 0.105, -0.08], [s * 0.01, -0.075]);
      }
      q.line(line, 0.014, [-0.03, 0.0], [0.03, 0.0]);
      q.form(red, (c) => {
        c.moveTo(-0.13, -0.11);
        c.bezierCurveTo(-0.13, -0.27, 0.13, -0.27, 0.13, -0.11);
        c.quadraticCurveTo(0, -0.145, -0.13, -0.11);
      }, 0.02);
      q.line(look.pale, 0.03, [0, -0.225], [0, -0.14]);
    });
    for (const a of [-0.6, 0, 0.6]) p.line(p.look.night ? look.pale : line, 0.018, polar(0.09, a), polar(0.14, a));
  },
  // A cup of tea without a drop lost
  (p, { look, yellow, blue }) => {
    p.ball(look.pale, 0.08, 0.13, 0.2, 0.035, 0, 0.02);
    p.arc(deep(look, blue, 0.4), 0.075, 0.22, 0, 0.055, -1.4, 1.5);
    p.arc(light(look, blue, 0.2), 0.036, 0.22, 0, 0.055, -1.4, 1.5);
    p.form(light(look, blue, 0.2), (c) => {
      c.moveTo(-0.08, -0.1);
      c.quadraticCurveTo(-0.07, 0.13, 0.08, 0.13);
      c.quadraticCurveTo(0.23, 0.13, 0.24, -0.1);
      c.closePath();
    }, 0.022);
    p.ball(yellow, 0.08, -0.1, 0.16, 0.036, 0, 0.018);
    for (const x of [0, 0.08, 0.16]) p.disc(look.pale, x, 0.01, 0.024);
    for (const x of [0.03, 0.13]) p.curve(look.night ? look.pale : lerpColor(look.bg, look.ink, 0.3), 0.018, [[x, -0.17], [x + 0.03, -0.22], [x - 0.01, -0.27], [x + 0.02, -0.32]]);
  },
  // A balloon with the string
  (p, { look, red, line }) => {
    p.curve(line, 0.018, [[0.1, 0.05], [0.06, 0.2], [0.14, 0.32], [0.08, 0.44]]);
    p.poly(red, [[0.1, 0.0], [0.05, 0.07], [0.15, 0.07]], 0.02);
    p.ball(red, 0.1, -0.19, 0.17, 0.205, 0, 0.024);
    p.disc(light(look, red, 0.65), 0.04, -0.27, 0.035, 0.055, 0.4);
  },
  // A pocket watch: it was late anyway
  (p, { look, yellow, line }) => {
    p.ball(yellow, 0.06, -0.12, 0.035, 0.035, 0, 0.018);
    p.ball(yellow, 0.06, 0.06, 0.16, 0.16, 0, 0.024);
    p.ball(look.pale, 0.06, 0.06, 0.115, 0.115, 0, 0.014);
    for (let i = 0; i < 12; i++) p.disc(line, ...polar(0.09, i * 0.524, 0.06, 0.06), i % 3 ? 0.008 : 0.014);
    p.line(line, 0.02, [0.06, -0.01], [0.06, 0.06], [0.11, 0.08]);
  },
];
/** Index of the catch, or -1 for the tongue of the neighbour */
const TURNS = [0, 3, 2, -1, 1, 5, 4, -1, 6];

const broadLeaf = (p: Pen, color: string, x: number, y: number, turn: number, long: number) => p.at(x, y, long, (q) => {
  const outline = (c: Ctx) => {
    c.moveTo(0, 0);
    c.bezierCurveTo(0.12, -0.36, 0.7, -0.42, 1, 0);
    c.bezierCurveTo(0.7, 0.36, 0.14, 0.3, 0, 0);
  };
  q.form(color, outline, 0.05);
  q.clip(outline, () => q.facet(deep(q.look, color, 0.13), [0, 0], [1, 0], [1, 0.5], [0, 0.5]));
  const vein = light(q.look, color, 0.36);
  q.line(vein, 0.034, [0, 0], [0.9, 0]);
  for (const t of [0.2, 0.4, 0.6]) for (const s of [-1, 1]) q.line(vein, 0.024, [t, 0], [t + 0.16, s * 0.2]);
}, turn);

// scheme-mode: semantic — a warm hue becomes the tongues, green the leaves
export const chameleonTongueArcs: PatternGenerator = {
  name: 'chameleon-tongue-arcs',
  displayName: 'Chameleon Tongue Arcs',
  description:
    'Chameleons fish with their tongues over great distances: the tongues fly in long curves over and under each other and catch a cherry, a button, a cup of tea and another tongue, one has brought back a kite, and a fly with a small helmet is not impressed.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const chameleonSize = getParam(options, paramDefs, 'chameleonSize');
    const far = getParam(options, paramDefs, 'reach');
    const branches = getParam(options, paramDefs, 'branches');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.275, 60);
    const [slideX, slideY, first, step, firstCoat] = rolls(forkRand(rand), 5);
    const animalAt = forkPlaces(rand);
    const leafAt = forkPlaces(rand);
    const backAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.024);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const reach = halfX + 0.2;

    const hue = (angle: number, level: number) => (single ? toned(look, brights[0], level) : near(look, angle, level));
    const wood: Wood = {
      look,
      line: lerpColor(ink, brights[0], 0.06),
      red: hue(4, single ? 0.4 : 0.52),
      yellow: hue(46, 0.78),
      blue: hue(215, 0.48),
      green: hue(130, single ? 0.36 : 0.44),
      brown: hue(24, night ? 0.4 : 0.44),
      tongue: single ? toned(look, brights[0], night ? 0.92 : 0.2) : toned(look, lerpColor(near(look, 350, 0.62), near(look, 4, 0.6), 0.4), night ? 0.68 : 0.58),
    };
    const ground = night ? toned(look, lerpColor(bg, wood.green, 0.4), 0.2) : lerpColor(bg, single ? wood.green : hue(110, 0.72), single ? 0.1 : 0.3);
    pen.flat(ground, -reach, -halfY - 0.1, reach * 2, halfY * 2 + 0.2);
    // Large pale leaves far behind
    for (let row = Math.floor(-halfY / 0.8) - 1; row * 0.8 < halfY + 1; row++) for (let col = Math.floor(-reach / 1.1) - 1; col * 1.1 < reach + 1; col++) {
      const [jx, jy, turn, size, tint] = rolls(backAt(row, col), 5);
      const color = lerpColor(ground, tint < 0.5 ? wood.green : wood.yellow, night ? 0.16 : 0.17);
      pen.at((col + jx) * 1.1, (row + jy) * 0.8, 0.8 + size * 0.5, (p) => {
        p.form(color, (c) => {
          c.moveTo(0, 0);
          c.bezierCurveTo(0.12, -0.36, 0.7, -0.42, 1, 0);
          c.bezierCurveTo(0.7, 0.36, 0.14, 0.3, 0, 0);
        }, 0);
        p.line(ground, 0.02, [0.05, 0], [0.9, 0]);
      }, turn * TAU);
    }

    const coats = single ? [0.52, 0.8, 0.36, 0.68].map((level) => toned(look, brights[0], level)) : [hue(130, 0.56), hue(210, 0.58), hue(28, 0.62), hue(175, 0.6), hue(330, 0.6), hue(50, 0.74), hue(280, 0.55)];
    const [across, down] = [1.58, 1.42];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.4 + 0.25];
    const stride = pick([1, 2, 4, 5, 7, 8], step);
    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const y = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const bend = (x: number) => y + Math.sin(x * 0.85 + row * 1.9) * 0.1;
      const [from, to] = [Math.floor((-halfX - shift) / across) - 3, Math.ceil((halfX - shift) / across) + 3];
      const branch = (color: string, more: number) => pen.stroke(color, more, (c) => {
        for (let x = Math.floor(-reach / 0.2) * 0.2; x <= reach + 0.2; x += 0.2) c.lineTo(x, bend(x) + 0.06);
      });
      // Leaves hang behind and below the branch
      const leaves = (front: number) => {
        for (let i = Math.floor(-reach / 0.42) - 1; i * 0.42 < reach + 0.6; i++) {
          const [there, jx, turn, size, tint] = rolls(leafAt(row, i, front), 5);
          if (there > branches * (front ? 0.52 : 0.8)) continue;
          const x = (i + jx) * 0.42;
          const color = lerpColor(wood.green, tint < 0.4 ? wood.yellow : tint < 0.7 ? ink : pale, single ? 0.16 : 0.2);
          const angle = front ? Math.PI / 2 + (turn - 0.5) * 1.5 : (turn < 0.5 ? -0.55 - turn : Math.PI + 0.1 + turn);
          broadLeaf(pen, color, x, bend(x) + (front ? 0.1 : 0.02), angle, 0.34 + size * 0.2);
        }
      };
      leaves(0);
      branch(deep(look, wood.brown, 0.66), 0.17);
      branch(wood.brown, 0.125);
      branch(light(look, wood.brown, 0.24), 0.026);

      const animals = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        const [side, jx, long, high, shape, gaze, kind, tilt] = rolls(animalAt(row, col), 8);
        const way = side < 0.5 ? -1 : 1;
        const x = shift + col * across + (jx - 0.5) * 0.2;
        const lean = Math.atan2(bend(x + 0.2) - bend(x - 0.2), 0.4);
        const place = ([px, py]: Dot): Dot => {
          const [dx, dy] = [px * chameleonSize * way, py * chameleonSize];
          return [x + dx * Math.cos(lean) - dy * Math.sin(lean), bend(x) + dx * Math.sin(lean) + dy * Math.cos(lean)];
        };
        const [mx, my] = place(MOUTH);
        const serial = (col + row * 4) * stride + Math.floor(first * TURNS.length);
        const caught = TURNS[wrap(serial, TURNS.length)];
        const length = (1.05 + long * 0.85) * far;
        const go = (dx: number, dy: number): Dot => [mx + way * dx * length, my + dy];
        // Over in one arc, down and up again, or with a loop on the way
        const round = 0.17 + high * 0.05;
        const ring = (angle: number): Dot => {
          const [cx, cy] = go(0.56, -0.7);
          return [cx + way * Math.cos(angle) * round * (1.1 - angle * 0.02), cy + Math.sin(angle) * round];
        };
        const path: Dot[] =
          shape < 0.4 ? [[mx, my], go(0.12, -0.24), go(0.42, -0.62 - high * 0.14), go(0.76, -0.66 - high * 0.14), go(1, -0.3 - high * 0.2)]
          : shape < 0.72 ? [[mx, my], go(0.14, 0.05), go(0.32, -0.14), go(0.58, -0.6), go(0.82, -0.7), go(1, -0.46 - high * 0.2)]
          : [[mx, my], go(0.12, -0.24), ring(1.9), ring(0.8), ring(-0.4), ring(-1.57), ring(-2.8), ring(-4), ring(-5), go(0.86, -0.56), go(1, -0.66 - high * 0.1)];
        return { col, x, way, lean, gaze, kind, tilt, caught, path };
      });
      const color = (col: number) => lerpColor(wood.tongue, wrap(col + row, 2) ? pale : wood.red, single ? 0 : 0.16);
      const tongues = new Map(animals.filter(({ caught }) => caught >= 0).map(({ col, path }) => [col, tongueOf(path, 0.06, color(col))]));
      for (const { col, way, caught, path } of animals) {
        // This one hits the tongue of a neighbour
        const goal = caught < 0 ? (tongues.get(col + way) ?? tongues.get(col - way)) : undefined;
        if (!goal) continue;
        const [gx, gy] = goal.spots[Math.round(goal.spots.length * 0.6)];
        const [sx, sy] = path[0];
        tongues.set(col, tongueOf([[sx, sy], [sx + way * 0.26, sy - 0.2], [mix(sx, gx, 0.55), Math.min(sy, gy) - 0.32], [gx, gy]], 0.06, color(col)));
      }
      for (const { col, x, way, lean, gaze, kind, tilt } of animals) {
        if (Math.abs(x) > halfX + 1.2) continue;
        const coat = coats[wrap(col * 2 + row * 3 + Math.floor(firstCoat * coats.length), coats.length)];
        const others = [coats[wrap(col + row + 1 + Math.floor(tilt * 3), coats.length)], pale, wood.yellow, wood.red, ink];
        const a = distinct(coat, others, 90);
        const b = distinct(a, [distinct(coat, [pale, wood.yellow, ink], 90), pale, ink], 90);
        pen.at(x, bend(x), chameleonSize, (p) => chameleon(p, coat, a, b, wrap(col + row * 2 + Math.floor(kind * 2), 7), gaze * TAU, true, wood), lean, way < 0);
      }
      weave(pen, [...tongues.entries()].sort(([a], [b]) => a - b).map(([, tongue]) => tongue));
      for (const { col, way, caught, tilt } of animals) {
        const tongue = tongues.get(col);
        if (!tongue) continue;
        const [ex, ey] = tongue.spots[tongue.spots.length - 1];
        if (Math.abs(ex) > halfX + 0.9) continue;
        if (caught >= 0) pen.at(ex, ey, 1.06, (p) => CATCHES[caught](p, wood), caught === 3 ? 0 : (tilt - 0.5) * 0.5, way < 0);
        else for (let k = 0; k < 6; k++) pen.line(night ? pale : wood.line, 0.02, polar(0.1, k * 1.047, ex, ey), polar(0.16, k * 1.047, ex, ey));
        // The sticky end
        pen.ball(tongue.color, ex, ey, 0.062, 0.055, 0, 0.022);
        pen.disc(light(look, tongue.color, 0.55), ex - 0.018, ey - 0.018, 0.016);
      }
      leaves(1);
    }
    ctx.restore();
  },
};
