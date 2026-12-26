import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hedgehogSize', label: 'Hedgehog Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'spinePlans', label: 'Spine Plans', min: 1, max: 7, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── People, one unit tall, standing on y = 0 ─────────

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top';

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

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
  else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
}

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

const heartAt = (x: number, y: number, r: number) => (c: Ctx) => {
  c.moveTo(x, y + r);
  c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.5, x, y - r * 0.45);
  c.bezierCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r);
};

// ── Hedgehogs, with a radius of one around (0, 0). ─────────

interface Heap {
  look: Look;
  line: string;
  white: string;
  face: string;
  paw: string;
  blush: string;
  red: string;
  gold: string;
  green: string;
  cork: string;
  paints: readonly string[];
}
type View = 'front' | 'side' | 'back';
type Gear = 'none' | 'corks' | 'scarf' | 'cap' | 'earmuffs' | 'pillow' | 'nightcap' | 'flower';
interface Hog {
  view: View;
  gear: Gear;
  /** Darker and lighter spines */
  spine: readonly [string, string];
  plan: number;
  mood: 'sleep' | 'happy' | 'squeezed' | 'awake';
  /** Arms around the neighbours */
  hugs: boolean;
  cloth: string;
  mark: string;
}

/** Where the face is: all spines point away from it */
const HEART: Record<View, Dot> = { front: [0, 0.4], side: [0.56, 0.24], back: [0, 0.02] };

