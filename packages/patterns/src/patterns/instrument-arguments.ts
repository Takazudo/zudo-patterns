import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'balloonSize', label: 'Balloon Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'loudness', label: 'Loudness', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'orchestra', label: 'Orchestra', min: 0.7, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.75 }),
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

/** A pen in the middle of the picture, and half the size of the picture in its units */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

/** A mouse in profile, runs to the right on y = 0, about one unit long */
function mouse(pen: Pen, fur: string) {
  const { look } = pen;
  const pink = lerpColor(fur, look.single ? look.pale : near(look, 8, 0.6), 0.5);
  pen.curve(deep(look, fur, 0.2), 0.045, [[-0.4, -0.12], [-0.66, -0.06], [-0.78, -0.26], [-0.98, -0.2]]);
  for (const x of [-0.24, 0.16]) pen.limb(fur, [[x, -0.1], [x + 0.08, 0]], [0.05, 0.035]);
  pen.blob(fur, [[-0.44, -0.12], [-0.36, -0.38], [-0.04, -0.46], [0.26, -0.44], [0.56, -0.2], [0.3, -0.05], [-0.2, -0.03]]);
  pen.ball(fur, 0.12, -0.48, 0.17);
  pen.disc(pink, 0.12, -0.48, 0.1);
  pen.disc(distinct(fur, [look.ink, look.pale], 95), 0.34, -0.28, 0.035);
  pen.disc(look.ink, 0.56, -0.2, 0.04);
}

// ── Voices: the balloon and what sounds in it. The balloon is about two units wide and 1.3 high. ─────────

type Voice = 'shout' | 'waves' | 'ting' | 'beat' | 'whisper' | 'teeth' | 'wobble' | 'breath' | 'pluck' | 'grumble' | 'rattle' | 'clash';

function traceVoice(c: Ctx, voice: Voice, loud: number) {
  const ring = (count: number, outer: number, inner: number, wide = 1, high = 0.66, twist = 0) => {
    for (let i = 0; i < count * 2; i++) {
      const [x, y] = polar(i % 2 ? inner : outer * (1 - (i % 3) * 0.05), (i / count / 2) * TAU + twist);
      c.lineTo(x * wide, y * high);
    }
  };
  if (voice === 'shout') ring(13, 1.05 + loud * 0.22, 0.8);
  else if (voice === 'clash') ring(20, 1.02 + loud * 0.14, 0.86, 1, 0.7, 0.1);
  else if (voice === 'waves') traceSmooth(c, Array.from({ length: 28 }, (_, i): Dot => {
    const a = (i / 28) * TAU;
    const [x, y] = polar(1 + (i % 2 ? 0.06 : -0.05) * (0.6 + loud), a);
    return [x * 1.04, y * 0.64];
  }));
  else if (voice === 'ting') {
    c.moveTo(-0.62, 0.42);
    c.lineTo(0, -0.62);
    c.lineTo(0.62, 0.42);
  } else if (voice === 'beat') c.roundRect(-0.98, -0.52, 1.96, 1.04, 0.08);
  else if (voice === 'whisper') c.ellipse(0, 0, 0.82, 0.44, 0, 0, TAU);
  else if (voice === 'teeth') {
    c.moveTo(-1, -0.5);
    c.lineTo(1, -0.62);
    c.lineTo(0.94, 0.52);
    for (let i = 0; i < 8; i++) {
      c.lineTo(0.94 - (i + 0.5) * 0.237, 0.36);
      c.lineTo(0.94 - (i + 1) * 0.237, 0.52);
    }
  } else if (voice === 'wobble') traceSmooth(c, [[-0.98, -0.1], [-0.6, -0.56], [-0.1, -0.44], [0.4, -0.66], [0.98, -0.36], [0.86, 0.1], [1.02, 0.46], [0.36, 0.42], [-0.16, 0.62], [-0.72, 0.44]]);
  else if (voice === 'breath') {
    // A cloud
    for (const [x, y, r, from, to] of [[-0.62, 0.1, 0.38, 0.62, 1.5], [-0.24, -0.24, 0.42, 1.12, 1.76], [0.32, -0.22, 0.44, 1.24, 1.92], [0.7, 0.12, 0.36, 1.6, 2.44], [0.2, 0.26, 0.36, 0.14, 0.72], [-0.3, 0.28, 0.34, 0.28, 0.86]] as const) c.arc(x, y, r, from * Math.PI, to * Math.PI);
  } else if (voice === 'pluck') {
    c.moveTo(-0.7, -0.56);
    c.lineTo(0.7, -0.56);
    c.lineTo(1, 0);
    c.lineTo(0.7, 0.56);
    c.lineTo(-0.7, 0.56);
    c.lineTo(-1, 0);
  } else if (voice === 'grumble') traceSmooth(c, Array.from({ length: 11 }, (_, i): Dot => {
    const [x, y] = polar(1 + ((i * 7) % 4) * 0.045 - 0.08, (i / 11) * TAU);
    return [x, y * 0.62];
  }));
  else ring(9, 1.02, 0.94, 0.94, 0.62);
  c.closePath();
}

