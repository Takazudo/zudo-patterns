import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pebbleSize', label: 'Pebble Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'painting', label: 'Painting (bare stones to a full paint box)', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'tide', label: 'Tide (far out to high)', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.65 }),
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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.96, 0.76, 0.6, 0.86, 0.68]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e', '#cfc6bd'] : tones([0.08, 0.3, 0.02, 0.4, 0.18, 0.5]),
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
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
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
      ctx.fillStyle = color.startsWith('#') ? deep(look, color, 0.72) : look.ink;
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

// ── Stones. Each form tells how far its edge is at ten even angles, from the right and clockwise. ─────────

const FORMS = {
  round: [1, 0.98, 0.94, 0.94, 0.98, 1, 0.97, 0.93, 0.94, 0.98],
  oval: [1.14, 1, 0.82, 0.8, 0.96, 1.12, 1.02, 0.82, 0.8, 0.98],
  egg: [1.12, 1, 0.84, 0.76, 0.84, 0.94, 0.86, 0.78, 0.86, 1.02],
  bean: [1.08, 1.02, 0.9, 0.86, 1, 1.12, 1.0, 0.78, 0.7, 0.92],
  long: [1.3, 1.04, 0.68, 0.64, 0.92, 1.28, 1, 0.68, 0.64, 0.94],
  block: [0.96, 1.06, 0.94, 0.94, 1.06, 0.96, 1.06, 0.92, 0.94, 1.08],
  wedge: [0.92, 1.1, 0.9, 0.86, 1.08, 0.9, 0.86, 0.98, 1.02, 0.88],
} as const;
type Form = keyof typeof FORMS;
const PLAIN: readonly Form[] = ['oval', 'round', 'bean', 'long', 'egg', 'block', 'wedge'];
const outline = (form: Form, own: number, by = 1) => (c: Ctx) =>
  traceSmooth(c, FORMS[form].map((r, i) => polar(r * by * (1 + (((i * 0.755 + own) % 1) - 0.5) * 0.07), (i / 10) * TAU)));

interface Brush {
  pen: Pen;
  own: readonly number[];
  color: (index: number) => string;
  /** A paint from the box: hue and brightness */
  p: (hue: number, level: number) => string;
  white: string;
  black: string;
}
interface Motif {
  form: Form;
  draw: (brush: Brush) => void;
}
const eyes = (pen: Pen, color: string, x: number, y: number, gap: number, r = 0.07) => {
  for (const side of [-1, 1]) pen.disc(color, x + side * gap, y, r, r * 1.2);
};
const smile = (pen: Pen, color: string, x: number, y: number, r: number, wide = 0.055) => pen.arc(color, wide, x, y, r, 0.15 * Math.PI, 0.85 * Math.PI);
const asleep = (pen: Pen, color: string, x: number, y: number, gap: number, r = 0.1) => {
  for (const side of [-1, 1]) pen.arc(color, 0.05, x + side * gap, y, r, 0.12 * Math.PI, 0.88 * Math.PI);
};

