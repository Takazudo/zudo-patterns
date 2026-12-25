import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';
const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'jellySize', label: 'Jelly Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wobble', label: 'Wobble (set to shaking)', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'feast', label: 'Feast (plain to plenty)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.75 }),
];
const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86', '#7d4e37'] : tones([0.98, 0.7, 0.84]),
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
    /** Draws everything in this one colour, for shadows */
    readonly flatColor?: string,
    /** Makes flat drawings larger all round */
    readonly grow = 0,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor, grow } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor, grow / size));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    if (flatColor && this.grow > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = this.grow * 2;
      ctx.strokeStyle = flatColor;
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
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
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 300 ? 16 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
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
      ctx.fillStyle = color.startsWith('#') ? deep(look, color, 0.72) : look.ink;
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(this.grow);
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
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel) + this.grow * 2;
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

// ── Moulds. A jelly stands on y = 0 and grows to y = -tall. ─────────

interface Mould {
  wide: number;
  tall: number;
  /** Outline, clockwise from the lower left. Doubled points make a corner */
  outline: readonly Dot[];
  /** Grooves between the flutes, edges of towers */
  lines: readonly Dot[][];
  /** Rooms for fillings: place and radius */
  rooms: readonly (readonly [number, number, number])[];
  /** Horizontal seams of a layered jelly, as shares of the height */
  layers?: boolean;
  /** Where the eye or the face is */
  mark?: Dot;
  extra?: 'bees' | 'cherries' | 'flag' | 'pearls' | 'leaves' | 'face' | 'eye';
}

const corner = (x: number, y: number): Dot[] => [[x, y], [x, y]];

/** Mirrors a right-hand side, given from the bottom to the top, into a closed outline */
function both(right: readonly Dot[], crest: readonly Dot[] = []): Dot[] {
  const left = right.map(([x, y]): Dot => [-x, y]);
  return [...left, ...crest, ...[...right].reverse()];
}

/** A turned form with flutes. The profile runs upwards as [half width, height]. */
function turned(profile: readonly Dot[], flutes: number, { twist = 0, lobes = 0, foot = 0.03 }: { twist?: number; lobes?: number; foot?: number } = {}) {
  const right = profile.map(([w, h]): Dot => [w, -h]);
  const [topW, topH] = profile[profile.length - 1];
  const crest: Dot[] = [];
  for (let i = 0; i < lobes; i++) for (const t of [0.08, 0.5, 0.92]) crest.push([-topW + ((i + t) / lobes) * topW * 2, -topH - (t === 0.5 ? topW * 0.3 : topW * 0.1)]);
  const lines: Dot[][] = [];
  for (let i = 1; i < flutes; i++) {
    const a = (i / flutes - 0.5) * Math.PI;
    lines.push(profile.map(([w, h]): Dot => [w * Math.sin(a + twist * h), -h + foot * Math.cos(a) * (1 - h / topH)]));
  }
  // The near edge of the foot bulges towards us, one bulge for each flute
  const bottom: Dot[] = [];
  const w0 = profile[0][0];
  for (let i = flutes - 1; i >= 0; i--) for (const t of [0.85, 0.5, 0.15]) {
    const a = ((i + t) / flutes - 0.5) * Math.PI;
    bottom.push([w0 * Math.sin(a), foot * Math.cos(a) + (t === 0.5 ? 0.018 : 0)]);
  }
  return { outline: [...both(right, crest), ...bottom], lines, wide: Math.max(...profile.map(([w]) => w)), tall: topH + (lobes ? topW * 0.3 : 0) };
}

const ringAt = (w: number, h: number, sag = 0.12): Dot[] => Array.from({ length: 9 }, (_, i): Dot => [-w * Math.cos((i / 8) * Math.PI), -h + w * sag * Math.sin((i / 8) * Math.PI)]);
const tower = (x0: number, x1: number, h: number, teeth: number): Dot[] => {
  const points: Dot[] = [];
  const w = (x1 - x0) / (teeth * 2 - 1);
  for (let i = 0; i < teeth; i++) points.push(...corner(x0 + i * 2 * w, i ? -h + 0.055 : -h), ...corner(x0 + i * 2 * w, -h - 0.02), ...corner(x0 + (i * 2 + 1) * w, -h - 0.02), ...corner(x0 + (i * 2 + 1) * w, i < teeth - 1 ? -h + 0.055 : -h));
  return points;
};