/** What it sounds like: curls, spikes, dots and waves, never notes */
function drawSound(pen: Pen, voice: Voice, a: string, b: string, loud: number, sides: number) {
  const many = (n: number) => Math.max(1, Math.round(n * (0.45 + loud * 0.55)));
  const thick = 0.07 + loud * 0.05;
  if (voice === 'shout') for (let i = 0; i < many(9); i++) pen.facet(i % 2 ? a : b, polar(0.13, (i / many(9)) * TAU - 0.2), polar(0.62, (i / many(9)) * TAU), polar(0.13, (i / many(9)) * TAU + 0.2));
  else if (voice === 'waves') for (let j = 0; j < many(4); j++) pen.curve(j % 2 ? b : a, thick * 1.25, Array.from({ length: 11 }, (_, i): Dot => [-0.72 + i * 0.144, (j - (many(4) - 1) / 2) * 0.24 + (i % 2 ? 0.075 : -0.075)]));
  else if (voice === 'ting') {
    pen.facet(a, [0, -0.28], [0.07, 0], [0.26, 0.08], [0.07, 0.15], [0, 0.34], [-0.07, 0.15], [-0.26, 0.08], [-0.07, 0]);
    for (const [x, y] of [[-0.28, 0.28], [0.3, 0.27]]) pen.disc(b, x, y, 0.04 + loud * 0.025);
  } else if (voice === 'beat') for (let i = 0; i < 5; i++) {
    pen.disc(i % 2 ? b : a, -0.7 + i * 0.35, 0, (i % 2 ? 0.07 : 0.13) + loud * 0.07);
  } else if (voice === 'whisper') for (let j = 0; j < 3; j++) for (let i = 0; i < 7 - (j % 2); i++) pen.disc((i + j) % 2 ? b : a, -0.5 + i * 0.165 + (j % 2) * 0.08, -0.19 + j * 0.18, 0.026 + loud * 0.02);
  else if (voice === 'teeth') {
    for (let i = 0; i < 9; i++) pen.flat(i % 2 ? b : a, -0.82 + i * 0.185, -0.4 + (i % 3) * 0.06, 0.12, (0.28 + ((i * 5) % 4) * 0.11) * (0.6 + loud * 0.5), 0.02);
  } else if (voice === 'wobble') for (let k = 0; k < many(7); k++) pen.arc(k % 2 ? b : a, thick * 0.9, -0.62 - k * 0.03 + k * 0.19, 0, 0.12 + k * 0.05, -1, 1);
  else if (voice === 'breath') for (let j = 0; j < many(3); j++) pen.curve(j % 2 ? b : a, thick * 0.9, [[-0.6, -0.16 + j * 0.2], [-0.1, -0.24 + j * 0.2], [0.34, -0.12 + j * 0.2], [0.58, -0.24 + j * 0.2], [0.46, -0.34 + j * 0.2]]);
  else if (voice === 'pluck') for (let i = 0; i < many(6); i++) {
    const x = -0.6 + i * 0.24;
    pen.curve(i % 2 ? b : a, 0.05, [[x, 0.38], [x + 0.07, 0.12], [x - 0.02, -0.12], [x + 0.05, -0.38]]);
    pen.disc(i % 2 ? a : b, x + 0.03, -0.12 + (i % 3) * 0.16, 0.05 + loud * 0.025);
  } else if (voice === 'grumble') for (let i = 0; i < many(8); i++) pen.at(-0.58 + (i % 4) * 0.39, i < 4 ? -0.18 : 0.2, 0.15 + loud * 0.05, (p) => p.poly(i % 2 ? b : a, Array.from({ length: 5 + (i % 3) }, (_, k): Dot => polar(1 - (k % 2) * 0.24, (k / (5 + (i % 3))) * TAU + i)), 0));
  else if (voice === 'rattle') for (let i = 0; i < many(16); i++) pen.line(i % 2 ? b : a, thick * 0.9, polar(0.2 + (i % 3) * 0.13, i * 2.4), polar(0.32 + (i % 3) * 0.13, i * 2.4 + 0.12));
  else for (let i = 0; i < many(3); i++) pen.arc(i % 2 ? b : a, thick * 1.1, 0, 0, 0.13 + i * 0.17, sides, sides + TAU * 0.86);
}

