import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'vineSize', label: 'Vine Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'foxes', label: 'Foxes', min: 0.35, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'leafPlans', label: 'Leaf Plans', min: 1, max: 4, step: 1, defaultValue: 4 },
  granularityParam({ min: 0.8 }),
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

// ── Stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Half of the picture, in drawing units */
  halfX: number;
  halfY: number;
  /** Line colour with a little of the palette */
  line: string;
  /** Strong colours at one brightness, for clothes and things */
  paints: string[];
}

/** Moves the origin to the middle of the picture and scales to drawing units. The pattern calls `ctx.restore()`. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): Stage {
  const { width, height } = options;
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
  return {
    pen: new Pen(ctx, look, unit, rim),
    look,
    halfX: width / 2 / unit,
    halfY: height / 2 / unit,
    line: lerpColor(look.ink, colors[0], 0.06),
    paints: colors.map((color) => toned(look, color, look.night ? 0.6 : 0.52)),
  };
}

// ── Poses for people ─────────

const starAt = (x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) {
    const [a, b] = polar(i % 2 ? r * inner : r, (i / points) * Math.PI + turn, x, y);
    if (i) c.lineTo(a, b);
    else c.moveTo(a, b);
  }
  c.closePath();
};

/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

// ── Birds ─────────

/** Looks to the right and stands on y = 0, one unit high */
function bird(pen: Pen, { base, wing, beak, kind = 'pigeon', mood = 'awake' }: { base: string; wing: string; beak: string; kind?: 'pigeon' | 'gull' | 'hen'; mood?: 'awake' | 'sleep' }) {
  const { look } = pen;
  for (const x of [-0.08, 0.1]) pen.line(beak, 0.05, [x, -0.3], [x, -0.02], [x + 0.12, 0]);
  if (kind === 'hen') pen.blob(wing, [[-0.4, -0.5], [-0.85, -1.02], [-0.6, -1.05], [-0.5, -0.92], [-0.3, -0.96], [-0.1, -0.6]]);
  else pen.poly(wing, [[-0.3, -0.52], [-0.92, -0.34], [-0.86, -0.24], [-0.2, -0.28]]);
  const body: Dot[] = [[0.4, -0.96], [0.56, -0.78], [0.46, -0.46], [0.16, -0.24], [-0.24, -0.26], [-0.5, -0.5], [-0.1, -0.64], [0.12, -0.84], [0.2, -0.95]];
  pen.blob(base, body);
  pen.blob(wing, [[0.1, -0.58], [0.12, -0.4], [-0.2, -0.32], [-0.62, -0.44], [-0.3, -0.58]]);
  pen.poly(beak, [[0.53, -0.88], [0.76, -0.78], [0.52, -0.72]]);
  if (kind === 'hen') {
    for (const x of [0.22, 0.34, 0.46]) pen.ball(near(look, 4, 0.5), x, -0.99, 0.08);
    pen.ball(near(look, 4, 0.5), 0.54, -0.64, 0.06, 0.09);
  }
  const eye = distinct(base, [look.ink, look.pale], 95);
  if (mood === 'sleep') pen.arc(eye, 0.035, 0.4, -0.84, 0.06, 0.1, Math.PI);
  else pen.disc(eye, 0.4, -0.82, 0.045);
}

// ── Foxes ─────────

interface Fur {
  coat: string;
  white: string;
  dark: string;
  /** For the one that has grown together with a leaf */
  leaf: string;
}