const MOULDS: readonly Mould[] = [
  { // The classic: two fluted tiers
    ...turned([[0.44, 0], [0.45, 0.1], [0.41, 0.27], [0.34, 0.31], [0.32, 0.31], [0.32, 0.4], [0.27, 0.58], [0.21, 0.63]], 7, { lobes: 5 }),
    rooms: [[-0.2, -0.15, 0.1], [0.05, -0.17, 0.11], [0.26, -0.14, 0.08], [-0.08, -0.45, 0.095], [0.13, -0.44, 0.08]],
  },
  { // Castle
    wide: 0.47,
    tall: 0.86,
    outline: [...corner(-0.47, 0), ...corner(-0.44, -0.46), ...tower(-0.48, -0.22, 0.5, 3), ...corner(-0.22, -0.36), ...corner(-0.17, -0.36), ...corner(-0.16, -0.7), ...tower(-0.2, 0.2, 0.76, 4), ...corner(0.16, -0.7), ...corner(0.17, -0.36), ...corner(0.22, -0.36), ...tower(0.22, 0.48, 0.5, 3), ...corner(0.44, -0.46), ...corner(0.47, 0), [0.25, 0.035], [0, 0.045], [-0.25, 0.035]],
    lines: [[[-0.2, -0.36], [-0.21, 0.02]], [[0.2, -0.36], [0.21, 0.02]], [[-0.44, -0.44], [-0.24, -0.43]], [[0.24, -0.43], [0.44, -0.44]], [[-0.16, -0.69], [0, -0.675], [0.16, -0.69]], [[-0.075, 0.035], [-0.07, -0.13], [0, -0.21], [0.07, -0.13], [0.075, 0.035]], [[-0.34, -0.22], [-0.34, -0.31]], [[0.34, -0.22], [0.34, -0.31]], [[0, -0.5], [0, -0.6]]],
    rooms: [[-0.33, -0.12, 0.08], [0.33, -0.12, 0.08], [0.0, -0.32, 0.09], [-0.02, -0.56, 0.07]],
    extra: 'flag',
  },
  { // Fish out of a copper mould, tail up
    wide: 0.52,
    tall: 0.66,
    outline: [[-0.5, -0.1], [-0.44, -0.24], [-0.28, -0.33], [-0.08, -0.33], [0.12, -0.3], [0.26, -0.36], [0.3, -0.5], [0.24, -0.62], [0.38, -0.6], [0.42, -0.54], [0.5, -0.64], [0.55, -0.5], [0.46, -0.32], [0.38, -0.14], [0.22, 0.02], [-0.06, 0.05], [-0.36, 0.03], [-0.5, -0.02], [-0.44, -0.06]],
    lines: [[[-0.27, -0.32], [-0.2, -0.16], [-0.27, 0.0]], [[-0.1, -0.24], [-0.05, -0.17], [-0.1, -0.1]], [[0.02, -0.24], [0.07, -0.17], [0.02, -0.1]], [[0.14, -0.22], [0.19, -0.16], [0.13, -0.09]], [[-0.04, -0.09], [0.0, -0.04], [-0.05, 0.01]], [[0.08, -0.09], [0.12, -0.05], [0.07, 0.01]], [[0.32, -0.42], [0.3, -0.56]], [[0.4, -0.42], [0.42, -0.53]], [[0.45, -0.4], [0.51, -0.55]], [[-0.13, -0.33], [-0.02, -0.41], [0.1, -0.31]]],
    rooms: [[-0.05, -0.16, 0.1], [0.17, -0.15, 0.09], [-0.36, -0.06, 0.05]],
    extra: 'eye',
    mark: [-0.36, -0.19],
  },
  { // Crown
    wide: 0.42,
    tall: 0.66,
    outline: [...corner(-0.32, 0), ...corner(-0.34, -0.16), ...corner(-0.42, -0.52), [-0.31, -0.36], ...corner(-0.22, -0.28), [-0.2, -0.44], ...corner(-0.21, -0.58), [-0.12, -0.42], ...corner(-0.08, -0.32), ...corner(0, -0.62), ...corner(0.08, -0.32), [0.12, -0.42], ...corner(0.21, -0.58), [0.2, -0.44], ...corner(0.22, -0.28), [0.31, -0.36], ...corner(0.42, -0.52), ...corner(0.34, -0.16), ...corner(0.32, 0), [0.16, 0.04], [0, 0.05], [-0.16, 0.04]],
    lines: [ringAt(0.34, 0.15), ringAt(0.33, 0.05), [[-0.24, -0.12], [-0.25, -0.26]], [[-0.09, -0.1], [-0.09, -0.3]], [[0.09, -0.1], [0.09, -0.3]], [[0.24, -0.12], [0.25, -0.26]]],
    rooms: [[-0.17, -0.2, 0.07], [0.0, -0.22, 0.09], [0.17, -0.2, 0.07]],
    extra: 'pearls',
  },
  { // Beehive
    wide: 0.42,
    tall: 0.78,
    outline: [...both([[0.36, 0], [0.42, -0.07], [0.37, -0.15], [0.41, -0.22], [0.35, -0.3], [0.37, -0.37], [0.3, -0.45], [0.31, -0.52], [0.22, -0.59], [0.21, -0.66], [0.1, -0.73]], [[-0.04, -0.79], [0.04, -0.79]]), [0.2, 0.04], [0, 0.05], [-0.2, 0.04]],
    lines: [ringAt(0.37, 0.15), ringAt(0.35, 0.3), ringAt(0.3, 0.45), ringAt(0.22, 0.59), ringAt(0.1, 0.72)],
    rooms: [[-0.22, -0.12, 0.08], [0.22, -0.15, 0.09], [-0.12, -0.38, 0.08], [0.14, -0.42, 0.07]],
    extra: 'bees',
  },
  { // Twisted spire
    ...turned([[0.36, 0], [0.37, 0.08], [0.33, 0.24], [0.26, 0.44], [0.18, 0.64], [0.1, 0.82], [0.03, 0.95]], 7, { twist: 1.5 }),
    rooms: [[-0.16, -0.14, 0.08], [0.12, -0.16, 0.09], [-0.02, -0.4, 0.085], [0.02, -0.62, 0.06]],
  },
  { // Wreath with a full hole
    ...turned([[0.45, 0], [0.5, 0.1], [0.5, 0.2], [0.42, 0.31], [0.3, 0.35]], 9, { twist: 1.2, lobes: 6 }),
    rooms: [[-0.3, -0.13, 0.085], [-0.1, -0.13, 0.09], [0.12, -0.14, 0.09], [0.32, -0.13, 0.08]],
    extra: 'cherries',
  },
  { // Four steps, four colours
    wide: 0.45,
    tall: 0.8,
    outline: [...both([...corner(0.45, 0), ...corner(0.43, -0.2), ...corner(0.34, -0.21), ...corner(0.325, -0.41), ...corner(0.24, -0.42), ...corner(0.225, -0.61), ...corner(0.14, -0.62), ...corner(0.125, -0.8)]), [0.22, 0.045], [0, 0.055], [-0.22, 0.045]],
    lines: [ringAt(0.34, 0.21, 0.1), ringAt(0.24, 0.42, 0.1), ringAt(0.14, 0.62, 0.1), [[-0.2, -0.16], [-0.2, 0.0]], [[0.2, -0.16], [0.2, 0.0]], [[0, -0.15], [0, 0.03]], [[-0.1, -0.37], [-0.1, -0.21]], [[0.1, -0.37], [0.1, -0.21]]],
    rooms: [[-0.3, -0.09, 0.07], [0.1, -0.09, 0.08], [0.0, -0.3, 0.08], [0.0, -0.51, 0.07]],
    layers: true,
  },
  { // Rabbit
    wide: 0.33,
    tall: 0.96,
    outline: [...both([[0.2, 0.03], [0.34, 0.0], [0.36, -0.1], [0.31, -0.2], [0.27, -0.32], [0.18, -0.4], [0.24, -0.47], [0.24, -0.58], [0.18, -0.65], [0.21, -0.78], [0.2, -0.93], [0.12, -0.97], [0.06, -0.86], [0.04, -0.7]], []), [0, 0.04]],
    lines: [[[-0.12, -0.38], [0, -0.36], [0.12, -0.38]], [[-0.13, 0.02], [-0.16, -0.1], [-0.3, -0.14]], [[0.13, 0.02], [0.16, -0.1], [0.3, -0.14]], [[-0.12, -0.7], [-0.13, -0.88]], [[0.12, -0.7], [0.13, -0.88]], [[-0.08, -0.26], [0, -0.23], [0.08, -0.26]]],
    rooms: [[-0.07, -0.13, 0.08], [0.1, -0.15, 0.075], [0.0, -0.29, 0.06]],
    extra: 'face',
    mark: [0, -0.52],
  },
  { // Scallop shell
    wide: 0.5,
    tall: 0.64,
    outline: [...corner(-0.2, 0.02), [-0.22, -0.06], [-0.42, -0.17], [-0.5, -0.28], [-0.45, -0.35], [-0.44, -0.44], [-0.35, -0.48], [-0.3, -0.57], [-0.19, -0.56], [-0.1, -0.64], [0, -0.6], [0.1, -0.64], [0.19, -0.56], [0.3, -0.57], [0.35, -0.48], [0.44, -0.44], [0.45, -0.35], [0.5, -0.28], [0.42, -0.17], [0.22, -0.06], ...corner(0.2, 0.02), [0, 0.05]],
    lines: [[[-0.09, -0.02], [-0.28, -0.18], [-0.45, -0.34]], [[-0.05, -0.02], [-0.2, -0.28], [-0.34, -0.47]], [[-0.02, -0.02], [-0.1, -0.32], [-0.17, -0.55]], [[0, -0.02], [0, -0.58]], [[0.02, -0.02], [0.1, -0.32], [0.17, -0.55]], [[0.05, -0.02], [0.2, -0.28], [0.34, -0.47]], [[0.09, -0.02], [0.28, -0.18], [0.45, -0.34]]],
    rooms: [[-0.22, -0.34, 0.08], [0.0, -0.4, 0.09], [0.22, -0.34, 0.08], [0.0, -0.17, 0.06]],
  },
  { // Bear
    wide: 0.34,
    tall: 0.84,
    outline: [...both([[0.2, 0.03], [0.36, 0.0], [0.38, -0.1], [0.28, -0.16], [0.29, -0.24], [0.38, -0.32], [0.36, -0.4], [0.24, -0.4], [0.19, -0.44], [0.26, -0.54], [0.26, -0.66], [0.32, -0.74], [0.27, -0.83], [0.17, -0.8], [0.1, -0.79]]), [0, 0.04]],
    lines: [[[-0.14, -0.42], [0, -0.4], [0.14, -0.42]], [[-0.16, 0.01], [-0.2, -0.09], [-0.32, -0.11]], [[0.16, 0.01], [0.2, -0.09], [0.32, -0.11]], [[-0.2, -0.32], [-0.23, -0.24]], [[0.2, -0.32], [0.23, -0.24]]],
    rooms: [[-0.06, -0.2, 0.1], [0.12, -0.24, 0.07], [0.0, -0.07, 0.055]],
    extra: 'face',
    mark: [0, -0.6],
  },
  { // Swan
    wide: 0.5,
    tall: 0.72,
    outline: [[-0.32, 0.02], [-0.46, -0.1], [-0.56, -0.26], [-0.42, -0.24], [-0.34, -0.34], [-0.18, -0.34], [0.02, -0.28], [0.17, -0.22], [0.24, -0.3], [0.17, -0.44], [0.17, -0.6], [0.28, -0.71], [0.42, -0.67], [0.46, -0.6], [0.55, -0.53], [0.44, -0.53], [0.34, -0.56], [0.31, -0.5], [0.39, -0.34], [0.42, -0.16], [0.32, 0.02], [0, 0.05]],
    lines: [[[0.14, -0.13], [-0.04, -0.06], [-0.26, -0.08], [-0.44, -0.2]], [[0.06, -0.2], [-0.1, -0.15], [-0.36, -0.26]], [[0.4, -0.61], [0.46, -0.58]]],
    rooms: [[-0.2, -0.16, 0.08], [0.02, -0.12, 0.08], [0.24, -0.12, 0.08]],
    extra: 'eye',
    mark: [0.36, -0.62],
  },
  { // Pineapple
    ...turned([[0.26, 0], [0.34, 0.1], [0.37, 0.26], [0.34, 0.44], [0.25, 0.57], [0.13, 0.62]], 1),
    lines: [-1, 1].flatMap((s) => [-0.62, -0.3, 0, 0.3, 0.62].map((k): Dot[] => [0.04, 0.2, 0.36, 0.52].map((h): Dot => [Math.max(-1, Math.min(1, k + s * (h - 0.28) * 1.7)) * 0.34 * Math.sin(0.5 + h * 3.6) ** 0.4, -h]))),
    rooms: [[-0.14, -0.2, 0.09], [0.12, -0.24, 0.09], [-0.02, -0.44, 0.08]],
    extra: 'leaves',
  },
  { // Fluted bombe
    ...turned([[0.4, 0], [0.43, 0.12], [0.41, 0.28], [0.33, 0.44], [0.2, 0.55], [0.06, 0.59]], 8),
    rooms: [[-0.22, -0.16, 0.09], [0.02, -0.17, 0.11], [0.24, -0.18, 0.08], [0.0, -0.4, 0.09]],
    extra: 'cherries',
  },
];

