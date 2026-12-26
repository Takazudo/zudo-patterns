import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'penguinSize', label: 'Penguin Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'pebbles', label: 'Pebbles (plain to patterned)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'courtship', label: 'Courtship (shy to lively)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.8 }),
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

// ── Woven, printed and painted patterns. The caller clips them to a shape. ─────────

type Motif = (c: Ctx, x: number, y: number, r: number, i: number, j: number) => void;
const rhomb: Motif = (c, x, y, r) => {
  c.moveTo(x, y - r);
  c.lineTo(x + r * 0.8, y);
  c.lineTo(x, y + r);
  c.lineTo(x - r * 0.8, y);
  c.closePath();
};
const spot: Motif = (c, x, y, r) => {
  c.moveTo(x + r, y);
  c.arc(x, y, r, 0, TAU);
};
const MOTIFS: Record<string, Motif> = {
  dots: (c, x, y, r) => spot(c, x, y, r * 0.62, 0, 0),
  diamonds: rhomb,
  checks: (c, x, y, r, i, j) => {
    if (wrap(i + j, 2) === 0) c.rect(x - r, y - r, r * 2, r * 2);
  },
  triangles: (c, x, y, r) => {
    c.moveTo(x, y - r * 0.8);
    c.lineTo(x + r * 0.86, y + r * 0.72);
    c.lineTo(x - r * 0.86, y + r * 0.72);
    c.closePath();
  },
  stars: (c, x, y, r) => {
    for (let k = 0; k < 16; k++) {
      const [a, q] = [(k / 16) * TAU - Math.PI / 2, k % 2 ? r * 0.44 : r * 0.96];
      if (k) c.lineTo(x + Math.cos(a) * q, y + Math.sin(a) * q);
      else c.moveTo(x + Math.cos(a) * q, y + Math.sin(a) * q);
    }
    c.closePath();
  },
  flowers: (c, x, y, r) => {
    for (let k = 0; k < 5; k++) spot(c, x + Math.cos((k / 5) * TAU - 1.57) * r * 0.56, y + Math.sin((k / 5) * TAU - 1.57) * r * 0.56, r * 0.36, 0, 0);
  },
  hearts: (c, x, y, r) => {
    c.moveTo(x, y + r * 0.8);
    c.bezierCurveTo(x - r * 1.5, y - r * 0.3, x - r * 0.6, y - r * 1.1, x, y - r * 0.35);
    c.bezierCurveTo(x + r * 0.6, y - r * 1.1, x + r * 1.5, y - r * 0.3, x, y + r * 0.8);
  },
  leaves: (c, x, y, r, i) => {
    const s = wrap(i, 2) ? 1 : -1;
    c.moveTo(x - r * 0.7 * s, y + r * 0.8);
    c.quadraticCurveTo(x - r * 0.9 * s, y - r * 0.6, x + r * 0.7 * s, y - r * 0.8);
    c.quadraticCurveTo(x + r * 0.9 * s, y + r * 0.6, x - r * 0.7 * s, y + r * 0.8);
  },
};
const WEAVES = ['bands', 'dots', 'zigzag', 'diamonds', 'stripes', 'checks', 'waves', 'stars', 'scales', 'triangles', 'slant', 'flowers', 'tartan', 'rings', 'nordic', 'hearts', 'argyle', 'leaves'] as const;
type Weave = (typeof WEAVES)[number];

