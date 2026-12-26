import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'jackSize', label: 'Jack Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'throw', label: 'Throw', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'hands', label: 'Hands', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.75 }),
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

// ── People, one unit tall, standing on y = 0 ─────────

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top' | 'swim' | 'sou';
function drawHat(pen: Pen, hat: Hat, color: string, front: boolean) {
  const { look } = pen;
  const dome = (low = -0.42, high = -1.5) => (c: Ctx) => {
    c.moveTo(-1.06, low);
    c.bezierCurveTo(-1.1, high, 1.08, high, 1.04, low - 0.06);
    c.quadraticCurveTo(0, low - 0.22, -1.06, low);
  };
  if (hat === 'cap') {
    pen.form(color, dome());
    pen.form(deep(look, color, 0.2), (c) => {
      if (front) {
        c.moveTo(-0.7, -0.56);
        c.quadraticCurveTo(0, -0.2, 0.7, -0.56);
        c.quadraticCurveTo(0, -0.82, -0.7, -0.56);
      } else {
        c.moveTo(0.3, -0.58);
        c.quadraticCurveTo(1.1, -0.72, 1.62, -0.36);
        c.quadraticCurveTo(1, -0.4, 0.3, -0.4);
      }
      c.closePath();
    });
  } else if (hat === 'bobble') {
    pen.form(color, dome(-0.4, -1.7));
    pen.limb(light(look, color, 0.4), [[-1.02, -0.46], [0, -0.62], [1, -0.5]], [0.17, 0.17, 0.17]);
    pen.ball(light(look, color, 0.5), 0, -1.5, 0.3);
  } else if (hat === 'straw') {
    pen.ball(color, 0, -0.55, 1.75, 0.36, front ? 0 : -0.06);
    pen.form(color, (c) => {
      c.moveTo(-0.86, -0.6);
      c.bezierCurveTo(-0.84, -1.6, 0.8, -1.6, 0.84, -0.64);
      c.quadraticCurveTo(0, -0.42, -0.86, -0.6);
    });
    pen.stroke(distinct(color, [near(look, 4, 0.42), look.ink, look.pale], 80), 0.16, (c) => {
      c.moveTo(-0.84, -0.72);
      c.quadraticCurveTo(0, -0.52, 0.82, -0.74);
    });
  } else if (hat === 'top') {
    pen.box(color, -0.72, -1.75, 1.44, 1.15, [0.12, 0.12, 0, 0]);
    pen.box(color, -1.3, -0.74, 2.6, 0.2, 0.1);
    pen.flat(distinct(color, [near(look, 4, 0.42), look.pale], 80), -0.7, -0.98, 1.4, 0.22);
  } else if (hat === 'baker') {
    for (const [x, y, r] of [[-0.62, -1.42, 0.52], [0.6, -1.42, 0.5], [0, -1.66, 0.6]]) pen.ball(color, x, y, r);
    pen.box(color, -0.82, -1.36, 1.64, 0.88, 0.1);
    pen.flat(color, -0.7, -1.5, 1.4, 0.4);
    for (const x of [-0.36, 0.02, 0.4]) pen.line(deep(look, color, 0.22), 0.05, [x, -1.24], [x + 0.02, -0.82]);
  } else if (hat === 'scarf' || hat === 'veil') {
    pen.form(color, (c) => {
      c.moveTo(front ? 1.02 : 0.8, -0.36);
      c.bezierCurveTo(1, -1.5, -0.7, -1.6, -1.12, -0.5);
      c.quadraticCurveTo(-1.34, 0.4, -0.9, front ? 0.3 : 0.95);
      c.quadraticCurveTo(-0.8, 0, front ? -0.72 : -0.5, -0.3);
      c.quadraticCurveTo(0.1, -0.74, front ? 1.02 : 0.8, -0.36);
    });
    if (hat === 'scarf') pen.blob(color, [[-0.95, 0.5], [-1.5, 0.7], [-1.2, 0.9], [-1.3, 1.3], [-0.85, 1]]);
  } else if (hat === 'turban') {
    pen.blob(color, [[-1.12, -0.36], [-1.2, -1], [-0.5, -1.55], [0.4, -1.56], [1.12, -1.04], [1.06, -0.42], [0.1, -0.62]]);
    for (const k of [0, 1, 2]) pen.curve(deep(look, color, 0.35), 0.06, [[-1.05 + k * 0.26, -0.52 - k * 0.32], [-0.1 + k * 0.16, -0.74 - k * 0.3], [1 - k * 0.06, -0.66 - k * 0.3]]);
  } else if (hat === 'helmet') {
    pen.form(color, dome(-0.3, -1.62));
    pen.line(light(look, color, 0.5), 0.12, [-0.4, -1.1], [0.36, -1.12]);
  } else if (hat === 'band') pen.stroke(color, 0.24, (c) => {
    c.moveTo(-0.98, -0.36);
    c.quadraticCurveTo(0, -0.74, 0.94, -0.42);
  });
  else if (hat === 'swim') {
    pen.form(color, dome(-0.22, -1.62));
    for (const [x, y] of [[-0.6, -0.72], [0, -0.98], [0.6, -0.72]]) {
      for (let i = 0; i < 5; i++) pen.disc(light(look, color, 0.65), ...polar(0.16, (i / 5) * TAU, x, y), 0.13);
      pen.disc(deep(look, color, 0.4), x, y, 0.09);
    }
  } else if (hat === 'sou') {
    pen.ball(color, front ? 0 : -0.24, -0.42, 1.42, 0.34, front ? 0 : -0.24);
    pen.form(color, dome(-0.42, -1.6));
  } else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
}