// ── What the cook put in ─────────

type Filling = 'cherries' | 'goldfish' | 'citrus' | 'berries' | 'duck' | 'spectacles' | 'teeth' | 'stars' | 'peas' | 'kiwi' | 'key';
const FILLINGS: readonly Filling[] = ['cherries', 'goldfish', 'citrus', 'stars', 'berries', 'duck', 'kiwi', 'spectacles', 'peas', 'teeth', 'cherries', 'key'];

function cherry(pen: Pen, color: string, x: number, y: number, r: number, stalk = true) {
  if (stalk) pen.curve(near(pen.look, 130, 0.36), 0.014, [[x, y - r * 0.7], [x + r * 0.5, y - r * 1.8], [x + r * 1.4, y - r * 2.4]]);
  pen.ball(color, x, y, r, r * 0.96, 0, 0.014);
  pen.disc(light(pen.look, color, 0.7), x - r * 0.35, y - r * 0.35, r * 0.24, r * 0.17, -0.6);
}

function drawFilling(pen: Pen, kind: Filling, [x, y, r]: readonly [number, number, number], i: number, jelly: string) {
  const { look } = pen;
  const c = (hue: number, level: number) => near(look, hue, level);
  const off = (first: string) => distinct(jelly, [first, look.pale, look.ink], 80);
  if (kind === 'cherries') cherry(pen, off(c(350, 0.46)), x, y, r * 0.72);
  if (kind === 'berries') for (const [dx, dy] of [[-0.45, 0.2], [0.45, 0.25], [0, -0.42]]) pen.ball(off(c(225, 0.36)), x + dx * r, y + dy * r, r * 0.45, r * 0.45, 0, 0.01);
  if (kind === 'peas') {
    if (i % 2) for (const [dx, dy] of [[-0.5, 0], [0.4, 0.3], [0.1, -0.5]]) pen.ball(off(c(110, 0.56)), x + dx * r, y + dy * r, r * 0.36, r * 0.36, 0, 0.01);
    else pen.at(x, y, r, (p) => {
      p.poly(off(c(24, 0.6)), [[-0.7, -0.35], [0.6, -0.5], [0.75, 0.4], [-0.5, 0.55]], 0.12);
    }, i);
  }
  if (kind === 'citrus' || kind === 'kiwi') {
    const peel = off(c(kind === 'citrus' ? 32 : 105, kind === 'citrus' ? 0.62 : 0.4));
    pen.at(x, y, r, (p) => {
      p.ball(peel, 0, 0, 0.95, 0.95, 0, 0.1);
      p.disc(light(look, peel, 0.72), 0, 0, 0.77);
      if (kind === 'citrus') for (let k = 0; k < 7; k++) {
        const a = (k / 7) * TAU;
        p.facet(light(look, peel, 0.2), [0, 0], [Math.cos(a - 0.36) * 0.7, Math.sin(a - 0.36) * 0.7], [Math.cos(a) * 0.76, Math.sin(a) * 0.76], [Math.cos(a + 0.36) * 0.7, Math.sin(a + 0.36) * 0.7]);
      }
      else {
        p.disc(light(look, peel, 0.25), 0, 0, 0.72);
        p.disc(look.pale, 0, 0, 0.26);
        for (let k = 0; k < 9; k++) p.disc(look.ink, Math.cos(k * 0.698) * 0.42, Math.sin(k * 0.698) * 0.42, 0.06, 0.09, k * 0.698);
      }
    }, i * 0.8);
  }
  if (kind === 'stars') pen.form(off(c(48, 0.8)), (d) => {
    for (let k = 0; k < 10; k++) d.lineTo(x + Math.cos(k * 0.628 - 1.57 + i) * r * (k % 2 ? 0.42 : 0.85), y + Math.sin(k * 0.628 - 1.57 + i) * r * (k % 2 ? 0.42 : 0.85));
    d.closePath();
  }, 0.01);
  if (i > 0 && (kind === 'goldfish' || kind === 'duck' || kind === 'spectacles' || kind === 'teeth' || kind === 'key')) {
    // Nobody planned that, so there is only one of it
    for (const [dx, dy, k] of [[-0.3, 0.2, 0.2], [0.35, -0.1, 0.14], [0, -0.5, 0.1]]) pen.arc(withAlpha(look.pale, 0.85), 0.01, x + dx * r, y + dy * r, k * r, 0, TAU);
    return;
  }
  if (kind === 'goldfish') pen.at(x, y, r * 1.7, (p) => {
    const gold = off(c(28, 0.62));
    p.blob(gold, [[0.4, 0], [0.72, -0.4], [0.86, -0.1], [0.8, 0.12], [0.72, 0.42]], 0.05);
    p.blob(gold, [[-0.62, 0.02], [-0.4, -0.32], [0, -0.42], [0.36, -0.16], [0.46, 0.02], [0.3, 0.24], [-0.1, 0.38], [-0.46, 0.28]], 0.05);
    p.blob(light(look, gold, 0.35), [[0.0, 0.02], [0.24, 0.12], [0.16, 0.3], [0.0, 0.2]], 0);
    p.disc(look.pale, -0.34, -0.08, 0.13);
    p.disc(look.ink, -0.36, -0.08, 0.065);
    p.ball(look.ink, -0.6, 0.12, 0.045, 0.06, 0, 0);
  });
  if (kind === 'duck') pen.at(x, y, r * 1.6, (p) => {
    const down = off(c(50, 0.78));
    p.blob(down, [[-0.62, -0.1], [-0.4, -0.02], [-0.1, -0.08], [0.3, 0.0], [0.42, 0.22], [0.2, 0.46], [-0.3, 0.46], [-0.58, 0.2]], 0.05);
    p.ball(down, 0.22, -0.26, 0.27, 0.26, 0, 0.05);
    p.poly(c(22, 0.6), [[0.44, -0.3], [0.7, -0.24], [0.44, -0.12]], 0.04);
    p.disc(look.ink, 0.28, -0.32, 0.045);
    p.curve(deep(look, down, 0.3), 0.05, [[-0.32, 0.1], [-0.1, 0.24], [0.1, 0.1]]);
  });
  if (kind === 'spectacles') pen.at(x, y, r * 1.6, (p) => {
    const horn = off(look.ink);
    for (const s of [-1, 1]) {
      p.disc(withAlpha(look.pale, 0.4), s * 0.36, 0, 0.28);
      p.arc(horn, 0.1, s * 0.36, 0, 0.29, 0, TAU);
    }
    p.curve(horn, 0.09, [[-0.1, -0.06], [0, -0.13], [0.1, -0.06]]);
    p.line(horn, 0.09, [0.64, -0.08], [0.88, -0.34]);
  }, -0.3);
  if (kind === 'teeth') pen.at(x, y, r * 1.5, (p) => {
    const gum = off(c(345, 0.58));
    for (const s of [-1, 1]) {
      p.blob(gum, [[-0.55, s * 0.12], [-0.4, s * 0.42], [0, s * 0.5], [0.4, s * 0.42], [0.55, s * 0.12], [0, s * 0.18]], 0.05);
      for (let k = 0; k < 6; k++) p.box(look.pale, -0.46 + k * 0.155, s > 0 ? 0.03 : -0.24, 0.14, 0.2, 0.05, 0.02);
    }
  }, 0.25);
  if (kind === 'key') pen.at(x, y, r * 1.5, (p) => {
    const iron = off(c(46, 0.72));
    p.line(iron, 0.13, [-0.2, 0], [0.7, 0]);
    p.arc(iron, 0.13, -0.42, 0, 0.22, 0, TAU);
    for (const k of [0.44, 0.68]) p.line(iron, 0.12, [k, 0], [k, 0.24]);
  }, 0.7);
}
// ── Jelly ─────────

