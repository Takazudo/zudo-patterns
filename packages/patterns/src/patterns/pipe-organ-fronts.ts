import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pipeWidth', label: 'Pipe Width', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'towers', label: 'Pipe Towers', min: 1, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'ornament', label: 'Carving and Ornament', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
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

// ── People, one unit tall, their feet at y = 0 ─────────

// ── Pipes ─────────

type Cap = 'cone' | 'dome' | 'slot' | 'crown' | 'open';
const CAPS: readonly Cap[] = ['cone', 'dome', 'slot', 'crown', 'open'];

interface Metal {
  color: string;
  /** Painted bands on the big pipes, or none */
  paint: readonly string[];
  cap: Cap;
}

/** One pipe: a foot that narrows down to its tip, a mouth, a shining body and a cap. */
function drawPipe(pen: Pen, x: number, tip: number, wide: number, tall: number, foot: number, { color, paint, cap }: Metal, motif: number) {
  const { ctx, look, pixel } = pen;
  const w = wide * 0.93;
  const [mouth, top, l, r] = [tip - foot, tip - tall, x - w / 2, x + w / 2];
  const rim = Math.min(0.0032, w * 0.09);
  const fine = w * pixel;
  const dark = deep(look, color, 0.42);
  const shine = light(look, color, 0.72);
  if (cap === 'cone') pen.poly(deep(look, color, 0.16), [[l - w * 0.06, top], [x, top - w * 0.95], [r + w * 0.06, top]], rim);
  if (cap === 'dome') pen.form(deep(look, color, 0.16), (c) => c.ellipse(x, top, w * 0.54, w * 0.62, 0, Math.PI, TAU), rim);
  if (cap === 'open') pen.ball(deep(look, color, 0.7), x, top, w / 2, w * 0.17, 0, rim);
  pen.form(color, (c) => {
    c.moveTo(l, top);
    c.lineTo(l, mouth);
    c.lineTo(x - w * 0.13, tip);
    c.lineTo(x + w * 0.13, tip);
    c.lineTo(r, mouth);
    c.lineTo(r, top);
    if (cap === 'open') c.ellipse(x, top, w / 2, w * 0.17, 0, 0, Math.PI);
    c.closePath();
  }, rim);
  if (fine < 2.6) return;
  if (paint.length > 0 && fine > 7) {
    pen.clip((c) => c.rect(l, top - w * 0.02, w, tall - foot - w * 0.9), () => {
      const step = w * 1.02;
      const count = Math.min(26, Math.ceil((tall - foot) / step));
      for (let i = 0; i < count; i++) {
        const y = top + (i + 0.5) * step;
        const tint = paint[i % paint.length];
        if (motif === 0) pen.facet(tint, [l, y], [x, y - step * 0.34], [r, y], [r, y + step * 0.32], [x, y - step * 0.02], [l, y + step * 0.32]);
        else if (motif === 1) pen.facet(tint, [x, y - step * 0.4], [x + w * 0.34, y], [x, y + step * 0.4], [x - w * 0.34, y]);
        else if (motif === 2) pen.facet(tint, [l, y + step * 0.42], [r, y - step * 0.3], [r, y + step * 0.08], [l, y + step * 0.8]);
        else {
          pen.flat(tint, l, y - step * 0.46, w, step * 0.16);
          pen.disc(tint, x, y + step * 0.12, w * 0.19);
        }
      }
    });
  }
  const body = tall - foot;
  ctx.fillStyle = withAlpha(dark, 0.75);
  ctx.beginPath();
  ctx.rect(r - w * 0.24, top, w * 0.24, body);
  ctx.moveTo(r, mouth);
  ctx.lineTo(x + w * 0.13, tip);
  ctx.lineTo(x + w * 0.02, tip);
  ctx.lineTo(r - w * 0.24, mouth);
  if (fine > 5) ctx.rect(l, top, w * 0.09, body);
  ctx.fill();
  ctx.fillStyle = withAlpha(shine, 0.9);
  ctx.beginPath();
  ctx.rect(l + w * 0.2, top + w * 0.1, w * 0.17, body - w * 1.5);
  ctx.moveTo(l + w * 0.18, mouth + w * 0.12);
  ctx.lineTo(l + w * 0.36, mouth + w * 0.12);
  ctx.lineTo(x - w * 0.03, tip - foot * 0.12);
  ctx.lineTo(x - w * 0.09, tip - foot * 0.12);
  ctx.fill();
  if (cap === 'crown') for (const k of [-1, 0, 1]) pen.poly(color, [[x + (k - 0.5) * w * 0.34, top + w * 0.1], [x + k * w * 0.36, top - w * 0.42], [x + (k + 0.5) * w * 0.34, top + w * 0.1]], rim * 0.8);
  if (cap === 'slot' && fine > 6) pen.flat(deep(look, color, 0.72), x - w * 0.09, top + w * 0.35, w * 0.18, w * 1.3, w * 0.09);
  if (fine < 4.5) {
    pen.flat(deep(look, color, 0.7), l + w * 0.12, mouth - w * 0.3, w * 0.76, w * 0.34);
    return;
  }
  // The mouth: a raised lip above a dark slit
  pen.form(shine, (c) => {
    c.moveTo(x - w * 0.36, mouth - w * 0.06);
    c.quadraticCurveTo(x - w * 0.34, mouth - w * 0.75, x, mouth - w * 1.2);
    c.quadraticCurveTo(x + w * 0.34, mouth - w * 0.75, x + w * 0.36, mouth - w * 0.06);
    c.closePath();
  }, rim * 0.7, dark);
  pen.flat(deep(look, color, 0.86), x - w * 0.38, mouth - w * 0.2, w * 0.76, w * 0.24, w * 0.04);
}

