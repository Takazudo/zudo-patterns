import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bearSize', label: 'Bear Size', min: 0.85, max: 1.12, step: 0.03, defaultValue: 1 },
  { type: 'slider', key: 'washing', label: 'Washing', min: 0.2, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'iceBlocks', label: 'Ice Blocks', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.8 }),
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
  /** Darker tones that were mixed already: every rim needs one */
  mixed: Map<string, string>;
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
    mixed: new Map(),
  };
}

function deep({ ink, mixed }: Look, color: string, by = 0.3): string {
  const key = `${color}${by}`;
  const known = mixed.get(key);
  if (known) return known;
  const tone = lerpColor(color, ink, by);
  mixed.set(key, tone);
  return tone;
}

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
  /** A form with a darker crescent on the side away from the light */
  solid(color: string, trace: (ctx: Ctx) => void, dx: number, dy: number, dark = deep(this.look, color, 0.2), rim = this.rim) {
    const { ctx } = this;
    this.form(color, trace, rim);
    if (this.pixel * Math.max(Math.abs(dx), Math.abs(dy)) < 1) return;
    this.clip(trace, () => {
      ctx.beginPath();
      ctx.rect(-50, -50, 100, 100);
      ctx.translate(-dx, -dy);
      trace(ctx);
      ctx.fillStyle = dark;
      ctx.fill('evenodd');
    });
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

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

// ── Animals. A head has a radius of one. ─────────

type Kind = 'cat' | 'dog' | 'bear' | 'mouse' | 'rabbit' | 'fox' | 'frog' | 'duck' | 'beaver' | 'otter' | 'lion' | 'pig' | 'sheep' | 'owl' | 'crocodile' | 'hedgehog' | 'mole' | 'goat' | 'elephant' | 'tiger' | 'monkey' | 'horse' | 'zebra' | 'cow' | 'walrus' | 'penguin';

interface Beast {
  kind: Kind;
  fur: string;
  /** Mane, spikes, stripes, wool */
  mark: string;
  /** Muzzle and belly */
  belly: string;
  /** Bill, inner ears, nose of a mole */
  warm: string;
}

/** From the front; `gaze` moves the features to the left (-1) or right (1) */
function drawBeast(pen: Pen, { kind, fur, mark, belly, warm }: Beast, mood: Mood = 'smile', gaze = 0) {
  const { look } = pen;
  const g = gaze * 0.2;
  const dark = distinct(fur, [look.ink, look.pale], 125);
  const inner = lerpColor(warm, fur, 0.25);
  const both = (draw: (side: number) => void) => [-1, 1].forEach(draw);
  const nose = distinct(belly, [look.ink, look.pale], 90);
  // Behind the head
  if (kind === 'cat' || kind === 'fox') both((s) => {
    pen.poly(fur, [[s * 0.2, -0.8], [s * 0.86, -1.5], [s * 0.98, -0.3]]);
    pen.poly(kind === 'fox' ? mark : inner, [[s * 0.45, -0.85], [s * 0.78, -1.2], [s * 0.86, -0.55]], 0);
  });
  else if (kind === 'bear' || kind === 'beaver' || kind === 'otter' || kind === 'lion') both((s) => {
    const [r, y] = kind === 'bear' ? [0.38, -0.76] : kind === 'lion' ? [0.32, -0.98] : [0.24, -0.78];
    if (kind !== 'lion') {
      pen.ball(fur, s * 0.74, y, r);
      pen.disc(inner, s * 0.74, y, r * 0.55);
    }
  });
  else if (kind === 'mouse') both((s) => {
    pen.ball(fur, s * 0.92, -0.78, 0.6);
    pen.disc(inner, s * 0.92, -0.76, 0.4);
  });
  else if (kind === 'rabbit') both((s) => {
    pen.limb(fur, [[s * 0.36, -0.7], [s * 0.42, -1.3], [s * (0.5 + (s > 0 ? 0.24 : 0)), -1.95]], [0.2, 0.27, 0.12]);
    pen.limb(inner, [[s * 0.38, -0.9], [s * 0.43, -1.3], [s * (0.48 + (s > 0 ? 0.2 : 0)), -1.8]], [0.07, 0.13, 0.05], 0);
  });
  else if (kind === 'pig') both((s) => pen.poly(fur, [[s * 0.3, -0.85], [s * 0.95, -1.25], [s * 0.96, -0.4]]));
  else if (kind === 'goat') both((s) => {
    pen.limb(mark, [[s * 0.3, -0.8], [s * 0.46, -1.35], [s * 0.86, -1.6]], [0.17, 0.12, 0.04]);
    pen.limb(fur, [[s * 0.75, -0.35], [s * 1.35, -0.2]], [0.2, 0.1]);
  });
  if (kind === 'elephant') both((s) => {
    pen.blob(fur, [[s * 0.6, -0.8], [s * 1.5, -1.05], [s * 2.05, -0.35], [s * 1.7, 0.6], [s * 1.1, 0.85], [s * 0.7, 0.3]]);
    pen.blob(inner, [[s * 0.8, -0.55], [s * 1.42, -0.75], [s * 1.75, -0.25], [s * 1.5, 0.35], [s * 1.1, 0.5]], 0);
  });
  else if (kind === 'tiger' || kind === 'monkey') both((s) => {
    const [x, y, r] = kind === 'tiger' ? [0.72, -0.78, 0.36] : [1.02, -0.05, 0.36];
    pen.ball(fur, s * x, y, r);
    pen.disc(kind === 'tiger' ? inner : belly, s * x, y, r * 0.58);
  });
  else if (kind === 'horse' || kind === 'zebra') both((s) => pen.at(s * 0.42, -0.7, 1, (p) => {
    p.form(fur, leafPath(0.95, 0.42));
    p.form(inner, leafPath(0.7, 0.22), 0);
  }, -Math.PI / 2 + s * 0.28));
  else if (kind === 'cow') both((s) => {
    pen.limb(lerpColor(look.pale, fur, 0.15), [[s * 0.45, -0.75], [s * 0.95, -1.0], [s * 0.95, -1.5]], [0.17, 0.14, 0.04]);
    pen.blob(fur, [[s * 0.7, -0.45], [s * 1.2, -0.62], [s * 1.55, -0.3], [s * 1.15, -0.08]]);
  });
  if (kind === 'lion') {
    pen.form(mark, (c) => {
      for (let i = 0; i <= 13; i++) {
        const a = (i / 13) * TAU;
        if (i) c.quadraticCurveTo(...polar(1.75, a - Math.PI / 13), ...polar(1.36, a));
        else c.moveTo(...polar(1.36, a));
      }
    });
    both((s) => pen.ball(fur, s * 0.8, -0.78, 0.28));
  }
  if (kind === 'hedgehog') pen.form(mark, (c) => {
    for (let i = 0; i <= 38; i++) c.lineTo(...polar(i % 2 ? 1.2 : 1.5, Math.PI * 0.8 + (i / 38) * Math.PI * 1.4, 0, 0));
    c.closePath();
  });
  if (kind === 'sheep') both((s) => pen.limb(fur, [[s * 0.75, -0.25], [s * 1.35, -0.05]], [0.18, 0.12]));
  if (kind === 'owl') both((s) => pen.poly(fur, [[s * 0.1, -0.85], [s * 0.85, -1.4], [s * 0.95, -0.4]]));

  // The head itself
  if (kind === 'crocodile') pen.ball(fur, 0, -0.1, 0.92, 0.85);
  else if (kind === 'frog') {
    pen.ball(fur, 0, 0.12, 1.12, 0.8);
    both((s) => pen.ball(fur, s * 0.56, -0.58, 0.38));
  } else if (kind === 'otter' || kind === 'beaver') pen.ball(fur, 0, 0, 1.02, 0.92);
  else if (kind === 'hedgehog') pen.ball(fur, g * 0.6, 0.12, 0.86, 0.84);
  else if (kind === 'goat' || kind === 'sheep') pen.ball(fur, 0, 0.05, 0.74, 0.98);
  else if (kind === 'horse' || kind === 'zebra' || kind === 'cow') {
    const wide = kind === 'cow' ? 0.86 : 0.74;
    const skull = (c: Ctx) => traceSmooth(c, [[0, -0.98], [wide * 0.86, -0.7], [wide, -0.1], [0.58, 0.62], [0.5, 1.0], [0, 1.16], [-0.5, 1.0], [-0.58, 0.62], [-wide, -0.1], [-wide * 0.86, -0.7]]);
    pen.form(fur, skull);
    pen.clip(skull, () => {
      if (kind === 'zebra') both((s) => {
        for (const [k, y] of [-0.75, -0.42, 0.2, 0.46].entries()) pen.limb(mark, [[s * 1, y - 0.1], [s * (k > 1 ? 0.3 : 0.22), y + 0.12]], [0.1, 0.02], 0);
      });
      if (kind === 'cow') pen.blob(mark, [[0.1, -1], [0.9, -0.9], [0.95, 0.1], [0.4, 0.3], [0.1, -0.2]], 0);
      if (kind === 'horse') pen.limb(belly, [[g * 0.5, -0.5], [g, 0.6]], [0.1, 0.14], 0);
    });
    if (kind !== 'cow') pen.blob(mark, [[-0.3, -0.95], [0, -1.3], [0.3, -0.98], [0.16, -0.5], [0, -0.3], [-0.18, -0.52]]);
  }
  else pen.ball(fur, 0, 0, 0.98, 0.95);

  if (kind === 'dog') {
    pen.disc(mark, g + 0.36, -0.14, 0.32, 0.38);
    both((s) => pen.limb(mark, [[s * 0.66, -0.72], [s * 1.08, -0.35], [s * 1.02, 0.4]], [0.2, 0.3, 0.2]));
  }
  if (kind === 'tiger') {
    for (const x of [-0.26, 0, 0.26]) pen.limb(mark, [[x + g * 0.5, -0.92], [x * 0.7 + g * 0.5, -0.5]], [0.08, 0.02], 0);
    both((s) => {
      for (const y of [-0.02, 0.3]) pen.limb(mark, [[s * 0.94, y], [s * 0.62, y + 0.06]], [0.08, 0.02], 0);
    });
  }
  if (kind === 'monkey') {
    both((s) => pen.disc(belly, s * 0.32 + g, -0.14, 0.4, 0.42));
    pen.disc(belly, g, 0.36, 0.66, 0.46);
  }
  if (kind === 'penguin') {
    both((s) => pen.disc(belly, s * 0.34 + g, -0.06, 0.42, 0.46));
    pen.disc(belly, g, 0.42, 0.5, 0.42);
  }
  if (kind === 'cat') for (const x of [-0.24, 0, 0.24]) pen.line(mark, 0.12, [x + g * 0.5, -0.86], [x * 0.8 + g * 0.5, -0.58]);
  if (kind === 'fox') both((s) => pen.blob(belly, [[s * 0.92, 0.12], [s * 0.4 + g, 0.3], [g * 0.5, 0.86], [s * 0.62, 0.72]], 0));
  if (kind === 'sheep') for (const [x, y, r] of [[-0.5, -0.78, 0.36], [0.5, -0.78, 0.36], [0, -1, 0.42], [0, -0.7, 0.4]]) pen.ball(mark, x, y, r, r, 0, r > 0.41 ? undefined : 0);
  if (kind === 'owl') both((s) => pen.ball(belly, s * 0.42 + g, -0.05, 0.44, 0.46, 0, 0.05));

  // Muzzle, nose, mouth
  const my = 0.42;
  if (kind === 'dog' || kind === 'bear' || kind === 'lion' || kind === 'otter' || kind === 'beaver' || kind === 'tiger') {
    pen.disc(belly, g, my, kind === 'otter' ? 0.62 : 0.5, kind === 'otter' ? 0.36 : 0.4);
    pen.disc(nose, g, my - 0.17, kind === 'dog' ? 0.21 : 0.17, 0.12);
  } else if (kind === 'cat' || kind === 'fox' || kind === 'rabbit' || kind === 'mouse') pen.disc(kind === 'cat' || kind === 'rabbit' ? warm : nose, g, my - 0.2, kind === 'mouse' ? 0.15 : 0.12, 0.09);
  else if (kind === 'pig') {
    pen.ball(deep(look, fur, 0.12), g, 0.26, 0.38, 0.28, 0, 0.06);
    both((s) => pen.disc(dark, g + s * 0.14, 0.26, 0.055, 0.09));
  } else if (kind === 'duck') {
    pen.ball(warm, g * 1.6, 0.36, 0.62, 0.26, 0, 0.07);
    pen.line(deep(look, warm, 0.6), 0.05, [g * 1.6 - 0.5, 0.38], [g * 1.6, 0.46], [g * 1.6 + 0.5, 0.38]);
    pen.limb(fur, [[0, -0.85], [0.12, -1.16], [0.34, -1.2]], [0.13, 0.1, 0.04]);
  } else if (kind === 'elephant') {
    both((s) => pen.limb(look.pale, [[g + s * 0.36, 0.5], [g + s * 0.56, 0.98]], [0.11, 0.05]));
    pen.limb(fur, [[g, 0.12], [g * 1.4, 0.8], [g * 1.6 + 0.08, 1.4], [g * 1.6 + 0.46, 1.62]], [0.34, 0.27, 0.2, 0.15]);
    for (const y of [0.55, 0.82, 1.09]) pen.line(deep(look, fur, 0.3), 0.055, [g * 1.35 - 0.15, y], [g * 1.35 + 0.17, y + 0.02]);
  } else if (kind === 'horse' || kind === 'zebra' || kind === 'cow') {
    pen.disc(kind === 'cow' ? lerpColor(warm, look.pale, 0.35) : kind === 'zebra' ? mark : deep(look, fur, 0.3), g * 0.5, 0.78, 0.54, 0.36);
    both((s) => pen.disc(kind === 'zebra' ? look.pale : dark, g * 0.5 + s * 0.22, 0.7, 0.07, 0.09));
  } else if (kind === 'walrus') {
    both((s) => pen.limb(look.pale, [[g + s * 0.3, 0.55], [g + s * 0.34, 1.5]], [0.13, 0.05]));
    both((s) => {
      pen.ball(belly, g + s * 0.3, 0.42, 0.4, 0.33);
      for (const [x, y] of [[0.2, 0.36], [0.42, 0.34], [0.32, 0.5]]) pen.disc(nose, g + s * x, y, 0.04);
    });
    pen.disc(nose, g, 0.2, 0.17, 0.12);
  } else if (kind === 'monkey') {
    both((s) => pen.disc(dark, g + s * 0.08, 0.22, 0.045, 0.04));
  } else if (kind === 'penguin') pen.poly(warm, [[g * 1.4 - 0.2, 0.16], [g * 1.4 + 0.2, 0.16], [g * 1.6, 0.5]], 0.07);
  else if (kind === 'crocodile') {
    pen.ball(fur, g * 0.7, 0.55, 0.66, 0.56);
    both((s) => {
      pen.ball(fur, s * 0.5, -0.78, 0.33);
      pen.disc(dark, g * 0.7 + s * 0.22, 0.24, 0.07, 0.05);
      for (const k of [0.2, 0.42]) pen.poly(look.pale, [[g * 0.7 + s * (k - 0.09), 0.72], [g * 0.7 + s * (k + 0.09), 0.7], [g * 0.7 + s * k, 0.9]], 0.03);
    });
    pen.arc(dark, 0.07, g * 0.7, 0.5, 0.52, 0.15 * Math.PI, 0.85 * Math.PI);
  } else if (kind === 'owl') pen.poly(warm, [[g - 0.15, 0.08], [g + 0.15, 0.08], [g, 0.46]]);
  else if (kind === 'mole') {
    pen.limb(warm, [[g, 0.1], [g * 2.2, 0.42]], [0.26, 0.2]);
    pen.disc(deep(look, warm, 0.4), g * 2.2, 0.42, 0.1, 0.08);
  } else if (kind === 'hedgehog') {
    pen.ball(fur, g * 1.6, 0.4, 0.34, 0.26);
    pen.disc(nose, g * 2, 0.3, 0.16, 0.13);
  } else if (kind === 'goat' || kind === 'sheep') {
    if (kind === 'goat') pen.poly(mark, [[g - 0.2, 0.86], [g + 0.2, 0.86], [g, 1.5]]);
    both((s) => pen.disc(dark, g + s * 0.13, 0.42, 0.05, 0.07));
  }
  if (kind === 'beaver' || kind === 'rabbit' || kind === 'mouse') pen.box(look.pale, g - 0.13, my + 0.12, 0.26, kind === 'beaver' ? 0.32 : 0.22, 0.04, 0.04);
  if (kind !== 'duck' && kind !== 'owl' && kind !== 'crocodile' && kind !== 'elephant' && kind !== 'walrus' && kind !== 'penguin') {
    const tone = kind === 'dog' || kind === 'bear' || kind === 'lion' || kind === 'otter' || kind === 'beaver' || kind === 'tiger' || kind === 'monkey' ? nose : kind === 'zebra' ? look.pale : dark;
    const y = kind === 'pig' ? 0.52 : kind === 'horse' || kind === 'zebra' || kind === 'cow' ? 0.76 :  kind === 'frog' ? 0.02 : kind === 'goat' || kind === 'sheep' ? 0.5 : kind === 'mole' ? 0.5 : kind === 'hedgehog' ? 0.44 : my - 0.06;
    if (mood === 'open') pen.disc(tone, g, y + 0.2, 0.13, 0.15);
    else if (kind === 'frog') pen.arc(tone, 0.08, g, y - 0.1, 0.66, 0.15 * Math.PI, 0.85 * Math.PI);
    else if (kind === 'pig' || kind === 'horse' || kind === 'zebra' || kind === 'cow' || kind === 'monkey' || kind === 'goat' || kind === 'sheep' || kind === 'mole' || kind === 'hedgehog') pen.arc(tone, 0.07, g, y, 0.24, 0.15 * Math.PI, 0.85 * Math.PI);
    else both((s) => pen.arc(tone, 0.065, g + s * 0.14, y, 0.15, 0.05 * Math.PI, (s < 0 ? 0.95 : 0.9) * Math.PI));
  }
  if ((kind === 'cat' || kind === 'mouse' || kind === 'otter') && pen.pixel > 9) both((s) => {
    for (const k of [-0.08, 0.1]) pen.line(dark, 0.035, [g + s * 0.55, my - 0.05 + k * 0.6], [g + s * 1.15, my - 0.1 + k * 2]);
  });
  // Eyes
  const [ex, ey] = kind === 'frog' ? [0.56, -0.6] : kind === 'crocodile' ? [0.5, -0.8] : kind === 'owl' ? [0.42, -0.05] : kind === 'goat' || kind === 'sheep' ? [0.34, -0.14] : kind === 'mole' ? [0.44, -0.12] : kind === 'horse' || kind === 'zebra' ? [0.46, -0.16] : kind === 'monkey' || kind === 'penguin' ? [0.32, -0.12] : [0.42, -0.12];
  both((s) => {
    const x = s * ex + g * (kind === 'frog' || kind === 'crocodile' ? 0.5 : 1);
    const tone = kind === 'owl' || kind === 'monkey' || kind === 'penguin' ? nose : kind === 'cow' && s > 0 ? distinct(mark, [look.pale, look.ink], 90) : kind === 'dog' && s > 0 ? distinct(mark, [look.ink, look.pale], 90) : dark;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(tone, 0.09, x, ey + (mood === 'sleep' ? -0.06 : 0.07), 0.16, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(tone, x, ey, kind === 'owl' ? 0.17 : 0.115, kind === 'owl' ? 0.19 : 0.15);
  });
}

/** Points to the right, starts at the origin */
const leafPath = (long: number, wide: number) => (c: Ctx) => {
  c.moveTo(0, 0);
  c.quadraticCurveTo(long * 0.4, -wide, long, 0);
  c.quadraticCurveTo(long * 0.4, wide, 0, 0);
};

function beastOf(look: Look, kind: Kind): Beast {
  const { ink, pale } = look;
  const brown = lerpColor(near(look, 24, 0.42), ink, 0.12);
  const sand = lerpColor(near(look, 38, 0.72), pale, 0.15);
  const green = near(look, 130, 0.52);
  const fur: Record<Kind, string> = {
    cat: near(look, 26, 0.62),
    dog: sand,
    bear: brown,
    mouse: lerpColor(ink, pale, 0.62),
    rabbit: lerpColor(pale, near(look, 30, 0.7), 0.16),
    fox: near(look, 14, 0.56),
    frog: green,
    duck: lerpColor(pale, near(look, 48, 0.8), 0.2),
    beaver: lerpColor(brown, near(look, 20, 0.5), 0.4),
    otter: lerpColor(brown, pale, 0.18),
    lion: near(look, 42, 0.7),
    pig: near(look, 350, 0.74),
    sheep: lerpColor(ink, pale, 0.34),
    owl: lerpColor(brown, sand, 0.4),
    crocodile: lerpColor(green, near(look, 90, 0.5), 0.5),
    hedgehog: lerpColor(sand, pale, 0.4),
    mole: lerpColor(ink, pale, 0.27),
    goat: lerpColor(ink, pale, 0.86),
    elephant: lerpColor(ink, pale, 0.56),
    tiger: lerpColor(near(look, 14, 0.62), near(look, 42, 0.76), 0.5),
    monkey: lerpColor(brown, near(look, 20, 0.5), 0.3),
    horse: lerpColor(near(look, 22, 0.5), brown, 0.35),
    zebra: lerpColor(pale, ink, 0.03),
    cow: lerpColor(pale, ink, 0.05),
    walrus: lerpColor(near(look, 16, 0.5), lerpColor(ink, pale, 0.5), 0.5),
    penguin: lerpColor(ink, pale, 0.16),
  };
  const mark: Partial<Record<Kind, string>> = { lion: near(look, 18, 0.42), sheep: lerpColor(pale, ink, 0.06), hedgehog: lerpColor(brown, ink, 0.25), dog: brown, tiger: ink, zebra: lerpColor(ink, pale, 0.04), cow: lerpColor(ink, pale, 0.14), horse: lerpColor(brown, ink, 0.5) };
  return {
    kind,
    fur: fur[kind],
    mark: mark[kind] ?? deep(look, fur[kind], 0.34),
    belly: lerpColor(fur[kind], pale, 0.66),
    warm: kind === 'duck' || kind === 'penguin' ? near(look, 32, 0.66) : near(look, 356, 0.66),
  };
}

/** The plane around the middle of the picture, in drawing units. The caller ends it with `ctx.restore()`. */
function stageOf(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number, rim: number) {
  const { width, height } = options;
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { unit, pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

/** At least five tones around one brightness, however poor the palette is */
function paintsOf(look: Look, level: number): string[] {
  const tones = [...new Set(look.brights.map((color) => toned(look, color, level)))];
  if (look.single || tones.length < 3) return [0, 0.16, -0.14, 0.28, -0.22].map((more) => toned(look, look.brights[0], Math.max(0.12, Math.min(0.92, level + more))));
  return tones.length < 5 ? [...tones, ...tones.slice(0, 5 - tones.length).map((color) => toned(look, color, Math.min(0.9, level + 0.2)))] : tones;
}

/** The scattered order of `count` things, so that neighbours differ */
function orderOf(rand: Rand, count: number): number[] {
  const own = forkRand(rand);
  const order = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(own() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

const CELL = 2.45;
const PITCH = 2.56;
/** Bears until the same work comes again */
const ROUND = 7;

interface Pole {
  look: Look;
  dark: string;
  white: string;
  foam: string;
  wood: string;
  steel: string;
}

interface Bear {
  fur: string;
  hands: readonly [Dot, Dot];
  /** Which way the elbows bend */
  arms?: readonly [number, number];
  mood: Mood;
  gaze?: number;
  /** Without the coat */
  thin?: boolean;
}

/** Stands on y = 0, about 1.4 tall. Hands that hold something come last. */
function polarBear(pen: Pen, { look, dark }: Pole, { fur, hands, arms = [1, -1], mood, gaze = 0, thin }: Bear, chest?: (pen: Pen) => void, held?: (pen: Pen) => void) {
  const shade = deep(look, fur, 0.16);
  const beast: Beast = { kind: 'bear', fur, mark: shade, belly: light(look, fur, 0.55), warm: near(look, 350, 0.66) };
  const w = thin ? 0.42 : 1;
  for (const s of [-1, 1]) {
    if (thin) pen.limb(fur, [[s * 0.07, -0.42], [s * 0.1, -0.05]], [0.055, 0.05]);
    pen.ball(fur, s * (thin ? 0.13 : 0.23), -0.08, thin ? 0.1 : 0.2, thin ? 0.06 : 0.11);
    if (!thin) for (const k of [-0.08, 0, 0.08]) pen.disc(dark, s * 0.23 + k, -0.02, 0.016, 0.022);
  }
  const body = (c: Ctx) => traceSmooth(c, [[0, -1.02], [0.27 * w, -0.94], [0.43 * w, -0.52], [0.38 * w, -0.16], [0, -0.06], [-0.38 * w, -0.16], [-0.43 * w, -0.52], [-0.27 * w, -0.94]]);
  pen.solid(fur, body, -0.05, -0.05, shade);
  if (!thin) pen.disc(beast.belly, 0, -0.42, 0.24, 0.27);
  chest?.(pen);
  pen.at(0, -1.14, thin ? 0.25 : 0.29, (p) => drawBeast(p, beast, mood, gaze));
  hands.forEach((hand, i) => {
    const s = i ? 1 : -1;
    const start: Dot = [s * 0.29 * w, -0.8];
    const joint = elbow(start, hand, 0.3, 0.28, arms[i]);
    pen.limb(fur, [start, joint, hand], thin ? [0.045, 0.04, 0.05] : [0.12, 0.105, 0.1]);
  });
  held?.(pen);
}

const PIECES = 9;

/** One piece of washing. It hangs from two pegs at y = 0. */
function piece(pen: Pen, { white, wood }: Pole, kind: number, tone: string, second: string) {
  const cloth = (points: readonly Dot[], draw: () => void) => {
    pen.poly(tone, points);
    pen.clip((c) => { for (const point of points) c.lineTo(...point); c.closePath(); }, draw);
  };
  const dots = () => { for (let j = 0; j < 7; j++) for (let i = -4; i < 5; i++) pen.disc(second, i * 0.13 + (j % 2) * 0.065, 0.05 + j * 0.11, 0.032); };
  const stripes = () => { for (let j = 0; j < 6; j++) pen.flat(second, -0.6, 0.07 + j * 0.13, 1.2, 0.06); };
  const checks = () => { for (let j = 0; j < 6; j++) for (let i = -4; i < 4; i++) if ((i + j) % 2) pen.flat(second, i * 0.13, j * 0.13, 0.13, 0.13); };
  if (kind === 0) cloth([[-0.2, 0], [0.2, 0], [0.42, 0.18], [0.32, 0.32], [0.21, 0.25], [0.22, 0.62], [-0.22, 0.62], [-0.21, 0.25], [-0.32, 0.32], [-0.42, 0.18]], stripes); // Shirt
  else if (kind === 1) cloth([[-0.2, 0], [0.2, 0], [0.25, 0.66], [0.06, 0.68], [0, 0.24], [-0.06, 0.68], [-0.25, 0.66]], () => pen.flat(second, -0.4, 0, 0.8, 0.09)); // Trousers
  else if (kind === 2) cloth([[-0.3, 0], [0.3, 0], [0.31, 0.6], [-0.29, 0.62]], checks); // Cloth
  else if (kind === 3) cloth([[-0.15, 0], [0.15, 0], [0.13, 0.22], [0.36, 0.66], [-0.36, 0.66], [-0.13, 0.22]], dots); // Dress
  else if (kind === 4) for (const s of [-1, 1]) pen.at(s * 0.17, 0, 1, (p) => { // Socks
    p.limb(tone, [[0, 0.04], [0, 0.34], [0.05, 0.45], [0.17, 0.47]], [0.085, 0.085, 0.085, 0.065]);
    for (const y of [0.08, 0.2]) p.line(second, 0.045, [-0.065, y], [0.065, y]);
  });
  else if (kind === 5) { // Scarf
    cloth([[-0.13, 0], [0.13, 0], [0.13, 0.76], [-0.13, 0.76]], stripes);
    for (let i = 0; i < 4; i++) pen.line(tone, 0.035, [-0.1 + i * 0.066, 0.76], [-0.1 + i * 0.066, 0.86]);
  } else if (kind === 6) cloth([[-0.24, 0], [0.24, 0], [0.26, 0.2], [0.1, 0.34], [-0.1, 0.34], [-0.26, 0.2]], dots); // Pants
  else if (kind === 7) { // Bobble hat
    pen.form(tone, (c) => { c.moveTo(-0.2, 0.26); c.bezierCurveTo(-0.24, -0.1, 0.24, -0.1, 0.2, 0.26); c.closePath(); });
    pen.box(second, -0.23, 0.22, 0.46, 0.11, 0.05);
    pen.ball(second, 0, -0.02, 0.075);
  } else cloth([[-0.42, 0], [0.42, 0], [0.4, 0.44], [-0.4, 0.44]], () => { // Quilt
    for (let i = -2; i < 2; i++) for (let j = 0; j < 2; j++) pen.flat((i + j) % 2 ? second : white, i * 0.21 + 0.025, j * 0.21 + 0.025, 0.16, 0.16);
  });
  for (const x of kind === 4 ? [-0.17, 0.17] : kind === 5 || kind === 7 ? [0] : [-0.13, 0.13]) pen.box(wood, x - 0.025, -0.07, 0.05, 0.13, 0.015, 0.014);
}

function tub(pen: Pen, { look, foam, steel }: Pole, tone: string) {
  pen.poly(tone, [[-0.52, -0.42], [0.52, -0.42], [0.42, 0], [-0.42, 0]]);
  for (const y of [-0.3, -0.12]) pen.line(steel, 0.04, [-0.41 + y * 0.23, y], [0.41 - y * 0.23, y]);
  for (const x of [-0.24, 0, 0.24]) pen.line(deep(look, tone, 0.25), 0.02, [x * 1.1, -0.4], [x, -0.02]);
  for (const [x, y, r] of [[-0.42, -0.45, 0.13], [-0.2, -0.5, 0.16], [0.06, -0.47, 0.14], [0.28, -0.51, 0.16], [0.46, -0.44, 0.11]]) pen.ball(foam, x, y, r);
  pen.flat(foam, -0.44, -0.5, 0.88, 0.1, 0.05);
  for (const [x, y, r] of [[-0.24, -0.53, 0.05], [0.24, -0.54, 0.05], [0.02, -0.49, 0.04]]) pen.arc(deep(look, foam, 0.2), 0.02, x, y, r, 3.4, 5.4);
}

export const polarBearLaundry: PatternGenerator = {
  name: 'polar-bear-laundry',
  displayName: 'Polar Bear Laundry',
  description:
    'On Thursdays the polar bears wash. One has taken off its coat and is very thin, a red sock got in with another and now both are pink, a seal does the ironing, and the northern lights are the clothes line.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bearSize = getParam(options, paramDefs, 'bearSize');
    const washing = getParam(options, paramDefs, 'washing');
    const iceBlocks = getParam(options, paramDefs, 'iceBlocks');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const { pen, halfX, halfY } = stageOf(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.186, 38, 0.022);
    const [slideX, slideY, swing, firstTone] = rolls(forkRand(rand), 4);
    const placeAt = forkPlaces(rand);
    const skyAt = forkPlaces(rand);
    const pieces = orderOf(rand, PIECES);

    // It is always night, so that white bears stand out
    const blue = near(look, 215, 0.3);
    const sky = single ? toned(look, look.brights[0], 0.12) : lerpColor(ink, blue, 0.42);
    const sea = single ? toned(look, look.brights[0], 0.3) : lerpColor(ink, near(look, 205, 0.4), 0.72);
    const white = lerpColor(pale, '#ffffff', single ? 0.1 : 0.5);
    const icy = single ? look.brights[0] : near(look, 205, 0.6);
    const ice = lerpColor(white, icy, 0.42);
    const iceSide = lerpColor(ice, sea, 0.45);
    const furs = [0.06, 0.2, 0.12].map((by) => lerpColor(white, single ? ink : near(look, 44, 0.7), by)).concat(lerpColor(white, icy, 0.24));
    const pole: Pole = { look, dark: ink, white, foam: lerpColor(white, icy, 0.08), wood: near(look, 32, 0.56), steel: lerpColor(ink, pale, 0.62) };
    const lights = single ? [0.42, 0.56, 0.48].map((level) => toned(look, look.brights[0], level)) : [near(look, 150, 0.6), near(look, 320, 0.56), near(look, 180, 0.6), near(look, 270, 0.52)];
    const cloths = [...paintsOf(look, 0.52), ...paintsOf(look, 0.68)];
    const paint = (i: number, not: string) => distinct(not, [cloths[wrap(i, cloths.length)], cloths[wrap(i + 1, cloths.length)], ...cloths, white, ink], 90);
    const pink = single ? toned(look, look.brights[0], 0.7) : lerpColor(near(look, 345, 0.7), white, 0.15);

    pen.flat(sky, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    const offX = (slideX - 0.5) * CELL * ROUND;
    const offY = (slideY - 0.5) * PITCH + 0.95;
    const [row0, row1] = [Math.floor((-halfY - offY - 0.8) / PITCH), Math.ceil((halfY - offY + 2.4) / PITCH)];
    const xs: number[] = [];
    for (let x = Math.floor(-halfX * 5 - 3) / 5; x < halfX + 0.6; x += 0.2) xs.push(x);

    for (let row = row0; row <= row1; row++) {
      const floor = offY + row * PITCH;
      const shift = offX + wrap(row, 2) * CELL * 0.5;
      const line = (x: number) => floor - 1.7 + 0.1 * Math.sin((x / 5.2 + swing + row * 0.37) * TAU) + 0.04 * Math.sin((x / 1.9 + row * 0.6) * TAU);

      // Stars, then the lights as three folded bands
      for (let k = Math.floor((-halfX - offX) / 0.8) - 1; k * 0.8 + offX < halfX + 1; k++) {
        const [a, b, c] = rolls(skyAt(row, k), 3);
        pen.disc(lerpColor(sky, white, 0.75), k * 0.8 + offX + a * 0.7, floor - 1.55 + b * 1.2, 0.02 + c * 0.018);
      }
      const [first, second] = [lights[wrap(row, lights.length)], lights[wrap(row + 1, lights.length)]];
      for (const [k, [high, tone]] of ([[0.62, lerpColor(sky, second, 0.45)], [0.42, lerpColor(sky, second, 0.85)], [0.24, first]] as const).entries()) {
        const top = (x: number) => line(x) - high - 0.09 * Math.sin((x / (1.7 + k * 0.6) + swing * 3 + row * 0.4 + k * 0.3) * TAU);
        pen.poly(tone, [...xs.map((x): Dot => [x, top(x)]), ...[...xs].reverse().map((x): Dot => [x, line(x)])], 0);
      }
      const ray = lerpColor(first, white, 0.4);
      for (let k = Math.floor((-halfX - offX) / 0.34) - 1; k * 0.34 + offX < halfX + 0.4; k++) {
        const [a, b] = rolls(skyAt(row, k, 1), 2);
        const x = k * 0.34 + offX + a * 0.12;
        pen.line(ray, 0.045, [x, line(x) - 0.03], [x + 0.03, line(x) - 0.1 - b * 0.2]);
      }
      pen.stroke(lerpColor(first, white, 0.65), 0.04, (c) => { for (const x of xs) c.lineTo(x, line(x)); });

      // The sea with its floes
      const edge = (x: number) => floor + 0.1 + 0.025 * Math.sin((x / 0.9 + row * 0.3) * TAU);
      pen.poly(sea, [...xs.map((x): Dot => [x, edge(x)]), [halfX + 1, floor + 0.56], [-halfX - 1, floor + 0.56]], 0);
      pen.stroke(lerpColor(sea, white, 0.45), 0.035, (c) => { for (const x of xs) c.lineTo(x, edge(x)); });
      for (let k = Math.floor((-halfX - offX) / 0.9) - 1; k * 0.9 + offX < halfX + 1; k++) {
        const x = k * 0.9 + offX + skyAt(row, k, 2)() * 0.5;
        pen.line(lerpColor(sea, white, 0.25), 0.035, [x, floor + 0.44], [x + 0.3, floor + 0.44]);
      }

      for (let col = Math.floor((-halfX - shift - 1.6) / CELL); shift + col * CELL < halfX + 1.6; col++) {
        const x = shift + col * CELL;
        const own = rolls(placeAt(row, col), 8);
        const work = wrap(col + row * 3, ROUND);
        const index = col + row * 5 + Math.floor(firstTone * 9);
        // Floe
        const slab: Dot[] = [[-1.08, -0.02], [-0.7, -0.1], [0.2, -0.08], [0.86, -0.11], [1.1, 0], [0.9, 0.17], [0.1, 0.2], [-0.82, 0.18]];
        pen.at(x, floor, 1, (p) => {
          p.poly(iceSide, slab.map(([a, b]): Dot => [a * 0.97, b + 0.14]));
          p.poly(ice, slab);
          p.line(white, 0.04, [-0.8, -0.02], [-0.3, -0.03]);
          p.line(white, 0.04, [0.4, 0.1], [0.75, 0.08]);
        }, 0, own[0] < 0.5);
        if (own[1] * 0.99 < iceBlocks) pen.at(x + CELL / 2, floor + 0.14, 0.9, (p) => { // Blocks drift between the floes
          p.poly(iceSide, [[-0.2, 0.08], [0.2, 0.08], [0.2, -0.24], [-0.2, -0.24]]);
          p.poly(ice, [[-0.2, -0.24], [0.2, -0.24], [0.28, -0.34], [-0.1, -0.35]]);
          if (own[2] < 0.35) { // A bird has noticed
            const bird = beastOf(look, 'penguin');
            p.ball(single ? ink : lerpColor(ink, blue, 0.2), 0.04, -0.52, 0.13, 0.19);
            p.disc(white, 0.04, -0.49, 0.085, 0.14);
            p.at(0.04, -0.75, 0.115, (q) => drawBeast(q, { ...bird, belly: white }, 'smile'));
          }
        });

        // Washing left and right of every bear, close under the line
        for (const [k, dx] of [CELL / 2 - 0.36, CELL / 2 + 0.36].entries()) {
          if (own[3 + k] * 0.99 >= washing) continue;
          const wx = x + dx;
          const tone = paint(index * 2 + k * 3, sky);
          const kind = pieces[wrap(index * 2 + k, PIECES)];
          pen.at(wx, line(wx) + 0.02, 0.86, (p) => piece(p, pole, kind, tone, distinct(tone, [k ? white : paint(index + 4, tone), white, ink], 85)), (own[5 + k] - 0.5) * 0.12);
        }

        const fur = furs[wrap(index, furs.length)];
        const mirror = own[7] < 0.5;
        pen.at(x, floor + 0.04, bearSize, (p) => {
          const tone = paint(index + 1, fur);
          if (work === 0) { // Rubs on the washboard
            p.at(-0.16, 0, 1, (q) => polarBear(q, pole, { fur, hands: [[0.14, -0.56], [0.5, -0.6]], arms: [-1, 1], mood: 'laugh', gaze: 1 }));
            p.at(0.42, 0.04, 0.86, (q) => {
              q.poly(pole.wood, [[-0.2, -0.36], [0.08, -0.98], [0.36, -0.86], [0.1, -0.3]]);
              for (let i = 0; i < 4; i++) q.line(pole.steel, 0.045, [-0.02 + i * 0.05, -0.48 - i * 0.11], [0.17 + i * 0.045, -0.41 - i * 0.11]);
              tub(q, pole, tone);
            });
            p.limb(fur, [[0.1, -0.8], [0.32, -0.76], [0.54, -0.66]], [0.11, 0.1, 0.1]);
          } else if (work === 1) { // Under the coat there was not much bear
            p.at(-0.34, 0, 1, (q) => polarBear(q, pole, { fur, hands: [[-0.15, -0.55], [0.15, -0.55]], arms: [1, -1], mood: 'open', thin: true }, (r) => {
              r.poly(paint(index + 2, fur), [[-0.17, -0.44], [0.17, -0.44], [0.19, -0.24], [0.03, -0.2], [-0.03, -0.2], [-0.19, -0.24]]);
              for (const s of [-1, 1]) for (const k of [0, 1]) r.arc(lerpColor(sky, white, 0.7), 0.03, s * (0.24 + k * 0.09), -0.72, 0.1, s > 0 ? -0.7 : Math.PI - 0.7, s > 0 ? 0.7 : Math.PI + 0.7);
            }));
            p.at(0.52, -0.06, 0.94, (q) => { // The coat, with buttons, on a hanger of its own
              q.limb(pole.wood, [[0, 0.04], [0, -1.3]], [0.03, 0.03]);
              q.blob(fur, [[0, -1.12], [0.3, -1.02], [0.52, -0.62], [0.4, -0.5], [0.36, -0.12], [0, -0.06], [-0.36, -0.12], [-0.4, -0.5], [-0.52, -0.62], [-0.3, -1.02]]);
              q.line(deep(look, fur, 0.5), 0.03, [0, -1.08], [0, -0.1]);
              for (const y of [-0.86, -0.6, -0.34]) q.ball(tone, 0.07, y, 0.045);
              for (const s of [-1, 1]) q.disc(deep(look, fur, 0.14), s * 0.2, -0.3, 0.1, 0.07);
            });
          } else if (work === 2) { // One red sock was enough
            polarBear(p, pole, { fur: pink, hands: [[-0.34, -0.5], [0.42, -0.98]], arms: [1, 1], mood: 'open', gaze: 0.6 }, undefined, (q) => q.at(0.44, -1.0, 0.8, (r) => {
              r.limb(near(look, 2, 0.46), [[0, 0], [0, 0.34], [0.05, 0.45], [0.19, 0.47]], [0.085, 0.085, 0.09, 0.07]);
              r.line(white, 0.045, [-0.065, 0.08], [0.065, 0.08]);
            }));
            p.at(-0.7, 0.06, 0.6, (q) => tub(q, pole, tone));
          } else if (work === 3) { // The seal does it better
            const seal = lerpColor(icy, ink, 0.35);
            p.at(0.42, 0, 1, (q) => {
              for (const s of [-1, 1]) q.line(pole.steel, 0.045, [s * 0.26, 0], [s * -0.2, -0.42]);
              q.box(paint(index + 3, seal), -0.52, -0.5, 1.04, 0.1, 0.05);
              q.poly(tone, [[-0.3, -0.52], [0.34, -0.52], [0.36, -0.36], [-0.28, -0.36]]);
              q.form(pole.steel, (c) => { c.moveTo(-0.16, -0.52); c.lineTo(0.16, -0.52); c.quadraticCurveTo(0.12, -0.68, -0.16, -0.68); c.closePath(); });
              q.arc(ink, 0.04, -0.04, -0.68, 0.09, Math.PI, TAU);
              for (const sx of [0.22, 0.32]) q.curve(lerpColor(sky, white, 0.6), 0.035, [[sx, -0.62], [sx + 0.05, -0.74], [sx, -0.86]]);
            });
            p.at(-0.34, 0, 1, (q) => {
              q.limb(seal, [[-0.42, -0.06], [-0.2, -0.14], [0, -0.4], [0.04, -0.8]], [0.07, 0.2, 0.25, 0.17]);
              q.poly(seal, [[-0.4, -0.1], [-0.66, -0.2], [-0.62, 0.0], [-0.42, 0.02]]);
              q.disc(light(look, seal, 0.35), 0.08, -0.42, 0.13, 0.24);
              q.ball(seal, 0.06, -0.96, 0.21, 0.19);
              const eye = distinct(seal, [white, ink], 100);
              for (const s of [0, 0.15]) q.disc(eye, 0.04 + s, -0.99, 0.026, 0.034);
              q.ball(light(look, seal, 0.5), 0.14, -0.89, 0.1, 0.07);
              q.disc(ink, 0.16, -0.93, 0.03, 0.022);
              q.limb(seal, [[0.06, -0.66], [0.32, -0.62], [0.62, -0.74]], [0.07, 0.065, 0.06]);
              q.limb(white, [[-0.14, -0.78], [0.04, -0.72], [0.22, -0.78]], [0.03, 0.035, 0.03]);
            });
          } else if (work === 4) { // Pegs a shirt to the light
            polarBear(p, pole, { fur, hands: [[-0.36, -1.38], [0.36, -1.38]], arms: [-1, 1], mood: 'smile' }, (q) => {
              q.poly(tone, [[-0.22, -0.7], [0.22, -0.7], [0.3, -0.24], [-0.3, -0.24]]);
              q.box(pole.wood, -0.1, -0.5, 0.2, 0.14, 0.02);
              for (const s of [-1, 1]) q.line(tone, 0.045, [s * 0.2, -0.7], [s * 0.24, -0.92]);
            });
          } else if (work === 5) { // Has got in as well
            p.at(0, -0.16, 1, (q) => polarBear(q, pole, { fur, hands: [[-0.44, -0.94], [0.3, -1.42]], arms: [1, 1], mood: 'shut' }, undefined, (r) => {
              r.limb(pole.wood, [[-0.44, -0.94], [-0.62, -1.3]], [0.028, 0.028]);
              r.box(paint(index + 3, sky), -0.72, -1.44, 0.18, 0.12, 0.03);
              for (const [fx, fy, fr] of [[-0.12, -1.42, 0.12], [0.08, -1.46, 0.14], [0.0, -1.56, 0.1]]) r.ball(pole.foam, fx, fy, fr);
            }));
            p.at(0, 0.05, 1.12, (q) => tub(q, pole, tone));
            for (const [fx, fy, fr] of [[-0.62, -0.92, 0.06], [0.62, -0.82, 0.08], [0.72, -1.14, 0.05]]) p.stroke(lerpColor(sky, white, 0.75), 0.026, (c) => c.arc(fx, fy, fr, 0, TAU));
          } else { // Brings the next basket
            polarBear(p, pole, { fur, hands: [[-0.34, -0.5], [0.34, -0.5]], arms: [1, -1], mood: 'laugh' }, undefined, (q) => {
              for (const [k, dx] of [-0.26, -0.04, 0.2].entries()) q.ball(paint(index + k * 2, pole.wood), dx, -0.62 - (k === 1 ? 0.06 : 0), 0.16, 0.12);
              q.poly(pole.wood, [[-0.42, -0.6], [0.42, -0.6], [0.34, -0.28], [-0.34, -0.28]]);
              for (const y of [-0.5, -0.39]) q.line(deep(look, pole.wood, 0.3), 0.03, [-0.36, y], [0.36, y]);
              for (const s of [-1, 1]) q.ball(fur, s * 0.38, -0.5, 0.1, 0.09);
            });
          }
        }, 0, mirror);
      }
    }
    ctx.restore();
  },
};