interface Serve {
  color: string;
  /** Colours of the layers, from the top to the bottom */
  layers?: readonly string[];
  filling?: Filling;
  /** How far the top leans */
  lean: number;
  /** Width of the shaking */
  shake: number;
  own: readonly number[];
}

/** The palette's own colour, unless it is too dark or too pale for light to go through */
function juicy(look: Look, color: string): string {
  const [low, high] = [toned(look, color, 0.4), toned(look, color, 0.74)];
  return lightness(color) < lightness(low) ? low : lightness(color) > lightness(high) ? high : color;
}

/** Bends a mould: the foot stays on the plate, the top swings */
const swing = (tall: number, lean: number) => ([x, y]: Dot): Dot => {
  const t = Math.max(0, -y / tall);
  return [x + lean * t ** 1.5 + lean * 0.35 * Math.sin(t * 5), y + Math.abs(lean) * 0.12 * t * (x * Math.sign(lean) > 0 ? 1 : -0.4)];
};

function drawJelly(pen: Pen, mould: Mould, { color, layers, filling, lean, shake, own }: Serve) {
  const { ctx, look } = pen;
  const c = (hue: number, level: number) => near(look, hue, level);
  const { outline, lines, rooms, tall, wide, extra, mark } = mould;
  const warp = swing(tall, lean);
  const form = outline.map(warp);
  const trace = (d: Ctx) => traceSmooth(d, form);
  const pale = light(look, color, 0.62);
  const dark = deep(look, color, 0.46);

  // The shaking leaves double lines
  if (shake > 0.02) for (const [k, alpha] of [[-1, 0.6], [1, 0.6], [-1.9, 0.3], [1.9, 0.3]]) {
    const ghost = outline.map(swing(tall, lean + shake * k * 0.62));
    pen.stroke(withAlpha(dark, alpha), 0.013, (d) => traceSmooth(d, ghost));
  }

  // Light comes in at the top and gathers at the lower edge
  const body = ctx.createLinearGradient(0, -tall, 0, 0.05);
  for (const [at, tone] of [[0, light(look, color, 0.45)], [0.28, light(look, color, 0.1)], [0.6, color], [0.84, light(look, color, 0.24)], [1, light(look, color, 0.75)]] as const) body.addColorStop(at, tone);
  pen.form(body, trace, 0.022, deep(look, color, 0.6));
  pen.clip(trace, () => {
    if (layers) layers.forEach((tone, i) => {
      const [y0, y1] = [(-tall * (layers.length - i)) / layers.length, (-tall * (layers.length - i - 1)) / layers.length];
      const layer = ctx.createLinearGradient(0, y0, 0, y1 + 0.05);
      layer.addColorStop(0, deep(look, tone, 0.1));
      layer.addColorStop(0.7, tone);
      layer.addColorStop(1, light(look, tone, 0.55));
      const band: Dot[] = [];
      for (let k = 0; k <= 8; k++) band.push(warp([(k / 4 - 1) * (wide + 0.1), y0 + (i ? 0.045 * Math.sin((k / 8) * Math.PI) : -0.3)]));
      for (let k = 8; k >= 0; k--) band.push(warp([(k / 4 - 1) * (wide + 0.1), y1 + 0.05 * Math.sin((k / 8) * Math.PI) + (i === layers.length - 1 ? 0.05 : 0)]));
      pen.poly(layer, band, 0);
    });
    // The far rim of the plate shows through
    pen.stroke(withAlpha(pale, 0.5), 0.014, (d) => d.ellipse(0, -0.03, wide * 0.86, 0.055, 0, Math.PI, TAU));
    const heart = ctx.createRadialGradient(0, -0.02, 0, 0, -0.02, wide * 0.95);
    heart.addColorStop(0, withAlpha(light(look, color, 0.8), 0.85));
    heart.addColorStop(1, withAlpha(light(look, color, 0.8), 0));
    ctx.save();
    ctx.scale(1, 0.5);
    pen.disc(heart, 0, 0, wide);
    ctx.restore();
    if (filling) {
      rooms.forEach(([x, y, r], i) => drawFilling(pen, filling, [...warp([x, y]), r] as [number, number, number], i, color));
      // They swim a little below the surface
      pen.form(withAlpha(color, 0.2), trace, 0);
    }
    // Shaded side, lit side
    pen.stroke(withAlpha(dark, 0.26), 0.1, (d) => traceSmooth(d, form.map(([x, y]): Dot => [x + 0.03, y + 0.01])));
    pen.stroke(withAlpha(pale, 0.55), 0.035, (d) => traceSmooth(d, form.map(([x, y]): Dot => [x + 0.028, y + 0.025])));
    for (const line of lines) {
      const bent = line.map(warp);
      pen.curve(withAlpha(dark, 0.62), 0.016, bent);
      pen.curve(withAlpha(pale, 0.8), 0.013, bent.map(([x, y]): Dot => [x + 0.02, y + 0.004]));
    }
  });
  pen.stroke(deep(look, color, 0.6), 0.013, trace);

  // ── Shine
  const shine = withAlpha(light(look, look.pale, 0.5), 0.92);
  const [sx, sy] = [-wide * 0.52, -tall * 0.36];
  pen.limb(shine, [warp([sx, sy]), warp([sx * 0.98, sy - 0.1]), warp([sx * 0.86, sy - 0.17])], [0.02, 0.026, 0.014], 0);
  pen.disc(shine, ...warp([sx * 1.0, sy + 0.065]), 0.02);

  // ── What belongs to the mould
  const top = warp([0, -tall]);
  if (extra === 'cherries') {
    const red = distinct(color, [c(350, 0.46), look.pale, look.ink], 80);
    if (mould.tall > 0.5) {
      loopsOfCream(pen, [[-0.07, 0.02], [0.07, 0.02], [0, -0.03]].map(([x, y]) => [top[0] + x, top[1] + y]), 0.075);
      cherry(pen, red, top[0], top[1] - 0.1, 0.058);
    } else for (const [x, y] of [[-0.18, 0.02], [0.18, 0.02], [-0.09, -0.02], [0.09, -0.02], [0, 0.03], [0, -0.09]]) cherry(pen, red, top[0] + x, top[1] + y, 0.062, y < -0.03);
  }
  if (extra === 'flag') {
    pen.line(c(30, 0.4), 0.016, [top[0], top[1] + 0.06], [top[0] + lean * 0.3, top[1] - 0.2]);
    pen.poly(distinct(color, [c(4, 0.5), look.pale], 80), [[top[0] + lean * 0.3, top[1] - 0.2], [top[0] + 0.18 + lean * 0.3, top[1] - 0.15], [top[0] + lean * 0.24, top[1] - 0.09]], 0.012);
  }
  if (extra === 'pearls') for (const [x, y] of [[-0.42, -0.55], [-0.21, -0.61], [0, -0.66], [0.21, -0.61], [0.42, -0.55]]) {
    const [px, py] = warp([x, y]);
    pen.ball(light(look, color, 0.3), px, py, 0.042, 0.042, 0, 0.012);
    pen.disc(shine, px - 0.012, py - 0.014, 0.011);
  }
  if (extra === 'leaves') for (const [x, a] of [[-0.05, -0.7], [0.05, 0.7], [-0.02, -0.35], [0.03, 0.35], [0, 0]]) pen.at(top[0] + x, top[1] + 0.04, 1, (p) => p.blob(c(130, 0.42), [[-0.045, 0], [-0.05, -0.12], [0, -0.27], [0.05, -0.12], [0.045, 0]], 0.012), a);
  if (extra === 'bees') {
    pen.ball(deep(look, color, 0.72), ...warp([0, -0.2]), 0.075, 0.085, 0, 0.012);
    for (const [x, y, s] of [[-0.52, -0.5, 1], [0.46, -0.72, -1], [0.5, -0.3, 1]]) pen.at(x, y, s, (p) => {
      for (const k of [-0.02, 0.025]) p.ball(withAlpha(look.pale, 0.9), k, -0.045, 0.026, 0.04, k * 9, 0.007);
      p.ball(c(48, 0.76), 0, 0, 0.062, 0.042, 0, 0.012);
      for (const k of [-0.012, 0.022]) p.line(look.ink, 0.015, [k, -0.032], [k, 0.032]);
      p.disc(look.ink, -0.052, -0.004, 0.019);
    });
  }
  if (extra === 'eye' && mark) {
    pen.ball(light(look, color, 0.75), ...warp(mark), 0.03, 0.03, 0, 0.012);
    pen.disc(look.ink, ...warp(mark), 0.015);
  }
  if (extra === 'face' && mark) {
    for (const s of [-1, 1]) pen.disc(look.ink, ...warp([s * 0.09, mark[1] - 0.03]), 0.022);
    const [nx, ny] = warp([0, mark[1] + 0.045]);
    pen.disc(light(look, color, 0.6), nx, ny, 0.075, 0.056);
    pen.disc(look.ink, nx, ny - 0.02, 0.026, 0.019);
    pen.curve(look.ink, 0.012, [[nx - 0.035, ny + 0.015], [nx, ny + 0.03], [nx + 0.035, ny + 0.015]]);
  }
  if (own[0] < 0.4 && !extra && lean < 0.4) cherry(pen, distinct(color, [c(350, 0.46), look.pale], 80), top[0], top[1] - 0.02, 0.055);
}