/** Painted on a stone with a radius of one. Strokes run over the edge of the paint, never over that of the stone */
const MOTIFS: readonly Motif[] = [
  {
    // A fox asleep
    form: 'oval',
    draw: ({ pen, p, white, black }) => {
      const fur = p(22, 0.52);
      pen.ball(fur, 0, 0, 0.98, 0.74);
      pen.limb(fur, [[0.72, -0.2], [0.8, 0.36], [0.3, 0.6], [-0.2, 0.56]], [0.12, 0.2, 0.2, 0.12]);
      pen.limb(white, [[0.08, 0.6], [-0.28, 0.54]], [0.17, 0.05], 0);
      pen.curve(deep(pen.look, fur, 0.35), 0.05, [[0.66, -0.3], [0.2, -0.56], [-0.3, -0.52]]);
      for (const x of [-0.72, -0.2]) pen.poly(fur, [[x - 0.16, -0.16], [x + (x < -0.5 ? -0.08 : 0.08), -0.54], [x + 0.16, -0.18]]);
      pen.blob(fur, [[-0.84, -0.12], [-0.46, -0.28], [-0.06, -0.12], [-0.2, 0.2], [-0.46, 0.4], [-0.72, 0.2]]);
      pen.blob(white, [[-0.8, 0.04], [-0.58, 0.1], [-0.46, 0.24], [-0.34, 0.1], [-0.12, 0.04], [-0.24, 0.24], [-0.46, 0.38], [-0.68, 0.24]], 0);
      asleep(pen, black, -0.46, -0.02, 0.18);
      pen.disc(black, -0.46, 0.34, 0.07, 0.055);
    },
  },
  {
    // A house
    form: 'block',
    draw: ({ pen, color, white, p }) => {
      pen.box(white, -0.62, -0.2, 1.24, 0.98, 0.04);
      pen.poly(color(0), [[-0.86, -0.18], [-0.3, -0.8], [0.34, -0.8], [0.86, -0.18]]);
      for (const y of [-0.62, -0.44, -0.28]) for (let i = 0; i < 5; i++) pen.arc(light(pen.look, color(0), 0.4), 0.035, -0.44 + i * 0.22 + (y === -0.44 ? 0.1 : 0), y, 0.09, 0, Math.PI);
      pen.box(color(1), -0.16, 0.22, 0.34, 0.6, [0.17, 0.17, 0, 0], 0.04);
      pen.disc(white, 0.1, 0.52, 0.035);
      for (const x of [-0.5, 0.26]) {
        pen.box(p(50, 0.86), x, -0.02, 0.26, 0.28, 0.02, 0.04);
        pen.line(white, 0.04, [x + 0.13, 0], [x + 0.13, 0.24]);
        pen.line(p(120, 0.45), 0.09, [x - 0.02, 0.34], [x + 0.28, 0.34]);
        for (const d of [0.02, 0.13, 0.24]) pen.disc(p(350, 0.52), x + d, 0.3, 0.045);
      }
    },
  },
  {
    // A fried egg
    form: 'bean',
    draw: ({ pen, p, white }) => {
      pen.blob(white, [[0.82, 0.04], [0.56, 0.46], [0.16, 0.42], [-0.22, 0.62], [-0.74, 0.38], [-0.84, -0.08], [-0.46, -0.44], [-0.06, -0.36], [0.36, -0.5], [0.74, -0.34]]);
      pen.ball(p(44, 0.74), -0.06, 0, 0.34, 0.33);
      pen.disc(light(pen.look, p(48, 0.84), 0.6), -0.17, -0.12, 0.09, 0.07, -0.5);
    },
  },
  {
    // This one did not want to be painted
    form: 'round',
    draw: ({ pen, color, white, black }) => {
      pen.ball(color(0), 0, 0, 0.88, 0.84);
      const line = distinct(color(0), [black, white], 80);
      for (const side of [-1, 1]) {
        pen.line(line, 0.12, [side * 0.58, -0.4], [side * 0.16, -0.18]);
        pen.ball(white, side * 0.32, -0.02, 0.17, 0.15, 0, 0.04);
        pen.disc(black, side * 0.28, 0, 0.07);
      }
      pen.arc(line, 0.08, 0, 0.62, 0.3, 1.18 * Math.PI, 1.82 * Math.PI);
    },
  },
  {
    // A small sea with a boat
    form: 'oval',
    draw: ({ pen, p, white, color }) => {
      pen.flat(p(200, 0.76), -1.3, -1, 2.6, 1.2);
      pen.disc(p(48, 0.84), 0.58, -0.42, 0.18);
      pen.line(p(28, 0.32), 0.05, [-0.12, 0.2], [-0.12, -0.64]);
      pen.poly(white, [[-0.06, -0.6], [0.42, 0.06], [-0.06, 0.06]], 0.04);
      pen.poly(color(1), [[-0.18, -0.5], [-0.5, 0.06], [-0.18, 0.06]], 0.04);
      pen.poly(color(0), [[-0.58, 0.12], [0.5, 0.12], [0.3, 0.4], [-0.4, 0.4]], 0.04);
      for (const [y, tone, shift] of [[0.36, p(210, 0.44), 0], [0.6, p(215, 0.32), 0.16]] as const) pen.form(tone, (c) => {
        c.moveTo(-1.4, 1.2);
        c.lineTo(-1.4 + shift, y);
        for (let i = 0; i < 8; i++) c.arc(-1.2 + shift + i * 0.36, y, 0.18, Math.PI, 0, true);
        c.lineTo(1.6, 1.2);
        c.closePath();
      }, 0.03);
    },
  },
  {
    // A ladybird
    form: 'round',
    draw: ({ pen, p, white, black }) => {
      pen.ball(p(4, 0.44), 0.12, 0, 0.8, 0.82);
      pen.form(black, (c) => c.arc(0, 0, 0.92, 0.72 * Math.PI, 1.28 * Math.PI), 0);
      pen.line(black, 0.06, [-0.56, 0], [0.9, 0]);
      for (const [x, y, r] of [[-0.18, -0.42, 0.14], [0.36, -0.42, 0.15], [-0.18, 0.42, 0.14], [0.36, 0.42, 0.15], [0.66, -0.14, 0.09], [0.66, 0.16, 0.09]]) pen.disc(black, x, y, r);
      for (const y of [-0.24, 0.24]) {
        pen.disc(white, -0.72, y, 0.11);
        pen.disc(black, -0.74, y, 0.055);
      }
    },
  },
  {
    // A cactus that needs no water
    form: 'egg',
    draw: ({ pen, p, white, color }) => {
      pen.at(0.02, 0, 1, (pot) => {
        const green = p(140, 0.42);
        pot.limb(green, [[-0.12, 0.16], [-0.5, 0.06], [-0.5, -0.24]], [0.1, 0.11, 0.1]);
        pot.limb(green, [[0.1, 0.02], [0.44, -0.08], [0.46, -0.34]], [0.1, 0.11, 0.1]);
        pot.limb(green, [[0, 0.36], [0, -0.42]], [0.24, 0.22]);
        for (const [x, y] of [[-0.1, -0.4], [0.08, -0.22], [-0.08, -0.02], [0.1, 0.14], [-0.5, -0.12], [0.46, -0.2], [0.02, -0.56]] as Dot[]) pot.line(white, 0.04, [x - 0.04, y - 0.05], [x + 0.03, y + 0.03]);
        for (let i = 0; i < 5; i++) pot.disc(p(345, 0.6), ...polar(0.1, (i / 5) * TAU, 0.06, -0.66), 0.075);
        pot.poly(color(0), [[-0.34, 0.3], [0.34, 0.3], [0.25, 0.74], [-0.25, 0.74]]);
        pot.line(light(pot.look, color(0), 0.5), 0.07, [-0.28, 0.46], [0.28, 0.46]);
      });
    },
  },
  {
    // A fish in all its scales
    form: 'long',
    draw: ({ pen, color, white, black }) => {
      pen.poly(color(1), [[0.6, 0], [1.16, -0.36], [1.02, 0], [1.16, 0.36]]);
      pen.ball(color(0), -0.16, 0, 0.92, 0.54);
      pen.clip((c) => c.ellipse(-0.16, 0, 0.92, 0.54, 0, 0, TAU), () => {
        for (let i = 0; i < 6; i++) for (let k = 0; k < 6; k++) pen.arc(light(pen.look, color(0), 0.5), 0.045, -0.24 + i * 0.2 + (k % 2) * 0.1, -0.44 + k * 0.18, 0.11, -1.4, 1.4);
        pen.form(light(pen.look, color(0), 0.62), (c) => c.ellipse(-1.06, 0, 0.62, 0.8, 0, 0, TAU), 0.03);
      });
      pen.disc(white, -0.72, -0.12, 0.12);
      pen.disc(black, -0.74, -0.12, 0.065);
      pen.arc(black, 0.045, -1.0, 0.1, 0.16, 0.1, 1.2);
      pen.blob(color(1), [[-0.1, 0.06], [0.2, 0.02], [0.1, 0.26]], 0.03);
    },
  },
  {
    // An owl
    form: 'egg',
    draw: ({ pen, p, white, black }) => pen.at(0, 0, 1, (owl) => {
      const down = p(28, 0.38);
      owl.ball(down, 0, 0.02, 0.72, 0.78);
      for (const side of [-1, 1]) owl.poly(down, [[side * 0.6, -0.36], [side * 0.56, -0.86], [side * 0.14, -0.62]]);
      owl.ball(light(owl.look, down, 0.6), 0, 0.34, 0.46, 0.42, 0, 0.03);
      for (let k = 0; k < 3; k++) for (let i = 0; i < 3 - (k % 2); i++) owl.arc(down, 0.05, -0.2 + i * 0.2 + (k % 2) * 0.1, 0.2 + k * 0.15, 0.08, 0.1, Math.PI - 0.1);
      for (const side of [-1, 1]) {
        owl.ball(white, side * 0.27, -0.24, 0.25, 0.25, 0, 0.04);
        owl.disc(p(45, 0.7), side * 0.25, -0.24, 0.16);
        owl.disc(black, side * 0.24, -0.24, 0.09);
        owl.limb(deep(owl.look, down, 0.3), [[side * 0.66, 0], [side * 0.6, 0.5]], [0.12, 0.05], 0.03);
      }
      owl.poly(p(35, 0.62), [[-0.08, -0.12], [0.08, -0.12], [0, 0.08]], 0.03);
    }),
  },
  {
    // A slice of melon
    form: 'wedge',
    draw: ({ pen, p, white, black }) => {
      const wedge = (by: number) => (c: Ctx) => {
        c.moveTo(0, -0.84 * by);
        c.quadraticCurveTo(0.5 * by, -0.1, 0.88 * by, 0.44 * by);
        c.quadraticCurveTo(0, 1.04 * by, -0.88 * by, 0.44 * by);
        c.quadraticCurveTo(-0.5 * by, -0.1, 0, -0.84 * by);
      };
      pen.form(p(130, 0.36), wedge(1.02));
      pen.form(light(pen.look, p(110, 0.6), 0.6), wedge(0.88), 0);
      pen.form(p(355, 0.48), wedge(0.76), 0);
      for (const [x, y] of [[0, -0.28], [-0.2, 0.02], [0.2, 0.04], [0, 0.3], [-0.36, 0.3], [0.36, 0.3]] as Dot[]) pen.disc(black, x, y, 0.04, 0.07);
      pen.disc(white, 0.1, -0.1, 0.03);
    },
  },
  {
    // A hedgehog
    form: 'oval',
    draw: ({ pen, p, black }) => {
      const face = light(pen.look, p(35, 0.7), 0.35);
      const spikes = p(24, 0.3);
      pen.limb(face, [[-0.2, 0.2], [-0.62, 0.22], [-0.92, 0.3]], [0.36, 0.22, 0.05]);
      pen.poly(spikes, Array.from({ length: 27 }, (_, i): Dot => {
        const angle = -Math.PI * 0.78 + (i / 26) * Math.PI * 1.24;
        return [0.16 + Math.cos(angle) * (i % 2 ? 0.86 : 0.7), 0.1 + Math.sin(angle) * (i % 2 ? 0.76 : 0.6)];
      }).concat([[-0.24, 0.5], [-0.34, 0.1]]));
      for (let i = 0; i < 14; i++) {
        const [x, y] = [-0.14 + ((i * 0.755) % 1) * 0.76, -0.36 + ((i * 0.57) % 1) * 0.76];
        pen.line(light(pen.look, spikes, 0.4), 0.04, [x, y], [x + 0.1, y - 0.1]);
      }
      pen.disc(black, -0.92, 0.28, 0.075);
      pen.disc(black, -0.54, 0.12, 0.06, 0.08);
      smile(pen, black, -0.64, 0.24, 0.12, 0.04);
    },
  },
  {
    // Toadstools
    form: 'egg',
    draw: ({ pen, p, white }) => {
      for (const [x, y, s] of [[0.36, 0.2, 0.62], [-0.2, 0, 1]]) pen.at(x, y, s, (cap) => {
        cap.limb(light(cap.look, p(45, 0.8), 0.6), [[0, 0], [0.02, 0.66]], [0.14, 0.19]);
        cap.form(p(2, 0.44), (c) => {
          c.moveTo(-0.6, 0.06);
          c.bezierCurveTo(-0.52, -0.84, 0.52, -0.84, 0.6, 0.06);
          c.quadraticCurveTo(0, 0.22, -0.6, 0.06);
        });
        for (const [dx, dy, r] of [[-0.28, -0.12, 0.1], [0.05, -0.38, 0.11], [0.3, -0.1, 0.09], [0, -0.04, 0.07]]) cap.disc(white, dx, dy, r);
      });
      for (const x of [-0.62, -0.5, 0.02, 0.14, 0.6]) pen.line(p(120, 0.48), 0.05, [x, 0.7], [x + 0.05, 0.48]);
    },
  },
  {
    // A rainbow between two clouds
    form: 'block',
    draw: ({ pen, p, white }) => {
      pen.ball(p(205, 0.62), 0, 0, 0.92, 0.88);
      [2, 28, 50, 130, 215, 285].forEach((hue, i) => pen.arc(p(hue, [0.48, 0.6, 0.78, 0.5, 0.36, 0.42][i]), 0.1, 0, 0.3, 0.78 - i * 0.095, Math.PI, TAU));
      for (const x of [-0.52, 0.52]) for (const [dx, dy, r] of [[-0.16, 0.04, 0.14], [0, -0.06, 0.18], [0.17, 0.04, 0.13]]) pen.disc(white, x + dx, 0.34 + dy, r);
    },
  },
  {
    // The sun
    form: 'round',
    draw: ({ pen, p, black }) => {
      for (let i = 0; i < 12; i++) pen.limb(p(i % 2 ? 22 : 42, i % 2 ? 0.56 : 0.72), [polar(0.5, (i / 12) * TAU), polar(0.84, (i / 12) * TAU + 0.12)], [0.12, 0.03], 0.03);
      pen.ball(p(48, 0.8), 0, 0, 0.52, 0.52);
      eyes(pen, black, 0, -0.06, 0.18, 0.06);
      for (const x of [-0.3, 0.3]) pen.disc(p(8, 0.6), x, 0.1, 0.09, 0.06);
      smile(pen, black, 0, 0.04, 0.2);
    },
  },
  {
    // A whale
    form: 'bean',
    draw: ({ pen, p, white, black }) => {
      const blue = p(212, 0.42);
      pen.limb(blue, [[-0.5, 0.12], [0, 0.14], [0.52, 0.04], [0.8, -0.26]], [0.42, 0.44, 0.2, 0.08]);
      for (const side of [-1, 1]) pen.blob(blue, [[0.8, -0.24], [0.8 + side * 0.22, -0.5], [0.8 + side * 0.26, -0.3]]);
      pen.clip((c) => c.rect(-1, 0.24, 1.6, 0.4), () => pen.limb(light(pen.look, blue, 0.7), [[-0.6, 0.36], [-0.1, 0.42], [0.3, 0.32]], [0.18, 0.18, 0.05], 0));
      for (const x of [-0.6, -0.42, -0.24, -0.06]) pen.line(blue, 0.035, [x, 0.28], [x + 0.05, 0.52]);
      pen.disc(white, -0.54, 0.02, 0.09);
      pen.disc(black, -0.56, 0.02, 0.05);
      for (const side of [-1, 1]) pen.curve(white, 0.07, [[-0.22, -0.34], [-0.22 + side * 0.08, -0.58], [-0.22 + side * 0.26, -0.5]]);
    },
  },
  {
    // A penguin, a little cold
    form: 'egg',
    draw: ({ pen, p, white, black, color }) => {
      const coat = lerpColor(black, p(215, 0.3), 0.4);
      pen.ball(coat, 0, 0, 0.66, 0.84);
      pen.ball(white, 0, 0.2, 0.44, 0.56, 0, 0);
      for (const side of [-1, 1]) {
        pen.disc(white, side * 0.18, -0.32, 0.22, 0.22);
        pen.limb(coat, [[side * 0.58, -0.04], [side * 0.72, 0.36]], [0.12, 0.06]);
        pen.ball(p(35, 0.62), side * 0.22, 0.78, 0.18, 0.07, 0, 0.03);
      }
      eyes(pen, black, 0, -0.34, 0.18, 0.06);
      pen.poly(p(35, 0.62), [[-0.1, -0.22], [0.1, -0.22], [0, -0.06]], 0.03);
      pen.limb(color(0), [[-0.5, 0.04], [0, 0.14], [0.5, 0.04]], [0.09, 0.1, 0.09], 0.035);
      pen.limb(color(0), [[0.26, 0.12], [0.32, 0.46]], [0.09, 0.09], 0.035);
    },
  },
  {
    // Daisies
    form: 'round',
    draw: ({ pen, p, white }) => {
      pen.ball(p(150, 0.36), 0, 0, 0.9, 0.86);
      for (const [x, y, s] of [[-0.32, -0.26, 1], [0.38, 0.02, 1.1], [-0.22, 0.46, 0.8], [0.3, -0.56, 0.6], [0.32, 0.62, 0.5]]) {
        for (let i = 0; i < 8; i++) {
          const angle = (i / 8) * TAU + x;
          pen.disc(white, ...polar(0.18 * s, angle, x, y), 0.13 * s, 0.07 * s, angle);
        }
        pen.disc(p(46, 0.74), x, y, 0.1 * s);
      }
    },
  },
  {
    // A cat that will not be moved
    form: 'oval',
    draw: ({ pen, p, color, white, black }) => {
      const coat = lerpColor(black, white, 0.32);
      pen.ball(coat, 0.06, 0.02, 0.96, 0.72);
      for (const x of [0.2, 0.4, 0.6]) pen.curve(deep(pen.look, coat, 0.5), 0.07, [[x, -0.6], [x + 0.08, -0.38], [x + 0.04, -0.2]]);
      pen.limb(coat, [[0.86, 0.1], [0.66, 0.54], [0.06, 0.58]], [0.12, 0.13, 0.1]);
      for (const side of [-1, 1]) pen.poly(coat, [[-0.42 + side * 0.36, -0.14], [-0.42 + side * 0.36, -0.56], [-0.42 + side * 0.06, -0.32]]);
      pen.ball(coat, -0.42, 0.06, 0.42, 0.36);
      asleep(pen, white, -0.42, 0.02, 0.18);
      pen.facet(p(355, 0.62), [-0.48, 0.14], [-0.36, 0.14], [-0.42, 0.21]);
      for (const side of [-1, 1]) pen.line(white, 0.025, [-0.42 + side * 0.16, 0.2], [-0.42 + side * 0.42, 0.16]);
      pen.disc(color(0), 0, 0, 0);
    },
  },
  {
    // The night
    form: 'round',
    draw: ({ pen, p, white }) => {
      pen.ball(p(235, 0.2), 0, 0, 0.9, 0.88);
      pen.form(p(50, 0.86), (c) => {
        c.arc(-0.12, -0.08, 0.44, 0.3 * Math.PI, 1.5 * Math.PI);
        c.quadraticCurveTo(-0.32, 0.02, 0.14, 0.28);
        c.closePath();
      }, 0.03);
      for (const [x, y, r] of [[0.36, -0.4, 0.13], [0.52, 0.12, 0.1], [0.2, 0.56, 0.08], [0.1, -0.12, 0.07], [0.62, -0.16, 0.05], [-0.3, 0.62, 0.05]]) pen.facet(white, ...Array.from({ length: 8 }, (_, i) => polar(i % 2 ? r * 0.36 : r, (i / 8) * TAU, x, y)));
    },
  },
  {
    // A turtle, which knows about stones
    form: 'oval',
    draw: ({ pen, p, white, black }) => {
      const skin = p(95, 0.6);
      for (const [x, y] of [[-0.46, 0.52], [0.46, 0.52], [-0.46, -0.5], [0.46, -0.5]] as Dot[]) pen.ball(skin, x, y, 0.2, 0.13, x * y > 0 ? 0.7 : -0.7);
      pen.ball(skin, -0.86, 0, 0.23, 0.2);
      pen.ball(p(145, 0.4), 0.06, 0, 0.72, 0.56);
      const seam = light(pen.look, p(145, 0.4), 0.5);
      const hex = Array.from({ length: 6 }, (_, i) => polar(0.27, (i / 6) * TAU, 0.06, 0));
      pen.poly(p(75, 0.58), hex, 0.03);
      hex.forEach(([x, y], i) => pen.line(seam, 0.05, [x, y], [0.06 + Math.cos((i / 6) * TAU) * 0.68, Math.sin((i / 6) * TAU) * 0.53]));
      for (const y of [-0.08, 0.08]) pen.disc(black, -0.94, y, 0.035);
      pen.disc(white, 0.0, -0.06, 0.03);
    },
  },
  {
    // Somebody had a calm afternoon and many small dots
    form: 'round',
    draw: ({ pen, color, white }) => {
      pen.ball(deep(pen.look, color(0), 0.55), 0, 0, 0.9, 0.88);
      pen.disc(white, 0, 0, 0.12);
      [[0.25, 8, 0.07], [0.43, 12, 0.08], [0.62, 16, 0.085], [0.79, 24, 0.055]].forEach(([r, n, size], ring) => {
        for (let i = 0; i < n; i++) pen.disc(ring % 2 ? color(ring) : light(pen.look, color(ring + 1), 0.45), ...polar(r, ((i + (ring % 2) / 2) / n) * TAU), size);
      });
    },
  },
  {
    // A strawberry
    form: 'wedge',
    draw: ({ pen, p }) => pen.at(0, 0, 1, (fruit) => {
      fruit.blob(p(0, 0.44), [[0, 0.84], [-0.56, 0.3], [-0.74, -0.22], [-0.4, -0.5], [0, -0.44], [0.4, -0.5], [0.74, -0.22], [0.56, 0.3]]);
      for (const [x, y] of [[-0.42, -0.14], [0, -0.1], [0.42, -0.14], [-0.24, 0.16], [0.22, 0.16], [0, 0.44], [-0.02, 0.68]] as Dot[]) fruit.disc(p(50, 0.84), x, y, 0.045, 0.065);
      fruit.poly(p(130, 0.44), [[0, -0.86], [0.12, -0.56], [0.56, -0.62], [0.32, -0.42], [0.4, -0.22], [0.1, -0.36], [0, -0.14], [-0.1, -0.36], [-0.4, -0.22], [-0.32, -0.42], [-0.56, -0.62], [-0.12, -0.56]]);
    }),
  },
  {
    // A bee
    form: 'oval',
    draw: ({ pen, p, white, black }) => {
      for (const [x, y, t] of [[0.02, -0.5, -0.5], [0.36, -0.46, 0.3]]) pen.ball(light(pen.look, p(200, 0.78), 0.5), x, y, 0.18, 0.32, t);
      const body = (c: Ctx) => c.ellipse(0.04, 0.12, 0.74, 0.48, 0, 0, TAU);
      pen.form(p(46, 0.74), body);
      pen.clip(body, () => {
        for (const x of [-0.08, 0.24, 0.56]) pen.curve(black, 0.15, [[x, -0.5], [x + 0.06, 0.12], [x, 0.7]]);
      });
      pen.disc(black, -0.46, 0.04, 0.07, 0.09);
      smile(pen, black, -0.44, 0.14, 0.14, 0.045);
      for (const x of [-0.44, -0.24]) pen.curve(black, 0.045, [[x, -0.24], [x - 0.08, -0.42], [x - 0.18, -0.48]]);
      pen.disc(white, 0, 0, 0);
    },
  },
  {
    // Bold zigzags
    form: 'long',
    draw: ({ pen, color, white }) => {
      pen.ball(color(0), 0, 0, 1.18, 0.66, 0, 0);
      const zigzag = (y: number, tone: string, wide: number) => pen.line(tone, wide, ...Array.from({ length: 13 }, (_, i): Dot => [-1.3 + i * 0.217, y + (i % 2 ? 0.1 : -0.1)]));
      zigzag(-0.34, white, 0.08);
      zigzag(-0.06, color(1), 0.14);
      zigzag(0.2, white, 0.08);
      zigzag(0.44, color(2), 0.1);
    },
  },
];
/** The happy one that goes to sea */
const SWIMMER: Motif = {
  form: 'round',
  draw: ({ pen, p, black }) => {
    pen.ball(p(46, 0.76), 0, 0, 0.88, 0.86);
    eyes(pen, black, 0, -0.14, 0.28, 0.09);
    for (const x of [-0.5, 0.5]) pen.disc(p(8, 0.6), x, 0.14, 0.14, 0.1);
    smile(pen, black, 0, 0.02, 0.36, 0.08);
  },
};
const LADYBIRD = 5;

