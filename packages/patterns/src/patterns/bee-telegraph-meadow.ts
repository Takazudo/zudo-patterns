import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'flowerSize', label: 'Flower Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wireRoutes', label: 'Wire Routes', min: 1, max: 4, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'bees', label: 'Bees', min: 0.35, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Paint = string | CanvasGradient;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

/** The item at any place of an endless row, also before its start */
const ring = <T,>(list: readonly T[], index: number): T => list[wrapIndex(index, list.length)];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];

/** Counts through the repeats of a row that can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.floor((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.ceil((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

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
    skins: warm ? ['#f2c6a4', '#8f5c40', '#d9a07a', '#6f4532', '#c98c61', '#f0b994', '#a86f4c'] : tones([0.98, 0.7, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#a85f30', '#d9a24e', '#26211f'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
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
    readonly rim = 0.012,
  ) {}
  /** The same drawing plane moved, turned and scaled. Small things get a slightly thinner rim. */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim / size ** 0.75) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim * 2, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.74) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: Paint, ...points: Dot[]) {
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
    if (rim > 0) paint(deep(look, color, 0.74), Math.max(rim, 0.6 / pixel));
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

interface Station {
  look: Look;
  petal: string;
  /** Second tone of the petals */
  shade: string;
  heart: string;
  leaf: string;
  white: string;
  dark: string;
  gold: string;
  red: string;
  wood: string;
}

// ── Flowers: the head is about one unit in radius, its heart at (0, 0) ─────────

/** Petals all round, one shape turned about the heart */
function petals(pen: Pen, color: string, count: number, trace: (c: Ctx) => void, turn = 0) {
  for (let i = 0; i < count; i++) pen.at(0, 0, 1, (p) => p.form(color, trace), (i / count) * TAU + turn, false, pen.rim);
}
const oval = (from: number, to: number, half: number) => (c: Ctx) => c.ellipse(0, -(from + to) / 2, half, (to - from) / 2, 0, 0, TAU);
const pointed = (to: number, half: number) => (c: Ctx) => {
  c.moveTo(0, 0);
  c.bezierCurveTo(-half * 1.5, -to * 0.45, -half * 0.7, -to * 0.8, 0, -to);
  c.bezierCurveTo(half * 0.7, -to * 0.8, half * 1.5, -to * 0.45, 0, 0);
};
const notched = (to: number, half: number) => (c: Ctx) => {
  c.moveTo(-0.08, 0);
  c.bezierCurveTo(-half * 0.7, -to * 0.4, -half * 1.2, -to * 0.9, -half * 0.66, -to);
  c.lineTo(-half * 0.3, -to * 0.9);
  c.lineTo(0, -to * 1.02);
  c.lineTo(half * 0.3, -to * 0.9);
  c.lineTo(half * 0.66, -to);
  c.bezierCurveTo(half * 1.2, -to * 0.9, half * 0.7, -to * 0.4, 0.08, 0);
  c.closePath();
};

/** A round dial with holes for a bee's leg, or a pointer */
function dial(pen: Pen, { white, dark, red, heart }: Station, size: number, reading: number, x = 0, y = 0) {
  pen.at(x, y, size, (p) => {
    p.ball(heart, 0, 0, 1);
    p.ball(white, 0, 0, 0.76);
    if (reading < 0.5) {
      for (let i = 0; i < 8; i++) p.disc(dark, ...polar(0.52, i * 0.66 + reading * 6), 0.12);
      p.disc(red, 0, 0, 0.2);
    } else {
      for (let i = 0; i < 7; i++) p.line(dark, 0.09, polar(0.56, Math.PI + (i / 6) * Math.PI), polar(0.68, Math.PI + (i / 6) * Math.PI));
      p.line(red, 0.13, [0, 0.16], polar(0.56, Math.PI * (1.1 + (reading - 0.5) * 1.6)));
      p.disc(dark, 0, 0.16, 0.14);
    }
  }, 0, false, 0.05);
}

const FLOWERS: readonly ((pen: Pen, station: Station, reading: number) => void)[] = [
  // A daisy. It only sends jokes
  (pen, station) => {
    petals(pen, station.white, 13, oval(0.25, 0.98, 0.17));
    pen.ball(station.gold, 0, 0, 0.42);
    for (const s of [-1, 1]) pen.arc(station.dark, 0.05, s * 0.15, -0.05, 0.08, 1.1 * Math.PI, 1.9 * Math.PI);
    pen.form(station.dark, (c) => {
      c.moveTo(-0.2, 0.08);
      c.quadraticCurveTo(0, 0.12, 0.2, 0.08);
      c.quadraticCurveTo(0, 0.42, -0.2, 0.08);
    }, 0);
  },
  // A tulip. It is engaged
  (pen, station) => {
    const { petal, shade, red, white, dark } = station;
    pen.blob(shade, [[-0.5, -0.9], [-0.1, -0.5], [0.1, -0.5], [0.5, -0.9], [0.6, 0], [0, 0.7], [-0.6, 0]]);
    pen.form(petal, (c) => {
      c.moveTo(0, 0.74);
      c.bezierCurveTo(-0.9, 0.7, -0.84, -0.2, -0.72, -0.86);
      c.quadraticCurveTo(-0.3, -0.5, -0.12, 0.1);
      c.quadraticCurveTo(-0.04, -0.6, 0, -0.94);
      c.quadraticCurveTo(0.04, -0.6, 0.12, 0.1);
      c.quadraticCurveTo(0.3, -0.5, 0.72, -0.86);
      c.bezierCurveTo(0.84, -0.2, 0.9, 0.7, 0, 0.74);
    });
    // The receiver lies next to it
    pen.ball(white, 0, 0.26, 0.29);
    pen.line(red, 0.1, [-0.16, 0.26], [0.16, 0.26]);
    pen.curve(dark, 0.045, [[0.5, 0.36], [0.82, 0.42], [0.66, 0.6], [0.96, 0.62], [0.78, 0.8], [1.06, 0.84], [1.06, 0.98]]);
    pen.at(1.02, 1.16, 1, (r) => {
      r.limb(red, [[-0.3, 0.1], [-0.16, -0.08], [0.16, -0.08], [0.3, 0.1]], [0.07, 0.075, 0.075, 0.07]);
      for (const s of [-1, 1]) r.box(red, s * 0.31 - 0.13, 0.08, 0.26, 0.13, 0.05);
    }, 0.4);
  },
  // A sunflower
  (pen, station, reading) => {
    petals(pen, station.shade, 15, pointed(1.06, 0.2), 0.2);
    petals(pen, station.petal, 15, pointed(0.92, 0.19));
    dial(pen, station, 0.47, reading);
  },
  // A poppy
  (pen, station, reading) => {
    for (const [i, r] of [[0, 0.62], [2, 0.62], [1, 0.58], [3, 0.58]]) pen.ball(i % 2 ? station.petal : station.shade, ...polar(0.44, i * (Math.PI / 2) + 0.5), r, r * 0.92, i * (Math.PI / 2) + 0.5);
    petals(pen, station.dark, 10, oval(0.2, 0.52, 0.045));
    dial(pen, station, 0.33, reading);
  },
  // A cornflower
  (pen, station, reading) => {
    petals(pen, station.petal, 9, notched(1, 0.32));
    petals(pen, station.shade, 9, notched(0.66, 0.2), 0.35);
    dial(pen, station, 0.3, reading);
  },
  // Three bells
  (pen, station, reading) => {
    const { petal, shade, leaf, gold } = station;
    pen.stroke(leaf, 0.09, (c) => {
      c.moveTo(0, 1);
      c.bezierCurveTo(0.1, 0, -0.1, -0.7, -0.62, -0.66);
      c.moveTo(0.02, 0.4);
      c.quadraticCurveTo(0.2, -0.6, 0.6, -0.56);
    });
    for (const [x, y, s, turn] of [[-0.62, -0.64, 0.74, 0.1], [0.62, -0.54, 0.7, -0.1], [0.02, -0.06, 0.94, 0]]) pen.at(x, y, s, (b) => {
      b.ball(gold, 0, 0.78, 0.09, 0.13);
      b.form(x ? petal : shade, (c) => {
        c.moveTo(-0.16, 0);
        c.bezierCurveTo(-0.44, 0.1, -0.3, 0.5, -0.52, 0.72);
        c.lineTo(-0.26, 0.64);
        c.lineTo(0, 0.76);
        c.lineTo(0.26, 0.64);
        c.lineTo(0.52, 0.72);
        c.bezierCurveTo(0.3, 0.5, 0.44, 0.1, 0.16, 0);
        c.quadraticCurveTo(0, -0.1, -0.16, 0);
      });
      if (!x) dial(b, station, 0.2, reading, 0, 0.36);
    }, turn);
  },
  // Clover, for the lucky
  (pen, station, reading) => {
    for (let ring = 2; ring >= 0; ring--) {
      const count = 5 + ring * 5;
      for (let i = 0; i < count; i++) pen.at(0, 0, 1, (p) => p.form((i + ring) % 2 ? station.petal : station.shade, oval(ring * 0.24 + 0.05, ring * 0.24 + 0.46, 0.13)), (i / count) * TAU + ring * 0.3, false, pen.rim);
    }
    dial(pen, station, 0.29, reading);
  },
  // A pansy with a face of her own
  (pen, station) => {
    const { petal, shade, dark, gold } = station;
    for (const s of [-1, 1]) pen.ball(shade, s * 0.36, -0.48, 0.5, 0.48);
    for (const s of [-1, 1]) pen.ball(petal, s * 0.52, 0.06, 0.46, 0.42);
    pen.blob(petal, [[-0.4, 0.1], [0, 0], [0.4, 0.1], [0.56, 0.56], [0.2, 0.86], [0, 0.78], [-0.2, 0.86], [-0.56, 0.56]]);
    for (const [x, y, turn] of [[-0.36, 0.06, -0.2], [0.36, 0.06, 0.2], [0, 0.5, Math.PI / 2]]) for (const d of [-0.3, 0, 0.3]) pen.disc(shade, x + (x ? 0 : d * 0.4), y + (x ? d * 0.4 : 0), 0.2, 0.035, turn + (x > 0 ? d : -d));
    pen.ball(gold, 0, 0.04, 0.33);
    for (const s of [-1, 1]) {
      pen.disc(dark, s * 0.12, 0, 0.04, 0.055);
      pen.arc(dark, 0.03, s * 0.13, -0.08, 0.07, 1.2 * Math.PI, 1.8 * Math.PI);
    }
    pen.arc(dark, 0.04, 0, 0.08, 0.11, 0.15 * Math.PI, 0.85 * Math.PI);
  },
  // Broad petals with stripes
  (pen, station, reading) => {
    petals(pen, station.petal, 7, notched(1.02, 0.44));
    for (let i = 0; i < 7; i++) for (const d of [-0.09, 0.09]) pen.line(station.shade, 0.05, polar(0.42, (i / 7) * TAU - Math.PI / 2 + d), polar(0.76, (i / 7) * TAU - Math.PI / 2 + d));
    dial(pen, station, 0.32, reading);
  },
];

// ── Bees: one unit long, looking to the right ─────────

type Job = 'fly' | 'post' | 'headset' | 'nap' | 'queen';
function drawBee(pen: Pen, { look, white, dark, gold, red }: Station, job: Job, beat: number) {
  const wing = lerpColor(white, near(look, 205, 0.7), look.single ? 0 : 0.3);
  const down = job === 'nap' ? 0.9 : 0;
  for (const [x, turn, r] of [[-0.14, -0.6, 0.4], [0.06, -0.12, 0.46]]) pen.at(x, -0.24, 1, (w) => w.ball(wing, 0, -r * 0.8, r * 0.46, r), turn - beat * 0.35 - down, false, pen.rim);
  for (const x of [-0.12, 0.04, 0.2]) pen.line(dark, 0.045, [x, 0.2], [x + 0.05, 0.42]);
  pen.poly(dark, [[-0.44, -0.08], [-0.66, 0.02], [-0.44, 0.1]]);
  const body = (c: Ctx) => c.ellipse(-0.08, 0, 0.44, 0.33, 0, 0, TAU);
  pen.form(gold, body);
  pen.clip(body, () => {
    for (const x of [-0.36, -0.1]) pen.flat(dark, x, -0.4, 0.13, 0.8);
  });
  for (const s of [0, 1]) {
    pen.stroke(dark, 0.045, (c) => {
      c.moveTo(0.36 + s * 0.12, -0.24);
      c.quadraticCurveTo(0.4 + s * 0.16, -0.5, 0.52 + s * 0.16, -0.5);
    });
    pen.disc(dark, 0.53 + s * 0.16, -0.5, 0.055);
  }
  pen.ball(gold, 0.38, -0.05, 0.27);
  for (const x of [0.36, 0.54]) {
    if (job === 'nap') pen.arc(dark, 0.04, x, -0.08, 0.05, 0.1, Math.PI - 0.1);
    else pen.disc(dark, x, -0.07, 0.04, 0.06);
  }
  pen.disc(lerpColor(gold, red, 0.5), 0.29, 0.04, 0.06, 0.045);
  pen.arc(dark, 0.035, 0.46, 0, 0.08, 0.15 * Math.PI, 0.85 * Math.PI);
  if (job === 'headset') {
    pen.arc(red, 0.07, 0.38, -0.06, 0.29, 1.08 * Math.PI, 1.8 * Math.PI);
    pen.ball(red, 0.18, 0.0, 0.09, 0.12);
    pen.curve(red, 0.04, [[0.2, 0.1], [0.36, 0.22], [0.5, 0.18]]);
  } else if (job === 'queen') {
    pen.poly(red, [[0.2, -0.26], [0.14, -0.62], [0.3, -0.44], [0.4, -0.7], [0.5, -0.44], [0.66, -0.6], [0.58, -0.24]]);
    pen.disc(white, 0.4, -0.38, 0.055);
  } else if (job === 'post') {
    pen.poly(red, [[0.16, -0.24], [0.2, -0.38], [0.52, -0.38], [0.58, -0.24]]);
    pen.line(dark, 0.06, [0.4, -0.23], [0.72, -0.21]);
  }
}

function drawLetter(pen: Pen, { white, dark, red }: Station, seal: 'none' | 'smile' | 'crown' = 'none') {
  pen.box(white, -0.5, -0.34, 1, 0.68, 0.05);
  pen.line(dark, 0.05, [-0.46, -0.3], [0, 0.06], [0.46, -0.3]);
  if (seal === 'none') pen.disc(red, 0, 0.06, 0.1);
  else if (seal === 'crown') pen.poly(red, [[-0.16, 0.2], [-0.2, -0.08], [-0.08, 0.04], [0, -0.12], [0.08, 0.04], [0.2, -0.08], [0.16, 0.2]], 0.02);
  else {
    pen.ball(red, 0, 0.06, 0.18, 0.18, 0, 0.02);
    pen.arc(white, 0.045, 0, 0.05, 0.09, 0.1 * Math.PI, 0.9 * Math.PI);
  }
}

/** Sits up and reads what was not for him */
function drawBeetle(pen: Pen, station: Station, coat: string) {
  const { look, dark, white } = station;
  const tear = look.single ? white : lerpColor(near(look, 205, 0.7), white, 0.3);
  for (const [x, y] of [[-0.2, 0.36], [0.22, 0.36]]) pen.limb(dark, [[x, 0.1], [x * 1.4, y]], [0.05, 0.04]);
  pen.ball(coat, 0, -0.06, 0.42, 0.46);
  pen.line(dark, 0.04, [0, -0.3], [0, 0.38]);
  for (const [x, y] of [[-0.22, -0.1], [0.22, -0.14], [-0.16, 0.2], [0.18, 0.18]]) pen.disc(lerpColor(coat, look.pale, 0.6), x, y, 0.07);
  for (const s of [-1, 1]) {
    pen.stroke(dark, 0.045, (c) => {
      c.moveTo(s * 0.12, -0.72);
      c.quadraticCurveTo(s * 0.16, -1.02, s * 0.34, -1);
    });
    pen.disc(dark, s * 0.35, -1, 0.05);
  }
  const face = lerpColor(coat, look.pale, 0.72);
  pen.ball(face, 0, -0.58, 0.29, 0.26);
  const line = distinct(face, [dark, white], 90);
  for (const s of [-1, 1]) {
    pen.arc(line, 0.04, s * 0.12, -0.62, 0.06, 0.05 * Math.PI, 0.95 * Math.PI);
    pen.ball(tear, s * 0.17, -0.44, 0.05, 0.08);
    pen.ball(tear, s * 0.34, -0.24, 0.05, 0.08);
  }
  pen.arc(line, 0.04, 0, -0.36, 0.07, 1.15 * Math.PI, 1.85 * Math.PI);
  pen.at(0.02, 0.02, 0.56, (l) => drawLetter(l, station, 'crown'), 0.08);
  for (const s of [-1, 1]) pen.limb(dark, [[s * 0.38, -0.16], [s * 0.46, 0.06], [s * 0.26, 0.06]], [0.045, 0.04, 0.05]);
}

const WIDE = 1.3;
const HIGH = 1.16;

// scheme-mode: semantic — meadow from the greenest tone mixed with bg, petals from the foregrounds
export const beeTelegraphMeadow: PatternGenerator = {
  name: 'bee-telegraph-meadow',
  displayName: 'Bee Telegraph Meadow',
  description:
    'The bees have laid wires from flower to flower: a daisy only sends jokes, the tulip is engaged, the bells take calls for the queen, and a beetle has opened a letter that was meant for her and is moved to tears.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const flowerSize = getParam(options, paramDefs, 'flowerSize');
    const wireRoutes = getParam(options, paramDefs, 'wireRoutes');
    const bees = getParam(options, paramDefs, 'bees');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.35, 74);
    const [slideX, slideY, first, hop, hue] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const beeAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0062);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];

    const meadow = single
      ? [0, 1, 2].map((i) => by((night ? 0.16 : 0.66) + i * 0.07))
      : [0, 1, 2].map((i) => lerpColor(near(look, 130, (night ? 0.24 : 0.7) + i * 0.05), bg, night ? 0.3 : 0.24));
    const dark = lerpColor(ink, near(look, 240, 0.16), single ? 0 : 0.3);
    const wire = single ? (night ? pale : ink) : night ? lerpColor(pale, near(look, 45, 0.8), 0.3) : dark;
    const leaf = single ? by(night ? 0.5 : 0.3) : near(look, 130, night ? 0.46 : 0.4);
    const station: Station = {
      look, dark, leaf,
      petal: '', shade: '', heart: '',
      white: lerpColor(pale, '#ffffff', single ? 0 : 0.55),
      gold: single ? by(0.88) : near(look, 45, 0.76),
      red: single ? by(0.36) : near(look, 5, 0.5),
      wood: single ? by(0.5) : near(look, 26, 0.44),
    };
    // Petals keep away from the green of the meadow
    const pool = withoutColor(look.brights, nearestHue(look.brights, 130));
    const paints = Array.from({ length: 6 }, (_, i) => (single ? by([0.96, 0.24, 0.84, 0.1, 0.9, 0.4][i]) : ring(pool, i + Math.floor(hue * 6))));

    // The meadow in wide calm bands
    const band = HIGH / 2;
    pen.flat(meadow[0], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (const j of repeats(offY, band, halfY, band)) pen.form(ring(meadow, j), (c) => {
      const y = offY + j * band;
      const [phase] = rolls(placeAt(j, 8000), 1);
      c.moveTo(-halfX - 0.2, halfY + 0.2);
      for (let x = -halfX - 0.2; x <= halfX + 0.3; x += 0.12) c.lineTo(x, y + Math.sin((x - offX) * 1.3 + phase * TAU) * 0.07 + Math.sin((x - offX) * 0.6 + j) * 0.05);
      c.lineTo(halfX + 0.3, halfY + 0.2);
      c.closePath();
    }, 0);
    for (const j of repeats(offY, 0.42, halfY, 0.3)) for (const i of repeats(offX, 0.5, halfX, 0.3)) {
      const [chance, dx, dy] = rolls(placeAt(j, i, 1), 3);
      if (chance > 0.45) continue;
      const [x, y] = [offX + (i + dx) * 0.5, offY + (j + dy) * 0.42];
      const blade = lerpColor(meadow[2], leaf, 0.45);
      for (const t of [-0.5, 0, 0.5]) pen.limb(blade, [[x, y], [x + t * 0.05, y - 0.05], [x + t * 0.12, y - 0.09 - (t ? 0 : 0.03)]], [0.01, 0.008, 0.002], 0);
    }

    const placeOf = (row: number, col: number): Dot => {
      const [dx, dy] = rolls(placeAt(row, col), 2);
      return [offX + (col + wrapIndex(row, 2) * 0.5 + (dx - 0.5) * 0.14) * WIDE, offY + row * HIGH + (dy - 0.5) * 0.2];
    };
    const barAt = ([x, y]: Dot): Dot => [x, y + 0.44 * flowerSize + 0.04];
    const rows = repeats(offY, HIGH, halfY, HIGH);
    const cols = repeats(offX, WIDE, halfX, WIDE * 1.5);

    /** A wire that hangs through between two bars; returns the place at t */
    const hang = (a: Dot, b: Dot, sag: number) => (t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t) + sag * 4 * t * (1 - t)];
    const lay = (at: (t: number) => Dot, dashed: boolean) => {
      const points = Array.from({ length: 9 }, (_, i) => at(i / 8));
      if (dashed) ctx.setLineDash([0.055, 0.045]);
      pen.curve(wire, 0.013, points);
      ctx.setLineDash([]);
    };
    const flyers: (() => void)[] = [];
    const bee = (at: Dot, job: Job, roll: number, size: number, mirror: boolean, turn = 0, letter?: 'none' | 'smile' | 'crown') => {
      flyers.push(() => pen.at(at[0], at[1], size, (b) => {
        if (letter) {
          b.line(dark, 0.04, [0.05, 0.36], [0.08, 0.6]);
          b.at(0.08, 0.76, 0.62, (l) => drawLetter(l, station, letter), 0.1);
        }
        drawBee(b, station, job, roll);
      }, turn, mirror, 0.03));
    };

    const kindOf = (row: number, col: number) => wrapIndex(col + row * (hop < 0.5 ? 4 : 5) + Math.floor(first * FLOWERS.length), FLOWERS.length);
    for (const row of rows) {
      // Lines to the next row lie behind the flowers
      for (const col of cols) {
        const from = barAt(placeOf(row, col));
        const step = wrapIndex(row, 2);
        const own = rolls(beeAt(row, col, 1), 8);
        const down = hang([from[0] + 0.05, from[1]], barAt(placeOf(row + 1, col + step)), 0.03);
        const back = hang([from[0] - 0.05, from[1]], barAt(placeOf(row + 1, col + step - 1)), 0.03);
        const far = hang([from[0], from[1] + 0.06], barAt(placeOf(row, col + 1)), 0.32);
        if (wireRoutes >= 2) lay(down, true);
        if (wireRoutes >= 3) lay(back, true);
        if (wireRoutes >= 4) lay(far, true);
        const reads = kindOf(row, col) === 4 || kindOf(row, col) === 6;
        if (own[0] < bees * 0.85 && !reads) bee(down(0.2 + own[5] * 0.4), 'fly', own[1], 0.19, false, 0.5, own[2] < 0.6 ? 'none' : undefined);
        if (own[3] < bees * 0.7) bee(back(0.16 + own[6] * 0.42), 'post', own[4], 0.18, true, -0.4);
      }
      for (const col of cols) {
        const at = placeOf(row, col);
        const size = 0.42 * flowerSize;
        const [, , reading, lean, tone] = rolls(placeAt(row, col), 5);
        const kind = kindOf(row, col);
        const petal = distinct(meadow[1], [ring(paints, col + row * 2), ring(paints, col + row * 2 + 1), station.white], 80);
        const own: Station = { ...station, petal, shade: lerpColor(petal, tone < 0.5 ? ink : pale, 0.28), heart: distinct(petal, [ring(paints, col + row * 2 + 1), ring(paints, col + row * 2 + 3), station.gold, station.dark], 90) };
        const [x, y] = at;
        const bar = barAt(at);
        const foot: Dot = [x + (lean - 0.5) * 0.12, y + 0.98];
        if (x < -halfX - 1 || x > halfX + 1) continue;
        pen.limb(leaf, [[x, y + 0.1], [x + 0.01, bar[1] + 0.1], foot], [0.021, 0.021, 0.026]);
        for (const s of [-1, 1]) pen.form(s < 0 ? leaf : lerpColor(leaf, ink, 0.16), (c) => {
          const [bx, by0] = [mix(x, foot[0], 0.8), y + 0.88];
          c.moveTo(bx, by0);
          c.bezierCurveTo(bx + s * 0.06, by0 - 0.2, bx + s * 0.2, by0 - 0.24, bx + s * 0.3, by0 - 0.26 - lean * 0.06);
          c.bezierCurveTo(bx + s * 0.3, by0 - 0.1, bx + s * 0.16, by0 + 0.02, bx, by0);
        });
        // The bar with its three cups
        pen.box(station.wood, x - 0.16, bar[1] - 0.018, 0.32, 0.036, 0.012);
        for (const s of [-1, 1]) pen.box(station.white, x + s * 0.13 - 0.022, bar[1] - 0.06, 0.044, 0.05, 0.014);
        pen.at(x, y, size, (p) => FLOWERS[kind](p, own, reading), (lean - 0.5) * 0.24, false, 0.017);

        // Who works at this station
        const crew = rolls(beeAt(row, col, 2), 9);
        if (kind === 0) bee([x + 0.32, y - 0.36], 'fly', crew[1], 0.2, false, -0.3, 'smile');
        else if (kind === 5) {
          if (crew[0] < bees) bee([x + 0.02, y - 0.4], 'queen', crew[1], 0.27, crew[2] < 0.5);
        } else if (crew[0] < bees * 0.85) bee([x + (crew[2] - 0.5) * 0.3, y - 0.42 * flowerSize - 0.02], crew[3] < 0.3 ? 'nap' : 'headset', crew[1], 0.2, crew[2] < 0.5);
        if (kind === 4 || kind === 6) flyers.push(() => pen.at(foot[0] + 0.26, foot[1] - 0.33, 0.27, (b) => drawBeetle(b, own, distinct(meadow[2], [ring(paints, col + 4), dark, station.white], 70)), 0, false, 0.026));
      }
      // Firm lines along the row, with traffic on them
      for (const col of cols) {
        const [a, b] = [barAt(placeOf(row, col)), barAt(placeOf(row, col + 1))];
        const line = hang([a[0] + 0.13, a[1] - 0.055], [b[0] - 0.13, b[1] - 0.055], 0.1);
        lay(line, false);
        const own = rolls(beeAt(row, col, 3), 6);
        if (own[0] < bees) {
          const at = line(0.3 + own[1] * 0.14);
          bee([at[0], at[1] - 0.08], 'post', own[2], 0.2, false, 0.1);
        }
        const at = line(0.68);
        pen.line(dark, 0.012, at, [at[0], at[1] + 0.05]);
        pen.at(at[0], at[1] + 0.1, 0.15, (l) => drawLetter(l, station, own[3] < 0.3 ? 'crown' : 'none'), (own[4] - 0.5) * 0.4, false, 0.035);
      }
    }
    for (const draw of flyers) draw();
    ctx.restore();
  },
};