function loopsOfCream(pen: Pen, points: readonly (readonly number[])[], r: number) {
  const cream = light(pen.look, pen.look.pale, 0.2);
  for (const [x, y] of points) pen.ball(cream, x, y, r, r * 0.78, 0, 0.012);
}

/** The mould it came from: the same form in copper, with a ring to hang it up */
function drawCopper(pen: Pen, mould: Mould) {
  const { ctx, look } = pen;
  const metal = near(look, 22, 0.52);
  const sheen = ctx.createLinearGradient(-mould.wide, 0, mould.wide, 0);
  for (const [at, tone] of [[0, deep(look, metal, 0.35)], [0.22, light(look, metal, 0.55)], [0.42, metal], [0.7, deep(look, metal, 0.28)], [0.88, light(look, metal, 0.2)], [1, deep(look, metal, 0.4)]] as const) sheen.addColorStop(at, tone);
  pen.form(sheen, (d) => traceSmooth(d, mould.outline), undefined, deep(look, metal, 0.72));
  pen.clip((d) => traceSmooth(d, mould.outline), () => {
    for (const line of mould.lines) {
      pen.curve(deep(look, metal, 0.5), 0.018, line);
      pen.curve(light(look, metal, 0.6), 0.012, line.map(([x, y]): Dot => [x + 0.018, y]));
    }
  });
  pen.ball(metal, 0, 0.025, mould.wide + 0.03, 0.045);
  pen.stroke(light(look, metal, 0.5), 0.012, (d) => d.ellipse(0, 0.02, mould.wide, 0.028, 0, Math.PI * 1.05, Math.PI * 1.6));
  return metal;
}

/** Plate or cake stand; the colour of the jelly lies on it and on the cloth */
function drawStand(pen: Pen, wide: number, lift: number, color: string) {
  const { ctx, look } = pen;
  const china = light(look, look.pale, 0.2);
  const glow = (y: number, rx: number, ry: number, alpha: number) => {
    ctx.save();
    ctx.translate(0.04, y);
    ctx.scale(1, ry / rx);
    const pool = ctx.createRadialGradient(0, 0, rx * 0.2, 0, 0, rx);
    pool.addColorStop(0, withAlpha(color, alpha));
    pool.addColorStop(0.55, withAlpha(light(look, color, 0.3), alpha * 0.7));
    pool.addColorStop(1, withAlpha(color, 0));
    pen.disc(pool, 0, 0, rx);
    ctx.restore();
  };
  glow(0.09, wide * 1.75, 0.17, 0.7);
  if (lift > 0) {
    pen.ball(china, 0, 0.05, wide * 0.52, 0.05);
    pen.limb(china, [[0, 0.03], [0, -lift * 0.5], [0, -lift + 0.03]], [0.085, 0.034, 0.07]);
    pen.ball(light(look, color, 0.3), 0, -lift * 0.5, 0.052, 0.035);
  }
  const y = -lift + 0.035;
  if (lift > 0) for (let i = 0; i < 9; i++) pen.disc(china, (i / 8 - 0.5) * 2 * (wide + 0.06), y + 0.045 + 0.03 * Math.sin((i / 8) * Math.PI), 0.034, 0.03);
  pen.ball(china, 0, y, wide + 0.13, 0.085);
  pen.clip((d) => d.ellipse(0, y, wide + 0.13, 0.085, 0, 0, TAU), () => {
    glow(y + 0.01, wide * 1.35, 0.1, 0.95);
    // Bright curls of light in front of the foot
    for (const [r, a] of [[0.98, 0.95], [1.12, 0.6]]) pen.stroke(withAlpha(light(look, color, 0.82), a), 0.014, (d) => d.ellipse(0.02, y - 0.008, wide * r, 0.062 * r, 0, 0.35, Math.PI - 0.6));
  });
}

