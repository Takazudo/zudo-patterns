import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'roseSize', label: 'Rose Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'winds', label: 'Winds (calm to stormy)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'seas', label: 'Seas (empty to busy)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.8 }),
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

interface Ink {
  gold: string;
  dark: string;
  light: string;
  cloud: string;
  cloudShade: string;
}

/** One point of a star, its left half light and its right half dark */
function ray(pen: Pen, long: number, wide: number, turn: number, lit: string, dim: string, at: number) {
  const tip = polar(long, turn);
  for (const [s, color] of [[-1, lit], [1, dim]] as const) pen.poly(color, [[0, 0], polar(wide, turn + s * at), tip]);
}

/** Compass rose of radius one, without any letter */
function drawRose(pen: Pen, ink: Ink, main: string, second: string, ground: string, kind: number) {
  const eighth = Math.PI / 4;
  pen.ball(ink.light, 0, 0, 0.8, 0.8, 0, 0.022);
  pen.ball(second, 0, 0, 0.75, 0.75, 0, 0.012);
  // Ring of ornament
  if (kind === 0) for (let i = 0; i < 32; i++) pen.disc(i % 2 ? ink.gold : ink.light, ...polar(0.68, (i * TAU) / 32), 0.036);
  else if (kind === 1) for (let i = 0; i < 24; i++) {
    const a = (i * TAU) / 24;
    pen.facet(ink.light, polar(0.62, a - 0.12), polar(0.74, a), polar(0.62, a + 0.12));
  } else if (kind === 2) for (let i = 0; i < 24; i++) {
    const a = (i * TAU) / 24;
    pen.stroke(ink.light, 0.024, (c) => {
      for (let k = 0; k <= 7; k++) c.lineTo(...polar(0.05 - k * 0.004, a + k * 0.75, ...polar(0.68, a)));
    });
  } else for (let i = 0; i < 48; i++) if (i % 2) pen.form(ink.light, (c) => {
    c.arc(0, 0, 0.74, (i * TAU) / 48, ((i + 1) * TAU) / 48);
    c.arc(0, 0, 0.62, ((i + 1) * TAU) / 48, (i * TAU) / 48, true);
    c.closePath();
  }, 0);
  pen.ball(ground, 0, 0, 0.6, 0.6, 0, 0.016);
  for (let i = 0; i < 16; i++) pen.line(second, 0.014, polar(0.4, (i + 0.5) * eighth / 2), polar(0.56, (i + 0.5) * eighth / 2));
  for (let i = 0; i < 8; i++) ray(pen, 0.62, 0.17, i * eighth + eighth / 2, ink.light, ink.gold, eighth / 2);
  for (let i = 0; i < 4; i++) ray(pen, 0.84, 0.21, i * eighth * 2 + eighth, lerpColor(second, ink.light, 0.55), second, eighth / 1.4);
  for (let i = 0; i < 4; i++) ray(pen, i === 3 ? 1.16 : 1.05, 0.24, i * eighth * 2, lerpColor(main, ink.light, 0.42), main, eighth);
  // The north is a lily, not a letter
  pen.at(0, -1.16, 0.2, (lily) => {
    for (const s of [-1, 1]) lily.blob(main, [[0, 0.1], [s * 0.5, -0.06], [s * 0.62, -0.46], [s * 0.3, -0.4]]);
    lily.blob(ink.gold, [[0, 0.16], [0.24, -0.36], [0, -0.96], [-0.24, -0.36]]);
  }, 0, false, 0.06);
  pen.ball(ink.gold, 0, 0, 0.12, 0.12, 0, 0.018);
  pen.disc(main, 0, 0, 0.06);
}

interface WindFace {
  skin: string;
  hair: string;
  old: boolean;
  woman: boolean;
  child: boolean;
  mood: 'kind' | 'strong' | 'wink' | 'cross' | 'dizzy';
  extra: 'none' | 'scarf' | 'fan' | 'wreath' | 'cap';
  color: string;
  second: string;
}