// ── Carving ─────────

/** A carved acanthus scroll that grows from (0, 0) upwards and curls in on itself, about one unit tall. */
function drawVolute(pen: Pen, color: string, lobes: number) {
  const [cx, cy, r] = [-0.12, -0.68, 0.2];
  const curl = Array.from({ length: 10 }, (_, i): Dot => {
    const [a, d] = [0.35 - i * 0.78, r * (1 - i * 0.088)];
    return [cx + Math.cos(a) * d, cy + Math.sin(a) * d];
  });
  const stem: Dot[] = [[0, 0], [0.1, -0.16], [0.13, -0.4], ...curl];
  const tone = deep(pen.look, color, 0.42);
  const shine = light(pen.look, color, 0.45);
  const leaf = (x: number, y: number, size: number, turn: number, mirror: boolean) => pen.at(x, y, size, (one) => {
    one.form(color, (c) => {
      c.moveTo(-0.12, 0.16);
      c.bezierCurveTo(0.12, 0.3, 0.4, 0.24, 0.5, 0.1);
      c.quadraticCurveTo(0.72, 0.14, 0.8, -0.04);
      c.quadraticCurveTo(1.04, -0.08, 1.02, -0.4);
      c.quadraticCurveTo(0.9, -0.24, 0.72, -0.3);
      c.quadraticCurveTo(0.62, -0.18, 0.42, -0.26);
      c.quadraticCurveTo(0.24, -0.14, -0.12, -0.16);
      c.closePath();
    });
    one.curve(tone, 0.04, [[-0.04, 0.02], [0.36, 0], [0.7, -0.1], [0.94, -0.3]]);
  }, turn, mirror);
  for (let i = lobes - 1; i >= 0; i--) {
    const t = lobes > 1 ? i / (lobes - 1) : 0;
    leaf(mix(0.03, 0.13, Math.sin(t * 2.2)), mix(-0.04, -0.66, t), mix(0.4, 0.27, t), mix(-0.1, -0.85, t), false);
  }
  if (lobes > 2) leaf(0.02, -0.1, 0.26, 0.35, true);
  pen.limb(color, stem, [0.07, 0.062, 0.055, 0.05, 0.047, 0.044, 0.041, 0.038, 0.035, 0.032, 0.03, 0.028, 0.026]);
  pen.curve(shine, 0.02, [...stem.slice(0, 3), ...curl.slice(0, 6)]);
  pen.ball(color, cx, cy, 0.062);
}

/** A bat asleep, hanging by its feet from (0, 0), one unit long. */
function drawBat(pen: Pen, coat: string, wing: string) {
  const { look } = pen;
  pen.line(look.ink, 0.05, [-0.09, -0.02], [-0.07, 0.14]);
  pen.line(look.ink, 0.05, [0.09, -0.02], [0.07, 0.14]);
  for (const side of [-1, 1]) pen.form(coat, (c) => {
    c.moveTo(side * 0.05, 0.72);
    c.quadraticCurveTo(side * 0.16, 1.06, side * 0.25, 1.02);
    c.quadraticCurveTo(side * 0.29, 0.86, side * 0.18, 0.68);
    c.closePath();
  });
  pen.ball(coat, 0, 0.7, 0.2, 0.17);
  pen.form(wing, (c) => {
    c.moveTo(-0.05, 0.08);
    c.bezierCurveTo(-0.42, 0.14, -0.36, 0.52, -0.05, 0.68);
    c.lineTo(0.05, 0.68);
    c.bezierCurveTo(0.36, 0.52, 0.42, 0.14, 0.05, 0.08);
    c.closePath();
  });
  pen.curve(deep(look, wing, 0.45), 0.03, [[0.03, 0.1], [-0.06, 0.4], [0.02, 0.67]]);
  for (const side of [-1, 1]) {
    pen.curve(deep(look, wing, 0.3), 0.022, [[side * 0.06, 0.12], [side * 0.22, 0.32], [side * 0.12, 0.58]]);
    pen.arc(contrastingColor(coat, [look.ink, look.pale]), 0.026, side * 0.08, 0.755, 0.04, Math.PI * 1.1, Math.PI * 1.9);
  }
}

const NOTE_SHAPES = 3;
function drawNote(pen: Pen, color: string, shape: number) {
  const heads: Dot[] = shape === 0 ? [[-0.12, 0.3]] : [[-0.36, 0.34], [0.28, 0.24]];
  for (const [x, y] of heads) {
    pen.ball(color, x, y, 0.19, 0.14, -0.35);
    pen.line(color, 0.085, [x + 0.16, y - 0.05], [x + 0.16, y - 0.72]);
  }
  if (shape === 0) pen.limb(color, [[0.04, -0.42], [0.22, -0.24], [0.26, 0.02]], [0.08, 0.06, 0.015], 0);
  else {
    pen.facet(color, [-0.235, -0.42], [0.48, -0.53], [0.48, -0.33], [-0.235, -0.22]);
    if (shape === 2) pen.facet(color, [-0.235, -0.13], [0.48, -0.24], [0.48, -0.1], [-0.235, 0.01]);
  }
}

