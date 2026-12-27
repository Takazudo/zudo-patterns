import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'drawerSize', label: 'Drawer Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'signDesigns', label: 'Sign Designs', min: 3, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'owls', label: 'Owls', min: 0.35, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Paint = string | CanvasGradient;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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

/** Strong colours of the palette, one after the other, at the given brightnesses */
const tonesOf = (look: Look, levels: readonly number[], start = 0): string[] =>
  levels.map((level, i) => (look.single ? lerpColor(look.ink, look.pale, level) : toned(look, ring(look.brights, i + start), level)));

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

interface Shop {
  look: Look;
  line: string;
  white: string;
  gold: string;
  red: string;
  wood: string;
  dark: string;
  glow: string;
  green: string;
  blue: string;
  steel: string;
}

// ── Signs ─────────

type Sign = (pen: Pen, shop: Shop, main: string, second: string) => void;
/** Pictures on the drawers, about one unit wide */
const SIGNS: readonly Sign[] = [
  // Mortar
  (p, { line }, a, b) => {
    p.line(b, 0.12, [0.06, -0.1], [0.3, -0.46]);
    p.form(a, (c) => {
      c.moveTo(-0.38, -0.12);
      c.lineTo(0.38, -0.12);
      c.quadraticCurveTo(0.34, 0.3, 0.12, 0.3);
      c.lineTo(0.2, 0.42);
      c.lineTo(-0.2, 0.42);
      c.lineTo(-0.12, 0.3);
      c.quadraticCurveTo(-0.34, 0.3, -0.38, -0.12);
    }, 0.03, line);
  },
  // Moon
  (p, { gold }) => {
    p.form(gold, (c) => {
      c.arc(0, 0, 0.42, -0.9, Math.PI + 0.9);
      c.quadraticCurveTo(0.02, 0.24, 0.26, -0.33);
    }, 0.03);
    p.disc(gold, 0.3, 0.02, 0.06);
  },
  // Leaf
  (p, { green, white }) => {
    p.form(green, (c) => {
      c.moveTo(-0.36, 0.36);
      c.bezierCurveTo(-0.46, -0.3, 0.1, -0.46, 0.42, -0.4);
      c.bezierCurveTo(0.44, 0.1, 0.2, 0.44, -0.36, 0.36);
    }, 0.03);
    p.line(white, 0.05, [-0.44, 0.44], [0.24, -0.22]);
    for (const t of [0.3, 0.6]) p.line(white, 0.04, [mix(-0.36, 0.24, t), mix(0.36, -0.22, t)], [mix(-0.36, 0.24, t) + 0.2, mix(0.36, -0.22, t)]);
  },
  // Drop
  (p, { blue, white }) => {
    p.form(blue, (c) => {
      c.moveTo(0, -0.46);
      c.bezierCurveTo(0.1, -0.16, 0.34, 0, 0.32, 0.2);
      c.bezierCurveTo(0.28, 0.5, -0.28, 0.5, -0.32, 0.2);
      c.bezierCurveTo(-0.34, 0, -0.1, -0.16, 0, -0.46);
    }, 0.03);
    p.arc(white, 0.06, 0, 0.16, 0.18, 1.7, 2.9);
  },
  // Heart with a plaster
  (p, { red, white }) => {
    p.form(red, (c) => {
      c.moveTo(0, 0.42);
      c.bezierCurveTo(-0.72, -0.06, -0.4, -0.6, 0, -0.22);
      c.bezierCurveTo(0.4, -0.6, 0.72, -0.06, 0, 0.42);
    }, 0.03);
    p.at(0.02, 0, 1, (q) => q.box(white, -0.25, -0.07, 0.5, 0.14, 0.07), -0.5);
  },
  // Toadstool
  (p, { red, white }) => {
    p.form(white, (c) => {
      c.moveTo(-0.12, -0.04);
      c.lineTo(-0.16, 0.42);
      c.lineTo(0.16, 0.42);
      c.lineTo(0.12, -0.04);
    }, 0.03);
    p.form(red, (c) => {
      c.moveTo(-0.44, 0);
      c.bezierCurveTo(-0.4, -0.58, 0.4, -0.58, 0.44, 0);
      c.quadraticCurveTo(0, 0.1, -0.44, 0);
    }, 0.03);
    for (const [x, y] of [[-0.2, -0.14], [0.06, -0.28], [0.24, -0.1]]) p.disc(white, x, y, 0.07);
  },
  // Star
  (p, { gold }) => p.poly(gold, Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.2 : 0.46, (i / 10) * TAU - Math.PI / 2)), 0.03),
  // Bee
  (p, { gold, line, white }) => {
    for (const a of [-0.5, 0.5]) p.ball(white, a * 0.3, -0.26, 0.13, 0.2, a, 0.03);
    p.ball(gold, 0, 0.08, 0.38, 0.24, 0, 0.03);
    for (const x of [-0.12, 0.1]) p.line(line, 0.09, [x, -0.12], [x, 0.28]);
  },
  // Feather
  (p, _, a, b) => {
    p.form(a, (c) => {
      c.moveTo(-0.24, 0.3);
      c.bezierCurveTo(-0.4, -0.1, 0, -0.46, 0.36, -0.46);
      c.bezierCurveTo(0.4, -0.1, 0.16, 0.24, -0.24, 0.3);
    }, 0.03);
    p.line(b, 0.05, [-0.42, 0.46], [0.22, -0.32]);
  },
  // Snail
  (p, { line }, a, b) => {
    p.limb(b, [[-0.4, 0.36], [0.2, 0.34], [0.4, 0.16], [0.42, -0.02]], [0.06, 0.1, 0.09, 0.08], 0.03);
    p.ball(a, -0.04, 0.02, 0.3, 0.3, 0, 0.03);
    p.stroke(line, 0.05, (c) => {
      for (let i = 0; i <= 12; i++) c[i ? 'lineTo' : 'moveTo'](...polar(0.03 + i * 0.016, i * 0.8, -0.04, 0.02));
    });
  },
  // Bottle
  (p, { white }, a) => {
    p.form(a, (c) => {
      c.moveTo(-0.1, -0.42);
      c.lineTo(0.1, -0.42);
      c.lineTo(0.1, -0.16);
      c.quadraticCurveTo(0.3, -0.06, 0.3, 0.42);
      c.lineTo(-0.3, 0.42);
      c.quadraticCurveTo(-0.3, -0.06, -0.1, -0.16);
      c.closePath();
    }, 0.03);
    p.box(white, -0.2, 0.06, 0.4, 0.2);
  },
  // Snowflake: against fever
  (p, { blue }) => {
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU - Math.PI / 2;
      p.line(blue, 0.075, [0, 0], polar(0.44, a));
      for (const d of [-0.5, 0.5]) p.line(blue, 0.06, polar(0.24, a), polar(0.42, a + d * 0.75));
    }
  },
];

