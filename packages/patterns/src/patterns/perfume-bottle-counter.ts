import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bottleSize', label: 'Bottle Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'facets', label: 'Facets', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'scent', label: 'Scent', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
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


const on = (r: number, turn: number, x = 0, y = 0): Dot => [x + Math.cos(turn) * r, y + Math.sin(turn) * r];
const metalOf = (look: Look) => near(look, 44, 0.68);

// ── Bottles. The foot stands on (0, 0), up is -y, a tall bottle is about one unit high. ─────────

interface Facet {
  points: Dot[];
  /** From dark (-1) to bright (1) */
  tone: number;
}
interface Form {
  w: number;
  h: number;
  trace: (c: Ctx) => void;
  cut: (n: number) => Facet[];
}

const TONES = [0.75, -0.35, 0.25, -0.8, 0.5, -0.1, -0.55, 0.95];
const toneAt = (i: number) => TONES[((i % TONES.length) + TONES.length) % TONES.length];

/** Upright cuts around a round or many-sided body */
const columns = (w: number, h: number) => (n: number): Facet[] =>
  Array.from({ length: n }, (_, i) => {
    const [a, b] = [i, i + 1].map((k) => (-Math.cos((k / n) * Math.PI) * w) / 2);
    return { points: [[a, 0], [b, 0], [b * 0.86, -h], [a * 0.86, -h]], tone: toneAt(i) };
  });
/** Cuts that fan out from one point */
const rays = (x: number, y: number, reach: number, from: number, to: number, more = 1) => (n: number): Facet[] =>
  Array.from({ length: Math.round(n * more) }, (_, i, { length } = { length: Math.round(n * more) }) => ({
    points: [[x, y], on(reach, mix(from, to, i / length), x, y), on(reach, mix(from, to, (i + 1) / length), x, y)],
    tone: toneAt(i * 3),
  }));
/** A table with steps around it, as on a gemstone */
const steps = (w: number, h: number) => (n: number): Facet[] => {
  const ring = (k: number): Dot[] => [[-w * k * 0.34, -h / 2 - h * k * 0.5], [w * k * 0.34, -h / 2 - h * k * 0.5], [w * k * 0.5, -h / 2 - h * k * 0.32], [w * k * 0.5, -h / 2 + h * k * 0.32], [w * k * 0.34, -h / 2 + h * k * 0.5], [-w * k * 0.34, -h / 2 + h * k * 0.5], [-w * k * 0.5, -h / 2 + h * k * 0.32], [-w * k * 0.5, -h / 2 - h * k * 0.32]];
  const sizes = n > 6 ? [1.1, 0.74, 0.44] : [1.1, 0.56];
  const facets: Facet[] = [];
  for (let s = 0; s < sizes.length - 1; s++) {
    const [outer, inner] = [ring(sizes[s]), ring(sizes[s + 1])];
    for (let i = 0; i < 8; i++) facets.push({ points: [outer[i], outer[(i + 1) % 8], inner[(i + 1) % 8], inner[i]], tone: [0.95, 0.3, -0.5, -0.8, -0.3, -0.6, 0.4, 0.8][i] * (s ? -0.7 : 1) });
  }
  facets.push({ points: ring(sizes[sizes.length - 1]), tone: 0.15 });
  return facets;
};
/** A net of diamonds, each with a bright and a dark half */
const diamonds = (w: number, h: number) => (n: number): Facet[] => {
  const wide = w / Math.max(2, Math.round(n * 0.45));
  const tall = wide * 1.25;
  const facets: Facet[] = [];
  for (let row = 0; row * tall * 0.5 < h + tall; row++) for (let i = -Math.ceil(w / wide); i <= Math.ceil(w / wide); i++) {
    const [x, y] = [(i + (row % 2) * 0.5) * wide, -row * tall * 0.5];
    if (Math.abs(x) > w * 0.62) continue;
    facets.push({ points: [[x, y - tall / 2], [x + wide / 2, y], [x, y + tall / 2]], tone: -0.55 + toneAt(row + i) * 0.2 });
    facets.push({ points: [[x, y - tall / 2], [x - wide / 2, y], [x, y + tall / 2]], tone: 0.55 + toneAt(row * 3 + i) * 0.3 });
  }
  return facets;
};
/** Flutes that twist around the body */
const twists = (w: number, h: number) => (n: number): Facet[] =>
  Array.from({ length: n + 4 }, (_, i) => {
    const line = (k: number): Dot[] => Array.from({ length: 7 }, (_, s) => {
      const t = s / 6;
      return [w * ((k - 2) / n - 0.5 + (t - 0.5) * 0.5 + Math.sin(t * Math.PI * 2) * 0.05), -t * h * 1.05] as const;
    });
    return { points: [...line(i), ...line(i + 1).reverse()], tone: toneAt(i) };
  });
/** Rings one above the other */
const rings = (w: number, h: number) => (n: number): Facet[] =>
  Array.from({ length: n }, (_, i) => {
    const [a, b] = [(-h * i) / n, (-h * (i + 1)) / n];
    const mid = mix(a, b, 0.45);
    return [
      { points: [[-w, a], [w, a], [w, mid], [-w, mid]] as Dot[], tone: -0.5 },
      { points: [[-w, mid], [w, mid], [w, b], [-w, b]] as Dot[], tone: 0.55 },
    ];
  }).flat();

