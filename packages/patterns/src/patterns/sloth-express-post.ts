import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'slothSize', label: 'Sloth Size', min: 0.8, max: 1.12, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'parcels', label: 'Parcels', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'branches', label: 'Branches', min: 1, max: 3, step: 1, defaultValue: 3 },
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

// ── Doors: metal inlay from -0.5 to 0.5 across and from -1.3 up to 0 ─────────


type Area = readonly [number, number, number, number];

// ── Cloth ─────────

const CLOTHS = ['stripes', 'bands', 'dots', 'checks', 'zigzag', 'diamonds', 'scales', 'gingham', 'waves', 'flowers', 'stars', 'triangles', 'slant', 'rings', 'plaid', 'leaves', 'bricks', 'hearts'] as const;

type Cloth = (typeof CLOTHS)[number];

/** Fills an area with a woven or printed pattern. Clip first. `s` is the size of one repeat. */
function drawCloth(pen: Pen, kind: Cloth, [base, mark, extra]: readonly [string, string, string], [x0, y0, x1, y1]: Area, size: number) {
  const { ctx, pixel } = pen;
  const s = Math.max(size, 5 / pixel);
  pen.flat(base, x0, y0, x1 - x0, y1 - y0);
  const [i0, i1, j0, j1] = [Math.floor(x0 / s) - 1, Math.ceil(x1 / s) + 1, Math.floor(y0 / s) - 1, Math.ceil(y1 / s) + 1];
  const each = (color: string, draw: (x: number, y: number, i: number, j: number) => void) => {
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) draw(i * s, j * s, i, j);
    ctx.fillStyle = color;
    ctx.fill();
  };
  const dot = (x: number, y: number, r: number) => {
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  };
  const odd = (n: number) => wrap(n, 2) === 1;
  const rows = (color: string, width: number, trace: (y: number) => void) => {
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) trace(j * s);
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.8 / pixel);
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    ctx.stroke();
  };
  if (kind === 'stripes') for (let i = i0; i <= i1; i++) {
    pen.flat(mark, i * s, y0, s * 0.5, y1 - y0);
    pen.flat(extra, i * s + s * 0.68, y0, s * 0.12, y1 - y0);
  }
  else if (kind === 'bands') for (let j = j0; j <= j1; j++) pen.flat(odd(j) ? mark : extra, x0, j * s, x1 - x0, s * 0.5);
  else if (kind === 'dots') {
    each(mark, (x, y, _, j) => dot(x + (odd(j) ? s / 2 : 0), y, s * 0.27));
  } else if (kind === 'checks') each(mark, (x, y, i, j) => {
    if (odd(i + j)) ctx.rect(x, y, s, s);
  });
  else if (kind === 'zigzag') for (const [color, shift] of [[mark, 0], [extra, 0.5]] as const) rows(color, s * 0.26, (y) => {
    for (let i = 0; i <= (i1 - i0) * 2; i++) ctx[i ? 'lineTo' : 'moveTo']((i0 + i / 2) * s, y + shift * s + (odd(i) ? -s * 0.22 : s * 0.22));
  });
  else if (kind === 'diamonds') {
    for (const [color, r] of [[mark, 0.5], [extra, 0.2]] as const) each(color, (x, y) => {
      ctx.moveTo(x, y - s * r);
      ctx.lineTo(x + s * r, y);
      ctx.lineTo(x, y + s * r);
      ctx.lineTo(x - s * r, y);
      ctx.closePath();
    });
  } else if (kind === 'scales') for (let j = j0; j <= j1 * 2; j++) {
    if (j * s * 0.5 > y1 + s) break;
    ctx.beginPath();
    for (let i = i0; i <= i1; i++) dot(i * s + (odd(j) ? s / 2 : 0), y1 - (j - j0) * s * 0.5 + s * 0.2, s * 0.5);
    ctx.fillStyle = odd(j) ? mark : base;
    ctx.fill();
    ctx.strokeStyle = extra;
    ctx.lineWidth = s * 0.09;
    ctx.stroke();
  }
  else if (kind === 'gingham') {
    for (let i = i0; i <= i1; i++) pen.flat(withAlpha(mark, 0.5), i * s, y0, s * 0.5, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(withAlpha(mark, 0.6), x0, j * s, x1 - x0, s * 0.5);
  } else if (kind === 'waves') for (const [color, shift, w] of [[mark, 0, 0.32], [extra, 0.5, 0.12]] as const) rows(color, s * w, (y) => {
    ctx.moveTo(i0 * s, y + shift * s);
    for (let i = i0; i <= i1; i++) ctx.quadraticCurveTo((i + 0.5) * s, y + shift * s + (odd(i) ? -s * 0.42 : s * 0.42), (i + 1) * s, y + shift * s);
  });
  else if (kind === 'flowers') {
    each(mark, (x, y, _, j) => {
      const cx = x + (odd(j) ? s / 2 : 0);
      for (let k = 0; k < 5; k++) dot(...polar(s * 0.2, (k / 5) * TAU, cx, y), s * 0.15);
    });
    each(extra, (x, y, _, j) => dot(x + (odd(j) ? s / 2 : 0), y, s * 0.12));
  } else if (kind === 'stars') each(mark, (x, y, _, j) => {
    const cx = x + (odd(j) ? s / 2 : 0);
    for (let k = 0; k < 10; k++) {
      const [a, b] = polar(s * (k % 2 ? 0.15 : 0.36), (k / 10) * TAU - Math.PI / 2, cx, y);
      if (k) ctx.lineTo(a, b);
      else ctx.moveTo(a, b);
    }
    ctx.closePath();
  });
  else if (kind === 'triangles') for (const [color, turn] of [[mark, 0], [extra, 1]] as const) each(color, (x, y, i, j) => {
    if (turn && odd(i + j)) return;
    const flip = turn ? 1 : 0;
    ctx.moveTo(x + flip * s * 0.5, y + (flip ? 0 : s));
    ctx.lineTo(x + s * 0.5 + flip * s * 0.5, y + (flip ? s : 0));
    ctx.lineTo(x + s + flip * s * 0.5, y + (flip ? 0 : s));
    ctx.closePath();
  });
  else if (kind === 'slant') {
    ctx.beginPath();
    const drop = y1 - y0;
    for (let x = x0 - drop - s; x < x1 + s; x += s) {
      ctx.moveTo(x, y1);
      ctx.lineTo(x + drop, y0);
      ctx.lineTo(x + drop + s * 0.48, y0);
      ctx.lineTo(x + s * 0.48, y1);
      ctx.closePath();
    }
    ctx.fillStyle = mark;
    ctx.fill();
  } else if (kind === 'rings') for (const [color, r] of [[mark, 0.44], [base, 0.3], [extra, 0.17]] as const) each(color, (x, y, _, j) => dot(x + (odd(j) ? s / 2 : 0), y, s * r));
  else if (kind === 'plaid') {
    for (let i = i0; i <= i1; i++) pen.flat(withAlpha(mark, 0.62), i * s, y0, s * 0.42, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(withAlpha(mark, 0.62), x0, j * s, x1 - x0, s * 0.42);
    for (let i = i0; i <= i1; i++) pen.flat(extra, i * s + s * 0.66, y0, s * 0.08, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(extra, x0, j * s + s * 0.66, x1 - x0, s * 0.08);
  } else if (kind === 'leaves') each(mark, (x, y, i, j) => {
    const cx = x + (odd(j) ? s / 2 : 0);
    const lean = odd(i + j) ? 1 : -1;
    ctx.moveTo(cx - lean * s * 0.32, y + s * 0.32);
    ctx.quadraticCurveTo(cx - lean * s * 0.34, y - s * 0.3, cx + lean * s * 0.32, y - s * 0.32);
    ctx.quadraticCurveTo(cx + lean * s * 0.34, y + s * 0.3, cx - lean * s * 0.32, y + s * 0.32);
  });
  else if (kind === 'bricks') each(mark, (x, y, _, j) => ctx.rect(x + (odd(j) ? s * 0.5 : 0) + s * 0.06, y + s * 0.1, s * 0.88, s * 0.8));
  else each(mark, (x, y, _, j) => {
    const cx = x + (odd(j) ? s / 2 : 0);
    const r = s * 0.3;
    ctx.moveTo(cx, y + r);
    ctx.bezierCurveTo(cx - r * 1.9, y - r * 0.2, cx - r * 0.9, y - r * 1.5, cx, y - r * 0.45);
    ctx.bezierCurveTo(cx + r * 0.9, y - r * 1.5, cx + r * 1.9, y - r * 0.2, cx, y + r);
  });
}

/** Three colours of one cloth that can be told apart */
function clothColors(look: Look, paints: readonly string[], a: number, b: number, c: number): [string, string, string] {
  const base = pick([...paints, look.pale], a);
  const rest = [...paints.slice(Math.floor(b * paints.length)), ...paints, look.pale, look.ink];
  const mark = distinct(base, rest, 95);
  const third = distinct(mark, [pick([...paints, look.pale], c), look.pale, look.ink, base].filter((color) => color !== base), 80);
  return [base, mark, third];
}

/** A form filled with cloth */
function clothForm(pen: Pen, trace: (ctx: Ctx) => void, kind: Cloth, colors: readonly [string, string, string], area: Area, size: number, rim = pen.rim, edge?: string) {
  pen.form(colors[0], trace, rim, edge);
  if (pen.pixel * size > 1.6) pen.clip(trace, () => drawCloth(pen, kind, colors, area, size));
}

const heartAt = (x: number, y: number, r: number) => (c: Ctx) => {
  c.moveTo(x, y + r);
  c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.5, x, y - r * 0.45);
  c.bezierCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r);
};