// ── Owls ─────────

interface Coat {
  body: string;
  wing: string;
  chest: string;
  mark: string;
  design: number;
}
type OwlMood = 'awake' | 'asleep' | 'strain' | 'side';

/** An owl 0.9 tall that stands at (0, 0) */
function owl(pen: Pen, shop: Shop, { body, wing, chest, mark, design }: Coat, mood: OwlMood = 'awake', tilt = 0, wings: readonly [number, number] = [0.2, 0.2], held?: (pen: Pen) => void) {
  const { gold, line, white, look } = shop;
  const beak = shop.look.single ? gold : near(look, 34, 0.62);
  for (const x of [-0.13, 0.13]) for (const d of [-0.04, 0.03]) pen.line(beak, 0.036, [x, -0.05], [x + d, 0]);
  const trunk = (c: Ctx) => {
    c.moveTo(-0.27, -0.55);
    c.bezierCurveTo(-0.42, -0.2, -0.26, -0.03, 0, -0.03);
    c.bezierCurveTo(0.26, -0.03, 0.42, -0.2, 0.27, -0.55);
    c.closePath();
  };
  pen.form(body, trunk);
  const front = (c: Ctx) => c.ellipse(0, -0.28, 0.21, 0.24, 0, 0, TAU);
  pen.form(chest, front, 0);
  if (pen.pixel > 34) pen.clip(front, () => {
    if (design === 0) for (let r = 0; r < 5; r++) for (let i = -2; i <= 2; i++) pen.arc(mark, 0.022, i * 0.1 + (r % 2) * 0.05, -0.46 + r * 0.09, 0.045, 0.2, Math.PI - 0.2);
    if (design === 1) for (let r = 0; r < 5; r++) pen.line(mark, 0.034, [-0.24, -0.46 + r * 0.095], [-0.12, -0.41 + r * 0.095], [0, -0.46 + r * 0.095], [0.12, -0.41 + r * 0.095], [0.24, -0.46 + r * 0.095]);
    if (design === 2) for (let i = 0; i < 20; i++) pen.disc(mark, ((i % 4) - 1.5) * 0.115 + (Math.floor(i / 4) % 2) * 0.055, -0.48 + Math.floor(i / 4) * 0.1, 0.026);
    if (design === 3) for (let i = -3; i <= 3; i++) pen.line(mark, 0.03, [i * 0.07, -0.55], [i * 0.07, 0]);
    if (design === 4) for (let r = 0; r < 5; r++) pen.line(mark, 0.045, [-0.24, -0.47 + r * 0.1], [0.24, -0.47 + r * 0.1]);
    if (design === 5) for (let i = 0; i < 15; i++) {
      const [x, y] = [((i % 3) - 1) * 0.14 + (Math.floor(i / 3) % 2) * 0.07, -0.47 + Math.floor(i / 3) * 0.1];
      pen.facet(mark, [x - 0.05, y], [x, y - 0.05], [x + 0.05, y], [x, y + 0.05]);
    }
  });
  ([0, 1] as const).forEach((i) => {
    const s = i ? 1 : -1;
    pen.at(s * 0.27, -0.53, 1, (w) => {
      w.form(wing, (c) => {
        c.moveTo(-0.05, -0.02);
        c.bezierCurveTo(0.16, 0.02, 0.14, 0.32, 0.02, 0.44);
        c.bezierCurveTo(-0.08, 0.32, -0.12, 0.1, -0.05, -0.02);
      });
      for (const d of [0.16, 0.26]) w.curve(lerpColor(wing, white, 0.35), 0.02, [[-0.05, d], [0.02, d + 0.04], [0.08, d]]);
      if (held && i) w.at(0.02, 0.42, 1, held, s * wings[i]);
    }, -s * wings[i], s < 0);
  });
  pen.at(0, -0.62, 1, (h) => {
    for (const s of [-1, 1]) h.poly(wing, [[s * 0.1, -0.2], [s * 0.3, -0.36], [s * 0.31, -0.08]]);
    h.blob(body, [[-0.31, 0], [-0.27, -0.2], [0, -0.26], [0.27, -0.2], [0.31, 0], [0.2, 0.19], [0, 0.22], [-0.2, 0.19]]);
    h.poly(wing, [[-0.15, -0.24], [0, -0.05], [0.15, -0.24]], 0);
    const look_ = mood === 'side' ? 0.035 : 0;
    for (const s of [-1, 1]) {
      h.ball(chest, s * 0.135, -0.005, 0.135);
      if (mood === 'asleep') {
        h.arc(line, 0.026, s * 0.13, -0.01, 0.065, 0.15, Math.PI - 0.15);
        continue;
      }
      h.disc(gold, s * 0.13, -0.005, 0.092);
      h.disc(line, s * 0.125 + look_, -0.005, mood === 'strain' ? 0.035 : 0.055);
      h.disc(white, s * 0.125 + look_ - 0.02, -0.03, 0.016);
      if (mood === 'strain') h.line(line, 0.03, [s * 0.05, -0.07], [s * 0.22, -0.13]);
    }
    h.poly(beak, [[-0.045, 0.045], [0.045, 0.045], [0, 0.14]]);
  }, tilt);
}