const FORMS: readonly Form[] = [
  // A square block with cut corners
  { w: 0.66, h: 0.62, cut: steps(0.66, 0.62), trace: (c) => {
    for (const [x, y] of [[-0.25, 0], [0.25, 0], [0.33, -0.08], [0.33, -0.52], [0.23, -0.62], [-0.23, -0.62], [-0.33, -0.52], [-0.33, -0.08]]) c.lineTo(x, y);
    c.closePath();
  } },
  // A round disc with a sunburst
  { w: 0.72, h: 0.72, cut: rays(0, -0.36, 0.5, 0, TAU, 2), trace: (c) => {
    c.moveTo(-0.17, 0);
    c.lineTo(0.17, 0);
    c.lineTo(0.15, -0.05);
    c.bezierCurveTo(0.48, -0.16, 0.44, -0.7, 0.06, -0.72);
    c.lineTo(-0.06, -0.72);
    c.bezierCurveTo(-0.44, -0.7, -0.48, -0.16, -0.15, -0.05);
    c.closePath();
  } },
  // An open fan
  { w: 0.86, h: 0.58, cut: rays(0, 0.06, 0.8, Math.PI * 1.12, Math.PI * 1.88, 1.3), trace: (c) => {
    c.moveTo(-0.15, 0);
    c.lineTo(0.15, 0);
    c.lineTo(0.43, -0.38);
    c.quadraticCurveTo(0.25, -0.57, 0, -0.58);
    c.quadraticCurveTo(-0.25, -0.57, -0.43, -0.38);
    c.closePath();
  } },
  // An obelisk
  { w: 0.36, h: 0.92, cut: columns(0.36, 0.92), trace: (c) => {
    for (const [x, y] of [[-0.18, 0], [0.18, 0], [0.18, -0.07], [0.15, -0.1], [0.09, -0.86], [0.05, -0.92], [-0.05, -0.92], [-0.09, -0.86], [-0.15, -0.1], [-0.18, -0.07]]) c.lineTo(x, y);
    c.closePath();
  } },
  // A drop with twisted flutes
  { w: 0.54, h: 0.8, cut: twists(0.54, 0.8), trace: (c) => {
    c.moveTo(-0.15, 0);
    c.lineTo(0.15, 0);
    c.bezierCurveTo(0.35, -0.12, 0.3, -0.42, 0.12, -0.58);
    c.quadraticCurveTo(0.05, -0.66, 0.05, -0.8);
    c.lineTo(-0.05, -0.8);
    c.quadraticCurveTo(-0.05, -0.66, -0.12, -0.58);
    c.bezierCurveTo(-0.3, -0.42, -0.35, -0.12, -0.15, 0);
    c.closePath();
  } },
  // A shell
  { w: 0.78, h: 0.62, cut: rays(0, 0.02, 0.8, Math.PI * 1.02, Math.PI * 1.98, 1.5), trace: (c) => {
    c.moveTo(-0.14, 0);
    c.lineTo(0.14, 0);
    c.quadraticCurveTo(0.3, -0.06, 0.37, -0.2);
    for (let i = 0; i < 7; i++) {
      const [x, y] = on(0.36, -0.2 - (i + 1) * ((Math.PI - 0.4) / 7), 0, -0.24);
      const [mx, my] = on(0.44, -0.2 - (i + 0.5) * ((Math.PI - 0.4) / 7), 0, -0.24);
      c.quadraticCurveTo(mx, my, x, y);
    }
    c.quadraticCurveTo(-0.3, -0.06, -0.14, 0);
    c.closePath();
  } },
  // A big gemstone
  { w: 0.76, h: 0.66, cut: (n) => {
    const top: Dot[] = [[-0.24, -0.66], [-0.1, -0.66], [0.1, -0.66], [0.24, -0.66]];
    const girdle: Dot[] = [[-0.38, -0.4], [-0.18, -0.4], [0.18, -0.4], [0.38, -0.4]];
    const foot: Dot[] = [[-0.16, 0], [-0.07, 0], [0.07, 0], [0.16, 0]];
    const facets: Facet[] = [];
    for (let i = 0; i < 3; i++) {
      facets.push({ points: [top[i], top[i + 1], girdle[i + 1], girdle[i]], tone: [0.9, 0.35, -0.5][i] });
      facets.push({ points: [girdle[i], girdle[i + 1], foot[i + 1], foot[i]], tone: [-0.3, 0.55, -0.85][i] });
      if (n > 5) {
        const m = between(girdle[i], girdle[i + 1], 0.5);
        facets.push({ points: [girdle[i], m, between(top[i], girdle[i], 0.45)], tone: -0.6 }, { points: [girdle[i + 1], m, between(foot[i], foot[i + 1], 0.5)], tone: 0.7 });
      }
    }
    return facets;
  }, trace: (c) => {
    for (const [x, y] of [[-0.16, 0], [0.16, 0], [0.38, -0.4], [0.24, -0.66], [-0.24, -0.66], [-0.38, -0.4]]) c.lineTo(x, y);
    c.closePath();
  } },
  // A bell with a swinging hem
  { w: 0.74, h: 0.66, cut: rays(0, -0.72, 0.95, Math.PI * 0.2, Math.PI * 0.8, 1.2), trace: (c) => {
    c.moveTo(-0.37, -0.03);
    c.quadraticCurveTo(-0.28, 0.02, -0.185, -0.01);
    c.quadraticCurveTo(-0.09, 0.02, 0, -0.01);
    c.quadraticCurveTo(0.09, 0.02, 0.185, -0.01);
    c.quadraticCurveTo(0.28, 0.02, 0.37, -0.03);
    c.bezierCurveTo(0.3, -0.24, 0.22, -0.6, 0.06, -0.66);
    c.lineTo(-0.06, -0.66);
    c.bezierCurveTo(-0.22, -0.6, -0.3, -0.24, -0.37, -0.03);
    c.closePath();
  } },
  // Three balls, the smallest on top
  { w: 0.52, h: 0.88, cut: columns(0.54, 0.88), trace: (c) => {
    c.moveTo(-0.13, 0);
    c.lineTo(0.13, 0);
    c.bezierCurveTo(0.34, -0.06, 0.34, -0.36, 0.13, -0.4);
    c.bezierCurveTo(0.25, -0.44, 0.25, -0.66, 0.09, -0.69);
    c.bezierCurveTo(0.17, -0.72, 0.16, -0.86, 0.05, -0.88);
    c.lineTo(-0.05, -0.88);
    c.bezierCurveTo(-0.16, -0.86, -0.17, -0.72, -0.09, -0.69);
    c.bezierCurveTo(-0.25, -0.66, -0.25, -0.44, -0.13, -0.4);
    c.bezierCurveTo(-0.34, -0.36, -0.34, -0.06, -0.13, 0);
    c.closePath();
  } },
  // A gourd cut into diamonds
  { w: 0.6, h: 0.76, cut: diamonds(0.6, 0.76), trace: (c) => {
    c.moveTo(-0.16, 0);
    c.lineTo(0.16, 0);
    c.bezierCurveTo(0.4, -0.08, 0.34, -0.42, 0.15, -0.48);
    c.bezierCurveTo(0.2, -0.6, 0.13, -0.72, 0.06, -0.76);
    c.lineTo(-0.06, -0.76);
    c.bezierCurveTo(-0.13, -0.72, -0.2, -0.6, -0.15, -0.48);
    c.bezierCurveTo(-0.34, -0.42, -0.4, -0.08, -0.16, 0);
    c.closePath();
  } },
  // A beehive
  { w: 0.58, h: 0.62, cut: rings(0.58, 0.62), trace: (c) => {
    c.moveTo(-0.24, 0);
    c.lineTo(0.24, 0);
    for (const [w, y] of [[0.29, -0.12], [0.27, -0.25], [0.23, -0.37], [0.17, -0.49], [0.08, -0.62]]) c.quadraticCurveTo(w + 0.045, y + 0.065, w - 0.015, y);
    for (const [w, y] of [[0.08, -0.62], [0.17, -0.49], [0.23, -0.37], [0.27, -0.25], [0.29, -0.12]]) {
      c.lineTo(-w + 0.015, y);
      c.quadraticCurveTo(-w - 0.045, y + 0.065, -w - (y > -0.2 ? -0.05 : 0), y + 0.12);
    }
    c.closePath();
  } },
  // A pyramid
  { w: 0.76, h: 0.7, cut: (n) => {
    const tip: Dot = [0, -0.72];
    const foot: Dot[] = n > 6 ? [[-0.4, 0], [-0.22, 0], [0.06, 0], [0.26, 0], [0.4, 0]] : [[-0.4, 0], [0.08, 0], [0.4, 0]];
    return foot.slice(1).map((b, i) => ({ points: [foot[i], b, tip], tone: [0.7, 0.2, -0.45, -0.85][n > 6 ? i : i * 3] }));
  }, trace: (c) => {
    for (const [x, y] of [[-0.38, 0], [0.38, 0], [0.38, -0.05], [0.07, -0.7], [-0.07, -0.7], [-0.38, -0.05]]) c.lineTo(x, y);
    c.closePath();
  } },
  // A cat that sits
  { w: 0.54, h: 0.76, cut: columns(0.56, 0.76), trace: (c) => {
    c.moveTo(-0.22, 0);
    c.lineTo(0.22, 0);
    c.bezierCurveTo(0.32, -0.16, 0.22, -0.36, 0.13, -0.42);
    c.bezierCurveTo(0.22, -0.48, 0.21, -0.62, 0.19, -0.76);
    c.lineTo(0.08, -0.68);
    c.lineTo(-0.08, -0.68);
    c.lineTo(-0.19, -0.76);
    c.bezierCurveTo(-0.21, -0.62, -0.22, -0.48, -0.13, -0.42);
    c.bezierCurveTo(-0.22, -0.36, -0.32, -0.16, -0.22, 0);
    c.closePath();
  } },
  // A wave that stands up
  { w: 0.42, h: 0.84, cut: rings(0.42, 0.84), trace: (c) => {
    c.moveTo(-0.19, 0);
    c.lineTo(0.19, 0);
    c.bezierCurveTo(0.28, -0.14, 0.08, -0.2, 0.16, -0.36);
    c.bezierCurveTo(0.26, -0.54, 0.04, -0.58, 0.07, -0.84);
    c.lineTo(-0.07, -0.84);
    c.bezierCurveTo(-0.1, -0.6, -0.27, -0.52, -0.17, -0.34);
    c.bezierCurveTo(-0.09, -0.2, -0.28, -0.14, -0.19, 0);
    c.closePath();
  } },
];
const EYES = 12;