/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

// ── The branch is y = 0. A sloth is about one long. ─────────

interface Jungle {
  look: Look;
  line: string;
  white: string;
  red: string;
  gold: string;
  green: string;
  leaves: readonly string[];
  moss: string;
  wood: string;
  paper: string;
  paints: readonly string[];
}
interface Sloth {
  fur: string;
  face: string;
  cap: string;
  bag: string;
  cloth: Cloth;
  colors: readonly [string, string, string];
  stamp: boolean;
  laden: boolean;
  mood: 'sleep' | 'happy' | 'awake';
}

/** Three claws around (x, y); `way` is where they point */
function claws(pen: Pen, { white }: Jungle, x: number, y: number, way: number) {
  for (const k of [-1, 0, 1]) pen.at(x, y, 1, (p) => p.limb(white, [[0, k * 0.05], [0.09, k * 0.056], [0.14, k * 0.05 + 0.02]], [0.026, 0.022, 0.012], 0.013), way);
}

/** A limb that ends in claws hooked over the branch */
function hook(pen: Pen, jungle: Jungle, fur: string, points: readonly Dot[]) {
  pen.limb(fur, points, points.map((_, i) => mix(0.095, 0.075, i / (points.length - 1))));
  const [x, y] = points[points.length - 1];
  claws(pen, jungle, x, y, -Math.PI / 2);
}