// ── Musicians. They stand on y = 0, are about one unit tall, and return where the mouth is. ─────────

type Temper = 'angry' | 'calm' | 'proud' | 'shy' | 'happy' | 'tired';

function drawFace(pen: Pen, x: number, y: number, size: number, base: string, temper: Temper, open: boolean) {
  const { look } = pen;
  const mark = distinct(base, [look.ink, look.pale], 110);
  const cheek = lerpColor(base, look.single ? mark : near(look, 5, 0.55), look.single ? 0.2 : 0.5);
  pen.at(x, y, size, (p) => {
    for (const s of [-1, 1]) {
      p.disc(cheek, s * 0.62, 0.2, 0.17, 0.12);
      if (temper === 'happy' || temper === 'tired') p.arc(mark, 0.1, s * 0.32, temper === 'happy' ? 0 : -0.12, 0.15, temper === 'happy' ? Math.PI : 0, temper === 'happy' ? TAU : Math.PI);
      else p.disc(mark, s * 0.32, -0.06, 0.1, 0.14);
      if (temper === 'angry') p.line(mark, 0.1, [s * 0.52, -0.42], [s * 0.18, -0.26]);
      if (temper === 'proud') p.curve(mark, 0.08, [[s * 0.18, -0.34], [s * 0.34, -0.44], [s * 0.5, -0.36]]);
      if (temper === 'shy') p.line(mark, 0.08, [s * 0.48, -0.26], [s * 0.2, -0.38]);
    }
    if (open) p.disc(mark, 0, 0.32, temper === 'angry' ? 0.26 : 0.15, temper === 'angry' ? 0.2 : 0.15);
    else p.arc(mark, 0.09, 0, temper === 'angry' ? 0.44 : 0.16, 0.2, temper === 'angry' ? Math.PI * 1.15 : 0.15 * Math.PI, temper === 'angry' ? Math.PI * 1.85 : 0.85 * Math.PI);
  });
}

interface Tones {
  brass: string;
  wood: string;
  red: string;
  blue: string;
  steel: string;
  black: string;
  pale: string;
  glove: string;
}

type Player = { voice: Voice; temper: Temper; draw: (pen: Pen, tones: Tones) => void; mouth: Dot; arms: readonly [Dot, Dot, Dot, Dot]; seat: boolean };

const strings = (pen: Pen, color: string, count: number, gap: number, y0: number, y1: number) => {
  for (let i = 0; i < count; i++) pen.line(color, 0.008, [(i - (count - 1) / 2) * gap, y0], [(i - (count - 1) / 2) * gap, y1]);
};

/** The body of a violin or a cello, with its middle at y = 0 and one unit high */
function fiddle(pen: Pen, color: string, dark: string, pale: string) {
  pen.box(dark, -0.055, -0.98, 0.11, 0.62, 0.02);
  pen.curve(dark, 0.07, [[0.02, -0.98], [0.1, -1.05], [0.04, -1.13], [-0.05, -1.08], [0, -1.02]]);
  for (const s of [-1, 1]) for (const y of [-0.94, -0.84]) pen.ball(dark, s * 0.1, y, 0.04, 0.025);
  pen.blob(color, [[0, -0.52], [0.22, -0.46], [0.27, -0.28], [0.16, -0.06], [0.25, 0.12], [0.36, 0.3], [0.22, 0.49], [0, 0.52], [-0.22, 0.49], [-0.36, 0.3], [-0.25, 0.12], [-0.16, -0.06], [-0.27, -0.28], [-0.22, -0.46]]);
  for (const s of [-1, 1]) pen.curve(dark, 0.026, [[s * 0.18, -0.02], [s * 0.15, 0.06], [s * 0.19, 0.16], [s * 0.16, 0.22]]);
  pen.poly(dark, [[-0.07, 0.24], [0.07, 0.24], [0.04, 0.46], [-0.04, 0.46]]);
  strings(pen, pale, 4, 0.024, -0.9, 0.26);
}