/** Seen from the front, about two units wide */
function foxHead(pen: Pen, { coat, white, dark, leaf }: Fur, mood: 'awake' | 'sly' | 'happy', grown = false) {
  const { ink } = pen.look;
  for (const s of [-1, 1]) {
    pen.poly(grown ? leaf : coat, [[s * 0.2, -0.56], [s * 0.82, -1.42], [s * 0.98, -0.2]]);
    pen.facet(grown ? deep(pen.look, leaf, 0.35) : dark, [s * 0.46, -0.68], [s * 0.76, -1.14], [s * 0.84, -0.46]);
  }
  pen.form(coat, (c) => {
    c.moveTo(0, 0.86);
    c.bezierCurveTo(-0.34, 0.72, -0.72, 0.5, -1.14, 0.16);
    c.bezierCurveTo(-1, -0.52, -0.52, -0.76, 0, -0.74);
    c.bezierCurveTo(0.52, -0.76, 1, -0.52, 1.14, 0.16);
    c.bezierCurveTo(0.72, 0.5, 0.34, 0.72, 0, 0.86);
  });
  for (const s of [-1, 1]) {
    pen.form(white, (c) => {
      c.moveTo(0, 0.8);
      c.bezierCurveTo(s * 0.34, 0.68, s * 0.7, 0.48, s * 1.06, 0.17);
      c.bezierCurveTo(s * 0.72, 0.02, s * 0.36, 0.06, 0, 0.44);
      c.closePath();
    }, 0);
    if (mood === 'awake') pen.disc(ink, s * 0.42, -0.08, 0.13, 0.17);
    else pen.arc(ink, 0.11, s * 0.42, mood === 'happy' ? 0.04 : -0.16, 0.2, mood === 'happy' ? Math.PI * 1.1 : 0.12 * Math.PI, mood === 'happy' ? Math.PI * 1.9 : 0.88 * Math.PI);
  }
  pen.ball(ink, 0, 0.74, 0.16, 0.12, 0, 0);
}

/** A long body along a curve: tail with a white tip first, neck last. The head comes separately. */
function foxBody(pen: Pen, { coat, white, dark, leaf }: Fur, path: readonly Dot[], fat: number, grown = false) {
  const n = path.length;
  const widths = path.map((_, i) => {
    const t = i / (n - 1);
    return fat * (t < 0.42 ? 0.24 + Math.sin((t / 0.42) * Math.PI) * 0.66 : t < 0.5 ? 0.5 : 0.62 + Math.sin(((t - 0.5) / 0.5) * Math.PI) * 0.42);
  });
  pen.limb(grown ? leaf : coat, path, widths);
  if (grown) {
    pen.limb(coat, path.slice(Math.floor(n * 0.45)), widths.slice(Math.floor(n * 0.45)));
    pen.curve(deep(pen.look, leaf, 0.4), fat * 0.14, path.slice(0, Math.ceil(n * 0.45)));
  } else {
    const tip = Math.max(2, Math.round(n * 0.2));
    pen.limb(white, path.slice(0, tip), widths.slice(0, tip).map((w) => w * 0.96), 0);
  }
  // Legs in dark socks, on the inner side of the curve
  return (share: number, reach: number, turn: number) => {
    const i = Math.max(1, Math.min(n - 1, Math.round(share * (n - 1))));
    const [a, b] = [path[i - 1], path[i]];
    const heading = Math.atan2(b[1] - a[1], b[0] - a[0]) + turn;
    const foot = polar(reach, heading, ...b);
    pen.limb(coat, [b, foot], [fat * 0.4, fat * 0.26]);
    pen.limb(dark, [between(b, foot, 0.62), foot], [fat * 0.3, fat * 0.27]);
  };
}

const spiral = (x: number, y: number, r0: number, r1: number, from: number, to: number, steps = 14): Dot[] => Array.from({ length: steps + 1 }, (_, i) => polar(mix(r0, r1, i / steps), mix(from, to, i / steps), x, y));

// ── Vines ─────────