function stampOn(pen: Pen, { white, red, gold }: Jungle, x: number, y: number, s: number, turn = 0) {
  pen.at(x, y, s, (p) => {
    p.form(white, (c) => {
      for (let i = 0; i < 20; i++) {
        const side = Math.floor(i / 5);
        const t = ((i % 5) / 5) * 2 - 1;
        const r = i % 2 ? 1 : 0.86;
        const [px, py] = [[t, -r], [r, t], [-t, r], [-r, -t]][side];
        c.lineTo(px, py);
      }
      c.closePath();
    }, 0.1);
    p.flat(red, -0.66, -0.66, 1.32, 1.32);
    p.form(gold, heartAt(0, -0.06, 0.42), 0);
  }, turn);
}

/** The head has a radius of one */
function slothHead(pen: Pen, jungle: Jungle, { fur, face, cap, stamp, mood }: Sloth) {
  const { line, look, red, gold } = jungle;
  const dark = deep(look, fur, 0.38);
  pen.ball(fur, 0, 0, 1, 0.92);
  pen.blob(face, [[0, -0.52], [0.5, -0.66], [0.84, -0.24], [0.74, 0.36], [0.36, 0.72], [-0.36, 0.72], [-0.74, 0.36], [-0.84, -0.24], [-0.5, -0.66]], 0.05);
  for (const s of [-1, 1]) {
    pen.blob(dark, [[s * 0.2, -0.14], [s * 0.44, -0.24], [s * 0.86, 0.12], [s * 0.82, 0.34], [s * 0.46, 0.2], [s * 0.22, 0.1]], 0);
    const [ex, ey] = [s * 0.4, -0.02];
    if (mood === 'awake') {
      pen.disc(jungle.white, ex, ey, 0.17, 0.18);
      pen.disc(line, ex + 0.03, ey + 0.02, 0.1);
      pen.flat(dark, ex - 0.18, ey - 0.2, 0.36, 0.15);
    } else pen.arc(jungle.white, 0.085, ex, ey + (mood === 'happy' ? 0.08 : -0.06), 0.13, mood === 'happy' ? Math.PI * 1.08 : 0.08 * Math.PI, mood === 'happy' ? Math.PI * 1.92 : 0.92 * Math.PI);
    pen.disc(lerpColor(face, near(look, 6, 0.6), 0.55), s * 0.55, 0.42, 0.13, 0.09);
  }
  pen.ball(line, 0, 0.17, 0.17, 0.12, 0, 0);
  pen.arc(line, 0.065, 0, 0.02, 0.44, 0.24 * Math.PI, 0.76 * Math.PI);
  // Three hairs, or the cap of the post
  if (stamp) {
    for (const k of [-1, 0, 1]) pen.limb(dark, [[k * 0.12, -0.84], [k * 0.3 + 0.06, -1.1]], [0.05, 0.02], 0);
    stampOn(pen, jungle, 0, -0.5, 0.29, 0.12);
  } else {
    pen.form(cap, (c) => {
      c.moveTo(-0.84, -0.52);
      c.bezierCurveTo(-0.86, -1.36, 0.86, -1.36, 0.84, -0.52);
      c.quadraticCurveTo(0, -0.74, -0.84, -0.52);
    });
    pen.blob(deep(look, cap, 0.4), [[-0.7, -0.56], [0, -0.72], [0.7, -0.56], [0.52, -0.38], [0, -0.44], [-0.52, -0.38]]);
    pen.box(gold, -0.2, -1.0, 0.4, 0.25, 0.04, 0.05);
    pen.facet(red, [-0.17, -0.97], [0.17, -0.97], [0, -0.84]);
  }
}