function mouse(pen: Pen, { steel, line, look, red }: Shop) {
  const pink = near(look, 350, 0.64);
  pen.curve(pink, 0.03, [[-0.14, -0.04], [-0.34, -0.02], [-0.4, -0.18], [-0.54, -0.16]]);
  pen.form(steel, (c) => {
    c.moveTo(-0.18, 0);
    c.bezierCurveTo(-0.22, -0.3, -0.06, -0.46, 0.04, -0.46);
    c.bezierCurveTo(0.18, -0.4, 0.2, -0.16, 0.16, 0);
    c.closePath();
  });
  pen.poly(red, [[-0.05, -0.44], [0.17, -0.42], [0.18, -0.35], [-0.08, -0.37]]);
  pen.limb(steel, [[0.08, -0.3], [0.2, -0.28], [0.26, -0.38]], [0.04, 0.035, 0.03]);
  for (const x of [-0.08, 0.08]) {
    pen.ball(steel, x, -0.68, 0.085);
    pen.disc(pink, x, -0.68, 0.05);
  }
  pen.blob(steel, [[-0.13, -0.6], [0.06, -0.67], [0.25, -0.5], [0.1, -0.42], [-0.1, -0.44]]);
  pen.disc(line, 0.1, -0.555, 0.022);
  pen.disc(line, 0.25, -0.5, 0.024);
}

