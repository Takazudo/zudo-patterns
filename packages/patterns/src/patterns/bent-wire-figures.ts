import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'figureSize', label: 'Figure Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bending', label: 'Bending (plain to curly)', min: 0.4, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'shadowPlay', label: 'Shadow Play', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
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

// ── Wire figures: one line each, about one unit tall, standing at y = 0 ─────────

/** Points from a flat list of coordinates in hundredths */
const spots = (...list: number[]): Dot[] => Array.from({ length: list.length / 2 }, (_, i) => [list[i * 2] / 100, list[i * 2 + 1] / 100] as const);

/** Part of an ellipse, in hundredths; angles in turns, clockwise from the right */
function bow(x: number, y: number, rx: number, ry: number, from: number, to: number): Dot[] {
  const steps = Math.max(2, Math.round(Math.abs(to - from) * 12));
  return Array.from({ length: steps + 1 }, (_, i) => {
    const angle = mix(from, to, i / steps) * TAU;
    return [(x + Math.cos(angle) * rx) / 100, (y + Math.sin(angle) * ry) / 100] as const;
  });
}

/** A spiral, in hundredths, from one radius to another */
function coil(x: number, y: number, from: number, to: number, start: number, turns: number): Dot[] {
  const steps = Math.max(3, Math.round(Math.abs(turns) * 11));
  return Array.from({ length: steps + 1 }, (_, i) => {
    const [r, angle] = [mix(from, to, i / steps), (start + (turns * i) / steps) * TAU];
    return [(x + Math.cos(angle) * r) / 100, (y + Math.sin(angle) * r) / 100] as const;
  });
}

/** A round with small loops on its outside: a mane, petals, a tutu */
function frill(x: number, y: number, rx: number, ry: number, loop: number, count: number, start: number, turns = 1): Dot[] {
  const steps = Math.round(count * turns * 9);
  return Array.from({ length: steps + 1 }, (_, i) => {
    const angle = (start + (turns * i) / steps) * TAU;
    const spin = angle + ((i / steps) * turns * count + 0.5) * TAU;
    return [(x + Math.cos(angle) * rx + Math.cos(spin) * loop) / 100, (y + Math.sin(angle) * ry + Math.sin(spin) * loop * Math.min(1, (ry / rx) * 1.5)) / 100] as const;
  });
}

/** A straight run with loops hanging from it, like a spring */
function spring(x0: number, y0: number, x1: number, y1: number, loop: number, count: number): Dot[] {
  const steps = count * 10;
  return Array.from({ length: steps + 1 }, (_, i) => {
    const angle = (0.75 + (i / steps) * count) * TAU;
    return [(mix(x0, x1, i / steps) + Math.cos(angle) * loop) / 100, (mix(y0, y1, i / steps) + (1 + Math.sin(angle)) * loop) / 100] as const;
  });
}

interface Figure {
  /** `curl` makes loops larger or smaller. */
  wire: (curl: number) => Dot[];
  /** The shadow with a story of its own. `cut` paints holes in the colour of the wall. */
  shade: (shadow: Pen, cut: Pen) => void;
  hangs?: boolean;
  /** Set for low figures, which leave room above them */
  tall?: number;
  /** Width of its wood block */
  base: number;
  size?: number;
}

