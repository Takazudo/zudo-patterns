import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'wolfSize', label: 'Wolf Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'voices', label: 'Voices', min: 2, max: 6, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'night', label: 'Night', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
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

interface Choir {
  look: Look;
  line: string;
  red: string;
  yellow: string;
  wood: string;
  /** Colour of the sky behind */
  sky: string;
}

// ── Voices ─────────

type Spot = [number, number, number];

/** One voice as a broad band with its own ornament */
function voice(pen: Pen, spots: readonly Spot[], color: string, kind: number) {
  const { look } = pen;
  const heading = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(spots.length - 1, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  /** A place across the band, from -1 to 1 */
  const at = (i: number, across: number): Dot => [spots[i][0] - Math.sin(heading[i]) * spots[i][2] * across, spots[i][1] + Math.cos(heading[i]) * spots[i][2] * across];
  const strip = (from: number, to: number) => (c: Ctx) => {
    for (let i = 0; i < spots.length; i++) c.lineTo(...at(i, from));
    for (let i = spots.length - 1; i >= 0; i--) c.lineTo(...at(i, to));
    c.closePath();
  };
  pen.form(color, strip(-1, 1), 0.02);
  const [pale, dark] = [light(look, color, 0.55), deep(look, color, 0.3)];
  pen.form(pale, strip(-0.92, -0.62), 0);
  pen.form(dark, strip(0.6, 0.94), 0);
  if (kind % 3 === 0) pen.form(dark, strip(-0.2, 0.16), 0);
  else for (let i = 4; i < spots.length - 2; i += 3) {
    const [x, y] = at(i, 0);
    if (kind % 3 === 1) pen.disc(pale, x, y, spots[i][2] * 0.32);
    else pen.line(pale, spots[i][2] * 0.26, at(i - 1, 0.36), at(i, -0.36), at(i + 1, 0.36));
  }
}

// ── The singers, feet on y = 0, noses to the upper right ─────────

const MOUTH: Dot = [0.36, -1.12];

const fur = (p: Pen, kind: number, a: string, b: string) => {
  if (kind === 0) for (let row = 0; row < 6; row++) for (let i = 0; i < 6; i++) {
    const [x, y] = [-0.42 + i * 0.14 + (row % 2) * 0.07, -0.72 + row * 0.13];
    p.line(row % 2 ? b : a, 0.03, [x - 0.05, y - 0.03], [x, y + 0.035], [x + 0.05, y - 0.03]);
  } else if (kind === 1) for (let i = 0; i < 7; i++) p.curve(i % 2 ? b : a, 0.05, [[-0.5 + i * 0.12, 0], [-0.44 + i * 0.12, -0.3], [-0.3 + i * 0.12, -0.55], [-0.26 + i * 0.12, -0.85]]);
  else if (kind === 2) for (let i = 0; i < 30; i++) p.disc(i % 4 ? a : b, -0.42 + (i % 6) * 0.13 + (Math.floor(i / 6) % 2) * 0.065, -0.72 + Math.floor(i / 6) * 0.15, 0.034);
  else if (kind === 3) for (const [x, y, r] of [[-0.22, -0.2, 0.15], [0.06, -0.44, 0.12], [-0.12, -0.5, 0.08], [0.18, -0.2, 0.08]]) for (const [k, color] of [[1, a], [0.62, b], [0.3, a]] as const) p.disc(color, x, y, r * k);
  else if (kind === 4) for (let i = 0; i < 6; i++) p.stroke(i % 2 ? b : a, 0.045, (c) => {
    for (let k = 0; k <= 16; k++) c.lineTo(-0.48 + k * 0.055, -0.7 + i * 0.13 + Math.sin(k * 1.1 + i) * 0.024);
  });
  else for (let i = 0; i < 18; i++) {
    const [x, y] = [-0.36 + (i % 5) * 0.15 + (Math.floor(i / 5) % 2) * 0.07, -0.66 + Math.floor(i / 5) * 0.17];
    p.blob(i % 3 ? a : b, [[x, y - 0.06], [x + 0.035, y], [x, y + 0.06], [x - 0.035, y]], 0);
  }
};

function wolf(p: Pen, coat: string, a: string, b: string, kind: number, scarf: string, extra: number, choir: Choir) {
  const { look, line, yellow } = choir;
  const chest = lerpColor(coat, look.pale, 0.66);
  // A bushy tail with a light tip
  const tail: Dot[] = [[-0.26, -0.07], [-0.48, -0.06], [-0.62, -0.2], [-0.56, -0.36]];
  const widths = [0.05, 0.095, 0.085, 0.012];
  p.limb(coat, tail, widths, 0.024);
  p.clip(tube(tail, widths), () => p.disc(chest, -0.58, -0.36, 0.13, 0.12));
  p.limb(deep(look, coat, 0.2), [[0.08, -0.4], [0.12, -0.2], [0.1, -0.02]], [0.07, 0.05, 0.045], 0.024);
  const body = (c: Ctx) => traceSmooth(c, [[-0.34, 0.01], [-0.42, -0.16], [-0.32, -0.38], [-0.14, -0.56], [-0.04, -0.78], [0.08, -0.92], [0.24, -0.84], [0.27, -0.62], [0.27, -0.4], [0.18, -0.22], [0.06, -0.12], [0.02, 0.01]]);
  p.form(coat, body, 0.026);
  p.clip(body, () => {
    fur(p, kind, a, b);
    p.blob(chest, [[0.34, -0.95], [0.14, -0.72], [0.17, -0.56], [0.1, -0.44], [0.18, -0.32], [0.4, -0.3]], 0);
  });
  p.curve(deep(look, coat, 0.6), 0.022, [[-0.12, -0.3], [0.02, -0.24], [0.02, -0.08]]);
  p.limb(coat, [[-0.12, -0.01], [0.04, -0.01]], [0.045, 0.045], 0.024);
  p.limb(coat, [[0.2, -0.46], [0.22, -0.2], [0.21, -0.03]], [0.075, 0.052, 0.046], 0.024);
  p.limb(coat, [[0.2, -0.015], [0.29, -0.015]], [0.042, 0.038], 0.024);
  // The head, thrown back
  p.at(0.15, -0.94, 1, (h) => {
    h.poly(deep(look, coat, 0.25), [[-0.06, -0.09], [-0.26, -0.17], [-0.12, 0.02]], 0.024);
    h.form(deep(look, choir.red, 0.4), (c) => {
      c.moveTo(0.06, 0.02);
      c.lineTo(0.3, 0.01);
      c.lineTo(0.24, 0.12);
      c.lineTo(0.06, 0.1);
      c.closePath();
    }, 0);
    // The lower jaw
    h.blob(chest, [[-0.02, 0.05], [0.1, 0.085], [0.25, 0.115], [0.27, 0.15], [0.12, 0.17], [-0.06, 0.15]], 0.024);
    h.form(coat, (c) => {
      c.moveTo(-0.16, 0.14);
      c.quadraticCurveTo(-0.2, -0.06, -0.06, -0.13);
      c.quadraticCurveTo(0.06, -0.16, 0.13, -0.085);
      c.lineTo(0.34, -0.065);
      c.quadraticCurveTo(0.39, -0.03, 0.35, 0.015);
      c.lineTo(0.12, 0.045);
      c.quadraticCurveTo(0.02, 0.18, -0.16, 0.14);
      c.closePath();
    });
    h.facet(chest, [0.0, 0.03], [0.13, 0.03], [0.05, 0.12], [-0.05, 0.12]);
    h.ball(line, 0.35, -0.045, 0.032, 0.03, 0, 0);
    h.poly(coat, [[-0.02, -0.11], [-0.18, -0.29], [-0.14, -0.07]], 0.024);
    h.facet(chest, [-0.05, -0.12], [-0.155, -0.235], [-0.13, -0.09]);
    h.arc(line, 0.024, 0.055, -0.045, 0.035, Math.PI + 0.2, TAU - 0.2);
    if (extra < 0.16) {
      h.stroke(yellow, 0.02, (c) => c.arc(0.06, -0.035, 0.06, 0, TAU));
      h.line(yellow, 0.02, [0, -0.04], [-0.12, -0.02]);
    }
  }, -1.02);
  p.limb(scarf, [[-0.07, -0.66], [0.1, -0.64], [0.27, -0.7]], [0.05, 0.055, 0.05], 0.024);
  p.limb(scarf, [[0.0, -0.64], [-0.06, -0.5], [-0.05, -0.38]], [0.045, 0.045, 0.055], 0.024);
  const stripe = distinct(scarf, [look.pale, line], 80);
  for (const x of [0.03, 0.13, 0.22]) p.line(stripe, 0.022, [x - 0.01, -0.685], [x, -0.605]);
  p.line(stripe, 0.022, [-0.09, -0.44], [-0.015, -0.44]);
}

/** In the back row, with ears made of paper */
function sheep(p: Pen, { look, line, wood }: Choir) {
  const wool = look.night ? lerpColor(look.pale, look.bg, 0.08) : look.pale;
  const skin = lerpColor(line, look.pale, 0.18);
  for (const x of [-0.12, 0.12]) p.limb(skin, [[x, -0.12], [x, -0.01]], [0.034, 0.03], 0.02);
  const curls: Dot[] = Array.from({ length: 11 }, (_, i) => polar(1, i * 0.571));
  for (const [x, y] of curls) p.ball(wool, x * 0.23, -0.32 + y * 0.18, 0.09, 0.085, 0, 0.022);
  p.disc(wool, 0, -0.32, 0.25, 0.2);
  for (const [x, y] of [[-0.12, -0.3], [0.05, -0.22], [0.12, -0.36]]) p.arc(lerpColor(wool, look.ink, 0.2), 0.018, x, y, 0.045, 0.2, 2.6);
  p.at(0.1, -0.56, 1, (h) => {
    for (const s of [-1, 1]) {
      h.ball(skin, s * 0.15, 0, 0.07, 0.035, s * 0.4, 0.018);
      h.poly(wood, [[s * 0.03, -0.13], [s * 0.1, -0.31], [s * 0.15, -0.1]], 0.02);
    }
    h.ball(skin, 0, 0.02, 0.115, 0.14, 0, 0.022);
    for (const [x, y] of [[-0.07, -0.1], [0.07, -0.1], [0, -0.13]]) h.ball(wool, x, y, 0.06, 0.052, 0, 0.018);
    // The eyes go to the side
    for (const s of [-1, 1]) {
      h.ball(look.pale, s * 0.045, -0.015, 0.037, 0.04, 0, 0.012);
      h.disc(line, s * 0.045 - 0.018, -0.008, 0.018);
    }
    h.line(look.pale, 0.016, [-0.03, 0.09], [0.03, 0.085]);
  });
}

/** Turns the pages; there is nothing on them but waves */
function hare(p: Pen, { look, line, red, wood }: Choir) {
  const coat = look.single ? toned(look, look.brights[0], 0.74) : lerpColor(near(look, 30, 0.62), look.pale, 0.3);
  p.line(deep(look, wood, 0.3), 0.034, [0.3, 0], [0.3, -0.42]);
  p.line(deep(look, wood, 0.3), 0.034, [0.18, 0], [0.3, -0.12], [0.42, 0]);
  p.at(0.31, -0.5, 1, (q) => {
    for (const s of [-1, 1]) {
      q.poly(look.pale, [[0, -0.1], [s * 0.19, -0.15], [s * 0.19, 0.08], [0, 0.12]], 0.022);
      for (const y of [-0.06, 0.0, 0.05]) q.curve(lerpColor(look.pale, line, 0.45), 0.013, [[s * 0.03, y + 0.005], [s * 0.08, y - 0.022], [s * 0.12, y - 0.002], [s * 0.165, y - 0.03]]);
    }
  }, 0.1);
  p.ball(look.pale, -0.24, -0.12, 0.06, 0.06, 0, 0.02);
  p.blob(coat, [[-0.02, -0.46], [-0.14, -0.3], [-0.22, -0.12], [-0.12, 0.0], [0.08, 0.0], [0.1, -0.16], [0.08, -0.34]], 0.024);
  p.limb(coat, [[-0.1, -0.01], [0.12, -0.01]], [0.045, 0.036], 0.022);
  p.limb(coat, [[0.04, -0.34], [0.14, -0.36], [0.2, -0.47]], [0.036, 0.03, 0.028], 0.022);
  for (const [x, turn] of [[-0.05, -0.35], [0.03, 0.05]]) p.at(x, -0.6, 1, (q) => {
    q.ball(coat, 0, -0.17, 0.045, 0.18, 0, 0.022);
    q.disc(lerpColor(coat, look.single ? look.pale : near(look, 350, 0.7), 0.6), 0.005, -0.16, 0.02, 0.13);
  }, turn);
  p.ball(coat, 0.01, -0.53, 0.115, 0.105, 0, 0.022);
  p.disc(line, 0.05, -0.55, 0.018);
  p.ball(red, 0.12, -0.52, 0.018, 0.015, 0, 0.01);
  p.poly(red, [[0.02, -0.4], [-0.05, -0.45], [-0.05, -0.35]], 0.018);
  p.poly(red, [[0.02, -0.4], [0.09, -0.45], [0.09, -0.35]], 0.018);
}

const fir = (p: Pen, tone: string, snow: string) => {
  p.limb(deep(p.look, tone, 0.5), [[0, 0], [0, -0.2]], [0.045, 0.04], 0.02);
  for (let i = 0; i < 4; i++) {
    const [y, w] = [-0.14 - i * 0.24, 0.34 - i * 0.068];
    p.form(i % 2 ? light(p.look, tone, 0.08) : tone, (c) => {
      c.moveTo(-w, y);
      c.quadraticCurveTo(-w * 0.35, y - 0.12, 0, y - 0.4);
      c.quadraticCurveTo(w * 0.35, y - 0.12, w, y);
      for (let k = 1; k < 6; k++) c.quadraticCurveTo(w - (k - 0.5) * w * 0.334, y + 0.07, w - k * w * 0.334, y);
      c.closePath();
    }, 0.022);
    p.curve(snow, 0.026, [[-w * 0.6, y - 0.065], [-w * 0.28, y - 0.15], [-0.03, y - 0.3]]);
  }
};

/** It has heard them practise before */
function moon(p: Pen, choir: Choir) {
  const { look, line, yellow } = choir;
  const face = look.single ? look.pale : lerpColor(yellow, look.pale, 0.6);
  for (const [r, by] of [[0.72, 0.1], [0.58, 0.18]]) p.disc(lerpColor(choir.sky, face, by), 0, 0, r);
  p.ball(face, 0, 0, 0.44, 0.44, 0, 0.026);
  const crater = lerpColor(face, look.single ? look.brights[0] : yellow, 0.4);
  for (const [x, y, r] of [[-0.16, -0.27, 0.07], [0.2, -0.24, 0.05], [0.05, 0.32, 0.055], [0.22, 0.26, 0.03]]) p.disc(crater, x, y, r, r * 0.85);
  for (const s of [-1, 1]) {
    p.arc(line, 0.03, s * 0.14, -0.08, 0.06, 0.15, Math.PI - 0.15);
    p.line(line, 0.026, [s * 0.07, -0.2], [s * 0.2, -0.17]);
    p.disc(lerpColor(face, choir.red, 0.4), s * 0.22, 0.06, 0.06, 0.04);
    // Hands over the ears
    p.limb(face, [[s * 0.36, 0.36], [s * 0.6, 0.26], [s * 0.52, 0.02]], [0.045, 0.045, 0.05], 0.024);
    p.ball(face, s * 0.46, -0.03, 0.095, 0.12, s * 0.2, 0.024);
    for (const y of [-0.08, -0.03, 0.02]) p.line(deep(look, face, 0.35), 0.016, [s * 0.4, y - 0.01], [s * 0.47, y]);
  }
  p.curve(line, 0.028, [[-0.08, 0.13], [-0.03, 0.105], [0.03, 0.14], [0.08, 0.115]]);
}

// scheme-mode: semantic — a blue hue becomes the night, the light end the moon
export const wolfMoonChoir: PatternGenerator = {
  name: 'wolf-moon-choir',
  displayName: 'Wolf Choir Practice',
  description:
    'The wolves have choir practice: they howl in several voices, and the sound flows as broad bands over the hills. A small one is always too early, a sheep in the back row hopes that nobody looks, a hare turns the pages and the moon holds its ears.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const wolfSize = getParam(options, paramDefs, 'wolfSize');
    const voices = getParam(options, paramDefs, 'voices');
    const dusk = getParam(options, paramDefs, 'night');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.262, 58);
    const [slideX, moonAt, firstCoat, sway, drift, firstGuest] = rolls(forkRand(rand), 6);
    const wolfAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);
    const skyAt = forkPlaces(rand);
    const hillAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.024);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const edge = halfY / getOversampleScale(options);
    const reach = halfX + 0.2;

    const hue = (angle: number, level: number) => (single ? toned(look, brights[0], level) : near(look, angle, level));
    const deepest = hue(225, night ? 0.14 : 0.2);
    const sky = night ? lerpColor(hue(225, 0.42), deepest, 0.2 + dusk * 0.8) : lerpColor(lerpColor(bg, hue(225, 0.6), 0.35), deepest, dusk * 0.95);
    const choir: Choir = {
      look,
      line: lerpColor(ink, single ? brights[0] : hue(225, 0.2), 0.08),
      red: hue(4, single ? 0.42 : 0.52),
      yellow: hue(46, 0.8),
      wood: hue(26, 0.44),
      sky,
    };
    pen.flat(sky, -reach, -halfY - 0.1, reach * 2, halfY * 2 + 0.2);
    const moonY = -edge + 0.56;
    const moons = Array.from({ length: Math.ceil((reach * 2) / 11) + 3 }, (_, i) => (Math.floor(-reach / 11) - 1 + i) * 11 + (moonAt - 0.5) * 2.2);
    const nearMoon = (x: number, y: number) => Math.min(...moons.map((mx) => Math.hypot(x - mx, y - moonY)));
    // Stars keep away from the moon
    for (let row = Math.floor(-halfY / 0.36) - 1; row * 0.36 < halfY; row++) for (let col = Math.floor(-reach / 0.5) - 1; col * 0.5 < reach; col++) {
      const [there, jx, jy, size] = rolls(skyAt(row, col), 4);
      const [x, y] = [(col + jx) * 0.5, (row + jy) * 0.36];
      if (there > 0.12 + dusk * 0.6 || nearMoon(x, y) < 1.5) continue;
      pen.disc(lerpColor(sky, choir.yellow, 0.75), x, y, 0.013 + size * 0.016);
    }
    for (const x of moons) pen.at(x, moonY, 1, (p) => moon(p, choir));

    const coats = single ? [0.56, 0.78, 0.42, 0.9].map((level) => toned(look, brights[0], level)) : [lerpColor(hue(215, 0.56), pale, 0.3), hue(26, 0.52), lerpColor(ink, pale, 0.62), hue(285, 0.56), hue(40, 0.7), hue(170, 0.52), lerpColor(pale, hue(30, 0.7), 0.2)];
    const sounds = (single ? [0.9, 0.62, 0.76, 0.5, 0.84, 0.68].map((level) => toned(look, brights[0], level)) : [choir.yellow, hue(4, 0.6), hue(165, 0.66), hue(290, 0.62), hue(210, 0.68), hue(28, 0.7)]).map((color) => (contrastRatio(color, sky) >= 1.5 ? color : light(look, color, 0.42)));
    const [across, down] = [1.08, 1.56];
    const offX = (slideX - 0.5) * across;
    for (let row = 0; -edge + 2.16 + (row - 1) * down < halfY + 0.6; row++) {
      const y = -edge + 2.16 + row * down;
      const way = row % 2 ? -1 : 1;
      const shift = offX + (row % 2) * across * 0.5;
      const hill = (x: number) => y + Math.sin(x * 0.95 + row * 2.2 + sway * 6) * 0.13 + Math.sin(x * 2.3 + row) * 0.03;
      const [from, to] = [Math.floor((-halfX - shift) / across) - voices - 3, Math.ceil((halfX - shift) / across) + voices + 3];

      const singers = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        const [jx, tint, kind, extra, scale, jy] = rolls(wolfAt(row, col), 6);
        const x = shift + col * across + (jx - 0.5) * 0.12;
        const size = wolfSize * (0.86 + scale * 0.14);
        return { col, x, foot: hill(x) + jy * 0.05, tint, kind, extra, size, part: wrap(col * way + row, voices) };
      });
      // The voices flow with one common current
      const step = 0.62 / voices;
      const current = (x: number, lane: number): Dot => {
        let ly = y - 0.98 - (lane + 0.5) * step + Math.sin(x * 1.25 + row * 1.7 + drift * 6) * 0.13 + Math.sin(x * 2.9 + lane * 0.35 + sway * 6) * 0.045;
        for (const mx of moons) {
          // It goes around the moon
          const far = Math.abs(x - mx);
          if (far < 1.1) ly = Math.max(ly, moonY + Math.sqrt(1.21 - far * far) * 0.62 + 0.06 + (voices - lane - 0.5) * step * 0.72);
        }
        return [x, ly];
      };
      const sing = (parts: number) => {
        for (const { x, foot, size, part } of singers) {
          if (part % 2 !== parts) continue;
          const [mx, my] = [x + MOUTH[0] * size * way, foot + MOUTH[1] * size];
          const path: Dot[] = [[mx, my], [mx + way * 0.07, my - 0.13]];
          const long = voices * across + 0.5;
          for (let d = 0.42; d < long; d += 0.26) path.push(current(mx + way * d, part));
          const count = path.length - 1;
          const widths = path.map((_, i) => step * 0.52 * Math.min(1, 0.16 + (i / 5) ** 1.1) * Math.min(1, (count - i) / 3 + 0.06));
          if (Math.max(mx, mx + way * long) < -halfX - 0.3 || Math.min(mx, mx + way * long) > halfX + 0.3) continue;
          voice(pen, sampleLimb(path, widths, 4), sounds[part % sounds.length], part);
        }
      };
      const green = hue(150, night ? 0.3 : 0.36);
      const trees = (front: boolean) => {
        for (let i = Math.floor(-reach / 0.8) - 1; i * 0.8 < reach + 0.8; i++) {
          const [there, jx, size, tint] = rolls(hillAt(row, i, front ? 1 : 0), 4);
          if (there > (front ? 0.26 : 0.5)) continue;
          const x = (i + jx) * 0.8;
          // Nothing stands in front of the moon
          if (row === 0 && moons.some((mx) => Math.abs(x - mx) < 0.85)) continue;
          pen.at(x, hill(x) + 0.03, 0.86 + size * 0.5, (p) => fir(p, lerpColor(green, sky, front ? 0.12 : 0.34 + tint * 0.1), lerpColor(green, pale, front ? 0.5 : 0.24)));
        }
      };
      trees(false);
      sing(0);
      trees(true);
      sing(1);

      // The hill
      const land = lerpColor(hue(row % 2 ? 150 : 170, night ? 0.26 : 0.34), sky, 0.08);
      const slope = (more: number) => (c: Ctx) => {
        for (let x = Math.floor(-reach / 0.2) * 0.2; x <= reach + 0.2; x += 0.2) c.lineTo(x, hill(x) - 0.06 + more);
        c.lineTo(reach + 0.2, halfY + 1);
        c.lineTo(-reach - 0.2, halfY + 1);
        c.closePath();
      };
      pen.form(light(look, land, 0.34), slope(0), 0.022);
      pen.form(land, slope(0.05), 0);
      for (let k = 1; k < 4; k++) pen.stroke(light(look, land, 0.14), 0.02, (c) => {
        for (let x = Math.floor(-reach / 0.2) * 0.2; x <= reach + 0.2; x += 0.2) c.lineTo(x, hill(x) + 0.08 + k * 0.13 + Math.sin(x * 1.6 + k * 2) * 0.03);
      });
      for (let i = Math.floor(-reach / 0.3) - 1; i * 0.3 < reach; i++) {
        const [there, jx, jy, tall] = rolls(hillAt(row, i, 2), 4);
        if (there > 0.5) continue;
        const [x, w] = [(i + jx) * 0.3, 0.06 + tall * 0.07];
        const base = hill(x) + 0.05 + jy * 0.4;
        for (const a of [-0.4, 0, 0.4]) pen.line(light(look, land, 0.4), 0.018, [x, base], [x + Math.sin(a) * w, base - w]);
      }

      // Guests stand in the gaps, the sheep behind everybody
      const guests = (front: boolean) => {
        for (const { col, x: here } of singers) {
          const [jx, early] = rolls(guestAt(row, col), 2);
          const x = here + across * 0.52 * way + (jx - 0.5) * 0.06;
          if (Math.abs(x) > halfX + 0.8) continue;
          const guest = wrap(col + row * 2 + Math.floor(firstGuest * 6), 6);
          if (front === (guest === 0)) continue;
          const foot = hill(x);
          const mirror = way < 0;
          if (guest === 0) pen.at(x, foot - 0.04, 0.98, (p) => sheep(p, choir), 0, !mirror);
          else if (guest === 2) pen.at(x, foot + 0.2, 0.84, (p) => hare(p, choir), 0, !mirror);
          else if (guest === 4) {
            // Always too early: a short voice of its own
            const [mx, my] = [x + MOUTH[0] * 0.5 * way, foot + 0.16 + MOUTH[1] * 0.5];
            const path: Dot[] = [[mx, my], [mx + way * 0.05, my - 0.12], [mx + way * 0.02, my - 0.24], [mx - way * 0.09, my - 0.25], [mx - way * 0.09, my - 0.15], [mx - way * 0.01, my - 0.15]];
            voice(pen, sampleLimb(path, [0.01, 0.028, 0.034, 0.03, 0.02, 0.006], 5), sounds[(row + 1) % sounds.length], 0);
            const coat = coats[wrap(col + 2 + Math.floor(firstCoat * 7), coats.length)];
            pen.at(x, foot + 0.16, 0.5, (p) => wolf(p, coat, light(look, coat, 0.5), deep(look, coat, 0.35), 2, choir.red, 1, choir), early * 0.1, mirror, 0.036);
          }
        }
      };
      guests(false);
      for (const { col, x, foot, tint, kind, extra, size, part } of singers) {
        if (Math.abs(x) > halfX + 0.8) continue;
        const coat = coats[wrap(col * 2 + row * 3 + Math.floor(firstCoat * coats.length), coats.length)];
        const a = distinct(coat, [tint < 0.5 ? light(look, coat, 0.6) : deep(look, coat, 0.5), light(look, coat, 0.75), deep(look, coat, 0.7)], 60);
        const b = distinct(coat, [tint < 0.5 ? deep(look, coat, 0.45) : light(look, coat, 0.5), pale, ink], 60);
        pen.disc(withAlpha(ink, 0.3), x - 0.05 * way, foot + 0.03, 0.42 * size, 0.055);
        pen.at(x, foot + 0.02, size, (p) => wolf(p, coat, a, b, wrap(col + row + Math.floor(kind * 2), 6), distinct(coat, [sounds[part % sounds.length], choir.red, pale], 70), extra, choir), 0, way < 0);
      }
      guests(true);
    }
    ctx.restore();
  },
};