interface Potion {
  liquid: string;
  glass: string;
  metal: string;
  /** Stopper and trimmings */
  a: string;
  b: string;
  wall: string;
  phase: number;
}

function drawBottle(pen: Pen, kind: number, potion: Potion, facets: number) {
  const { look } = pen;
  const { w, h, trace, cut } = FORMS[kind];
  const { liquid, glass, phase } = potion;
  const foot = 0.1;
  const thick = 0.045;
  const level = -mix(0.5, 0.82, phase) * h;
  const cavity = (c: Ctx) => {
    c.save();
    c.translate(0, -foot);
    c.scale((w - thick * 2) / w, (h - foot - thick * 0.6) / h);
    trace(c);
    c.restore();
  };
  pen.form(glass, trace);
  pen.clip(trace, () => {
    // The heavy foot bends the colour into bright spots
    pen.flat(light(look, glass, 0.35), -w / 2, -foot, w, foot);
    for (const [x, r, color] of [[-0.26, 0.13, light(look, liquid, 0.3)], [0.08, 0.16, liquid], [0.32, 0.09, light(look, liquid, 0.55)]] as const) pen.disc(color, x * w, -foot * 0.42, r * w, foot * 0.26);
    pen.form(deep(look, glass, 0.12), cavity, 0);
  });
  const list = cut(Math.round(mix(3, 10, facets)));
  pen.clip(cavity, () => {
    pen.flat(lerpColor(glass, liquid, 0.12), -w, -h, w * 2, h);
    pen.flat(liquid, -w, level, w * 2, -level);
    // Every cut shows its own piece of the liquid, a little higher or lower
    for (const { points, tone } of list) {
      const shift = tone * 0.05 * (0.5 + facets);
      const by = Math.abs(tone) * (0.2 + facets * 0.36);
      const turn = (color: string) => (tone > 0 ? light(look, color, by) : deep(look, color, by * 0.8));
      const path = (c: Ctx) => {
        for (const point of points) c.lineTo(...point);
        c.closePath();
      };
      pen.clip(path, () => {
        pen.flat(turn(lerpColor(glass, liquid, 0.12)), -w, -h * 1.2, w * 2, h * 1.4);
        pen.flat(turn(liquid), -w, level + shift, w * 2, h * 1.2);
        pen.flat(light(look, liquid, 0.5), -w, level + shift, w * 2, 0.014);
      });
    }
    pen.stroke(withAlpha(look.pale, 0.35 + facets * 0.3), 0.009, (c) => {
      for (const { points } of list) {
        c.moveTo(...points[0]);
        for (const point of points.slice(1)) c.lineTo(...point);
        c.closePath();
      }
    });
    for (const [x, y, r] of [[-0.12, 0.3, 0.014], [0.16, 0.42, 0.011], [0.05, 0.16, 0.01]]) pen.arc(withAlpha(look.pale, 0.8), 0.007, x * w * 1.6, level * y - foot, r, 0, TAU);
  });
  pen.stroke(deep(look, liquid, 0.5), 0.01, cavity);
  // Light on the shoulder and along the side
  pen.clip(trace, () => {
    pen.stroke(withAlpha(look.pale, 0.85), 0.03, (c) => {
      c.save();
      c.translate(0.022, -0.004);
      trace(c);
      c.restore();
    });
    pen.stroke(withAlpha(look.ink, 0.16), 0.03, (c) => {
      c.save();
      c.translate(-0.016, 0);
      trace(c);
      c.restore();
    });
  });
  pen.stroke(deep(look, glass, 0.72), 0.014, trace);
  if (kind === EYES) {
    for (const s of [-1, 1]) {
      pen.arc(look.ink, 0.014, s * 0.075, -0.56, 0.03, 0.15 * Math.PI, 0.85 * Math.PI);
      for (const y of [0, 0.03]) pen.line(look.ink, 0.007, [s * 0.09, -0.5 + y * 0.6], [s * 0.2, -0.515 + y * 1.4]);
    }
    pen.facet(potion.a, [-0.022, -0.515], [0.022, -0.515], [0, -0.49]);
  }
  pen.at(-w * 0.27, -h * 0.68, 0.055, (one) => drawGlint(one, look.pale));
}

/** A four-pointed spark of light */
function drawGlint(pen: Pen, color: string) {
  pen.form(color, (c) => {
    for (let i = 0; i < 4; i++) {
      const [x, y] = on(1.1, (i / 4) * TAU);
      if (i) c.quadraticCurveTo(0, 0, x, y);
      else c.moveTo(x, y);
    }
    c.quadraticCurveTo(0, 0, 1.1, 0);
  }, 0);
}

// ── Stoppers, about one unit high, standing on (0, 0) ─────────