/** Head of radius one in profile and a half, blows to the right */
function drawWind(pen: Pen, ink: Ink, face: WindFace) {
  const { look } = pen;
  const { skin, hair, color, second } = face;
  const line = lerpColor(skin, look.ink, 0.62);
  const blush = lerpColor(skin, near(look, 5, 0.5), 0.34);
  // Curls stream backwards
  const locks: readonly [number, number, number, number][] = [[-0.5, -0.86, 0.44, -0.5], [-0.86, -0.4, 0.5, -0.2], [-0.94, 0.12, 0.46, 0.1], [-0.7, 0.6, 0.4, 0.5], [-0.05, -1.0, 0.4, -0.9]];
  for (const [x, y, r, turn] of locks) {
    pen.ball(hair, x, y, r);
    if (face.woman) pen.limb(hair, [[x, y], [x - 0.6, y + turn * 0.3 + 0.05], [x - 1.05, y + turn * 0.3 - 0.12]], [r * 0.7, r * 0.42, r * 0.12]);
  }
  for (const [x, y, r, turn] of locks) pen.stroke(lerpColor(hair, look.pale, 0.42), 0.06, (c) => {
    for (let i = 0; i <= 14; i++) c.lineTo(...polar(r * (0.72 - i * 0.042), Math.PI + turn + i * 0.55, x, y));
  });
  if (face.old) for (const [x, y, r] of [[-0.1, 0.96, 0.34], [0.28, 1.12, 0.3], [-0.42, 0.86, 0.3]]) pen.ball(hair, x, y, r);
  pen.ball(skin, 0, 0, 0.94, 0.92);
  // The far cheek, the nose, the near cheek
  pen.ball(skin, 0.78, 0.3, 0.3, 0.34);
  pen.disc(skin, 0.6, 0.2, 0.4, 0.44);
  pen.ball(skin, 0.24, 0.36, 0.46, 0.43);
  pen.disc(skin, 0.1, 0.16, 0.5, 0.46);
  pen.disc(blush, 0.2, 0.4, 0.25, 0.21);
  pen.ball(skin, 0.7, 0.02, 0.19, 0.16);
  pen.disc(skin, 0.6, -0.08, 0.16, 0.16);
  pen.ball(lerpColor(skin, near(look, 5, 0.46), 0.6), 0.82, 0.46, 0.13, 0.15);
  pen.disc(line, 0.87, 0.46, 0.05, 0.08);
  // Eyes
  for (const [x, s] of [[0.26, 1], [0.74, 0.8]]) {
    if (face.mood === 'dizzy') pen.stroke(line, 0.055, (c) => {
      for (let i = 0; i <= 14; i++) c.lineTo(...polar(0.16 * s * (1 - i / 16), i * 0.8, x, -0.26));
    });
    else if (face.mood === 'kind' || (face.mood === 'wink' && s < 1)) pen.arc(line, 0.065, x, -0.2, 0.13 * s, Math.PI * 1.1, Math.PI * 1.9);
    else {
      pen.disc(look.ink, x, -0.26, 0.085 * s, 0.115);
      pen.disc(look.pale, x + 0.03, -0.3, 0.028);
    }
    const slant = face.mood === 'strong' || face.mood === 'cross' ? 0.1 : -0.05;
    pen.limb(face.old ? hair : line, [[x - 0.17 * s, -0.5 - slant], [x, -0.56], [x + 0.16 * s, -0.5 + slant * 0.6]], face.old ? [0.05, 0.08, 0.05] : [0.03, 0.045, 0.03], 0);
  }
  if (face.old) pen.curve(line, 0.035, [[-0.1, -0.3], [-0.2, -0.24], [-0.12, -0.18]]);
  // Hair on the brow
  pen.blob(hair, [[-0.86, -0.42], [-0.5, -0.94], [0.08, -1.08], [0.5, -0.9], [0.24, -0.76], [-0.2, -0.72], [-0.5, -0.4], [-0.62, 0.0], [-0.86, 0]]);
  pen.ball(skin, -0.5, 0.06, 0.16, 0.2);
  pen.arc(line, 0.04, -0.49, 0.06, 0.08, Math.PI * 0.8, Math.PI * 1.9);
  if (face.extra === 'scarf') {
    pen.limb(color, [[-0.72, 0.84], [-1.2, 0.94], [-1.7, 0.74]], [0.2, 0.18, 0.15]);
    pen.limb(color, [[-0.66, 0.74], [-0.1, 1.06], [0.56, 0.88]], [0.2, 0.22, 0.17]);
    for (const [x, y] of [[-0.42, 0.93], [0.0, 1.06], [0.36, 0.97], [-1.2, 0.93], [-1.48, 0.85]]) pen.line(second, 0.09, [x - 0.04, y - 0.16], [x + 0.03, y + 0.16]);
    pen.form(second, (c) => {
      c.moveTo(-0.92, -0.42);
      c.quadraticCurveTo(-0.66, -1.42, 0.12, -1.34);
      c.quadraticCurveTo(0.62, -1.24, 0.66, -0.72);
      c.quadraticCurveTo(-0.1, -0.94, -0.92, -0.42);
    });
    pen.ball(color, -0.12, -1.42, 0.2);
  } else if (face.extra === 'wreath') for (let i = 0; i < 9; i++) {
    const a = Math.PI * (1.06 + i * 0.095);
    const [x, y] = polar(1, a);
    pen.ball(near(look, 130, 0.42), x, y, 0.19, 0.08, a + 0.7);
    if (i % 2) pen.ball(color, x, y + 0.03, 0.1);
  } else if (face.extra === 'cap') {
    pen.blob(color, [[-0.96, -0.36], [-0.7, -1.14], [0, -1.32], [0.56, -1.04], [0.66, -0.66], [-0.1, -0.76]]);
    pen.limb(color, [[-0.6, -1.0], [-1.1, -1.3], [-1.5, -1.05]], [0.26, 0.18, 0.08]);
    pen.ball(ink.gold, -1.54, -1.0, 0.14);
  } else if (face.extra === 'fan') pen.at(0.1, 1.34, 1, (fan) => {
    for (let i = 0; i < 7; i++) fan.poly(i % 2 ? color : second, [[0, 0], polar(0.74, Math.PI * (1.08 + i * 0.12)), polar(0.74, Math.PI * (1.2 + i * 0.12))]);
    fan.limb(skin, [[-0.34, 0.3], [-0.06, 0.08]], [0.13, 0.12]);
    fan.ball(skin, 0, 0.02, 0.15, 0.13);
  });
}