/** Four outlines for a leaf that grows up from (0, 0): a split one, a toothed one, a three-part one and a drop */
const LEAVES: readonly ((c: Ctx) => void)[] = [
  (c) => {
    c.moveTo(0, 0);
    c.bezierCurveTo(-0.34, -0.3, -0.26, -0.82, 0.2, -1);
    c.bezierCurveTo(0.44, -1.08, 0.66, -0.94, 0.6, -0.76);
    c.bezierCurveTo(0.5, -0.86, 0.3, -0.8, 0.28, -0.62);
    c.bezierCurveTo(0.62, -0.6, 0.66, -0.3, 0.44, -0.24);
    c.bezierCurveTo(0.42, -0.4, 0.24, -0.4, 0.18, -0.26);
    c.bezierCurveTo(0.14, -0.12, 0.08, -0.04, 0, 0);
  },
  (c) => {
    for (const [x, y] of [[0, 0], [-0.3, -0.16], [-0.24, -0.3], [-0.42, -0.4], [-0.3, -0.54], [-0.4, -0.7], [-0.18, -0.78], [0, -1.12], [0.18, -0.78], [0.4, -0.7], [0.3, -0.54], [0.42, -0.4], [0.24, -0.3], [0.3, -0.16]]) c.lineTo(x, y);
    c.closePath();
  },
  (c) => {
    c.moveTo(0, 0);
    c.bezierCurveTo(-0.2, 0.06, -0.62, -0.06, -0.54, -0.4);
    c.bezierCurveTo(-0.48, -0.56, -0.3, -0.56, -0.22, -0.48);
    c.bezierCurveTo(-0.4, -0.72, -0.2, -1.04, 0, -1.04);
    c.bezierCurveTo(0.2, -1.04, 0.4, -0.72, 0.22, -0.48);
    c.bezierCurveTo(0.3, -0.56, 0.48, -0.56, 0.54, -0.4);
    c.bezierCurveTo(0.62, -0.06, 0.2, 0.06, 0, 0);
  },
  (c) => {
    c.moveTo(0, 0);
    c.bezierCurveTo(-0.62, -0.24, -0.4, -0.86, 0.12, -1.12);
    c.bezierCurveTo(0.5, -0.8, 0.52, -0.24, 0, 0);
  },
];

function vineLeaf(pen: Pen, color: string, vein: string, plan: number) {
  pen.form(color, LEAVES[plan]);
  if (pen.pixel < 16) return;
  if (plan === 0) pen.curve(vein, 0.06, [[0.02, -0.12], [-0.03, -0.42], [0.1, -0.74], [0.34, -0.9]]);
  else if (plan === 1) {
    pen.line(vein, 0.06, [0, -0.1], [0, -0.88]);
    for (const y of [-0.3, -0.52]) pen.line(vein, 0.045, [-0.2, y - 0.12], [0, y], [0.2, y - 0.12]);
  } else if (plan === 2) for (const [x, y] of [[0, -0.76], [-0.34, -0.28], [0.34, -0.28]]) pen.disc(vein, x, y, 0.11);
  else pen.clip(LEAVES[plan], () => {
    for (let i = 0; i < 5; i++) pen.line(vein, 0.075, [-0.5, -0.12 - i * 0.2], [0.6, -0.34 - i * 0.2]);
  });
}

/** A fan of petals, round, pointed, like drops or like feathers */
function palmette(pen: Pen, colors: readonly [string, string, string], petals: number, plan: number) {
  for (let i = 0; i < petals; i++) {
    const k = Math.abs(i - (petals - 1) / 2);
    const size = 1 - k * 0.13;
    pen.at(0, 0, size, (p) => {
      const color = colors[wrap(Math.round(k * 2), 4) < 2 ? 0 : 1];
      if (plan === 1) p.poly(color, [[0, 0], [-0.2, -0.56], [0, -1.06], [0.2, -0.56]]);
      else if (plan === 2) {
        p.line(colors[2], 0.08, [0, 0], [0, -0.7]);
        p.ball(color, 0, -0.78, 0.2, 0.24);
      } else p.blob(color, plan === 3 ? [[0, 0], [-0.1, -0.4], [-0.21, -0.78], [0, -1], [0.21, -0.78], [0.1, -0.4]] : [[0, 0], [-0.17, -0.5], [-0.12, -0.86], [0, -1], [0.12, -0.86], [0.17, -0.5]]);
      if (plan !== 2) p.line(colors[2], 0.045, [0, -0.3], [0, -0.74]);
    }, (i - (petals - 1) / 2) * 0.52);
  }
  pen.ball(colors[2], 0, 0, 0.2);
}