const STOPPERS: readonly ((pen: Pen, a: string, b: string, metal: string) => void)[] = [
  // A bird that spreads its wings
  (pen, a, b, metal) => {
    const { look } = pen;
    pen.limb(a, [[0.28, -0.3], [0.62, -0.22], [0.82, -0.02]], [0.13, 0.12, 0.05]);
    for (const s of [-1, 1]) for (let i = 0; i < 4; i++) pen.limb(i % 2 ? b : a, [[s * 0.06 + 0.04, -0.42], [s * (0.34 + i * 0.05) + 0.06, -0.88 + i * 0.13], [s * (0.6 + i * 0.03) + 0.06, -1.14 + i * 0.24]], [0.09, 0.09, 0.035]);
    pen.blob(a, [[-0.34, -0.42], [-0.18, -0.62], [0.1, -0.56], [0.36, -0.36], [0.16, -0.12], [-0.16, -0.12]]);
    pen.ball(a, -0.3, -0.62, 0.17);
    pen.poly(metal, [[-0.44, -0.68], [-0.66, -0.58], [-0.44, -0.54]]);
    pen.disc(look.ink, -0.35, -0.65, 0.035);
    pen.limb(metal, [[0, -0.14], [0, 0]], [0.06, 0.09]);
  },
  // A sun with a sleepy face
  (pen, a, b, metal) => {
    const { look } = pen;
    pen.limb(metal, [[0, -0.2], [0, 0]], [0.06, 0.1]);
    for (let i = 0; i < 14; i++) {
      const turn = (i / 14) * TAU;
      const out = i % 2 ? 0.58 : 0.46;
      pen.poly(i % 2 ? a : b, [on(0.28, turn - 0.2, 0, -0.62), on(out, turn, 0, -0.62), on(0.28, turn + 0.2, 0, -0.62)]);
    }
    pen.ball(a, 0, -0.62, 0.31);
    pen.arc(light(look, a, 0.55), 0.05, 0, -0.62, 0.23, Math.PI * 0.95, Math.PI * 1.45);
    for (const s of [-1, 1]) pen.arc(look.ink, 0.035, s * 0.12, -0.66, 0.055, 0.1 * Math.PI, 0.9 * Math.PI);
    pen.arc(look.ink, 0.035, 0, -0.56, 0.1, 0.15 * Math.PI, 0.85 * Math.PI);
  },
  // A fan
  (pen, a, b, metal) => {
    for (let i = 0; i < 9; i++) {
      const [p, q] = [Math.PI * mix(1.08, 1.92, i / 9), Math.PI * mix(1.08, 1.92, (i + 1) / 9)];
      pen.poly(i % 2 ? a : b, [on(0.12, p), on(0.92, p), on(1, (p + q) / 2), on(0.92, q), on(0.12, q)]);
    }
    pen.arc(light(pen.look, a, 0.6), 0.03, 0, 0, 0.62, Math.PI * 1.1, Math.PI * 1.9);
    pen.form(metal, (c) => c.arc(0, 0.02, 0.2, Math.PI, TAU));
  },
  // A ball full of cuts
  (pen, a, b, metal) => {
    const { look } = pen;
    pen.limb(metal, [[0, -0.16], [0, 0]], [0.1, 0.14]);
    pen.ball(a, 0, -0.52, 0.42);
    pen.clip((c) => c.arc(0, -0.52, 0.42, 0, TAU), () => {
      for (const { points, tone } of diamonds(0.84, 0.95)(8)) pen.facet(tone > 0 ? light(look, tone > 0.6 ? b : a, 0.3 + tone * 0.35) : deep(look, a, -tone * 0.5), ...points.map(([x, y]): Dot => [x, y - 0.05]));
    });
    pen.stroke(deep(look, a, 0.7), 0.03, (c) => c.arc(0, -0.52, 0.42, 0, TAU));
    pen.at(-0.15, -0.68, 0.16, (one) => drawGlint(one, look.pale));
  },
  // Three plumes
  (pen, a, b, metal) => {
    for (const [s, high] of [[-1, 0.86], [1, 0.9], [0, 1.2]]) {
      const tip: Dot = [s * 0.5, -high];
      pen.blob(s ? b : a, [[s * 0.03, -0.06], [s * 0.1 - 0.17, -high * 0.45], [tip[0] - 0.2, -high * 0.86], [tip[0] + s * 0.06, -high - 0.05], [tip[0] + 0.2, -high * 0.8], [s * 0.1 + 0.19, -high * 0.4]]);
      pen.curve(light(pen.look, s ? b : a, 0.6), 0.03, [[0, -0.05], [s * 0.13, -high * 0.5], [tip[0], -high * 0.92]]);
      for (let i = 1; i < 5; i++) for (const k of [-1, 1]) pen.line(deep(pen.look, s ? b : a, 0.35), 0.018, [s * 0.1 * i * 0.6, -high * (0.12 + i * 0.16)], [s * 0.1 * i * 0.6 + k * 0.12, -high * (0.17 + i * 0.17)]);
    }
    pen.box(metal, -0.14, -0.14, 0.28, 0.14, 0.05);
  },
  // An open flower
  (pen, a, b, metal) => {
    pen.limb(metal, [[0, -0.2], [0, 0]], [0.05, 0.1]);
    for (const [n, r, far, color] of [[7, 0.2, 0.34, a], [6, 0.15, 0.18, b]] as const) for (let i = 0; i < n; i++) {
      const turn = ((i + (n % 2) * 0.5) / n) * TAU;
      pen.ball(color, ...on(far, turn, 0, -0.58), r, r * 0.72, turn);
    }
    pen.ball(metal, 0, -0.58, 0.12);
    for (let i = 0; i < 6; i++) pen.disc(deep(pen.look, metal, 0.4), ...on(0.06, i * 1.05, 0, -0.58), 0.02);
  },
  // A butterfly
  (pen, a, b, metal) => {
    pen.limb(metal, [[0, -0.2], [0, 0]], [0.05, 0.1]);
    for (const s of [-1, 1]) {
      pen.blob(a, [[s * 0.03, -0.5], [s * 0.22, -1.0], [s * 0.62, -1.04], [s * 0.6, -0.68], [s * 0.3, -0.48]]);
      pen.blob(b, [[s * 0.03, -0.46], [s * 0.34, -0.46], [s * 0.48, -0.26], [s * 0.3, -0.1], [s * 0.1, -0.22]]);
      pen.ball(light(pen.look, b, 0.4), s * 0.42, -0.82, 0.1, 0.12, 0, 0.02);
      pen.disc(pen.look.pale, s * 0.31, -0.28, 0.055);
      pen.curve(metal, 0.03, [[s * 0.02, -0.72], [s * 0.1, -0.96], [s * 0.22, -1.08]]);
    }
    pen.limb(deep(pen.look, a, 0.55), [[0, -0.74], [0, -0.2]], [0.055, 0.035]);
  },
  // A snail
  (pen, a, b, metal) => {
    const { look } = pen;
    pen.limb(b, [[0.42, -0.06], [0, -0.07], [-0.36, -0.08], [-0.46, -0.32]], [0.03, 0.09, 0.1, 0.085]);
    for (const x of [-0.5, -0.36]) {
      pen.line(b, 0.045, [x + 0.02, -0.34], [x - 0.02, -0.52]);
      pen.disc(look.ink, x - 0.02, -0.53, 0.035);
    }
    pen.ball(a, 0.08, -0.4, 0.34);
    pen.stroke(deep(look, a, 0.5), 0.045, (c) => {
      for (let i = 0; i <= 40; i++) c.lineTo(...on(0.03 + (i / 40) * 0.3, 1.2 + (i / 40) * TAU * 1.9, 0.08, -0.4));
    });
    pen.arc(light(look, a, 0.6), 0.04, 0.08, -0.4, 0.27, Math.PI * 1.05, Math.PI * 1.45);
    pen.flat(metal, -0.2, -0.03, 0.4, 0.05, 0.02);
  },
  // A flame of glass
  (pen, a, b, metal) => {
    pen.blob(a, [[0, -1.2], [0.14, -0.86], [0.36, -0.52], [0.24, -0.12], [-0.22, -0.12], [-0.34, -0.5], [-0.16, -0.72]]);
    pen.blob(b, [[0.03, -0.84], [0.16, -0.5], [0.1, -0.18], [-0.12, -0.18], [-0.15, -0.46]], 0);
    pen.curve(light(pen.look, a, 0.7), 0.04, [[-0.24, -0.44], [-0.12, -0.68], [-0.02, -0.92]]);
    pen.box(metal, -0.16, -0.14, 0.32, 0.14, 0.05);
  },
];