const PLAYERS: Record<string, Player> = {
  trumpet: {
    voice: 'shout', temper: 'angry', seat: true, mouth: [0.1, -0.86], arms: [[-0.12, -0.42], [-0.32, -0.52], [0.12, -0.42], [0.36, -0.64]],
    draw(pen, { brass }) {
      pen.stroke(deep(pen.look, brass, 0.7), 0.1, (c) => c.roundRect(-0.13, -0.5, 0.26, 0.34, 0.12));
      pen.stroke(brass, 0.062, (c) => c.roundRect(-0.13, -0.5, 0.26, 0.34, 0.12));
      for (const x of [-0.08, 0, 0.08]) {
        pen.box(light(pen.look, brass, 0.3), x - 0.03, -0.47, 0.06, 0.26, 0.01);
        pen.ball(pen.look.pale, x, -0.19, 0.028);
      }
      pen.form(brass, (c) => {
        c.moveTo(-0.035, -0.44);
        c.bezierCurveTo(-0.05, -0.62, -0.1, -0.66, -0.3, -0.74);
        c.lineTo(0.3, -0.74);
        c.bezierCurveTo(0.1, -0.66, 0.05, -0.62, 0.035, -0.44);
        c.closePath();
      });
      pen.ball(brass, 0, -0.78, 0.33, 0.22);
      pen.disc(light(pen.look, brass, 0.4), 0, -0.78, 0.27, 0.17);
      drawFace(pen, 0, -0.79, 0.19, light(pen.look, brass, 0.4), 'angry', true);
    },
  },
  cello: {
    voice: 'waves', temper: 'calm', seat: true, mouth: [0.06, -0.55], arms: [[-0.2, -0.46], [-0.4, -0.36], [0.2, -0.46], [0.42, -0.44]],
    draw(pen, { wood, pale }) {
      pen.at(0.02, -0.44, 0.66, (p) => fiddle(p, wood, deep(pen.look, wood, 0.6), pale), 0.03);
      pen.line(deep(pen.look, wood, 0.5), 0.022, [0.2, -0.14], [0.52, -0.62]);
      pen.line(pale, 0.014, [0.225, -0.13], [0.545, -0.61]);
      drawFace(pen, 0.02, -0.55, 0.14, wood, 'calm', true);
    },
  },
  triangle: {
    voice: 'ting', temper: 'happy', seat: true, mouth: [0, -0.38], arms: [[-0.18, -0.36], [-0.34, -0.46], [0.18, -0.36], [0.36, -0.52]],
    draw(pen, { steel }) {
      for (const [color, width] of [[deep(pen.look, steel, 0.7), 0.1], [steel, 0.066]] as const) pen.line(color, width, [-0.1, -0.16], [-0.27, -0.16], [0, -0.66], [0.27, -0.16], [0.06, -0.16]);
      pen.facet(withAlpha(steel, 0.3), [-0.24, -0.18], [0, -0.62], [0.24, -0.18]);
      pen.line(pen.look.pale, 0.016, [-0.2, -0.27], [-0.02, -0.6]);
      pen.line(steel, 0.03, [0.36, -0.5], [0.46, -0.76]);
      drawFace(pen, 0, -0.32, 0.13, pen.look.night ? pen.look.ink : pen.look.pale, 'happy', true);
    },
  },
  drum: {
    voice: 'beat', temper: 'happy', seat: false, mouth: [0.08, -0.4], arms: [[-0.33, -0.44], [-0.38, -0.72], [0.33, -0.44], [0.4, -0.78]],
    draw(pen, { red, pale, brass }) {
      pen.box(red, -0.35, -0.62, 0.7, 0.52, 0.05);
      for (let i = 0; i < 6; i++) pen.line(brass, 0.018, [-0.33 + i * 0.11, i % 2 ? -0.13 : -0.57], [-0.22 + i * 0.11, i % 2 ? -0.57 : -0.13]);
      pen.ball(pale, 0, -0.35, 0.21, 0.19);
      for (const y of [-0.13, -0.62]) pen.box(brass, -0.38, y - 0.03, 0.76, 0.07, 0.03);
      pen.ball(pale, 0, -0.655, 0.37, 0.085);
      for (const s of [-1, 1]) {
        pen.line(deep(pen.look, brass, 0.4), 0.028, [s * 0.4, -0.76], [s * 0.14, -0.88]);
        pen.ball(pale, s * 0.13, -0.88, 0.04);
      }
      drawFace(pen, 0, -0.36, 0.18, pale, 'happy', true);
    },
  },
  violins: {
    voice: 'whisper', temper: 'shy', seat: true, mouth: [0.02, -0.52], arms: [[-0.3, -0.42], [-0.44, -0.3], [0.3, -0.4], [0.46, -0.52]],
    draw(pen, { wood, red, pale }) {
      pen.at(-0.2, -0.4, 0.5, (p) => fiddle(p, wood, deep(pen.look, wood, 0.6), pale), 0.14);
      pen.at(0.2, -0.38, 0.5, (p) => fiddle(p, red, deep(pen.look, red, 0.6), pale), -0.16);
      drawFace(pen, -0.18, -0.48, 0.105, wood, 'shy', true);
      drawFace(pen, 0.18, -0.46, 0.105, red, 'happy', false);
    },
  },
  piano: {
    voice: 'teeth', temper: 'angry', seat: false, mouth: [0.05, -0.46], arms: [[-0.42, -0.46], [-0.52, -0.3], [0.42, -0.46], [0.52, -0.66]],
    draw(pen, { black, pale }) {
      const body = pen.look.night ? lerpColor(black, pale, 0.22) : black;
      for (const s of [-1, 1]) pen.poly(body, [[s * 0.36, -0.2], [s * 0.42, -0.2], [s * 0.39, 0], [s * 0.35, 0]]);
      pen.box(body, -0.44, -0.84, 0.88, 0.46, [0.1, 0.1, 0, 0]);
      pen.box(light(pen.look, body, 0.16), -0.36, -0.79, 0.72, 0.28, 0.05);
      pen.box(body, -0.48, -0.44, 0.96, 0.28, 0.03);
      // Its teeth are the keys
      pen.box(pale, -0.4, -0.41, 0.8, 0.19, 0.02);
      for (let i = 1; i < 10; i++) pen.line(body, 0.01, [-0.4 + i * 0.08, -0.41], [-0.4 + i * 0.08, -0.22]);
      for (const i of [1, 2, 4, 5, 6, 8, 9]) pen.flat(body, -0.425 + i * 0.08, -0.41, 0.05, 0.11);
      const mark = pale;
      for (const s of [-1, 1]) {
        pen.disc(mark, s * 0.13, -0.63, 0.035, 0.045);
        pen.line(mark, 0.03, [s * 0.23, -0.75], [s * 0.08, -0.7]);
      }
    },
  },
  tuba: {
    voice: 'grumble', temper: 'tired', seat: true, mouth: [-0.08, -0.78], arms: [[-0.2, -0.34], [-0.4, -0.24], [0.2, -0.34], [0.38, -0.42]],
    draw(pen, { brass }) {
      const line = deep(pen.look, brass, 0.7);
      for (const [color, width] of [[line, 0.15], [brass, 0.112]] as const) pen.stroke(color, width, (c) => {
        c.moveTo(0.18, -0.52);
        c.lineTo(0.18, -0.24);
        c.arc(0, -0.24, 0.18, 0, Math.PI);
        c.lineTo(-0.18, -0.5);
      });
      for (const [color, width] of [[line, 0.085], [light(pen.look, brass, 0.3), 0.05]] as const) pen.arc(color, width, 0.02, -0.28, 0.08, 0, TAU);
      pen.form(brass, (c) => {
        c.moveTo(-0.24, -0.46);
        c.quadraticCurveTo(-0.24, -0.64, -0.4, -0.72);
        c.lineTo(0.2, -0.72);
        c.quadraticCurveTo(-0.08, -0.64, -0.12, -0.46);
        c.closePath();
      });
      pen.ball(brass, -0.1, -0.74, 0.32, 0.17);
      pen.disc(light(pen.look, brass, 0.4), -0.1, -0.74, 0.27, 0.13);
      drawFace(pen, -0.1, -0.74, 0.15, light(pen.look, brass, 0.4), 'tired', true);
    },
  },
  accordion: {
    voice: 'wobble', temper: 'proud', seat: true, mouth: [0, -0.4], arms: [[-0.36, -0.4], [-0.5, -0.54], [0.36, -0.4], [0.5, -0.54]],
    draw(pen, { red, pale, black }) {
      for (let i = 0; i < 9; i++) pen.poly(i % 2 ? pale : light(pen.look, red, 0.35), [[-0.23 + i * 0.052, -0.6 - Math.sin((i / 8) * Math.PI) * 0.06], [-0.18 + i * 0.052, -0.6 - Math.sin(((i + 1) / 9) * Math.PI) * 0.06], [-0.18 + i * 0.052, -0.17], [-0.23 + i * 0.052, -0.17]]);
      for (const s of [-1, 1]) pen.box(red, s > 0 ? 0.22 : -0.42, -0.66, 0.2, 0.54, 0.05);
      for (let i = 0; i < 6; i++) {
        pen.disc(pale, -0.35 + (i % 2) * 0.07, -0.58 + Math.floor(i / 2) * 0.17, 0.02);
        pen.flat(i % 2 ? black : pale, 0.29, -0.6 + i * 0.07, 0.11, 0.055);
      }
      pen.ball(pale, 0, -0.42, 0.18, 0.17);
      drawFace(pen, 0, -0.42, 0.16, pale, 'proud', true);
    },
  },
  flute: {
    voice: 'breath', temper: 'happy', seat: true, mouth: [0.02, -0.7], arms: [[-0.05, -0.44], [-0.24, -0.5], [0.05, -0.44], [0.24, -0.36]],
    draw(pen, { steel, blue }) {
      pen.box(blue, -0.09, -0.86, 0.18, 0.76, 0.07);
      for (const y of [-0.16, -0.54, -0.82]) pen.box(steel, -0.105, y, 0.21, 0.05, 0.02);
      for (let i = 0; i < 4; i++) pen.ball(steel, 0, -0.45 + i * 0.075, 0.034);
      drawFace(pen, 0, -0.67, 0.1, blue, 'happy', true);
    },
  },
  harp: {
    voice: 'pluck', temper: 'proud', seat: false, mouth: [-0.18, -0.6], arms: [[-0.2, -0.4], [-0.42, -0.34], [0.16, -0.4], [0.32, -0.5]],
    draw(pen, { brass, pale, red }) {
      for (let i = 0; i < 8; i++) pen.line(i % 3 ? pale : red, 0.012, [-0.18 + i * 0.056, -0.74 + Math.sin(i * 0.5) * 0.03], [-0.18 + i * 0.056, -0.14 - i * 0.055]);
      pen.limb(brass, [[-0.24, -0.06], [0.06, -0.24], [0.3, -0.62]], [0.075, 0.065, 0.045]);
      pen.limb(brass, [[-0.26, -0.88], [-0.08, -0.7], [0.1, -0.82], [0.31, -0.64]], [0.04, 0.045, 0.045, 0.045]);
      pen.box(brass, -0.32, -0.88, 0.13, 0.82, 0.05);
      pen.curve(deep(pen.look, brass, 0.5), 0.03, [[-0.25, -0.9], [-0.34, -0.98], [-0.26, -1.02], [-0.21, -0.96]]);
      pen.box(brass, -0.36, -0.08, 0.4, 0.08, 0.03);
      pen.ball(brass, -0.25, -0.62, 0.14, 0.15);
      drawFace(pen, -0.25, -0.62, 0.13, brass, 'proud', true);
    },
  },
  maracas: {
    voice: 'rattle', temper: 'happy', seat: true, mouth: [0.02, -0.56], arms: [[-0.17, -0.22], [-0.34, -0.3], [0.17, -0.22], [0.34, -0.3]],
    draw(pen, { red, blue, wood, pale }) {
      for (const [x, color, turn] of [[-0.17, red, -0.24], [0.17, blue, 0.24]] as const) pen.at(x, -0.16, 1, (p) => {
        p.box(wood, -0.03, -0.24, 0.06, 0.3, 0.02);
        p.ball(color, 0, -0.42, 0.17, 0.21);
        p.clip((c) => c.ellipse(0, -0.42, 0.17, 0.21, 0, 0, TAU), () => {
          p.line(pale, 0.03, ...[0, 1, 2, 3, 4, 5, 6].map((i): Dot => [-0.18 + i * 0.06, -0.57 + (i % 2) * 0.05]));
          p.flat(pale, -0.2, -0.29, 0.4, 0.03);
        });
        drawFace(p, 0, -0.41, 0.12, color, x < 0 ? 'happy' : 'angry', true);
      }, turn);
    },
  },
  cymbals: {
    voice: 'clash', temper: 'angry', seat: false, mouth: [0, -0.62], arms: [[-0.06, -0.3], [-0.3, -0.36], [0.06, -0.3], [0.3, -0.36]],
    draw(pen, { brass, steel }) {
      pen.line(deep(pen.look, steel, 0.4), 0.035, [0, -0.5], [0, -0.04]);
      for (const s of [-1, 1]) pen.line(deep(pen.look, steel, 0.4), 0.03, [0, -0.14], [s * 0.2, 0]);
      pen.ball(deep(pen.look, brass, 0.25), 0.01, -0.44, 0.4, 0.09, 0.06);
      pen.ball(brass, 0, -0.58, 0.38, 0.23, -0.08);
      for (const r of [0.82, 0.62]) pen.stroke(deep(pen.look, brass, 0.3), 0.012, (c) => c.ellipse(0, -0.58, 0.38 * r, 0.23 * r, -0.08, 0, TAU));
      drawFace(pen, 0, -0.59, 0.17, brass, 'angry', true);
    },
  },
};
const ORDER = ['trumpet', 'cello', 'triangle', 'piano', 'violins', 'drum', 'tuba', 'harp', 'maracas', 'accordion', 'cymbals', 'flute'] as const;

