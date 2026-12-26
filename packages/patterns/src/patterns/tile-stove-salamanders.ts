import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'salamanders', label: 'Salamanders', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'tilePictures', label: 'Tile Pictures (how many)', min: 3, max: 12, step: 1, defaultValue: 12 },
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

// ── Small things, about one unit large ─────────

const starPath = (points: number, outer: number, inner: number, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) c.lineTo(...polar(i % 2 ? inner : outer, turn + (i / points) * Math.PI));
  c.closePath();
};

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

/** Tiles from one little door to the next, across and down */
const ROUND = 5;

interface Stove {
  look: Look;
  dark: string;
  white: string;
  flame: string;
}

/** A relief between -1 and 1: main tone, second tone, the ground of the tile */
type Relief = (pen: Pen, a: string, b: string, ground: string) => void;

const RELIEFS: readonly Relief[] = [
  (p, a, b) => { // Tulip
    p.limb(b, [[0, 0.1], [0, 0.85]], [0.055, 0.055], 0.03);
    for (const s of [-1, 1]) p.at(0, 0.75, 1, (q) => q.form(b, leafPath(0.75, 0.3), 0.04), -Math.PI / 2 + s * 0.75);
    p.blob(a, [[-0.42, -0.7], [-0.2, -0.35], [0, -0.8], [0.2, -0.35], [0.42, -0.7], [0.45, 0], [0, 0.3], [-0.45, 0]], 0.04);
  },
  (p, a, b) => { // Star of diamonds
    for (let i = 0; i < 8; i++) p.at(0, 0, 1, (q) => q.poly(i % 2 ? b : a, [[0.08, 0], [0.45, -0.17], [0.88, 0], [0.45, 0.17]], 0.03), (i * Math.PI) / 4);
    p.ball(b, 0, 0, 0.16, 0.16, 0, 0.03);
  },
  (p, a, b) => { // Bird on a branch
    p.limb(b, [[-0.85, 0.6], [0, 0.5], [0.85, 0.65]], [0.05, 0.06, 0.04], 0.03);
    p.ball(a, 0.05, 0.1, 0.5, 0.38, 0.35, 0.04);
    p.poly(a, [[0.42, 0.12], [0.9, 0.38], [0.72, 0.55], [0.3, 0.36]], 0.04);
    p.ball(a, -0.35, -0.3, 0.28, 0.27, 0, 0.04);
    p.poly(b, [[-0.6, -0.36], [-0.86, -0.25], [-0.6, -0.16]], 0.03);
    p.ball(b, 0.14, 0.1, 0.27, 0.17, 0.5, 0.03);
    p.disc(p.look.ink, -0.42, -0.34, 0.055);
  },
  (p, a, b) => { // Pot with flowers
    for (const [x, y, k] of [[-0.42, -0.3, 0], [0, -0.55, 1], [0.42, -0.3, 0]]) {
      p.line(b, 0.06, [0, 0.35], [x, y]);
      for (let i = 0; i < 5; i++) p.disc(k ? b : a, ...polar(0.15, i * 1.257, x, y), 0.12);
      p.disc(k ? a : b, x, y, 0.09);
    }
    p.poly(a, [[-0.38, 0.25], [0.38, 0.25], [0.24, 0.8], [-0.24, 0.8]], 0.04);
  },
  (p, a, b) => { // Stag
    for (const s of [-1, 1]) {
      p.limb(b, [[s * 0.15, -0.35], [s * 0.45, -0.6], [s * 0.42, -0.92]], [0.05, 0.05, 0.03], 0.03);
      p.limb(b, [[s * 0.4, -0.58], [s * 0.74, -0.76]], [0.045, 0.025], 0.03);
      p.poly(a, [[s * 0.2, -0.28], [s * 0.66, -0.36], [s * 0.3, -0.02]], 0.04);
      p.disc(p.look.ink, s * 0.15, -0.05, 0.05, 0.065);
    }
    p.blob(a, [[-0.32, -0.32], [0, -0.42], [0.32, -0.32], [0.26, 0.2], [0.15, 0.6], [0, 0.68], [-0.15, 0.6], [-0.26, 0.2]], 0.04);
    p.disc(b, 0, 0.5, 0.13, 0.1);
  },
  (p, a, b) => { // Wreath
    for (let i = 0; i < 12; i++) p.at(...polar(0.58, (i / 12) * TAU), 1, (q) => q.form(i % 2 ? a : b, leafPath(0.38, 0.18), 0.03), (i / 12) * TAU + 1.1);
    p.at(0, 0, 0.26, (q) => q.form(a, starPath(5, 1, 0.45), 0.12));
  },
  (p, a, b) => { // Fish in waves
    p.poly(a, [[0.35, -0.1], [0.82, -0.44], [0.76, 0.24]], 0.04);
    p.ball(a, -0.1, -0.1, 0.56, 0.33, 0, 0.04);
    for (const x of [0, 0.22]) p.arc(b, 0.07, x - 0.25, -0.1, 0.27, -0.8, 0.8);
    p.disc(p.look.ink, -0.42, -0.18, 0.05);
    for (const y of [0.45, 0.7]) p.curve(b, 0.09, Array.from({ length: 9 }, (_, i): Dot => [-0.8 + i * 0.2, y + (i % 2 ? 0.05 : -0.05)]));
  },
  (p, a, b) => { // Heart with a key pattern
    p.form(a, (c) => {
      c.moveTo(0, 0.78);
      c.bezierCurveTo(-1.3, -0.1, -0.68, -1.0, 0, -0.4);
      c.bezierCurveTo(0.68, -1.0, 1.3, -0.1, 0, 0.78);
    }, 0.04);
    p.at(0, 0.02, 0.34, (q) => q.form(b, starPath(6, 1, 0.5), 0.1));
  },
  (p, a, b) => { // Sun
    for (let i = 0; i < 12; i++) p.at(0, 0, 1, (q) => q.poly(i % 2 ? a : b, [[0.46, -0.11], [0.88, 0], [0.46, 0.11]], 0.03), (i / 12) * TAU);
    p.ball(a, 0, 0, 0.44, 0.44, 0, 0.04);
    for (const s of [-1, 1]) p.disc(p.look.ink, s * 0.15, -0.06, 0.045, 0.06);
    p.arc(p.look.ink, 0.045, 0, 0.04, 0.16, 0.4, 2.7);
  },
  (p, a, b) => { // House in the hills
    p.blob(b, [[-1.1, 0.5], [-0.5, 0.1], [0.1, 0.4], [0.6, 0.12], [1.1, 0.45], [1.1, 1.1], [-1.1, 1.1]], 0.03);
    p.box(p.look.pale, -0.3, -0.12, 0.6, 0.5, 0, 0.03);
    p.poly(a, [[-0.45, -0.08], [0, -0.58], [0.45, -0.08]], 0.04);
    p.flat(a, -0.09, 0.1, 0.18, 0.28);
  },
  (p, a, b) => { // Pear
    p.blob(a, [[0, -0.55], [0.2, -0.35], [0.3, -0.02], [0.52, 0.35], [0.3, 0.76], [0, 0.8], [-0.3, 0.76], [-0.52, 0.35], [-0.3, -0.02], [-0.2, -0.35]], 0.04);
    p.limb(b, [[0, -0.52], [0.07, -0.88]], [0.045, 0.04], 0.03);
    p.at(0.06, -0.68, 1, (q) => q.form(b, leafPath(0.6, 0.3), 0.04), -0.3);
  },
  (p, a, b) => { // Two crossed spoons, for the soup on top
    for (const s of [-1, 1]) p.at(0, 0.05, 1, (q) => {
      q.limb(s < 0 ? a : b, [[0, 0.8], [0, -0.3]], [0.055, 0.05], 0.03);
      q.ball(s < 0 ? a : b, 0, -0.52, 0.19, 0.27, 0, 0.04);
    }, s * 0.55);
    p.disc(a, 0, 0.72, 0.1);
  },
];