/** A jar 0.3 wide with a sign on it */
function jar(pen: Pen, shop: Shop, color: string, sign: Sign, second: string, tall: number) {
  pen.form(color, (c) => {
    c.moveTo(-0.1, -tall);
    c.lineTo(0.1, -tall);
    c.bezierCurveTo(0.19, -tall + 0.06, 0.16, -0.06, 0.1, 0);
    c.lineTo(-0.1, 0);
    c.bezierCurveTo(-0.16, -0.06, -0.19, -tall + 0.06, -0.1, -tall);
  });
  pen.box(shop.gold, -0.11, -tall - 0.045, 0.22, 0.055, 0.01);
  pen.ball(shop.gold, 0, -tall - 0.06, 0.03);
  pen.ball(shop.white, 0, -tall * 0.48, 0.095);
  pen.at(0, -tall * 0.48, 0.13, (p) => sign(p, shop, color, second), 0, false, 0);
}

interface Place {
  pen: Pen;
  shop: Shop;
  coat: (n: number) => Coat;
  tone: (n: number) => string;
  sign: (n: number) => Sign;
}
const TALL = 0.86;

/** A cell without a drawer: the origin is the middle of its floor */
function niche({ pen, shop }: Place, lit = false) {
  const { dark, wood, line, glow } = shop;
  pen.box(line, -0.46, -TALL + 0.05, 0.92, TALL - 0.06, 0.02);
  pen.flat(lit ? lerpColor(dark, glow, 0.5) : dark, -0.44, -TALL + 0.07, 0.88, TALL - 0.1);
  pen.flat(withAlpha(line, 0.35), -0.44, -TALL + 0.07, 0.88, 0.07);
  pen.flat(lerpColor(wood, line, 0.2), -0.44, -0.07, 0.88, 0.05);
}
function front({ pen, shop }: Place, color: string, x: number, y: number, w: number, h: number, sign?: Sign, second = shop.gold) {
  const { look, white, gold, line } = shop;
  pen.box(color, x - w / 2, y, w, h, 0.03);
  pen.stroke(deep(look, color, 0.3), 0.02, (c) => c.roundRect(x - w / 2 + 0.05, y + 0.045, w - 0.1, h - 0.09, 0.02));
  if (sign) {
    pen.ball(white, x, y + h * 0.44, 0.2);
    pen.at(x, y + h * 0.44, 0.3, (p) => sign(p, shop, color, second), 0, false, 0.03);
  }
  pen.form(gold, (c) => {
    c.arc(x, y + h - 0.105, 0.07, 0, Math.PI);
    c.closePath();
  });
  pen.line(line, 0.012, [x - 0.05, y + h - 0.105], [x + 0.05, y + h - 0.105]);
}
/** An open drawer that comes towards us; what sits in it is drawn first */
function open(place: Place, color: string, inside: (pen: Pen) => void, sign?: Sign) {
  const { pen, shop } = place;
  niche(place);
  inside(pen);
  pen.flat(deep(shop.look, color, 0.5), -0.45, -0.34, 0.9, 0.08);
  front(place, color, 0, -0.32, 0.98, 0.36);
  if (sign) {
    pen.ball(shop.white, 0, -0.18, 0.105);
    pen.at(0, -0.18, 0.15, (p) => sign(p, shop, color, shop.gold), 0, false, 0);
  }
}