const WIDE = 1.22;
const TALL = 1.04;
/** From one stretch of water to the next */
const COAST = 6.4;

export const paintedPebbleBeach: PatternGenerator = {
  name: 'painted-pebble-beach',
  displayName: 'Painted Pebble Beach',
  description: 'Somebody has painted the pebbles on the beach: a fox asleep, a house, a fried egg, a grumpy face, a small sea with a boat and a row of ladybirds. The tide carries one away, and a gull is sure that another one is bread.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const [places, order, gravel, middle] = [forkPlaces(rand), forkRand(rand), forkPlaces(rand), forkPlaces(rand)];
    const [slideX, slideY, firstColor, firstMotif, slant, phase, slideTide, firstGuest] = rolls(order, 8);
    const painting = getParam(options, paramDefs, 'painting');
    const tide = getParam(options, paramDefs, 'tide');
    const look = lookOf(bg, fgColors);
    const { ink, pale, brights, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), getParam(options, paramDefs, 'pebbleSize') * 0.182, 50);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [reach, depth] = [width / 2 / unit, height / 2 / unit];
    const pen = new Pen(ctx, look, unit, 0.03);

    const shades = look.single ? [0.45, 0.68, 0.3, 0.56].map((level) => toned(look, brights[0], level)) : brights;
    const color = (n: number) => shades[wrap(n + Math.floor(firstColor * 12), shades.length)];
    const p = (hue: number, level: number) => near(look, hue, level);
    /** What the sea made of all the rocks */
    const grey = (level: number, hue: number, by: number) => lerpColor(lerpColor(ink, pale, night ? level * 0.72 : level), near(look, hue, night ? level * 0.72 : level), look.single ? 0.3 : by);
    const rocks = [grey(0.74, 40, 0.24), grey(0.52, 210, 0.22), grey(0.84, 30, 0.12), grey(0.4, 215, 0.2), grey(0.62, 15, 0.26), grey(0.66, 200, 0.12), grey(0.32, 20, 0.16), grey(0.78, 345, 0.18)];
    const sand = lerpColor(lerpColor(bg, near(look, 38, night ? 0.3 : 0.66), 0.5), ink, night ? 0 : 0.12);
    pen.flat(sand, -reach, -depth, reach * 2, depth * 2);

    // Gravel lies at the bottom
    const pitch = 0.33;
    const [gCols, gRows] = [Math.ceil(reach / pitch) + 1, Math.ceil(depth / pitch) + 1];
    for (let row = -gRows; row <= gRows; row++) for (let col = -gCols; col <= gCols; col++) {
      const next = gravel(col, row);
      const [a, b, c] = [next(), next(), next()];
      const [x, y] = [(col + slideX + wrap(row, 2) * 0.5 + (a - 0.5) * 0.5) * pitch, (row + slideY + (b - 0.5) * 0.5) * pitch];
      const r = 0.13 + c * 0.06;
      const tone = rocks[Math.floor(((a + b * 3) % 1) * rocks.length)];
      pen.disc(deep(look, tone, 0.5), x + 0.02, y + 0.035, r, r * 0.78, a * 3);
      pen.disc(lerpColor(tone, sand, 0.3), x, y, r, r * 0.78, a * 3);
    }

    const drawStone = (at: Pen, form: Form, tone: string, own: readonly number[], motif: Motif | null, tints: number) => {
      const trace = outline(form, own[0]);
      const g = at.ctx;
      // Soft shade in two steps
      g.save();
      g.translate(0.07, 0.13);
      at.form(withAlpha(ink, night ? 0.32 : 0.16), outline(form, own[0], 1.06), 0);
      g.translate(-0.02, -0.04);
      at.form(withAlpha(ink, night ? 0.4 : 0.26), trace, 0);
      g.restore();
      const body = g.createRadialGradient(-0.36, -0.42, 0.05, 0, 0, 1.24);
      body.addColorStop(0, light(look, tone, 0.36));
      body.addColorStop(0.55, tone);
      body.addColorStop(1, deep(look, tone, 0.42));
      at.form(body, trace, 0.045, deep(look, tone, 0.68));
      at.clip(trace, () => {
        const kind = Math.floor(own[1] * 7);
        const vein = lerpColor(tone, distinct(tone, [pale, ink], 80), 0.62);
        if (!motif || own[2] < 0.3) {
          if (kind === 0) for (let i = 0; i < 16; i++) at.disc(deep(look, tone, 0.45), -0.9 + ((i * 0.755 + own[2]) % 1) * 1.8, -0.8 + ((i * 0.57 + own[3]) % 1) * 1.6, 0.03 + (i % 3) * 0.014);
          if (kind === 1 || kind === 5) at.curve(vein, 0.1, [[-1.3, -0.3 + own[3] * 0.7], [-0.2, -0.2 + own[2] * 0.4], [1.3, 0.3 - own[3] * 0.5]]);
          if (kind === 2) for (const y of [-0.5, -0.24, 0.02, 0.28, 0.54]) at.curve(deep(look, tone, 0.24), 0.07, [[-1.3, y + own[2] * 0.2], [0, y - 0.1], [1.3, y + own[3] * 0.24]]);
          if (kind === 3) {
            at.curve(vein, 0.055, [[-0.6, -1], [-0.1, -0.1], [0.2, 1]]);
            at.curve(vein, 0.035, [[-0.08, -0.1], [0.5, -0.2], [1.2, 0.1]]);
          }
        }
        if (motif) {
          motif.draw({ pen: at, own, color: (n) => color(n + tints), p, white: lerpColor(pale, near(look, 45, 0.9), 0.1), black: lerpColor(ink, pale, 0.08) });
          // The hairs of the brush
          for (let i = 0; i < 4; i++) at.curve(withAlpha(pale, 0.13), 0.028, [[-0.7 + i * 0.3, -0.5 + ((i * 0.755) % 1) * 0.6], [-0.4 + i * 0.3, -0.56 + ((i * 0.755) % 1) * 0.6], [-0.1 + i * 0.3, -0.5 + ((i * 0.755) % 1) * 0.6]]);
        }
        at.stroke(withAlpha(ink, 0.2), 0.16, (c) => c.arc(-0.12, -0.18, 1.12, 0.02, 1.5));
        at.curve(withAlpha(pale, 0.5), 0.075, [[-0.78, -0.24], [-0.62, -0.52], [-0.3, -0.7]]);
      });
    };

    // Middle-sized stones, bare
    const gap = 0.74;
    const [mCols, mRows] = [Math.ceil(reach / gap) + 1, Math.ceil(depth / (gap * 0.86)) + 1];
    for (let row = -mRows; row <= mRows; row++) for (let col = -mCols; col <= mCols; col++) {
      const own = rolls(middle(col, row), 8);
      const [x, y] = [(col + slideY + wrap(row, 2) * 0.5 + (own[4] - 0.5) * 0.4) * gap, (row + slideX + (own[5] - 0.5) * 0.4) * gap * 0.86];
      if (Math.abs(x) > reach + 0.6 || Math.abs(y) > depth + 0.6) continue;
      pen.at(x, y, 0.27 + own[6] * 0.13, (at) => drawStone(at, PLAIN[Math.floor(own[7] * PLAIN.length)], rocks[wrap(col * 3 + row * 5 + Math.floor(own[3] * 3), rocks.length)], own, null, 0), own[2] * TAU, false, 0.05);
    }

    // Where the water stands
    const lean = (slant < 0.5 ? -1 : 1) * (0.12 + slant * 0.14);
    const wave = (x: number, zone: number, side: number) => x * lean + Math.sin(x * 0.72 + phase * TAU + zone * 2 + side) * 0.42 + Math.sin(x * 1.7 + slideTide * TAU + zone + side * 2) * 0.17;
    const share = tide * 3.1;
    const shore = (x: number, zone: number, side: number, out = 0) => (zone + slideTide) * COAST + wave(x, zone, side) + side * (share / 2 + out);
    const wet = (x: number, y: number) => {
      const zone = Math.round((y - x * lean) / COAST - slideTide);
      return tide > 0.02 && [zone - 1, zone, zone + 1].some((z) => y > shore(x, z, -1, 0.9) && y < shore(x, z, 1, 0.9));
    };

    // Large stones, many of them with a picture
    const [cols, rows] = [Math.ceil(reach / WIDE) + 3, Math.ceil(depth / TALL) + 3];
    const xOf = (col: number, row: number, roll: number) => (col + slideX - 0.5 + wrap(row, 2) * 0.5 + (roll - 0.5) * 0.22) * WIDE;
    const yOf = (row: number, roll: number) => (row + slideY - 0.5 + (roll - 0.5) * 0.24) * TALL;
    /** Every so often a place is kept free: the gull and its bread, the paint box, a row of ladybirds */
    const guestAt = (col: number, row: number) => {
      const [u, v] = [col + Math.floor(row / 2) * 1, row];
      if (wrap(u * 2 + v * 5, 23) !== 0 || wet(xOf(col, row, 0.5), yOf(row, 0.5))) return null;
      return wrap(Math.floor((u * 2 + v * 5) / 23) + v + Math.floor(firstGuest * 4), 4);
    };
    const guests: { x: number; y: number; kind: number; own: readonly number[]; col: number }[] = [];
    for (let row = -rows; row <= rows; row++) for (let col = -cols; col <= cols; col++) {
      const own = rolls(places(col, row), 10);
      const [x, y] = [xOf(col, row, own[4]), yOf(row, own[5])];
      if (Math.abs(x) > reach + 2.4 || Math.abs(y) > depth + 2.4) continue;
      const guest = guestAt(col, row);
      if (guest !== null) {
        guests.push({ x: xOf(col, row, 0.5), y: yOf(row, 0.5), kind: guest, own, col });
        continue;
      }
      if (Math.abs(x) > reach + 0.8 || Math.abs(y) > depth + 0.8) continue;
      const serial = col * 7 + row * 5 + Math.floor(firstMotif * MOTIFS.length);
      // Stones next to a guest stay as they are
      const calm = guestAt(col - 1, row) !== null || guestAt(col + 1, row) !== null;
      const painted = !calm && (Math.abs(col * 0.755 + row * 0.57 + own[6] * 0.25 + firstMotif) % 1) < painting * 0.97;
      const motif = painted ? MOTIFS[wrap(serial, MOTIFS.length)] : null;
      const tone = rocks[wrap(col * 5 + row * 3 + Math.floor(own[3] * 2), rocks.length)];
      pen.at(x, y, 0.47 + own[7] * 0.1, (at) => drawStone(at, motif ? motif.form : PLAIN[wrap(col + row * 2, PLAIN.length)], tone, own, motif, col + row * 2), motif ? (own[8] - 0.5) * 0.7 : own[8] * TAU, false, 0.038);
    }

    // ── The water ─────────
    const zones = Math.ceil((depth + reach * 0.3) / COAST) + 2;
    // Points at fixed places, so that a wider picture has the same waves
    const [firstStep, lastStep] = [Math.floor((-reach - 0.3) / 0.16), Math.ceil((reach + 0.3) / 0.16)];
    const line = (zone: number, side: number, out = 0): Dot[] => Array.from({ length: lastStep - firstStep + 1 }, (_, i): Dot => [(i + firstStep) * 0.16, shore((i + firstStep) * 0.16, zone, side, out)]);
    const strip = (color: string | CanvasGradient, zone: number, out: number) => pen.poly(color, [...line(zone, -1, out), ...line(zone, 1, out).reverse()], 0);
    const foam = lerpColor(pale, near(look, 200, 0.9), 0.08);
    const water = near(look, 200, night ? 0.44 : 0.5);
    if (tide > 0.02) for (let zone = -zones; zone <= zones; zone++) {
      const mid = (zone + slideTide) * COAST;
      if (Math.abs(mid) - share / 2 - reach * 0.3 - 1.4 > depth) continue;
      // Wet stones are darker
      strip(withAlpha(ink, night ? 0.24 : 0.17), zone, 0.52);
      strip(withAlpha(ink, night ? 0.24 : 0.17), zone, 0.34);
      strip(withAlpha(water, 0.42), zone, 0.02);
      strip(withAlpha(near(look, 210, night ? 0.3 : 0.4), 0.34), zone, -share * 0.2);
      // Light dances over the ground
      for (let i = Math.floor((-reach - 1) / 0.8); i * 0.8 < reach + 1; i++) for (let k = 0; k < 5; k++) {
        const x = (i + ((k * 0.755) % 1)) * 0.8;
        const t = (k + 0.5) / 5;
        const y = mix(shore(x, zone, -1), shore(x, zone, 1), t);
        if (share > 0.6) pen.curve(withAlpha(foam, 0.42), 0.035, [[x - 0.26, y + 0.04], [x - 0.08, y - 0.05], [x + 0.1, y + 0.04], [x + 0.3, y - 0.03]]);
      }
      for (const side of [-1, 1]) {
        // Lace of foam: a broad edge, a thin one, and bubbles between them
        const edge = line(zone, side, 0.04).map(([x, y], i): Dot => [x, y + Math.sin((i + firstStep) * 1.3) * 0.045]);
        const inner = line(zone, side, -0.26).map(([x, y], i): Dot => [x, y + Math.sin((i + firstStep) * 0.9 + 1) * 0.06]);
        const heavy = side > 0;
        pen.poly(withAlpha(foam, heavy ? 0.5 : 0.3), [...edge, ...[...inner].reverse()], 0);
        pen.curve(withAlpha(ink, 0.18), 0.17, edge.map(([x, y]): Dot => [x, y + side * 0.05]));
        pen.curve(foam, heavy ? 0.15 : 0.09, edge);
        pen.curve(foam, heavy ? 0.06 : 0.04, inner);
        const from = Math.floor((-reach - 0.3) / 0.21);
        for (let i = from; i * 0.21 < reach + 0.3; i++) {
          const [a, b] = [Math.abs(i * 0.755) % 1, Math.abs(i * 0.57) % 1];
          const x = (i + a) * 0.21;
          pen.disc(withAlpha(water, 0.55), x, shore(x, zone, side, -0.05 - b * 0.17), 0.03 + a * 0.05, 0.026 + a * 0.035);
          if (i % 3 === 0) pen.disc(foam, x, shore(x, zone, side, 0.13 + b * 0.14), 0.02 + b * 0.025);
        }
      }
      // One goes to sea
      if (share > 0.9) for (let col = -Math.ceil(reach / 8.5) - 1; col <= Math.ceil(reach / 8.5) + 1; col++) {
        const own = rolls(places(col, 900 + zone), 10);
        const x = (col + slideY + 0.2 + (own[4] - 0.5) * 0.3) * 8.5;
        if (Math.abs(x) > reach + 1) continue;
        const y = (shore(x, zone, -1) + shore(x, zone, 1)) / 2;
        for (const r of [1.02, 0.82]) pen.stroke(withAlpha(foam, 0.75), 0.045, (c) => c.ellipse(x, y + 0.1, r, r * 0.52, 0, 0, TAU));
        for (const side of [-1, 1]) pen.curve(foam, 0.05, [[x + side * 0.62, y + 0.34], [x + side * 1.1, y + 0.62], [x + side * 1.7, y + 0.74]]);
        pen.at(x, y, 0.54, (at) => drawStone(at, 'round', rocks[2], own, SWIMMER, 0), -0.16, false, 0.038);
        pen.form(foam, (c) => {
          c.moveTo(x - 0.62, y + 0.34);
          for (let i = 0; i < 6; i++) c.arc(x - 0.52 + i * 0.208, y + 0.33 + (i % 2) * 0.03, 0.105, Math.PI, 0);
          c.quadraticCurveTo(x, y + 0.66, x - 0.62, y + 0.34);
        }, 0.02);
      }
    }

    // ── Who else is on the beach ─────────
    const feather = lerpColor(pale, near(look, 210, 0.86), 0.12);
    const drawGull = (gull: Pen) => {
      const [beak, wing] = [near(look, 42, 0.68), lerpColor(ink, pale, night ? 0.5 : 0.62)];
      gull.disc(withAlpha(ink, 0.24), 0.1, 0.72, 0.8, 0.14);
      for (const x of [-0.02, 0.22]) {
        gull.line(beak, 0.05, [x, 0.3], [x + 0.02, 0.7]);
        gull.poly(beak, [[x + 0.02, 0.66], [x - 0.2, 0.76], [x + 0.08, 0.76]], 0.02);
      }
      gull.poly(ink, [[0.6, -0.1], [1.12, -0.04], [0.98, 0.08], [0.6, 0.14]], 0.02);
      gull.blob(feather, [[-0.52, -0.62], [-0.3, -0.36], [0.2, -0.34], [0.82, -0.04], [0.5, 0.28], [0, 0.38], [-0.4, 0.2], [-0.62, -0.2], [-0.8, -0.56]], 0.04);
      gull.blob(wing, [[-0.14, -0.14], [0.3, -0.24], [0.94, 0.02], [0.5, 0.16], [0.06, 0.12]], 0.03);
      for (const y of [0, 0.06]) gull.curve(feather, 0.025, [[0.1, y - 0.02], [0.4, y + 0.02], [0.66, y + 0.01]]);
      gull.ball(feather, -0.68, -0.62, 0.27, 0.25, 0, 0.04);
      gull.disc(feather, -0.52, -0.46, 0.18);
      gull.poly(beak, [[-0.88, -0.7], [-1.34, -0.56], [-1.28, -0.48], [-0.9, -0.56]], 0.03);
      gull.poly(beak, [[-0.88, -0.52], [-1.2, -0.32], [-0.84, -0.42]], 0.03);
      gull.disc(near(look, 5, 0.45), -1.18, -0.51, 0.04);
      gull.ball(near(look, 48, 0.82), -0.76, -0.68, 0.07, 0.07, 0, 0.025);
      gull.disc(ink, -0.78, -0.68, 0.036);
    };
    for (const { x, y, kind, own, col } of guests) {
      if (kind === 0 || kind === 2) {
        // This is bread. It must be bread
        pen.at(x - 0.94, y + 0.36, 0.5, (at) => {
          drawStone(at, 'long', near(look, 33, night ? 0.5 : 0.6), [own[0], 0.99, 0.9, 0], null, 0);
          for (const cx of [-0.6, -0.2, 0.2, 0.6]) at.limb(light(look, near(look, 38, 0.7), 0.4), [[cx - 0.12, 0.24], [cx + 0.12, -0.3]], [0.03, 0.07], 0.03);
        }, 0.1, false, 0.038);
        pen.at(x + 0.26, y - 0.1, 0.86, drawGull, 0.04);
      } else if (kind === 1) {
        // Five ladybirds in a row
        for (let i = 0; i < 5; i++) {
          const bx = x + (i - 2) * 0.56;
          pen.at(bx, y + Math.sin(i * 1.1) * 0.12, 0.25 + (4 - i) * 0.016, (at) => drawStone(at, 'round', rocks[wrap(i + col, rocks.length)], [own[i], 0, 0.9, own[3]], MOTIFS[LADYBIRD], 0), Math.cos(i * 1.1) * 0.2, false, 0.05);
        }
      } else {
        // The paint box. A crab goes on with the work
        pen.at(x - 0.5, y + 0.12, 1, (box) => {
          box.flat(withAlpha(ink, 0.24), -0.52, -0.24, 1.16, 0.68, 0.08);
          box.box(near(look, 28, night ? 0.4 : 0.48), -0.58, -0.34, 1.16, 0.68, 0.06);
          for (let i = 0; i < 8; i++) box.ball([p(2, 0.45), p(28, 0.6), p(48, 0.8), p(130, 0.46), p(210, 0.42), p(285, 0.4), pale, p(345, 0.62)][i], -0.4 + (i % 4) * 0.267, i < 4 ? -0.16 : 0.13, 0.11, 0.11, 0, 0.02);
        }, -0.12);
        const shell = near(look, 12, 0.48);
        pen.at(x + 0.66, y + 0.02, 0.62, (crab) => {
          crab.disc(withAlpha(ink, 0.22), 0.04, 0.42, 0.8, 0.16);
          for (const side of [-1, 1]) {
            for (let i = 0; i < 3; i++) crab.limb(shell, [[side * 0.4, 0.14 + i * 0.05], [side * (0.8 - i * 0.12), 0.16 + i * 0.1], [side * (0.86 - i * 0.16), 0.42 + i * 0.06]], [0.06, 0.05, 0.03], 0.03);
            crab.limb(shell, [[side * 0.46, -0.06], [side * 0.8, -0.24], [side * 0.72, -0.5]], [0.07, 0.07, 0.08], 0.03);
            crab.form(shell, (c) => {
              c.moveTo(side * 0.72, -0.46);
              c.arc(side * 0.72, -0.62, 0.2, side > 0 ? -0.9 : -2.24, side > 0 ? 3.7 : 4.04 - Math.PI * 2 + 2.6, false);
              c.closePath();
            }, 0.03);
            crab.line(shell, 0.05, [side * 0.16, -0.24], [side * 0.18, -0.5]);
            crab.ball(pale, side * 0.18, -0.54, 0.1, 0.1, 0, 0.03);
            crab.disc(ink, side * 0.16, -0.54, 0.05);
          }
          crab.ball(shell, 0, 0.06, 0.56, 0.38, 0, 0.04);
          crab.arc(deep(look, shell, 0.6), 0.045, 0, 0.06, 0.2, 0.2 * Math.PI, 0.8 * Math.PI);
          crab.line(near(look, 35, 0.6), 0.06, [-0.62, -0.42], [-0.92, -1.04]);
          crab.limb(color(col), [[-0.93, -1.06], [-1.02, -1.26]], [0.055, 0.02], 0.025);
        });
      }
    }
    ctx.restore();
  },
};