function grapes(pen: Pen, color: string, shine: string, rows: number) {
  for (let j = rows - 1; j >= 0; j--) for (let i = 0; i <= rows - 1 - j; i++) {
    const [x, y] = [(i - (rows - 1 - j) / 2) * 0.3, j * 0.26];
    pen.ball(color, x, y, 0.165);
    pen.disc(shine, x - 0.05, y - 0.06, 0.04);
  }
}

// scheme-mode: semantic — two foregrounds for the fields, others for leaves, warm tones for the foxes
export const arabesqueVineFoxes: PatternGenerator = {
  name: 'arabesque-vine-foxes',
  displayName: 'Arabesque Vine Foxes',
  description:
    'The vine turns, and at every turn a fox looks out: one has grown together with a leaf, one follows its own tail for three rounds, the grapes are stolen in perfect symmetry, and a bird sings about it in the gap.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const vineSize = getParam(options, paramDefs, 'vineSize');
    const crowd = getParam(options, paramDefs, 'foxes');
    const plans = Math.round(getParam(options, paramDefs, 'leafPlans'));

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.6 * vineSize, 104);
    const [slideX, slideY, firstColor, firstStory, firstPlan] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY, line } = openStage(ctx, options, look, unit, 0.011);

    const by = (level: number) => lerpColor(ink, pale, level);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const orange = single ? by(0.6) : near(look, 18, 0.53);
    const hues = [215, 160, 285, 340];
    const darkField = single ? by(0.17) : lerpColor(near(look, cycle(hues, 0, firstColor), 0.27), ink, 0.12);
    const lightField = single ? by(night ? 0.36 : 0.93) : night ? lerpColor(near(look, cycle(hues, 1, firstColor), 0.42), ink, 0.1) : lerpColor(near(look, cycle(hues, 1, firstColor), 0.86), white, 0.45);
    const gold = single ? by(0.78) : near(look, 45, 0.7);
    const greens = single ? [by(0.72), by(0.5)] : [near(look, 140, 0.56), near(look, 190, 0.6)];
    const berry = single ? by(0.3) : distinct(darkField, [near(look, 300, 0.42), near(look, 340, 0.46), near(look, 250, 0.5)], 60);
    const fur: Fur = { coat: orange, white, dark: single ? by(0.12) : lerpColor(near(look, 18, 0.2), ink, 0.4), leaf: greens[0] };
    const other: Fur = { ...fur, coat: single ? by(0.8) : lerpColor(near(look, 30, 0.66), white, 0.12) };

    const high = 0.76;
    const [offX, offY] = [slideX - 0.5, (slideY - 0.5) * high];
    const ogee = (k: number) => (c: Ctx) => {
      const [w, h] = [0.5 * k, high * k];
      c.moveTo(0, -h);
      c.bezierCurveTo(0, -h / 2, w, -h / 2, w, 0);
      c.bezierCurveTo(w, h / 2, 0, h / 2, 0, h);
      c.bezierCurveTo(0, h / 2, -w, h / 2, -w, 0);
      c.bezierCurveTo(-w, -h / 2, 0, -h / 2, 0, -h);
      c.closePath();
    };
    const [row0, row1] = [Math.floor((-halfY - offY - high) / high), Math.ceil((halfY - offY + high) / high)];
    const cells: { x: number; y: number; row: number; col: number }[] = [];
    for (let row = row0; row <= row1; row++) {
      const shift = offX + (wrap(row, 2) ? 0.5 : 0);
      for (let col = Math.floor(-halfX - shift - 0.5); col <= Math.ceil(halfX - shift + 0.5); col++) {
        const [x, y] = [col + shift, row * high + offY];
        if (Math.abs(x) < halfX + 0.52 && Math.abs(y) < halfY + high + 0.02) cells.push({ x, y, row, col });
      }
    }

    for (const { x, y, row, col } of cells) {
      const isDark = wrap(row, 2) === 0;
      const field = isDark ? darkField : lightField;
      const own = rolls(placeAt(row, col), 12);
      const story = wrap(col + Math.floor(row / 2) + (isDark ? 0 : 2) + Math.floor(firstStory * 4), 4);
      const plan = (n: number) => wrap(n + row + col + Math.floor(firstPlan * 4), plans);
      const vine = distinct(field, [isDark ? gold : single ? by(0.3) : near(look, 160, 0.36), gold, white, ink], 90);
      const leafA = distinct(field, [greens[0], white, ink], 60);
      const leafB = distinct(field, [isDark ? greens[1] : single ? by(0.4) : near(look, 12, 0.5), gold, white], 60);
      const veinA = lerpColor(leafA, white, 0.5);
      const veinB = lerpColor(leafB, white, 0.55);
      const coat = own[0] < 0.7 ? fur : other;
      pen.at(x, y, 1, (p) => p.clip(ogee(1.004), () => {
        p.flat(field, -0.51, -0.78, 1.02, 1.56);
        const sides = (draw: (q: Pen, side: number) => void) => {
          for (const s of [-1, 1]) p.at(0, 0, 1, (q) => draw(q, s), 0, s < 0);
        };
        const stem = (q: Pen, points: readonly Dot[], widths: readonly number[]) => q.limb(vine, points, widths, 0.012);
        const leaf = (q: Pen, px: number, py: number, size: number, turn: number, which: number, mirror = false) => q.at(px, py, size, (l) => vineLeaf(l, which ? leafB : leafA, which ? veinB : veinA, plan(which)), turn, mirror, 0.055);

        if (story === 2) {
          // Three rounds, and the tail is still ahead
          sides((q) => {
            stem(q, [[0, 0.7], [0.03, 0.56], [0.14, 0.46], [0.25, 0.44]], [0.024, 0.022, 0.018, 0.012]);
            leaf(q, 0.12, 0.46, 0.17, 1.1, 1);
            stem(q, [[0, -0.7], [0.03, -0.56], [0.14, -0.46], [0.25, -0.43]], [0.024, 0.022, 0.018, 0.012]);
            leaf(q, 0.12, -0.46, 0.17, 2.1, 0, true);
          });
          p.at(0, 0.62, 0.16, (q) => palmette(q, [leafA, leafB, gold], 3, plan(1)), 0, false, 0.06);
          p.at(0, -0.66, 0.15, (q) => palmette(q, [leafB, leafA, gold], 3, plan(2)), Math.PI, false, 0.06);
          const turn = own[1] < 0.5;
          if (own[2] < crowd + 0.1) p.at(0, 0, 1, (q) => {
            const round = spiral(0, 0.01, 0.05, 0.345, -0.3 - TAU * 2.85, -0.3, 36);
            foxBody(q, coat, round, 0.052);
            const [hx, hy] = round[36];
            q.at(hx - 0.005, hy + 0.02, 0.105, (h) => foxHead(h, coat, 'awake'), 0.3, false, 0.09);
          }, 0, turn);
          else p.at(0, 0.3, 0.55, (q) => palmette(q, [leafA, leafB, gold], 7, plan(3)), 0, false, 0.03);
          return;
        }
        // The stem parts and runs into a spiral on both sides
        sides((q) => {
          leaf(q, 0.05, 0.47, 0.25, 0.3, 1, true);
          stem(q, [[0, 0.74], [0.01, 0.6], [0.06, 0.44], [0.2, 0.33], [0.36, 0.21], [0.42, 0.02], [0.34, -0.15], [0.2, -0.19], [0.08, -0.12], [0.05, 0.02], [0.12, 0.11]], [0.028, 0.027, 0.026, 0.025, 0.024, 0.023, 0.022, 0.02, 0.018, 0.015, 0.01]);
          stem(q, [[0.36, -0.12], [0.27, -0.3], [0.13, -0.36], [0.06, -0.46], [0.02, -0.62]], [0.012, 0.018, 0.018, 0.016, 0.01]);
          leaf(q, 0.29, -0.23, 0.2, 0.15, 0, true);
          leaf(q, 0.13, -0.36, 0.17, 0.75, 1);
        });
        p.at(0, -0.45, 0.2, (q) => palmette(q, [leafA, leafB, gold], 5, plan(0)), 0, false, 0.055);
        p.at(0, 0.5, 0.19, (q) => palmette(q, [leafB, leafA, gold], 3, plan(1)), 0, false, 0.055);
        if (story === 1) {
          // One bunch, two thieves, no difference
          p.line(vine, 0.02, [0, -0.2], [0, -0.1]);
          p.at(0, -0.08, 0.27, (q) => grapes(q, berry, lerpColor(berry, white, 0.6), 4), 0, false, 0.05);
          sides((q, s) => {
            if (own[4] > crowd && s > 0) return;
            const leg = foxBody(q, fur, [[0.28, 0.47], [0.38, 0.42], [0.45, 0.3], [0.42, 0.18], [0.36, 0.12], [0.34, 0.03], [0.3, -0.05], [0.24, -0.08]], 0.07);
            leg(0.62, 0.12, -1.25);
            leg(0.9, 0.12, -0.35);
            q.at(0.2, -0.08, 0.098, (h) => foxHead(h, fur, 'sly'), -0.25, false, 0.09);
            q.ball(berry, 0.165, 0.012, 0.042);
            q.disc(lerpColor(berry, white, 0.6), 0.152, -0.003, 0.01);
          });
          return;
        }
        // In every turn of the vine sits a fox, or a bird
        sides((q, s) => {
          const grown = story === 3;
          if (own[s > 0 ? 5 : 6] < crowd) {
            const ring = spiral(0.225, 0.015, 0.125, 0.105, 0.9, 0.9 - TAU * 0.88, 12);
            foxBody(q, coat, ring, 0.075, grown);
            q.at(0.235, 0.05, 0.112, (h) => foxHead(h, coat, own[s > 0 ? 7 : 8] < 0.5 ? 'awake' : 'happy', grown), 0.12, false, 0.09);
          } else q.at(0.21, 0.08, 0.2, (h) => palmette(h, [leafB, leafA, gold], 5, plan(2)), 0, false, 0.055);
        });
        if (story === 0) p.at(0, -0.25, 0.23, (q) => {
          const base = distinct(field, [single ? by(0.85) : near(look, 205, 0.62), gold, white], 70);
          bird(q, { base, wing: deep(look, base, 0.3), beak: gold }, );
          q.arc(vine, 0.03, 0.62, -0.62, 0.1, -0.9, 0.9);
          q.arc(vine, 0.03, 0.62, -0.62, 0.2, -0.9, 0.9);
        }, 0, own[9] < 0.5, 0.05);
        else p.at(0, 0.02, 0.17, (q) => palmette(q, [leafB, leafA, gold], 3, plan(3)), 0, false, 0.06);
      }));
    }
    // Bands between the fields
    const bands = (color: string, width: number) => {
      for (const { x, y } of cells) pen.at(x, y, 1, (p) => {
        p.ctx.beginPath();
        ogee(1)(p.ctx);
        p.ctx.strokeStyle = color;
        p.ctx.lineWidth = Math.max(width, 0.8 / unit);
        p.ctx.lineJoin = 'miter';
        p.ctx.stroke();
      });
    };
    bands(line, 0.062);
    bands(gold, 0.04);
    bands(lerpColor(gold, line, 0.65), 0.008);
    for (const { x, y } of cells) {
      pen.form(gold, starAt(x, y - high, 0.058, 8, 0.72), 0.011);
      pen.disc(single ? by(0.12) : near(look, 5, 0.42), x, y - high, 0.024);
    }
    ctx.restore();
  },
};