// ── Guests and cutlery ─────────

/** A spoon that has made up its mind */
function spoonWalker(pen: Pen, x: number, y: number, size: number, step: number, bib: string, mirror: boolean) {
  const { look } = pen;
  const steel = near(look, 210, 0.74);
  pen.at(x, y, size, (p) => {
    const [a, b] = [Math.sin(step) * 0.13, -Math.sin(step) * 0.13];
    for (const [foot, up] of [[a, 0], [b, 0.05]]) {
      p.curve(look.ink, 0.04, [[0, -0.28], [foot * 0.8 + 0.04, -0.15 - up], [foot, -0.02 - up]]);
      p.line(look.ink, 0.05, [foot, -0.02 - up], [foot + 0.07, -0.02 - up]);
    }
    p.limb(steel, [[0, -0.27], [0.01, -0.5], [0.02, -0.68]], [0.05, 0.03, 0.035]);
    p.ball(steel, 0.05, -0.88, 0.16, 0.22, 0.12);
    p.ball(deep(look, steel, 0.2), 0.055, -0.87, 0.115, 0.17, 0.12, 0);
    p.curve(light(look, steel, 0.75), 0.03, [[-0.02, -0.82], [-0.02, -0.92], [0.04, -1.0]]);
    for (const k of [0.07, 0.15]) p.disc(look.ink, k, -0.9, 0.018, 0.026);
    p.curve(look.ink, 0.018, [[0.07, -0.81], [0.11, -0.79], [0.15, -0.82]]);
    p.poly(bib, [[-0.06, -0.65], [0.1, -0.65], [0.05, -0.46]], 0.018);
    p.curve(look.ink, 0.035, [[0.01, -0.52], [0.12, -0.5], [0.2, -0.58]]);
  }, 0.1, mirror);
}

/** Sits down, and everything shakes */
function elephant(pen: Pen, napkin: string, spoonful: string, jolt: number) {
  const { look } = pen;
  const c = (hue: number, level: number) => near(look, hue, level);
  const hide = lerpColor(c(215, 0.56), toned(look, look.ink, 0.55), 0.45);
  const shade = deep(look, hide, 0.2);
  pen.blob(shade, [[-0.62, 0.2], [-0.6, -0.2], [-0.42, -0.42], [0, -0.5], [0.42, -0.42], [0.6, -0.2], [0.62, 0.2]]);
  for (const s of [-1, 1]) {
    pen.blob(hide, [[s * 0.22, -0.95], [s * 0.42, -1.04], [s * 0.62, -0.92], [s * 0.66, -0.66], [s * 0.52, -0.44], [s * 0.34, -0.46], [s * 0.22, -0.62]]);
    pen.blob(lerpColor(hide, c(345, 0.68), 0.45), [[s * 0.28, -0.88], [s * 0.42, -0.95], [s * 0.55, -0.86], [s * 0.57, -0.68], [s * 0.47, -0.54], [s * 0.34, -0.58]], 0);
  }
  pen.blob(napkin, [[-0.3, -0.42], [0, -0.5], [0.3, -0.42], [0.34, -0.1], [0.2, 0.1], [-0.2, 0.1], [-0.34, -0.1]]);
  for (const [x, y] of [[-0.16, -0.2], [0.14, -0.24], [0, -0.06], [-0.2, -0.02], [0.22, -0.06]]) pen.disc(light(look, napkin, 0.55), x, y, 0.035);
  for (const s of [-1, 1]) pen.poly(napkin, [[s * 0.27, -0.45], [s * 0.44, -0.55], [s * 0.42, -0.38]]);
  pen.blob(hide, [[-0.27, -0.62], [-0.3, -0.85], [-0.2, -1.05], [0, -1.12], [0.2, -1.05], [0.3, -0.85], [0.27, -0.62], [0.14, -0.48], [-0.14, -0.48]]);
  for (const s of [-1, 1]) {
    pen.blob(look.pale, [[s * 0.12, -0.55], [s * 0.21, -0.57], [s * 0.26, -0.4], [s * 0.2, -0.41]]);
    pen.disc(look.ink, s * 0.165, -0.83, 0.027);
    pen.disc(look.pale, s * 0.165 - 0.009, -0.84, 0.008);
    pen.curve(deep(look, hide, 0.6), 0.015, [[s * 0.12, -0.925], [s * 0.165, -0.95], [s * 0.21, -0.935]]);
    pen.disc(withAlpha(c(345, 0.6), 0.6), s * 0.215, -0.735, 0.042, 0.03);
  }
  // The trunk already holds a spoon
  const trunk: Dot[] = [[0, -0.76], [0.01, -0.56], [0.08, -0.34], [0.26, -0.28], [0.4, -0.4], [0.42, -0.54]];
  pen.line(light(look, look.ink, 0.72), 0.034, [0.36, -0.5], [0.58, -0.72]);
  pen.ball(light(look, look.ink, 0.72), 0.65, -0.79, 0.105, 0.07, -0.75);
  pen.blob(spoonful, [[0.57, -0.78], [0.62, -0.92], [0.74, -0.94], [0.74, -0.8], [0.66, -0.74]], 0.014);
  pen.limb(hide, trunk, [0.13, 0.105, 0.088, 0.076, 0.064, 0.056]);
  sampleLimb(trunk, [0.12, 0.1, 0.085, 0.072, 0.06, 0.05], 4).forEach(([x, y, w], i) => {
    if (i > 2 && i % 2 === 0 && i < 18) pen.arc(shade, 0.016, x, y, w * 0.8, 0.3 + i * 0.06, 2.0 + i * 0.06);
  });
  // A small paper crown from the cracker
  pen.poly(c(48, 0.74), [[-0.15, -1.07], [-0.18, -1.22], [-0.08, -1.14], [0, -1.26], [0.08, -1.14], [0.18, -1.22], [0.15, -1.07], [0, -1.11]]);
  if (jolt > 0.1) for (const s of [-1, 1]) for (const k of [0, 1, 2]) pen.curve(withAlpha(look.night ? look.pale : look.ink, 0.7), 0.02, [[s * (0.66 + k * 0.06), -0.14 + k * 0.02], [s * (0.72 + k * 0.06), -0.22], [s * (0.7 + k * 0.06), -0.33 - k * 0.03]]);
}

/** An empty plate still glows a little */
function leftovers(pen: Pen, color: string, own: readonly number[]) {
  drawStand(pen, 0.26, 0, color);
  for (const [k, x, y, s] of [[0, -0.12, 0, 0.075], [1, 0.08, 0.01, 0.055], [2, 0.17, -0.005, 0.03]]) pen.at(x, y, s, (p) => {
    p.poly(color, [[-1, -0.7], [0.5, -1.1], [1.1, 0.3], [-0.6, 0.6]], 0.2);
    p.poly(light(p.look, color, 0.6), [[-0.7, -0.5], [0.2, -0.7], [-0.4, 0.2]], 0);
  }, own[k] - 0.5);
}