/** Fills an area with one of the patterns. `step` is the size of one repeat. */
function weave(pen: Pen, kind: Weave, mark: string, second: string, [x0, y0, x1, y1]: readonly [number, number, number, number], wanted: number) {
  const { ctx, pixel } = pen;
  const step = Math.max(wanted, 5 / pixel);
  const [i0, i1, j0, j1] = [Math.floor(x0 / step) - 1, Math.ceil(x1 / step) + 1, Math.floor(y0 / step) - 1, Math.ceil(y1 / step) + 1];
  const grid = (motif: Motif, color: string, size = 0.5, brick = true) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) motif(ctx, (i + (brick && wrap(j, 2) ? 0.5 : 0)) * step, j * step, step * size, i, j);
    ctx.fill();
  };
  const rows = (color: string, width: number, trace: (c: Ctx, y: number, j: number) => void) => pen.stroke(color, width, (c) => {
    for (let j = j0; j <= j1; j++) trace(c, j * step, j);
  });
  const zig = (lift: number, half = 0.5) => (c: Ctx, y: number) => {
    for (let i = i0; i <= i1; i++) {
      const [px, py] = [i * step, y + (wrap(i, 2) ? lift : -lift) * step];
      if (i === i0) c.moveTo(px * half * 2, py);
      else c.lineTo(px * half * 2, py);
    }
  };
  if (kind === 'bands') for (let j = j0; j <= j1; j++) pen.flat(wrap(j, 3) === 2 ? second : mark, x0, j * step, x1 - x0, step * (wrap(j, 3) === 2 ? 0.24 : 0.5));
  else if (kind === 'stripes') for (let i = i0; i <= i1; i++) pen.flat(wrap(i, 3) === 2 ? second : mark, i * step, y0, step * (wrap(i, 3) === 2 ? 0.24 : 0.5), y1 - y0);
  else if (kind === 'zigzag') rows(mark, step * 0.36, zig(0.3));
  else if (kind === 'waves') rows(mark, step * 0.34, (c, y) => {
    c.moveTo(i0 * step, y);
    for (let i = i0; i <= i1; i++) c.quadraticCurveTo((i + 0.5) * step, y + (wrap(i, 2) ? 0.6 : -0.6) * step, (i + 1) * step, y);
  });
  else if (kind === 'scales') rows(mark, step * 0.17, (c, y, j) => {
    for (let i = i0; i <= i1; i++) {
      const x = (i + (wrap(j, 2) ? 0.5 : 0)) * step;
      c.moveTo(x + step * 0.5, y);
      c.arc(x, y, step * 0.5, 0, Math.PI);
    }
  });
  else if (kind === 'slant') pen.stroke(mark, step * 0.4, (c) => {
    const h = y1 - y0;
    for (let i = i0 - Math.ceil(h / step); i <= i1; i++) {
      c.moveTo(i * step, y0);
      c.lineTo(i * step + h, y1);
    }
  });
  else if (kind === 'tartan') {
    for (let i = i0; i <= i1; i++) pen.flat(withAlpha(mark, 0.55), i * step * 1.4, y0, step * 0.6, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(withAlpha(mark, 0.55), x0, j * step * 1.4, x1 - x0, step * 0.6);
    for (let i = i0; i <= i1; i++) pen.flat(second, i * step * 1.4 + step * 0.95, y0, step * 0.12, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(second, x0, j * step * 1.4 + step * 0.95, x1 - x0, step * 0.12);
  } else if (kind === 'rings') {
    grid(MOTIFS.dots, mark, 0.7);
    grid(MOTIFS.dots, second, 0.34);
  } else if (kind === 'nordic') for (let j = j0; j <= j1; j++) {
    const y = j * step;
    const row = wrap(j, 4);
    if (row === 0) pen.flat(mark, x0, y - step * 0.16, x1 - x0, step * 0.32);
    else {
      ctx.fillStyle = row === 2 ? second : mark;
      ctx.beginPath();
      for (let i = i0; i <= i1; i++) (row === 2 ? rhomb : MOTIFS.triangles)(ctx, i * step, y, step * (row === 2 ? 0.46 : 0.4), i, j);
      ctx.fill();
    }
  } else if (kind === 'argyle') {
    ctx.fillStyle = mark;
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (wrap(i + j, 2) === 0) rhomb(ctx, i * step, j * step * 1.25, step * 1.25, i, j);
    ctx.fill();
    pen.stroke(second, step * 0.09, (c) => {
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (wrap(i + j, 2) === 0) rhomb(c, i * step, j * step * 1.25 + step * 1.25, step * 1.25, i, j);
    });
  } else {
    grid(MOTIFS[kind], mark, 0.5, kind !== 'checks');
    if (kind === 'flowers') grid(MOTIFS.dots, second, 0.22);
  }
}

const KINDS = ['emperor', 'gentoo', 'chinstrap', 'rockhopper', 'little'] as const;
type Kind = (typeof KINDS)[number] | 'chick';

interface Stance {
  /** Turn of the whole body over the feet */
  lean?: number;
  nod?: number;
  /** Flippers, the far one first: 0 hangs down, positive goes to the front */
  wings: readonly [number, number];
  feet?: readonly [Dot, Dot];
  mood?: 'happy' | 'open' | 'shut';
}
const STANCES = {
  bow: { lean: 0.5, nod: 0.35, wings: [-0.9, -0.7], mood: 'happy' },
  proud: { lean: -0.12, nod: -0.35, wings: [0.9, -0.8], mood: 'shut' },
  offer: { lean: 0.16, nod: 0.12, wings: [0.5, 1.15], mood: 'happy' },
  sneak: { lean: 0.42, nod: -0.3, wings: [-0.7, -0.9], feet: [[-0.2, 0], [0.1, -0.05]], mood: 'open' },
  walk: { lean: 0.05, wings: [0.45, -0.5], feet: [[-0.13, 0], [0.13, -0.02]], mood: 'open' },
  cheer: { lean: -0.05, nod: -0.2, wings: [2.4, -2.05], feet: [[-0.1, -0.05], [0.1, -0.05]], mood: 'happy' },
  push: { lean: 0.46, nod: -0.25, wings: [1.2, 1.0], feet: [[-0.3, 0], [-0.08, 0]], mood: 'shut' },
  shy: { lean: 0.06, nod: 0.45, wings: [0.3, 1.9], mood: 'shut' },
  wait: { lean: 0, wings: [0.15, -0.15], mood: 'open' },
  touch: { lean: 0.07, nod: -0.12, wings: [-0.5, -0.6], mood: 'happy' },
} satisfies Record<string, Stance>;

const SCENES = ['boulder', 'thief', 'collection', 'button', 'egg', 'bills', 'queue', 'slide', 'nest'] as const;
type Scene = (typeof SCENES)[number];
const ACROSS = 1.42;
/** Sea, ice and beach follow each other */
const PERIOD = 2.42;

// scheme-mode: semantic — ice, beach and sea toned from the palette, foregrounds for the precious stones
export const penguinPebbleGifts: PatternGenerator = {
  name: 'penguin-pebble-gifts',
  displayName: 'Penguin Pebble Gifts',
  description:
    'A penguin proposes with a pebble, and it has to be the right one: one pushes a boulder, one steals from the neighbour who is just bowing, a beauty shows her collection, somebody was given a button and says yes, and a young one offers an egg by mistake.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const penguinSize = getParam(options, paramDefs, 'penguinSize');
    const pebbles = getParam(options, paramDefs, 'pebbles');
    const courtship = getParam(options, paramDefs, 'courtship');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.4, 112);
    const seed = rolls(forkRand(rand), 9);
    const sceneAt = forkPlaces(rand);
    const stoneAt = forkPlaces(rand);
    const seaAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const offX = (seed[0] - 0.5) * ACROSS;
    const offY = -1.12 + (seed[1] - 0.5) * 0.12;
    const white = lerpColor(pale, '#ffffff', 0.5);
    const blue = single ? brights[0] : near(look, 215, 0.5);
    const teal = single ? brights[0] : near(look, 195, 0.5);
    const ice = lerpColor(toned(look, blue, night ? 0.5 : 0.86), white, night ? 0.18 : 0.3);
    const iceShade = lerpColor(ice, blue, 0.24);
    const beach = lerpColor(toned(look, blue, night ? 0.24 : 0.56), ink, night ? 0.1 : 0.06);
    const grit = [0.12, 0.2, 0.28].map((by) => lerpColor(beach, night ? pale : white, by + (night ? 0 : 0.12)));
    const waves = (night ? [0.46, 0.36, 0.27] : [0.62, 0.48, 0.34]).map((level) => toned(look, teal, level));
    const coat = lerpColor(ink, blue, 0.12);
    const coats: Record<Kind, string> = { emperor: coat, gentoo: coat, chinstrap: lerpColor(ink, pale, 0.16), rockhopper: lerpColor(ink, blue, 0.22), little: single ? toned(look, brights[0], 0.4) : toned(look, blue, night ? 0.5 : 0.42), chick: lerpColor(ink, pale, 0.58) };
    const gold = single ? toned(look, brights[0], 0.86) : near(look, 44, 0.74);
    const orange = single ? toned(look, brights[0], 0.72) : near(look, 16, 0.6);
    const rose = single ? toned(look, brights[0], 0.8) : near(look, 355, 0.64);
    const gems = [...brights.map((color) => toned(look, color, 0.62)), ...brights.map((color) => toned(look, color, 0.84)), white];
    const sceneShift = Math.floor(seed[2] * SCENES.length);
    const order = pick([1, 2, 4, 5, 7], seed[3]);
    // The same scene comes back four places further in the next row
    const stride = order * (seed[4] < 0.5 ? 4 : 5);

    /** A smooth stone with one of the patterns, lying on y */
    const gem = (p: Pen, x: number, y: number, r: number, k: number, middle = false) => {
      const color = gems[wrap(k * 3 + 1, gems.length)];
      const mark = distinct(color, [gems[wrap(k + 2, gems.length)], white, ink], 110);
      const cy = middle ? y : y - r * 0.78;
      p.ball(color, x, cy, r, r * 0.8, 0.1 * ((k % 3) - 1));
      if (r * p.pixel > 4 && wrap(k * 7, 10) / 10 < pebbles + 0.1) p.clip((c) => c.ellipse(x, cy, r, r * 0.8, 0.1 * ((k % 3) - 1), 0, TAU), () => {
        weave(p, WEAVES[wrap(k * 5 + 2, WEAVES.length)], mark, distinct(mark, [white, ink, gold], 90), [x - r, y - r * 1.7, x + r, y + r], r * (r > 0.12 ? 0.42 : 0.72));
        p.disc(withAlpha(white, 0.5), x - r * 0.35, cy - r * 0.42, r * 0.2, r * 0.1, -0.4);
      });
    };
    const heart = (x: number, y: number, s: number, color = rose) => pen.form(color, (c) => {
      c.moveTo(x, y + s);
      c.bezierCurveTo(x - s * 1.7, y - s * 0.1, x - s * 0.8, y - s * 1.2, x, y - s * 0.35);
      c.bezierCurveTo(x + s * 0.8, y - s * 1.2, x + s * 1.7, y - s * 0.1, x, y + s);
    });

    /** One unit tall, on its feet at y = 0, looking to the right. `beak` draws what it carries. */
    const penguin = (x: number, y: number, size: number, kind: Kind, stance: Stance, mirror = false, beak?: (p: Pen) => void, lying = false) => pen.at(x, y, size * penguinSize, (p) => {
      const fur = coats[kind];
      const { lean = 0, nod = 0, wings, feet = [[-0.07, 0], [0.09, 0]], mood = 'open' } = stance;
      const young = kind === 'chick';
      if (!lying) {
        p.disc(withAlpha(ink, 0.2), 0, 0.02, 0.27, 0.05);
        for (const [fx, fy] of feet) p.blob(orange, [[fx - 0.07, fy], [fx, fy - 0.05], [fx + 0.13, fy - 0.01], [fx + 0.12, fy + 0.03], [fx - 0.05, fy + 0.03]]);
      }
      const wing = (body: Pen, angle: number, near2: boolean) => body.at(near2 ? 0.0 : 0.13, -0.56, 1, (w) => {
        w.blob(near2 ? lerpColor(fur, pale, 0.1) : deep(look, fur, 0.2), [[-0.05, -0.03], [0.05, -0.03], [0.075, 0.16], [0.03, 0.36], [-0.03, 0.34], [-0.065, 0.16]]);
      }, -angle);
      p.at(0, -0.03, 1, (body) => {
        wing(body, wings[0], false);
        body.poly(fur, [[-0.17, -0.16], [-0.3, 0.0], [-0.08, -0.03]]);
        const shape: Dot[] = young ? [[-0.2, -0.05], [-0.27, -0.3], [-0.17, -0.58], [0, -0.68], [0.17, -0.58], [0.27, -0.3], [0.2, -0.05], [0, 0]] : [[-0.17, -0.06], [-0.24, -0.3], [-0.17, -0.58], [-0.02, -0.72], [0.13, -0.6], [0.23, -0.32], [0.17, -0.05], [0, 0]];
        body.blob(fur, shape);
        body.clip((c) => traceSmooth(c, shape), () => {
          body.blob(young ? lerpColor(fur, pale, 0.45) : white, [[-0.05, 0.02], [-0.09, -0.28], [-0.01, -0.55], [0.12, -0.66], [0.3, -0.5], [0.32, -0.1], [0.18, 0.06]], 0);
          if (kind === 'emperor') body.blob(gold, [[0.0, -0.66], [0.02, -0.52], [0.16, -0.46], [0.26, -0.56], [0.16, -0.72]], 0);
        });
        body.at(0.03, -0.77, young ? 0.18 : kind === 'little' ? 0.17 : 0.155, (h) => {
          // Beaks first, so that the head covers their roots
          const bill = kind === 'gentoo' || kind === 'rockhopper' ? orange : kind === 'emperor' ? distinct(fur, [orange, pale], 60) : distinct(fur, [lerpColor(ink, pale, 0.5), pale], 60);
          h.poly(bill, [[0.7, -0.24], [1.72, 0.12], [1.68, 0.24], [0.7, 0.34]]);
          h.line(deep(look, bill, 0.6), 0.06, [0.9, 0.08], [1.5, 0.16]);
          if (kind === 'rockhopper') for (const [a, b] of [[-1.5, -1.25], [-1.75, -0.8], [-1.6, -0.35]]) h.limb(gold, [[0.5, -0.5], [-0.4, -0.86], [a, b]], [0.09, 0.15, 0.03]);
          h.ball(fur, 0, 0, 1, 0.98);
          h.clip((c) => c.arc(0, 0, 0.98, 0, TAU), () => {
            if (kind === 'chinstrap') {
              h.blob(white, [[0.0, -0.5], [0.7, -0.56], [1.3, 0], [1, 0.9], [0.2, 1.1], [-0.5, 0.8], [-0.24, 0]], 0);
              h.curve(ink, 0.13, [[-0.64, 0.2], [-0.1, 0.66], [0.62, 0.62]]);
            } else if (kind === 'gentoo') h.blob(white, [[-0.3, -0.9], [0.36, -0.86], [0.66, -0.3], [0.3, -0.1], [0.0, -0.44]], 0);
            else if (kind === 'emperor') h.blob(gold, [[-0.7, -0.06], [-0.3, 0.02], [-0.1, 0.6], [-0.5, 1.1], [-0.9, 0.7]], 0);
            else if (kind === 'little') h.blob(white, [[0.1, 0.3], [0.7, 0.2], [1.1, 0.5], [0.3, 1.2], [-0.5, 0.9]], 0);
            else if (young) h.blob(white, [[-0.1, -0.4], [0.5, -0.66], [1.1, -0.2], [0.9, 0.7], [0.1, 0.8], [-0.24, 0.2]], 0);
          });
          const eye = kind === 'chinstrap' || young ? ink : pale;
          const [ex, ey] = kind === 'gentoo' ? [0.5, 0.1] : [0.42, -0.16];
          if (mood === 'open') h.disc(eye, ex, ey, 0.13, 0.15);
          else h.arc(eye, 0.12, ex, ey + (mood === 'happy' ? 0.08 : -0.06), 0.18, mood === 'happy' ? Math.PI + 0.1 : 0.1, mood === 'happy' ? TAU - 0.1 : Math.PI - 0.1);
          h.disc(rose, 0.16, 0.42, 0.2, 0.13);
        }, nod - lean * 0.35, false, 0.12);
        if (beak) {
          const a = nod - lean * 0.35;
          const s = young ? 0.18 : 0.155;
          body.at(0.03 + Math.cos(a) * s * 1.6, -0.77 + Math.sin(a) * s * 1.6 + 0.03, 1, beak, -lean);
        }
        wing(body, wings[1], true);
      }, lean);
    }, 0, mirror, 0.026);

    // ── Ground: the sea, a shelf of ice and the beach, again and again
    const first = Math.floor((-halfY - offY) / PERIOD) - 1;
    const last = Math.ceil((halfY - offY) / PERIOD);
    const step = 0.16;
    const left = Math.floor((-halfX - 0.4) / step) * step;
    const edge = (y: number, k: number, high = 0.035) => (x: number) => y + Math.sin(x * 1.9 + k + seed[5] * TAU) * high + Math.sin(x * 4.3 + k * 2) * high * 0.4;
    const land = (color: string, crest: (x: number) => number, down: number) => pen.form(color, (c) => {
      for (let x = left; x < halfX + 0.5; x += step) c.lineTo(x, crest(x));
      c.lineTo(halfX + 0.5, down);
      c.lineTo(left, down);
      c.closePath();
    });
    const shown = (y0: number, y1: number) => y1 > -halfY && y0 < halfY;
    const spreadOf = (cell: number) => [Math.floor((-halfX - offX) / cell) - 1, Math.ceil((halfX - offX) / cell) + 1] as const;

    for (let k = first; k <= last; k++) {
      const top = offY + k * PERIOD;
      if (shown(top - 0.1, top + 0.5)) {
        // The sea: rows of scallops
        pen.flat(waves[2], -halfX - 1, top - 0.1, halfX * 2 + 2, 0.7);
        const surf = edge(top - 0.07, k + 5, 0.012);
        const [i0, i1] = spreadOf(0.26);
        for (let j = -1; j < 4; j++) {
          const y = top + 0.05 + j * 0.115;
          for (let i = i0; i <= i1; i++) {
            const x = offX + (i + wrap(j, 2) * 0.5) * 0.26;
            pen.ball(waves[wrap(i + j, 2)], x, y + 0.08, 0.135, 0.13);
            pen.arc(white, 0.02, x, y + 0.08, 0.1, Math.PI + 0.3, TAU - 0.3);
          }
        }
        pen.stroke(white, 0.05, (c) => {
          for (let x = left; x < halfX + 0.5; x += step) c.lineTo(x, surf(x));
        });
      }
      const iceTop = top + 0.44;
      const beachTop = top + 1.36;
      if (shown(iceTop - 0.4, beachTop + 0.2)) {
        // Blocks at the edge of the ice
        const [i0, i1] = spreadOf(0.62);
        for (let i = i0; i <= i1; i++) {
          const own = rolls(seaAt(k, i), 5);
          if (own[0] > 0.6) continue;
          const [x, h, w] = [offX + (i + own[1] * 0.4) * 0.62, 0.14 + own[2] * 0.2, 0.17 + own[3] * 0.1];
          const y = iceTop + 0.06;
          pen.poly(lerpColor(ice, white, 0.4), [[x - w, y], [x - w * 0.7, y - h * 0.8], [x - w * 0.1, y - h], [x + w * 0.6, y - h * 0.62], [x + w, y]]);
          pen.facet(iceShade, [x - w * 0.1, y - h], [x + w * 0.6, y - h * 0.62], [x + w, y], [x + w * 0.1, y]);
        }
        land(ice, edge(iceTop, k), beachTop + 0.2);
        const [a0, a1] = spreadOf(0.7);
        for (let i = a0; i <= a1; i++) for (let j = 0; j < 3; j++) {
          const own = rolls(seaAt(k, i, 1 + j), 4);
          const [x, y, s] = [offX + (i + own[0]) * 0.7, iceTop + 0.14 + j * 0.27 + own[1] * 0.1, 0.12 + own[2] * 0.14];
          pen.poly(own[3] < 0.5 ? lerpColor(ice, white, 0.55) : iceShade, [[x - s, y], [x - s * 0.2, y - s * 0.34], [x + s, y - s * 0.1], [x + s * 0.3, y + s * 0.24]], 0);
        }
      }
      if (shown(beachTop - 0.1, top + PERIOD)) {
        land(beach, edge(beachTop, k + 2), top + PERIOD);
        const crest = edge(beachTop, k + 2);
        const [i0, i1] = spreadOf(0.15);
        for (let j = 0; j < 9; j++) {
          const y = beachTop + 0.08 + j * 0.118;
          if (!shown(y - 0.1, y + 0.1) || y > top + PERIOD) continue;
          for (let i = i0; i <= i1; i++) {
            const own = rolls(stoneAt(k, i, j), 5);
            const x = offX + (i + (j % 2) * 0.5 + (own[0] - 0.5) * 0.2) * 0.15;
            const r = 0.056 + own[1] * 0.018;
            const py = Math.max(y, crest(x) + 0.05);
            if (own[2] < pebbles * 0.1) gem(pen, x, py, r, Math.floor(own[3] * 40), true);
            else pen.ball(grit[Math.floor(own[3] * 3)], x, py, r, r * 0.78, (own[4] - 0.5) * 0.5, 0.008);
          }
        }
      }
    }

    // ── Penguins
    const S = 0.5;
    const other = (kind: Kind, by: number): Kind => KINDS[wrap(KINDS.indexOf(kind as (typeof KINDS)[number]) + by, KINDS.length)];
    const scene = (what: Scene, x: number, y: number, own: number[], k: number) => {
      const hers = KINDS[wrap(k, KINDS.length)];
      const mine = S * (hers === 'little' ? 0.86 : hers === 'emperor' ? 1.12 : 1);
      const stone = (n: number, r = 0.055) => (p: Pen) => gem(p, 0.03, 0.02, r / S, Math.floor(own[1] * 30) + n, true);
      const lively = own[2] < courtship;
      const swap = own[3] < 0.5;
      const at = (dx: number) => x + (swap ? -dx : dx);
      const put = (dx: number, dy: number, size: number, kind: Kind, stance: Stance, turned = false, beak?: (p: Pen) => void, lying = false) => penguin(at(dx), y + dy, size, kind, stance, turned !== swap, beak, lying);
      const n = Math.floor(own[4] * 30);
      if (what === 'boulder') {
        put(0.44, -0.02, mine, hers, lively ? STANCES.cheer : STANCES.shy, true);
        gem(pen, at(0.08), y + 0.05, 0.25, n);
        put(-0.31, 0.03, mine, hers, STANCES.push);
        put(-0.62, -0.12, S * 0.86, other(hers, 2), STANCES.wait);
      } else if (what === 'thief') {
        put(0.5, -0.05, mine, hers, STANCES.proud, true);
        put(0.12, 0.02, mine, hers, STANCES.bow, false, stone(n));
        for (const [i, [dx, dy]] of ([[-0.25, 0.08], [-0.13, 0.1], [-0.19, 0.02]] as const).entries()) gem(pen, at(dx), y + dy, 0.064, n + i);
        put(-0.52, 0.03, S * 0.96, other(hers, 1), STANCES.sneak, false, stone(n + 5));
      } else if (what === 'collection') {
        put(0, -0.14, mine * 1.02, hers, STANCES.proud, own[5] < 0.5);
        put(-0.54, 0.0, S * 0.95, other(hers, 1), STANCES.offer, false, stone(n + 8));
        put(0.55, 0.0, S * 0.95, other(hers, 3), lively ? STANCES.offer : STANCES.shy, true, lively ? stone(n + 11) : undefined);
        for (let i = 0; i < 5; i++) gem(pen, x + (i - 2) * 0.135, y + 0.07 + (i % 2) * 0.015, 0.062, n + i);
      } else if (what === 'button') {
        put(-0.24, 0, mine, hers, STANCES.offer, false, (p) => {
          p.ball(rose, 0.05, 0.02, 0.13);
          p.stroke(white, 0.02, (c) => c.arc(0.05, 0.02, 0.095, 0, TAU));
          for (const [dx, dy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) p.disc(ink, 0.05 + dx * 0.035, 0.02 + dy * 0.035, 0.019);
        });
        put(0.27, 0, mine, hers, STANCES.cheer, true);
        if (lively) for (const [dx, dy, s] of [[0.04, -0.52, 0.05], [0.13, -0.62, 0.034], [-0.05, -0.62, 0.028]]) heart(at(dx), y + dy, s);
        put(-0.62, -0.1, S * 0.84, other(hers, 2), STANCES.wait, false, stone(n + 3));
      } else if (what === 'egg') {
        put(-0.25, 0.05, S * 0.66, 'chick', STANCES.offer, false, (p) => p.ball(white, 0.07, 0.02, 0.15, 0.11, -0.2));
        put(0.2, 0, mine, hers, lively ? STANCES.cheer : STANCES.shy, true);
        put(-0.56, -0.05, mine, hers, STANCES.walk);
        if (own[5] < 0.7) put(0.58, 0.06, S * 0.6, 'chick', STANCES.wait, true);
      } else if (what === 'bills') {
        for (let i = 0; i < 7; i++) gem(pen, x + (i - 3) * 0.13, y - 0.0 - Math.abs(3 - i) * 0.012, 0.062, n + i);
        put(-0.19, 0.02, mine, hers, STANCES.touch);
        put(0.19, 0.02, mine, hers, STANCES.touch, true);
        heart(x, y - 0.6, 0.07);
        if (lively) put(0.64, -0.08, S * 0.84, other(hers, 1), STANCES.cheer, true);
      } else if (what === 'queue') {
        // She sits on a throne of stones and is hard to please
        for (const [i, [dx, dy]] of ([[0.32, 0.05], [0.45, 0.07], [0.58, 0.05], [0.39, -0.04], [0.52, -0.04]] as const).entries()) gem(pen, at(dx), y + dy, 0.072, n + i);
        put(0.45, -0.12, mine * 0.94, hers, STANCES.proud, true);
        put(0.04, 0.03, S * 0.94, other(hers, 1), STANCES.bow, false, stone(n + 7));
        put(-0.33, 0.0, S * 0.94, other(hers, 2), STANCES.offer, false, stone(n + 9));
        put(-0.62, -0.02, S * 0.86, other(hers, 4), STANCES.walk, false, stone(n + 12));
      } else if (what === 'slide') {
        // On the belly and too fast
        for (const dy of [-0.05, 0.02, 0.09]) pen.line(iceShade, 0.02, [at(-0.66), y + dy], [at(-0.4 - dy), y + dy]);
        const [sx, turn] = [at(-0.33), Math.PI / 2 - 0.14];
        ctx.save();
        ctx.translate(sx, y + 0.0);
        ctx.scale(swap ? -1 : 1, 1);
        ctx.rotate(turn);
        ctx.translate(-0.06, 0);
        penguin(0, 0, mine, hers, { nod: -1.15, wings: [-0.5, -0.9], mood: 'happy' }, false, undefined, true);
        ctx.restore();
        gem(pen, at(0.24), y + 0.07, 0.075, n);
        put(0.47, 0.0, S * 0.94, other(hers, 1), lively ? STANCES.cheer : STANCES.wait, true);
      } else {
        // One on the nest, one with yet another stone
        put(0.22, 0.02, mine, hers, { ...STANCES.shy, wings: [0.2, -0.2] }, true);
        for (let i = 0; i < 6; i++) gem(pen, at(0.22 + (i - 2.5) * 0.108), y + 0.075 + (i % 2 ? 0.01 : 0) - Math.abs(i - 2.5) * 0.008, 0.066, n + i);
        for (let i = 0; i < 4; i++) gem(pen, at(0.22 + (i - 1.5) * 0.112), y - 0.0, 0.058, n + 7 + i);
        put(-0.27, 0.02, mine, hers, STANCES.offer, false, stone(n + 12));
        if (lively) put(-0.62, -0.08, S * 0.84, other(hers, 3), STANCES.walk, false, stone(n + 14));
      }
    };
    const [c0, c1] = spreadOf(ACROSS);
    for (let k = first; k <= last; k++) {
      const top = offY + k * PERIOD;
      // Swimmers with a stone jump out of the sea
      if (shown(top - 0.4, top + 0.5)) for (let col = c0 * 2; col <= c1 * 2; col++) {
        const own = rolls(sceneAt(k, col, 2), 4);
        const x = offX + (col + own[1] * 0.4) * ACROSS * 0.5;
        if (own[0] > 0.3 + courtship * 0.3 || Math.abs(x) - 0.4 > halfX) continue;
        const y = top + 0.3;
        ctx.save();
        ctx.beginPath();
        ctx.rect(x - 0.6, y - 1, 1.2, 1.06);
        ctx.clip();
        penguin(x, y + 0.17, S * 0.8, KINDS[wrap(col, KINDS.length)], { lean: 0.3, nod: -0.1, wings: [-0.8, -0.9], mood: 'happy' }, own[2] < 0.5, (p) => gem(p, 0.03, 0.02, 0.1, Math.floor(own[3] * 30), true));
        ctx.restore();
        // Foam where it leaves the water
        for (const [dx, dy, fr] of [[-0.19, 0.06, 0.045], [0.21, 0.06, 0.045], [-0.1, 0.085, 0.055], [0.12, 0.085, 0.055], [0.01, 0.095, 0.06]]) pen.ball(white, x + dx, y + dy, fr, fr * 0.7, 0, 0.008);
      }
      for (const [r, y] of [top + 1.16, top + 2.14].entries()) if (shown(y - 0.8, y + 0.25)) for (let col = c0; col <= c1; col++) {
        const x = offX + (col + (r ? 0.5 : 0)) * ACROSS;
        if (Math.abs(x) - 0.95 > halfX) continue;
        const own = rolls(sceneAt(k, col, r), 6);
        const row = k * 2 + r;
        let what: Scene = SCENES[wrap(col * order + row * stride + sceneShift, SCENES.length)];
        if (what === 'slide' && r === 1) what = 'nest';
        scene(what, x, y, own, col + row * 2);
      }
    }
    ctx.restore();
  },
};