function drawBreath(pen: Pen, ink: Ink, from: Dot, turn: number, long: number, width: number, tone: string) {
  pen.at(from[0], from[1], 1, (p) => {
    for (const [i, [spread, reach]] of ([[-0.2, 0.82], [0, 1], [0.2, 0.86]] as const).entries()) {
      const end: Dot = [long * reach, spread * long * 0.62];
      const points: Dot[] = [[0, 0], [end[0] * 0.35, end[1] * 0.2 - 0.03], [end[0] * 0.7, end[1] * 0.8 + 0.03], end];
      p.stroke(tone, width * (i === 1 ? 1 : 0.7), (c) => {
        traceSmooth(c, points, false);
        const s = i === 0 ? -1 : 1;
        for (let k = 0; k <= 9; k++) c.lineTo(...polar(0.075 * (1 - k * 0.07), s * (-Math.PI / 2 + k * 0.52), end[0] + 0.015, end[1] + s * 0.075));
      });
    }
    p.disc(ink.cloud, 0.03, 0, 0.012);
  }, turn);
}

function drawShip(pen: Pen, ink: Ink, wood: string, sail: string, flag: string, puffed: number) {
  pen.line(wood, 0.05, [0, -0.2], [0, -1.12]);
  pen.line(wood, 0.04, [-0.4, -0.2], [-0.4, -0.84]);
  pen.poly(flag, [[0, -1.12], [0.3, -1.04], [0, -0.96]]);
  for (const [x, y, w, h] of [[-0.02, -0.94, 0.36, 0.66], [-0.42, -0.76, 0.28, 0.46]]) {
    const trace: Trace = (c) => {
      c.moveTo(x, y);
      c.quadraticCurveTo(x + w * (1.1 + puffed), y + h * 0.4, x + w * 0.5, y + h);
      c.lineTo(x - w * 0.7, y + h);
      c.quadraticCurveTo(x - w * 0.1, y + h * 0.5, x - w * 0.5, y);
      c.closePath();
    };
    pen.form(ink.light, trace);
    pen.clip(trace, () => {
      for (const k of [0.16, 0.62]) pen.flat(sail, x - 1, y + h * k, 2, h * 0.2);
    });
  }
  const hull: Trace = (c) => {
    c.moveTo(-0.72, -0.4);
    c.lineTo(-0.5, -0.24);
    c.lineTo(0.42, -0.24);
    c.lineTo(0.76, -0.4);
    c.quadraticCurveTo(0.62, 0.12, 0.34, 0.12);
    c.lineTo(-0.44, 0.12);
    c.quadraticCurveTo(-0.7, 0.06, -0.72, -0.4);
  };
  pen.form(wood, hull);
  pen.line(ink.gold, 0.045, [-0.6, -0.1], [0.56, -0.1]);
  for (const x of [-0.3, 0, 0.3]) pen.disc(ink.dark, x, 0.01, 0.045);
}