const FIGURES: readonly Figure[] = [
  { // A sleeping cat casts a tiger
    base: 1,
    tall: 0.6,
    wire: (k) => [
      ...coil(-9, -12, 2, 5 * k, 0.1, 1.1), ...spots(-2, -3, 14, -1, 36, -2, 52, -11, 55, -29, 43, -44, 21, -48, 0, -43, -14, -38, -17, -46, -20, -57, -28, -47, -35, -46, -44, -56, -47, -43, -53, -31, -50, -18, -38, -11, -25, -14, -17, -25, -21, -32, -27, -27, -31, -31),
      ...bow(-35, -22, 2.4, 2.4, 0.75, 1.75), ...spots(-39, -31, -43, -27, -47, -31),
    ],
    shade: (s, cut) => {
      s.limb('', spots(56, -44, 74, -40, 82, -58, 74, -74), [0.035, 0.035, 0.03, 0.025]);
      s.blob('', spots(-34, -62, -6, -60, 22, -62, 48, -58, 60, -42, 54, -26, 34, -24, 6, -22, -24, -22, -40, -34));
      s.blob('', spots(-34, -70, -44, -78, -56, -72, -70, -64, -78, -50, -70, -40, -54, -36, -36, -38, -24, -52));
      s.ball('', -0.4, -0.76, 0.06);
      s.ball('', -0.58, -0.74, 0.05);
      for (const [a, b, c, d] of [[-30, -30, -38, 0], [-14, -26, -10, 0], [36, -30, 30, 0], [50, -36, 60, 0]]) {
        s.limb('', spots(a, b, mix(a, c, 0.4) + 3, b / 2, c, d - 4), [0.09, 0.06, 0.045]);
        s.ball('', c / 100 - 0.03, -0.035, 0.07, 0.035);
      }
      for (const x of [-18, -4, 10, 24, 38, 50]) cut.curve('', 0.032, spots(x, -64, x + 4, -52, x - 1, -42));
      for (const x of [-11, 3, 17, 31]) cut.curve('', 0.022, spots(x, -20, x + 3, -28, x, -34));
      cut.disc('', -0.6, -0.57, 0.022, 0.015);
      cut.curve('', 0.016, spots(-76, -48, -66, -44, -58, -46));
    },
  },
  { // A cyclist casts a knight on a horse
    base: 1.05,
    wire: (k) => [
      ...bow(-32, -21, 20, 20, 0, 1.12), ...spots(-14, -19), ...bow(1, -18, 5 * k, 5 * k, 0.5, 1.6), ...spots(12, -34, 15, -48, 2, -52, -14, -58, -12, -74, 4, -84),
      ...bow(15, -97, 9, 9, 0.35, 1.3), ...spots(9, -82, 10, -72, 24, -66, 37, -69), ...bow(40, -64, 4, 4, 0.75, 1.3), ...spots(31, -59, 36, -40, 40, -21), ...bow(40, -21, 20, 20, 0.02, 1.12), ...spots(38, -20),
    ],
    shade: (s, cut) => {
      s.limb('', spots(-52, -48, -70, -44, -74, -20), [0.05, 0.06, 0.02]);
      s.blob('', spots(-54, -54, -30, -60, 0, -56, 24, -60, 34, -46, 26, -30, 0, -28, -30, -28, -54, -34));
      s.limb('', spots(20, -48, 36, -72, 46, -86), [0.13, 0.1, 0.07]);
      s.blob('', spots(38, -92, 48, -96, 62, -84, 74, -74, 70, -66, 58, -70, 44, -72));
      s.poly('', spots(42, -90, 44, -104, 50, -92));
      for (const [a, b, c, d, e] of [[-46, -34, -58, -18, -50], [-36, -32, -28, -16, -36], [18, -34, 34, -28, 34], [26, -36, 48, -32, 42]]) s.limb('', spots(a, b, c, d, e, -3), [0.07, 0.045, 0.03]);
      s.limb('', spots(-8, -52, -12, -84), [0.12, 0.09]);
      s.ball('', -0.12, -0.97, 0.09, 0.1);
      s.limb('', spots(-14, -104, -24, -118, -38, -112), [0.02, 0.04, 0.015]);
      s.limb('', spots(-6, -56, 8, -40, 4, -24), [0.05, 0.045, 0.035]);
      s.limb('', spots(-10, -78, 4, -68, 14, -70), [0.045, 0.04, 0.035]);
      s.line('', 0.03, ...spots(-34, -54, 84, -112));
      s.poly('', spots(66, -103, 84, -112, 68, -92));
      cut.line('', 0.018, ...spots(-10, -98, -3, -98));
      cut.disc('', 0.56, -0.83, 0.013);
    },
  },
  { // A lion casts a mouse
    base: 0.95,
    wire: (k) => [
      ...bow(-34, -63, 2.4, 2.4, 0, 1), ...spots(-28, -56), ...bow(-25, -54, 3.4, 2.4, 0.5, 1.6), ...spots(-30, -47, -24, -44, -18, -47, -23, -54, -20, -62), ...bow(-17, -63, 2.4, 2.4, 0.4, 1.3),
      ...frill(-25, -57, 21, 21, 6.2 * k, 12, 0.95), ...spots(6, -62, 26, -60, 42, -56, 56, -62, 63, -76), ...bow(63, -84, 6 * k, 6 * k, 0.25, 1.35), ...spots(58, -66, 47, -52, 46, -30, 48, -4, 42, -1, 33, -1, 35, -14, 32, -27, 14, -31, 0, -30, -3, -14, -2, -2, -10, -1, -18, -1, -16, -14, -19, -30),
    ],
    shade: (s, cut) => {
      s.limb('', spots(42, -14, 66, -8, 76, -26, 92, -20), [0.03, 0.025, 0.02, 0.01]);
      s.blob('', spots(-30, -40, -8, -56, 20, -56, 42, -38, 46, -14, 30, -2, -4, -2, -24, -10));
      s.blob('', spots(-72, -26, -56, -44, -38, -56, -20, -50, -14, -30, -28, -16, -52, -16));
      s.ball('', -0.24, -0.7, 0.19, 0.2);
      s.ball('', -0.48, -0.66, 0.15, 0.17);
      s.ball('', -0.73, -0.25, 0.035);
      s.ball('', -0.2, -0.03, 0.09, 0.035);
      s.ball('', 0.26, -0.03, 0.12, 0.04);
      for (const dy of [-6, 0, 6]) s.line('', 0.011, ...spots(-62, -26, -84, -34 - dy));
      cut.disc('', -0.24, -0.69, 0.1, 0.12);
      cut.disc('', -0.5, -0.36, 0.024);
    },
  },
  { // A string quartet casts four birds on a wire
    base: 1.95,
    size: 0.74,
    wire: (k) => [
      ...[-80, -36, 8].flatMap((x) => [
        ...spots(x - 13, -1, x - 7, -2, x - 7, -22, x - 10, -44, x - 7, -57), ...bow(x, -69, 8, 9, 0.35, 1.2), ...spots(x + 4, -57, x + 9, -53),
        ...bow(x + 15, -54, 5 * k, 4.6 * k, 0.5, 1), ...bow(x + 24, -57, 4 * k, 3.6 * k, 0.5, 1.5), ...bow(x + 15, -54, 5 * k, 4.6 * k, 0, 0.5), ...spots(x + 14, -62, x + 23, -77, x + 25, -75, x + 13, -48, x + 5, -36, x + 4, -20, x + 5, -2),
      ]),
      ...spots(39, -1, 45, -2, 45, -20, 42, -42, 45, -57), ...bow(52, -69, 8, 9, 0.35, 1.2), ...spots(56, -57, 66, -62), ...coil(75, -75, 5, 2, 0.4, 1.3), ...spots(76, -62, 76, -50), ...bow(76, -42, 7 * k, 7 * k, 0.8, 1.2), ...bow(76, -22, 10 * k, 11 * k, 0.8, 1.7), ...bow(76, -42, 7 * k, 7 * k, 0.3, 0.7), ...spots(74, -50, 64, -44, 60, -33, 92, -27, 94, -30, 62, -36, 55, -30, 60, -18, 60, -2, 68, -1),
    ],
    shade: (s, cut) => {
      s.line('', 0.022, ...spots(-92, -30, 92, -30));
      for (const [x, r, face] of [[-62, 1, 1], [-24, 1.35, -1], [18, 0.85, 1], [58, 1.15, -1]]) {
        s.at(x / 100, -0.3, r, (b) => {
          b.blob('', spots(-13, -4, -15, -20, -6, -32, 8, -32, 15, -18, 10, -3));
          b.ball('', 0.05, -0.36, 0.095);
          b.poly('', spots(12, -40, 25, -35, 12, -32));
          b.poly('', spots(-6, -8, -22, 12, -13, 14, 2, -4));
          b.line('', 0.016, ...spots(-1, -4, -1, 3));
          b.line('', 0.016, ...spots(5, -4, 5, 3));
        }, 0, face < 0);
        cut.disc('', x / 100 + face * 0.075 * r, -0.3 - 0.375 * r, 0.018);
      }
    },
  },
  { // A nose with a man behind it casts an elephant
    base: 0.8,
    wire: (k) => [
      ...coil(-24, -88, 3, 10 * k, 0.5, 1.35), ...spots(-8, -94, 6, -88, 12, -76, 11, -66, 20, -56, 36, -45, 46, -34, 41, -26, 32, -27), ...bow(26, -30, 4.4 * k, 4 * k, 0.1, 1.2), ...spots(16, -25, 18, -21, 24, -18, 14, -15, 22, -11, 16, -4, 2, -1, -14, -5, -22, -16, -26, -30), ...bow(-28, -44, 7, 10, 0.35, 1.2), ...spots(-14, -58), ...bow(2, -57, 8, 8, 0.5, 1.62), ...spots(-1, -58),
    ],
    shade: (s, cut) => {
      s.blob('', spots(-66, -62, -44, -80, -10, -80, 10, -66, 12, -40, -2, -26, -40, -24, -64, -34));
      s.blob('', spots(4, -84, 26, -84, 40, -68, 36, -48, 18, -42, 2, -54));
      s.limb('', spots(32, -58, 46, -42, 48, -20, 62, -14, 70, -26), [0.1, 0.075, 0.055, 0.045, 0.035]);
      s.poly('', spots(28, -46, 34, -30, 46, -32, 36, -40));
      for (const x of [-56, -36, -12, 4]) s.limb('', spots(x, -34, x - 1, -5), [0.095, 0.075]);
      s.limb('', spots(-64, -58, -76, -46, -78, -30), [0.02, 0.014, 0.02]);
      cut.curve('', 0.016, spots(6, -80, -10, -72, -12, -52, 2, -44, 12, -50));
      cut.disc('', 0.28, -0.66, 0.018);
    },
  },
  { // A diver casts a whale
    hangs: true,
    base: 0,
    wire: (k) => [
      ...spots(-26, -84, -38, -92, -56, -108, -44, -110, -34, -96, -22, -82, -10, -66, 4, -54, 14, -49), ...bow(22, -43, 9.5, 9.5, 0.62, 1.5), ...spots(26, -34, 38, -22, 50, -8), ...coil(56, -4, 6 * k, 1.5, 0.6, 1.4),
      ...spots(46, -8, 34, -18, 20, -28, 8, -32, -8, -42, -22, -56, -36, -64, -50, -70, -70, -82, -72, -70, -54, -64, -40, -62),
    ],
    shade: (s, cut) => {
      s.blob('', spots(66, -40, 58, -66, 28, -78, -8, -70, -34, -54, -52, -52, -44, -40, -20, -28, 10, -16, 44, -18));
      s.blob('', spots(-44, -48, -62, -58, -76, -78, -56, -76, -48, -68, -40, -80, -24, -84, -34, -62));
      s.limb('', spots(16, -24, 6, -8, -6, -4), [0.07, 0.05, 0.02]);
      s.curve('', 0.022, spots(34, -78, 34, -92, 26, -102, 20, -96));
      s.curve('', 0.022, spots(34, -78, 34, -92, 43, -102, 49, -96));
      cut.curve('', 0.02, spots(64, -40, 46, -36, 30, -42));
      cut.disc('', 0.38, -0.5, 0.02);
      for (const t of [0, 1, 2]) cut.curve('', 0.013, spots(56 - t * 3, -31 + t * 4, 36, -27 + t * 3.4, 18, -31 + t * 3));
    },
  },
  { // A singing bird casts a dragon
    base: 0.7,
    wire: (k) => [
      ...spots(56, -88, 42, -80), ...bow(29, -80, 11, 11, 0, -0.36), ...spots(12, -72, -4, -62, -22, -54, -42, -56, -64, -66, -57, -54, -66, -46, -40, -42, -16, -28, 8, -27, 26, -40, 34, -58, 38, -70, 52, -68, 38, -76), ...bow(29, -82, 2.4, 2.4, 0.3, 1.2),
      ...spots(22, -62, 12, -52), ...coil(-4, -47, 13 * (0.7 + k * 0.3), 3, 0.95, 1.7), ...spots(2, -32, 0, -16, 0, -2, 10, -1, -8, -1, 1, -4, 8, -24, 13, -14, 14, -2, 24, -1, 7, -1),
    ],
    shade: (s, cut) => {
      s.limb('', spots(10, -30, -22, -18, -48, -26, -70, -12), [0.13, 0.09, 0.05, 0.02]);
      s.poly('', spots(-66, -20, -86, -6, -66, -5));
      s.blob('', spots(-14, -40, 10, -52, 30, -44, 32, -22, 12, -12, -10, -20));
      s.limb('', spots(22, -38, 36, -60, 38, -80), [0.12, 0.08, 0.06]);
      s.blob('', spots(30, -88, 44, -94, 58, -86, 74, -80, 70, -74, 54, -74, 38, -76));
      s.poly('', spots(34, -90, 22, -104, 42, -94));
      for (const [far, turn] of [[-1, -20], [1, 6]]) {
        s.poly('', spots(4, -44, -10 + turn, -100, -28 + turn, -84, -38 + turn, -90, -44 + turn, -68, -58 + turn, -70, -46 + turn, -46, -14, -34));
        cut.line('', 0.013, ...spots(-2, -48, -28 + turn, far > 0 ? -82 : -80));
        cut.line('', 0.013, ...spots(-4, -44, -43 + turn, -66));
      }
      s.limb('', spots(20, -22, 24, -4), [0.06, 0.035]);
      s.limb('', spots(0, -20, -4, -4), [0.07, 0.035]);
      s.ball('', 0.28, -0.03, 0.06, 0.03);
      s.ball('', -0.01, -0.03, 0.07, 0.03);
      for (const x of [78, 88, 97]) s.ball('', x / 100, -0.78 + (x - 78) * 0.002, 0.02 + (x - 74) * 0.0018);
      cut.disc('', 0.5, -0.85, 0.014);
    },
  },
  { // A dancer casts a swan
    base: 0.6,
    wire: (k) => [
      ...spots(-3, -1, 2, -4, 1, -24, 3, -44), ...frill(1, -52, 28, 7, 5 * k, 11, 0.26), ...spots(-4, -58, -6, -70, -12, -78, -25, -88, -22, -108, -4, -121, 4, -121, 22, -108, 25, -88, 12, -78, 4, -79),
      ...bow(0, -91, 8.5, 9, 0.18, -0.24), ...bow(0, -104, 4 * k, 4 * k, 0.25, 1.25), ...bow(0, -91, 8.5, 9, 0.74, 0.34), ...spots(-3, -78, 7, -70, 5, -58, 14, -50, 30, -58, 48, -68, 62, -72), ...coil(65, -75, 4 * k, 1, 0.2, 1),
    ],
    shade: (s, cut) => {
      s.blob('', spots(-50, -26, -66, -46, -44, -40, -20, -48, 10, -46, 30, -34, 34, -16, 20, -4, -26, -4, -46, -12));
      s.limb('', spots(22, -22, 40, -36, 32, -58, 24, -76, 36, -90, 50, -86), [0.1, 0.07, 0.05, 0.045, 0.05, 0.055]);
      s.poly('', spots(52, -91, 72, -80, 52, -80));
      s.blob('', spots(-40, -36, -52, -62, -26, -56, -34, -72, -8, -58, 8, -40, 0, -26, -26, -26));
      cut.curve('', 0.017, spots(-36, -40, -14, -28, 8, -34));
      cut.curve('', 0.017, spots(-28, -50, -10, -38, 6, -42));
      cut.disc('', 0.44, -0.87, 0.014);
      for (const [x, w] of [[0, 62], [10, 40]]) s.line('', 0.02, ...spots(-w + x, 2 - x * 0.3, w + x, 2 - x * 0.3));
    },
  },
  { // A snail casts a camper van
    base: 1,
    tall: 0.64,
    wire: (k) => [
      ...coil(-8, -33, 1.5, 27, 0.1, 2.6 + k * 0.6), ...spots(-28, -9, -46, -4, -62, -3, -52, -1, -20, -1, 14, -1, 38, -2, 48, -12, 47, -30, 43, -46), ...bow(42, -56, 3.4 * k, 3.4 * k, 0.25, 1.25), ...spots(46, -46, 50, -38, 56, -48), ...bow(60, -57, 3.4 * k, 3.4 * k, 0.25, 1.25), ...spots(58, -46, 62, -34, 60, -20, 50, -15, 44, -20),
    ],
    shade: (s, cut) => {
      s.box('', -0.62, -0.62, 1.2, 0.5, [0.14, 0.2, 0.06, 0.06]);
      s.blob('', spots(40, -34, 62, -36, 70, -26, 70, -14, 42, -12));
      s.box('', -0.5, -0.76, 0.5, 0.09, 0.02);
      s.box('', -0.4, -0.83, 0.2, 0.08, 0.02);
      s.line('', 0.02, ...spots(-52, -66, 20, -66));
      for (const x of [-34, 38]) {
        s.disc('', x / 100, -0.11, 0.13);
        cut.disc('', x / 100, -0.11, 0.055);
      }
      for (const x of [-50, -24]) cut.flat('', x / 100, -0.52, 0.2, 0.15, 0.03);
      cut.facet('', ...spots(28, -52, 44, -52, 54, -36, 28, -36));
      cut.flat('', 0.04, -0.52, 0.17, 0.34, 0.02);
      s.disc('', 0.18, -0.34, 0.014);
    },
  },
  { // A dachshund made like a spring casts a crocodile
    base: 1.25,
    tall: 0.68,
    wire: (k) => [
      ...coil(-66, -58, 1, 4 * k, 0.5, 1), ...spots(-56, -48, -48, -40, -30, -40, 0, -40, 24, -41, 34, -48, 40, -60, 48, -66), ...bow(42, -52, 6, 12, 0.8, 1.7), ...spots(54, -64, 64, -56, 74, -50), ...bow(76, -46, 2.8, 2.8, 0.75, 1.6), ...spots(62, -42, 50, -40, 42, -32, 38, -18, 38, -3, 46, -1, 34, -1, 32, -14, 26, -24),
      ...spring(22, -36, -34, -36, 6.4 * (0.6 + k * 0.4), 6), ...spots(-42, -30, -44, -14, -42, -2, -33, -1, -50, -1, -52, -16, -52, -34, -46, -39),
    ],
    shade: (s, cut) => {
      s.limb('', spots(-30, -24, -60, -20, -90, -8), [0.13, 0.08, 0.02]);
      s.blob('', spots(-44, -30, -10, -38, 24, -36, 36, -24, 26, -10, -8, -7, -40, -10));
      s.blob('', spots(22, -40, 38, -46, 50, -38, 92, -30, 94, -24, 60, -25, 34, -22));
      s.blob('', spots(26, -22, 50, -18, 88, -14, 86, -8, 50, -8, 28, -8));
      for (let i = 0; i < 9; i++) s.poly('', spots(-66 + i * 10, -27 - Math.sin((i / 8) * 3) * 8, -61 + i * 10, -40 - Math.sin((i / 8) * 3) * 8, -56 + i * 10, -27 - Math.sin((i / 8) * 3) * 8));
      for (const x of [-30, 18]) {
        s.limb('', spots(x, -14, x - 8, -7, x + 2, -3), [0.06, 0.05, 0.035]);
        s.limb('', spots(x + 9, -14, x + 14, -4), [0.05, 0.03]);
      }
      for (let i = 0; i < 6; i++) cut.facet('', ...spots(52 + i * 6.6, -25, 58 + i * 6.6, -25, 55 + i * 6.6, -19));
      cut.disc('', 0.4, -0.4, 0.019);
    },
  },
  { // A fish on a hook casts a submarine
    hangs: true,
    base: 0,
    wire: (k) => [
      ...spots(48, -46, 36, -62, 20, -72, 10, -86, 2, -76, -6, -86, -12, -72, -24, -62, -38, -54, -52, -66, -66, -74, -58, -56, -64, -34, -50, -42, -38, -50, -24, -38, -6, -28, 14, -26, 34, -32, 48, -43, 38, -46, 26, -40, 20, -32, 16, -46, 22, -62), ...bow(29, -57, 3.6, 3.6, 0.6, 1.6),
      ...spots(14, -62), ...frill(-4, -49, 9, 9, 4.6 * k, 6, 0.8, 1.1), ...spots(-20, -50),
    ],
    shade: (s, cut) => {
      s.blob('', spots(-62, -40, -52, -54, -20, -60, 20, -60, 54, -52, 66, -38, 54, -24, 20, -16, -20, -16, -52, -24));
      s.box('', -0.12, -0.76, 0.32, 0.2, [0.06, 0.06, 0, 0]);
      s.line('', 0.036, ...spots(6, -74, 6, -92, 18, -92));
      for (const y of [-54, -26]) s.ball('', -0.7, y / 100, 0.035, 0.14);
      s.box('', -0.7, -0.44, 0.12, 0.08);
      s.poly('', spots(-60, -44, -74, -66, -44, -56));
      for (const x of [-30, -4, 22]) {
        cut.disc('', x / 100, -0.38, 0.068);
        s.line('', 0.013, ...spots(x - 6, -38, x + 6, -38));
      }
      for (const [x, y, r] of [[80, -60, 3], [88, -72, 4.4], [78, -84, 2.4]]) cut.disc('', x / 100, y / 100, r / 100);
    },
  },
  { // A man under an umbrella casts a mushroom
    base: 0.7,
    wire: (k) => [
      ...spots(-18, -1, -8, -2, -7, -20, -10, -40, -7, -54), ...bow(0, -66, 8, 9, 0.35, 1.2), ...spots(4, -54, 13, -46, 20, -56, 20, -80, 21, -119, 37, -113, 54, -100, 64, -83),
      ...[55.5, 38.5, 21.5, 4.5, -12.5].flatMap((x) => bow(x, -83, 8.5, 6.5 * k, 0, -0.5)), ...spots(-13, -100, 3, -113, 20, -120, 23, -96, 23, -60, 24, -44), ...bow(19, -41, 5 * k, 5 * k, 0, 0.55), ...spots(4, -40, 2, -24, 3, -2, 13, -1),
    ],
    shade: (s, cut) => {
      s.blob('', spots(-10, -64, 16, -64, 17, -34, 26, -4, 4, 0, -20, -4, -12, -34));
      s.form('', (c) => {
        c.moveTo(-0.52, -0.6);
        c.bezierCurveTo(-0.5, -1.28, 0.58, -1.28, 0.6, -0.6);
        c.quadraticCurveTo(0.04, -0.46, -0.52, -0.6);
      });
      s.blob('', spots(-14, -48, 4, -44, 18, -48, 24, -36, 4, -32, -20, -36));
      for (const [x, y, r] of [[-26, -80, 8], [4, -96, 9], [34, -82, 9], [6, -70, 5], [-8, -106, 3], [46, -66, 3.4], [-40, -66, 3]]) cut.disc('', x / 100, y / 100, r / 100, r / 118);
      s.limb('', spots(-40, -14, -40, -2), [0.03, 0.045]);
      s.form('', (c) => {
        c.moveTo(-0.56, -0.13);
        c.bezierCurveTo(-0.54, -0.34, -0.26, -0.34, -0.24, -0.13);
        c.closePath();
      });
      for (let i = 0; i < 7; i++) s.line('', 0.014, ...spots(34 + i * 4, 0, 32 + i * 5, -10 - (i % 3) * 5));
    },
  },
  { // An elephant casts a teapot
    base: 1.05,
    tall: 0.78,
    wire: (k) => [
      ...coil(-62, -22, 1, 5 * k, 0.2, 1.2), ...spots(-54, -8, -46, -16, -46, -34, -50, -50, -44, -66, -30, -74, -16, -72), ...bow(-14, -50, 15, 19, 0.78, 1.8), ...spots(8, -76, 30, -76, 48, -64, 54, -46), ...bow(60, -40, 3.4 * k, 4 * k, 0.6, 1.5), ...spots(53, -28, 52, -2, 44, -1, 34, -1, 35, -16, 28, -28, 12, -30, 2, -27, 2, -2, -6, -1, -18, -1, -17, -16, -22, -30, -34, -36, -40, -32), ...bow(-36, -54, 2.2, 2.2, 0.3, 1.3),
    ],
    shade: (s, cut) => {
      s.blob('', spots(-32, -46, -20, -66, 6, -72, 32, -64, 42, -42, 34, -14, 22, -3, -12, -3, -26, -14));
      s.limb('', spots(-24, -28, -46, -34, -52, -54, -66, -66), [0.1, 0.07, 0.045, 0.035]);
      s.curve('', 0.06, spots(34, -56, 58, -62, 62, -36, 38, -20));
      s.box('', -0.16, -0.755, 0.42, 0.055, 0.025);
      s.ball('', 0.05, -0.82, 0.055);
      cut.curve('', 0.018, spots(-22, -52, 4, -46, 32, -52));
      cut.curve('', 0.018, spots(-26, -24, 4, -16, 34, -24));
      for (const x of [-12, 4, 20]) cut.disc('', x / 100, -0.35, 0.034, 0.05);
      for (const x of [-74, -66]) s.curve('', 0.02, spots(x, -76, x + 4, -84, x - 1, -92, x + 3, -100));
    },
  },
  { // A rooster casts a great lizard
    base: 0.75,
    wire: (k) => [
      ...spots(52, -72, 41, -76, 36, -84, 34, -98, 28, -87, 24, -102, 18, -88, 10, -98, 12, -82, 6, -66, -6, -52, -20, -46, -32, -62, -34, -84, -48, -94), ...bow(-55, -87, 6 * k, 6 * k, 0.75, -0.2), ...spots(-46, -74, -40, -60, -62, -76), ...bow(-70, -68, 6 * k, 6 * k, 0.75, -0.2), ...spots(-54, -56, -38, -44, -62, -50, -62, -42, -40, -30, -22, -18, 0, -15, 20, -24, 32, -42, 36, -58), ...bow(40, -57, 3.4 * k, 5 * k, 0.6, -0.4), ...spots(38, -68, 52, -71, 34, -74), ...bow(29, -77, 2.4, 2.4, 0.1, 1.1),
      ...spots(18, -50, 6, -34, -12, -30, -16, -42, 0, -44, 4, -24, 3, -2, 14, -1, -6, -1, 5, -4, 10, -18, 15, -4, 26, -1, 9, -1),
    ],
    shade: (s, cut) => {
      s.limb('', spots(-10, -40, -40, -32, -66, -14, -90, -10), [0.17, 0.11, 0.05, 0.015]);
      s.blob('', spots(-22, -52, 4, -62, 20, -52, 20, -30, 2, -20, -20, -28));
      s.limb('', spots(8, -52, 20, -72, 24, -84), [0.13, 0.1, 0.09]);
      s.blob('', spots(14, -96, 32, -104, 54, -98, 66, -88, 62, -80, 40, -82, 20, -78));
      s.blob('', spots(22, -84, 40, -78, 58, -74, 56, -68, 36, -68, 20, -74));
      s.limb('', spots(20, -52, 32, -48, 36, -54), [0.035, 0.028, 0.02]);
      for (const x of [-10, 8]) {
        s.limb('', spots(x, -32, x + 10, -20, x + 2, -4), [0.11, 0.07, 0.045]);
        s.ball('', x / 100 + 0.07, -0.03, 0.09, 0.034);
      }
      for (let i = 0; i < 5; i++) cut.facet('', ...spots(38 + i * 5, -82, 43 + i * 5, -82, 40.5 + i * 5, -77));
      cut.disc('', 0.35, -0.94, 0.017);
    },
  },
  { // A flower in a pot casts a giraffe
    base: 0.6,
    wire: (k) => [
      ...spots(-18, -28, -14, -14, -11, -1, 0, -1, 12, -1, 15, -14, 19, -29, 0, -30, -20, -30, -8, -34, 1, -40, 3, -50, 20, -54, 34, -66, 20, -66, 6, -52, 0, -58, -16, -62, -30, -76, -14, -74, -2, -60, 1, -74),
      ...frill(1, -97, 14, 14, 8 * (0.6 + k * 0.4), 7, 0.25), ...coil(1, -97, 9, 1.5, 0.25, 2),
    ],
    shade: (s, cut) => {
      s.blob('', spots(-44, -52, -20, -60, 4, -62, 8, -46, -4, -38, -36, -38));
      s.limb('', spots(-2, -52, 12, -80, 24, -112), [0.1, 0.06, 0.045]);
      s.blob('', spots(16, -122, 28, -126, 44, -116, 50, -110, 44, -106, 26, -108));
      s.limb('', spots(20, -122, 17, -133), [0.012, 0.018]);
      s.limb('', spots(26, -124, 25, -134), [0.012, 0.018]);
      s.poly('', spots(16, -121, 4, -125, 14, -115));
      for (const [x, foot] of [[-40, -44], [-30, -28], [-8, -10], [0, 4]]) s.limb('', spots(x, -46, foot - 1, -22, foot, -2), [0.05, 0.028, 0.026]);
      s.limb('', spots(-44, -50, -54, -40, -53, -26), [0.015, 0.012, 0.025]);
      for (const [x, y, r] of [[-34, -50, 4], [-22, -47, 3.6], [-24, -55, 3], [-10, -53, 4], [2, -58, 3.4], [6, -70, 3], [12, -78, 2.6], [13, -90, 2.4], [19, -98, 2], [-12, -44, 2.6]]) cut.poly('', spots(x - r, y, x - r * 0.3, y - r, x + r, y - r * 0.4, x + r * 0.6, y + r * 0.8, x - r * 0.5, y + r), 0);
      cut.disc('', 0.32, -1.17, 0.012);
    },
  },
];