/** The collar with its nozzle, the hose and the rubber ball in its net. The mist leaves at (-0.2, -0.13). */
function drawSprayer(pen: Pen, a: string, b: string, metal: string, sway: number) {
  const { look } = pen;
  const hose: Dot[] = [[0.08, -0.1], [0.24, -0.16], [0.36, -0.02 + sway * 0.05], [0.4, 0.14], [0.47, 0.24]];
  pen.curve(deep(look, a, 0.6), 0.052, hose);
  pen.curve(a, 0.03, hose);
  for (let i = 0; i < 4; i++) pen.line(b, 0.012, between(hose[i], hose[i + 1], 0.4), between(hose[i], hose[i + 1], 0.62));
  pen.at(0.53, 0.4, 1, (ball) => {
    ball.ball(a, 0, 0, 0.115, 0.16);
    ball.clip((c) => c.ellipse(0, 0, 0.115, 0.16, 0, 0, TAU), () => {
      ball.disc(light(look, a, 0.32), -0.03, -0.05, 0.06, 0.08);
      ball.stroke(withAlpha(b, 0.9), 0.009, (c) => {
        for (let i = -6; i <= 6; i++) for (const s of [-1, 1]) {
          c.moveTo(i * 0.045 - s * 0.16, -0.16);
          c.lineTo(i * 0.045 + s * 0.16, 0.16);
        }
      });
    });
    ball.ball(metal, 0, -0.155, 0.04, 0.03);
    ball.ball(metal, 0, 0.165, 0.03);
    for (let i = -2; i <= 2; i++) ball.curve(b, 0.014, [[0, 0.18], [i * 0.017, 0.24], [i * 0.022, 0.31]]);
  }, -0.35);
  pen.box(metal, -0.075, -0.06, 0.15, 0.08, 0.02);
  pen.box(metal, -0.045, -0.16, 0.09, 0.11, 0.02);
  pen.limb(metal, [[-0.03, -0.12], [-0.17, -0.12]], [0.03, 0.022]);
  pen.ball(b, -0.185, -0.12, 0.026);
  pen.ball(metal, 0, -0.18, 0.045, 0.035);
  pen.line(light(look, metal, 0.7), 0.012, [-0.05, -0.04], [-0.05, 0.005]);
}

// ── What the mist looks like. Each picture is about two units wide and 1.4 high. ─────────

interface Mist {
  /** From bright to dark: the cloud, soft, middle, strong */
  air: string;
  soft: string;
  mid: string;
  strong: string;
}
const fir = (pen: Pen, color: string, x: number, y: number, s: number) => {
  pen.flat(color, x - 0.025 * s, y - 0.12 * s, 0.05 * s, 0.14 * s);
  for (let i = 0; i < 3; i++) pen.facet(color, [x - (0.24 - i * 0.05) * s, y - (0.1 + i * 0.2) * s], [x + (0.24 - i * 0.05) * s, y - (0.1 + i * 0.2) * s], [x, y - (0.46 + i * 0.2) * s]);
};
const drop = (pen: Pen, color: string, x: number, y: number, r: number, turn = 0) =>
  pen.at(x, y, r, (one) => one.form(color, (c) => {
    c.moveTo(0, -1.5);
    c.bezierCurveTo(0.3, -0.7, 0.8, -0.2, 0.75, 0.35);
    c.bezierCurveTo(0.7, 1.1, -0.7, 1.1, -0.75, 0.35);
    c.bezierCurveTo(-0.8, -0.2, -0.3, -0.7, 0, -1.5);
  }, 0), turn);