function chair(pen: Pen, color: string, wood: string) {
  for (const x of [-0.2, 0.2]) pen.line(wood, 0.028, [x, -0.16], [x * 1.12, 0.02]);
  pen.box(color, -0.24, -0.2, 0.48, 0.09, 0.03);
  for (const x of [-0.21, 0.21]) pen.line(wood, 0.028, [x, -0.18], [x, -0.62]);
  pen.box(color, -0.24, -0.66, 0.48, 0.16, 0.05);
}

// scheme-mode: semantic — bg for the hall, foregrounds for balloons, sounds and instruments
export const instrumentArguments: PatternGenerator = {
  name: 'instrument-arguments',
  displayName: 'Instrument Arguments',
  description:
    'An orchestra quarrels in speech balloons without a single letter: the trumpet shouts in spikes, the cello answers in long waves, the triangle has one small word, violins whisper and a piano shows its teeth.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const balloonSize = getParam(options, paramDefs, 'balloonSize');
    const loudness = getParam(options, paramDefs, 'loudness');
    const orchestra = getParam(options, paramDefs, 'orchestra');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.5, 80);
    const [slideX, slideY, first, firstHue, firstBalloon] = rolls(forkRand(rand), 5);
    const seatAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.012);

    const tones: Tones = single
      ? { brass: lerpColor(ink, pale, 0.74), wood: lerpColor(ink, pale, 0.52), red: lerpColor(ink, pale, 0.4), blue: lerpColor(ink, pale, 0.62), steel: lerpColor(ink, pale, 0.82), black: ink, pale, glove: pale }
      : { brass: near(look, 44, 0.72), wood: near(look, 22, 0.5), red: near(look, 0, 0.46), blue: near(look, 210, 0.5), steel: lerpColor(lerpColor(ink, pale, 0.74), brights[0], 0.08), black: ink, pale, glove: pale };
    const hues = single ? [brights[0], brights[2]] : brights;

    const [across, down] = [0.97, 1.3];
    const [offX, offY] = [(slideX - 0.5) * across, 0.52 + (slideY - 0.5) * 0.3];
    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const top = ground - down + 0.09;
      const hue = hues[wrap(row + Math.floor(firstHue * 7), hues.length)];
      const wall = night ? toned(look, lerpColor(bg, hue, 0.5), 0.15) : lerpColor(bg, hue, single ? 0.12 : 0.24);
      const floor = night ? toned(look, lerpColor(bg, hue, 0.6), 0.3) : lerpColor(bg, hue, single ? 0.4 : 0.6);
      pen.flat(wall, -halfX - 0.1, top, halfX * 2 + 0.2, down);
      // Arches of the hall
      for (let i = Math.floor((-halfX - shift) / 0.46) - 1; i * 0.46 + shift < halfX; i++) pen.box(lerpColor(wall, hue, night ? 0.12 : 0.16), shift + i * 0.46 + 0.04, top + 0.1, 0.38, down, [0.19, 0.19, 0, 0], 0);
      pen.flat(floor, -halfX - 0.1, ground - 0.1, halfX * 2 + 0.2, 0.2);
      pen.flat(lerpColor(floor, ink, 0.5), -halfX - 0.1, ground - 0.106, halfX * 2 + 0.2, 0.013);
      pen.flat(lerpColor(floor, ink, 0.5), -halfX - 0.1, ground + 0.076, halfX * 2 + 0.2, 0.016);

      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      for (let col = from; col <= to; col++) {
        const own = seatAt(row, col);
        const [there, mirror, tilt, dx, sides] = rolls(own, 5);
        const name = ORDER[wrap(col * 5 + row * 4 + Math.floor(first * ORDER.length), ORDER.length)];
        const { voice, temper, draw, mouth, arms, seat } = PLAYERS[name];
        const x = shift + col * across;
        const chairColor = toned(look, hues[wrap(col + row * 2 + 1, hues.length)], 0.36);
        const wood = lerpColor(ink, pale, night ? 0.36 : 0.16);
        pen.disc(withAlpha(ink, 0.24), x, ground + 0.01, 0.34, 0.035);
        if (there > orchestra) {
          // An empty chair, and a mouse that has something to say as well
          pen.at(x, ground, 0.86, (p) => {
            chair(p, chairColor, wood);
            p.at(-0.02, -0.2, 0.3, (q) => mouse(q, lerpColor(ink, pale, 0.66)));
          });
          pen.form(pale, (c) => c.ellipse(x + 0.16, ground - 0.5, 0.13, 0.085, 0, 0, TAU));
          for (const k of [-1, 0, 1]) pen.disc(ink, x + 0.16 + k * 0.06, ground - 0.5, 0.014);
          continue;
        }
        const s = mirror < 0.5 ? -1 : 1;
        const lift = seat ? 0.1 : 0;
        const size = seat ? 0.78 : 0.82;
        // The balloon first, so that the speaker stands in front of its tail
        const [bx, by] = [x - s * 0.07 + (dx - 0.5) * 0.06, ground - 0.97 - (seat ? 0.03 : 0)];
        const wide = 0.35 * balloonSize * (voice === 'ting' || voice === 'whisper' ? 0.92 : 1) * (voice === 'shout' || voice === 'clash' ? 0.92 + loudness * 0.1 : 1);
        const pool = [toned(look, hues[wrap(col * 2 + row + Math.floor(firstBalloon * 7), hues.length)], night ? 0.8 : 0.84), pale, toned(look, hues[wrap(col * 2 + row + 2, hues.length)], 0.76)];
        const paper = distinct(wall, single ? (night ? [pale, lerpColor(ink, pale, 0.76)] : [pale, lerpColor(ink, pale, 0.3)]) : [pool[wrap(col + row, 3)], ...pool, pale, ink], 48);
        const [mx, my] = [x + mouth[0] * s * size, ground - lift + mouth[1] * size];
        const line = lerpColor(ink, hue, 0.06);
        const rim = Math.max(0.016, 1.4 / unit);
        const lean = (tilt - 0.5) * 0.16;
        // Outline of balloon and tail, then both without a line between them
        const tail = (c: Ctx) => {
          const tip = [mx - s * 0.02, my - 0.03];
          c.moveTo(bx + s * wide * 0.02, by + wide * 0.2);
          c.quadraticCurveTo(bx + s * wide * 0.2, (by + tip[1]) / 2 + 0.03, tip[0], tip[1]);
          c.quadraticCurveTo(bx + s * wide * 0.6, (by + tip[1]) / 2 + 0.03, bx + s * wide * 0.46, by + wide * 0.2);
          c.closePath();
        };
        pen.at(bx + 0.018, by + 0.022, wide, (p) => p.form(withAlpha(ink, 0.16), (c) => traceVoice(c, voice, loudness), 0), lean);
        pen.stroke(line, rim * 2, tail);
        pen.at(bx, by, wide, (p) => p.stroke(line, (rim * 2) / wide, (c) => traceVoice(c, voice, loudness)), lean);
        pen.form(paper, tail, 0);
        pen.at(bx, by, wide, (p) => {
          p.form(paper, (c) => traceVoice(c, voice, loudness), 0);
          const a = distinct(paper, [toned(look, hues[wrap(col + row * 3, hues.length)], 0.36), ink, pale], 120);
          const b = distinct(paper, [...hues.slice(wrap(col, hues.length)), ...hues, ink].map((color) => toned(look, color, night ? 0.44 : 0.5)).filter((color) => color !== a).concat(ink, pale), 100);
          p.at(0, 0, voice === 'ting' ? 0.9 : 1, (q) => drawSound(q, voice, a, b, loudness, sides * TAU));
        }, lean);
        if (seat) pen.at(x, ground, 0.86, (p) => chair(p, chairColor, wood));
        pen.at(x, ground - lift, size, (p) => {
          // Thin legs, and shoes that stand or dangle
          if (!(name === 'cymbals' || name === 'harp' || name === 'piano')) for (const k of [-1, 1]) {
            const foot = seat ? 0.13 : 0;
            p.line(tones.black === p.look.ink && night ? lerpColor(ink, pale, 0.5) : ink, 0.028, [k * 0.08, -0.12], [k * 0.1, foot]);
            p.ball(chairColor, k * 0.12, foot, 0.06, 0.036);
          }
          draw(p, tones);
          const [a, b, c, d] = arms;
          for (const [root, hand, side] of [[a, b, -1], [c, d, 1]] as const) {
            const joint = elbow(root, hand, 0.13, 0.13, side);
            p.limb(night ? lerpColor(ink, pale, 0.5) : ink, [root, joint, hand], [0.018, 0.016, 0.016], 0);
            p.ball(tones.glove, hand[0], hand[1], 0.046);
            for (const f of [-0.6, 0.1, 0.8]) p.limb(tones.glove, [hand, polar(0.075, Math.atan2(hand[1] - joint[1], hand[0] - joint[0]) + f, hand[0], hand[1])], [0.017, 0.015], 0.008);
          }
        }, 0, s < 0);
      }
    }
    ctx.restore();
  },
};