/** One bent wire. It is laid down from start to end in short pieces, so it crosses over itself with a dark edge. */
function drawWire(pen: Pen, points: readonly Dot[], width: number, color: string) {
  const { ctx, look, pixel } = pen;
  const w = Math.max(width, 2.2 / pixel);
  const rim = Math.max(0.35 * w, 0.9 / pixel);
  const fine = pixel > 130 ? 5 : pixel > 60 ? 3 : 2;
  const path = sampleLimb(points, [0], fine);
  const piece = fine * 2;
  const stroke = (from: number, to: number, paint: string, thick: number, shift: number, cap: CanvasLineCap) => {
    ctx.strokeStyle = paint;
    ctx.lineWidth = thick;
    ctx.lineCap = cap;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (let i = from; i <= to; i++) ctx.lineTo(path[i][0] - shift, path[i][1] - shift * 1.1);
    ctx.stroke();
  };
  const [edge, shine] = [deep(look, color, 0.7), light(look, color, 0.72)];
  const end = path.length - 1;
  for (let from = 0; from < end; from += piece) {
    const to = Math.min(end, from + piece);
    const cap = from === 0 || to === end ? 'round' : 'butt';
    stroke(from, to, edge, w + rim, 0, cap);
    stroke(Math.max(0, from - 1), to, color, w, 0, 'round');
    if (w * pixel > 2.6) stroke(Math.max(0, from - 1), to, shine, w * 0.3, w * 0.17, 'round');
  }
}