const SCENTS: readonly ((pen: Pen, mist: Mist) => void)[] = [
  // A forest with a deer
  (pen, { air, soft, mid, strong }) => {
    pen.disc(soft, 0.45, -0.34, 0.2);
    for (const [x, s] of [[-0.86, 0.9], [-0.56, 1.05], [-0.2, 0.85], [0.18, 1.0], [0.6, 0.9], [0.88, 0.7]]) fir(pen, soft, x, 0.42, s);
    for (const [x, s] of [[-0.72, 1.1], [-0.36, 0.8], [0.74, 1.05]]) fir(pen, mid, x, 0.5, s);
    pen.blob(mid, [[-1, 0.5], [-0.4, 0.42], [0.3, 0.46], [1, 0.42], [0.8, 0.66], [0, 0.72], [-0.8, 0.66]], 0);
    pen.at(0.18, 0.46, 0.62, (deer) => {
      for (const [x, k] of [[-0.2, -0.02], [-0.12, 0.02], [0.14, -0.02], [0.2, 0.03]]) deer.limb(strong, [[x, -0.3], [x + k, 0.02]], [0.04, 0.02], 0);
      deer.blob(strong, [[-0.3, -0.4], [-0.1, -0.5], [0.16, -0.5], [0.26, -0.36], [0.12, -0.26], [-0.2, -0.26]], 0);
      deer.limb(strong, [[0.18, -0.42], [0.28, -0.66]], [0.08, 0.05], 0);
      deer.limb(strong, [[0.28, -0.7], [0.42, -0.64]], [0.06, 0.035], 0);
      for (const s of [0, 0.1]) {
        deer.curve(strong, 0.026, [[0.26 + s, -0.74], [0.18 + s * 1.6, -0.94], [0.22 + s * 2, -1.08]]);
        deer.line(strong, 0.022, [0.2 + s * 1.5, -0.9], [0.1 + s * 2, -0.98]);
      }
      deer.facet(air, [-0.31, -0.42], [-0.36, -0.34], [-0.28, -0.32]);
    });
  },
  // Rain on an umbrella
  (pen, { air, soft, mid, strong }) => {
    pen.form(soft, (c) => {
      for (const [x, y, r] of [[-0.44, -0.34, 0.2], [-0.16, -0.46, 0.24], [0.16, -0.42, 0.22], [0.42, -0.32, 0.18], [0, -0.28, 0.26]]) {
        c.moveTo(x + r, y);
        c.arc(x, y, r, 0, TAU);
      }
    }, 0);
    for (let i = 0; i < 17; i++) drop(pen, i % 3 ? mid : strong, -0.84 + ((i * 0.618) % 1) * 1.7, -0.12 + ((i * 0.382) % 1) * 0.66, 0.038, 0.3);
    pen.at(0.04, 0.5, 1, (one) => {
      one.line(strong, 0.035, [0, -0.5], [0, -0.02]);
      one.arc(strong, 0.035, 0.06, -0.02, 0.06, 0, Math.PI);
      one.form(mid, (c) => {
        c.arc(0, -0.34, 0.42, Math.PI, TAU);
        for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.42 - (i + 0.5) * 0.21, -0.42, 0.42 - (i + 1) * 0.21, -0.34);
      }, 0);
      for (const s of [-1, 1]) one.curve(air, 0.018, [[0, -0.76], [s * 0.12, -0.6], [s * 0.2, -0.36]]);
      one.line(strong, 0.03, [0, -0.76], [0, -0.83]);
    }, 0.12);
    for (const [x, w] of [[-0.5, 0.2], [0.42, 0.26]]) pen.stroke(mid, 0.022, (c) => c.ellipse(x, 0.6, w, 0.045, 0, 0, TAU));
  },
  // Fresh bread
  (pen, { air, soft, mid, strong }) => {
    for (const [x, k] of [[-0.3, 1], [0, -1], [0.3, 1]]) pen.curve(soft, 0.06, [[x, -0.16], [x + k * 0.09, -0.3], [x - k * 0.07, -0.44], [x + k * 0.04, -0.6]]);
    pen.limb(mid, [[-0.84, 0.44], [-0.3, 0.32], [0.3, 0.3], [0.86, 0.38]], [0.05, 0.11, 0.11, 0.05], 0);
    pen.form(strong, (c) => {
      c.moveTo(-0.56, 0.42);
      c.bezierCurveTo(-0.68, 0.0, -0.32, -0.14, 0, -0.14);
      c.bezierCurveTo(0.32, -0.14, 0.68, 0.0, 0.56, 0.42);
      c.quadraticCurveTo(0, 0.52, -0.56, 0.42);
    }, 0);
    for (const x of [-0.28, 0, 0.28]) pen.limb(air, [[x - 0.09, 0.16], [x + 0.08, -0.05]], [0.022, 0.036], 0);
    for (const s of [-1, 1]) {
      pen.curve(mid, 0.026, [[s * 0.36, 0.62], [s * 0.62, 0.42], [s * 0.86, 0.02]]);
      for (let i = 0; i < 5; i++) for (const k of [-1, 1]) pen.disc(mid, s * (0.7 + i * 0.045) + k * 0.05, 0.28 - i * 0.09, 0.045, 0.024, s * -1.1 + k * 0.5);
    }
  },
  // The sea
  (pen, { air, soft, mid, strong }) => {
    pen.disc(soft, -0.5, -0.34, 0.17);
    const wave = (color: string, y: number, lift: number, by: number) => pen.form(color, (c) => {
      c.moveTo(-0.98, 0.66);
      c.lineTo(-0.98, y);
      for (let i = 0; i < 5; i++) c.bezierCurveTo(-0.98 + i * 0.39 + 0.12 + by, y - lift, -0.98 + i * 0.39 + 0.3 + by, y - lift, -0.98 + (i + 1) * 0.39, y);
      c.lineTo(0.98, 0.66);
      c.closePath();
    }, 0);
    wave(soft, 0.14, 0.1, 0);
    pen.at(0.26, 0.22, 1, (boat) => {
      boat.facet(strong, [0.02, -0.72], [0.02, -0.16], [0.36, -0.16]);
      boat.facet(mid, [-0.03, -0.62], [-0.03, -0.16], [-0.25, -0.16]);
      boat.form(strong, (c) => {
        c.moveTo(-0.32, -0.12);
        c.lineTo(0.4, -0.12);
        c.quadraticCurveTo(0.3, 0.08, 0.16, 0.08);
        c.lineTo(-0.18, 0.08);
        c.closePath();
      }, 0);
    }, -0.07);
    wave(mid, 0.3, 0.12, 0.05);
    pen.at(-0.44, 0.34, 1, (tail) => {
      tail.limb(strong, [[0, 0.1], [0.02, -0.14]], [0.1, 0.04], 0);
      for (const s of [-1, 1]) tail.blob(strong, [[0, -0.1], [s * 0.14, -0.28], [s * 0.31, -0.32], [s * 0.22, -0.16]], 0);
    });
    wave(strong, 0.48, 0.09, -0.04);
    for (const [x, y] of [[-0.1, -0.46], [0.08, -0.34], [0.7, -0.4]]) pen.curve(mid, 0.026, [[x - 0.12, y - 0.04], [x - 0.05, y - 0.05], [x, y], [x + 0.05, y - 0.05], [x + 0.12, y - 0.04]]);
    pen.curve(air, 0.025, [[-0.8, 0.54], [-0.5, 0.58], [-0.2, 0.53], [0.1, 0.58], [0.5, 0.54]]);
  },
  // A wet dog that shakes itself
  (pen, { air, soft, mid, strong }) => {
    for (let i = 0; i < 20; i++) {
      const turn = Math.PI * (0.95 + (i / 19) * 1.1);
      const [x, y] = on(0.66 + ((i * 0.41) % 1) * 0.22, turn, 0, 0.12);
      drop(pen, i % 2 ? mid : soft, x * 1.05, y * 0.86, 0.045, turn + Math.PI / 2 + 0.3);
    }
    pen.form(mid, (c) => {
      const n = 26;
      for (let i = 0; i <= n; i++) {
        const turn = (i / n) * TAU;
        c.lineTo(...on((i % 2 ? 0.52 : 0.42) * (1 + 0.12 * Math.abs(Math.cos(turn))), turn, 0, 0.16));
      }
      c.closePath();
    }, 0);
    for (const s of [-1, 1]) pen.blob(strong, [[s * 0.24, -0.16], [s * 0.6, -0.32], [s * 0.84, -0.12], [s * 0.66, -0.0], [s * 0.4, 0.04]], 0);
    pen.ball(soft, 0, 0.28, 0.27, 0.22, 0, 0);
    for (const s of [-1, 1]) pen.arc(strong, 0.045, s * 0.2, 0.0, 0.07, 1.1 * Math.PI, 1.9 * Math.PI);
    pen.disc(strong, 0, 0.17, 0.1, 0.07);
    pen.line(strong, 0.028, [0, 0.2], [0, 0.3]);
    pen.arc(strong, 0.028, 0, 0.26, 0.12, 0.1 * Math.PI, 0.9 * Math.PI);
    pen.limb(air, [[0.05, 0.39], [0.13, 0.54]], [0.055, 0.065], 0);
    for (const x of [-0.13, 0, 0.11]) pen.curve(strong, 0.026, [[x, -0.28], [x + 0.05, -0.19], [x + 0.02, -0.1]]);
  },
  // Roses and a bee
  (pen, { air, soft, mid, strong }) => {
    for (const [x, y, s] of [[-0.46, 0.1, 1], [0.44, 0.02, 1.05], [0, 0.32, 1.2]]) {
      for (const k of [-1, 1]) pen.disc(soft, x + k * 0.34 * s, y + 0.18 * s, 0.17 * s, 0.075 * s, k * 0.5);
      pen.at(x, y, 0.3 * s, (rose) => {
        for (let i = 0; i < 5; i++) rose.disc(i % 2 ? mid : strong, ...on(0.52, i * 1.257 + 0.3), 0.52);
        rose.disc(mid, 0, 0, 0.62);
        rose.stroke(air, 0.09, (c) => {
          for (let i = 0; i <= 26; i++) c.lineTo(...on(0.06 + (i / 26) * 0.52, (i / 26) * TAU * 1.7 + x));
        });
      });
    }
    pen.at(0.02, -0.42, 0.2, (bee) => {
      for (const s of [-1, 1]) bee.disc(soft, s * 0.24, -0.52, 0.24, 0.42, s * 0.4);
      bee.disc(strong, 0, 0, 0.62, 0.42);
      for (const x of [-0.2, 0.12]) bee.line(air, 0.15, [x, -0.28], [x, 0.28]);
    });
    for (let i = 0; i < 6; i++) pen.disc(mid, 0.26 + i * 0.09, -0.4 + Math.sin(i * 1.1) * 0.1, 0.018);
  },
  // A camp fire
  (pen, { air, soft, mid, strong }) => {
    pen.facet(soft, [0.36, 0.46], [0.66, -0.12], [0.98, 0.46]);
    pen.facet(mid, [0.56, 0.46], [0.66, 0.02], [0.78, 0.46]);
    for (const [x, s] of [[-0.8, 1.1], [-0.54, 0.8]]) fir(pen, soft, x, 0.46, s);
    pen.blob(strong, [[-0.02, -0.56], [0.14, -0.22], [0.32, 0.04], [0.26, 0.42], [-0.26, 0.42], [-0.32, 0.06], [-0.16, -0.12]], 0);
    pen.blob(mid, [[0.02, -0.26], [0.14, 0.06], [0.16, 0.38], [-0.16, 0.38], [-0.15, 0.1]], 0);
    pen.blob(air, [[0.0, 0.02], [0.08, 0.2], [0.07, 0.38], [-0.08, 0.38], [-0.07, 0.2]], 0);
    for (const s of [-1, 1]) pen.limb(strong, [[s * -0.42, 0.58], [s * 0.38, 0.42]], [0.055, 0.055], 0);
    for (let i = 0; i < 9; i++) pen.disc(i % 2 ? mid : strong, -0.3 + ((i * 0.618) % 1) * 0.6, -0.3 - ((i * 0.38) % 1) * 0.34, 0.022);
  },
  // Oranges
  (pen, { air, soft, mid, strong }) => {
    for (const [x, y, turn] of [[-0.7, -0.14, 0.5], [-0.62, 0.4, -0.4], [0.72, -0.1, -0.6], [0.66, 0.46, 0.4], [0.02, -0.5, 0.1]]) {
      pen.disc(soft, x, y, 0.26, 0.11, turn);
      pen.line(mid, 0.02, [x - Math.cos(turn) * 0.22, y - Math.sin(turn) * 0.22], [x + Math.cos(turn) * 0.22, y + Math.sin(turn) * 0.22]);
    }
    pen.disc(mid, 0.4, 0.14, 0.32);
    pen.arc(air, 0.035, 0.4, 0.14, 0.23, Math.PI * 1.05, Math.PI * 1.5);
    pen.disc(strong, -0.24, 0.1, 0.42);
    pen.disc(air, -0.24, 0.1, 0.36);
    for (let i = 0; i < 9; i++) {
      const [a, b] = [(i / 9) * TAU + 0.07, ((i + 1) / 9) * TAU - 0.07];
      pen.form(mid, (c) => {
        c.moveTo(...on(0.06, (a + b) / 2, -0.24, 0.1));
        c.lineTo(...on(0.3, a, -0.24, 0.1));
        c.arc(-0.24, 0.1, 0.32, a, b);
        c.closePath();
      }, 0);
    }
  },
];

