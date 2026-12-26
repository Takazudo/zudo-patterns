import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'archSize', label: 'Arch Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'song', label: 'Song', min: 0.25, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'ornament', label: 'Ornament', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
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
    // At a sharp bend the outline would grow spikes, so such a limb is a chain of discs and bars
    const folded = heading.some((angle, i) => i > 0 && Math.cos(angle - heading[i - 1]) < 0.6);
    const chain = (fill: string, more: number) => {
      ctx.fillStyle = fill;
      spots.forEach(([x, y, w], i) => {
        ctx.beginPath();
        ctx.arc(x, y, w + more, 0, TAU);
        ctx.fill();
        if (i === last) return;
        const [nx, ny, nw] = spots[i + 1];
        const angle = Math.atan2(ny - y, nx - x);
        const [sin, cos] = [Math.sin(angle), Math.cos(angle)];
        ctx.beginPath();
        ctx.moveTo(x + sin * (w + more), y - cos * (w + more));
        ctx.lineTo(nx + sin * (nw + more), ny - cos * (nw + more));
        ctx.lineTo(nx - sin * (nw + more), ny + cos * (nw + more));
        ctx.lineTo(x - sin * (w + more), y + cos * (w + more));
        ctx.fill();
      });
    };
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
    const draw = folded ? chain : paint;
    if (rim > 0) draw(deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
    draw(color, 0);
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

// ── A cat, about one unit tall, on y = 0 ─────────

type CatPose = 'sit' | 'listen' | 'sleep' | 'walk' | 'reach';

function drawCat(pen: Pen, fur: string, dark: string, pose: CatPose) {
  const { look } = pen;
  const pink = lerpColor(fur, look.single ? look.ink : near(look, 352, 0.6), look.single ? 0.35 : 0.7);
  const head = (x: number, y: number, mood: 'open' | 'shut' | 'sleep', turn = 0) => pen.at(x, y, 0.25, (h) => {
    for (const s of [-1, 1]) {
      h.blob(fur, [[s * 0.98, 0], [s * 1.02, -0.8], [s * 0.94, -1.22], [s * 0.5, -1.02], [s * 0.14, -0.7]]);
      h.facet(pink, [s * 0.84, -0.5], [s * 0.86, -0.98], [s * 0.44, -0.78]);
    }
    const skull: readonly Dot[] = [[0, -0.82], [0.62, -0.7], [1.04, -0.1], [0.94, 0.4], [0.5, 0.74], [0, 0.8], [-0.5, 0.74], [-0.94, 0.4], [-1.04, -0.1], [-0.62, -0.7]];
    h.blob(fur, skull);
    h.clip((c) => traceSmooth(c, skull), () => {
      for (const px of [-0.26, 0, 0.26]) h.limb(dark, [[px * 1.2, -0.95], [px * 0.8, -0.46]], [0.09, 0.03], 0);
    });
    const line = distinct(fur, [look.ink, look.pale], 90);
    for (const s of [-1, 1]) {
      if (mood === 'open') h.disc(line, s * 0.44, -0.04, 0.12, 0.18);
      else h.arc(line, 0.1, s * 0.44, mood === 'shut' ? 0.06 : -0.12, 0.2, mood === 'shut' ? Math.PI * 1.12 : 0.3, mood === 'shut' ? Math.PI * 1.88 : Math.PI - 0.3);
      if (h.pixel > 14) for (const dy of [0.24, 0.44]) h.line(line, 0.035, [s * 0.6, dy], [s * 1.36, dy + (dy - 0.34) * 0.9]);
    }
    h.facet(pink, [-0.12, 0.2], [0.12, 0.2], [0, 0.34]);
    h.curve(line, 0.06, [[-0.24, 0.4], [-0.1, 0.5], [0, 0.34], [0.1, 0.5], [0.24, 0.4]]);
  }, turn, false, 0.09);
  const stripes = (spots: readonly (readonly [Dot, Dot])[]) => {
    for (const [a, b] of spots) pen.limb(dark, [a, b], [0.028, 0.008], 0);
  };
  if (pose === 'sleep') {
    pen.blob(fur, [[-0.54, -0.06], [-0.5, -0.32], [-0.2, -0.5], [0.18, -0.48], [0.46, -0.28], [0.5, -0.02], [0, 0.0]]);
    stripes([[[-0.2, -0.48], [-0.14, -0.3]], [[0, -0.51], [0.05, -0.32]], [[0.18, -0.48], [0.2, -0.32]]]);
    pen.limb(fur, [[-0.46, -0.12], [-0.4, -0.02], [0.02, 0], [0.3, -0.04]], [0.06, 0.07, 0.062, 0.04]);
    head(0.42, -0.24, 'sleep', 0.12);
  } else if (pose === 'walk') {
    pen.limb(fur, [[-0.42, -0.46], [-0.64, -0.58], [-0.62, -0.86], [-0.48, -0.94]], [0.05, 0.05, 0.05, 0.034]);
    for (const [x, to] of [[-0.3, -0.4], [0.22, 0.34]]) pen.limb(deep(look, fur, 0.2), [[x, -0.36], [(x + to) / 2 + 0.03, -0.18], [to, -0.02]], [0.08, 0.05, 0.045]);
    pen.blob(fur, [[-0.46, -0.46], [-0.3, -0.58], [0.06, -0.54], [0.36, -0.58], [0.4, -0.38], [0.04, -0.25], [-0.38, -0.27]]);
    stripes([[[-0.22, -0.56], [-0.18, -0.38]], [[-0.03, -0.55], [0.02, -0.38]], [[0.16, -0.55], [0.18, -0.4]]]);
    for (const [x, to] of [[-0.34, -0.22], [0.28, 0.16]]) pen.limb(fur, [[x, -0.38], [(x + to) / 2 - 0.02, -0.18], [to, -0.02]], [0.09, 0.055, 0.048]);
    head(0.46, -0.7, 'open');
  } else if (pose === 'reach') {
    pen.limb(fur, [[-0.12, -0.12], [-0.4, -0.04], [-0.6, -0.16], [-0.58, -0.36]], [0.05, 0.05, 0.05, 0.035]);
    pen.limb(deep(look, fur, 0.2), [[0.06, -0.7], [0.22, -0.72], [0.34, -0.84]], [0.06, 0.05, 0.05]);
    pen.blob(fur, [[0.04, -0.86], [0.18, -0.7], [0.18, -0.4], [0.16, -0.12], [0, -0.02], [-0.24, -0.06], [-0.26, -0.3], [-0.14, -0.66]]);
    pen.limb(fur, [[-0.12, -0.18], [0.04, -0.12], [-0.02, -0.02]], [0.12, 0.08, 0.05]);
    pen.limb(fur, [[0.04, -0.7], [0.26, -0.86], [0.36, -1.08]], [0.07, 0.055, 0.052]);
    head(0.02, -0.98, 'open', -0.08);
  } else {
    pen.limb(fur, [[0.2, -0.06], [0.48, -0.02], [0.62, -0.14], [0.54, -0.3]], [0.06, 0.06, 0.055, 0.03]);
    pen.blob(fur, [[0, -0.76], [0.17, -0.64], [0.24, -0.4], [0.33, -0.12], [0.24, 0], [-0.24, 0], [-0.33, -0.12], [-0.24, -0.4], [-0.17, -0.64]]);
    stripes([[[-0.29, -0.3], [-0.16, -0.27]], [[-0.24, -0.44], [-0.13, -0.41]], [[0.29, -0.3], [0.16, -0.27]], [[0.24, -0.44], [0.13, -0.41]]]);
    for (const s of [-1, 1]) pen.limb(fur, [[s * 0.08, -0.4], [s * 0.08, -0.2], [s * 0.075, -0.03]], [0.066, 0.055, 0.052]);
    head(0, -0.84, pose === 'listen' ? 'shut' : 'open', pose === 'listen' ? -0.12 : 0);
  }
}

// ── The courtyard ─────────

/** One bay of the wall. The sill of its opening is at y = 0. */
const BAY = 0.8;
const OPEN = 0.5;
const SPRING = -0.36;
const TOP = -0.94;
/** From one row of arches to the next */
const STOREY = 1.26;

interface Court {
  sky: string;
  haze: string;
  stone: string;
  stoneDark: string;
  gold: string;
  leaf: string;
  leafDark: string;
  orange: string;
  water: string;
  wood: string;
  shadow: string;
  /** Glazed walls, strong and rather dark */
  glazes: readonly string[];
  /** Vines and small ornament, clear on every glaze */
  vines: readonly string[];
  plumes: readonly string[];
}

type Form = (c: Ctx) => void;

/** Five openings: pointed, horseshoe, many-lobed, keel and stepped. Each goes from the left jamb over the top to the right one. */
const ARCHES: readonly Form[] = [
  (c) => {
    c.lineTo(-OPEN / 2, SPRING);
    c.bezierCurveTo(-OPEN / 2, SPRING - 0.17, -0.12, SPRING - 0.27, 0, SPRING - 0.32);
    c.bezierCurveTo(0.12, SPRING - 0.27, OPEN / 2, SPRING - 0.17, OPEN / 2, SPRING);
  },
  (c) => {
    c.lineTo(-OPEN / 2 + 0.035, SPRING + 0.07);
    c.arc(0, SPRING - 0.035, OPEN / 2 + 0.005, Math.PI - 0.43, TAU + 0.43);
  },
  (c) => {
    c.lineTo(-OPEN / 2, SPRING);
    const lobes = 7;
    for (let i = 0; i < lobes; i++) {
      const spot = (t: number): Dot => {
        const a = Math.PI * (1 + t);
        return [Math.cos(a) * OPEN * 0.5, SPRING + Math.sin(a) * (0.27 + 0.05 * Math.sin(t * Math.PI) ** 6)];
      };
      const [a, b] = [spot(i / lobes), spot((i + 1) / lobes)];
      const r = Math.hypot(b[0] - a[0], b[1] - a[1]) * 0.56;
      const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
      c.arc((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, r, turn + Math.PI + 0.3, turn - 0.3);
    }
    c.lineTo(OPEN / 2, SPRING);
  },
  (c) => {
    c.lineTo(-OPEN / 2, SPRING + 0.02);
    c.bezierCurveTo(-OPEN / 2 - 0.02, SPRING - 0.2, -0.09, SPRING - 0.17, 0, SPRING - 0.36);
    c.bezierCurveTo(0.09, SPRING - 0.17, OPEN / 2 + 0.02, SPRING - 0.2, OPEN / 2, SPRING + 0.02);
  },
  (c) => {
    c.lineTo(-OPEN / 2, SPRING);
    c.quadraticCurveTo(-OPEN / 2, SPRING - 0.13, -0.17, SPRING - 0.13);
    c.lineTo(-0.17, SPRING - 0.17);
    c.quadraticCurveTo(-0.16, SPRING - 0.27, -0.075, SPRING - 0.27);
    c.quadraticCurveTo(-0.05, SPRING - 0.32, 0, SPRING - 0.35);
    c.quadraticCurveTo(0.05, SPRING - 0.32, 0.075, SPRING - 0.27);
    c.quadraticCurveTo(0.16, SPRING - 0.27, 0.17, SPRING - 0.17);
    c.lineTo(0.17, SPRING - 0.13);
    c.quadraticCurveTo(OPEN / 2, SPRING - 0.13, OPEN / 2, SPRING);
  },
];

const opening = (arch: Form): Form => (c) => {
  c.moveTo(-OPEN / 2, 0.01);
  arch(c);
  c.lineTo(OPEN / 2, 0.01);
};

/** Small glazed tiles; `fine` is the size of one */
const TILES: readonly ((pen: Pen, x: number, y: number, fine: number, a: string, b: string, i: number, j: number) => void)[] = [
  (pen, x, y, s, a) => pen.facet(a, ...Array.from({ length: 16 }, (_, k): Dot => polar(s * (k % 2 ? 0.27 : 0.44), (k / 16) * TAU, x, y))),
  (pen, x, y, s, a, b, i, j) => pen.facet((i + j) % 2 ? a : b, [x, y - s * 0.46], [x + s * 0.46, y], [x, y + s * 0.46], [x - s * 0.46, y]),
  (pen, x, y, s, a, b, i, j) => {
    for (const k of [0, 1]) pen.arc(k ? a : b, s * 0.09, x, y, s * (0.24 + k * 0.2), (i + j) % 2 ? 0 : Math.PI, (i + j) % 2 ? Math.PI : TAU);
  },
  (pen, x, y, s, a, b, i, j) => {
    for (let k = 0; k < 4; k++) pen.disc(a, ...polar(s * 0.24, (k / 4) * TAU, x, y), s * 0.19, s * 0.1, (k / 4) * TAU);
    if ((i + j) % 2) pen.disc(b, x, y, s * 0.1);
  },
  (pen, x, y, s, a, b, i, j) => {
    if ((i + j) % 2) pen.facet(a, [x - s / 2, y - s / 2], [x + s / 2, y - s / 2], [x, y]);
    pen.facet((i + j) % 2 ? a : b, [x - s / 2, y + s / 2], [x + s / 2, y + s / 2], [x, y]);
  },
];

function tileWall(pen: Pen, design: number, [x0, y0, x1, y1]: readonly [number, number, number, number], size: number, a: string, b: string) {
  const s = Math.max(size, 5 / pen.pixel);
  const draw = TILES[design % TILES.length];
  const [cols, rows] = [Math.ceil((x1 - x0) / s / 2) + 1, Math.ceil((y1 - y0) / s) + 1];
  for (let j = 0; j < rows; j++) for (let i = -cols; i <= cols; i++) draw(pen, (x0 + x1) / 2 + i * s, y0 + (j + 0.5) * s, s, a, b, i, j);
}

// ── Vines: a song that grows ─────────

/** A line that curls in more and more, as in carved scrollwork */
function curl(from: Dot, heading: number, length: number, turning: number, steps = 15): Dot[] {
  const points: Dot[] = [from];
  let [x, y] = from;
  let angle = heading;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    angle += (turning * (0.35 + 1.95 * t * t)) / steps;
    x += (Math.cos(angle) * length * (1 - t * 0.35)) / steps;
    y += (Math.sin(angle) * length * (1 - t * 0.35)) / steps;
    points.push([x, y]);
  }
  return points;
}

function vineLeaf(pen: Pen, color: string, rib: string, x: number, y: number, size: number, turn: number, side: number) {
  pen.at(x, y, size, (p) => {
    p.form(color, (c) => {
      c.moveTo(0, 0);
      c.bezierCurveTo(0.2, -0.5, 0.75, -0.55, 1.05, -0.2);
      c.quadraticCurveTo(0.86, -0.22, 0.8, -0.1);
      c.quadraticCurveTo(0.86, 0.06, 0.66, 0.02);
      c.quadraticCurveTo(0.6, 0.2, 0.42, 0.08);
      c.quadraticCurveTo(0.2, 0.18, 0, 0);
    });
    if (p.pixel > 14) p.curve(rib, 0.06, [[0.08, -0.04], [0.42, -0.2], [0.82, -0.26]]);
  }, turn, false, 0.09);
  if (side === 0) return;
}

const BLOOMS: readonly ((pen: Pen, a: string, b: string, c: string) => void)[] = [
  (pen, a, b) => {
    for (let i = 0; i < 6; i++) pen.ball(a, ...polar(0.62, (i / 6) * TAU), 0.4, 0.3, (i / 6) * TAU);
    pen.ball(b, 0, 0, 0.34);
  },
  (pen, a, b, c) => {
    // A split pomegranate
    pen.poly(a, [[-0.24, -0.7], [-0.36, -1.12], [0, -0.92], [0.36, -1.12], [0.24, -0.7]]);
    pen.ball(a, 0, 0, 0.84, 0.8);
    pen.blob(b, [[0, -0.6], [0.36, 0], [0, 0.6], [-0.36, 0]]);
    for (const [x, y] of [[0, -0.26], [-0.12, 0.02], [0.12, 0.04], [0, 0.3]]) pen.disc(c, x, y, 0.1);
  },
  (pen, a, b) => {
    for (const [turn, tone] of [[-0.9, a], [0.9, a], [0, b]] as const) pen.at(0, 0.5, 1, (p) => p.blob(tone, [[0, 0.1], [0.36, -0.7], [0, -1.5], [-0.36, -0.7]]), turn);
    pen.ball(a, 0, 0.5, 0.24);
  },
  (pen, a, b) => {
    pen.poly(a, Array.from({ length: 16 }, (_, k): Dot => polar(k % 2 ? 0.6 : 1, (k / 16) * TAU)));
    pen.ball(b, 0, 0, 0.36);
  },
];

interface VineLook {
  stem: string;
  leaf: string;
  rib: string;
  petal: string;
  heart: string;
  bloom: number;
  /** Width of a stem */
  thick: number;
}

/** A curling twig with leaves on its outside and a flower in its eye */
function twig(pen: Pen, look: VineLook, points: readonly Dot[], size: number, leaves: number) {
  const n = points.length;
  pen.limb(look.stem, points, points.map((_, i) => look.thick * mix(1, 0.45, i / n)), look.thick * 0.7);
  if (pen.pixel * size > 5) for (let i = 1; i <= leaves; i++) {
    const at = Math.min(n - 2, Math.round((i / (leaves + 0.6)) * (n - 1)));
    const [a, b] = [points[at], points[at + 1]];
    const heading = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const before = points[Math.max(0, at - 1)];
    const outside = (b[0] - a[0]) * (a[1] - before[1]) - (b[1] - a[1]) * (a[0] - before[0]) > 0 ? 1 : -1;
    const side = i % 3 ? outside : -outside;
    pen.at(a[0], a[1], 1, (p) => vineLeaf(p, look.leaf, look.rib, 0, 0, size, side > 0 ? 0.35 : -0.35, side), heading);
  }
  const [x, y] = points[n - 1];
  pen.at(x, y, size * 0.62, (p) => BLOOMS[look.bloom % BLOOMS.length](p, look.petal, look.heart, look.stem), Math.atan2(y - points[n - 2][1], x - points[n - 2][0]) + Math.PI / 2, false, 0.16);
}

/** Where the song leaves the bill it is still a wave with notes on it; on the wall it is a vine. */
function songLine(pen: Pen, look: VineLook, points: readonly Dot[]) {
  pen.limb(look.stem, points, points.map((_, i) => look.thick * mix(0.55, 1, i / (points.length - 1))), look.thick * 0.7);
  if (pen.pixel < 60) return;
  const spots = sampleLimb(points, [1], 5);
  for (let i = 2; i < spots.length - 3; i += 3) {
    const [x, y] = spots[i];
    const [nx, ny] = spots[i + 1];
    const a = Math.atan2(ny - y, nx - x) + ((i / 3) % 2 ? 1 : -1) * 1.1;
    const [ex, ey] = polar(0.045, a, x, y);
    pen.line(look.stem, look.thick * 0.6, [x, y], [ex, ey]);
    pen.ball(look.petal, ex, ey, 0.015, 0.012, 0.4, 0.008);
  }
}

// ── Birds. One unit tall, their feet at y = 0, looking right. ─────────

interface Plumage {
  back: string;
  breast: string;
  wing: string;
  mark: string;
  cap: string;
  bill: string;
  /** 0 plain, 1 spotted breast, 2 mask, 3 crest, 4 bib, 5 streaks, 6 long tail, 7 two bars */
  kind: number;
}

type BirdPose = 'sing' | 'puff' | 'fly' | 'rest';

/** Where the bill opens, seen from the feet */
const BILL: Record<BirdPose, Dot> = { sing: [0.46, -1.12], puff: [0.5, -1.0], fly: [0.52, -0.62], rest: [0.42, -0.8] };

function drawBird(pen: Pen, plume: Plumage, pose: BirdPose, legs = true) {
  const { look } = pen;
  const { back, breast, wing, mark, cap, bill, kind } = plume;
  const line = distinct(back, [look.ink, look.pale], 90);
  const flying = pose === 'fly';
  const puff = pose === 'puff' ? 0.06 : 0;
  const long = kind === 6 ? 1.5 : 1;
  // Tail
  const tail: Dot = flying ? [-0.38, -0.4] : [-0.26, -0.24];
  for (const [i, turn] of [0.24, 0, -0.2].entries()) {
    const a = (flying ? Math.PI * 0.98 : Math.PI * 0.8) + turn;
    pen.limb(i === 1 ? mark : wing, [tail, polar(0.3 * long, a, ...tail), polar(0.56 * long, a - 0.06, ...tail)], [0.07, 0.062, 0.04]);
  }
  if (flying) pen.blob(deep(look, wing, 0.24), [[0.04, -0.52], [0.0, -0.9], [0.22, -1.24], [0.34, -0.96], [0.26, -0.56]]);
  if (legs && !flying) for (const x of [-0.02, 0.12]) pen.line(line, 0.032, [x, -0.2], [x + 0.02, 0], [x + 0.08, 0.01]);
  const body: readonly Dot[] = flying
    ? [[-0.42, -0.42], [-0.2, -0.58], [0.1, -0.66], [0.32, -0.6], [0.34, -0.42], [0.16, -0.28], [-0.14, -0.28]]
    : [[-0.32, -0.26], [-0.24, -0.5], [-0.04, -0.74], [0.16, -0.86], [0.32 + puff, -0.7], [0.36 + puff * 1.4, -0.46], [0.24, -0.2], [0.02, -0.1], [-0.2, -0.13]];
  const trace: Form = (c) => traceSmooth(c, body);
  pen.form(back, trace);
  pen.clip(trace, () => {
    pen.disc(breast, 0.28, flying ? -0.34 : -0.42, 0.3, flying ? 0.2 : 0.36, 0.2);
    if (kind === 1 || kind === 5) for (let i = 0; i < 12; i++) {
      const [x, y] = [0.1 + (i % 4) * 0.085, -0.66 + Math.floor(i / 4) * 0.15 + (i % 2) * 0.06];
      if (kind === 1) pen.disc(mark, x, y + (flying ? 0.16 : 0), 0.028);
      else pen.limb(mark, [[x, y], [x - 0.03, y + 0.1]], [0.018, 0.012], 0);
    }
    if (kind === 4) pen.disc(mark, 0.34, -0.7, 0.17, 0.2);
  });
  // Head, thrown back when it sings
  const [hx, hy, turn] = flying ? [0.34, -0.66, -0.1] : pose === 'rest' ? [0.2, -0.86, 0.1] : [0.22, -0.95, pose === 'puff' ? -0.32 : -0.6];
  pen.at(hx, hy, 1, (h) => {
    if (kind === 3) for (const a of [-0.5, -0.2, 0.1]) h.limb(cap, [[-0.04, -0.12], [-0.12 + a * 0.12, -0.26], [-0.24 + a * 0.2, -0.34 - a * 0.06]], [0.04, 0.034, 0.012]);
    const open = pose === 'rest' ? 0.06 : 0.42;
    h.at(0.13, 0.01, 1, (b) => b.poly(bill, [[0, -0.06], [0.2, 0.0], [0, 0.03]]), -open * 0.5, false, 0.02);
    h.at(0.13, 0.04, 1, (b) => b.poly(deep(look, bill, 0.16), [[0, -0.03], [0.16, 0.0], [0, 0.045]]), open * 0.7, false, 0.02);
    const skull: Form = (c) => c.ellipse(0, 0, 0.185, 0.172, 0, 0, TAU);
    h.form(back, skull);
    h.clip(skull, () => {
      h.disc(cap, -0.05, -0.13, 0.2, 0.13, 0.15);
      h.disc(breast, 0.06, 0.13, 0.16, 0.1);
      if (kind === 2) h.limb(mark, [[-0.16, 0.0], [0.2, 0.0]], [0.05, 0.045], 0);
    });
    const face = distinct(kind === 2 ? mark : back, [look.ink, look.pale], 90);
    if (pose === 'fly' || pose === 'rest') h.disc(face, 0.055, -0.02, 0.026);
    else h.arc(face, 0.022, 0.05, 0.0, 0.036, Math.PI * 1.1, Math.PI * 1.9);
  }, turn);
  // Wing in three layers
  if (flying) {
    for (const [i, a] of [-2.5, -2.25, -2.0, -1.75].entries()) pen.limb(i % 2 ? wing : light(look, wing, 0.2), [[0.0, -0.52], polar(0.3, a, 0.0, -0.52), polar(0.66 - i * 0.03, a - 0.08, 0.0, -0.52)], [0.09, 0.085, 0.03]);
    pen.blob(wing, [[0.18, -0.5], [0.12, -0.72], [-0.12, -0.8], [-0.22, -0.6], [-0.1, -0.44]]);
    return;
  }
  const lift = pose === 'puff' ? 0.5 : 0;
  pen.at(0.02, -0.62, 1, (w) => {
    for (const [i, a] of [2.42, 2.24, 2.06].entries()) w.limb(i % 2 ? light(look, wing, 0.16) : wing, [[-0.02, 0.06], polar(0.24, a, -0.02, 0.06), polar(0.5 - i * 0.05, a, -0.02, 0.06)], [0.08, 0.078, 0.022]);
    w.blob(wing, [[0.1, -0.02], [0.02, -0.12], [-0.16, 0.0], [-0.22, 0.18], [-0.06, 0.24], [0.09, 0.14]]);
    if (kind === 7 || kind === 0) for (const k of [0, 0.09]) w.curve(mark, 0.034, [[-0.2 + k, 0.1 - k * 0.6], [-0.08 + k, 0.15 - k * 0.5], [0.02 + k * 0.5, 0.1 - k * 0.3]]);
  }, lift);
}

// ── Things in and before the openings ─────────

function orangeTree(pen: Pen, { leaf, leafDark, orange, wood }: Court, x: number, y: number, size: number, seed: number) {
  pen.at(x, y, size, (p) => {
    p.limb(wood, [[0, 0], [0.01, -0.22], [-0.01, -0.42]], [0.034, 0.026, 0.024]);
    p.form(leafDark, (c) => {
      for (let i = 0; i < 9; i++) c.arc(...polar(0.22, (i / 9) * TAU + seed, 0, -0.58), 0.105, (i / 9) * TAU + seed - 1.2, (i / 9) * TAU + seed + 1.2);
      c.closePath();
    });
    p.disc(leaf, -0.05, -0.64, 0.21, 0.19);
    for (let i = 0; i < 12; i++) p.disc(leafDark, ...polar(0.07 + (i % 3) * 0.07, i * 2.4 + seed, -0.02, -0.6), 0.034, 0.014, i);
    for (let i = 0; i < 8; i++) p.ball(orange, ...polar(0.09 + ((i * 5) % 4) * 0.055, i * 2.1 + seed, 0, -0.57), 0.036, undefined, 0, 0.014);
  });
}

function fountain(pen: Pen, { stone, stoneDark, water, gold }: Court) {
  const { look } = pen;
  for (const s of [-1, 1]) for (const k of [0.1, 0.17]) pen.curve(light(look, water, 0.35), 0.014, [[0, -0.36], [s * k * 0.7, -0.46 + k * 0.3], [s * k * 1.2, -0.2]]);
  pen.box(stoneDark, -0.03, -0.34, 0.06, 0.26, 0.01);
  pen.form(stone, (c) => {
    c.moveTo(-0.13, -0.25);
    c.quadraticCurveTo(-0.1, -0.17, 0, -0.17);
    c.quadraticCurveTo(0.1, -0.17, 0.13, -0.25);
    c.closePath();
  });
  pen.ball(water, 0, -0.25, 0.12, 0.022, 0, 0.01);
  pen.form(stone, (c) => {
    c.moveTo(-0.23, -0.1);
    c.lineTo(-0.2, 0.01);
    c.lineTo(0.2, 0.01);
    c.lineTo(0.23, -0.1);
    c.closePath();
  });
  pen.ball(water, 0, -0.1, 0.22, 0.034, 0, 0.012);
  for (const x of [-0.13, 0, 0.13]) pen.facet(gold, [x, -0.055], [x + 0.03, -0.03], [x, -0.005], [x - 0.03, -0.03]);
  pen.disc(gold, 0, -0.36, 0.022);
}

/** Its door has been open for years; now flowers live in it. */
function openCage(pen: Pen, { gold, leaf, orange }: Court) {
  pen.line(gold, 0.012, [0, -0.3], [0, -0.44]);
  pen.ball(leaf, 0, -0.03, 0.12, 0.05, 0, 0.012);
  for (const [x, y] of [[-0.08, -0.07], [-0.02, -0.11], [0.06, -0.08], [0.12, -0.04], [-0.13, 0.0]]) pen.ball(orange, x, y, 0.024, undefined, 0, 0.009);
  for (let i = -3; i <= 3; i++) if (i !== 1 && i !== 2) pen.curve(gold, 0.012, [[i * 0.045, 0.0], [i * 0.047, -0.14], [i * 0.03, -0.26], [0, -0.3]]);
  pen.box(gold, -0.15, -0.005, 0.3, 0.03, 0.01, 0.012);
  pen.stroke(gold, 0.012, (c) => c.ellipse(0, -0.14, 0.14, 0.02, 0, 0, TAU));
  // The door swings outside
  pen.stroke(gold, 0.011, (c) => {
    c.rect(0.15, -0.14, 0.09, 0.13);
    c.moveTo(0.18, -0.14);
    c.lineTo(0.18, -0.01);
    c.moveTo(0.21, -0.14);
    c.lineTo(0.21, -0.01);
  });
}

function pot(pen: Pen, { leaf, leafDark, orange }: Court, clay: string, band: string, seed: number) {
  for (let i = 0; i < 7; i++) {
    const a = -Math.PI / 2 + (i - 3) * 0.34;
    pen.limb(i % 2 ? leaf : leafDark, [[0, -0.16], polar(0.13, a, 0, -0.18), polar(0.24, a + (i - 3) * 0.08, 0, -0.18)], [0.014, 0.034, 0.006]);
  }
  for (let i = 0; i < 3; i++) pen.ball(orange, ...polar(0.2, -Math.PI / 2 + (i - 1) * 0.7 + seed * 0.3, 0, -0.18), 0.032, undefined, 0, 0.011);
  pen.poly(clay, [[-0.1, -0.17], [0.1, -0.17], [0.075, 0], [-0.075, 0]]);
  pen.box(clay, -0.115, -0.19, 0.23, 0.045, 0.012);
  for (let i = 0; i < 4; i++) pen.facet(band, [-0.076 + i * 0.04, -0.05], [-0.056 + i * 0.04, -0.11], [-0.036 + i * 0.04, -0.05]);
}

const star = (r: number, x = 0, y = 0): Dot[] => Array.from({ length: 16 }, (_, k): Dot => polar(k % 2 ? r * 0.76 : r, (k / 16) * TAU + Math.PI / 8, x, y));

// ── The bays ─────────

interface Bay {
  pen: Pen;
  look: Look;
  court: Court;
  song: number;
  vine: VineLook;
  sky: string;
  plume: (k: number) => Plumage;
  roll: number;
}

/** From the bill to the top of the arch, and out into both corners of the wall */
function grow({ pen, song, vine }: Bay, bill: Dot, way: -1 | 0 | 1) {
  const size = 0.082 + song * 0.018;
  if (way === 0) {
    const crown: Dot = [0, SPRING - 0.37];
    for (const s of [-1, 1]) {
      const reach = 0.3 + song * 0.4;
      twig(pen, vine, curl(crown, s > 0 ? -0.42 : Math.PI + 0.42, reach, s * mix(3.1, 5.4, song)), size, Math.round(1 + song * 4));
      if (song > 0.4) twig(pen, vine, curl([s * 0.16, SPRING - 0.4], s > 0 ? 0.36 : Math.PI - 0.36, 0.22 + song * 0.17, -s * mix(2, 3.6, song)), size * 0.82, 2);
    }
    songLine(pen, vine, [bill, [mix(bill[0], 0, 0.2) + 0.05 * Math.sign(bill[0] || 1), bill[1] - 0.07], [mix(bill[0], 0, 0.7), mix(bill[1], crown[1], 0.5)], [0.01, crown[1] + 0.12], crown]);
    pen.at(...crown, size * 0.7, (p) => BLOOMS[(vine.bloom + 1) % BLOOMS.length](p, vine.petal, vine.heart, vine.stem), 0, false, 0.16);
  } else {
    // Through the side of the arch
    const gate: Dot = [way * 0.215, SPRING - 0.27];
    const reach = 0.3 + song * 0.34;
    twig(pen, vine, curl(gate, way > 0 ? -1.0 : Math.PI + 1.0, reach, way * mix(3.2, 5.6, song)), size, Math.round(1 + song * 4));
    if (song > 0.4) twig(pen, vine, curl(gate, way > 0 ? 0.1 : Math.PI - 0.1, 0.2 + song * 0.14, way * 2.6), size * 0.82, 2);
    twig(pen, vine, curl(gate, way > 0 ? -1.75 : Math.PI + 1.75, 0.16 + song * 0.2, -way * mix(1.6, 3.8, song)), size * 0.8, 2);
    // It swings back over the singer
    const back = way * bill[0] < 0.1 ? 0.035 : 0;
    songLine(pen, vine, [bill, [bill[0] - way * back, bill[1] - 0.06], [mix(bill[0], gate[0], 0.3), mix(bill[1], gate[1], 0.72)], [mix(bill[0], gate[0], 0.68), gate[1] + 0.012], gate]);
  }
}

const sing = ({ pen, plume }: Bay, k: number, x: number, y: number, size: number, pose: BirdPose, mirror: boolean): Dot => {
  pen.at(x, y, size, (p) => drawBird(p, plume(k), pose), 0, mirror, 0.034);
  const [bx, by] = BILL[pose];
  return [x + (mirror ? -1 : 1) * bx * size, y + by * size];
};

/** Draws what is in the opening and returns the songs that come out of it. */
type Stage = (bay: Bay) => (readonly [Dot, -1 | 0 | 1])[];

const swing: Stage = (bay) => {
  const { pen, court } = bay;
  pen.line(court.gold, 0.012, [0, SPRING - 0.3], [0, -0.44]);
  pen.stroke(deep(pen.look, court.gold, 0.6), 0.034, (c) => c.arc(0, -0.26, 0.185, 0, TAU));
  pen.stroke(court.gold, 0.02, (c) => c.arc(0, -0.26, 0.185, 0, TAU));
  return [[sing(bay, 0, -0.03, -0.085, 0.31, 'sing', bay.roll < 0.5), 0]];
};

const duet: Stage = (bay) => {
  const { pen, court } = bay;
  pen.limb(court.wood, [[-0.26, -0.1], [0, -0.075], [0.26, -0.1]], [0.016, 0.018, 0.016]);
  return [[sing(bay, 0, -0.135, -0.1, 0.26, 'sing', false), -1], [sing(bay, 1, 0.135, -0.1, 0.26, 'puff', true), 1]];
};

const basin: Stage = (bay) => {
  const { pen, court } = bay;
  pen.at(0.02, 0, 0.95, (p) => fountain(p, court));
  return [[sing(bay, 0, -0.17, -0.085, 0.25, 'puff', false), 0], [sing(bay, 1, 0.14, -0.25, 0.23, 'fly', true), -1]];
};

const cage: Stage = (bay) => {
  const { pen, court } = bay;
  pen.at(-0.02, -0.07, 0.74, (p) => openCage(p, court));
  pen.line(court.gold, 0.012, [-0.02, SPRING - 0.3], [-0.02, -0.4]);
  return [[sing(bay, 0, -0.05, -0.29, 0.26, 'sing', bay.roll < 0.5), 0]];
};

const branch: Stage = (bay) => {
  const { pen, court } = bay;
  pen.limb(court.wood, [[0.28, -0.16], [0.08, -0.13], [-0.14, -0.17]], [0.024, 0.018, 0.008]);
  for (const [x, y, a] of [[0.17, -0.15, -0.9], [-0.02, -0.15, -2.2], [-0.12, -0.17, 2.6], [0.2, -0.14, 1.2]]) vineLeaf(pen, court.leaf, court.leafDark, x, y, 0.1, a, 0);
  for (const [x, y] of [[0.12, -0.08], [-0.08, -0.115]]) pen.ball(court.orange, x, y, 0.036, undefined, 0, 0.012);
  return [[sing(bay, 0, 0.0, -0.145, 0.31, 'puff', true), 0]];
};

/** A blind arch with a picture on tiles; the painted bird has begun to sing as well. */
const painted: Stage = (bay) => {
  const { pen, look, court, plume } = bay;
  const paint = plume(3);
  const faint = (color: string) => lerpColor(color, court.stone, 0.45);
  const flat: Plumage = { ...paint, back: faint(paint.back), breast: faint(paint.breast), wing: faint(paint.wing), mark: faint(paint.mark), cap: faint(paint.cap), bill: faint(paint.bill) };
  pen.flat(court.stone, -0.3, SPRING - 0.4, 0.6, 0.8);
  for (let i = 0; i < 7; i++) pen.disc(faint(court.leaf), ...polar(0.2, 0.3 + i * 0.42, 0, -0.2), 0.05, 0.022, 0.3 + i * 0.42 + 0.9);
  pen.arc(faint(court.leafDark), 0.012, 0, -0.2, 0.18, 0, Math.PI);
  pen.at(-0.03, -0.09, 0.31, (p) => drawBird(p, flat, 'sing'), 0, false, 0.03);
  for (let i = -3; i <= 3; i++) pen.line(withAlpha(look.ink, 0.3), 0.007, [i * 0.1, 0.02], [i * 0.1, -0.76]);
  for (let j = 0; j < 8; j++) pen.line(withAlpha(look.ink, 0.3), 0.007, [-0.3, -j * 0.1], [0.3, -j * 0.1]);
  return [[[-0.03 + BILL.sing[0] * 0.31, -0.09 + BILL.sing[1] * 0.31], 0]];
};

const STAGES: readonly Stage[] = [swing, duet, basin, branch, painted, duet, cage];

/** What can be seen through the opening */
function view({ pen, court, sky, roll }: Bay, what: number) {
  const { look } = pen;
  pen.flat(sky, -0.4, SPRING - 0.45, 0.8, 0.9);
  // The far side of the garden: a low wall with small arches
  const far = lerpColor(sky, court.stoneDark, 0.3);
  pen.flat(far, -0.4, -0.2, 0.8, 0.24);
  for (let i = -3; i <= 3; i++) pen.form(lerpColor(sky, court.stoneDark, 0.42), (c) => {
    c.moveTo(i * 0.105 - 0.032, 0.02);
    c.lineTo(i * 0.105 - 0.032, -0.1);
    c.quadraticCurveTo(i * 0.105 - 0.03, -0.14, i * 0.105, -0.16);
    c.quadraticCurveTo(i * 0.105 + 0.03, -0.14, i * 0.105 + 0.032, -0.1);
    c.lineTo(i * 0.105 + 0.032, 0.02);
  }, 0);
  pen.flat(light(look, far, 0.3), -0.4, -0.215, 0.8, 0.022);
  if (what === 0) for (const s of [-1, 1]) orangeTree(pen, court, s * 0.17, 0.02, 0.62, roll * 5 + s);
  else if (what === 1) orangeTree(pen, court, roll < 0.5 ? -0.14 : 0.14, 0.02, 0.76, roll * 5);
  else for (const [x, h] of [[-0.19, 0.44], [0.2, 0.38], [0.08, 0.3]]) pen.blob(what % 2 ? court.leafDark : court.leaf, [[x, -h], [x + 0.045, -h * 0.5], [x + 0.03, 0.02], [x - 0.03, 0.02], [x - 0.045, -h * 0.5]]);
}

// scheme-mode: semantic — bg tints sky and stone, foregrounds give glazes, vines and plumage
export const songbirdCageArches: PatternGenerator = {
  name: 'songbird-cage-arches',
  displayName: 'Songbird Cage Arches',
  description:
    'Songbirds sit free in the pointed, lobed and horseshoe arches of a tiled courtyard and are very loud: every song leaves the bill as a curling vine and grows into the ornament of the wall. A pair nests in a star, and a cat listens.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const archSize = getParam(options, paramDefs, 'archSize');
    const song = getParam(options, paramDefs, 'song');
    const ornament = getParam(options, paramDefs, 'ornament');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.5 * archSize, 110);
    const [slideX, slideY, firstStage, firstArch, firstHue, firstPlume, firstTile] = rolls(forkRand(rand), 7);
    const bayAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const tone = (level: number) => toned(look, look.brights[0], level);
    const gold = single ? tone(0.78) : near(look, 44, 0.74);
    const leaf = single ? tone(0.5) : near(look, 140, 0.5);
    const sky = single ? lerpColor(bg, look.brights[0], night ? 0.12 : 0.1) : night ? lerpColor(bg, near(look, 220, 0.4), 0.4) : lerpColor(pale, near(look, 205, 0.7), 0.3);
    const stone = night ? (single ? tone(0.62) : lerpColor(pale, near(look, 32, 0.5), 0.42)) : lerpColor(pale, single ? look.brights[0] : near(look, 34, 0.7), single ? 0.12 : 0.24);
    const court: Court = {
      sky,
      haze: lerpColor(sky, pale, 0.3),
      stone,
      stoneDark: lerpColor(stone, ink, 0.26),
      gold,
      leaf,
      leafDark: deep(look, leaf, 0.34),
      orange: single ? tone(0.86) : lerpColor(near(look, 24, 0.6), gold, 0.3),
      water: single ? tone(night ? 0.8 : 0.56) : near(look, 205, 0.58),
      wood: single ? tone(0.34) : lerpColor(near(look, 20, 0.4), ink, 0.24),
      shadow: withAlpha(ink, 0.3),
      glazes: single ? (night ? [0.3, 0.42, 0.24] : [0.2, 0.36, 0.28]).map(tone) : look.brights.map((color) => toned(look, color, night ? 0.32 : 0.3)),
      vines: single ? [tone(night ? 0.9 : 0.94), tone(0.8)] : [gold, lerpColor(pale, gold, 0.16), light(look, near(look, 150, 0.7), 0.3), light(look, near(look, 12, 0.6), 0.3)],
      plumes: single ? [0.25, 0.6, 0.84, 0.42].map(tone) : look.brights.map((color) => toned(look, color, night ? 0.62 : 0.46)),
    };
    const { glazes, vines, plumes } = court;
    const [offX, offY] = [(slideX - 0.5) * BAY, 0.42 + (slideY - 0.5) * 0.3];

    const plumeOf = (serial: number): Plumage => {
      const kind = wrap(serial + Math.floor(firstPlume * 8), 8);
      const of = (i: number) => plumes[wrap(serial * 3 + i + Math.floor(firstPlume * 40), plumes.length)];
      const back = distinct(sky, [of(0), ...plumes, pale, ink], 80);
      const breast = distinct(back, [kind % 2 ? lerpColor(pale, gold, 0.24) : of(1), pale, gold, ink], 85);
      return {
        back,
        breast,
        wing: distinct(back, [deep(look, of(2), 0.12), deep(look, back, 0.42), ink], 60),
        mark: distinct(breast, [kind % 3 ? ink : of(3), ink, pale], 90),
        cap: distinct(back, [of(1), of(2), deep(look, back, 0.45), ink], 60),
        bill: distinct(back, [gold, pale, ink], 70),
        kind,
      };
    };

    const rows = [Math.floor((-halfY - offY) / STOREY), Math.ceil((halfY - offY - TOP) / STOREY)];
    for (let row = rows[0]; row <= rows[1]; row++) {
      const sill = offY + row * STOREY;
      const shift = offX + wrap(row, 2) * BAY * 0.5;
      const cols = [Math.floor((-halfX - shift) / BAY - 0.5), Math.ceil((halfX - shift) / BAY + 0.5)];
      const hue = (i: number) => glazes[wrap(i + row * 2 + Math.floor(firstHue * 9), glazes.length)];
      const wide = (halfX + 0.2) * 2;

      for (let col = cols[0]; col <= cols[1]; col++) {
        const x = shift + col * BAY;
        const [roll, viewRoll] = rolls(bayAt(row, col), 2);
        const serial = col + row * 3;
        const glaze = hue(wrap(col, 2));
        const arch = ARCHES[wrap(serial * 2 + Math.floor(firstArch * 5), ARCHES.length)];
        const design = wrap(col + row * 2 + Math.floor(firstTile * 5), TILES.length);
        const stem = distinct(glaze, [vines[wrap(serial, vines.length)], ...vines, pale, ink], 120);
        const petal = distinct(glaze, [vines[wrap(serial + 1, vines.length)], light(look, court.orange, 0.2), pale, ink], 120);
        const bay: Bay = {
          pen,
          look,
          court,
          song,
          sky,
          roll,
          plume: (k) => plumeOf(serial * 3 + k * 5 + row),
          vine: {
            stem,
            leaf: distinct(glaze, [light(look, leaf, 0.42), stem, pale], 90),
            rib: glaze,
            petal,
            heart: distinct(petal, [glaze, pale, ink], 80),
            bloom: wrap(serial, BLOOMS.length),
            thick: 0.0105,
          },
        };
        pen.at(x, sill, 1, (spot) => {
          const here = { ...bay, pen: spot };
          // Glazed wall
          const side = BAY / 2;
          spot.flat(glaze, -side - 0.01, TOP, BAY + 0.02, -TOP + 0.02);
          spot.clip((c) => c.rect(-side, TOP, BAY, -TOP), () => {
            const size = 0.092;
            if (ornament > 0.22) tileWall(spot, design, [-side, TOP, side, 0], size, lerpColor(glaze, pale, 0.03 + ornament * 0.17), lerpColor(glaze, ink, 0.05 + ornament * 0.22));
          });
          // A frame round the bay
          spot.stroke(court.stone, 0.03, (c) => c.rect(-side + 0.052, TOP + 0.028, BAY - 0.104, -TOP));
          if (ornament > 0.45) for (let i = 0; i < 12; i++) spot.disc(glaze, -side + 0.052 + ((i + 0.5) / 12) * (BAY - 0.104), TOP + 0.028, 0.009);
          const trace = opening(arch);
          let songs: (readonly [Dot, -1 | 0 | 1])[] = [];
          const stage = STAGES[wrap(serial * 2 + Math.floor(firstStage * STAGES.length), STAGES.length)];
          spot.clip(trace, () => {
            view(here, stage === basin ? 2 : Math.floor(viewRoll * 3));
            if (stage === painted) songs = stage(here);
            spot.stroke(court.shadow, 0.12, (c) => {
              c.translate(0.012, 0.02);
              trace(c);
              c.translate(-0.012, -0.02);
            });
          });
          // Stones of two colours round the arch
          const other = distinct(court.stone, [hue(1 - wrap(col, 2)), glaze, ink], 90);
          spot.stroke(deep(look, other, 0.5), 0.098, trace);
          spot.stroke(court.stone, 0.078, trace);
          ctx.setLineDash([0.055, 0.055]);
          ctx.lineCap = 'butt';
          ctx.strokeStyle = other;
          ctx.lineWidth = 0.078;
          ctx.beginPath();
          trace(ctx);
          ctx.stroke();
          ctx.setLineDash([]);
          spot.stroke(gold, 0.013, trace);
          if (stage !== painted) songs = stage(here);
          for (const [bill, way] of songs) grow(here, bill, way);
        });
      }

      // Columns
      for (let col = cols[0] - 1; col <= cols[1]; col++) {
        const x = shift + (col + 0.5) * BAY;
        pen.at(x, sill, 1, (post) => {
          const shaft = distinct(court.stone, [hue(wrap(col + 1, 2)), ink], 80);
          post.box(court.stone, -0.036, SPRING, 0.072, -SPRING, 0.006);
          if (post.pixel > 70) post.clip((c) => c.rect(-0.036, SPRING, 0.072, -SPRING), () => {
            for (let i = 0; i < 9; i++) post.line(shaft, 0.013, [-0.05, SPRING + i * 0.05 + 0.03], [0.05, SPRING + i * 0.05 - 0.02]);
          });
          post.poly(court.stone, [[-0.036, SPRING + 0.01], [0.036, SPRING + 0.01], [0.075, SPRING - 0.075], [-0.075, SPRING - 0.075]]);
          for (const s of [-1, 0, 1]) post.blob(gold, [[s * 0.024, SPRING - 0.005], [s * 0.042 + 0.014, SPRING - 0.035], [s * 0.05, SPRING - 0.066], [s * 0.042 - 0.014, SPRING - 0.035]], 0.006);
          post.box(court.stoneDark, -0.082, SPRING - 0.1, 0.164, 0.03, 0.006);
          post.box(court.stoneDark, -0.058, -0.045, 0.116, 0.05, 0.01);
        });
      }

      // The ledge, and a low wall of tiles below it
      pen.flat(hue(3), -halfX - 0.2, sill + 0.05, wide, STOREY + TOP - 0.05);
      const [low, high] = [sill + 0.06, sill + STOREY + TOP];
      const mid = (low + high) / 2;
      const pitch = BAY / 4;
      const starTone = distinct(hue(3), [gold, pale], 100);
      const kite = distinct(hue(3), [hue(4), lerpColor(hue(3), pale, 0.4)], 50);
      for (let i = Math.floor((-halfX - shift) / pitch) - 1; i * pitch + shift < halfX + pitch; i++) {
        const x = shift + i * pitch;
        const [nest] = rolls(bayAt(row, i, 7), 1);
        const niche = wrap(i, 4) === 2 && wrap((i - 2) / 4 + row, 3) === 0;
        if (niche) continue;
        pen.facet(kite, [x + pitch / 2, low + 0.02], [x + pitch / 2 + 0.03, mid], [x + pitch / 2, high - 0.02], [x + pitch / 2 - 0.03, mid]);
        pen.poly(i % 2 ? starTone : court.stone, star(0.088, x, mid), 0.01);
        pen.poly(hue(i % 2 ? 0 : 1), star(0.05, x, mid), 0.008);
        if (ornament > 0.5) pen.disc(starTone, x, mid, nest < 0.5 ? 0.016 : 0.022);
      }
      // Two of them have moved into a star
      for (let i = Math.floor((-halfX - shift) / pitch) - 2; i * pitch + shift < halfX + pitch * 2; i++) {
        if (wrap(i, 4) !== 2 || wrap((i - 2) / 4 + row, 3) !== 0) continue;
        pen.at(shift + i * pitch, mid + 0.005, 1, (nook) => {
          nook.poly(court.stone, star(0.158), 0.014);
          nook.poly(deep(look, hue(3), 0.55), star(0.124), 0.01);
          nook.clip((c) => {
            for (const point of star(0.3)) c.lineTo(...point);
            c.closePath();
          }, () => {
            nook.at(-0.055, 0.045, 0.115, (p) => drawBird(p, plumeOf(row * 7 + i), 'rest', false), 0, false, 0.05);
            nook.at(0.06, 0.045, 0.115, (p) => drawBird(p, plumeOf(row * 7 + i + 8), 'rest', false), 0, true, 0.05);
            nook.form(court.wood, (c) => {
              c.moveTo(-0.115, 0.02);
              c.quadraticCurveTo(0, 0.055, 0.115, 0.02);
              c.quadraticCurveTo(0.08, 0.11, 0, 0.11);
              c.quadraticCurveTo(-0.08, 0.11, -0.115, 0.02);
            });
            for (let k = 0; k < 9; k++) nook.line(k % 2 ? gold : light(look, court.wood, 0.3), 0.009, [-0.11 + k * 0.022, 0.035 + (k % 3) * 0.012], [-0.05 + k * 0.022, 0.07 + ((k * 2) % 3) * 0.012]);
          });
        });
      }
      pen.box(court.stone, -halfX - 0.2, sill, wide, 0.062, 0);
      pen.flat(court.stoneDark, -halfX - 0.2, sill + 0.044, wide, 0.018);
      pen.box(court.stone, -halfX - 0.2, high - 0.012, wide, 0.024, 0);

      // On the ledge, before the columns
      for (let col = cols[0] - 1; col <= cols[1]; col++) {
        const x = shift + (col + 0.5) * BAY;
        const [lean, coat] = rolls(bayAt(row, col, 3), 2);
        const what = wrap(col + row * 2, 4);
        if (what === 1) {
          const fur = distinct(hue(col), [[ink, lerpColor(pale, gold, 0.3), court.orange, lerpColor(ink, pale, 0.55)][Math.floor(coat * 4)], pale, ink], 80);
          pen.at(x + (lean - 0.5) * 0.04, sill + 0.03, 0.3, (p) => drawCat(p, fur, distinct(fur, [lerpColor(fur, ink, 0.45), lerpColor(fur, pale, 0.4)], 40), coat < 0.8 ? 'listen' : 'sleep'), 0, lean < 0.5, 0.04);
        } else if (what === 3) pen.at(x, sill + 0.03, 0.8, (p) => pot(p, court, plumes[wrap(col, plumes.length)], pale, lean));
        else if (what === 0) {
          const plume = plumeOf(col * 5 + row * 3 + 2);
          pen.at(x, sill + 0.012, 0.18, (p) => drawBird(p, plume, lean < 0.5 ? 'puff' : 'rest'), 0, coat < 0.5, 0.045);
        }
      }
    }
    ctx.restore();
  },
};