const OAK = 32;

// scheme-mode: semantic — bg for the wall, foregrounds for wire, wood and shadows
export const bentWireFigures: PatternGenerator = {
  name: 'bent-wire-figures',
  displayName: 'Bent Wire Figures',
  description:
    'Figures bent from one single piece of wire: a cyclist, a lion, a string quartet, a nose, a diver. They stand on wood blocks or hang, and their shadows tell another story: a cat casts a tiger, a rooster a giant lizard.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const figureSize = getParam(options, paramDefs, 'figureSize');
    const bending = getParam(options, paramDefs, 'bending');
    const shadowPlay = getParam(options, paramDefs, 'shadowPlay');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.76, 64);
    const [slideX, slideY, firstKind, firstHue, stepRoll] = rolls(forkRand(rand), 5);
    // Steps that share no factor with the number of figures, so every one gets its turn
    const stride = pick([2, 4, 7, 8, 11, 13], stepRoll);
    const placeAt = forkPlaces(rand);
    const smallAt = forkPlaces(rand);
    const bitAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.005);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1, 0.9];
    const [offX, offY] = [(slideX - 0.5) * across, 0.38 + (slideY - 0.5) * 0.12];
    const colors = single ? [look.brights[0], ink, look.brights[1]] : look.brights;
    const wood = single ? lerpColor(ink, pale, 0.5) : lerpColor(near(look, OAK, 0.52), near(look, OAK, 0.7), 0.5);
    const metals = [near(look, 22, night ? 0.66 : 0.4), near(look, 46, 0.62), lerpColor(pale, ink, 0.42), ...colors];
    const reach = halfX + 0.1;

    /** The light comes from the lower left, so shadows are larger and slip up to the right. */
    const cast = (x: number, floor: number, size: number, kind: number, story: boolean, mirror: boolean, points: readonly Dot[], shade: string, wall: string, lift: number) => {
      const grown = size * (1 + shadowPlay * 0.24);
      pen.at(x + 0.03 + shadowPlay * 0.13, floor - lift, grown, (area) => {
        const [shadow, cut] = [new Pen(ctx, look, area.pixel, 0, shade), new Pen(ctx, look, area.pixel, 0, wall)];
        if (story) FIGURES[kind].shade(shadow, cut);
        else shadow.curve(shade, 0.045, points);
      }, 0, mirror);
    };

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const floor = offY + row * down;
      const top = floor - down + 0.06;
      const hue = colors[wrap(row + Math.floor(firstHue * 7), colors.length)];
      const wall = night ? toned(look, lerpColor(bg, hue, 0.36), 0.2) : lerpColor(bg, single ? ink : hue, single ? 0.1 : 0.3);
      const lit = night ? light(look, wall, 0.2) : lerpColor(wall, lerpColor(bg, pale, 0.5), 0.66);
      const shade = night ? toned(look, lerpColor(wall, ink, 0.6), 0.05) : lerpColor(wall, single ? ink : lerpColor(hue, ink, 0.5), 0.2 + shadowPlay * 0.3);
      pen.flat(wall, -reach, top, reach * 2, down);
      const shift = offX + wrap(row, 2) * across * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const cells = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        const [mirror, block, metal, size, tell, step, grain] = rolls(placeAt(row, col), 7);
        const kind = wrap((col + row * 4) * stride + Math.floor(firstKind * FIGURES.length), FIGURES.length);
        return { col, x: shift + col * across + (step - 0.5) * 0.05, kind, mirror: mirror < 0.5, block, metal, size: 0.55 * figureSize * (0.95 + size * 0.1) * (FIGURES[kind].size ?? 1), tell, grain };
      });
      pen.clip((c) => c.rect(-reach, top, reach * 2, down), () => {
        for (const { x } of cells) {
          pen.at(x + 0.06, floor - 0.4, 1, () => {
            const glow = ctx.createRadialGradient(0, 0, 0.1, 0, 0, 0.52);
            glow.addColorStop(0, lit);
            glow.addColorStop(0.72, lit);
            glow.addColorStop(1, withAlpha(lit, 0));
            ctx.fillStyle = glow;
            ctx.fillRect(-0.55, -0.55, 1.1, 1.1);
          });
        }
      });
      // The shelf, with an edge and pegs under it
      const board = night ? deep(look, wood, 0.35) : wood;
      const readable = (roll: number) => {
        const list = [pick(metals, roll), ...colors, ...metals, ink, pale];
        return distinct(lit, [...list.filter((color) => contrastRatio(color, shade) > 1.5), ...list], 95);
      };
      const items = cells.map((cell) => {
        const { x, kind, mirror, metal, size, tell, block, col } = cell;
        const figure = FIGURES[kind];
        const [there, pickRoll, tint, story, dx, flip] = rolls(smallAt(row, col), 6);
        const color = readable(metal);
        const points = figure.wire(bending);
        const high = figure.hangs ? 0 : (figure.tall ? 0.1 : 0.05) + block * 0.07;
        const air = figure.hangs ? 0.2 : 0;
        const small = !figure.hangs && figure.tall && there < 0.8 ? { kind: pick([5, 6, 10], pickRoll), color: readable(tint), story: story < shadowPlay * 1.15 - 0.1, x: x - 0.16 + (dx - 0.5) * 0.12, flip: flip < 0.5 } : undefined;
        return { ...cell, figure, color, points, high, air, small, story: tell < shadowPlay * 1.25 - 0.1, x, kind, mirror, size };
      });
      ctx.save();
      ctx.beginPath();
      ctx.rect(-reach, top, reach * 2, down);
      ctx.clip();
      for (const { x, figure, size, high, air, story, kind, mirror, points, small } of items) {
        const [w, dx] = [figure.base * size * 0.5, 0.03 + shadowPlay * 0.13];
        if (!figure.hangs) pen.facet(shade, [x - w, floor], [x - w + dx, floor - high - 0.03], [x + w + dx, floor - high - 0.03], [x + w + dx, floor]);
        cast(x, floor - high - air, size, kind, story, mirror, points, shade, lit, 0.02 + shadowPlay * 0.02);
        if (small) cast(small.x, floor - 0.6, 0.26 * figureSize, small.kind, small.story, small.flip, FIGURES[small.kind].wire(bending), shade, lit, 0.02);
      }
      ctx.restore();
      pen.flat(board, -reach, floor, reach * 2, 0.046);
      pen.flat(light(look, board, 0.3), -reach, floor - 0.004, reach * 2, 0.012);
      pen.flat(deep(look, board, 0.4), -reach, floor + 0.04, reach * 2, 0.022);
      for (let i = Math.floor(-reach / 0.37) - 1; i * 0.37 < reach; i++) {
        const [a, b] = rolls(bitAt(row, i, 9), 2);
        pen.line(deep(look, board, 0.22), 0.004, [(i + a) * 0.37, floor + 0.02], [(i + a) * 0.37 + 0.1 + b * 0.16, floor + 0.022]);
      }

      const thread = lerpColor(lit, night ? pale : ink, 0.62);
      const hang = (x: number, y: number, size: number, points: readonly Dot[], mirror: boolean, balance: number) => {
        const turn = mirror ? -1 : 1;
        for (const at of [0.22, balance]) {
          const near = points.reduce((best, point) => (Math.abs(point[0] - at + 0.1) < Math.abs(best[0] - at + 0.1) - 0.02 || (Math.abs(point[0] - best[0]) <= 0.03 && point[1] < best[1]) ? point : best));
          pen.line(thread, 0.0035, [x, top + 0.02], [x + near[0] * size * turn, y + near[1] * size]);
        }
        pen.arc(ink, 0.008, x, top + 0.014, 0.012, 0, TAU);
      };
      for (const { x, figure, size, high, air, mirror, points, color, small, grain, col } of items) {
        const w = figure.base * size * 0.5;
        if (!figure.hangs) {
          const tone = deep(look, light(look, wood, 0.24), wrap(col, 3) * 0.12);
          pen.box(tone, x - w, floor - high, w * 2, high, 0.008);
          pen.flat(light(look, tone, 0.45), x - w, floor - high, w * 2, 0.018, 0.006);
          pen.clip((c) => c.rect(x - w, floor - high + 0.02, w * 2, high - 0.02), () => {
            for (const k of [0, 1, 2]) pen.curve(deep(look, tone, 0.25), 0.0045, [[x - w, floor - high * (0.2 + k * 0.24)], [x + (grain - 0.5) * w, floor - high * (0.2 + k * 0.24 + 0.12 * grain)], [x + w, floor - high * (0.16 + k * 0.26)]]);
          });
        } else hang(x, floor - air, size, points, mirror, -0.2);
        pen.at(x, floor - high - air - 0.004, size, (body) => {
          if (!figure.hangs) for (const end of [points[0], points[points.length - 1]]) if (end[1] > -0.03) body.ball(ink, end[0], -0.004, 0.018, 0.012);
          drawWire(body, points, 0.021, color);
        }, 0, mirror, 0.012);
        if (small) {
          const tiny = FIGURES[small.kind].wire(bending);
          hang(small.x, floor - 0.6, 0.26 * figureSize, tiny, small.flip, -0.2);
          pen.at(small.x, floor - 0.6, 0.26 * figureSize, (body) => drawWire(body, tiny, 0.03, small.color), 0, small.flip, 0.012);
        }
      }
      // Things that lie about between the figures
      for (const { col } of items) {
        const [what, dx, tint, turn] = rolls(bitAt(row, col), 4);
        const x = shift + (col + 0.5) * across + (dx - 0.5) * 0.08;
        const color = distinct(wall, [pick(metals, tint), ...metals], 80);
        pen.at(x, floor, 0.16, (bit) => {
          if (what < 0.36) {
            // A reel of wire
            bit.box(deep(look, wood, 0.1), -0.3, -0.62, 0.6, 0.62, 0.05);
            for (let i = 0; i < 6; i++) bit.box(color, -0.23, -0.55 + i * 0.082, 0.46, 0.082, 0.04, 0.02);
            for (const y of [-0.66, -0.07]) bit.box(light(look, wood, 0.25), -0.36, y, 0.72, 0.09, 0.03);
            bit.curve(deep(look, color, 0.6), 0.07, [[0.22, -0.2], [0.42, -0.12], [0.5, -0.32], [0.66, -0.2]]);
            bit.curve(color, 0.045, [[0.22, -0.2], [0.42, -0.12], [0.5, -0.32], [0.66, -0.2]]);
          } else if (what < 0.62) {
            // Pliers, standing open
            for (const side of [-1, 1]) {
              bit.limb(color, [[side * 0.03, -0.52], [side * 0.24, -0.34], [side * 0.2, -0.05]], [0.05, 0.07, 0.06], 0.03);
              bit.poly(lerpColor(pale, ink, 0.4), [[side * -0.05, -0.5], [side * -0.13, -0.68], [side * -0.03, -0.92], [side * 0.07, -0.66], [side * 0.08, -0.5]], 0.03);
            }
            bit.ball(lerpColor(pale, ink, 0.25), 0, -0.52, 0.07, 0.07, 0, 0.03);
          } else {
            // A curl that was cut off
            const curl = spring(-38, -18, 26, -18, 8, 3 + Math.floor(turn * 3));
            drawWire(bit, [...curl, [0.42, -0.02], [0.6, -0.03]], 0.05, color);
          }
        }, 0, turn < 0.5, 0.03);
      }
    }
    ctx.restore();
  },
};