/** A parcel with a string, w wide and h high, stands on (0, 0) */
function parcel(pen: Pen, jungle: Jungle, { cloth, colors }: Pick<Sloth, 'cloth' | 'colors'>, w: number, h: number, mossy = false) {
  const { line, moss, look, red, white } = jungle;
  clothForm(pen, (c) => c.rect(-w / 2, -h, w, h), cloth, colors, [-w / 2, -h, w / 2, 0], 0.13);
  const string = distinct(colors[0], [red, white, line], 90);
  pen.flat(string, -0.02, -h, 0.04, h);
  pen.flat(string, -w / 2, -h / 2 - 0.02, w, 0.04);
  for (const s of [-1, 1]) pen.ball(string, s * 0.065, -h - 0.03, 0.065, 0.04, s * 0.4);
  if (!mossy) return stampOn(pen, jungle, w / 2 - 0.09, -h + 0.09, 0.06);
  pen.blob(moss, [[-w / 2 - 0.05, -h - 0.02], [-w * 0.2, -h - 0.1], [w * 0.1, -h - 0.06], [w * 0.36, -h - 0.11], [w / 2 + 0.06, -h], [w / 2 + 0.03, -h * 0.6], [w * 0.3, -h * 0.72], [w * 0.1, -h * 0.5], [-w * 0.14, -h * 0.76], [-w * 0.32, -h * 0.4], [-w / 2 - 0.04, -h * 0.5]]);
  for (const [x, y] of [[-0.12, -h + 0.02], [0.1, -h + 0.05], [0.0, -h - 0.02]]) pen.disc(light(look, moss, 0.4), x, y, 0.02);
  for (const [x, a] of [[-w * 0.3, -2], [w * 0.22, -1.2]] as const) {
    pen.at(x, -h - 0.05, 1, (p) => p.form(jungle.green, leafPath(0.2, 0.08)), a);
    pen.at(x, -h - 0.05, 1, (p) => p.form(light(look, jungle.green, 0.3), leafPath(0.15, 0.07)), a + 0.8);
  }
  pen.limb(white, [[w * 0.32, 0], [w * 0.32, -0.08]], [0.022, 0.018]);
  pen.blob(red, [[w * 0.32 - 0.08, -0.07], [w * 0.32, -0.15], [w * 0.32 + 0.08, -0.07]]);
}

function envelope(pen: Pen, { white, red, line }: Jungle, x: number, y: number, w: number, turn = 0) {
  pen.at(x, y, w, (p) => {
    p.box(white, -0.5, -0.33, 1, 0.66, 0.03, 0.06);
    p.line(line, 0.045, [-0.48, -0.3], [0, 0.06], [0.48, -0.3]);
    p.form(red, heartAt(0, 0.02, 0.13), 0);
  }, turn);
}

/** Faster than the post. Goes to the right. */
function snail(pen: Pen, jungle: Jungle, color: string, letter: boolean) {
  const { look, gold, line, white } = jungle;
  const flesh = lerpColor(gold, white, 0.35);
  pen.limb(flesh, [[-0.3, -0.03], [0, -0.05], [0.2, -0.06], [0.28, -0.24]], [0.03, 0.05, 0.06, 0.055]);
  for (const x of [0.24, 0.34]) {
    pen.line(line, 0.022, [x, -0.28], [x + 0.03, -0.4]);
    pen.disc(line, x + 0.03, -0.41, 0.026);
  }
  pen.arc(line, 0.02, 0.29, -0.26, 0.035, 0, Math.PI * 0.8);
  pen.ball(color, -0.05, -0.2, 0.18, 0.17);
  pen.curve(distinct(color, [white, look.ink], 90), 0.035, [[-0.18, -0.12], [-0.15, -0.3], [0.03, -0.31], [0.07, -0.17], [-0.05, -0.11], [-0.1, -0.2], [-0.03, -0.23]]);
  if (letter) envelope(pen, jungle, -0.08, -0.43, 0.26, -0.12);
  for (const [x, y] of [[-0.36, -0.12], [-0.36, -0.24]]) pen.line(white, 0.025, [x, y], [x - 0.14, y]);
}

type Scene = (pen: Pen, jungle: Jungle, me: Sloth, k: number) => void;
const belly = (jungle: Jungle, fur: string) => lerpColor(fur, jungle.white, 0.4);