/** The middle of the picture is the origin, and one unit is `share` of its short side. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, 0.012), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

// ── Jacks ─────────

interface Metal {
  main: string;
  dark: string;
  light: string;
}
type Turn = readonly [number, number, number];

/** The six arms of a jack in space, turned by three angles; z points to us. */
function armsOf([a, b, c]: Turn): [number, number, number, boolean][] {
  const spin = ([x, y, z]: readonly [number, number, number]): [number, number, number] => {
    const [x1, y1] = [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
    const [y2, z2] = [y1 * Math.cos(b) - z * Math.sin(b), y1 * Math.sin(b) + z * Math.cos(b)];
    return [x1 * Math.cos(c) + z2 * Math.sin(c), y2, -x1 * Math.sin(c) + z2 * Math.cos(c)];
  };
  // One axis has points and the others have knobs
  return ([[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const).map((arm) => [...spin(arm), arm[2] !== 0] as [number, number, number, boolean]).sort((p, q) => p[2] - q[2]);
}

/** A jack with a radius of one: arms to the back first, light from above left */
function drawJack(pen: Pen, turn: Turn, { main, dark, light: shine }: Metal, arms = armsOf(turn)) {
  const rim = Math.max(0.055, 1.1 / pen.pixel);
  const paint = (x: number, y: number, z: number, point: boolean) => {
    const long = Math.hypot(x, y);
    const near_ = 1 + z * 0.16;
    const [ux, uy] = long > 0.001 ? [x / long, y / long] : [1, 0];
    const [w0, w1] = [0.15, (point ? 0.075 : 0.115) * near_];
    const [ex, ey] = [x * 0.78, y * 0.78];
    // How much light this arm catches
    const lit = -ux * 0.5 - uy * 0.86;
    const tone = z < -0.2 ? lerpColor(main, dark, 0.55) : lit > 0.1 ? lerpColor(main, shine, 0.22) : lit < -0.4 ? lerpColor(main, dark, 0.35) : main;
    pen.poly(tone, [[-uy * w0, ux * w0], [ex - uy * w1, ey + ux * w1], [ex + uy * w1, ey - ux * w1], [uy * w0, -ux * w0]], rim);
    if (z > -0.2) {
      const side = -uy * 0.5 + ux * 0.86 < 0 ? 1 : -1;
      pen.line(shine, 0.05, [(-uy * w0 * 0.45 * side) + ux * 0.2, ux * w0 * 0.45 * side + uy * 0.2], [ex * 0.9 - uy * w1 * 0.45 * side, ey * 0.9 + ux * w1 * 0.45 * side]);
    }
    const r = (point ? 0.12 : 0.21) * near_;
    pen.ball(tone, x * 0.86, y * 0.86, r, undefined, 0, rim);
    if (!point) pen.arc(withAlpha(dark, 0.7), r * 0.3, x * 0.86, y * 0.86, r * 0.8, 0.2, 1.6);
    pen.disc(shine, x * 0.86 - r * 0.32, y * 0.86 - r * 0.38, r * 0.3, r * 0.22, -0.7);
  };
  for (const [x, y, z, point] of arms) if (z < 0) paint(x, y, z, point);
  pen.ball(main, 0, 0, 0.2, undefined, 0, rim);
  for (const [x, y, z, point] of arms) if (z >= 0) paint(x, y, z, point);
  if (arms[5][2] < 0.8) pen.disc(shine, -0.05, -0.07, 0.07, 0.05, -0.6);
}

/** One that lands on two feet, with arms spread and the head to one side */
const BOWING: [number, number, number, boolean][] = [[0, 0, -1, true], [-0.92, -0.3, -0.3, false], [-0.48, 0.86, 0.1, false], [0.52, 0.86, 0.1, false], [0.94, 0.06, 0.3, false], [0.34, -0.9, 0.35, false]];

/** A rubber ball with bold bands */
function drawRubberBall(pen: Pen, one: string, two: string, kind: number, line: string, shine: string) {
  const shape = (c: Ctx) => c.arc(0, 0, 1, 0, TAU);
  pen.form(one, shape, 0.06, line);
  pen.clip(shape, () => {
    if (kind === 0) for (const y of [-0.55, 0.3]) pen.stroke(two, 0.34, (c) => c.ellipse(0, y, 1.3, 0.34, 0, 0.1, Math.PI - 0.1));
    else if (kind === 1) for (let i = 0; i < 4; i++) pen.form(two, (c) => {
      c.moveTo(-0.3, -0.5);
      c.arc(-0.3, -0.5, 2, i * 1.571, i * 1.571 + 0.785);
    }, 0);
    else {
      pen.stroke(two, 0.36, (c) => c.arc(-1.0, 0.2, 1.1, -1.2, 1.2));
      pen.stroke(two, 0.36, (c) => c.arc(1.3, -0.4, 1.1, 2, 4.4));
    }
    pen.form(withAlpha(line, 0.2), (c) => {
      c.arc(0, 0, 1.02, 0, TAU);
      c.arc(-0.24, -0.28, 1.05, 0, TAU, true);
    }, 0);
  });
  pen.disc(shine, -0.42, -0.5, 0.2, 0.12, -0.7);
}

/** A player with one large hand. The wrist is at the origin and the fingers point up. */
function drawHand(pen: Pen, skin: string, cloth: string, band: string, open: number, old: boolean, nails: string | null, hair: string, low: string, style: number) {
  const { look } = pen;
  const shade = lerpColor(skin, look.ink, 0.24);
  // The player lies on the floor, seen from above
  for (const [x, k] of [[-0.62, 0], [-0.2, 1]]) {
    pen.limb(low, [[x, 1.9], [x - 0.02 + k * 0.05, 2.5], [x - 0.04 + k * 0.1, 2.86]], [0.2, 0.17, 0.15], 0.03);
    pen.ball(band, x - 0.04 + k * 0.1, 3.0, 0.14, 0.2, 0, 0.03);
  }
  const arm: readonly Dot[] = [[-0.06, 1.24], [0.03, 0.8], [0, 0.3]];
  pen.limb(cloth, [[-0.78, 1.26], [-1.04, 1.02], [-0.92, 0.72]], [0.2, 0.17, 0.14], 0.03);
  pen.ball(skin, -0.88, 0.62, 0.15, 0.17, 0, 0.03);
  const back = (c: Ctx) => c.roundRect(-0.86, 1.04, 0.92, 1.1, [0.34, 0.34, 0.16, 0.16]);
  pen.form(cloth, back, 0.03);
  pen.clip(back, () => {
    for (let i = 0; i < 5; i++) pen.flat(band, -1, 1.16 + i * 0.22, 1.2, 0.1);
  });
  pen.limb(cloth, arm, [0.24, 0.23, 0.24], 0.03);
  for (const [x, y] of [[-0.02, 1.02], [0.03, 0.8], [0.02, 0.58]]) pen.line(band, 0.1, [x - 0.19, y], [x + 0.19, y]);
  for (const k of [-1, 1]) pen.ball(skin, -0.42 + k * 0.4, 0.86, 0.09, 0.12, 0, 0.03);
  pen.ball(skin, -0.42, 0.5, 0.07, 0.07, 0, 0.03);
  pen.ball(hair, -0.42, 0.88, 0.4, 0.4, 0, 0.03);
  if (style > 0.55) for (const k of [-1, 1]) {
    pen.limb(hair, [[-0.42 + k * 0.34, 1.02], [-0.42 + k * 0.52, 1.2], [-0.42 + k * 0.5, 1.46]], [0.12, 0.13, 0.05], 0.03);
    pen.ball(band, -0.42 + k * 0.42, 1.1, 0.07, undefined, 0, 0.024);
  }
  const strand = distinct(hair, [light(look, hair, 0.35), look.ink], 30);
  for (let i = 0; i < 7; i++) pen.curve(strand, 0.024, [polar(0.05, i * 0.9, -0.42, 0.96), polar(0.2, i * 0.9 + 0.35, -0.42, 0.92), polar(0.33, i * 0.9 + 0.4, -0.42, 0.89)]);
  pen.box(band, -0.29, 0.22, 0.58, 0.14, 0.05, 0.026);
  const fingers = [[-0.21, -0.5, -0.32], [-0.075, -0.62, -0.1], [0.07, -0.61, 0.09], [0.2, -0.5, 0.3]] as const;
  for (const [x, y, a] of fingers) {
    const t: Dot = [x * (1 + open * 0.5) + Math.sin(a * open) * 0.34, y - Math.cos(a * open) * 0.3];
    pen.limb(skin, [[x * 0.9, -0.2], [(x + t[0]) / 2 + (x > 0 ? 0.02 : -0.02), (y + t[1]) / 2 + 0.06], t], [0.085, 0.074, 0.06], 0.03);
    if (old) pen.arc(shade, 0.014, (x + t[0]) / 2, (y + t[1]) / 2 + 0.02, 0.04, 0.3, 2.8);
    if (nails) pen.disc(nails, t[0], t[1] - 0.005, 0.038, 0.05, a * open);
  }
  pen.limb(skin, [[0.16, 0.06], [0.36, -0.14], [0.42 + open * 0.08, -0.36]], [0.11, 0.086, 0.062], 0.03);
  pen.blob(skin, [[-0.23, 0.24], [-0.29, -0.1], [-0.25, -0.32], [0, -0.38], [0.25, -0.32], [0.27, -0.06], [0.2, 0.24]], 0.03);
  // Covers the rims between the fingers and the palm
  for (const [x] of fingers) pen.disc(skin, x * 0.9, -0.27, 0.07, 0.09);
  pen.limb(skin, [[0.12, 0.02], [0.27, -0.06]], [0.1, 0.08], 0);
  pen.curve(shade, 0.022, [[0.2, -0.17], [0.08, -0.04], [0.06, 0.15]]);
  pen.curve(shade, 0.022, [[-0.2, -0.16], [-0.02, -0.2], [0.14, -0.27]]);
  if (old) for (const [x, y] of [[-0.16, 0.02], [-0.1, 0.1], [0.0, 0.05]]) pen.disc(withAlpha(shade, 0.6), x, y, 0.017);
}

function drawAnt(pen: Pen, body: string, line: string, pale: string) {
  for (const x of [-0.12, 0.02, 0.14]) for (const s of [-1, 1]) pen.line(line, 0.05, [x, -0.2], [x + s * 0.1, -0.1], [x + s * 0.14, 0]);
  pen.ball(body, -0.34, -0.26, 0.24, 0.18);
  pen.ball(body, 0, -0.22, 0.14, 0.11);
  pen.ball(body, 0.32, -0.34, 0.18, 0.17);
  for (const s of [0, 1]) pen.disc(pale, 0.36 + s * 0.09, -0.38, 0.045, 0.055);
  for (const s of [0, 1]) pen.disc(line, 0.375 + s * 0.09, -0.375, 0.022);
  pen.arc(pale, 0.026, 0.38, -0.29, 0.05, 0.2, 2.6);
}

type Group = 'catch' | 'throw' | 'bounce' | 'bow' | 'ants' | 'club' | 'pick';
const GROUPS: readonly Group[] = ['catch', 'club', 'throw', 'bounce', 'pick', 'ants', 'throw', 'bow', 'catch', 'bounce', 'pick'];

// scheme-mode: semantic — bg for the floor, foregrounds for jacks, balls, sleeves and rug
export const jacksGameScatter: PatternGenerator = {
  name: 'jacks-game-scatter',
  displayName: 'Jacks Game Scatter',
  description:
    'Shiny six-armed jacks have been thrown and stay in the air for a moment above large hands of all ages. A ball bounces off the sun on the rug, one jack lands on its feet and bows, an ant wears one as antlers, and the lost ones have founded a club.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const jackSize = getParam(options, paramDefs, 'jackSize');
    const toss = getParam(options, paramDefs, 'throw');
    const handShare = getParam(options, paramDefs, 'hands');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, firstGroup, firstHue, step] = rolls(forkRand(rand), 5);
    const boardAt = forkPlaces(rand);
    const groupAt = forkPlaces(rand);
    const jackAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.31, 66);

    const colors = look.single ? [look.brights[0], toned(look, look.brights[0], 0.8), toned(look, look.brights[0], 0.3)] : look.brights.map((color) => toned(look, color, night ? 0.58 : 0.5));
    const line = lerpColor(ink, colors[0], 0.06);
    const floor = look.single ? toned(look, colors[0], night ? 0.2 : 0.82) : night ? toned(look, lerpColor(bg, near(look, 28, 0.4), 0.5), 0.17) : lerpColor(bg, near(look, 34, 0.68), 0.42);
    const shadow = withAlpha(ink, night ? 0.4 : 0.24);
    const metalOf = (color: string): Metal => ({ main: color, dark: deep(look, color, 0.55), light: light(look, color, 0.72) });
    const [across, down] = [2.3, 1.9];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];

    // Floor boards
    const board = 0.42;
    for (let j = Math.floor((-halfY - offY) / board) - 1; j * board + offY < halfY; j++) {
      const y = offY + j * board;
      const [tint, shift] = rolls(boardAt(j, 0), 2);
      pen.flat(lerpColor(floor, night ? pale : ink, tint * 0.07), -halfX, y, halfX * 2, board + 0.01);
      pen.line(lerpColor(floor, ink, 0.3), 0.016, [-halfX, y], [halfX, y]);
      for (let i = Math.floor((-halfX - offX) / 2.1) - 1; (i + shift) * 2.1 + offX < halfX; i++) {
        const x = (i + shift) * 2.1 + offX;
        pen.line(lerpColor(floor, ink, 0.3), 0.016, [x, y], [x, y + board]);
        const grain = lerpColor(floor, ink, 0.14);
        pen.curve(grain, 0.014, [[x + 0.3, y + 0.14], [x + 0.7, y + 0.1 + shift * 0.1], [x + 1.1, y + 0.16]]);
        pen.stroke(grain, 0.014, (c) => {
          c.ellipse(x + 1.5, y + 0.22, 0.13, 0.045, 0, 0, TAU);
          c.moveTo(x + 1.55, y + 0.22);
          c.ellipse(x + 1.5, y + 0.22, 0.05, 0.016, 0, 0, TAU);
        });
      }
    }

    const cells: [number, number, number, number, Group][] = [];
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + down; row++) for (let col = Math.floor((-halfX - offX) / across) - 2; col * across + offX < halfX + across; col++) {
      cells.push([row, col, offX + (col + wrap(row, 2) * 0.5) * across, offY + row * down, GROUPS[wrap(col * (step < 0.5 ? 3 : 4) + row * 5 + Math.floor(firstGroup * GROUPS.length), GROUPS.length)]]);
    }

    // Small round rugs with the sun, under the balls that bounce
    for (const [row, col, x, y, group] of cells) {
      if (group !== 'bounce' || Math.abs(x) > halfX + 1.2 || Math.abs(y) > halfY + 1.2) continue;
      const hue = groupAt(row, col, 1)();
      const sun = look.single ? pale : near(look, 44, 0.74);
      const rug = distinct(floor, [colors[wrap(col + row + Math.floor(hue * 3), colors.length)], ...colors], 90);
      pen.disc(shadow, x + 0.05, y + 0.32, 0.98, 0.7);
      for (let i = 0; i < 40; i++) pen.line(pale, 0.024, [x + Math.cos(i * 0.157) * 0.93, y + 0.26 + Math.sin(i * 0.157) * 0.65], [x + Math.cos(i * 0.157) * 1.02, y + 0.26 + Math.sin(i * 0.157) * 0.72]);
      pen.ball(rug, x, y + 0.26, 0.95, 0.67);
      pen.stroke(pale, 0.04, (c) => c.ellipse(x, y + 0.26, 0.84, 0.59, 0, 0, TAU));
      for (let i = 0; i < 14; i++) {
        const at = (r: number, a: number): Dot => [x + Math.cos(a) * r, y + 0.26 + Math.sin(a) * r * 0.7];
        pen.poly(sun, [at(0.46, i * 0.4488 - 0.17), at(0.74, i * 0.4488), at(0.46, i * 0.4488 + 0.17)], 0.014);
      }
      pen.ball(sun, x, y + 0.26, 0.44, 0.31);
      for (const s of [-1, 1]) {
        pen.arc(line, 0.024, x + s * 0.17, y + 0.26, 0.055, Math.PI, TAU);
        pen.disc(lerpColor(sun, near(look, 8, 0.5), look.single ? 0.1 : 0.5), x + s * 0.28, y + 0.34, 0.05, 0.03);
      }
      pen.arc(line, 0.024, x, y + 0.3, 0.1, 0.3, Math.PI - 0.3);
    }

    const jack = (x: number, y: number, r: number, turn: Turn, color: string, lift: number) => {
      if (Math.abs(x) > halfX + 0.5 || Math.abs(y) > halfY + 0.6) return;
      const size = r * jackSize;
      // The shadow is as far away as the jack is high
      const [sx, sy] = [x + 0.06 + lift * 0.34, y + size * 0.42 + lift * 0.5];
      pen.stroke(shadow, size * 0.27, (c) => {
        for (const [a, b] of armsOf(turn)) {
          c.moveTo(sx, sy);
          c.lineTo(sx + a * size * 0.86, sy + b * size * 0.34);
        }
      });
      pen.at(x, y, size, (p) => drawJack(p, turn, metalOf(color)), 0, false, 0.055);
    };
    const colorOf = (n: number) => distinct(floor, [colors[wrap(n + Math.floor(firstHue * 7), colors.length)], ...colors, ink], 85);

    // Jacks between the groups, in the air and on the floor
    for (const [row, col, x0, y0] of cells) {
      const spots: readonly Dot[] = [[-0.98, -0.5], [-0.62, -0.84], [0.9, -0.6], [1.14, 0.1], [0.74, 0.78], [-0.86, 0.66], [0.1, -0.92], [-1.16, 0.16]];
      spots.forEach(([gx, gy], k) => {
        const [dx, dy, a, b, c, size, there, lift] = rolls(jackAt(row, col, k), 8);
        const [x, y] = [x0 + gx + (dx - 0.5) * 0.2, y0 + gy + (dy - 0.5) * 0.2];
        if (there > 0.86 && k > 3) return;
        const up = lift < 0.45 + toss * 0.4 ? toss * (0.3 + lift) : 0;
        jack(x, y, 0.2 + size * 0.12 + up * 0.05, [a * TAU, 0.35 + b * 0.75, 0.3 + c * 0.8], colorOf(k + col * 3 + row * 5), up);
        if (up > 0.3 && k % 2) for (const s of [-1, 1]) pen.curve(withAlpha(pale, 0.8), 0.022, [[x + s * 0.2, y + 0.36], [x + s * 0.22, y + 0.44], [x + s * 0.19, y + 0.54]]);
      });
    }

    for (const [row, col, x, y, group] of cells) {
      if (Math.abs(x) > halfX + 1.4 || y < -halfY - 3.4 || y > halfY + 1.6) continue;
      const own = groupAt(row, col);
      const [hue, lean, tone, age, kind, there, nail] = rolls(own, 7);
      const n = col * 2 + row * 3;
      const cloth = distinct(floor, [colors[wrap(n + Math.floor(hue * 3), colors.length)], ...colors, ink], 90);
      const band = distinct(cloth, [pale, ink], 90);
      const ball = (bx: number, by: number, r: number, k = 0) => pen.at(bx, by, r, (p) => {
        const one = distinct(floor, [colors[wrap(n + k + 1, colors.length)], ...colors], 80);
        drawRubberBall(p, one, distinct(one, [pale, ink], 100), Math.floor(kind * 3), line, light(look, one, 0.75));
      }, lean, false, 0.05);
      const hand = (hx: number, hy: number, size: number, turn: number, open: number, mirror: boolean) => {
        const skin = pick(look.skins, tone);
        pen.at(hx + 0.07, hy + 0.09, size, (p) => p.form(shadow, (c) => {
          c.roundRect(-0.95, 0.6, 1.1, 2.3, 0.3);
          c.ellipse(0, 0, 0.36, 0.56, 0, 0, TAU);
        }, 0), turn, mirror);
        pen.at(hx, hy, size, (p) => drawHand(p, skin, cloth, band, open, age > 0.62, nail < 0.35 ? distinct(skin, [cloth, ...colors], 80) : null, distinct(floor, [age > 0.62 ? lerpColor(ink, pale, 0.8) : pick(look.hairs, nail), ink, pale], 60), distinct(floor, [distinct(cloth, [colors[wrap(n + 3, colors.length)], ...colors, ink], 80), ink], 70), lean), turn, mirror, 0.03);
      };
      const size = age < 0.3 ? 0.62 : 0.86;
      if ((group === 'catch' || group === 'throw' || group === 'pick') && there > handShare) {
        // Nobody plays here, so the ball rests
        pen.disc(shadow, x + 0.1, y + 0.36, 0.34, 0.12);
        ball(x, y + 0.08, 0.32);
      } else if (group === 'catch') {
        // This hand has five already
        hand(x, y + 0.42, size, (lean - 0.5) * 0.7, 0.5, tone < 0.5);
        const jacks: readonly Dot[] = [[-0.1, 0.12], [0.13, 0.06], [-0.13, -0.08], [0.08, -0.16], [0, 0.0]];
        jacks.forEach(([jx, jy], k) => {
          const [a, b, c] = rolls(groupAt(row, col, 10 + k), 3);
          pen.at(x + jx * 1.1 * size, y + 0.32 + jy * size, 0.17 * jackSize * (0.6 + size * 0.45), (p) => drawJack(p, [a * TAU, 0.4 + b, 0.3 + c * 0.9], metalOf(distinct(pick(look.skins, tone), [colorOf(k + n), ...colors, ink], 70))), 0, false, 0.055);
        });
      } else if (group === 'throw') {
        hand(x, y + 0.72, size, (lean - 0.5) * 0.5, 1, tone < 0.5);
        for (let k = 0; k < 5; k++) {
          const [a, b, c, h] = rolls(groupAt(row, col, 10 + k), 4);
          const t = (k - 2) / 2;
          const high = mix(0.34, 1, toss) * (0.98 - Math.abs(t) * 0.34) + h * 0.16;
          const [jx, jy] = [x + t * mix(0.24, 0.62, toss), y + 0.06 - high];
          pen.curve(withAlpha(pale, 0.85), 0.026, [[x + t * 0.18, y + 0.02], [mix(x, jx, 0.62), mix(y, jy, 0.6)], [mix(x, jx, 0.8), mix(y, jy, 0.72)]]);
          jack(jx, jy, 0.21, [a * TAU, 0.35 + b * 0.8, 0.3 + c * 0.8], colorOf(k * 2 + n), toss);
        }
      } else if (group === 'pick') {
        hand(x + 0.1, y + 0.62, size, -0.3 + lean * 0.6, 0.2, tone < 0.5);
        ball(x - 0.12, y - 0.6, 0.27);
        for (const s of [-1, 1]) pen.curve(line, 0.024, [[x - 0.12 + s * 0.3, y - 0.42], [x - 0.12 + s * 0.33, y - 0.3], [x - 0.12 + s * 0.29, y - 0.2]]);
      } else if (group === 'bounce') {
        pen.disc(shadow, x + 0.05, y + 0.08, 0.26, 0.09);
        for (const [bx, by] of [[-0.54, -0.5], [-0.4, -0.3], [-0.24, -0.12]]) pen.arc(withAlpha(pale, 0.9), 0.034, x + bx, y + by - 0.1, 0.2, 2.6, 4.4);
        ball(x + 0.16, y - 0.5, 0.33);
        for (const a of [-0.5, 0, 0.5]) pen.line(line, 0.026, [x + Math.sin(a) * 0.3, y + 0.06 - Math.cos(a) * 0.12], [x + Math.sin(a) * 0.44, y + 0.02 - Math.cos(a) * 0.2]);
      } else if (group === 'bow') {
        // It has landed on its feet
        const color = colorOf(n);
        pen.disc(shadow, x + 0.1, y + 0.62, 0.6, 0.12);
        const r = 0.56 * jackSize ** 0.5;
        pen.at(x, y + 0.56 - r * 0.86, r, (p) => {
          drawJack(p, [0, 0, 0], metalOf(color), BOWING);
          p.at(0.3, -0.8, 0.2, (h) => {
            for (const k of [-1, 1]) {
              h.ball(pale, k * 0.44, 0, 0.36, 0.4, 0, 0.1);
              h.disc(line, k * 0.44 + 0.08, 0.1, 0.17);
            }
            h.arc(line, 0.12, 0, 0.42, 0.3, 0.3, Math.PI - 0.3);
            drawHat(h, 'top', line, true);
          }, 0.36, false, 0.13);
        }, 0, false, 0.05);
        for (const [px, py] of [[-0.62, -0.1], [0.66, -0.26], [-0.44, -0.46]]) pen.form(look.single ? pale : near(look, 46, 0.78), (c) => {
          for (let i = 0; i < 8; i++) c.lineTo(...polar(i % 2 ? 0.035 : 0.1, i * 0.785, x + px, y + py));
          c.closePath();
        }, 0.014);
      } else if (group === 'ants') {
        // An ant family with antlers
        const coat = look.single ? deep(look, colors[0], 0.5) : near(look, 12, 0.34);
        ([[0.28, 0.4, 0.62, 1], [-0.4, 0.5, 0.42, 0], [-0.8, 0.52, 0.3, 0]] as const).forEach(([ax, ay, size_, crown]) => {
          pen.disc(shadow, x + ax, y + ay, size_ * 0.6, size_ * 0.09);
          if (crown) pen.at(x + ax + 0.32 * size_, y + ay - 0.72 * size_ - 0.1 * jackSize, 0.3 * jackSize, (p) => drawJack(p, [0.42, 0.5, 0.5], metalOf(colorOf(n + 1))), 0, false, 0.055);
          pen.at(x + ax, y + ay, size_, (p) => {
            drawAnt(p, coat, line, pale);
            if (!crown) for (const s of [0, 1]) p.curve(line, 0.03, [[0.3 + s * 0.08, -0.5], [0.34 + s * 0.14, -0.64], [0.44 + s * 0.14, -0.68]]);
          }, 0, false, 0.045);
        });
      } else {
        // Under the sofa the lost ones have founded a club
        const sofa = distinct(floor, [colors[wrap(n + 2, colors.length)], ...colors], 90);
        pen.disc(shadow, x + 0.06, y + 0.62, 1.04, 0.14);
        for (const s of [-1, 1]) pen.limb(near(look, 26, 0.34), [[x + s * 0.78, y + 0.1], [x + s * 0.8, y + 0.6]], [0.055, 0.04]);
        pen.box(lerpColor(ink, floor, 0.2), x - 0.76, y + 0.02, 1.52, 0.56, 0.02, 0);
        // Lamp and a table that is a button
        pen.disc(withAlpha(near(look, 48, 0.85), 0.35), x, y + 0.34, 0.5, 0.22);
        pen.box(sofa, x - 0.8, y - 0.62, 1.6, 0.52, [0.18, 0.18, 0.02, 0.02], 0.026);
        for (let i = 0; i < 3; i++) pen.box(light(look, sofa, 0.18), x - 0.72 + i * 0.485, y - 0.24, 0.47, 0.24, 0.07, 0.02);
        for (const s of [-1, 1]) pen.box(sofa, x + s * 0.84 - 0.15, y - 0.34, 0.3, 0.46, [0.13, 0.13, 0.03, 0.03], 0.026);
        for (let i = 0; i < 6; i++) pen.disc(band, x - 0.6 + i * 0.24, y - 0.46 + (i % 2) * 0.09, 0.034);
        pen.poly(sofa, [[x - 0.8, y - 0.01], [x + 0.8, y - 0.01], [x + 0.8, y + 0.07], [x - 0.8, y + 0.07]], 0.02);
        [-0.5, -0.18, 0.2, 0.52].forEach((px, k) => {
          const [a, b, c] = rolls(groupAt(row, col, 20 + k), 3);
          const color = distinct(ink, [colors[wrap(n + k, colors.length)], ...colors, pale], 80);
          pen.at(x + px, y + 0.38, 0.17 * jackSize ** 0.6, (p) => {
            drawJack(p, [a * 0.6 + 0.3, 0.4 + b * 0.4, 0.4 + c * 0.4], metalOf(color));
            for (const s of [-1, 1]) {
              p.ball(pale, s * 0.24, -0.08, 0.2, 0.22, 0, 0.05);
              p.disc(line, s * 0.24 + 0.04, -0.05, 0.1);
            }
          }, 0, false, 0.055);
        });
      }
    }
    ctx.restore();
  },
};