const SCENES: readonly ((place: Place) => void)[] = [
  // Asleep in the cotton
  (place) => open(place, place.tone(0), (p) => {
    const { white, line } = place.shop;
    p.at(0, -0.14, 0.76, (q) => owl(q, place.shop, place.coat(0), 'asleep', 0.22));
    const fluff = lerpColor(white, line, 0.08);
    for (const [x, y, r] of [[-0.34, -0.36, 0.13], [0.34, -0.36, 0.14], [-0.16, -0.32, 0.12], [0.14, -0.33, 0.13]]) p.ball(fluff, x, y, r, r * 0.8);
    p.flat(fluff, -0.36, -0.34, 0.72, 0.08);
  }),
  // The scales have been to lunch
  (place) => {
    const { pen, shop } = place;
    const { gold, line, red, white, green } = shop;
    niche(place, true);
    pen.at(-0.24, -0.07, 0.72, (p) => owl(p, shop, place.coat(1), 'side', 0.1, [0.2, 1.0]));
    pen.at(0.18, -0.07, 1, (p) => {
      p.box(gold, -0.11, -0.05, 0.22, 0.05, 0.01);
      p.line(gold, 0.04, [0, -0.05], [0, -0.5]);
      p.line(gold, 0.032, [-0.2, -0.42], [0.2, -0.56]);
      p.ball(gold, 0, -0.5, 0.07);
      for (const s of [-1, 1]) p.disc(line, s * 0.025, -0.51, 0.011);
      p.arc(line, 0.011, 0, -0.5, 0.03, 0.3, Math.PI - 0.3);
      p.poly(white, [[-0.06, -0.44], [0.06, -0.44], [0, -0.33]]);
      for (const [x, y] of [[-0.2, -0.42], [0.2, -0.56]]) {
        for (const s of [-1, 1]) p.line(line, 0.009, [x, y], [x + s * 0.09, y + 0.2]);
        p.form(gold, (c) => {
          c.arc(x, y + 0.2, 0.1, 0, Math.PI);
          c.closePath();
        });
      }
      p.ball(red, -0.22, -0.25, 0.045);
      p.line(green, 0.015, [-0.22, -0.29], [-0.2, -0.33]);
      p.box(white, -0.17, -0.25, 0.05, 0.03);
    });
  },
  // Something against owls, please
  (place) => {
    const { pen, shop } = place;
    const { white, red, line } = shop;
    niche(place, true);
    pen.at(0.2, -0.07, 0.76, (p) => owl(p, shop, place.coat(2), 'strain', -0.08, [0.1, 0.3]));
    pen.at(-0.28, -0.07, 0.56, (p) => mouse(p, shop));
    pen.form(white, (c) => {
      c.ellipse(-0.24, -0.62, 0.17, 0.13, 0, 0, TAU);
      c.moveTo(-0.24, -0.5);
      c.lineTo(-0.22, -0.43);
      c.lineTo(-0.16, -0.51);
    });
    pen.disc(white, -0.24, -0.62, 0.16, 0.12);
    // A small owl, and a stroke through it
    pen.poly(line, [[-0.32, -0.7], [-0.27, -0.67], [-0.21, -0.67], [-0.16, -0.7], [-0.16, -0.58], [-0.24, -0.53], [-0.32, -0.58]], 0);
    for (const s of [-1, 1]) pen.disc(shop.gold, -0.24 + s * 0.036, -0.625, 0.022);
    pen.line(red, 0.026, [-0.33, -0.55], [-0.15, -0.69]);
  },
  // The drawer for sighs is stuck
  (place) => {
    const { pen, shop } = place;
    niche(place);
    front(place, place.tone(3), 0.16, -0.72, 0.6, 0.42);
    for (const [x, y] of [[-0.02, -0.76], [0.16, -0.78], [0.34, -0.76]]) pen.curve(withAlpha(shop.white, 0.85), 0.035, [[x, y + 0.02], [x + 0.05, y - 0.03], [x - 0.02, y - 0.07], [x + 0.03, y - 0.12]]);
    pen.disc(shop.line, 0.07, -0.55, 0.02);
    pen.disc(shop.line, 0.25, -0.55, 0.02);
    pen.arc(shop.line, 0.02, 0.16, -0.43, 0.05, Math.PI * 1.15, Math.PI * 1.85);
    pen.line(shop.white, 0.034, [0.12, -0.36], [-0.12, -0.3]);
    pen.at(-0.26, -0.05, 0.78, (p) => owl(p, shop, place.coat(3), 'strain', -0.24, [0.2, 0.9]), -0.2);
  },
  // Looks out of the drawer with the prescription
  (place) => open(place, place.tone(4), (p) => p.at(0, -0.1, 0.8, (q) => owl(q, place.shop, place.coat(4), 'side', -0.12, [0.3, 1.5], (h) => {
    h.poly(place.shop.white, [[-0.12, -0.06], [0.14, -0.06], [0.14, 0.26], [-0.12, 0.26]]);
    for (const d of [0.03, 0.1, 0.17]) h.line(place.shop.line, 0.018, [-0.07, d], [0.09, d + 0.01]);
  })), place.sign(3)),
  // Mixes something that has begun to glow
  (place) => {
    const { pen, shop } = place;
    niche(place, true);
    const potion = place.tone(2);
    pen.at(-0.2, -0.07, 0.78, (p) => owl(p, shop, place.coat(5), 'awake', 0.16, [0.2, 0.9]));
    pen.disc(withAlpha(shop.glow, 0.4), 0.22, -0.26, 0.2);
    pen.form(light(shop.look, potion, 0.3), (c) => {
      c.moveTo(0.17, -0.44);
      c.lineTo(0.27, -0.44);
      c.lineTo(0.27, -0.32);
      c.lineTo(0.37, -0.08);
      c.lineTo(0.07, -0.08);
      c.lineTo(0.17, -0.32);
      c.closePath();
    });
    pen.facet(potion, [0.13, -0.23], [0.31, -0.23], [0.355, -0.09], [0.085, -0.09]);
    for (const [x, y, r] of [[0.2, -0.52, 0.03], [0.27, -0.6, 0.04], [0.2, -0.7, 0.03]]) pen.ball(light(shop.look, potion, 0.5), x, y, r);
  },
];