type Trace = (c: Ctx) => void;

function drawHen(pen: Pen, ink: Ink, color: string, comb: string) {
  // On its pole, after the seventh turn
  pen.line(ink.dark, 0.05, [0, 0], [0, -0.6]);
  pen.line(ink.dark, 0.035, [-0.4, -0.42], [0.4, -0.42]);
  pen.facet(ink.dark, [0.4, -0.5], [0.56, -0.42], [0.4, -0.34]);
  pen.disc(ink.dark, -0.42, -0.42, 0.06);
  pen.blob(color, [[-0.5, -1.18], [-0.3, -0.94], [0.06, -0.98], [0.2, -1.22], [0.42, -1.16], [0.4, -0.86], [0.16, -0.62], [-0.2, -0.62], [-0.44, -0.8], [-0.6, -1.0]]);
  pen.blob(comb, [[0.18, -1.2], [0.2, -1.36], [0.27, -1.3], [0.33, -1.4], [0.38, -1.28], [0.44, -1.32], [0.42, -1.16]]);
  pen.poly(ink.gold, [[0.42, -1.1], [0.6, -1.03], [0.42, -0.98]]);
  pen.stroke(ink.dark, 0.026, (c) => {
    for (let i = 0; i <= 12; i++) c.lineTo(...polar(0.075 * (1 - i / 14), i * 0.8, 0.31, -1.08));
  });
  pen.curve(lerpColor(color, ink.dark, 0.35), 0.035, [[-0.24, -0.84], [-0.06, -0.74], [0.1, -0.84]]);
  for (const [x, y] of [[0.1, -1.52], [0.36, -1.6], [0.6, -1.46]]) pen.form(ink.gold, (c) => {
    for (let i = 0; i < 10; i++) c.lineTo(...polar(i % 2 ? 0.035 : 0.085, (i * Math.PI) / 5 - 0.3, x, y));
    c.closePath();
  }, 0.02);
}