const SCENES: readonly Scene[] = [
  // Along under the branch, with the parcel on the belly
  (pen, jungle, me) => {
    const { fur } = me;
    hook(pen, jungle, deep(jungle.look, fur, 0.14), [[-0.36, 0.52], [-0.5, 0.3], [-0.42, 0.02]]);
    hook(pen, jungle, deep(jungle.look, fur, 0.14), [[0.2, 0.52], [0.06, 0.26], [0.12, 0.02]]);
    if (me.laden) pen.at(-0.12, 0.46, 1, (p) => parcel(p, jungle, me, 0.36, 0.28), 0.04);
    pen.blob(fur, [[-0.56, 0.5], [-0.3, 0.42], [0.1, 0.46], [0.36, 0.44], [0.42, 0.66], [0.2, 0.82], [-0.2, 0.86], [-0.52, 0.74]]);
    pen.limb(belly(jungle, fur), [[-0.38, 0.54], [0.0, 0.55], [0.2, 0.54]], [0.05, 0.06, 0.05], 0);
    hook(pen, jungle, fur, [[-0.42, 0.62], [-0.68, 0.36], [-0.62, 0.02]]);
    hook(pen, jungle, fur, [[0.26, 0.6], [0.46, 0.32], [0.34, 0.02]]);
    pen.at(0.56, 0.6, 0.25, (p) => slothHead(p, jungle, me), 0.16, false, 0.07);
  },
  // By the arms, with the bag
  (pen, jungle, me) => {
    const { fur, bag } = me;
    hook(pen, jungle, fur, [[-0.17, 0.5], [-0.3, 0.26], [-0.24, 0.02]]);
    hook(pen, jungle, fur, [[0.17, 0.5], [0.3, 0.26], [0.24, 0.02]]);
    for (const s of [-1, 1]) {
      pen.limb(fur, [[s * 0.13, 0.92], [s * 0.24, 1.08]], [0.1, 0.08]);
      claws(pen, jungle, s * 0.25, 1.09, Math.PI / 2 - s * 0.3);
    }
    pen.blob(fur, [[0, 0.4], [0.24, 0.48], [0.29, 0.78], [0.16, 1.02], [-0.16, 1.02], [-0.29, 0.78], [-0.24, 0.48]]);
    pen.disc(belly(jungle, fur), 0, 0.82, 0.15, 0.15);
    if (me.laden) {
      pen.curve(deep(jungle.look, bag, 0.35), 0.05, [[-0.2, 0.52], [0.0, 0.72], [0.17, 0.84]]);
      envelope(pen, jungle, 0.18, 0.78, 0.2, -0.3);
      envelope(pen, jungle, 0.28, 0.79, 0.2, 0.2);
      pen.box(bag, 0.06, 0.8, 0.34, 0.25, 0.04);
      pen.poly(light(jungle.look, bag, 0.25), [[0.06, 0.8], [0.4, 0.8], [0.36, 0.92], [0.1, 0.92]]);
      pen.disc(jungle.gold, 0.23, 0.92, 0.03);
    }
    pen.at(0, 0.38, 0.265, (p) => slothHead(p, jungle, me), 0.08, false, 0.066);
  },
  // Head down: here you are. A letter for a bird, and it is the wrong one
  (pen, jungle, me) => {
    const { fur } = me;
    hook(pen, jungle, fur, [[-0.13, 0.34], [-0.24, 0.18], [-0.18, 0.02]]);
    hook(pen, jungle, fur, [[0.13, 0.34], [0.22, 0.18], [0.18, 0.02]]);
    pen.limb(fur, [[-0.2, 0.62], [-0.36, 0.86], [-0.3, 1.06]], [0.09, 0.08, 0.075]);
    claws(pen, jungle, -0.3, 1.06, Math.PI / 2);
    pen.blob(fur, [[0, 0.22], [0.2, 0.3], [0.27, 0.56], [0.2, 0.8], [-0.2, 0.8], [-0.27, 0.56], [-0.2, 0.3]]);
    pen.disc(belly(jungle, fur), 0, 0.5, 0.14, 0.17);
    if (me.laden) pen.at(0.52, 1.02, 1, (p) => {
      p.line(jungle.red, 0.018, [0, -0.28], [0, -0.42]);
      parcel(p, jungle, me, 0.3, 0.26);
    }, 0.06);
    pen.limb(fur, [[0.18, 0.62], [0.4, 0.74], [0.52, 0.62]], [0.09, 0.08, 0.075]);
    claws(pen, jungle, 0.52, 0.61, Math.PI / 2);
    pen.at(0, 0.88, 0.255, (p) => slothHead(p, jungle, { ...me, stamp: true }), Math.PI + 0.14, false, 0.07);
  },
  // Asleep on the branch; moss grows on the parcel
  (pen, jungle, me) => {
    const { fur } = me;
    if (me.laden) pen.at(0.5, -0.06, 1, (p) => parcel(p, jungle, me, 0.42, 0.36, true));
    pen.blob(fur, [[-0.62, -0.04], [-0.56, -0.32], [-0.3, -0.46], [0.06, -0.38], [0.24, -0.1], [0.1, 0.04], [-0.4, 0.06]]);
    for (const x of [-0.46, 0.02]) {
      pen.limb(fur, [[x, -0.12], [x + 0.08, 0.1], [x + 0.06, 0.3]], [0.1, 0.085, 0.075]);
      claws(pen, jungle, x + 0.06, 0.31, Math.PI / 2);
    }
    pen.at(0.08, -0.22, 0.25, (p) => slothHead(p, jungle, { ...me, mood: 'sleep' }), 0.12, false, 0.07);
    for (const [x, y, s] of [[-0.18, -0.6, 0.08], [-0.32, -0.76, 0.11]]) pen.line(jungle.white, 0.026, [x - s / 2, y - s / 2], [x + s / 2, y - s / 2], [x - s / 2, y + s / 2], [x + s / 2, y + s / 2]);
  },
  // The birthday card is in time for the next one
  (pen, jungle, me, k) => {
    const { fur } = me;
    const { look, red, gold, white } = jungle;
    pen.at(0.52, -0.05, 1, (p) => {
      const owl = beastOf(look, 'owl');
      p.blob(owl.fur, [[0, -0.52], [0.2, -0.36], [0.2, -0.06], [0, 0], [-0.2, -0.06], [-0.2, -0.36]]);
      p.disc(owl.belly, 0, -0.16, 0.12, 0.12);
      for (const s of [-1, 1]) p.limb(gold, [[s * 0.07, 0], [s * 0.07, 0.04]], [0.03, 0.03]);
      p.at(0, -0.46, 0.21, (q) => drawBeast(q, owl, 'shut', -1), 0, false, 0.08);
      p.poly(jungle.paints[k % jungle.paints.length], [[-0.12, -0.62], [0.12, -0.62], [0.03, -0.96]]);
      p.ball(white, 0.03, -0.95, 0.045);
    });
    hook(pen, jungle, fur, [[-0.42, 0.42], [-0.56, 0.22], [-0.46, 0.02]]);
    for (const s of [-1, 1]) {
      pen.limb(fur, [[-0.3 + s * 0.12, 0.86], [-0.3 + s * 0.22, 1.0]], [0.1, 0.08]);
      claws(pen, jungle, -0.3 + s * 0.23, 1.0, Math.PI / 2 - s * 0.3);
    }
    pen.blob(fur, [[-0.3, 0.3], [-0.06, 0.4], [-0.02, 0.7], [-0.14, 0.94], [-0.46, 0.94], [-0.58, 0.7], [-0.54, 0.4]]);
    pen.disc(belly(jungle, fur), -0.3, 0.74, 0.15, 0.15);
    if (me.laden) pen.at(0.26, 0.24, 1, (p) => {
      p.box(white, -0.15, -0.2, 0.3, 0.4, 0.02);
      p.box(red, -0.09, 0.0, 0.18, 0.12, 0.01, 0);
      p.flat(gold, -0.09, 0.0, 0.18, 0.04);
      for (const x of [-0.05, 0, 0.05]) {
        p.line(jungle.line, 0.016, [x, 0], [x, -0.06]);
        p.disc(gold, x, -0.085, 0.02, 0.028);
      }
    }, 0.14);
    pen.limb(fur, [[-0.12, 0.5], [0.06, 0.52], [0.18, 0.34]], [0.09, 0.08, 0.075]);
    claws(pen, jungle, 0.18, 0.34, -0.5);
    pen.at(-0.3, 0.32, 0.255, (p) => slothHead(p, jungle, me), 0.1, false, 0.07);
  },
  // Two in a row carry one parcel, and a snail goes by
  (pen, jungle, me) => {
    const { fur } = me;
    const child = lerpColor(fur, jungle.white, 0.25);
    hook(pen, jungle, fur, [[-0.24, 0.46], [-0.4, 0.24], [-0.36, 0.02]]);
    hook(pen, jungle, fur, [[0.06, 0.46], [0.18, 0.24], [0.1, 0.02]]);
    for (const s of [-1, 1]) {
      pen.limb(fur, [[-0.09 + s * 0.12, 0.92], [-0.09 + s * 0.2, 1.06]], [0.1, 0.08]);
      claws(pen, jungle, -0.09 + s * 0.21, 1.07, Math.PI / 2 - s * 0.3);
    }
    pen.blob(fur, [[-0.09, 0.4], [0.16, 0.5], [0.2, 0.78], [0.06, 1.0], [-0.24, 1.0], [-0.38, 0.78], [-0.34, 0.5]]);
    // The next postman sits on the belly
    pen.ball(child, -0.08, 0.86, 0.16, 0.16);
    pen.at(-0.08, 0.7, 0.15, (p) => slothHead(p, jungle, { ...me, fur: child, mood: 'awake', stamp: false, cap: jungle.red }), -0.1, false, 0.09);
    for (const s of [-1, 1]) pen.limb(child, [[-0.08 + s * 0.12, 0.82], [-0.08 + s * 0.22, 0.74]], [0.045, 0.04]);
    pen.at(-0.09, 0.36, 0.255, (p) => slothHead(p, jungle, { ...me, mood: 'happy' }), -0.08, false, 0.07);
    if (me.laden) {
      pen.line(jungle.red, 0.024, [0.5, 0], [0.5, 0.44]);
      pen.at(0.5, 0.78, 1, (p) => parcel(p, jungle, me, 0.38, 0.32), -0.05);
    }
  },
];