function spines(pen: Pen, { spine: [dark, bright], plan, view }: Hog, line: string) {
  const { ctx, look, pixel } = pen;
  const [hx, hy] = HEART[view];
  // The outline: one spike beside the other
  const count = pixel > 40 ? 30 : 20;
  pen.form(dark, (c) => {
    for (let i = 0; i < count; i++) {
      const [a, b] = [((i - 0.5) / count) * TAU, (i / count) * TAU];
      const [x, y] = polar(0.84, a);
      const [tx, ty] = polar(1.03 + (i % 3) * 0.035, b);
      if (i) c.lineTo(x, y);
      else c.moveTo(x, y);
      c.lineTo(tx, ty);
    }
    c.closePath();
  }, undefined, line);
  // Rows of spines that follow the back
  const middle = lerpColor(dark, bright, 0.5);
  const tones = [
    (row: number) => (row % 2 ? bright : middle),
    (_: number, i: number) => (i % 6 < 3 ? bright : middle),
    () => bright,
    (row: number, i: number) => ((i + row) % 2 ? bright : lerpColor(dark, look.ink, 0.3)),
    (row: number) => (row === 1 ? look.pale : bright),
    (row: number, i: number) => ((i + row * 2) % 5 < 2 ? look.pale : middle),
    (_: number, i: number) => (i % 3 ? middle : bright),
  ][plan];
  const long = [0.27, 0.27, 0.2, 0.25, 0.27, 0.27, 0.34][plan];
  const thick = [0.05, 0.05, 0.075, 0.055, 0.05, 0.055, 0.042][plan];
  const batches = new Map<string, Dot[][]>();
  for (let row = 0; row < 4; row++) {
    const r = 0.92 - row * 0.21;
    const n = Math.round([26, 21, 16, 10][row] * (pixel > 40 ? 1 : 0.6));
    for (let i = 0; i < n; i++) {
      const [x, y] = polar(r, ((i + (row % 2) * 0.5) / n) * TAU);
      const far = Math.hypot(x - hx, y - hy);
      if (view !== 'back' && far < (view === 'front' ? 0.5 : 0.46)) continue;
      const a = view === 'back' ? Math.atan2(y - hy, x - hx) + 0.5 : Math.atan2(y - hy, x - hx);
      const [ux, uy] = [Math.cos(a), Math.sin(a)];
      const w = Math.max(thick, 1.1 / pixel);
      const base: Dot = [x - ux * long, y - uy * long];
      const color = tones(row, i);
      const list = batches.get(color) ?? [];
      list.push([[base[0] - uy * w, base[1] + ux * w], [x + ux * 0.03, y + uy * 0.03], [base[0] + uy * w, base[1] - ux * w]]);
      batches.set(color, list);
    }
  }
  for (const [color, shapes] of batches) {
    ctx.beginPath();
    for (const [a, b, c] of shapes) {
      ctx.moveTo(...a);
      ctx.lineTo(...b);
      ctx.lineTo(...c);
      ctx.closePath();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
}

function eyes(pen: Pen, { line, white }: Heap, mood: Hog['mood'], x: number, gap: number, y: number, single: boolean) {
  for (const s of single ? [0] : [-1, 1]) {
    const ex = x + s * gap;
    if (mood === 'awake') {
      pen.disc(line, ex, y, 0.062, 0.075);
      pen.disc(white, ex + 0.02, y - 0.025, 0.022);
    } else if (mood === 'squeezed') pen.line(line, 0.045, [ex + (s || 1) * 0.07, y - 0.06], [ex - (s || 1) * 0.04, y], [ex + (s || 1) * 0.07, y + 0.06]);
    else pen.arc(line, 0.045, ex, y + (mood === 'happy' ? 0.04 : -0.03), 0.075, mood === 'happy' ? Math.PI * 1.1 : 0.1 * Math.PI, mood === 'happy' ? Math.PI * 1.9 : 0.9 * Math.PI);
  }
}

function hog(pen: Pen, heap: Heap, me: Hog) {
  const { line, face, paw, blush, red, cork, look } = heap;
  const { view, gear, mood, hugs, cloth, mark } = me;
  if (gear === 'pillow') pen.at(0.1, 0.72, 1, (p) => {
    p.blob(cloth, [[-1.05, -0.3], [0, -0.2], [1.05, -0.32], [0.94, 0], [1.05, 0.34], [0, 0.24], [-1.05, 0.34], [-0.94, 0]]);
    for (const x of [-0.7, 0.7]) p.limb(mark, [[x, -0.22], [x * 0.97, 0.24]], [0.05, 0.05], 0);
  }, 0.06);
  spines(pen, me, line);
  if (view === 'back') {
    for (const s of [-1, 1]) {
      pen.ball(paw, s * 0.34, 0.92, 0.16, 0.12);
      for (const k of [-1, 0, 1]) pen.disc(blush, s * 0.34 + k * 0.07, 0.88, 0.024);
    }
    pen.ball(paw, 0, 0.84, 0.08, 0.1);
  } else if (view === 'front') {
    for (const s of [-1, 1]) {
      pen.ball(paw, s * 0.36, 0.9, 0.17, 0.12, s * 0.2);
      pen.ball(paw, s * 0.4, 0.04, 0.13, 0.13);
      pen.disc(blush, s * 0.4, 0.05, 0.07);
    }
    pen.blob(face, [[0, 0.02], [0.3, 0.06], [0.5, 0.34], [0.44, 0.68], [0.18, 0.86], [-0.18, 0.86], [-0.44, 0.68], [-0.5, 0.34], [-0.3, 0.06]]);
    pen.facet(me.spine[0], [-0.26, 0.05], [-0.13, 0.18], [-0.03, 0.06], [0.05, 0.2], [0.13, 0.06], [0.24, 0.14], [0.27, 0.03], [0, -0.06]);
    eyes(pen, heap, mood, 0, 0.21, 0.34, false);
    for (const s of [-1, 1]) pen.disc(blush, s * 0.33, 0.48, 0.09, 0.06);
    pen.ball(line, 0, 0.45, 0.085, 0.068, 0, 0);
    pen.arc(line, 0.032, 0, 0.5, 0.09, 0.2 * Math.PI, 0.8 * Math.PI);
    if (!hugs) for (const s of [-1, 1]) pen.limb(paw, [[s * 0.36, 0.7], [s * 0.1, 0.72]], [0.08, 0.075]);
  } else {
    for (const x of [0.0, 0.42]) pen.ball(paw, x, 0.92, 0.17, 0.11);
    pen.blob(face, [[0.28, -0.14], [0.62, -0.1], [0.84, 0.1], [1.1, 0.26], [1.06, 0.4], [0.8, 0.5], [0.62, 0.78], [0.2, 0.82], [0.08, 0.4]]);
    pen.ball(paw, 0.36, 0.0, 0.14, 0.15);
    pen.disc(blush, 0.37, 0.02, 0.075);
    eyes(pen, heap, mood, 0.68, 0, 0.16, true);
    pen.disc(blush, 0.6, 0.34, 0.09, 0.06);
    pen.ball(line, 1.1, 0.28, 0.085, 0.075, 0, 0);
    pen.arc(line, 0.032, 0.86, 0.32, 0.1, 0.25 * Math.PI, 0.75 * Math.PI);
    if (!hugs) pen.limb(paw, [[0.32, 0.6], [0.6, 0.62]], [0.09, 0.08]);
  }
  if (hugs && view !== 'back') for (const s of view === 'front' ? [-1, 1] : [1]) {
    pen.limb(paw, [[s * 0.4, 0.66], [s * 0.78, 0.6], [s * 1.12, 0.4]], [0.09, 0.09, 0.085]);
    for (const k of [-1, 0, 1]) pen.line(line, 0.022, [s * 1.14, 0.38 + k * 0.045], [s * 1.2, 0.36 + k * 0.05]);
  }

  // ── What they brought along ─────────
  if (gear === 'corks') for (const [i, [r, a]] of ([[0.98, -2.5], [1.02, -1.9], [0.98, -1.3], [1.0, -0.7], [0.62, -2.15], [0.66, -1.55], [0.62, -0.95]] as const).entries()) {
    const [x, y] = polar(r, a);
    pen.at(x, y, 1, (p) => {
      p.box(cork, -0.095, -0.13, 0.19, 0.24, 0.03);
      p.flat(light(look, cork, 0.4), -0.095, -0.13, 0.19, 0.06, 0.02);
      for (const [dx, dy] of [[-0.03, 0], [0.04, 0.05]]) p.disc(deep(look, cork, 0.4), dx, dy, 0.018);
    }, a + Math.PI / 2 + (i % 2) * 0.12);
  }
  const head: Dot = view === 'side' ? [0.42, -0.06] : [0, 0.06];
  if (gear === 'scarf' && view !== 'back') {
    const [x, y] = view === 'side' ? [0.32, 0.74] : [0, 0.84];
    pen.limb(cloth, [[x - 0.42, y - 0.12], [x, y + 0.04], [x + 0.42, y - 0.1]], [0.11, 0.12, 0.11]);
    pen.limb(cloth, [[x + 0.2, y + 0.02], [x + 0.3, y + 0.34]], [0.1, 0.12]);
    for (const dx of [-0.26, 0.02]) pen.line(mark, 0.06, [x + dx, y - 0.1], [x + dx + 0.03, y + 0.1]);
    pen.line(mark, 0.06, [x + 0.18, y + 0.24], [x + 0.38, y + 0.2]);
  } else if ((gear === 'cap' || gear === 'nightcap') && view !== 'back') pen.at(...head, 1, (p) => {
    const tall = gear === 'cap' ? 0.44 : 0.7;
    p.blob(cloth, gear === 'cap' ? [[-0.42, 0], [-0.32, -0.34], [0, -tall], [0.32, -0.34], [0.42, 0], [0, -0.06]] : [[-0.42, 0], [-0.3, -0.36], [0.1, -tall], [0.62, -0.56], [0.76, -0.22], [0.5, -0.32], [0.42, 0], [0, -0.06]]);
    p.limb(mark, [[-0.42, 0], [0, -0.08], [0.42, 0]], [0.08, 0.08, 0.08]);
    const [bx, by] = gear === 'cap' ? [0, -tall - 0.04] : [0.78, -0.16];
    p.ball(mark, bx, by, 0.11);
  }, view === 'side' ? 0.25 : 0);
  else if (gear === 'earmuffs' && view === 'front') {
    pen.arc(cloth, 0.07, 0, 0.14, 0.46, Math.PI * 1.06, Math.PI * 1.94);
    for (const s of [-1, 1]) pen.ball(cloth, s * 0.46, 0.14, 0.17, 0.19);
  } else if (gear === 'flower') pen.at(head[0] + 0.3, head[1] - 0.12, 1, (p) => {
    for (let k = 0; k < 5; k++) p.ball(cloth, ...polar(0.12, (k / 5) * TAU), 0.09);
    p.ball(mark, 0, 0, 0.08);
  });
  if (mood === 'awake' && view === 'front' && gear === 'none') pen.form(red, heartAt(0, -0.62, 0.13));
}

// ── Guests, about as large as a hedgehog and loved like one ─────────

type Guest = (pen: Pen, heap: Heap) => void;
const drowsy = (pen: Pen, heap: Heap, y: number, on: string) => {
  const ink = distinct(on, [heap.line, heap.white], 100);
  for (const s of [-1, 1]) {
    pen.arc(ink, 0.05, s * 0.2, y - 0.03, 0.08, 0.1 * Math.PI, 0.9 * Math.PI);
    pen.disc(heap.blush, s * 0.36, y + 0.13, 0.09, 0.06);
  }
  pen.arc(ink, 0.045, 0, y + 0.08, 0.1, 0.2 * Math.PI, 0.8 * Math.PI);
};

const GUESTS: readonly Guest[] = [
  // A pine cone
  (pen, heap) => {
    const { look, cork, red } = heap;
    const wood = deep(look, cork, 0.3);
    pen.blob(wood, [[0, -1.05], [0.52, -0.72], [0.74, -0.06], [0.6, 0.62], [0, 0.98], [-0.6, 0.62], [-0.74, -0.06], [-0.52, -0.72]]);
    for (let row = 0; row < 7; row++) {
      const y = 0.72 - row * 0.25;
      const wide = [0.42, 0.6, 0.7, 0.68, 0.58, 0.42, 0.22][row];
      const n = [3, 4, 5, 5, 4, 3, 2][row];
      for (let i = 0; i < n; i++) {
        const x = n > 1 ? -wide + (i / (n - 1)) * wide * 2 : 0;
        pen.form(i % 2 === row % 2 ? cork : light(look, cork, 0.2), (c) => {
          c.moveTo(x - 0.17, y - 0.1);
          c.quadraticCurveTo(x - 0.13, y + 0.16, x, y + 0.18);
          c.quadraticCurveTo(x + 0.13, y + 0.16, x + 0.17, y - 0.1);
          c.closePath();
        }, 0.03);
      }
    }
    pen.form(red, heartAt(0.02, -0.16, 0.2));
  },
  // A chestnut that has not come out yet
  (pen, heap) => {
    const { green, look, line } = heap;
    const shell = lerpColor(green, heap.gold, 0.35);
    pen.form(shell, (c) => {
      for (let i = 0; i < 36; i++) c.lineTo(...polar(i % 2 ? 0.72 : 1.02, (i / 36) * TAU));
      c.closePath();
    }, undefined, line);
    for (let i = 0; i < 14; i++) pen.line(deep(look, shell, 0.35), 0.035, polar(0.52, i * 0.45 + 2.5), polar(0.68, i * 0.45 + 2.5));
    const nut = deep(look, near(look, 16, 0.42), 0.1);
    pen.blob(heap.white, [[-0.62, 0.1], [0, -0.24], [0.62, 0.1], [0, 0.72]]);
    pen.blob(nut, [[-0.5, 0.12], [0, -0.14], [0.5, 0.12], [0, 0.6]]);
    drowsy(pen, heap, 0.16, nut);
  },
  // A cactus, invited by mistake
  (pen, heap) => {
    const { green, look, red, white, gold } = heap;
    pen.limb(green, [[0.44, 0.1], [0.8, 0.02], [0.84, -0.4]], [0.16, 0.16, 0.15]);
    pen.blob(green, [[0, -1], [0.44, -0.7], [0.52, 0], [0.4, 0.5], [-0.4, 0.5], [-0.52, 0], [-0.44, -0.7]]);
    for (const x of [-0.28, 0.02, 0.3]) for (const y of [-0.62, -0.3, 0.28]) {
      pen.line(white, 0.035, [x - 0.06, y - 0.05], [x + 0.06, y + 0.05]);
      pen.line(white, 0.035, [x + 0.06, y - 0.05], [x - 0.06, y + 0.05]);
    }
    for (let k = 0; k < 5; k++) pen.ball(red, ...polar(0.13, (k / 5) * TAU, 0.06, -1), 0.1);
    pen.ball(gold, 0.06, -1, 0.08);
    drowsy(pen, heap, -0.08, green);
    pen.poly(deep(look, red, 0.1), [[-0.5, 0.42], [0.5, 0.42], [0.38, 1.02], [-0.38, 1.02]]);
    pen.box(red, -0.56, 0.36, 1.12, 0.18, 0.04);
  },
  // A mouse who finds it warm, if one lies still
  (pen, heap) => {
    const { look, white, cork } = heap;
    const fur = lerpColor(look.ink, look.pale, 0.62);
    pen.limb(heap.blush, [[0.5, 0.7], [0.96, 0.62], [1.02, 0.2]], [0.06, 0.05, 0.03]);
    pen.blob(fur, [[0, -0.3], [0.56, 0.1], [0.62, 0.7], [0, 0.94], [-0.62, 0.7], [-0.56, 0.1]]);
    pen.disc(white, 0, 0.6, 0.32, 0.28);
    pen.at(0, -0.24, 0.62, (p) => drawBeast(p, beastOf(look, 'mouse'), 'shut', 0), 0.1, false, 0.09);
    for (const s of [-1, 1]) pen.limb(fur, [[s * 0.46, 0.34], [s * 0.2, 0.5]], [0.1, 0.09]);
    pen.box(cork, -0.18, 0.4, 0.36, 0.3, 0.05);
  },
  // An owl with a bobble hat
  (pen, heap) => {
    const { look } = heap;
    const { fur, belly } = beastOf(look, 'owl');
    pen.blob(fur, [[0, -0.5], [0.62, -0.1], [0.68, 0.6], [0, 0.98], [-0.68, 0.6], [-0.62, -0.1]]);
    for (let i = 0; i < 9; i++) pen.arc(belly, 0.05, -0.3 + (i % 3) * 0.3, 0.3 + Math.floor(i / 3) * 0.2, 0.1, 0.1, Math.PI - 0.1);
    for (const s of [-1, 1]) pen.blob(deep(look, fur, 0.2), [[s * 0.52, -0.06], [s * 0.8, 0.4], [s * 0.6, 0.78], [s * 0.42, 0.4]]);
    pen.at(0, -0.26, 0.6, (p) => drawBeast(p, beastOf(look, 'owl'), 'sleep', 0), 0, false, 0.09);
    pen.at(0, -0.36, 0.56, (p) => drawHat(p, 'bobble', heap.red, true), 0, false, 0.09);
  },
];

// scheme-mode: semantic — bg tints the gaps, foregrounds for scarves and caps, warm and dark tones for the spines
export const hedgehogHeapHuddle: PatternGenerator = {
  name: 'hedgehog-heap-huddle',
  displayName: 'Hedgehog Heap Huddle',
  description:
    'Forty hedgehogs want to cuddle, and that takes planning. One wears corks on its spines, one has brought a cushion, a pine cone is loved like all the others, and the smallest sleeps on top.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hedgehogSize = getParam(options, paramDefs, 'hedgehogSize');
    const spinePlans = getParam(options, paramDefs, 'spinePlans');
    const guests = getParam(options, paramDefs, 'guests');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const { pen, halfX, halfY } = stageOf(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.32 * hedgehogSize, 110 * hedgehogSize, 0.01);
    const [slideX, slideY, firstGear, firstGuest, firstTone] = rolls(forkRand(rand), 5);
    const hogAt = forkPlaces(rand);

    const by = (level: number) => lerpColor(ink, pale, level);
    const tone = (hue: number, level: number, grey: number) => (single ? by(grey) : near(look, hue, level));
    const line = lerpColor(ink, tone(18, 0.14, 0.04), 0.35);
    const paints = single ? [by(0.92), by(0.4), by(0.68)] : look.brights;
    const heap: Heap = {
      look,
      line,
      white: lerpColor(pale, '#ffffff', single ? 0 : 0.4),
      face: lerpColor(pale, tone(30, 0.76, 0.9), 0.36),
      paw: lerpColor(pale, tone(24, 0.66, 0.8), 0.62),
      blush: tone(6, 0.64, 0.64),
      red: tone(6, 0.54, 0.4),
      gold: tone(46, 0.77, 0.86),
      green: tone(130, 0.5, 0.52),
      cork: lerpColor(tone(32, 0.66, 0.7), pale, 0.1),
      paints,
    };
    // Dark at the root, bright at the tip
    const pelts: readonly (readonly [string, string])[] = single
      ? [[by(0.16), by(0.5)], [by(0.34), by(0.72)], [by(0.06), by(0.36)], [by(0.46), by(0.86)]]
      : [
          [tone(22, 0.24, 0), tone(30, 0.56, 0)],
          [lerpColor(tone(300, 0.26, 0), ink, 0.1), lerpColor(tone(320, 0.6, 0), pale, 0.1)],
          [tone(8, 0.36, 0), tone(22, 0.7, 0)],
          [lerpColor(tone(215, 0.24, 0), ink, 0.2), lerpColor(tone(210, 0.6, 0), pale, 0.1)],
          [tone(40, 0.44, 0), lerpColor(tone(46, 0.8, 0), pale, 0.3)],
          [lerpColor(tone(150, 0.24, 0), ink, 0.1), tone(120, 0.62, 0)],
          [by(0.2), by(0.68)],
        ];

    const gap = lerpColor(bg, line, night ? 0.4 : 0.66);
    pen.flat(gap, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [PITCH, ROW] = [0.73, 0.56];
    const [offX, offY] = [(slideX - 0.5) * PITCH, (slideY - 0.5) * ROW];
    const small: (() => void)[] = [];
    const gears: readonly Gear[] = ['corks', 'none', 'scarf', 'cap', 'none', 'pillow', 'earmuffs', 'none', 'flower', 'nightcap', 'none', 'scarf'];
    // The lowest lie at the bottom, so they are drawn first
    for (let row = Math.ceil((halfY - offY) / ROW) + 1; row * ROW + offY > -halfY - 0.6; row--) {
      const shift = offX + wrap(row, 2) * PITCH * 0.5;
      // Those with a long nose lie before their neighbours, so that nobody covers it
      const noses: (() => void)[] = [];
      for (let col = Math.floor((-halfX - shift) / PITCH) - 1; (col - 1) * PITCH + shift < halfX; col++) {
        const own = rolls(hogAt(row, col), 10);
        const x = shift + col * PITCH + (own[0] - 0.5) * 0.12;
        const y = row * ROW + offY + (own[1] - 0.5) * 0.1;
        const serial = col * 3 + row * 5;
        const size = 0.375 + own[2] * 0.075;
        // A few leaves have slipped in
        if (own[3] < 0.35) pen.at(x + PITCH * 0.5, y + 0.02, 1, (p) => {
          p.form(own[4] < 0.5 ? heap.green : heap.gold, leafPath(0.34, 0.15));
          p.line(line, 0.012, [0, 0], [0.28, 0]);
        }, own[5] * TAU);
        if (wrap(serial, 7) === 3 && own[6] < guests) {
          pen.at(x, y, size * 0.92, (p) => GUESTS[wrap(Math.floor(serial / 7) + Math.floor(firstGuest * GUESTS.length), GUESTS.length)](p, heap), (own[7] - 0.5) * 0.7, false, 0.045);
          continue;
        }
        const me = (k: number): Hog => {
          const cloth = paints[wrap(serial + k + Math.floor(own[8] * paints.length), paints.length)];
          return {
            view: (['front', 'side', 'front', 'side', 'front', 'back'] as const)[wrap(serial * 5 + k, 6)],
            gear: gears[wrap(serial + k + Math.floor(firstGear * gears.length), gears.length)],
            spine: pelts[wrap(col * 2 + row * 3 + k + Math.floor(firstTone * pelts.length), pelts.length)],
            plan: wrap(col + row * 2 + k, spinePlans),
            mood: (['sleep', 'happy', 'sleep', 'squeezed', 'sleep', 'awake'] as const)[wrap(serial * 7 + k * 5 + row, 6)],
            hugs: own[9] < 0.45,
            cloth,
            mark: distinct(cloth, [heap.white, line], 90),
          };
        };
        const mine = me(0);
        const mirror = own[4] < 0.5;
        const lie = () => pen.at(x, y, size, (p) => hog(p, heap, mine), (own[7] - 0.5) * (mine.view === 'back' ? 3 : 1), mirror, 0.045);
        if (mine.view === 'side') noses.push(lie);
        else lie();
        if (wrap(serial, 11) === 5) small.push(() => pen.at(x + (own[8] - 0.5) * 0.1, y - 0.34, 0.2, (p) => hog(p, heap, { ...me(3), spine: pelts[wrap(Math.floor(own[5] * 50), pelts.length)], view: 'side', gear: 'nightcap', mood: 'sleep', hugs: false }), 0.05, !mirror, 0.055));
      }
      for (const lie of noses) lie();
    }
    for (const draw of small) draw();
    ctx.restore();
  },
};
