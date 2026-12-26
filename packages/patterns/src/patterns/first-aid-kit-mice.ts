import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'crossSize', label: 'Cross Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'patients', label: 'Patients', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'ward', label: 'Ward', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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
  let [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  // Pastels and dark mixtures get a stronger end for outlines and faces
  if (contrastRatio(pale, ink) < 4.5) {
    if (lightness(bg) < contrastRatio(bg, '#ffffff')) pale = lerpColor(pale, '#ffffff', 0.55);
    else ink = lerpColor(ink, '#000000', 0.62);
  }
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

/** The palette's colour closest to a hue, at a lightness from 0 to 100. It stays strong, where a mix with cream or black gets dull. */
function vivid(look: Look, hue: number, lightness: number, most = 55): string {
  if (look.single) return lerpColor(look.ink, look.pale, lightness / 100);
  const { h, s } = rgbToHsl(...hexToRgb(nearestHue(look.brights, hue)));
  return rgbToHex(...hslToRgb(h, Math.min(s, most), lightness));
}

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


// ── The colours of the scene ─────────

interface Kit {
  look: Look;
  /** Strong colours for cloth and paint */
  colors: readonly string[];
  /** The palette's colour closest to a hue, from dark (0) to light (100) */
  tint: (hue: number, lightness: number, most?: number) => string;
  /** Outlines, eyes */
  line: string;
  red: string;
  gold: string;
  green: string;
  brown: string;
  blue: string;
  coal: string;
}

function kitOf(look: Look): Kit {
  const tint = (hue: number, lightness: number, most?: number) => vivid(look, hue, lightness, most);
  return {
    look,
    colors: look.brights,
    tint,
    line: deep(look, look.ink, 0),
    red: tint(6, 48, 62),
    gold: tint(44, 62, 68),
    green: tint(135, 36, 42),
    brown: tint(26, 36, 40),
    blue: tint(212, 42, 48),
    coal: lerpColor(look.ink, look.pale, 0.14),
  };
}

/** One of the colours, whatever the number */
const colorAt = ({ colors }: Kit, i: number) => colors[wrap(i, colors.length)];

/** A soft shadow on the ground */
const shadow = (pen: Pen, x: number, y: number, rx: number, ry = rx * 0.14) => pen.disc(withAlpha(pen.look.ink, 0.22), x, y, rx, ry);

/** A pen at the middle of the picture, and half of the picture's size in its units. The caller restores the context. */
function stageOf(ctx: Ctx, { width, height }: PatternOptions, look: Look, unit: number, rim = 0.026) {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

// ── Small animals in clothes, one unit tall, standing on y = 0 ─────────

type Kind = 'mouse' | 'cat' | 'rabbit' | 'frog' | 'hedgehog' | 'fox' | 'bear' | 'chick' | 'elephant' | 'mole' | 'pig';
type Mien = 'smile' | 'laugh' | 'sad' | 'sleep' | 'open';

interface Critter {
  kind: Kind;
  fur: string;
  /** Inside of the ears, belly, muzzle */
  soft: string;
  top: string;
  trim: string;
}

/** A head of about 0.25 in radius. What it wears is drawn by `over`. */
function critterHead(pen: Pen, { look, line, tint, gold }: Kit, { kind, fur, soft }: Critter, mien: Mien = 'smile', way = 0, over?: (pen: Pen) => void) {
  const dark = deep(look, fur, 0.35);
  const both = (draw: (s: number) => void) => [-1, 1].forEach(draw);
  if (kind === 'mouse') both((s) => {
    pen.ball(fur, s * 0.21, -0.2, 0.145);
    pen.disc(soft, s * 0.21, -0.195, 0.09);
  });
  else if (kind === 'cat' || kind === 'fox') both((s) => {
    pen.poly(fur, [[s * 0.25, -0.02], [s * 0.24, -0.36], [s * 0.03, -0.18]]);
    pen.facet(kind === 'fox' ? line : soft, [s * 0.205, -0.13], [s * 0.21, -0.28], [s * 0.1, -0.18]);
  });
  else if (kind === 'rabbit') both((s) => {
    pen.ball(fur, s * 0.12, -0.38, 0.075, 0.23, s * 0.16);
    pen.disc(soft, s * 0.12, -0.38, 0.036, 0.16, s * 0.16);
  });
  else if (kind === 'frog') both((s) => pen.ball(fur, s * 0.14, -0.18, 0.1));
  else if (kind === 'hedgehog') pen.poly(dark, Array.from({ length: 26 }, (_, i): Dot => polar(i % 2 ? 0.27 : 0.36, Math.PI * (0.92 + (i * 1.16) / 25), 0, 0.02)));
  else if (kind === 'bear') both((s) => {
    pen.ball(fur, s * 0.18, -0.18, 0.09);
    pen.disc(soft, s * 0.18, -0.175, 0.05);
  });
  else if (kind === 'elephant') both((s) => {
    pen.ball(fur, s * 0.31, -0.02, 0.2, 0.24, s * 0.2);
    pen.disc(soft, s * 0.32, -0.01, 0.13, 0.17, s * 0.2);
  });
  else if (kind === 'pig') both((s) => pen.poly(fur, [[s * 0.22, -0.06], [s * 0.25, -0.29], [s * 0.05, -0.2]]));
  else if (kind === 'chick') for (const x of [-0.06, 0, 0.06]) pen.limb(fur, [[x * 0.5, -0.2], [x * 1.4, -0.33]], [0.03, 0.02]);
  pen.ball(fur, 0, 0, 0.25, kind === 'frog' ? 0.19 : 0.215);
  if (kind === 'fox') both((s) => pen.disc(look.pale, s * 0.13, 0.09, 0.105, 0.085, s * -0.5));
  if (kind === 'cat') for (const x of [-0.06, 0, 0.06]) pen.line(dark, 0.022, [x, -0.2], [x * 0.8, -0.13]);
  const [mx, my] = [way * 0.075, 0.07];
  if (kind === 'hedgehog') pen.disc(soft, mx, 0.05, 0.19, 0.14);
  if (kind === 'mouse' || kind === 'cat' || kind === 'rabbit' || kind === 'bear') pen.disc(soft, mx, my + 0.02, 0.115, 0.08);
  // Eyes
  const [gap, ey] = kind === 'frog' ? [0.14, -0.19] : [0.095, -0.035];
  both((s) => {
    const x = s * gap + way * 0.045;
    if (mien === 'sleep' || mien === 'laugh') pen.arc(line, 0.022, x, ey, 0.034, mien === 'sleep' ? 0.2 : Math.PI + 0.2, mien === 'sleep' ? Math.PI - 0.2 : TAU - 0.2);
    else if (kind === 'frog') {
      pen.disc(look.pale, x, ey, 0.06);
      pen.disc(line, x + way * 0.01, ey, 0.032);
    } else {
      pen.disc(distinct(fur, [line, look.pale], 70), x, ey, 0.028, 0.034);
      pen.disc(distinct(fur, [look.pale, line], 70), x + 0.009, ey - 0.012, 0.009);
    }
    if (mien === 'sad') pen.line(dark, 0.02, [x + s * 0.045, ey - 0.055], [x - s * 0.03, ey - 0.09]);
  });
  // Nose, mouth
  if (kind === 'elephant') {
    pen.limb(fur, [[mx, 0.03], [mx + 0.03, 0.2], [mx + 0.13, 0.27], [mx + 0.2, 0.2]], [0.07, 0.055, 0.045, 0.04]);
    for (const t of [0.09, 0.15]) pen.line(dark, 0.016, [mx - 0.04, t], [mx + 0.05, t]);
    pen.arc(line, 0.018, mx - 0.1, 0.09, 0.045, 0.6, 2.4);
  } else if (kind === 'chick') {
    pen.poly(gold, [[mx - 0.06, 0.03], [mx + 0.06, 0.03], [mx + way * 0.05, 0.11]], 0.016);
  } else if (kind === 'pig') {
    pen.ball(soft, mx, my, 0.09, 0.062, 0, 0.018);
    both((s) => pen.disc(line, mx + s * 0.03, my, 0.014, 0.02));
    pen.arc(line, 0.018, mx, my + 0.05, 0.05, 0.4, Math.PI - 0.4);
  } else {
    if (kind !== 'frog') pen.disc(kind === 'mouse' || kind === 'rabbit' ? tint(350, 58, 50) : line, mx, my - 0.02, kind === 'mole' ? 0.055 : 0.036, 0.028);
    const wide = kind === 'frog' ? 0.12 : 0.05;
    if (mien === 'open') pen.disc(line, mx, my + 0.065, 0.028, 0.035);
    else if (mien === 'sad') pen.arc(line, 0.02, mx, my + 0.095, wide, Math.PI + 0.5, TAU - 0.5);
    else pen.arc(line, 0.02, mx, my + (kind === 'frog' ? -0.02 : 0.02), wide, 0.35, Math.PI - 0.35);
    if (kind === 'mouse' || kind === 'cat') both((s) => {
      for (const dy of [-0.01, 0.03]) pen.line(dark, 0.013, [mx + s * 0.09, my + dy], [mx + s * 0.22, my + dy * 2.4]);
    });
  }
  over?.(pen);
}

/** Stands, or sits with the feet to the front. The hand on the left comes first. */
function drawCritter(pen: Pen, kit: Kit, critter: Critter, hands: readonly [Dot, Dot], { mien = 'smile', way = 0, sits = false, over, chest }: { mien?: Mien; way?: number; sits?: boolean; over?: (pen: Pen) => void; chest?: (pen: Pen) => void } = {}) {
  const { look } = pen;
  const { kind, fur, top, trim } = critter;
  const tail = deep(look, fur, 0.1);
  if (kind === 'mouse') pen.limb(tail, [[0.1, -0.1], [0.38, -0.06], [0.44, -0.26], [0.56, -0.24]], [0.028, 0.025, 0.02, 0.012]);
  else if (kind === 'cat') pen.limb(tail, [[0.12, -0.12], [0.4, -0.08], [0.46, -0.36], [0.38, -0.46]], [0.05, 0.05, 0.045, 0.035]);
  else if (kind === 'fox') {
    pen.limb(fur, [[0.12, -0.12], [0.38, -0.1], [0.5, -0.38]], [0.05, 0.12, 0.05]);
    pen.limb(look.pale, [[0.47, -0.3], [0.51, -0.42]], [0.06, 0.02]);
  }
  for (const s of [-1, 1]) {
    if (sits) pen.ball(fur, s * 0.15, -0.05, 0.09, 0.075);
    else {
      pen.limb(fur, [[s * 0.08, -0.2], [s * 0.09, -0.05]], [0.06, 0.05]);
      pen.ball(kind === 'chick' ? kit.gold : fur, s * 0.11, -0.03, 0.09, 0.045);
    }
  }
  const low = sits ? -0.04 : -0.14;
  const body = (c: Ctx) => traceSmooth(c, [[-0.1, -0.6], [0.1, -0.6], [0.2, -0.36], [0.2, low - 0.03], [0, low + 0.02], [-0.2, low - 0.03], [-0.2, -0.36]]);
  pen.form(top, body);
  pen.clip(body, () => {
    pen.line(trim, 0.05, [-0.24, low - 0.04], [0, low], [0.24, low - 0.04]);
    chest?.(pen);
  });
  hands.forEach((hand, i) => {
    const s = i ? 1 : -1;
    const from: Dot = [s * 0.13, -0.52];
    const joint = elbow(from, hand, 0.17, 0.16, hand[1] < -0.62 ? -s : s);
    pen.limb(fur, [between(joint, hand, 0.3), hand], [0.042, 0.048]);
    pen.limb(top, [from, joint, between(joint, hand, 0.5)], [0.058, 0.054, 0.056]);
  });
  pen.at(0, -0.76, 1, (p) => critterHead(p, kit, critter, mien, way, over));
}

interface Ward extends Kit {
  at: (i: number) => string;
  on: (behind: string, i?: number) => string;
  gauze: string;
  mark: string;
}

// ── Crosses ─────────

const [REACH, ARM] = [0.98, 0.36];
/** A cross with round ends, about the pen */
const crossPath = (reach: number, arm: number, r: number) => (c: Ctx) => {
  const ends: Dot[] = [[-arm, -reach], [arm, -reach], [arm, -arm], [reach, -arm], [reach, arm], [arm, arm], [arm, reach], [-arm, reach], [-arm, arm], [-reach, arm], [-reach, -arm], [-arm, -arm]];
  c.moveTo(0, -reach);
  for (const [i, end] of ends.slice(1).concat([ends[0]]).entries()) {
    const k = (i + 1) % 12;
    const next = ends[(k + 1) % 12];
    c.arcTo(end[0], end[1], next[0], next[1], k % 3 === 2 ? r * 0.35 : r);
  }
  c.closePath();
};
const smallCross = (pen: Pen, color: string, x: number, y: number, size: number, rim = 0) => pen.at(x, y, size, (p) => p.form(color, crossPath(1, 0.38, 0.16), rim));

type Inlay = (pen: Pen, a: string, b: string) => void;
const spread = (step: number, draw: (x: number, y: number, i: number, j: number) => void) => {
  for (let j = -6; j <= 6; j++) for (let i = -6; i <= 6; i++) if (Math.abs(i * step) < 1.2 && Math.abs(j * step) < 1.2) draw(i * step, j * step, i, j);
};
const INLAYS: readonly Inlay[] = [
  (pen, a) => spread(0.24, (x, y, _, j) => pen.disc(a, x + (j & 1) * 0.12, y, 0.055)),
  (pen, a) => spread(0.24, (x, y, i, j) => (i + j) % 2 && pen.flat(a, x - 0.12, y - 0.12, 0.24, 0.24)),
  (pen, a) => {
    for (let k = -9; k <= 9; k++) pen.line(a, 0.075, [k * 0.24 - 1, -1], [k * 0.24 + 1, 1]);
  },
  (pen, a, b) => spread(0.33, (x, y) => {
    for (let k = 0; k < 5; k++) pen.disc(a, ...polar(0.075, k * 1.257, x, y), 0.052);
    pen.disc(b, x, y, 0.04);
  }),
  (pen, a, b) => {
    for (const [size, tone] of [[0.8, a], [0.6, b], [0.4, a]] as const) pen.stroke(tone, 0.06, crossPath(0.98 * size + 0.02, ARM * size, 0.1));
  },
  (pen, a) => {
    for (let j = -5; j <= 5; j++) pen.curve(a, 0.055, Array.from({ length: 17 }, (_, i): Dot => [-1.1 + i * 0.138, j * 0.21 + (i % 2) * 0.09]));
  },
  (pen, a, b) => spread(0.3, (x, y, i, j) => pen.facet((i + j) % 2 ? a : b, [x - 0.12, y], [x, y - 0.12], [x + 0.12, y], [x, y + 0.12])),
  (pen, a) => spread(0.17, (x, y, i, j) => {
    // Woven gauze
    if ((i + j) % 2) pen.line(a, 0.045, [x - 0.06, y], [x + 0.06, y]);
    else pen.line(a, 0.045, [x, y - 0.06], [x, y + 0.06]);
  }),
];

const drawCross = (pen: Pen, tone: string, a: string, b: string, inlay: number, edge: string) => {
  const outline = crossPath(REACH, ARM, 0.17);
  pen.at(0.05, 0.06, 1, (p) => p.form(withAlpha(pen.look.ink, 0.2), outline, 0));
  pen.form(tone, outline, 0.04);
  pen.clip(outline, () => {
    INLAYS[inlay](pen, a, b);
    pen.stroke(tone, 0.24, outline);
  });
  pen.ctx.setLineDash([0.075, 0.065]);
  pen.stroke(edge, 0.03, crossPath(REACH - 0.065, ARM - 0.065, 0.12));
  pen.ctx.setLineDash([]);
};

// ── Things of the ward ─────────

const cheese = (pen: Pen, { look, gold }: Ward) => {
  pen.poly(gold, [[-0.17, 0.06], [0.17, 0.06], [0.17, -0.06], [-0.1, -0.15]], 0.022);
  for (const [x, y, r] of [[-0.04, 0.0, 0.026], [0.08, -0.03, 0.03], [0.12, 0.03, 0.018]]) pen.disc(deep(look, gold, 0.34), x, y, r);
};

const heart = (c: Ctx) => {
  c.moveTo(0, 0.3);
  c.bezierCurveTo(-0.5, -0.02, -0.26, -0.42, 0, -0.17);
  c.bezierCurveTo(0.26, -0.42, 0.5, -0.02, 0, 0.3);
};

/** A plaster of one unit, about the pen */
const plaster = (pen: Pen, { look }: Ward, tone: string, long = 0.5, wide = 0.17) => {
  pen.box(tone, -long, -wide, long * 2, wide * 2, wide, 0.026);
  pen.flat(light(look, tone, 0.45), -long * 0.36, -wide * 0.8, long * 0.72, wide * 1.6, 0.02);
  for (const s of [-1, 1]) for (const [x, y] of [[0.55, -0.4], [0.75, 0], [0.55, 0.4]]) pen.disc(deep(look, tone, 0.35), s * long * x, wide * y, 0.017);
};

/** A bottle with a stopper, as high as a tower, feet at y = 0 */
function drawBottle(pen: Pen, ward: Ward, form: number, glass: string, high: number, i: number) {
  const { look, gauze, mark, coal } = ward;
  const w = form === 1 ? 0.17 : 0.24;
  const body = (c: Ctx) => {
    if (form === 2) {
      c.moveTo(-0.1, -high);
      c.lineTo(-0.1, -high * 0.66);
      c.quadraticCurveTo(-0.34, -high * 0.5, -0.32, -0.1);
      c.quadraticCurveTo(-0.3, 0, -0.2, 0);
      c.lineTo(0.2, 0);
      c.quadraticCurveTo(0.3, 0, 0.32, -0.1);
      c.quadraticCurveTo(0.34, -high * 0.5, 0.1, -high * 0.66);
      c.lineTo(0.1, -high);
    } else {
      c.moveTo(-0.1, -high);
      c.lineTo(-0.1, -high + 0.12);
      c.quadraticCurveTo(-w, -high + 0.14, -w, -high + 0.32);
      c.lineTo(-w, -0.06);
      c.quadraticCurveTo(-w, 0, -w + 0.06, 0);
      c.lineTo(w - 0.06, 0);
      c.quadraticCurveTo(w, 0, w, -0.06);
      c.lineTo(w, -high + 0.32);
      c.quadraticCurveTo(w, -high + 0.14, 0.1, -high + 0.12);
      c.lineTo(0.1, -high);
    }
    c.closePath();
  };
  pen.box(form === 1 ? ward.at(i + 2) : coal, -0.13, -high - 0.14, 0.26, 0.17, 0.03);
  pen.form(light(look, glass, 0.45), body);
  pen.clip(body, () => {
    pen.flat(glass, -0.5, -high * 0.72, 1, high);
    pen.line(light(look, glass, 0.75), 0.045, [-w * 0.66, -high * 0.62], [-w * 0.66, -0.16]);
  });
  // Label, and a door for those who live there
  pen.box(gauze, -w * 0.72, -high * 0.58, w * 1.44, 0.3, 0.03, 0.02);
  if (i & 1) pen.form(ward.on(gauze, i), (c) => {
    c.save();
    c.translate(0, -high * 0.58 + 0.16);
    c.scale(0.36, 0.36);
    heart(c);
    c.restore();
  }, 0);
  else smallCross(pen, mark, 0, -high * 0.58 + 0.15, 0.1);
  pen.box(deep(look, glass, 0.4), -0.075, -0.24, 0.15, 0.24, [0.075, 0.075, 0, 0], 0.018);
}

/** Bandage from left to right, with its weave; it is as wide as a road */
function drawRoad(pen: Pen, { look, gauze }: Ward, left: number, right: number, y: number, edge: string, offset: number) {
  const step = 0.18;
  const from = Math.floor((left - offset) / step) - 1;
  const wave = (k: number) => y + Math.sin(k * 0.33) * 0.03;
  const top: Dot[] = [];
  for (let k = from; offset + k * step < right + step * 2; k++) top.push([offset + k * step, wave(k)]);
  const low = top.map(([x, v]): Dot => [x, v + 0.36]).reverse();
  pen.form(gauze, (c) => {
    for (const p of [...top, ...low]) c.lineTo(...p);
    c.closePath();
  });
  const thread = deep(look, gauze, 0.2);
  for (const t of [0.12, 0.18, 0.24]) pen.stroke(thread, 0.014, (c) => top.forEach(([x, v]) => c.lineTo(x, v + t)));
  pen.stroke(thread, 0.018, (c) => top.forEach(([x, v]) => {
    c.moveTo(x, v + 0.06);
    c.lineTo(x + 0.03, v + 0.3);
  }));
  for (const t of [0.045, 0.315]) pen.stroke(edge, 0.036, (c) => top.forEach(([x, v]) => c.lineTo(x, v + t)));
}

const roll = (pen: Pen, { look, gauze }: Ward, edge: string) => {
  pen.ball(gauze, 0, -0.3, 0.32);
  pen.stroke(deep(look, gauze, 0.3), 0.024, (c) => {
    for (let k = 0; k <= 40; k++) c.lineTo(...polar(0.04 + k * 0.0064, k * 0.5, 0, -0.3));
  });
  pen.stroke(edge, 0.036, (c) => c.arc(0, -0.3, 0.27, 0, TAU));
};

const reddish = (color: string) => {
  const [r, g, b] = hexToRgb(color);
  return r > g && r > b;
};

// scheme-mode: semantic — bg tints the bandage, foregrounds for crosses, boxes and coats
export const firstAidKitMice: PatternGenerator = {
  name: 'first-aid-kit-mice',
  displayName: 'First Aid Kit Mice',
  description:
    'The mice run a hospital in a first aid box: a bandage is the red carpet, a plaster is a double bed, an elephant has come with a splinter, one has only a broken heart and gets cheese, and the queue is led by a hypochondriac cat.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const crossSize = getParam(options, paramDefs, 'crossSize');
    const patients = getParam(options, paramDefs, 'patients');
    const full = getParam(options, paramDefs, 'ward');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const kit = kitOf(look);
    const { tint } = kit;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.166, 33) * crossSize;
    const [slideX, slideY, firstScene, firstPaint, firstInlay] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0.028);
    const paint = Math.floor(firstPaint * 30);

    const at = (i: number) => single ? lerpColor(ink, pale, [0.4, 0.2, 0.62, 0.3, 0.8][wrap(i, 5)]) : colorAt(kit, i + paint);
    const ward: Ward = {
      ...kit,
      at,
      on: (behind, i = 0) => distinct(behind, [at(i), pale, kit.gold, kit.coal], 110),
      gauze: lerpColor(light(look, single ? lerpColor(ink, pale, 0.9) : tint(40, 90, 26), 0.6), bg, night ? 0.06 : 0.2),
      // A red cross on white is a protected emblem, so a palette without green gets a dark one
      mark: single || reddish(tint(150, 36, 50)) ? kit.coal : tint(150, 36, 50),
    };
    const { gauze, coal, gold } = ward;

    const PLACE = 2.62;
    const ROW = 2.66;
    const offX = (slideX - 0.5) * PLACE;
    const offY = (slideY - 0.5) * ROW;
    const softOf = (color: string) => light(look, color, 0.5);
    const furs = single
      ? [0.72, 0.95, 0.5].map((t) => lerpColor(ink, pale, t))
      : [lerpColor(ink, pale, 0.66), light(look, tint(34, 78, 34), 0.3), lerpColor(kit.brown, pale, 0.22)];
    const mouse = (i: number, behind: string, coat = i): Critter => {
      const fur = distinct(behind, furs.slice(wrap(i, 3)).concat(furs), 60);
      const top = distinct(behind, [at(coat), at(coat + 1), at(coat + 2), pale], 90);
      return { kind: 'mouse', fur, soft: single ? softOf(fur) : light(look, tint(350, 74, 50), 0.25), top, trim: ward.on(top, coat + 2) };
    };
    /** The cap has a small cross in green or dark, never in red */
    const cap = (q: Pen) => {
      q.form(gauze, (c) => {
        c.moveTo(-0.17, -0.17);
        c.quadraticCurveTo(-0.22, -0.36, -0.1, -0.36);
        c.lineTo(0.1, -0.36);
        c.quadraticCurveTo(0.22, -0.36, 0.17, -0.17);
        c.quadraticCurveTo(0, -0.23, -0.17, -0.17);
      }, 0.024);
      smallCross(q, ward.mark, 0, -0.285, 0.055);
    };
    const kinds: readonly [Kind, string][] = single
      ? (['cat', 'rabbit', 'frog', 'hedgehog', 'fox', 'pig', 'chick', 'mole', 'bear'] as const).map((kind, i) => [kind, lerpColor(ink, pale, [0.62, 0.96, 0.44, 0.7, 0.54, 0.84, 0.92, 0.3, 0.48][i])])
      : [['cat', tint(28, 60, 60)], ['rabbit', light(look, tint(36, 86, 24), 0.4)], ['frog', tint(120, 50, 48)], ['hedgehog', tint(28, 62, 34)], ['fox', tint(16, 50, 66)], ['pig', tint(350, 76, 56)], ['chick', tint(48, 66, 78)], ['mole', lerpColor(ink, pale, 0.3)], ['bear', tint(26, 42, 40)]];
    const guest = (k: number, behind: string): Critter => {
      const [kind, fur] = kinds[wrap(k, kinds.length)];
      const top = distinct(fur, [at(k), at(k + 1), at(k + 2)].filter((c) => contrastRatio(c, behind) > 1.15).concat(pale, coal), 80);
      return { kind, fur, soft: kind === 'pig' ? deep(look, fur, 0.14) : softOf(fur), top, trim: ward.on(top, k + 1) };
    };

    const rows: { row: number; base: number; shift: number; from: number; to: number }[] = [];
    for (let row = Math.floor((-halfY - offY) / ROW) - 1; offY + (row - 1) * ROW < halfY; row++) {
      const shift = offX + wrap(row * 0.5, 1) * PLACE;
      rows.push({ row, base: offY + row * ROW, shift, from: Math.floor((-halfX - shift) / PLACE) - 1, to: Math.ceil((halfX - shift) / PLACE) + 1 });
    }

    // The box has a compartment for everything
    const groundOf = (row: number, i: number) => {
      const tone = at(i * 2 + row * 3);
      return single ? lerpColor(ink, pale, night ? [0.14, 0.2, 0.26][wrap(i + row, 3)] : [0.7, 0.6, 0.78][wrap(i + row, 3)]) : night ? lerpColor(deep(look, tone, 0.55), bg, 0.2) : light(look, tone, 0.5);
    };
    for (const { row, base, shift, from, to } of rows) for (let i = from; i <= to; i++) {
      const x = shift + i * PLACE;
      const ground = groundOf(row, i);
      pen.flat(ground, x - PLACE / 2 - 0.01, base - ROW, PLACE + 0.02, ROW + 0.4);
      const dot = night ? light(look, ground, 0.12) : light(look, ground, 0.3);
      for (let j = 0; j < 7; j++) for (let k = 0; k < 7; k++) pen.disc(dot, x - PLACE / 2 + 0.2 + k * 0.37, base - ROW + 0.24 + j * 0.37 + (k % 2) * 0.18, 0.04);
      pen.flat(deep(look, ground, 0.45), x - PLACE / 2 - 0.05, base - ROW, 0.1, ROW + 0.4);
    }

    // Bandages as roads
    for (const { row, base } of rows) drawRoad(pen, ward, -halfX - 0.1, halfX + 0.1, base - 0.1, single ? lerpColor(ink, pale, 0.4) : [kit.red, kit.blue, kit.green][wrap(row, 3)], offX);

    for (const { row, base, shift, from, to } of rows) for (let i = from; i <= to; i++) {
      const own = rolls(placeAt(row, i), 18);
      const x = shift + i * PLACE;
      if (Math.abs(x) > halfX + 2) continue;
      const ground = groundOf(row, i);
      const n = i * 4 + row * 7 + Math.floor(firstScene * 40);
      const scene = wrap(n, 10);
      // Red on a light ground, or white on red, would be somebody's badge
      const tone = distinct(ground, single ? [lerpColor(ink, pale, night ? 0.62 : 0.2), lerpColor(ink, pale, night ? 0.8 : 0.34)] : [at(i * 2 + row * 3 + 1), at(i * 2 + row * 3 + 3), at(i * 2 + row * 3 + 2)], 80);
      const [a, b] = [distinct(tone, [at(i + row * 2 + 2), at(i + row * 2 + 4), gold, coal], 85), distinct(tone, [gold, at(i + row + 1), pale], 85)];
      const mirror = own[0] < 0.5;
      const form = scene === 1 ? 4 : wrap(i * 3 + row * 2, 4);
      const MID = base - 1.14;
      const comes = (k: number) => own[2 + k] < patients;

      // A bottle stands between two places
      const [tall, kindOf] = rolls(placeAt(row, i, 2), 2);
      if (tall < full) pen.at(x + PLACE / 2, base - 0.04, 1, (p) => {
        shadow(p, 0, 0.0, 0.36);
        const glass = distinct(ground, [at(i + row * 2), at(i + row * 2 + 1)], 80);
        const high = 1.15 + wrap(i * 2 + row, 3) * 0.3;
        drawBottle(p, ward, Math.floor(kindOf * 3), glass, high, i + row);
        if (own[14] < patients * 0.8) p.at(0, -high - 0.12, 0.44, (q) => drawCritter(q, ward, mouse(i + row + 1, ground), [[-0.26, -0.86], [0.2, -0.4]], { mien: 'laugh', over: own[15] < 0.6 ? cap : undefined }), 0, own[13] < 0.5);
      });

      // What the cross stands on
      pen.at(x, MID, 1, (p) => {
        const case_ = distinct(tone, [at(i + row * 3 + 4), at(i + row * 3 + 5), at(i + row * 3 + 6)].filter((c) => contrastRatio(c, ground) > 1.2 && contrastRatio(c, pale) > 1.4).concat(lerpColor(tone, ink, 0.5)), 70);
        if (form === 1) {
          // First aid box
          p.stroke(coal, 0.09, (c) => c.roundRect(-0.3, -1.22, 0.6, 0.36, 0.12));
          p.box(case_, -1.07, -0.94, 2.14, 1.98, 0.2);
          p.line(deep(look, case_, 0.4), 0.03, [-1.07, -0.52], [1.07, -0.52]);
          for (const s of [-1, 1]) p.box(gold, s * 0.72 - 0.09, -0.6, 0.18, 0.17, 0.03, 0.02);
        } else if (form === 2) {
          // Tent
          p.line(coal, 0.05, [0, -1.0], [0, -1.32]);
          p.poly(b, [[0, -1.32], [0.3, -1.24], [0, -1.14]], 0.022);
          p.poly(case_, [[0, -1.16], [1.12, -0.2], [1.02, 1.08], [-1.02, 1.08], [-1.12, -0.2]]);
          for (const s of [-1, 1]) p.facet(light(look, case_, 0.35), [0, -1.12], [s * 0.5, -0.7], [s * 0.62, 1.06], [s * 0.36, 1.06]);
          for (let k = 0; k < 8; k++) p.ball(k % 2 ? case_ : pale, -0.98 + k * 0.28, -0.14, 0.14, 0.1, 0, 0.02);
        } else if (form === 3) {
          // Round tin
          p.ball(deep(look, case_, 0.25), 0.03, 0.05, 1.13);
          p.ball(case_, 0, 0, 1.12);
          p.stroke(light(look, case_, 0.45), 0.05, (c) => c.arc(0, 0, 1.04, 0, TAU));
        }
        if (form === 4) for (const turn of [Math.PI / 2, 0]) p.at(0, 0, 1, (q) => plaster(q, ward, distinct(ground, [tone, a], 70), 1.02, 0.38), turn);
        else drawCross(p, tone, a, b, wrap(i * 3 + row * 5 + Math.floor(firstInlay * 8), INLAYS.length), distinct(tone, [pale, coal], 80));
      }, form === 4 ? 0 : 0);

      pen.at(x, base, 1, (p) => {
        const LEDGE = -1.14 - ARM;
        const small = (who: Critter, dx: number, y: number, size: number, hands: readonly [Dot, Dot], more: Parameters<typeof drawCritter>[4] = {}, flip = false) => {
          if (y > -0.3) shadow(p, dx, y, 0.22 * size + 0.06);
          p.at(dx, y, size, (q) => drawCritter(q, ward, who, hands, more), 0, flip);
        };
        const nurse = (k: number, dx: number, y: number, size: number, hands: readonly [Dot, Dot], way = 0) => small(mouse(n + k, ground, n + k), dx, y, size, hands, { over: cap, way });
        // Two on the arms of the cross
        if (scene !== 1) for (const s of [-1, 1]) if (comes(s > 0 ? 1 : 0)) {
          const job = wrap(n + (s > 0 ? 2 : 0), 4);
          p.at(s * 0.68, LEDGE + 0.02, 0.62, (q) => {
            const who = mouse(n + s, ground, n + s + 3);
            if (job === 0) {
              // Cheers a flag
              drawCritter(q, ward, who, [[-0.26, -0.44], [0.26, -0.84]], { mien: 'laugh', over: cap });
              q.line(coal, 0.035, [0.26, -0.7], [0.26, -1.18]);
              q.poly(ward.on(ground, n), [[0.26, -1.18], [0.54, -1.08], [0.26, -0.96]], 0.022);
            } else if (job === 1) {
              // Rolls a bandage
              drawCritter(q, ward, who, [[-0.14, -0.34], [0.14, -0.34]], { mien: 'smile', over: cap });
              q.at(0, -0.02, 0.64, (h) => roll(h, ward, ward.mark));
            } else if (job === 2) {
              // A guest with a plaster on the head
              const visitor = guest(n * 2 + 3, ground);
              drawCritter(q, ward, visitor, [[-0.12, -0.3], [0.12, -0.3]], { sits: true, mien: 'sad', over: (h) => h.at(0.08, -0.13, 0.3, (g) => plaster(g, ward, ward.on(visitor.fur, n), 0.5, 0.17), 0.5) });
            } else {
              // Spoon with syrup
              drawCritter(q, ward, who, [[-0.24, -0.4], [0.26, -0.66]], { mien: 'smile', over: cap, way: 1 });
              q.line(coal, 0.045, [0.2, -0.5], [0.4, -0.86]);
              q.ball(gold, 0.45, -0.95, 0.09, 0.12, 0.5, 0.024);
            }
          }, 0, s < 0);
        }

        if (scene === 0) {
          // An elephant with a splinter
          const grey = distinct(tone, [lerpColor(ink, pale, 0.56), lerpColor(ink, pale, 0.76)], 60);
          const top = distinct(grey, [at(n + 1), at(n + 2)], 70);
          shadow(p, 0.1, 0.02, 0.5);
          p.at(0.1, 0, 1.34, (q) => {
            q.ball(coal, 0, -0.09, 0.3, 0.1);
            drawCritter(q, ward, { kind: 'elephant', fur: grey, soft: light(look, grey, 0.35), top, trim: ward.on(top, n) }, [[-0.26, -0.36], [0.3, -0.52]], { sits: true, mien: 'sad' });
            q.limb(grey, [[-0.1, -0.12], [-0.36, -0.17]], [0.1, 0.105]);
            q.ball(light(look, grey, 0.35), -0.44, -0.17, 0.05, 0.1, 0, 0.02);
            q.line(kit.brown, 0.03, [-0.44, -0.18], [-0.54, -0.27]);
          });
          nurse(1, -0.94, 0.04, 0.74, [[-0.18, -0.4], [0.24, -0.42]], 1);
          p.line(coal, 0.03, [-0.76, -0.28], [-0.62, -0.36]);
          if (comes(2)) nurse(2, 0.92, 0.04, 0.7, [[-0.24, -0.62], [0.2, -0.4]], -1);
        } else if (scene === 1) {
          // Two in one bed of plaster
          const sheet = distinct(tone, [at(n + 2), at(n + 3), at(n + 1)], 85);
          for (const s of [-1, 1]) p.at(s * 0.36, -1.3, 0.96, (q) => {
            q.ball(gauze, 0, 0.02, 0.33, 0.24);
            critterHead(q, ward, s < 0 ? mouse(n, sheet) : guest(n + 5, sheet), s < 0 ? 'sleep' : 'smile', 0, s < 0 ? (h) => {
              h.blob(ward.on(ground, n), [[-0.2, -0.13], [0, -0.26], [0.2, -0.13], [0.36, -0.3], [0.1, -0.42]], 0.024);
              h.ball(pale, 0.36, -0.29, 0.05, undefined, 0, 0.02);
            } : undefined);
          });
          p.blob(sheet, [[-0.82, -1.12], [-0.36, -1.18], [0, -1.12], [0.36, -1.18], [0.82, -1.12], [0.9, -0.6], [0.5, -0.5], [0, -0.55], [-0.5, -0.5], [-0.9, -0.6]]);
          for (let k = 0; k < 7; k++) p.disc(ward.on(sheet, n + 1), -0.66 + k * 0.22, -0.84 + (k % 2) * 0.17, 0.05);
          p.curve(gauze, 0.1, [[-0.8, -1.08], [-0.36, -1.13], [0, -1.07], [0.36, -1.13], [0.8, -1.08]]);
          if (comes(2)) {
            nurse(1, -0.72, 0.05, 0.78, [[-0.2, -0.42], [0.24, -0.6]], 1);
            p.box(gold, -0.56, -0.58, 0.13, 0.13, 0.03, 0.02);
          }
          if (comes(3)) nurse(2, 0.66, 0.05, 0.74, [[-0.05, -0.66], [0.2, -0.4]], -1);
        } else if (scene === 2) {
          // Only a broken heart
          small(mouse(n, tone), 0.12, 0.03, 1.0, [[-0.2, -0.36], [0.16, -0.36]], { mien: 'sad', sits: true });
          p.at(0.12, -0.24, 0.72, (q) => {
            q.form(kit.red, heart);
            q.line(pale, 0.05, [0.02, -0.18], [-0.07, -0.06], [0.05, 0.04], [-0.02, 0.24]);
            q.at(0.04, 0.02, 0.42, (h) => plaster(h, ward, gold, 0.5, 0.17), 0.4);
          });
          nurse(1, -0.76, 0.05, 0.82, [[-0.2, -0.44], [0.26, -0.5]], 1);
          p.at(-0.5, -0.46, 1.1, (q) => cheese(q, ward));
          if (comes(2)) small(guest(n + 2, ground), 0.9, 0.04, 0.72, [[-0.22, -0.6], [0.18, -0.4]], { way: -1 });
        } else if (scene === 3) {
          // The cat is sure to have everything
          const ginger: Critter = { ...guest(0, tone), kind: 'cat' };
          for (const k of [3, 2, 1]) if (comes(k)) {
            const next = guest(n + k * 2 + 1, tone);
            small(next, -0.95 + (3 - k) * 0.46, 0.0, 0.66 + (k % 2) * 0.08, [[-0.12, -0.34], [0.12, -0.34]], {
              mien: k === 2 ? 'sleep' : 'sad', way: 1,
              over: (h) => k === 1 ? h.at(0, -0.17, 0.5, (g) => plaster(g, ward, ward.on(next.fur, n), 0.4, 0.13)) : h.stroke(gauze, 0.075, (c) => c.ellipse(0, -0.02, 0.24, 0.13, 0.35, Math.PI, TAU)),
            });
          }
          small(ginger, 0.6, 0.06, 1.16, [[-0.2, -0.36], [0.16, -0.92]], {
            mien: 'sad', way: 1,
            over: (h) => {
              // A bag of ice, a scarf, a thermometer
              h.blob(kit.blue, [[-0.2, -0.17], [-0.12, -0.32], [0, -0.38], [0.12, -0.32], [0.2, -0.17], [0, -0.13]], 0.024);
              h.box(pale, -0.05, -0.45, 0.1, 0.09, 0.02, 0.02);
              h.limb(kit.red, [[-0.17, 0.2], [0, 0.25], [0.17, 0.2]], [0.05, 0.06, 0.05]);
              h.limb(kit.red, [[-0.12, 0.23], [-0.16, 0.46]], [0.05, 0.05]);
              h.line(coal, 0.055, [0.1, 0.11], [0.34, 0.04]);
              h.line(pale, 0.032, [0.12, 0.105], [0.33, 0.045]);
              h.disc(kit.red, 0.34, 0.04, 0.028);
            },
          });
        } else if (scene === 4) {
          // The hedgehog has pricked the nurse
          small({ ...guest(3, tone), kind: 'hedgehog' }, 0.4, 0.04, 1.12, [[-0.2, -0.36], [0.24, -0.66]], { mien: 'open', way: -1 });
          nurse(1, -0.56, 0.05, 0.92, [[-0.24, -0.34], [0.22, -0.62]], 1);
          p.ball(gauze, -0.36, -0.55, 0.09, 0.12);
          p.line(ward.mark, 0.026, [-0.43, -0.54], [-0.29, -0.56]);
        } else if (scene === 5) {
          // Stretcher
          for (const s of [-1, 1]) nurse(s, s * 0.84, 0.05, 0.84, [[-0.14, -0.3], [0.14, -0.3]], s > 0 ? 1 : 0);
          p.line(coal, 0.06, [-0.98, -0.3], [0.98, -0.3]);
          const cloth = ward.on(tone, n + 1);
          p.box(cloth, -0.62, -0.34, 1.24, 0.11, 0.05);
          const ill = guest(n + 2, tone);
          p.at(-0.38, -0.52, 0.86, (q) => critterHead(q, ward, ill, 'sleep', 0), -0.5);
          p.blob(at(n + 3), [[-0.24, -0.35], [-0.16, -0.58], [0.16, -0.62], [0.44, -0.52], [0.58, -0.35]]);
          p.limb(gauze, [[0.4, -0.42], [0.56, -0.66]], [0.075, 0.085]);
        } else if (scene === 6) {
          // The leg in plaster, painted with hearts
          const fox = guest(4, tone);
          small(fox, 0.26, 0.04, 1.16, [[-0.3, -0.4], [0.3, -0.4]], { mien: 'smile' });
          p.limb(gauze, [[0.36, -0.26], [0.4, -0.02]], [0.12, 0.13]);
          p.at(0.38, -0.13, 0.26, (q) => q.form(kit.red, heart, 0));
          for (const s of [-1, 1]) {
            p.line(coal, 0.07, [0.26 + s * 0.36, 0.05], [0.26 + s * 0.34, -0.58]);
            p.line(gold, 0.04, [0.26 + s * 0.36, 0.05], [0.26 + s * 0.34, -0.58]);
            p.line(gold, 0.06, [0.26 + s * 0.34 - 0.07, -0.6], [0.26 + s * 0.34 + 0.07, -0.6]);
          }
          nurse(1, -0.7, 0.05, 0.84, [[-0.2, -0.42], [0.26, -0.4]], 1);
          p.line(coal, 0.035, [-0.52, -0.3], [-0.3, -0.24]);
          p.disc(kit.red, -0.29, -0.235, 0.04);
        } else if (scene === 7) {
          // Glasses for the mole, who looks at pictures of cheese
          const mole = guest(7, tone);
          p.box(gauze, 0.3, -0.92, 0.68, 0.86, 0.04);
          p.line(coal, 0.05, [0.64, -0.06], [0.64, 0.04]);
          p.at(0.64, -0.68, 1.3, (q) => cheese(q, ward));
          for (const [k, dx] of [-0.15, 0.15].entries()) p.at(0.64 + dx, -0.4, 0.66, (q) => k ? cheese(q, ward) : q.form(kit.red, (c) => {
            c.save();
            c.scale(0.4, 0.4);
            heart(c);
            c.restore();
          }, 0));
          for (const dx of [-0.2, -0.07, 0.07, 0.2]) p.disc(coal, 0.64 + dx, -0.19, 0.03);
          small(mole, -0.24, 0.05, 1.04, [[-0.2, -0.36], [0.28, -0.6]], {
            way: 1,
            over: (h) => {
              for (const s of [-1, 1]) {
                h.disc(pale, s * 0.1 + 0.045, -0.035, 0.085);
                h.stroke(gold, 0.032, (c) => c.arc(s * 0.1 + 0.045, -0.035, 0.085, 0, TAU));
                h.disc(ward.line, s * 0.1 + 0.055, -0.03, 0.036);
              }
            },
          });
          if (comes(2)) nurse(1, -0.92, 0.05, 0.76, [[-0.2, -0.4], [0.24, -0.6]], 1);
        } else if (scene === 8) {
          // A spoon for the bear
          small(guest(8, tone), 0.36, 0.04, 1.22, [[-0.26, -0.34], [0.26, -0.34]], { mien: 'open', way: -1 });
          p.line(coal, 0.075, [-0.98, -0.42], [-0.1, -0.76]);
          p.line(gold, 0.045, [-0.98, -0.42], [-0.1, -0.76]);
          p.ball(gold, -0.02, -0.79, 0.12, 0.08, -0.35);
          p.disc(kit.red, -0.02, -0.8, 0.075, 0.04, -0.35);
          for (const k of [0, 1]) nurse(k + 1, -0.86 + k * 0.42, 0.05, 0.78, [[-0.16, -0.62 - k * 0.12], [0.18, -0.72 - k * 0.14]], 1);
        } else {
          // New mice in nutshells
          const nut = single ? lerpColor(ink, pale, 0.44) : tint(28, 48, 46);
          for (const [k, dx] of [-0.46, 0.08, 0.62].entries()) {
            if (k && !comes(k + 1)) continue;
            p.at(dx, -0.2, 0.62, (q) => critterHead(q, ward, mouse(n + k, tone), k === 1 ? 'open' : 'sleep'));
            p.form(nut, (c) => {
              c.moveTo(dx - 0.26, -0.17);
              c.quadraticCurveTo(dx - 0.22, 0.06, dx, 0.06);
              c.quadraticCurveTo(dx + 0.22, 0.06, dx + 0.26, -0.17);
              c.quadraticCurveTo(dx, -0.1, dx - 0.26, -0.17);
              c.closePath();
            });
            p.arc(deep(look, nut, 0.4), 0.022, dx, -0.14, 0.14, 0.4, 2.7);
          }
          nurse(4, -0.98, 0.04, 0.88, [[-0.2, -0.42], [0.24, -0.36]], 1);
          nurse(5, 1.02, 0.04, 0.72, [[-0.24, -0.4], [0.2, -0.4]], -1);
        }
        if (own[12] < full * 0.7) p.at(-PLACE / 2 + 0.44 + (tall < full ? 0.0 : -0.1), 0.2, 0.6, (q) => roll(q, ward, wrap(n, 2) ? kit.red : kit.blue));
      }, 0, mirror);
    }
    ctx.restore();
  },
};