/** Little glasses with cubes, stripes and a long spoon */
function glassCup(pen: Pen, color: string, second: string, kind: number, own: readonly number[]) {
  const { ctx, look } = pen;
  const rim = light(look, look.pale, 0.3);
  const cup = (d: Ctx) => {
    d.moveTo(-0.24, -0.72);
    d.bezierCurveTo(-0.24, -0.42, -0.14, -0.3, 0, -0.29);
    d.bezierCurveTo(0.14, -0.3, 0.24, -0.42, 0.24, -0.72);
    d.closePath();
  };
  pen.disc(withAlpha(color, 0.55), 0.03, 0.07, 0.32, 0.075);
  pen.ball(rim, 0, 0.03, 0.17, 0.04);
  pen.line(deep(look, rim, 0.5), 0.05, [0, 0.02], [0, -0.3]);
  pen.line(rim, 0.03, [0, 0.02], [0, -0.3]);
  if (kind === 1) for (const [x, y, k] of [[-0.12, -0.72, 0], [0.11, -0.74, 1], [0, -0.86, 0]]) pen.at(x, y, 1, (p) => {
    p.poly(light(look, k ? second : color, 0.1), [[-0.09, -0.07], [0.07, -0.09], [0.1, 0.06], [-0.07, 0.09]], 0.016);
    p.poly(withAlpha(look.pale, 0.6), [[-0.07, -0.05], [0.0, -0.06], [-0.05, 0.03]], 0);
  }, own[5 + k] - 0.5);
  if (kind === 2) loopsOfCream(pen, [[-0.12, -0.74], [0.12, -0.74], [0, -0.8]], 0.12);
  const body = ctx.createLinearGradient(0, -0.72, 0, -0.29);
  body.addColorStop(0, light(look, color, 0.2));
  body.addColorStop(0.6, color);
  body.addColorStop(1, light(look, color, 0.65));
  pen.form(body, cup, 0.024, deep(look, color, 0.6));
  pen.clip(cup, () => {
    pen.flat(withAlpha(light(look, second, 0.1), 0.95), -0.3, -0.58, 0.6, 0.09);
    pen.flat(withAlpha(look.pale, 0.8), -0.3, -0.49, 0.6, 0.03);
    pen.curve(withAlpha(look.pale, 0.9), 0.028, [[-0.18, -0.66], [-0.16, -0.5], [-0.09, -0.4]]);
  });
  pen.stroke(rim, 0.024, (d) => d.ellipse(0, -0.72, 0.245, 0.03, 0, 0, Math.PI));
  if (kind === 0) {
    pen.ball(light(look, color, 0.25), 0, -0.73, 0.2, 0.1, 0, 0.016);
    cherry(pen, distinct(color, [near(look, 350, 0.46), look.pale], 80), 0, -0.84, 0.065);
  }
  if (kind === 2) cherry(pen, distinct(look.pale, [near(look, 350, 0.46), look.ink], 80), 0, -0.93, 0.065);
}
const ACROSS = 1.2;
const DOWN = 1.56;

type Course = 'grand' | 'pair' | 'lifted' | 'glasses' | 'elephant' | 'low';
const MENU: readonly Course[] = ['grand', 'pair', 'grand', 'glasses', 'low', 'grand', 'elephant', 'pair', 'grand', 'lifted', 'low'];
const LOW = [2, 6, 9, 11];