const PITCH = 1.62;
const ROW = 1.56;

// scheme-mode: semantic — bg tints the jungle, foregrounds for caps and parcels, greens for leaves, browns for fur and branches
export const slothExpressPost: PatternGenerator = {
  name: 'sloth-express-post',
  displayName: 'Sloth Express Post',
  description:
    'Sloths carry the express post, and it arrives once nobody needs it any more. One wears a stamp on its forehead, moss grows on a parcel, and a birthday card comes just in time for the next birthday.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const slothSize = getParam(options, paramDefs, 'slothSize');
    const parcels = getParam(options, paramDefs, 'parcels');
    const branches = getParam(options, paramDefs, 'branches');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const { pen, halfX, halfY } = stageOf(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.255, 115, 0.013);
    const [slideX, slideY, firstScene, firstCloth, phase] = rolls(forkRand(rand), 5);
    const slothAt = forkPlaces(rand);
    const leafAt = forkPlaces(rand);

    const by = (level: number) => lerpColor(ink, pale, level);
    const tone = (hue: number, level: number, grey: number) => (single ? by(grey) : near(look, hue, level));
    const paints = single ? [by(0.94), by(0.3), by(0.66)] : look.brights;
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.4);
    const green = tone(135, 0.48, 0.5);
    const jungle: Jungle = {
      look,
      line: lerpColor(ink, tone(150, 0.14, 0.04), 0.3),
      white,
      red: tone(6, 0.54, 0.36),
      gold: tone(46, 0.79, 0.9),
      green,
      leaves: single ? [by(0.5), by(0.4), by(0.62)] : [green, tone(160, 0.42, 0), lerpColor(tone(95, 0.6, 0), tone(60, 0.7, 0), 0.4)],
      moss: single ? by(0.56) : lerpColor(green, tone(55, 0.74, 0), 0.42),
      wood: tone(26, 0.42, 0.3),
      paper: lerpColor(pale, tone(36, 0.78, 0.9), 0.3),
      paints,
    };
    const { wood } = jungle;
    const furs = single ? [by(0.6), by(0.46), by(0.74)] : [tone(28, 0.56, 0), lerpColor(tone(24, 0.46, 0), by(0.5), 0.2), lerpColor(tone(34, 0.7, 0), by(0.7), 0.2), lerpColor(by(0.56), tone(110, 0.56, 0), 0.35)];

    // ── Large leaves far behind, in two quiet tones ─────────
    const air = lerpColor(bg, tone(165, 0.7, 0.7), night ? 0.26 : 0.46);
    pen.flat(air, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [offX, offY] = [(slideX - 0.5) * PITCH, (slideY - 0.5) * ROW];
    const far = [lerpColor(air, green, 0.2), lerpColor(air, green, 0.32)];
    for (let j = Math.floor((-halfY - offY) / 0.9) - 1; (j - 1) * 0.9 + offY < halfY; j++) {
      for (let i = Math.floor((-halfX - offX) / 1.1) - 1; (i - 1) * 1.1 + offX < halfX; i++) {
        const own = rolls(leafAt(j, i, 1), 3);
        const [x, y] = [(i + wrap(j, 2) * 0.5) * 1.1 + offX, j * 0.9 + offY];
        const a = own[0] * TAU;
        pen.at(x, y, 1, (p) => {
          p.form(far[wrap(i + j, 2)], leafPath(0.95, 0.36), 0);
          p.line(air, 0.03, [0.08, 0], [0.8, 0]);
          for (const t of [0.28, 0.48]) for (const s of [-1, 1]) p.line(air, 0.024, [t, 0], [t + 0.14, s * 0.15]);
        }, a);
      }
    }

    const wave = (row: number, x: number) => row * ROW + offY + Math.sin(x * 0.9 + row * 2.1 + phase * TAU) * 0.09 + Math.sin(x * 0.37 + row) * 0.08;
    for (let row = Math.floor((-halfY - offY - 1.5) / ROW) - 1; (row - 0.7) * ROW + offY < halfY; row++) {
      const shift = offX + wrap(row, 2) * PITCH * 0.5;
      const from = Math.floor((-halfX - shift) / PITCH) - 1;
      const to = Math.ceil((halfX - shift) / PITCH) + 1;

      // ── The branch, and thin ones that grow from it ─────────
      const step = 0.3;
      const spine: Dot[] = [];
      for (let i = Math.floor((-halfX - 0.6) / step); i * step < halfX + 0.6; i++) spine.push([i * step, wave(row, i * step)]);
      for (let col = from; col <= to; col++) for (let k = 0; k < 3; k++) {
        const own = rolls(leafAt(row, col, 2 + k), 4);
        if (k >= branches) continue;
        const x = shift + (col + 0.5) * PITCH + (k - 1) * 0.16;
        const up = k === 1 ? 1 : -1;
        const y = wave(row, x);
        const tip: Dot = [x + (k - 1) * 0.2 + (own[0] - 0.5) * 0.1, y + up * (0.4 + own[1] * 0.12)];
        pen.limb(wood, [[x, y], [mix(x, tip[0], 0.3), mix(y, tip[1], 0.55)], tip], [0.04, 0.032, 0.022]);
        const leaf = jungle.leaves[wrap(col + row + k, jungle.leaves.length)];
        for (const [t, a, s] of [[1, 0, 1], [0.8, 0.95, 0.9], [0.8, -0.95, 0.9]] as const) pen.at(mix(x, tip[0], t), mix(y, tip[1], t), s, (p) => {
          p.form(leaf, leafPath(0.38, 0.17));
          p.line(deep(look, leaf, 0.3), 0.02, [0.04, 0], [0.3, 0]);
        }, up * Math.PI / 2 + a);
        if (k === 1 && wrap(col + row, 3) === 0) pen.at(tip[0], tip[1] + 0.14, 1, (p) => {
          const petal = paints[wrap(col + row * 2, paints.length)];
          for (let i = 0; i < 5; i++) p.ball(petal, ...polar(0.1, (i / 5) * TAU - Math.PI / 2), 0.085);
          p.ball(distinct(petal, [jungle.gold, white], 60), 0, 0, 0.06);
        });
      }
      pen.limb(wood, spine, spine.map(([x]) => 0.088 + Math.sin(x * 5) * 0.006));
      const grain = deep(look, wood, 0.35);
      for (let col = from; col <= to; col++) for (const t of [0.1, 0.38, 0.72]) {
        const x = shift + (col + t) * PITCH;
        pen.curve(grain, 0.018, [[x, wave(row, x) + 0.02], [x + 0.12, wave(row, x + 0.12) + 0.035], [x + 0.26, wave(row, x + 0.26) + 0.015]]);
        if (t < 0.2) pen.blob(jungle.moss, [[x - 0.2, wave(row, x - 0.2) - 0.05], [x - 0.08, wave(row, x) - 0.12], [x + 0.14, wave(row, x) - 0.11], [x + 0.26, wave(row, x + 0.26) - 0.05], [x + 0.1, wave(row, x) - 0.02]]);
      }

      for (let col = from; col <= to; col++) {
        const own = rolls(slothAt(row, col), 9);
        const serial = col + row * 2;
        const x = shift + col * PITCH + (own[0] - 0.5) * 0.08;
        const y = wave(row, x);
        const kind = wrap(serial + Math.floor(firstScene * SCENES.length), SCENES.length);
        const me: Sloth = {
          fur: furs[wrap(col + row, furs.length)],
          face: lerpColor(furs[wrap(col + row, furs.length)], jungle.paper, 0.78),
          cap: paints[Math.floor(own[1] * paints.length)],
          bag: single ? by(0.24) : tone(18, 0.46, 0),
          cloth: CLOTHS[wrap(serial * 5 + Math.floor(firstCloth * CLOTHS.length), CLOTHS.length)],
          colors: clothColors(look, paints, own[2], own[3], own[4]),
          stamp: wrap(serial, 4) === 1,
          laden: own[5] < parcels,
          mood: (['happy', 'sleep', 'awake'] as const)[Math.floor(own[6] * 3)],
        };
        // The snail overtakes, except where somebody lies on the branch
        if (kind !== 3 && kind !== 4) pen.at(x + 0.1 + own[7] * 0.2, y - 0.075, 0.9, (p) => snail(p, jungle, cycle(paints, serial, firstCloth), own[8] < 0.6));
        pen.at(x, y, slothSize, (p) => SCENES[kind](p, jungle, me, wrap(serial, 100)), 0, false, 0.0165);
      }
    }
    ctx.restore();
  },
};