/** The cloud and the stream that feeds it. The picture floats at (0, 0), the nozzle is at `from`. */
function drawMist(pen: Pen, kind: number, mist: Mist, from: Dot, phase: number, mirror: boolean) {
  const { look } = pen;
  const { air, soft } = mist;
  const bend = phase - 0.5;
  // The stream swings up and opens
  const stream: Dot[] = [from, [mix(from[0], 0, 0.3) - 0.24, mix(from[1], 0.6, 0.3)], [mix(from[0], 0, 0.6) + 0.2 + bend * 0.2, mix(from[1], 0.6, 0.62)], [0, 0.62]];
  pen.limb(withAlpha(air, look.night ? 0.42 : 0.62), stream, [0.03, 0.09, 0.17, 0.36], 0);
  pen.limb(withAlpha(air, look.night ? 0.4 : 0.6), stream, [0.015, 0.05, 0.09, 0.2], 0);
  const puffs = Array.from({ length: 13 }, (_, i): readonly [number, number, number] => {
    const [x, y] = on(1, (i / 13) * TAU + phase);
    return [x * 0.86, y * 0.52, 0.24 + ((i * 0.618 + phase) % 1) * 0.12];
  });
  const cloud = (grow: number) => (c: Ctx) => {
    for (const [x, y, r] of puffs) {
      c.moveTo(x + r + grow, y);
      c.arc(x, y, r + grow, 0, TAU);
    }
    c.moveTo(0.98, 0);
    c.ellipse(0, 0, 0.98, 0.62, 0, 0, TAU);
  };
  pen.form(withAlpha(air, 0.28), cloud(0.11), 0);
  pen.form(withAlpha(air, 0.4), cloud(0.05), 0);
  pen.form(air, cloud(0), 0);
  // Curls at the edge
  for (const [i, [x, y, r]] of puffs.entries()) if (i % 3 === 0) pen.stroke(withAlpha(i % 2 ? soft : air, 0.9), 0.026, (c) => {
    const turn = Math.atan2(y, x);
    for (let s = 0; s <= 18; s++) c.lineTo(...on(r * (0.16 + (s / 18) * 0.62), turn + 2.2 - (s / 18) * 4.6, x * 1.17, y * 1.24));
  });
  for (let i = 0; i < 12; i++) {
    const [x, y] = on(1.32 + ((i * 0.38 + phase) % 1) * 0.24, i * 2.4 + phase * 3);
    pen.disc(withAlpha(air, 0.8), x, y * 0.66, 0.018 + (i % 3) * 0.012);
  }
  pen.at(0, -0.02, 0.86, (one) => SCENTS[kind](one, mist), 0, mirror);
}