/** Shaped by a line in tile units, seen from above. `heat` from cold to glowing. */
function salamander(pen: Pen, { look, dark, white, flame }: Stove, skin: string, spot: string, path: readonly Dot[], thick: number, mood: Mood, serial: number, heat = 0) {
  const spots = sampleLimb(path, path.map(() => 1), 6);
  const last = spots.length - 1;
  const at = (t: number): readonly [Dot, number] => {
    const i = Math.max(1, Math.min(last - 1, Math.round(t * last)));
    return [[spots[i][0], spots[i][1]], Math.atan2(spots[i + 1][1] - spots[i - 1][1], spots[i + 1][0] - spots[i - 1][0])];
  };
  if (heat > 0) for (const [more, by] of [[0.17, 0.22], [0.085, 0.35]]) pen.limb(withAlpha(flame, by), path, path.map((_, i) => thick * (i ? 1 : 0.2) + more), 0);
  // Feet with round toes, then the body from the tail to the neck
  for (const [t, way] of [[0.48, -1], [0.82, 1]] as const) {
    const [[x, y], a] = at(t);
    for (const s of [-1, 1]) {
      const elbowAt = polar(thick * 1.7, a + s * (Math.PI / 2 - way * 0.15), x, y);
      const foot = polar(thick * 1.25, a + s * (way > 0 ? 0.55 : 2.4), ...elbowAt);
      pen.limb(skin, [[x, y], elbowAt, foot], [thick * 0.42, thick * 0.34, thick * 0.3], 0.024);
      for (const k of [-0.7, 0, 0.7]) pen.ball(skin, ...polar(thick * 0.5, a + s * (way > 0 ? 0.35 : 2.6) + k, ...foot), thick * 0.2, thick * 0.2, 0, 0.018);
    }
  }
  pen.limb(skin, path, path.map((_, i) => thick * [0.12, 0.5, 0.92, 1.05, 0.85, 0.8][Math.min(5, Math.round((i / (path.length - 1)) * 5))]), 0.028);
  for (const [k, t] of [0.24, 0.38, 0.52, 0.66, 0.8].entries()) {
    const [[x, y], a] = at(t);
    const side = ((k + serial) % 2 ? 1 : -1) * thick * 0.36;
    pen.disc(spot, x - Math.sin(a) * side, y + Math.cos(a) * side, thick * (0.44 - (k === 0 ? 0.16 : 0)), thick * 0.34, a);
  }
  const [[hx, hy], a] = [[spots[last][0], spots[last][1]] as Dot, Math.atan2(spots[last][1] - spots[last - 2][1], spots[last][0] - spots[last - 2][0])];
  // The head looks up at us, whatever way the body goes
  pen.at(hx, hy, thick * 1.62, (p) => {
    p.at(0, 0, 1, (q) => q.blob(skin, [[-0.75, -0.62], [0.25, -0.82], [0.95, -0.42], [1.08, 0], [0.95, 0.42], [0.25, 0.82], [-0.75, 0.62]], 0.09), a);
    const lean = Math.abs(Math.cos(a)) > 0.7 ? 0 : 1;
    const [cx, cy] = [Math.cos(a) * 0.25, Math.sin(a) * 0.25];
    const eye = distinct(skin, [dark, white], 90);
    for (const s of [-1, 1]) {
      const [x, y] = [cx + s * 0.4, cy - 0.2 - (lean ? 0 : 0.05)];
      if (mood === 'sleep' || mood === 'shut' || mood === 'laugh') p.arc(eye, 0.12, x, y + (mood === 'sleep' ? -0.06 : 0.08), 0.18, mood === 'sleep' ? 0.1 : Math.PI, mood === 'sleep' ? Math.PI - 0.1 : TAU);
      else {
        p.ball(white, x, y, 0.24, 0.26, 0, 0.07);
        p.disc(look.ink, x + 0.04, y + 0.02, 0.12, 0.15);
      }
    }
    if (mood === 'open') p.disc(eye, cx, cy + 0.32, 0.13, 0.15);
    else if (mood === 'puff') p.curve(eye, 0.09, [[cx - 0.26, cy + 0.32], [cx - 0.09, cy + 0.24], [cx + 0.09, cy + 0.34], [cx + 0.26, cy + 0.26]]);
    else p.arc(eye, 0.1, cx, cy + 0.12, 0.27, 0.35, Math.PI - 0.35);
  });
}