// scheme-mode: semantic — bg for the chart, foregrounds for roses, faces, sails and waves
export const compassRoseWinds: PatternGenerator = {
  name: 'compass-rose-winds',
  displayName: 'Compass Roses and Their Winds',
  description:
    'Winds with full cheeks live around the compass roses of an old sea chart: the north wind wears a scarf, the south wind waves a fan, two argue and make a whirl, small ships are passed from one to the next and the weather hen is dizzy.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const roseSize = getParam(options, paramDefs, 'roseSize');
    const winds = getParam(options, paramDefs, 'winds');
    const seas = getParam(options, paramDefs, 'seas');

    const look = lookOf(bg, fgColors);
    const { pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.315, 78);
    const [slideX, slideY, firstRose, firstHue, firstWind, firstThing] = rolls(forkRand(rand), 6);
    const roseAt = forkPlaces(rand);
    const windAt = forkPlaces(rand);
    const seaAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // Colours
    const flat = (onLight: number, onDark: number) => toned(look, look.brights[0], night ? onDark : onLight);
    const blue = single ? flat(0.5, 0.3) : near(look, 208, night ? 0.34 : 0.5);
    const chart = night ? toned(look, lerpColor(bg, blue, 0.6), 0.2) : lerpColor(bg, blue, single ? 0.18 : 0.42);
    const colors = (single ? [flat(0.3, 0.74), flat(0.52, 0.5), flat(0.4, 0.62)] : look.brights).map((color) => toned(look, color, night ? 0.54 : single ? 0.34 : 0.46));
    const tones: Ink = {
      gold: single ? flat(0.66, 0.7) : near(look, 44, 0.72),
      dark: look.ink,
      light: night ? toned(look, pale, 0.9) : pale,
      cloud: night ? toned(look, lerpColor(pale, blue, 0.3), 0.72) : lerpColor(pale, blue, 0.05),
      cloudShade: night ? toned(look, lerpColor(pale, blue, 0.4), 0.52) : lerpColor(pale, blue, 0.32),
    };
    const wood = lerpColor(single ? flat(0.24, 0.5) : near(look, 24, 0.4), look.ink, 0.08);
    const breath = lerpColor(chart, pale, night ? 0.6 : 0.85);

    const [stepX, stepY] = [2.08, 1.72];
    const [offX, offY] = [(slideX - 0.5) * stepX * 0.9, (slideY - 0.5) * 0.9 + 0.5];
    const range = (half: number, off: number, step: number): number[] => {
      const from = Math.floor((-half - off) / step) - 1;
      return Array.from({ length: Math.ceil((half - off) / step) + 2 - from }, (_, i) => from + i);
    };
    const rows = range(halfY, offY, stepY);
    const cols = range(halfX, offX, stepX);
    pen.flat(chart, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    // Waves stand in rows on the chart, course lines run from rose to rose
    for (const row of rows) for (const col of cols) {
      const [x, y] = [offX + col * stepX, offY + row * stepY];
      for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) pen.line(lerpColor(chart, night ? pale : look.ink, 0.2), 0.01, [x, y], [x + dx * stepX, y + dy * stepY]);
    }
    const [waveX, waveY] = [0.36, 0.24];
    for (const j of range(halfY, offY, waveY)) for (const i of range(halfX, offX, waveX)) {
      const [there, dx] = rolls(seaAt(i, j, 0), 2);
      if (there > 0.12 + seas * 0.7) continue;
      const [x, y] = [offX + (i + (wrap(j, 2) ? 0.5 : 0) + (dx - 0.5) * 0.3) * waveX, offY + j * waveY];
      const tone = there * 5 % 1 < 0.5 ? lerpColor(chart, blue, 0.75) : lerpColor(chart, pale, 0.5);
      pen.stroke(tone, 0.018, (c) => {
        c.moveTo(x - 0.1, y);
        c.quadraticCurveTo(x - 0.05, y - 0.07, x, y);
        c.quadraticCurveTo(x + 0.05, y - 0.07, x + 0.1, y);
      });
    }

    // Winds sit in the middle of every four roses and on the way between two
    const seats: { x: number; y: number; i: number; j: number; big: boolean }[] = [];
    for (const row of rows) for (const col of cols) {
      seats.push({ x: offX + (col + 0.5) * stepX, y: offY + row * stepY, i: col, j: row * 2, big: false });
      seats.push({ x: offX + (col + 0.5) * stepX, y: offY + (row + 0.5) * stepY, i: col, j: row * 2 + 1, big: true });
    }
    const drawCloud = (x: number, y: number, size: number) => pen.at(x, y, size, (p) => {
      const puffs: readonly [number, number, number][] = [[-1.05, 0.32, 0.42], [-0.62, -0.1, 0.5], [0.05, 0.42, 0.62], [0.7, 0.38, 0.46], [-0.42, 0.52, 0.5]];
      for (const [px, py, r] of puffs) p.ball(tones.cloudShade, px, py + 0.1, r, r * 0.86);
      for (const [px, py, r] of puffs) p.disc(tones.cloudShade, px, py + 0.1, r, r * 0.86);
      for (const [px, py, r] of puffs) p.disc(tones.cloud, px, py, r * 0.97, r * 0.82);
    }, 0, false, 0.06);
    const faceOf = (i: number, j: number, k: number): WindFace => {
      const own = rolls(windAt(i, j, k), 5);
      const kind = wrap(i * 3 + j * 2 + k + Math.floor(firstWind * 8), 8);
      const skin = pick(look.skins, own[0]);
      const old = kind === 0 || kind === 5;
      return {
        skin,
        hair: distinct(skin, [old ? lerpColor(pale, blue, 0.2) : pick([...look.hairs, colors[Math.floor(own[1] * colors.length)]], own[2]), ...look.hairs], 60),
        old,
        woman: kind % 2 === 1 && !old,
        child: kind === 6,
        mood: (['strong', 'kind', 'wink', 'strong', 'kind', 'cross', 'kind', 'wink'] as const)[kind],
        extra: (['scarf', 'fan', 'none', 'wreath', 'cap', 'none', 'none', 'wreath'] as const)[kind],
        color: pick(colors, own[3]),
        second: pale,
      };
    };
    const windAtPlace = (face: WindFace, x: number, y: number, size: number, turn: number, long: number) => {
      const left = Math.cos(turn) < 0;
      const lean = left ? Math.PI - turn : turn;
      const tilt = Math.atan2(Math.sin(lean), Math.cos(lean));
      if (long > 0) drawBreath(pen, tones, polar(size * 0.95, turn + (left ? -0.36 : 0.36), x, y), turn, long * mix(0.5, 1.1, winds), 0.02 + winds * 0.026, breath);
      drawCloud(x, y + size * 0.55, size * 1.05);
      pen.at(x, y, size, (p) => drawWind(p, tones, face), left ? -tilt * 0.7 : tilt * 0.7, left, 0.05);
    };

    for (const { x, y, i, j, big } of seats) {
      if (Math.abs(x) > halfX + 1.4 || Math.abs(y) > halfY + 1.2) continue;
      const [turnRoll, there] = rolls(windAt(i, j, 9), 2);
      const thing = wrap(i * 2 + j + Math.floor(firstThing * 5), 5);
      if (big && thing === 0) {
        // Two argue, and a whirl grows between them
        for (let k = 0; k < 2; k++) pen.stroke(k ? tones.gold : breath, 0.034, (c) => {
          for (let n = 0; n <= 80; n++) c.lineTo(...polar(0.03 + n * 0.0039 * mix(0.6, 1.1, winds), n * 0.16 + k * Math.PI, x, y));
        });
        const size = 0.27;
        windAtPlace({ ...faceOf(i, j, 0), mood: 'cross', extra: 'none' }, x - 0.62, y + 0.06, size, -0.1, 0);
        windAtPlace({ ...faceOf(i, j, 3), mood: 'cross', extra: 'none' }, x + 0.62, y - 0.06, size, Math.PI - 0.1, 0);
        pen.at(x, y + 0.02, 0.16, (leaf) => {
          for (const [a, r] of [[0.4, 1], [2.6, 1.6], [4.4, 1.3]]) leaf.ball(near(look, 14, 0.5), ...polar(r, a), 0.32, 0.14, a, 0.06);
        });
      } else if (big) {
        // Every wind blows towards the next ship
        const turn = [0.12, Math.PI - 0.14, 0.3, Math.PI + 0.16][wrap(i + thing, 4)];
        windAtPlace(faceOf(i, j, 0), x - Math.cos(turn) * 0.32, y, 0.34, turn, 0.72);
      } else {
        const turn = Math.PI * 0.5 * Math.floor(turnRoll * 4) + 0.4;
        const kind = wrap(i * 3 + j + Math.floor(firstThing * 7), 4);
        if (kind < 2) windAtPlace(faceOf(i, j, 1), x, y, 0.23, turn, 0.42);
        else if (kind === 2 && there < 0.3 + seas) pen.at(x, y + 0.3, 0.38, (p) => {
          p.blob(tones.cloudShade, [[-0.7, 0.0], [-0.3, -0.18], [0.3, -0.16], [0.7, 0.02], [0.2, 0.2], [-0.4, 0.16]]);
          p.blob(near(look, 120, night ? 0.44 : 0.52), [[-0.56, -0.03], [-0.2, -0.2], [0.3, -0.18], [0.56, 0], [0, 0.08]]);
          drawHen(p, tones, colors[wrap(i, colors.length)], near(look, 5, 0.5));
        }, 0, false, 0.035);
        else if (there < 0.3 + seas * 0.8) {
          pen.at(x, y + 0.14, 0.34, (ship) => drawShip(ship, tones, wood, colors[wrap(i + j, colors.length)], colors[wrap(i + j + 2, colors.length)], winds * 0.5), Math.sin(turnRoll * 6) * 0.12, turnRoll < 0.5, 0.035);
          pen.stroke(tones.light, 0.026, (c) => {
            c.moveTo(x - 0.36, y + 0.19);
            for (let k = 0; k < 6; k++) c.quadraticCurveTo(x - 0.3 + k * 0.12, y + 0.12, x - 0.24 + k * 0.12, y + 0.19);
          });
        }
      }
    }
    for (const row of rows) for (const col of cols) {
      const [x, y] = [offX + col * stepX, offY + row * stepY];
      if (Math.abs(x) > halfX + 1.3 || Math.abs(y) > halfY + 1.3) continue;
      const [tilt] = rolls(roseAt(row, col), 1);
      const hue = col + row * 2 + Math.floor(firstHue * colors.length);
      const main = colors[wrap(hue, colors.length)];
      const second = distinct(main, [colors[wrap(hue + 2, colors.length)], colors[wrap(hue + 1, colors.length)], look.ink], 80);
      pen.disc(withAlpha(look.ink, 0.14), x + 0.03, y + 0.05, 0.54 * roseSize);
      pen.at(x, y, 0.66 * roseSize, (p) => drawRose(p, tones, main, second, lerpColor(chart, pale, night ? 0.1 : 0.6), wrap(col * 3 + row + Math.floor(firstRose * 4), 4)), (tilt - 0.5) * 0.3, false, 0.016);
    }
    ctx.restore();
  },
};