// scheme-mode: semantic — bg tints the wall, foregrounds for liquids, stoppers and scents
export const perfumeBottleCounter: PatternGenerator = {
  name: 'perfume-bottle-counter',
  displayName: 'Perfume Bottle Counter',
  description:
    'Cut glass perfume bottles on a mirror counter, with stoppers like birds, suns, fans and snails, and rubber-ball sprays that puff out what they smell of: a forest with a deer, rain, fresh bread, the sea, roses, oranges, a camp fire, a wet dog.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const bottleSize = getParam(options, paramDefs, 'bottleSize');
    const facets = getParam(options, paramDefs, 'facets');
    const scent = getParam(options, paramDefs, 'scent');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = Math.min(width, height) / granularity;
    const [slideX, slideY, firstForm, firstScent, firstWall, firstStopper] = rolls(forkRand(rand), 6);
    const bottleAt = forkPlaces(rand);
    const smallAt = forkPlaces(rand);
    const wrap = (value: number, count: number) => ((value % count) + count) % count;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.004);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = look.single ? [look.brights[0], ink, look.brights[1]] : look.brights;
    const metal = look.single ? toned(look, look.brights[0], 0.6) : metalOf(look);
    const down = 0.88;
    const across = 0.29 * bottleSize;
    const offY = 0.4 + (slideY - 0.5) * 0.1;

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const top = ground - down + 0.085;
      if (top > halfY || ground < -halfY - 0.09) continue;
      const hue = colors[wrap(row + Math.floor(firstWall * 7), colors.length)];
      const wall = look.single ? lerpColor(bg, look.night ? pale : ink, look.night ? 0.12 : 0.3) : look.night ? toned(look, lerpColor(bg, hue, 0.3), 0.2) : lerpColor(bg, hue, 0.46);
      const shade = (by: number) => lerpColor(wall, look.night ? pale : ink, by);
      const shift = (slideX - 0.5) * across + wrap(row, 2) * across * 1.5;

      // Wallpaper with mirrors
      pen.flat(wall, -halfX, top - 0.01, halfX * 2, down);
      const stripe = 0.075;
      pen.form(shade(0.045), (c) => {
        for (let i = Math.floor((-halfX - shift) / stripe) - 1; i * stripe + shift < halfX; i++) if (i % 2 === 0) c.rect(i * stripe + shift, top, stripe, down);
      }, 0);
      const mirror = across * 3;
      for (let i = Math.floor((-halfX - shift) / mirror) - 1; i * mirror + shift < halfX + mirror; i++) {
        const x = i * mirror + shift + mirror * 0.5;
        const arch = (grow: number) => (c: Ctx) => {
          const r = mirror * 0.4 + grow;
          c.moveTo(x - r, ground);
          c.lineTo(x - r, top + 0.05 + mirror * 0.4);
          c.arc(x, top + 0.05 + mirror * 0.4, r, Math.PI, TAU);
          c.lineTo(x + r, ground);
          c.closePath();
        };
        pen.form(lerpColor(wall, metal, 0.5), arch(0.012), 0.003);
        pen.form(lerpColor(wall, pale, look.night ? 0.07 : 0.2), arch(0), 0.002);
        pen.clip(arch(0), () => {
          for (const [at, w] of [[-0.24, 0.05], [-0.14, 0.018], [0.2, 0.08]]) pen.facet(lerpColor(wall, pale, look.night ? 0.11 : 0.3), [x + at, top], [x + at + w, top], [x + at + w - 0.34, ground], [x + at - 0.34, ground]);
        });
      }

      // The counter: a mirror top and a front with a brass line
      const desk = look.night ? toned(look, lerpColor(bg, hue, 0.36), 0.32) : light(look, wall, 0.55);
      pen.flat(desk, -halfX, ground - 0.05, halfX * 2, 0.11);
      pen.flat(light(look, desk, 0.4), -halfX, ground - 0.05, halfX * 2, 0.008);
      pen.flat(deep(look, look.night ? desk : hue, look.night ? 0.3 : 0.12), -halfX, ground + 0.055, halfX * 2, 0.04);
      pen.flat(metal, -halfX, ground + 0.055, halfX * 2, 0.008);

      const [from, to] = [Math.floor((-halfX - shift) / across) - 3, Math.ceil((halfX - shift) / across) + 3];
      const cell = (col: number) => {
        const [formRoll, l1, a1, b1, phase, sizeRoll, side, m1, m2] = rolls(bottleAt(row, col), 9);
        const serial = col + row * 5;
        const liquid0 = colors[wrap(serial * 2 + Math.floor(l1 * 2) + Math.floor(firstWall * 11), colors.length)];
        const liquid = distinct(wall, [look.single ? toned(look, liquid0, 0.35) : liquid0, ...colors, pale], 62);
        const glass = lerpColor(lerpColor(wall, pale, look.night ? 0.42 : 0.62), liquid, 0.12);
        const a = distinct(liquid, [pick(colors, a1), ...colors, pale], 90);
        const b = distinct(a, [pick(colors, b1), pale, ...colors, ink], 90);
        const spray = wrap(serial, 3) === 0;
        const hero = spray || wrap(serial, 3) === 1;
        const form = wrap(serial * 5 + Math.floor(firstForm * FORMS.length) + Math.floor(formRoll * 2), FORMS.length);
        const size = (hero ? 0.44 : 0.36) * (0.92 + sizeRoll * 0.16) * bottleSize;
        return { potion: { liquid, glass, metal, a, b, wall, phase } as Potion, spray, form, size, side: side < 0.5 ? -1 : 1, scentHue: pick(colors, m1), scentRoll: m2, x: shift + (col + 0.5) * across, serial };
      };

      // Scents rise behind the bottles
      for (let col = from; col <= to; col++) {
        const { spray, form, size, side, scentHue, scentRoll, x, potion, serial } = cell(col);
        if (!spray) continue;
        const { h } = FORMS[form];
        const big = (0.17 + scent * 0.075) * Math.min(1.12, bottleSize ** 0.5);
        const [nx, ny] = [x + side * 0.2 * size, ground - (h + 0.12) * size];
        const cx = x + side * across * 0.55;
        const cy = top + 0.035 + big * 0.8;
        const base = distinct(wall, [light(look, scentHue, look.night ? 0.68 : 0.82), pale], 60);
        const tint = look.single ? ink : contrastRatio(scentHue, base) > 1.7 ? scentHue : contrastingColor(base, [deep(look, scentHue, 0.35), ink]);
        const mist: Mist = { air: base, soft: lerpColor(base, tint, look.single && look.night ? 0.3 : 0.34), mid: lerpColor(base, tint, 0.66), strong: deep(look, tint, 0.26) };
        const kind = wrap(Math.floor(serial / 3) * 3 + Math.floor(firstScent * SCENTS.length), SCENTS.length);
        if (scentRoll < 0.45 + scent * 0.75) pen.at(cx, cy, big, (one) => drawMist(one, kind, mist, [(nx - cx) / big, (ny - cy) / big], potion.phase, side < 0));
      }

      // The sprays stand before the plain bottles, so that their rubber balls stay in sight
      for (const pass of [1, 0, 2]) for (let col = from; col <= to; col++) {
        const { potion, spray, form, size, side, x, serial } = cell(col);
        if (wrap(serial, 3) !== pass) continue;
        const front = pass === 2;
        const y = ground + (front ? 0.024 : 0.0);
        const { w, h } = FORMS[form];
        // Light falls through onto the counter
        pen.disc(withAlpha(ink, look.night ? 0.32 : 0.16), x + 0.02, y, w * size * 0.62, 0.016);
        pen.disc(withAlpha(potion.liquid, 0.55), x + w * size * 0.42, y + 0.006, w * size * 0.42, 0.017);
        pen.disc(light(look, potion.liquid, 0.7), x + w * size * 0.46, y + 0.007, w * size * 0.2, 0.007);
        for (const k of [0.75, 0.95, 1.1]) pen.disc(withAlpha(light(look, potion.liquid, 0.5), 0.8), x + w * size * k, y + 0.004 + (k - 0.75) * 0.02, 0.012, 0.004);
        pen.at(x, y, size, (one) => {
          drawBottle(one, form, potion, facets);
          one.at(0, -h, 1, (top1) => {
            if (spray) return top1.at(0, 0.005, 1, (s) => drawSprayer(s, potion.a, potion.b, metal, potion.phase), 0, side > 0);
            top1.box(metal, -0.075, -0.055, 0.15, 0.06, 0.015);
            top1.line(light(look, metal, 0.7), 0.012, [-0.05, -0.04], [-0.05, -0.012]);
            top1.at(0, -0.05, 0.31, (s) => STOPPERS[wrap(serial * 2 + Math.floor(firstStopper * STOPPERS.length) + (serial > 0 ? Math.floor(serial / 9) : 0), STOPPERS.length)](s, potion.a, potion.b, metal), 0, side > 0, 0.032);
          });
        }, 0, false, 0.012);
      }

      // Little samples in front
      for (let col = from; col <= to; col++) {
        const [there, dx, l, a, kind, size] = rolls(smallAt(row, col), 6);
        if (there > 0.5) continue;
        const liquid = distinct(wall, [pick(colors, l), ...colors, pale], 62);
        const small = (0.12 + size * 0.05) * bottleSize;
        const x = shift + (col + dx * 0.24 - 0.12) * across;
        const form = Math.floor(kind * FORMS.length);
        const { w, h } = FORMS[form];
        const y = ground + 0.046;
        pen.disc(withAlpha(liquid, 0.5), x + w * small * 0.5, y, w * small * 0.5, 0.008);
        pen.at(x, y, small, (one) => {
          drawBottle(one, form, { liquid, glass: lerpColor(lerpColor(wall, pale, look.night ? 0.42 : 0.62), liquid, 0.12), metal, a: pale, b: ink, wall, phase: there }, facets * 0.4);
          one.box(metal, -0.09, -h - 0.07, 0.18, 0.09, 0.02);
          one.ball(distinct(liquid, [pick(colors, a), ...colors, pale], 90), 0, -h - 0.17, 0.12);
        }, 0, false, 0.02);
      }
    }
    ctx.restore();
  },
};