// scheme-mode: semantic — drawers in the foregrounds mixed towards mint and wood, lamps from the yellow side
export const pharmacyDrawerOwls: PatternGenerator = {
  name: 'pharmacy-drawer-owls',
  displayName: 'Pharmacy Drawer Owls',
  description:
    'The pharmacy is open at night, so the owls run it. The drawer for sighs is stuck, a mouse asks for something against owls, one sleeps in the cotton, a bottle has begun to glow, and the scales have been to lunch.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const drawerSize = getParam(options, paramDefs, 'drawerSize');
    const signDesigns = getParam(options, paramDefs, 'signDesigns');
    const owls = getParam(options, paramDefs, 'owls');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.262, 58) * drawerSize;
    const [slideX, slideY, first, hop, hue, order] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0072);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    const line = lerpColor(ink, near(look, 250, 0.14), single ? 0 : 0.3);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const [offX, offY] = [slideX - 0.5, (slideY - 0.5) * TALL];
    const shop: Shop = {
      look, line, white,
      gold: single ? by(0.84) : near(look, 45, 0.76),
      red: single ? by(0.24) : near(look, 5, 0.5),
      wood: single ? by(night ? 0.3 : 0.4) : lerpColor(near(look, 28, 0.42), ink, night ? 0.3 : 0.12),
      dark: single ? by(0.1) : lerpColor(ink, near(look, 225, 0.26), 0.6),
      glow: single ? by(0.9) : near(look, 46, 0.8),
      green: single ? by(0.42) : near(look, 130, 0.48),
      blue: single ? by(0.3) : near(look, 210, 0.48),
      steel: single ? by(0.76) : lerpColor(near(look, 220, 0.66), pale, 0.4),
    };
    const mint = single ? by(0.72) : lerpColor(near(look, 160, 0.68), pale, 0.15);
    const paints = single
      ? [by(0.66), by(0.5), by(0.78), by(0.58)]
      : [mint, near(look, 200, 0.5), lerpColor(near(look, 160, 0.58), mint, 0.3), near(look, 28, 0.56), lerpColor(mint, pale, 0.35), near(look, 20, 0.46)].map((color) => (night ? lerpColor(color, bg, 0.26) : color));
    const furs = single ? [0.2, 0.36, 0.52] : [0.42, 0.5, 0.36, 0.56, 0.46, 0.4];
    const strong = tonesOf(look, furs, Math.floor(hue * 6));
    const coats = Array.from({ length: 6 }, (_, i): Coat => {
      const body = single ? ring(strong, i) : ring([near(look, 28, 0.44), ring(strong, i), near(look, 40, 0.6), ring(strong, i + 1), near(look, 220, 0.46), near(look, 350, 0.48)], i);
      const chest = single ? by(0.94) : lerpColor(pale, near(look, 40, 0.8), i % 2 ? 0.15 : 0.45);
      return { body, wing: deep(look, body, 0.34), chest, mark: distinct(chest, [ring(strong, i + 2), deep(look, body, 0.2), ink], 80), design: i };
    });

    pen.flat(shop.wood, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const rows = repeats(offY, TALL, halfY, TALL);
    const cols = repeats(offX, 1, halfX, 1);
    const kindOf = (row: number, col: number) => wrapIndex(col * 3 + row * 4 + Math.floor(first * 7), 7);
    for (const row of rows) for (const col of cols) {
      const own = rolls(placeAt(row, col), 6);
      const place: Place = {
        pen, shop,
        coat: (n) => ring(coats, Math.floor(own[1] * 6) + n),
        tone: (n) => ring(paints, col + row * 2 + n + Math.floor(order * 6)),
        sign: (n) => ring(SIGNS, wrapIndex(col * 5 + row * 7 + n + Math.floor(order * 12), Math.round(signDesigns))),
      };
      const kind = kindOf(row, col);
      pen.at(offX + col + 0.5, offY + (row + 1) * TALL, 1, (p) => {
        const here = { ...place, pen: p };
        const owlHere = kind % 2 === 0 && own[0] < owls;
        if (owlHere) SCENES[wrapIndex(Math.floor(col / 2) * 5 + row * (hop < 0.5 ? 1 : 2) + kind / 2 + Math.floor(first * 11), SCENES.length)](here);
        else if (kind === 3) {
          // Jars, and a lamp among them
          niche(here, own[2] < 0.5);
          for (const [i, x] of [-0.29, 0, 0.29].entries()) p.at(x, -0.07, 1, (j) => jar(j, shop, place.tone(i + 1), place.sign(i + 4), shop.gold, [0.42, 0.54, 0.36][i]));
        } else if (own[3] < 0.4) {
          for (const x of [-0.245, 0.245]) front(here, place.tone(x < 0 ? 0 : 2), x, -TALL + 0.06, 0.46, TALL - 0.09, place.sign(x < 0 ? 0 : 1));
        } else front(here, place.tone(0), 0, -TALL + 0.06, 0.94, TALL - 0.09, place.sign(0));
      });
    }
    // The boards between, over all that sticks out
    for (const row of rows) {
      pen.flat(lerpColor(shop.wood, white, 0.2), -halfX - 0.1, offY + row * TALL - 0.005, halfX * 2 + 0.2, 0.022);
      pen.flat(lerpColor(shop.wood, line, 0.4), -halfX - 0.1, offY + row * TALL + 0.017, halfX * 2 + 0.2, 0.018);
    }
    // Ladders on wheels, with somebody on them, and lamps on long arms
    for (const row of rows) for (const col of cols) {
      const slot = wrapIndex(col * 2 + row * 5 + Math.floor(hop * 11), 11);
      const own = rolls(placeAt(row, col, 4), 4);
      const [x, y] = [offX + col, offY + (row + 1) * TALL];
      if (slot === 0) {
        const rail = lerpColor(shop.gold, shop.red, 0.35);
        for (const s of [-1, 1]) pen.line(deep(look, rail, 0.5), 0.062, [x + s * 0.17, y - TALL * 2 + 0.1], [x + s * 0.2, y]);
        for (const s of [-1, 1]) pen.line(rail, 0.042, [x + s * 0.17, y - TALL * 2 + 0.1], [x + s * 0.2, y]);
        for (let i = 0; i < 8; i++) pen.line(rail, 0.036, [x - 0.18, y - 0.14 - i * 0.2], [x + 0.18, y - 0.14 - i * 0.2]);
        for (const s of [-1, 1]) pen.ball(line, x + s * 0.2, y - 0.02, 0.045);
        if (own[0] < owls) pen.at(x, y - 0.74, 0.84, (p) => owl(p, shop, pick(coats, own[1]), 'side', 0.08, [0.3, 1.2], (h) => h.at(0, 0.12, 0.7, (j) => jar(j, shop, ring(paints, col + 1), pick(SIGNS, own[2]), shop.gold, 0.3), -1.0)), 0, own[3] < 0.5);
      } else if (slot === 5) {
        pen.disc(withAlpha(shop.glow, night ? 0.22 : 0.28), x, y - TALL + 0.26, 0.38);
        pen.line(line, 0.022, [x, y - TALL], [x, y - TALL + 0.1]);
        pen.form(ring([shop.green, shop.red], row + col), (c) => {
          c.moveTo(x - 0.045, y - TALL + 0.09);
          c.lineTo(x + 0.045, y - TALL + 0.09);
          c.lineTo(x + 0.12, y - TALL + 0.2);
          c.lineTo(x - 0.12, y - TALL + 0.2);
          c.closePath();
        });
        pen.form(shop.glow, (c) => {
          c.arc(x, y - TALL + 0.205, 0.05, 0, Math.PI);
          c.closePath();
        });
      }
    }
    ctx.restore();
  },
};