/** Ways to crawl over the joints, from the tail to the neck, around the corner of a tile */
const CRAWLS: readonly (readonly Dot[])[] = [
  [[-0.85, 0.35], [-0.6, 0.12], [-0.3, 0.16], [0, -0.05], [0.26, -0.02], [0.44, -0.16]],
  [[0.1, 0.95], [-0.1, 0.7], [0.08, 0.42], [-0.06, 0.1], [0.06, -0.18], [0.02, -0.38]],
  [[0.75, 0.5], [0.82, 0.18], [0.52, 0.06], [0.2, 0.2], [-0.08, 0.02], [-0.18, -0.22]],
  [[-0.55, -0.5], [-0.75, -0.2], [-0.48, 0.06], [-0.14, -0.04], [0.14, 0.1], [0.4, 0.04]],
  [[-0.3, 0.7], [-0.02, 0.62], [0.12, 0.36], [-0.12, 0.14], [-0.1, -0.12], [0.12, -0.3]],
];

export const tileStoveSalamanders: PatternGenerator = {
  name: 'tile-stove-salamanders',
  displayName: 'Tile Stove Salamanders',
  description:
    'In winter the salamanders move into the tiles of the stove. One sits in a painted landscape and still freezes, a family dries its socks, one glows so much that it is asked to turn over, and the cat knows and says nothing.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const salamanders = getParam(options, paramDefs, 'salamanders');
    const tilePictures = Math.round(getParam(options, paramDefs, 'tilePictures'));

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const { pen, halfX, halfY } = stageOf(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.262 * tileSize, 42 * tileSize, 0.02);
    const [slideX, slideY, firstPicture, firstSkin] = rolls(forkRand(rand), 4);
    const placeAt = forkPlaces(rand);
    const crawlAt = forkPlaces(rand);
    const order = orderOf(rand, RELIEFS.length);

    const dark = lerpColor(ink, near(look, 210, 0.2), 0.18);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.4);
    const stove: Stove = { look, dark, white, flame: near(look, 36, 0.72) };
    // Glazes: a few related greens and blues with one warm tile now and then
    const glazes = single
      ? [0.44, 0.56, 0.36, 0.62].map((level) => toned(look, look.brights[0], level))
      : [toned(look, near(look, 165, 0.5), night ? 0.42 : 0.5), toned(look, near(look, 205, 0.5), night ? 0.44 : 0.52), toned(look, near(look, 140, 0.5), night ? 0.36 : 0.44), toned(look, near(look, 190, 0.5), night ? 0.5 : 0.6)];
    const cream = lerpColor(pale, near(look, 44, 0.84), 0.3);
    const joint = lerpColor(dark, glazes[0], 0.18);
    const skins = single ? [0.16, 0.9, 0.24].map((level) => toned(look, look.brights[0], level)) : [dark, near(look, 22, 0.6), near(look, 350, 0.56), near(look, 46, 0.74), near(look, 285, 0.4)];
    const reliefTones = [cream, ...paintsOf(look, 0.7)];

    pen.flat(joint, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    const offX = (slideX - 0.5) * ROUND;
    const offY = (slideY - 0.5) * 3;
    const [row0, row1] = [Math.floor(-halfY - offY) - 1, Math.ceil(halfY - offY) + 1];
    /** The front goes back and forth in steps: every third row is a ledge that stands out */
    const ledge = (row: number) => wrap(row, 3) === 0;
    const firstOf = (row: number) => offX + (wrap(row, 2) ? 0.5 : 0);
    type Story = 'landscape' | 'door' | 'socks' | 'picture';
    const storyOf = (row: number, col: number): Story => {
      const k = wrap(col + row * 2, ROUND * 2);
      return k === 0 ? 'door' : k === 3 ? 'landscape' : k === 7 ? 'socks' : k === 5 ? 'door' : 'picture';
    };

    for (let row = row0; row <= row1; row++) for (let col = Math.floor(-halfX - firstOf(row)) - 1; col + firstOf(row) < halfX + 0.6; col++) {
      const [x, y] = [firstOf(row) + col, offY + row];
      const glaze = glazes[wrap(col * 3 + row * 2, glazes.length)];
      const story = storyOf(row, col);
      const own = rolls(placeAt(row, col), 5);
      pen.at(x + 0.5, y + 0.5, 0.48, (p) => {
        // Glaze is dark where it is thick and light on the edges
        p.box(glaze, -1, -1, 2, 2, 0.1, 0.03);
        p.flat(light(look, glaze, 0.34), -0.95, -0.95, 1.9, 0.09, 0.045);
        p.flat(light(look, glaze, 0.24), -0.95, -0.9, 0.09, 1.8, 0.045);
        p.flat(deep(look, glaze, 0.32), -0.92, 0.86, 1.84, 0.09, 0.045);
        const plan = wrap(col + row, 3);
        if (story === 'door') { // Behind it burns the fire
          p.box(deep(look, glaze, 0.4), -0.8, -0.8, 1.6, 1.64, [0.7, 0.7, 0.05, 0.05], 0.04);
          const arch = (c: Ctx) => c.roundRect(-0.64, -0.64, 1.28, 1.44, [0.6, 0.6, 0.02, 0.02]);
          p.form(near(look, 8, 0.5), arch, 0.04, dark);
          p.clip(arch, () => {
            p.disc(near(look, 30, 0.64), 0, 0.8, 0.8, 0.95);
            for (const [fx, h] of [[-0.36, 0.7], [0, 1.0], [0.36, 0.62]]) p.blob(stove.flame, [[fx - 0.2, 0.85], [fx - 0.13, 0.85 - h * 0.55], [fx + 0.02, 0.85 - h], [fx + 0.13, 0.85 - h * 0.5], [fx + 0.2, 0.85]], 0);
            for (const [fx, h] of [[-0.1, 0.5], [0.2, 0.36]]) p.blob(near(look, 52, 0.88), [[fx - 0.12, 0.85], [fx, 0.85 - h], [fx + 0.12, 0.85]], 0);
          });
          // An iron grid, and the door stands open
          for (const gx of [-0.32, 0, 0.32]) p.line(dark, 0.07, [gx, -0.62], [gx, 0.8]);
          p.line(dark, 0.07, [-0.62, 0.05], [0.62, 0.05]);
          p.ball(near(look, 44, 0.7), 0.5, 0.05, 0.08, 0.08, 0, 0.03);
          return;
        }
        if (story === 'landscape') { // Snow, a fir and somebody who had hoped for summer
          const oval = (c: Ctx) => c.roundRect(-0.82, -0.8, 1.64, 1.6, 0.36);
          const sky = lerpColor(near(look, 205, 0.7), white, 0.35);
          p.form(sky, oval, 0.05, dark);
          p.clip(oval, () => {
            p.blob(white, [[-1.1, 0.3], [-0.4, 0.05], [0.2, 0.3], [0.7, 0.1], [1.1, 0.3], [1.1, 1.1], [-1.1, 1.1]], 0.02);
            for (const [tx, s] of [[-0.5, 1], [0.6, 0.72]]) {
              p.flat(near(look, 26, 0.4), tx - 0.04, 0.25, 0.08, 0.2);
              for (const k of [0, 1]) p.poly(near(look, 150, 0.4), [[tx - 0.26 * s, 0.28 - k * 0.24 * s], [tx, -0.22 * s - k * 0.24 * s], [tx + 0.26 * s, 0.28 - k * 0.24 * s]], 0.02);
              p.poly(white, [[tx - 0.09 * s, -0.31 * s], [tx, -0.47 * s], [tx + 0.09 * s, -0.31 * s]], 0);
            }
            for (let i = 0; i < 9; i++) p.disc(white, -0.7 + ((i * 0.37) % 1.4), -0.65 + ((i * 0.53) % 0.8), 0.04);
          });
          salamander(p, stove, near(look, 205, 0.5), white, [[-0.42, 0.78], [-0.1, 0.66], [0.2, 0.7], [0.32, 0.48], [0.18, 0.24], [0.14, 0.02]], 0.13, 'puff', 0);
          const wool = near(look, 4, 0.5);
          p.limb(wool, [[-0.06, 0.24], [0.16, 0.3], [0.38, 0.22]], [0.055, 0.065, 0.055], 0.02);
          p.limb(wool, [[0.3, 0.28], [0.42, 0.5]], [0.055, 0.065], 0.02);
          for (const s of [-1, 1]) for (const k of [0, 1]) p.arc(dark, 0.03, 0.16 + s * (0.34 + k * 0.1), 0.04, 0.12, s > 0 ? -0.7 : Math.PI - 0.7, s > 0 ? 0.7 : Math.PI + 0.7);
          return;
        }
        // Frame, sunk ground, relief
        const ground = plan === 0 ? deep(look, glaze, 0.26) : plan === 1 ? cream : light(look, glaze, 0.42);
        if (wrap(col + row * 2, 4) === 0) p.ball(ground, 0, 0, 0.83, 0.83, 0, 0.045);
        else if (wrap(col + row * 2, 4) === 1) p.form(ground, starPath(8, 0.92, 0.78, Math.PI / 8), 0.045);
        else p.box(ground, -0.78, -0.78, 1.56, 1.56, wrap(col, 2) ? 0.3 : 0.05, 0.045);
        const [tone, second] = [distinct(ground, [reliefTones[wrap(col * 2 + row * 3, reliefTones.length)], cream, dark], 80), distinct(ground, [reliefTones[wrap(col + row * 2 + 2, reliefTones.length)], deep(look, glaze, 0.35), cream, dark], 70)];
        if (story !== 'socks') p.at(0, 0, 0.72, (q) => RELIEFS[order[wrap(col + row * 4 + Math.floor(firstPicture * 12), Math.min(tilePictures, RELIEFS.length))]](q, tone, distinct(tone, [second, cream, dark], 60), ground));
        else { // The washing of a family with four feet each
          p.curve(dark, 0.035, [[-1.02, -0.62], [0, -0.42], [1.02, -0.62]]);
          for (const [i, sx] of [-0.62, -0.2, 0.22, 0.64].entries()) p.at(sx, -0.5 + Math.abs(i - 1.5) * -0.045, 1, (q) => {
            const sock = distinct(ground, [reliefTones[wrap(i + col, reliefTones.length)], near(look, 4, 0.5), cream, dark], 60);
            q.limb(sock, [[0, 0.02], [0, 0.34], [0.05, 0.44], [0.2, 0.46]], [0.1, 0.1, 0.1, 0.075], 0.026);
            for (const sy of [0.1, 0.24]) q.line(distinct(sock, [white, dark], 90), 0.05, [-0.08, sy], [0.08, sy]);
            q.flat(near(look, 34, 0.6), -0.035, -0.1, 0.07, 0.16, 0.02);
          });
        }
      });
    }
    // Ledges with a round moulding
    for (let row = row0; row <= row1; row++) if (ledge(row)) {
      const y = offY + row;
      pen.box(lerpColor(glazes[1], dark, 0.25), -halfX - 1, y - 0.075, halfX * 2 + 2, 0.15, 0, 0.022);
      pen.flat(light(look, glazes[1], 0.4), -halfX - 1, y - 0.055, halfX * 2 + 2, 0.032);
    }

    // Everybody who has moved in crawls over the joints
    for (let row = row0; row <= row1; row++) for (let col = Math.floor(-halfX - firstOf(row)) - 1; col + firstOf(row) < halfX + 1; col++) {
      const [x, y] = [firstOf(row) + col, offY + row];
      const own = rolls(crawlAt(row, col), 6);
      const index = col + row * 3 + Math.floor(firstSkin * 9);
      const skin = skins[wrap(index, skins.length)];
      const spot = distinct(skin, [near(look, 48, 0.8), white, dark], 100);
      const story = storyOf(row, col);
      if (story === 'socks') { // The family sits below its washing
        for (const [k, sx] of [0.16, 0.46, 0.72].entries()) if (own[k] * 0.99 < salamanders) {
          const tone = skins[wrap(index + k, skins.length)];
          salamander(pen, stove, tone, distinct(tone, [near(look, 48, 0.8), white, dark], 100), ([[-0.18, 1.04], [0, 1.02], [0.1, 0.94], [0.08, 0.84], [0.06, 0.76], [0.05, 0.69]] as const).map(([px, py]): Dot => [x + sx + px, y + py]), k === 1 ? 0.075 : 0.056, k === 1 ? 'laugh' : 'smile', k);
        }
        continue;
      }
      if (story === 'door' && wrap(col + row * 2, ROUND * 2) === 0) { // On the hottest place, done on one side
        salamander(pen, stove, single ? spot : near(look, 8, 0.56), near(look, 50, 0.86), ([[-0.12, 0.16], [0.08, 0.0], [0.3, 0.06], [0.52, -0.04], [0.74, 0.06], [0.94, -0.02]] as const).map(([px, py]): Dot => [x + px, y + py]), 0.1, 'shut', 1, 1);
        continue;
      }
      if (story === 'door') { // The cat has the warm place in front and has seen nothing
        const cat = beastOf(look, 'cat');
        const fur = distinct(glazes[wrap(col * 3 + row * 2, glazes.length)], [cat.fur, dark, white], 60);
        pen.at(x + 0.5, y + 1.0, 0.78, (p) => {
          p.limb(fur, [[0.3, -0.08], [0.6, -0.06], [0.66, -0.28]], [0.07, 0.06, 0.05]);
          p.blob(fur, [[-0.34, 0], [-0.36, -0.34], [-0.16, -0.6], [0.16, -0.6], [0.38, -0.32], [0.36, 0]]);
          for (const s of [-1, 1]) p.ball(fur, s * 0.14, -0.05, 0.1, 0.07);
          p.disc(lerpColor(fur, white, 0.55), 0, -0.3, 0.14, 0.17);
          p.at(0, -0.72, 0.3, (q) => drawBeast(q, { ...cat, fur, mark: deep(look, fur, 0.35), belly: lerpColor(fur, white, 0.6) }, 'shut'));
        });
        continue;
      }
      if (own[0] * 0.99 >= salamanders * 0.64 || story !== 'picture' || storyOf(row, col - 1) === 'socks') continue;
      const mirror = own[2] < 0.5 ? -1 : 1;
      const path = CRAWLS[Math.floor(own[1] * CRAWLS.length)].map(([px, py]): Dot => [x + px * mirror * 0.8, y + py * 0.8]);
      salamander(pen, stove, skin, spot, path, 0.088 + own[3] * 0.016, pick(['smile', 'laugh', 'smile', 'sleep', 'open'] as const, own[4]), index);
    }
    ctx.restore();
  },
};