// scheme-mode: semantic — a dining room toned from the bg, foregrounds for jelly, copper and napkins
export const jellyMouldBanquet: PatternGenerator = {
  name: 'jelly-mould-banquet',
  displayName: 'Jelly Mould Banquet',
  description:
    'A banquet of glowing, wobbling jellies on cake stands: castles, fish, crowns, beehives, rabbits and fluted towers with cherries, layers and a goldfish by mistake. Spoons sneak along the table, copper moulds shine, and everything shakes when the elephant sits down.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const jellySize = getParam(options, paramDefs, 'jellySize');
    const wobble = getParam(options, paramDefs, 'wobble');
    const feast = getParam(options, paramDefs, 'feast');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.36, 145);
    const scene = rolls(forkRand(rand), 9);
    const placeAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights, single } = look;
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(scene[0] - 0.5) * ACROSS, 0.42 + (scene[1] - 0.5) * 0.3];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const c = (hue: number, level: number) => near(look, hue, level);

    const hue = pick([205, 160, 270, 340], scene[2]);
    const wall = night ? lerpColor(bg, c(hue, 0.24), 0.4) : lerpColor(bg, c(hue, 0.74), single ? 0.35 : 0.5);
    const paper = lerpColor(wall, night ? pale : ink, 0.06);
    const cloth = night ? lerpColor(bg, pale, 0.34) : light(look, pale, 0.2);
    const fold = lerpColor(cloth, night ? bg : c(hue, 0.5), 0.3);
    pen.flat(wall, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);

    const stride = pick([3, 5, 9], scene[3]);
    const course = pick([3, 4, 7], scene[4]);
    const taste = pick([5, 7], scene[5]);
    for (let row = Math.floor((-halfY - offY) / DOWN) - 1; row <= Math.ceil((halfY - offY) / DOWN) + 1; row++) {
      const y = offY + row * DOWN;
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      const menuAt = (col: number) => MENU[wrap(col * course + row * 5 + Math.floor(scene[6] * MENU.length), MENU.length)];
      const places: { col: number; x: number; own: number[]; menu: Course }[] = [];
      for (let col = Math.floor((-halfX - shift) / ACROSS) - 2; col <= Math.ceil((halfX - shift) / ACROSS) + 2; col++) {
        const own = rolls(placeAt(row, col), 40);
        places.push({ col, x: shift + (col + 0.5) * ACROSS, own, menu: menuAt(col) });
      }

      // ── Wallpaper: small quiet flowers
      for (const { x } of places) for (let i = 0; i < 12; i++) {
        const [fx, fy] = [x + ((i % 4) - 1.5 + (Math.floor(i / 4) % 2) * 0.5) * 0.3, y - 0.98 + Math.floor(i / 4) * 0.3];
        for (let k = 0; k < 5; k++) pen.disc(paper, fx + Math.cos(k * 1.257 + i) * 0.034, fy + Math.sin(k * 1.257 + i) * 0.034, 0.024);
      }

      // ── The colours of the row
      const clear = brights.map((color) => juicy(look, color)).filter((color) => distinct(wall, [color, wall], 70) === color);
      const colors = clear.length > 1 ? clear : [0.36, 0.52, 0.68].map((level) => toned(look, brights[0], level)).filter((color) => distinct(wall, [color, wall], 34) === color);
      const pool = colors.length > 0 ? colors : [ink];
      const colorOf = (col: number, k: number) => pool[wrap(col * 2 + row + k + Math.floor(scene[8] * pool.length), pool.length)];

      // Guests sit behind the table
      for (const { x, own, menu, col } of places) if (menu === 'elephant') pen.at(x, y - 0.02, 0.98 * jellySize ** 0.5, (p) => elephant(p, distinct(wall, [pick(brights, own[1]), pale], 60), colorOf(col, 1), wobble), 0, own[2] < 0.5);

      // ── The table
      const flap = (x: number, w: number) => (d: Ctx) => {
        d.moveTo(x - w / 2, y + 0.16);
        d.lineTo(x - w / 2, y + 0.36);
        for (let i = 0; i < 4; i++) d.quadraticCurveTo(x - w / 2 + ((i + 0.5) * w) / 4, y + 0.5, x - w / 2 + ((i + 1) * w) / 4, y + 0.36);
        d.lineTo(x + w / 2, y + 0.16);
        d.closePath();
      };
      const trim = pick(brights, scene[7]);
      for (const { x } of places) {
        pen.form(fold, flap(x, ACROSS), 0);
        pen.clip(flap(x, ACROSS), () => {
          for (let i = 0; i < 4; i++) {
            const at = x - ACROSS / 2 + ((i + 0.5) * ACROSS) / 4;
            pen.facet(cloth, [at - 0.09, y + 0.16], [at + 0.05, y + 0.16], [at + 0.1, y + 0.5], [at - 0.13, y + 0.5]);
            pen.ball(light(look, trim, 0.1), at, y + 0.37, 0.034, 0.034, 0, 0);
          }
        });
        pen.stroke(deep(look, cloth, 0.55), 0.016, (d) => {
          d.moveTo(x - ACROSS / 2, y + 0.36);
          for (let i = 0; i < 4; i++) d.quadraticCurveTo(x - ACROSS / 2 + ((i + 0.5) * ACROSS) / 4, y + 0.5, x - ACROSS / 2 + ((i + 1) * ACROSS) / 4, y + 0.36);
        });
      }
      pen.flat(cloth, -halfX - 1, y - 0.1, halfX * 2 + 2, 0.28);
      pen.line(deep(look, cloth, night ? 0.5 : 0.3), 0.014, [-halfX - 1, y - 0.1], [halfX + 1, y - 0.1]);
      pen.line(light(look, cloth, 0.4), 0.02, [-halfX - 1, y + 0.17], [halfX + 1, y + 0.17]);

      const serve = (p: Pen, at: number, col: number, k: number, own: readonly number[], calm = 1) => {
        const mould = MOULDS[at];
        const color = colorOf(col, k);
        // The closer the elephant, the wilder
        const near = [0, 1, 2, 3].find((far) => menuAt(col - far) === 'elephant' || menuAt(col + far) === 'elephant') ?? 4;
        const force = wobble * (1.25 - near * 0.17) * calm;
        const lean = (own[3 + k] < 0.5 ? -1 : 1) * (0.25 + own[5 + k] * 0.75) * force * 0.24;
        const others = pool.filter((other) => other !== color);
        const second = distinct(color, [others[Math.floor(own[7 + k] * others.length)] ?? pale, pale], 60);
        const layered = mould.layers || own[9 + k] < 0.24;
        const wish = FILLINGS[wrap(col * taste + row * 4 + k * 3 + Math.floor(scene[1] * FILLINGS.length), FILLINGS.length)];
        const filling = own[11 + k] < feast && !(layered && own[13] < 0.6) ? wish : undefined;
        return { mould, color, draw: () => drawJelly(p, mould, { color, layers: layered ? [color, light(look, color, 0.72), second, color] : undefined, filling, lean, shake: force * 0.12, own: own.slice(14) }) };
      };
      const halo = (hx: number, hy: number, r: number, color: string) => {
        const glow = ctx.createRadialGradient(hx, hy, r * 0.2, hx, hy, r);
        glow.addColorStop(0, withAlpha(light(look, color, night ? 0.2 : 0.5), night ? 0.5 : 0.6));
        glow.addColorStop(1, withAlpha(light(look, color, night ? 0.2 : 0.5), 0));
        pen.disc(glow, hx, hy, r);
      };

      for (const { col, x, own, menu } of places) {
        const tilt = menu === 'elephant' ? 0 : (own[30] - 0.5) * 0.02;
        const next = wrap(col * stride + row * 4 + Math.floor(scene[0] * MOULDS.length), MOULDS.length);
        if (menu === 'grand' || menu === 'low') {
          const at = menu === 'low' ? LOW[wrap(next, LOW.length)] : next;
          const size = jellySize * (menu === 'grand' ? 1.02 : 0.98);
          const lift = LOW.includes(at) ? 0.34 : MOULDS[at].tall > 0.8 ? 0.08 + own[31] * 0.1 : 0.2 + own[31] * 0.12;
          halo(x, y - lift - 0.32, 0.78, colorOf(col, 0));
          pen.at(x, y + 0.02, size, (p) => {
            drawStand(p, MOULDS[at].wide, lift, colorOf(col, 0));
            p.at(0, -lift + 0.02, 1, (q) => serve(q, at, col, 0, own).draw());
          }, tilt);
        } else if (menu === 'pair') {
          [-1, 1].forEach((s, k) => {
            const at = wrap(next + k * 5 + 1, MOULDS.length);
            const lift = k ? 0.1 : 0;
            pen.at(x + s * 0.31, y + (k ? -0.01 : 0.06), jellySize * (k ? 0.64 : 0.54), (p) => {
              p.at(0, -lift + 0.02, 1, (q) => {
                const dish = serve(q, at, col + 1 + k, k, own);
                halo(0, -0.3, 0.72, dish.color);
                q.at(0, lift - 0.02, 1, (r) => drawStand(r, dish.mould.wide * 0.96, lift, dish.color));
                dish.draw();
              });
            });
          });
        } else if (menu === 'lifted') {
          // The mould comes off with a sound that nobody can write
          const at = pick([0, 13, 5, 9], own[20]);
          const size = jellySize * 0.74;
          halo(x - 0.06, y - 0.3, 0.6, colorOf(col, 0));
          pen.at(x - 0.06, y + 0.02, size, (p) => {
            const dish = serve(p, at, col, 0, own, 1.5);
            drawStand(p, dish.mould.wide, 0, dish.color);
            dish.draw();
            p.at(0.22, -0.72, 1.06, (q) => {
              const metal = drawCopper(q, MOULDS[at]);
              q.arc(metal, 0.03, 0, -MOULDS[at].tall - 0.05, 0.05, 0, TAU);
            }, 0.34);
            for (const [k, long] of [[-0.42, 0.13], [-0.5, 0.2], [-0.42, 0.28]].entries()) p.curve(withAlpha(night ? pale : ink, 0.65), 0.018, [[long[0], -0.66 - k * 0.11], [long[0] - 0.08, -0.72 - k * 0.12], [long[0] - 0.1, -0.82 - k * 0.12]]);
          });
        } else if (menu === 'elephant') pen.at(x, y + 0.02, 0.8, (p) => leftovers(p, colorOf(col, 1), own));
        else if (menu === 'glasses') {
          for (const [k, dx, s] of [[0, -0.36, 0.72], [1, 0.0, 0.92], [2, 0.37, 0.72]]) pen.at(x + dx, y + (k === 1 ? -0.01 : 0.06), jellySize * s, (p) => glassCup(p, colorOf(col, k), distinct(colorOf(col, k), [colorOf(col, k + 1), pale], 50), (k + Math.floor(own[21] * 3)) % 3, own), (own[22 + k] - 0.5) * wobble * 0.24);
        }

      }
      // ── Between the plates
      for (const { col, x, own } of places) {
        const gap = x + ACROSS / 2;
        const small = own[32];
        if (small < feast * 0.42) {
          for (let k = 0; k < 2 + Math.floor(own[33] * 2); k++) spoonWalker(pen, gap - 0.16 + k * 0.16, y + 0.17, 0.33 - k * 0.02, own[34] * 6 + k * 2, distinct(cloth, [brights[wrap(k + col * 2, brights.length)], ink], 60), own[35] < 0.5);
        } else if (small < feast * 0.66) {
          pen.at(gap, y + 0.13, 0.42, (p) => {
            const mould = MOULDS[pick([0, 5, 13, 6], own[36])];
            p.disc(withAlpha(ink, 0.22), 0.06, 0.04, 0.5, 0.07);
            const metal = drawCopper(p, mould);
            p.arc(metal, 0.04, 0, -mould.tall - 0.06, 0.06, 0, TAU);
          }, 0);
        } else if (small < feast) {
          for (const [dx, dy, r] of [[-0.09, 0, 0.055], [0.05, 0.015, 0.06], [-0.01, -0.09 - wobble * 0.12, 0.052]]) cherry(pen, c(350, 0.46), gap + dx, y + 0.12 + dy, r, dy <= 0);
        }
      }
    }
    ctx.restore();
  },
};