// ── The player, seen from behind on a bench, about one unit tall ─────────

interface Player {
  skin: string;
  hair: string;
  coat: string;
  lining: string;
  hairdo: number;
  pose: number;
  wind: number;
}

function drawPlayer(pen: Pen, { skin, hair, coat, lining, hairdo, pose, wind }: Player) {
  const { look } = pen;
  const lean = [0, -0.09, 0.1, 0][pose];
  const neck: Dot = [lean, -0.7];
  // Legs that search the pedals, then the bench
  const feet: readonly [Dot, Dot][] = [[[-0.2, 0.02], [0.18, 0.04]], [[-0.3, 0.0], [0.06, 0.05]], [[-0.05, 0.05], [0.32, 0.0]], [[-0.28, 0.03], [0.28, 0.03]]];
  for (const [i, [x, y]] of feet[pose].entries()) {
    const side = i ? 1 : -1;
    pen.limb(deep(look, coat, 0.45), [[side * 0.09, -0.26], [side * 0.05 + x * 0.6, -0.13], [x, y - 0.03]], [0.066, 0.055, 0.042]);
    pen.ball(look.ink, x + side * 0.02, y + 0.005, 0.07, 0.036, side * 0.2);
  }
  const wood = near(look, 26, 0.45);
  pen.box(deep(look, wood, 0.3), -0.29, -0.22, 0.05, 0.27, 0.01);
  pen.box(deep(look, wood, 0.3), 0.24, -0.22, 0.05, 0.27, 0.01);
  pen.box(wood, -0.34, -0.27, 0.68, 0.075, 0.025);
  // Arms
  const reach: readonly [readonly [Dot, Dot], readonly [Dot, Dot]][] = [
    [[[-0.34, -0.46], [-0.42, -0.72]], [[0.34, -0.46], [0.42, -0.72]]],
    [[[-0.44, -0.6], [-0.62, -0.86]], [[0.26, -0.44], [0.2, -0.66]]],
    [[[-0.22, -0.44], [-0.16, -0.66]], [[0.46, -0.6], [0.64, -0.86]]],
    [[[-0.42, -0.72], [-0.36, -1.08]], [[0.36, -0.44], [0.46, -0.66]]],
  ];
  for (const [i, [elbow, hand]] of reach[pose].entries()) {
    const shoulder: Dot = [neck[0] + (i ? 0.13 : -0.13), -0.64];
    pen.limb(skin, [shoulder, elbow, hand], [0.05, 0.045, 0.032]);
    for (const k of [-1, 0, 1]) pen.line(skin, 0.026, hand, [hand[0] + k * 0.035, hand[1] - 0.075]);
    pen.limb(coat, [shoulder, elbow, between(elbow, hand, 0.72)], [0.072, 0.062, 0.054]);
    pen.limb(look.pale, [between(elbow, hand, 0.72), between(elbow, hand, 0.8)], [0.05, 0.05], 0.012);
  }
  // Coat tails in the wind of the pipes
  for (const side of [-1, 1]) {
    const [far, up] = [0.5 + wind * 0.3 + side * lean, -0.36 - wind * 0.42 - (side > 0 ? 0.1 : 0)];
    const tail = (color: string, thin: number) => pen.form(color, (c) => {
      c.moveTo(side * 0.02, -0.4);
      c.bezierCurveTo(side * (0.2 + thin * 0.1), -0.5 + thin, side * 0.34, -0.12 + thin * 0.4, side * far, up + thin);
      c.bezierCurveTo(side * (far + 0.09), up + 0.12, side * (far + 0.06), up + 0.24, side * (far - 0.05), up + 0.3);
      c.bezierCurveTo(side * 0.42, 0.06, side * 0.16, -0.08, side * 0.02, -0.24);
      c.closePath();
    });
    tail(lining, 0);
    tail(coat, 0.1);
  }
  pen.blob(coat, [[neck[0], -0.73], [neck[0] - 0.13, -0.7], [neck[0] * 0.8 - 0.185, -0.6], [-0.135, -0.36], [-0.17, -0.25], [0, -0.22], [0.17, -0.25], [0.135, -0.36], [neck[0] * 0.8 + 0.185, -0.6], [neck[0] + 0.13, -0.7]]);
  pen.line(deep(look, coat, 0.4), 0.018, [neck[0], -0.68], [neck[0] * 0.4, -0.45], [0, -0.26]);
  for (const side of [-1, 1]) pen.disc(near(look, 45, 0.75), side * 0.055, -0.41, 0.021);
  pen.limb(skin, [[neck[0], -0.7], [neck[0], -0.8]], [0.055, 0.055]);
  pen.box(look.pale, neck[0] - 0.075, -0.745, 0.15, 0.045, 0.02);
  const [hx, hy] = [neck[0] * 1.35, -0.92];
  for (const side of [-1, 1]) pen.ball(skin, hx + side * 0.125, hy + 0.015, 0.033, 0.045);
  if (hairdo === 0) {
    // A storm of hair
    pen.form(hair, (c) => {
      for (let i = 0; i <= 26; i++) {
        const a = Math.PI * 0.72 + (i / 26) * Math.PI * 1.56;
        const d = i % 2 ? 0.25 + (i % 4 === 1 ? 0.03 : 0) : 0.16;
        c.lineTo(hx + Math.cos(a) * d, hy + 0.01 + Math.sin(a) * d);
      }
      c.quadraticCurveTo(hx, hy + 0.17, hx - 0.1, hy + 0.14);
      c.closePath();
    });
  } else if (hairdo === 1) {
    pen.ball(hair, hx, hy, 0.13, 0.14);
    pen.ball(hair, hx, hy - 0.16, 0.075, 0.065);
  } else if (hairdo === 2) {
    pen.ball(hair, hx, hy, 0.13, 0.14);
    for (let i = 0; i < 4; i++) pen.ball(hair, hx + Math.sin(i * 1.4) * 0.012, hy + 0.13 + i * 0.075, 0.055 - i * 0.006, 0.05);
    pen.ball(lining, hx, hy + 0.41, 0.035, 0.028);
  } else {
    pen.ball(skin, hx, hy, 0.125, 0.14);
    pen.form(hair, (c) => {
      c.moveTo(hx - 0.13, hy - 0.03);
      c.bezierCurveTo(hx - 0.2, hy + 0.2, hx + 0.2, hy + 0.2, hx + 0.13, hy - 0.03);
      c.quadraticCurveTo(hx, hy + 0.09, hx - 0.13, hy - 0.03);
    });
  }
}

// ── The organ front. Its floor is y = 0, up is negative, one unit is a storey. ─────────

type Profile = (t: number) => number;
/** How tall the pipes stand from the left side (0) to the right side (1) */
const PROFILES: readonly Profile[] = [
  (t) => 1 - Math.abs(t - 0.5) * 0.74,
  (t) => 0.62 + Math.abs(t - 0.5) * 0.76,
  (t) => 0.62 + t * 0.38,
  (t) => 0.8 + Math.cos(t * TAU * 1.0) * 0.18,
  (t) => 0.64 + Math.sin(t * Math.PI) * 0.36,
  (t) => 0.8 + Math.cos(t * TAU * 2) * 0.17,
];

interface Organ {
  wide: number;
  layout: number;
  towers: number;
  pipeWidth: number;
  ornament: number;
  wood: string;
  trim: string;
  metal: Metal;
  accent: string;
  own: Rand;
  player: Player;
  bats: readonly string[];
}

const FEET = -0.345;
const TOP = -0.93;

function drawOrgan(pen: Pen, { wide, layout, towers, pipeWidth, ornament, wood, trim, metal, accent, own, player, bats }: Organ): Dot[] {
  const { look } = pen;
  const half = wide / 2;
  const profile = PROFILES[layout];
  const [motifRoll, crownRoll, lineRoll, chamadeRoll] = rolls(own, 4);
  const puffs: Dot[] = [];
  const darker = deep(look, wood, 0.34);
  const inside = deep(look, wood, 0.74);
  const heightAt = (t: number) => (TOP - FEET) * -profile(t);

  // Carved wings at both sides
  for (const side of [-1, 1]) {
    const tall = (0.17 + 0.23 * ornament) * profile(side < 0 ? 0 : 1);
    pen.at(side * (half - 0.004), FEET + 0.012, tall, (wing) => {
      wing.ctx.scale(-1, 1);
      drawVolute(wing, trim, 3 + Math.round(ornament * 2));
    }, side * 0.36, side > 0, 0.026);
    if (ornament > 0.4) pen.at(side * (half - 0.02), FEET + 0.03, tall * 0.54, (wing) => drawVolute(wing, light(look, wood, 0.25), 3), side * 2.5, side < 0, 0.03);
  }

  // Lower case with the console in its middle
  const waist = half * 0.8;
  pen.poly(wood, [[-half - 0.008, FEET - 0.006], [half + 0.008, FEET - 0.006], [half + 0.008, FEET + 0.03], [waist, FEET + 0.085], [waist, -0.03], [waist + 0.02, 0], [-waist - 0.02, 0], [-waist, -0.03], [-waist, FEET + 0.085], [-half - 0.008, FEET + 0.03]]);
  const desk = Math.min(0.185, waist - 0.06);
  const panels = Math.max(1, Math.floor((waist - desk - 0.012) / 0.075));
  for (const side of [-1, 1]) for (let k = 0; k < panels; k++) {
    const w = (waist - desk - 0.012) / panels;
    const left = side * (desk + 0.008 + (k + 0.5) * w) - w / 2 + 0.008;
    pen.box(accent, left, FEET + 0.105, w - 0.016, 0.21, [w * 0.4, w * 0.4, 0.004, 0.004], 0.0035);
    if (ornament > 0.25 && w * pen.pixel > 16) pen.at(left + (w - 0.016) / 2 - 0.004, FEET + 0.27, 0.13 + ornament * 0.03, (leaf) => {
      drawVolute(leaf, trim, 2);
    }, 0.1, side > 0, 0.05);
  }
  pen.flat(darker, -waist, -0.032, waist * 2, 0.012);
  pen.box(inside, -desk, FEET + 0.09, desk * 2, 0.255, [0.03, 0.03, 0, 0], 0.005);
  for (const side of [-1, 1]) for (let row = 0; row < 5; row++) for (let k = 0; k < 2; k++) {
    pen.ball(k ? look.pale : light(look, trim, 0.4), side * (desk - 0.018 - k * 0.022), FEET + 0.125 + row * 0.026, 0.0075, undefined, 0, 0.0025);
  }
  // Music on its desk, three rows of keys, pedals
  const music = desk - 0.055;
  pen.box(look.pale, -music * 0.62, FEET + 0.097, music * 1.24, 0.052, 0.003, 0.003);
  pen.line(deep(look, look.pale, 0.3), 0.0025, [0, FEET + 0.099], [0, FEET + 0.147]);
  if (pen.pixel > 260) for (const side of [-1, 1]) for (let row = 0; row < 3; row++) {
    pen.line(deep(look, look.pale, 0.4), 0.0018, [side * music * 0.08, FEET + 0.109 + row * 0.014], [side * music * 0.54, FEET + 0.109 + row * 0.014]);
    for (let k = 0; k < 4; k++) pen.disc(look.ink, side * music * (0.14 + k * 0.11), FEET + 0.107 + row * 0.014 + ((k * 3 + row) % 4) * 0.0016, 0.003, 0.0024);
  }
  for (let row = 0; row < 3; row++) {
    const [w, y] = [music * (0.96 + row * 0.05), FEET + 0.157 + row * 0.024];
    pen.box(darker, -w - 0.006, y + 0.012, w * 2 + 0.012, 0.012, 0.002, 0.002);
    pen.box(look.pale, -w, y, w * 2, 0.0155, 0.002, 0.002);
    const keys = Math.round((w * 2) / 0.0105);
    if (pen.pixel > 150) for (let k = 1; k < keys; k++) {
      const at = -w + (k / keys) * w * 2;
      if (k % 7 !== 2 && k % 7 !== 6) pen.flat(look.ink, at - 0.0026, y, 0.0052, 0.0085);
      else if (pen.pixel > 330) pen.flat(deep(look, look.pale, 0.4), at - 0.0007, y, 0.0014, 0.0155);
    }
  }
  for (let k = 0; k < 11; k++) pen.flat(k % 3 === 1 ? look.pale : light(look, wood, 0.3), -music + (k / 10.6) * music * 2, -0.052, music * 0.11, 0.045, 0.002);

  // Towers and the flats between them
  const towerWide = Math.min(0.17, (wide * 0.52) / towers);
  const flatCount = towers === 1 ? 2 : towers - 1;
  const flatWide = (wide - towers * towerWide) / flatCount;
  const parts: { x: number; w: number; tower: boolean }[] = [];
  let x = -half;
  for (let i = 0; i < towers + flatCount; i++) {
    const tower = towers === 1 ? i === 1 : i % 2 === 0;
    parts.push({ x, w: tower ? towerWide : flatWide, tower });
    x += tower ? towerWide : flatWide;
  }
  const toT = (at: number) => (at + half) / wide;
  for (const part of parts) if (!part.tower) {
    const { x: from, w } = part;
    const post = 0.011;
    const rail = (u: number) => FEET - heightAt(toT(from + u * w)) * 0.86 + (lineRoll < 0.5 ? Math.sin(u * Math.PI) * 0.05 : -Math.sin(u * Math.PI) * 0.035);
    const railPath = (c: Ctx, up: number) => {
      for (let k = 0; k <= 10; k++) c.lineTo(from + (k / 10) * w, rail(k / 10) - up);
    };
    pen.form(inside, (c) => {
      c.moveTo(from, FEET);
      railPath(c, 0);
      c.lineTo(from + w, FEET);
      c.closePath();
    });
    const count = Math.max(3, Math.round((w - post * 2) / (pipeWidth * 0.68)));
    const pw = (w - post * 2) / count;
    const shades = 0.045 + ornament * 0.03;
    for (let k = 0; k < count; k++) {
      const u = (k + 0.5) / count;
      const wave = lineRoll < 0.34 ? Math.abs(u - 0.5) * 2 : lineRoll < 0.67 ? 1 - Math.abs(u - 0.5) * 2 : u;
      const px = from + post + (k + 0.5) * pw;
      const tall = FEET - rail(u) - shades * (0.7 + 0.5 * wave);
      drawPipe(pen, px, FEET, pw, tall, 0.05 + wave * 0.05, { ...metal, paint: [] }, 0);
      if (k === Math.floor(count / 2)) puffs.push([px, rail(u) - 0.02]);
    }
    // Pipe shades: a carved curtain under the rail
    if (w * pen.pixel > 14) {
      const lobes = Math.max(2, Math.round(w / 0.045));
      pen.form(trim, (c) => {
        railPath(c, 0);
        for (let k = lobes; k > 0; k--) {
          const [a, b] = [k / lobes, (k - 1) / lobes];
          const mid = (a + b) / 2;
          const deepest = shades * (0.75 + 0.45 * Math.abs(Math.cos(mid * Math.PI)));
          c.quadraticCurveTo(from + mid * w, rail(mid) + deepest * 1.7, from + b * w, rail(b) + deepest * 0.3);
        }
        c.closePath();
      }, 0.003);
      for (let k = 0; k < lobes; k++) pen.disc(deep(look, trim, 0.35), from + ((k + 0.5) / lobes) * w, rail((k + 0.5) / lobes) + shades * 0.42, Math.min(0.008, w / lobes / 5));
    }
    pen.stroke(deep(look, wood, 0.7), 0.03, (c) => railPath(c, 0.004));
    pen.stroke(wood, 0.023, (c) => railPath(c, 0.004));
    pen.stroke(trim, 0.007, (c) => railPath(c, 0.01));
  }
  for (const [index, { x: from, w, tower }] of parts.entries()) if (tower) {
    const mid = from + w / 2;
    const tall = heightAt(toT(mid)) * (0.93 + 0.07 * Math.cos(index));
    const roof = FEET - tall;
    const bulge = w * 0.13;
    const bow = (c: Ctx, y: number, over: number, down: number) => {
      c.moveTo(from - over, y);
      c.quadraticCurveTo(mid, y + bulge * 2 * down, from + w + over, y);
    };
    pen.form(inside, (c) => {
      c.moveTo(from, roof);
      c.lineTo(from, FEET);
      c.quadraticCurveTo(mid, FEET + bulge * 2, from + w, FEET);
      c.lineTo(from + w, roof);
      c.closePath();
    });
    const count = Math.max(3, Math.round(w / pipeWidth / 0.88) | 1);
    // A round tower shows its middle pipes wide and its side pipes narrow
    const edge = (k: number) => Math.sin(((k / count) * 2 - 1) * 1.16) / Math.sin(1.16);
    for (const k of Array.from({ length: count }, (_, i) => i).sort((a, b) => Math.abs(b - (count - 1) / 2) - Math.abs(a - (count - 1) / 2))) {
      const [a, b] = [edge(k), edge(k + 1)];
      const px = mid + ((a + b) / 4) * w * 0.97;
      const pw = ((b - a) / 2) * w * 0.97;
      const round = 1 - ((a + b) / 2) ** 2;
      const peak = motifRoll < 0.5 ? round : 1 - round;
      drawPipe(pen, px, FEET + bulge * round, pw, tall - 0.035 - 0.035 * (1 - peak), 0.07 + peak * 0.06, metal, Math.floor(motifRoll * 4 * 0.999));
    }
    // Crown of the tower
    const crown = 0.028 + ornament * 0.012;
    pen.form(wood, (c) => {
      bow(c, roof + crown * 0.5, 0.004, 1);
      c.lineTo(from + w + 0.018, roof - crown * 0.8);
      c.quadraticCurveTo(mid, roof - crown * 0.8 + bulge * 1.7, from - 0.018, roof - crown * 0.8);
      c.closePath();
    }, 0.0035);
    pen.stroke(trim, 0.0085, (c) => bow(c, roof - crown * 0.8, 0.018, 0.85));
    pen.stroke(trim, 0.006, (c) => bow(c, roof + crown * 0.4, 0.004, 1));
    const cap = roof - crown * 0.75;
    if (crownRoll < 0.34) {
      for (const side of [-1, 1]) pen.at(mid + side * w * 0.08, cap + 0.01, w * (0.4 + ornament * 0.24), (scroll) => drawVolute(scroll, trim, 2), side * 1.12, side > 0, 0.05);
      pen.ball(accent, mid, cap - 0.008, w * 0.15);
    } else if (crownRoll < 0.67) {
      // A scallop shell
      const [high, ribs] = [w * (0.36 + ornament * 0.24), 7];
      pen.form(accent, (c) => {
        c.moveTo(mid - w * 0.12, cap + 0.006);
        for (let k = 0; k < ribs; k++) {
          const [a1, a2] = [Math.PI * (1 + k / ribs), Math.PI * (1 + (k + 1) / ribs)];
          const [am, far] = [(a1 + a2) / 2, 1.2];
          if (k === 0) c.lineTo(mid + Math.cos(a1) * w * 0.44, cap + 0.002);
          c.quadraticCurveTo(mid + Math.cos(am) * w * 0.44 * far, cap + Math.sin(am) * high * far, mid + Math.cos(a2) * w * 0.44, cap + Math.sin(a2) * high);
        }
        c.lineTo(mid + w * 0.12, cap + 0.006);
        c.closePath();
      }, 0.004);
      for (let k = 1; k < ribs; k++) {
        const a1 = Math.PI * (1 + k / ribs);
        pen.line(deep(look, accent, 0.4), 0.0032, [mid + Math.cos(a1) * w * 0.12, cap + Math.sin(a1) * high * 0.2], [mid + Math.cos(a1) * w * 0.42, cap + Math.sin(a1) * high * 0.96]);
      }
      pen.ball(trim, mid, cap - 0.002, w * 0.13, w * 0.1, 0, 0.003);
    } else {
      const spikes = 5;
      for (let k = 0; k < spikes; k++) {
        const u = (k + 0.5) / spikes;
        const [sx, sy] = [from + u * w, cap + Math.sin(u * Math.PI) * bulge * 0.8];
        const high = w * (0.2 + 0.16 * ornament) * (k === 2 ? 1.5 : 1);
        pen.poly(k % 2 ? trim : accent, [[sx - w * 0.09, sy], [sx, sy - high], [sx + w * 0.09, sy]], 0.003);
        pen.ball(trim, sx, sy - high, w * 0.035, undefined, 0, 0.003);
      }
    }
    if (metal.cap === 'open' || crownRoll > 0.67 || towers < 3) puffs.push([mid, cap - w * 0.6]);
    // Its foot hangs under the pipes like a carved cone
    pen.form(wood, (c) => {
      bow(c, FEET, 0.012, 1);
      c.bezierCurveTo(from + w * 0.94, FEET + w * 0.36, mid + w * 0.14, FEET + w * 0.38, mid, FEET + w * 0.74);
      c.bezierCurveTo(mid - w * 0.14, FEET + w * 0.38, from + w * 0.06, FEET + w * 0.36, from - 0.012, FEET);
    }, 0.0035);
    pen.stroke(trim, 0.0095, (c) => bow(c, FEET, 0.012, 1));
    if (ornament > 0.3) for (const u of [0.26, 0.5, 0.74]) pen.disc(trim, from + u * w, FEET + w * (u === 0.5 ? 0.42 : 0.3), w * 0.055);
    pen.ball(trim, mid, FEET + w * 0.76, w * 0.06, undefined, 0, 0.003);
  }


  // Trumpets that lie flat and point at the hall
  if (chamadeRoll < 0.45) {
    const count = 9;
    for (const k of [0, 8, 1, 7, 2, 6, 3, 5, 4]) {
      const u = (k / (count - 1)) * 2 - 1;
      const long = 0.088 + 0.022 * (1 - u * u);
      pen.at(u * desk * 1.1, FEET + 0.036, long, (horn) => {
        horn.form(metal.color, (c) => {
          c.moveTo(-0.09, 0);
          c.lineTo(-0.12, 0.42);
          c.quadraticCurveTo(-0.14, 0.68, -0.25, 0.8);
          c.lineTo(0.25, 0.8);
          c.quadraticCurveTo(0.14, 0.68, 0.12, 0.42);
          c.lineTo(0.09, 0);
          c.closePath();
        }, 0.035);
        horn.line(light(look, metal.color, 0.7), 0.05, [-0.05, 0.05], [-0.07, 0.45], [-0.13, 0.72]);
        horn.ball(light(look, metal.color, 0.3), 0, 0.82, 0.27, 0.13, 0, 0.035);
        horn.disc(deep(look, metal.color, 0.82), 0, 0.83, 0.17, 0.075);
      }, -u * 0.62);
    }
  }
  for (const side of [-1, 1]) pen.box(trim, side * (half + 0.002) - 0.01, FEET + 0.008, 0.02, 0.022, 0.004, 0.003);

  // Bats asleep under the case, where the shoulders overhang
  for (const [i, spot] of [-1, 1, -0.86].entries()) if (i < bats.length) {
    pen.at(spot * (waist + (half - waist) * 0.55), FEET + 0.052, 0.088 - (i === 2 ? 0.02 : 0), (bat) => drawBat(bat, deep(look, bats[i], 0.45), bats[i]), 0, false, 0.05);
  }
  pen.disc(withAlpha(look.ink, 0.3), 0, 0.012, 0.13, 0.012);
  pen.at(0, 0.004, 0.262, (seat) => drawPlayer(seat, player), 0, false, 0.018);
  return puffs;
}

// scheme-mode: semantic — bg for the hall, foregrounds for cases, painted pipes, coats and notes
export const pipeOrganFronts: PatternGenerator = {
  name: 'pipe-organ-fronts',
  displayName: 'Pipe Organ Fronts',
  description:
    'Great pipe organs with shining pipes in towers and flats, carved scroll wings, rows of keys and stop knobs, an organist with flying coat tails, sleeping bats and notes that puff out. Baroque music hall.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const pipeWidth = 0.031 * getParam(options, paramDefs, 'pipeWidth');
    const towers = Math.round(getParam(options, paramDefs, 'towers'));
    const ornament = getParam(options, paramDefs, 'ornament');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = Math.min(width, height) / granularity;
    const [slideX, slideY, firstLayout, firstColor, firstMetal] = rolls(forkRand(rand), 5);
    const organAt = forkPlaces(rand);
    const noteAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.005);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [0.83, 0.99];
    const wide = 0.68;
    const [offX, offY] = [(slideX - 0.5) * across, 0.43 + (slideY - 0.5) * 0.05];
    const wrap = (value: number, count: number) => ((value % count) + count) % count;

    const gold = near(look, 45, look.night ? 0.72 : 0.66);
    const silver = lerpColor(lerpColor(pale, ink, 0.2), near(look, 215, 0.6), 0.16);
    const cases = look.brights;
    const wallOf = (color: string, by: number) => lerpColor(bg, color, by);

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const floor = offY + row * down;
      const top = floor - down;
      const hue = cases[wrap(row + Math.floor(firstColor * 7), cases.length)];
      const wall = look.single ? wallOf(look.night ? pale : ink, 0.1) : wallOf(hue, look.night ? 0.16 : 0.18);
      const niche = look.single ? wallOf(look.night ? pale : ink, 0.03) : wallOf(hue, look.night ? 0.32 : 0.34);
      pen.flat(wall, -halfX - 0.1, top + 0.05, halfX * 2 + 0.2, down);
      const shift = offX + wrap(row, 2) * across * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / across - 0.6), Math.ceil((halfX - shift) / across + 0.6)];
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        // An arched niche behind each organ, with fluted posts between them
        pen.form(niche, (c) => {
          c.moveTo(x - 0.36, floor);
          c.lineTo(x - 0.36, floor - 0.66);
          c.bezierCurveTo(x - 0.36, top - 0.01, x + 0.36, top - 0.01, x + 0.36, floor - 0.66);
          c.lineTo(x + 0.36, floor);
          c.closePath();
        }, 0.006, wallOf(look.single ? (look.night ? pale : ink) : hue, 0.55));
        for (const k of [-1, 0, 1]) pen.flat(wallOf(look.single ? (look.night ? pale : ink) : hue, 0.45), x + across / 2 + k * 0.0135 - 0.003, floor - 0.86, 0.006, 0.84);
      }
      const notes: (() => void)[] = [];
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        const own = organAt(row, col);
        const [caseRoll, trimRoll, capRoll, skinRoll, hairRoll, coatRoll, hairdo, pose, wind, batRoll] = rolls(own, 10);
        const front = forkRand(own);
        const serial = col + row * 3;
        const wood = look.single
          ? lerpColor(ink, pale, wrap(serial, 2) ? 0.22 : 0.36)
          : toned(look, wrap(serial, 3) === 0 ? nearestHue(cases, 26) : cases[wrap(serial + Math.floor(caseRoll * 2) + Math.floor(firstColor * 7), cases.length)], look.night ? 0.38 : 0.3);
        const golden = wrap(serial + Math.floor(firstMetal * 2), 2) === 0;
        const trim = distinct(wood, [golden ? light(look, silver, 0.4) : gold, pale], 90);
        const accent = distinct(wood, [pick(cases, trimRoll), ...cases, pale], 100);
        const paint = [deep(look, accent, 0.12), distinct(accent, [...cases, ink], 90)];
        const coat = distinct(wood, [pick([ink, ...cases], coatRoll), ink, ...cases], 80);
        const batColor = near(look, 285, 0.42);
        pen.at(x, floor, 0.91, (organ) => {
          const puffs = drawOrgan(organ, {
            wide,
            layout: wrap(serial + Math.floor(firstLayout * PROFILES.length), PROFILES.length),
            towers: Math.max(1, Math.min(5, towers + [0, -1, 0, 1][wrap(serial, 4)])),
            pipeWidth,
            ornament,
            wood,
            trim,
            metal: { color: golden ? gold : silver, paint: ornament > 0.45 ? paint : [], cap: CAPS[wrap(serial + Math.floor(capRoll * 2), CAPS.length)] },
            accent,
            own: front,
            player: { skin: pick(look.skins, skinRoll), hair: pick(look.hairs, hairRoll), coat, lining: distinct(coat, [accent, ...cases, pale], 90), hairdo: Math.floor(hairdo * 4), pose: Math.floor(pose * 4), wind },
            bats: Array.from({ length: 1 + Math.floor(batRoll * 3) }, () => batColor),
          });
          for (const [i, spot] of puffs.entries()) notes.push(() => {
            const [there, sway, size, shape, colorRoll, high] = rolls(noteAt(row, col, i), 6);
            if (there > 0.75) return;
            const color = distinct(niche, [pick([...cases, ink], colorRoll), ...cases, ink, pale], 95);
            const [nx, ny] = [x + spot[0] * 0.91 + (sway - 0.5) * 0.06, floor + spot[1] * 0.91 - 0.03 - high * 0.03];
            const puff = light(look, niche, look.night ? 0.3 : 0.7);
            for (const [dx, dy, r] of [[-0.018, 0.014, 0.016], [0.004, 0.004, 0.022], [0.024, 0.014, 0.014]]) pen.disc(withAlpha(puff, 0.8), nx + dx, ny + dy, r, r * 0.8);
            pen.at(nx, ny - 0.02 - size * 0.012, 0.036 + size * 0.018, (note) => drawNote(note, color, Math.floor(shape * NOTE_SHAPES)), (sway - 0.5) * 0.6, false, 0.05);
          });
        });
      }
      for (const paint of notes) paint();
      // The gallery floor
      const board = look.single ? lerpColor(ink, pale, 0.3) : toned(look, nearestHue(cases, 26), look.night ? 0.34 : 0.34);
      pen.flat(withAlpha(ink, 0.25), -halfX - 0.1, floor + 0.056, halfX * 2 + 0.2, 0.022);
      pen.flat(board, -halfX - 0.1, floor, halfX * 2 + 0.2, 0.058);
      pen.flat(gold, -halfX - 0.1, floor, halfX * 2 + 0.2, 0.008);
      pen.flat(deep(look, board, 0.4), -halfX - 0.1, floor + 0.05, halfX * 2 + 0.2, 0.008);
      const step = 0.05;
      for (let i = Math.floor(-halfX / step) - 1; i <= halfX / step + 1; i++) {
        const x = i * step;
        pen.facet(ornament > 0.45 ? gold : light(look, board, 0.25), [x - 0.018, 0.029 + floor], [x, 0.014 + floor], [x + 0.018, 0.029 + floor], [x, 0.044 + floor]);
        if (ornament > 0.65) pen.disc(gold, x + step / 2, floor + 0.029, 0.005);
      }
    }
    ctx.restore();
  },
};
