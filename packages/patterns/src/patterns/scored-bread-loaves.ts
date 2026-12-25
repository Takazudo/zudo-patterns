import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'loafSize', label: 'Loaf Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'scoring', label: 'Scoring (shy to lavish)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'bakery', label: 'Bakery Life', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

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
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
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

/** Baked and wooden colours: gold with a share of red, so that dark steps turn brown and not olive */
const baked = (look: Look, red: number, level: number) => {
  const [gold, rust] = look.single ? [look.brights[0], look.brights[0]] : [nearestHue(look.brights, 44), nearestHue(look.brights, 12)];
  return toned(look, lerpColor(gold, rust, red), level);
};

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
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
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
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 70 ? 6 : 3);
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

// ── Cuts, in a loaf of radius 1 ─────────

interface Cut {
  way: readonly Dot[];
  /** Half width at the widest place */
  open: number;
}
const cut = (open: number, ...way: Dot[]): Cut => ({ way, open });
const ring = (n: number, draw: (angle: number, i: number) => readonly Cut[]) => Array.from({ length: n }, (_, i) => draw((i * TAU) / n - Math.PI / 2, i)).flat();
const both = (draw: (side: 1 | -1) => readonly Cut[]) => [...draw(-1), ...draw(1)];

/** `rich` runs from 0 to 1.15 and adds the fine cuts between the big ones */
type Design = (rich: number) => readonly Cut[];

const DESIGNS: Record<string, Design> = {
  star: (rich) => [
    ...ring(8, (a) => [cut(0.1, polar(0.1, a), polar(0.46, a), polar(0.86, a))]),
    ...(rich > 0.5 ? ring(8, (a) => [cut(0.035, polar(0.56, a + 0.39), polar(0.88, a + 0.39))]) : []),
  ],
  wheat: (rich) => [
    cut(0.028, [0.03, 0.88], [-0.02, 0.3], [0, -0.5]),
    cut(0.08, [0, -0.5], [0, -0.68], [0, -0.88]),
    ...both((s) => Array.from({ length: Math.round(3 + rich * 3) }, (_, i) => {
      const y = 0.5 - i * (0.96 / Math.round(2 + rich * 3));
      return cut(0.075, [s * 0.06, y], [s * 0.26, y - 0.1], [s * 0.4, y - 0.33]);
    })),
    ...(rich > 0.6 ? both((s) => [0.45, 0.1, -0.25].map((y) => cut(0.028, [s * 0.62, y], [s * 0.72, y - 0.2]))) : []),
  ],
  spiral: (rich) => {
    const turns = 1.7 + rich * 1.1;
    return [cut(0.085, ...Array.from({ length: 23 }, (_, i): Dot => polar(0.07 + (i / 22) * 0.8, (i / 22) * turns * TAU)))];
  },
  leaf: (rich) => [
    cut(0.05, [0, 0.9], [0.02, 0.1], [0, -0.7]),
    ...both((s) => [
      cut(0.075, [s * 0.06, 0.74], [s * 0.6, 0.24], [s * 0.5, -0.38], [0, -0.88]),
      ...Array.from({ length: Math.round(2 + rich * 3) }, (_, i) => {
        const y = 0.52 - i * (0.92 / Math.round(2 + rich * 3));
        return cut(0.045, [s * 0.05, y], [s * 0.2, y - 0.1], [s * 0.36, y - 0.26]);
      }),
    ]),
  ],
  net: (rich) => {
    const n = Math.round(2 + rich * 3);
    return both((s) => Array.from({ length: n }, (_, i) => {
      const off = ((i + 0.5) / n - 0.5) * 1.5;
      const half = Math.sqrt(Math.max(0.05, 0.78 - off * off));
      const [ux, uy] = [Math.SQRT1_2, Math.SQRT1_2 * s];
      return cut(0.05, [off * -uy - half * ux, off * ux - half * uy], [off * -uy, off * ux], [off * -uy + half * ux, off * ux + half * uy]);
    }));
  },
  chevrons: (rich) => both((s) => Array.from({ length: Math.round(3 + rich * 3) }, (_, i) => {
    const y = 0.72 - i * (1.24 / Math.round(2 + rich * 3));
    const far = Math.sqrt(Math.max(0.1, 0.66 - y * y * 0.8));
    return cut(0.072, [s * 0.04, y - 0.2], [s * far * 0.5, y - 0.06], [s * far, y + 0.1]);
  })),
  sun: (rich) => [
    ...ring(5, (a) => [cut(0.05, polar(0.34, a - 0.56), polar(0.36, a), polar(0.34, a + 0.56))]),
    ...ring(Math.round(8 + rich * 6), (a, i) => [cut(i % 2 ? 0.045 : 0.07, polar(0.5, a), polar(i % 2 ? 0.74 : 0.9, a))]),
  ],
  flower: (rich) => [
    ...ring(6, (a) => [
      cut(0.055, polar(0.12, a), polar(0.5, a - 0.42), polar(0.88, a)),
      cut(0.055, polar(0.12, a), polar(0.5, a + 0.42), polar(0.88, a)),
      ...(rich > 0.55 ? [cut(0.022, polar(0.36, a), polar(0.66, a))] : []),
    ]),
  ],
  moon: (rich) => [
    cut(0.17, [-0.14, -0.88], [0.4, -0.5], [0.52, 0.1], [0.16, 0.86]),
    ...Array.from({ length: Math.round(3 + rich * 4) }, (_, i) => {
      const y = 0.52 - i * (1.0 / Math.round(3 + rich * 4));
      return [cut(0.045, [-0.36, y], [-0.22, y - 0.08], [-0.1, y - 0.22]), cut(0.045, [-0.4, y], [-0.56, y - 0.08], [-0.64, y - 0.22])];
    }).flat(),
  ],
  window: (rich) => [
    ...ring(4, (a) => {
      const [c, s] = [Math.cos(a), Math.sin(a)];
      return [cut(0.085, [c * 0.52 - s * 0.72, s * 0.52 + c * 0.72], [c * 0.58, s * 0.58], [c * 0.52 + s * 0.72, s * 0.52 - c * 0.72])];
    }),
    ...ring(4, (a) => [cut(0.055, polar(0.06, a + 0.785), polar(0.42, a + 0.785))]),
    ...(rich > 0.55 ? ring(4, (a) => [cut(0.03, polar(0.14, a), polar(0.36, a)), cut(0.03, polar(0.76, a - 0.16), polar(0.76, a + 0.16))]) : []),
  ],
  pinwheel: (rich) => ring(Math.round(6 + rich * 4), (a) => [cut(0.085, polar(0.12, a), polar(0.42, a + 0.3), polar(0.7, a + 0.82), polar(0.86, a + 1.3))]),
  fir: (rich) => [
    cut(0.04, [0, 0.86], [0, 0.1], [0, -0.82]),
    ...both((s) => Array.from({ length: Math.round(3 + rich * 3) }, (_, i) => {
      const t = i / Math.round(2 + rich * 3);
      return cut(0.07, [s * 0.05, mix(0.4, -0.6, t)], [s * mix(0.34, 0.12, t), mix(0.5, -0.5, t)], [s * mix(0.66, 0.26, t), mix(0.62, -0.36, t)]);
    })),
  ],
  snow: (rich) => ring(6, (a) => [
    cut(0.05, polar(0.07, a), polar(0.45, a), polar(0.88, a)),
    ...[0.36, 0.58].slice(0, rich > 0.5 ? 2 : 1).flatMap((r) => [-1, 1].map((s) => {
      const from = polar(r, a);
      return cut(0.038, from, polar(0.24, a + s * 0.85, ...from));
    })),
  ]),
  heart: (rich) => [
    ...both((s) => [cut(0.085, [0, -0.24], [s * 0.3, -0.52], [s * 0.54, -0.18], [s * 0.3, 0.22], [0, 0.52])]),
    ...ring(Math.round(7 + rich * 7), (a) => [cut(0.04, polar(0.72, a + 0.2), polar(0.9, a + 0.2))]),
  ],
  waves: (rich) => Array.from({ length: Math.round(2 + rich * 3) }, (_, i) => {
    const y = ((i + 0.5) / Math.round(2 + rich * 3) - 0.5) * 1.5;
    const far = Math.sqrt(1 - y * y) * 0.88;
    return cut(0.075, [-far, y + 0.05], [-far * 0.5, y - 0.1], [0, y], [far * 0.5, y + 0.1], [far, y - 0.05]);
  }),
};
const DESIGN_LIST = [DESIGNS.star, DESIGNS.wheat, DESIGNS.spiral, DESIGNS.flower, DESIGNS.net, DESIGNS.moon, DESIGNS.snow, DESIGNS.leaf, DESIGNS.pinwheel, DESIGNS.window, DESIGNS.fir, DESIGNS.sun, DESIGNS.chevrons, DESIGNS.heart, DESIGNS.waves];

/** Cuts that have opened in the oven: bare crust around them, a burnt edge, pale crumb and a raised lip */
function openCuts(pen: Pen, cuts: readonly Cut[], crust: string, wide: number, [sx, sy]: Dot = [1, 1]) {
  const { ctx, look, pixel } = pen;
  const crumb = lerpColor(look.pale, near(look, 42, 0.82), 0.3);
  const burnt = deep(look, crust, 0.66);
  const spans = cuts.map(({ way, open }) => {
    const spots = sampleLimb(way.map(([x, y]): Dot => [x * sx, y * sy]), [0], pixel > 60 ? 5 : 3);
    const last = spots.length - 1;
    return spots.map(([x, y], i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return { x, y, nx: (a[1] - b[1]) / long, ny: (b[0] - a[0]) / long, r: open * wide * Math.sin((i / last) * Math.PI) ** 0.62 };
    });
  });
  const bands = (from: number, to: number, extra = 0) => (c: Ctx) => {
    for (const span of spans) {
      for (const [i, { x, y, nx, ny, r }] of span.entries()) c[i ? 'lineTo' : 'moveTo'](x + nx * (r * to + extra), y + ny * (r * to + extra));
      for (let i = span.length - 1; i >= 0; i--) {
        const { x, y, nx, ny, r } = span[i];
        c.lineTo(x + nx * r * from, y + ny * r * from);
      }
      c.closePath();
    }
  };
  ctx.lineJoin = 'round';
  const spread = (color: string, more: number) => {
    ctx.beginPath();
    bands(-1, 1)(ctx);
    ctx.strokeStyle = color;
    ctx.lineWidth = more;
    ctx.stroke();
  };
  spread(lerpColor(crust, baked(look, 0.25, 0.72), 0.4), 0.13);
  spread(burnt, Math.max(0.05, 1.6 / pixel));
  pen.form(crumb, bands(-1, 1), 0);
  pen.form(lerpColor(crumb, crust, 0.42), bands(0.35, 1), 0);
  if (pixel > 55) {
    pen.stroke(lerpColor(crumb, crust, 0.35), 0.012, (c) => {
      for (const span of spans) for (let i = 1; i < span.length - 1; i++) {
        const { x, y, nx, ny, r } = span[i];
        if (r < 0.035) continue;
        c.moveTo(x - nx * r * 0.86, y - ny * r * 0.86);
        c.lineTo(x - nx * r * 0.2, y - ny * r * 0.2);
      }
    });
    // The lip that has lifted
    pen.form(deep(look, crust, 0.42), bands(0.72, 1.12, 0.022), 0);
    pen.stroke(light(look, crust, 0.42), 0.014, (c) => {
      for (const span of spans) for (const [i, { x, y, nx, ny, r }] of span.entries()) c[i ? 'lineTo' : 'moveTo'](x + nx * (r * 1.12 + 0.026), y + ny * (r * 1.12 + 0.026));
    });
  }
}

// ── Loaves, one unit high above and below their middle ─────────

interface Bake {
  crust: string;
  design: Design;
  scoring: number;
  own: readonly number[];
  random: Rand;
}

const shade = (pen: Pen, trace: (c: Ctx) => void, by = 0.1) => pen.at(by * 0.8, by, 1, (p) => p.form(withAlpha(p.look.ink, p.look.night ? 0.42 : 0.3), trace, 0));

/** A crust that is lit from the upper left and dark towards its edge */
function crustForm(pen: Pen, crust: string, trace: (c: Ctx) => void, rx: number, ry = rx, x = 0, y = 0) {
  const { ctx, look } = pen;
  const r = Math.max(rx, ry);
  const glow = ctx.createRadialGradient(x - rx * 0.35, y - ry * 0.45, r * 0.08, x, y, r * 1.06);
  glow.addColorStop(0, light(look, crust, 0.4));
  glow.addColorStop(0.45, crust);
  glow.addColorStop(1, deep(look, crust, 0.46));
  pen.form(glow, trace, 0.045, deep(look, crust, 0.8));
}

/** Flour in the rings of the proving basket, dusted all over with a wiped place, or seeds */
function dust(pen: Pen, trace: (c: Ctx) => void, [rx, ry]: Dot, crust: string, kind: number, random: Rand) {
  const { look, pixel } = pen;
  const flour = withAlpha(look.pale, look.night ? 0.62 : 0.72);
  const own = rolls(random, 90);
  pen.clip(trace, () => {
    if (kind < 0.42) {
      for (let i = 0; i < 6; i++) pen.stroke(flour, 0.062, (c) => {
        const t = 0.16 + i * 0.155;
        // Each ring is broken where a hand has touched it
        const gap = own[i] * TAU;
        c.ellipse(0, 0, rx * t, ry * t, 0, gap + 0.25 + own[i + 8] * 0.5, gap + TAU - 0.15);
      });
    } else if (kind < 0.78) {
      pen.disc(flour, -rx * 0.05, -ry * 0.05, rx * 0.84, ry * 0.82);
      for (let i = 0; i < 3; i++) {
        const [a, r] = [own[i] * TAU, 0.45 + own[i + 3] * 0.3];
        const [x, y] = [Math.cos(a) * rx * r, Math.sin(a) * ry * r];
        pen.limb(crust, [[x, y], [x + rx * 0.2, y - ry * 0.12], [x + rx * 0.42, y - ry * 0.08]], [0.05, 0.1, 0.03], 0);
      }
    }
    if (pixel < 26) return;
    if (kind >= 0.78) {
      const seed = own[0] < 0.5 ? light(look, near(look, 45, 0.85), 0.3) : deep(look, look.ink, 0);
      for (let i = 0; i < 42; i++) {
        const [a, r] = [own[i] * TAU, Math.sqrt(own[i + 42]) * 0.92];
        pen.disc(seed, Math.cos(a) * rx * r, Math.sin(a) * ry * r, 0.036, 0.021, a * 3);
      }
    } else pen.form(flour, (c) => {
      for (let i = 0; i < 40; i++) {
        const [a, r] = [own[i + 9] * TAU, 0.6 + own[i + 45] * 0.38];
        const [x, y] = [Math.cos(a) * rx * r, Math.sin(a) * ry * r];
        c.moveTo(x + 0.02, y);
        c.arc(x, y, 0.012 + own[i + 20] * 0.016, 0, TAU);
      }
    }, 0);
  });
}

type Loaf = (pen: Pen, bake: Bake) => void;

/** A loaf with one design all over it */
const plain = (trace: (c: Ctx) => void, field: Dot, turned = false, y = 0): Loaf => (pen, { crust, design, scoring, own, random }) => {
  shade(pen, trace);
  crustForm(pen, crust, trace, field[0], field[1]);
  dust(pen, trace, field, crust, own[0], random);
  const cuts = design(scoring).map(({ way, open }) => ({ open, way: turned ? way.map(([a, b]): Dot => [-b, a]) : way }));
  pen.clip(trace, () => pen.at(0, y, 1, (p) => openCuts(p, cuts, crust, 0.62 + scoring * 0.55, [field[0] * 0.95, field[1] * 0.95])));
};

const roundish = (points: number, wobble: number, rx = 1, ry = 1) => {
  const outline = Array.from({ length: points }, (_, i): Dot => {
    const r = 1 + Math.sin(i * 2.4) * wobble;
    return [Math.cos((i * TAU) / points) * rx * r, Math.sin((i * TAU) / points) * ry * r];
  });
  return (c: Ctx) => traceSmooth(c, outline);
};
const boule = plain(roundish(14, 0.014), [1, 1]);
const oval = plain(roundish(16, 0.012, 1.42, 0.9), [1.42, 0.9], true);
const threeCorner = plain((c) => traceSmooth(c, [[0, -1.0], [0.42, -0.72], [0.82, -0.02], [1.1, 0.6], [0.78, 0.9], [0, 0.86], [-0.78, 0.9], [-1.1, 0.6], [-0.82, -0.02], [-0.42, -0.72]]), [0.94, 0.86], false, 0.14);
const square = plain((c) => c.roundRect(-0.94, -0.94, 1.88, 1.88, 0.34), [0.98, 0.98]);
const heartLoaf = plain((c) => traceSmooth(c, [[0, -0.6], [0.42, -0.94], [0.96, -0.74], [1.08, -0.18], [0.7, 0.42], [0, 0.98], [-0.7, 0.42], [-1.08, -0.18], [-0.96, -0.74], [-0.42, -0.94]]), [0.94, 0.82], false, -0.06);

const stickTrace = (half: number, thick: number) => (c: Ctx) => {
  c.moveTo(-half, 0);
  c.bezierCurveTo(-half * 0.92, -thick * 0.9, -half * 0.6, -thick, 0, -thick);
  c.bezierCurveTo(half * 0.6, -thick, half * 0.92, -thick * 0.9, half, 0);
  c.bezierCurveTo(half * 0.92, thick * 0.9, half * 0.6, thick, 0, thick);
  c.bezierCurveTo(-half * 0.6, thick, -half * 0.92, thick * 0.9, -half, 0);
  c.closePath();
};
/** Two baguettes side by side with long slanted cuts */
const baguettes: Loaf = (pen, { crust, scoring, own, random }) => {
  const { look } = pen;
  for (const side of [-1, 1]) pen.at(side * 0.08, side * 0.5, 1, (p) => {
    const trace = stickTrace(1.94, 0.42);
    const tone = side < 0 ? crust : lerpColor(crust, baked(look, 0.2, 0.7), 0.4);
    shade(p, trace, 0.08);
    crustForm(p, tone, trace, 1.94, 0.42);
    dust(p, trace, [1.94, 0.42], tone, own[side < 0 ? 0 : 1] * 0.7 + 0.3, random);
    const n = Math.round(4 + scoring * 3);
    openCuts(p, Array.from({ length: n }, (_, i) => {
      const x = ((i + 0.5) / n - 0.5) * 3.2;
      return cut(0.11, [x - 0.34, 0.16], [x, 0.02], [x + 0.34, -0.18]);
    }), tone, 0.62 + scoring * 0.55);
  }, side * (0.02 + own[2] * 0.05));
};
/** Bread shaped like an ear of wheat */
const wheatEar: Loaf = (pen, { crust, scoring, own, random }) => {
  const parts: { x: number; y: number; turn: number }[] = [];
  for (let i = 0; i < 9; i++) parts.push({ x: -1.6 + i * 0.36, y: (i % 2 ? 1 : -1) * 0.22, turn: (i % 2 ? 1 : -1) * 0.62 });
  const bud = (c: Ctx) => traceSmooth(c, [[-0.34, -0.12], [0.1, -0.25], [0.52, -0.12], [0.8, 0.04], [0.46, 0.18], [0, 0.24], [-0.34, 0.12]]);
  for (const { x, y, turn } of parts) pen.at(x, y, 1, (p) => shade(p, bud), turn);
  pen.limb(crust, [[-1.9, 0], [0, 0.03], [1.5, 0]], [0.12, 0.2, 0.14], 0.045);
  for (const [i, { x, y, turn }] of parts.entries()) pen.at(x, y, 1, (p) => {
    crustForm(p, crust, bud, 0.7, 0.25, 0.2);
    if (own[0] < 0.75) dust(p, bud, [0.7, 0.24], crust, i % 3 ? 0.9 : 0.5, random);
    openCuts(p, [cut(0.08, [-0.12, 0.02], [0.2, -0.02], [0.58, 0.02])], crust, 0.62 + scoring * 0.55);
  }, turn);
};
/** A ring with leaves cut all the way round */
const crownLoaf: Loaf = (pen, { crust, scoring, own, random }) => {
  const trace = (c: Ctx) => {
    roundish(18, 0.02)(c);
    c.moveTo(0.36, 0);
    c.arc(0, 0, 0.36, 0, TAU, true);
  };
  shade(pen, trace);
  crustForm(pen, crust, trace, 1);
  dust(pen, trace, [1, 1], crust, own[0], random);
  const n = Math.round(7 + scoring * 5);
  openCuts(pen, own[1] < 0.5
    ? ring(n, (a) => [cut(0.075, polar(0.46, a), polar(0.66, a + 0.16), polar(0.9, a + 0.12))])
    : ring(n, (a) => [cut(0.055, polar(0.7, a), polar(0.6, a + 0.18), polar(0.48, a + 0.26)), cut(0.055, polar(0.7, a), polar(0.82, a + 0.16), polar(0.92, a + 0.22))]), crust, 0.62 + scoring * 0.55);
};
/** A tin loaf that has burst along the top */
const tinLoaf: Loaf = (pen, { crust, scoring, own, random }) => {
  const trace = (c: Ctx) => traceSmooth(c, [[-1.2, -0.72], [-0.4, -0.8], [0.4, -0.8], [1.2, -0.72], [1.32, 0], [1.2, 0.72], [0.4, 0.8], [-0.4, 0.8], [-1.2, 0.72], [-1.32, 0]]);
  shade(pen, trace);
  crustForm(pen, crust, trace, 1.32, 0.8);
  dust(pen, trace, [1.3, 0.8], crust, own[0] * 0.5 + 0.45, random);
  const side = Math.round(3 + scoring * 4);
  openCuts(pen, [
    cut(0.2, [-1.1, 0.05], [-0.4, -0.07], [0.4, 0.06], [1.1, -0.04]),
    ...both((s) => Array.from({ length: side }, (_, i) => {
      const x = ((i + 0.5) / side - 0.5) * 2;
      return cut(0.05, [x - 0.06, s * 0.36], [x + 0.03, s * 0.48], [x + 0.12, s * 0.64]);
    })),
  ], crust, 0.62 + scoring * 0.55);
};
/** A flat leaf with holes right through it */
const leafBread: Loaf = (pen, { crust, scoring, own, random }) => {
  const wide = 0.75 + scoring * 0.35;
  const hole = (c: Ctx, x: number, y: number, long: number, turn: number) => {
    const [ux, uy] = [Math.cos(turn), Math.sin(turn)];
    const at = (a: number, b: number): Dot => [x + ux * a - uy * b, y + uy * a + ux * b];
    c.moveTo(...at(-long, 0));
    c.quadraticCurveTo(...at(0, 0.17 * wide), ...at(long, 0));
    c.quadraticCurveTo(...at(0, -0.17 * wide), ...at(-long, 0));
    c.closePath();
  };
  const outside = (c: Ctx) => traceSmooth(c, [[-1.46, 0.04], [-1.0, -0.62], [-0.3, -0.92], [0.5, -0.78], [1.1, -0.42], [1.52, 0.06], [1.08, 0.5], [0.46, 0.8], [-0.3, 0.92], [-1.02, 0.64]]);
  const trace = (c: Ctx) => {
    outside(c);
    hole(c, 0.1, 0, 0.5, 0);
    for (const s of [-1, 1]) for (const [x, y] of [[-0.86, 0.3], [-0.3, 0.5], [0.3, 0.46], [0.84, 0.3]]) hole(c, x, y * s, 0.27, s * -1.0);
  };
  const { ctx, look } = pen;
  ctx.save();
  ctx.translate(0.07, 0.09);
  ctx.beginPath();
  trace(ctx);
  ctx.fillStyle = withAlpha(look.ink, 0.32);
  ctx.fill('evenodd');
  ctx.restore();
  ctx.beginPath();
  trace(ctx);
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(0.09, 2 / pen.pixel);
  ctx.strokeStyle = deep(look, crust, 0.72);
  ctx.stroke();
  const glow = ctx.createRadialGradient(-0.4, -0.4, 0.1, 0, 0, 1.55);
  glow.addColorStop(0, light(look, crust, 0.45));
  glow.addColorStop(0.5, crust);
  glow.addColorStop(1, deep(look, crust, 0.4));
  ctx.fillStyle = glow;
  ctx.fill('evenodd');
  const spots = rolls(random, 60);
  for (let i = 0; i < 20; i++) {
    const [a, r] = [spots[i] * TAU, i % 2 ? 0.86 : 0.7];
    pen.disc(i % 3 ? light(look, near(look, 130, 0.42), 0.05) : look.pale, Math.cos(a) * 1.4 * r, Math.sin(a) * 0.86 * r, 0.05, 0.024, spots[i + 20] * 3);
  }
  if (own[1] < 0.6) pen.stroke(withAlpha(look.pale, 0.55), 0.03, (c) => {
    c.moveTo(-1.2, -0.28);
    c.quadraticCurveTo(-0.7, -0.76, 0, -0.8);
  });
};
/** Seven rolls that have grown together, a cut in each */
const rollFlower: Loaf = (pen, { crust, scoring, own, random }) => {
  const at = (i: number): Dot => (i < 6 ? polar(0.64, (i * TAU) / 6 + 0.3) : [0, 0]);
  for (let i = 0; i < 7; i++) pen.at(...at(i), 0.39, (p) => shade(p, roundish(10, 0.02), 0.26));
  for (let i = 0; i < 7; i++) pen.at(...at(i), 0.39, (p) => {
    const tone = i % 3 === 1 ? deep(p.look, crust, 0.22) : i % 3 === 2 ? light(p.look, crust, 0.22) : crust;
    crustForm(p, tone, roundish(10, 0.02), 1);
    dust(p, roundish(10, 0.02), [1, 1], tone, (own[1] + i * 0.31) % 1, random);
    const rays = i % 2 ? 4 : 5;
    openCuts(p, i === 6 ? DESIGNS.star(0.3) : ring(rays, (a) => [cut(0.11, polar(0.06, a), polar(0.72, a))]), tone, 0.75 + scoring * 0.5);
  }, own[2] * 2 + i);
};
/** A tortoise: net cuts make a good shell */
const tortoise: Loaf = (pen, { crust, scoring, own, random }) => {
  const { look } = pen;
  const skin = lerpColor(crust, baked(look, 0.2, 0.76), 0.6);
  const shell = roundish(14, 0.01, 1, 0.82);
  shade(pen, shell);
  for (const [x, y, turn] of [[0.62, -0.74, -0.7], [0.62, 0.74, 0.7], [-0.62, -0.72, -2.3], [-0.62, 0.72, 2.3]]) pen.at(x, y, 1, (p) => p.ball(skin, 0, 0, 0.3, 0.2), turn);
  pen.poly(skin, [[-0.9, -0.12], [-1.24, 0], [-0.9, 0.12]]);
  pen.ball(skin, 1.12, 0, 0.32, 0.26);
  for (const s of [-1, 1]) pen.disc(look.ink, 1.26, s * 0.12, 0.045);
  pen.arc(look.ink, 0.03, 1.28, 0, 0.09, -0.7, 0.7);
  crustForm(pen, crust, shell, 1, 0.82);
  dust(pen, shell, [1, 0.82], crust, own[0] * 0.75, random);
  openCuts(pen, DESIGNS.net(scoring), crust, 0.75 + scoring * 0.55, [0.96, 0.8]);
};
/** A hedgehog: snipped with scissors */
const hedgehog: Loaf = (pen, { crust, scoring, random }) => {
  const { look } = pen;
  const skin = lerpColor(crust, baked(look, 0.2, 0.78), 0.65);
  const body = (c: Ctx) => traceSmooth(c, [[-1.16, 0.06], [-0.86, -0.6], [-0.1, -0.86], [0.56, -0.62], [0.86, -0.24], [1.3, 0], [0.86, 0.26], [0.56, 0.62], [-0.1, 0.86], [-0.86, 0.62]]);
  shade(pen, body);
  crustForm(pen, skin, body, 1.2, 0.84);
  pen.ball(look.ink, 1.26, 0, 0.09, 0.08, 0, 0);
  for (const s of [-1, 1]) pen.disc(look.ink, 0.86, s * 0.12, 0.05);
  const own = rolls(random, 60);
  const cols = Math.round(4 + scoring * 3);
  for (let col = cols - 1; col >= 0; col--) for (let i = -3; i <= 3; i++) {
    const x = 0.44 - (col / cols) * 1.44 + (i % 2) * 0.07;
    const y = i * 0.235;
    if ((x / 1.12) ** 2 + (y / 0.84) ** 2 > 0.86) continue;
    pen.at(x, y, 1, (p) => {
      p.facet(light(look, skin, 0.62), [0.1, -0.13], [0.18, 0], [0.1, 0.13], [-0.1, 0]);
      p.poly(deep(look, crust, 0.12 + own[(col * 7 + i + 3) % 60] * 0.2), [[0.09, -0.12], [0.06, 0.12], [-0.28, 0]], 0.03);
    }, (i * -0.12) + (own[(col * 5 + i + 9) % 60] - 0.5) * 0.3);
  }
};
/** A plait with seeds */
const plait: Loaf = (pen, { crust, own, random }) => {
  const { look } = pen;
  const strand = (c: Ctx) => traceSmooth(c, [[-0.4, -0.3], [0.02, -0.38], [0.36, -0.08], [0.46, 0.3], [0.14, 0.34], [-0.26, 0.12]]);
  const n = 7;
  const at = (i: number, s: number): Dot => [-1.22 + (i / (n - 1)) * 2.44 + (s > 0 ? 0.17 : 0), s * 0.3 * Math.sin(((i + 0.8) / (n + 0.6)) * Math.PI) ** 0.5];
  const size = (i: number) => 0.72 + 0.42 * Math.sin(((i + 0.8) / (n + 0.6)) * Math.PI);
  shade(pen, roundish(14, 0.02, 1.62, 0.72));
  pen.ball(deep(look, crust, 0.5), 0, 0, 1.5, 0.5);
  const seeds = rolls(random, 84);
  for (let i = 0; i < n; i++) for (const s of [-1, 1]) pen.at(...at(i, s), size(i), (p) => {
    crustForm(p, i % 2 ? crust : light(look, crust, 0.08), strand, 0.46, 0.4);
    p.stroke(withAlpha(look.pale, 0.55), 0.035, (c) => {
      c.moveTo(-0.24, -0.2);
      c.quadraticCurveTo(0.06, -0.28, 0.26, 0);
    });
    for (let k = 0; k < 5; k++) p.disc(own[0] < 0.5 ? look.ink : look.pale, (seeds[i * 5 + k] - 0.4) * 0.5, (seeds[i * 7 + k + 9] - 0.5) * 0.4, 0.032, 0.02, k);
  }, 0, s > 0);
};

interface Slot {
  /** Half width */
  half: number;
  draw: Loaf | 'baker' | 'extras';
}
const slot = (half: number, draw: Slot['draw']): Slot => ({ half, draw });
const EXTRAS = slot(0.62, 'extras');
/** Along a row of the table */
const ROW: readonly Slot[] = [
  slot(1, boule), slot(1.96, baguettes), slot(1, square), EXTRAS, slot(1.42, oval), slot(1.24, 'baker'), slot(1, boule), slot(1.14, threeCorner), EXTRAS, slot(1.96, wheatEar), slot(1.24, 'baker'), slot(1, boule), slot(1.5, leafBread), slot(1.06, crownLoaf), EXTRAS,
  slot(1.42, oval), slot(1.34, tortoise), slot(1, boule), slot(1.34, tinLoaf), slot(1.24, 'baker'), slot(1.08, heartLoaf), EXTRAS, slot(1.06, rollFlower), slot(1.42, oval), slot(1.6, plait), slot(1, boule), EXTRAS, slot(1.28, hedgehog), slot(1, square),
];

// ── What lies under a loaf ─────────

function underlay(pen: Pen, half: number, kind: number, colors: readonly [string, string], own: readonly number[]) {
  const { look } = pen;
  const [main, second] = colors;
  const [w, h] = [half + 0.2, 1.2];
  const wood = baked(look, 0.3, look.night ? 0.42 : 0.76);
  if (kind < 0.42) {
    // A cloth with stripes or checks, one corner turned over
    const cloth = (c: Ctx) => {
      c.moveTo(-w, -h);
      c.quadraticCurveTo(0, -h - 0.07, w, -h + 0.04);
      c.quadraticCurveTo(w + 0.06, 0, w - 0.02, h - 0.34);
      c.lineTo(w - 0.36, h);
      c.quadraticCurveTo(0, h + 0.05, -w + 0.03, h - 0.03);
      c.quadraticCurveTo(-w - 0.05, 0, -w, -h);
      c.closePath();
    };
    shade(pen, cloth, 0.06);
    pen.form(main, cloth, 0.03);
    pen.clip(cloth, () => {
      if (own[0] < 0.5) for (const t of [-0.86, -0.72, 0.72, 0.86]) {
        pen.line(second, 0.07, [-w * 1.1, h * t], [w * 1.1, h * t]);
        pen.line(second, 0.07, [w * t, -h * 1.1], [w * t, h * 1.1]);
      } else {
        const veil = withAlpha(second, 0.5);
        for (let x = -w; x < w; x += 0.4) pen.flat(veil, x, -h - 0.1, 0.2, h * 2 + 0.2);
        for (let y = -h; y < h; y += 0.4) pen.flat(veil, -w - 0.1, y, w * 2 + 0.2, 0.2);
      }
    });
    pen.poly(light(look, main, 0.45), [[w - 0.02, h - 0.34], [w - 0.36, h], [w - 0.42, h - 0.42]], 0.03);
  } else if (kind < 0.74) {
    // A board with a handle
    const board = (c: Ctx) => {
      c.roundRect(-w, -h * 0.92, w * 2, h * 1.84, 0.24);
      c.roundRect(w - 0.12, -0.17, 0.5, 0.34, 0.14);
    };
    shade(pen, board, 0.1);
    pen.form(wood, board, 0.045);
    pen.flat(wood, w - 0.2, -0.13, 0.24, 0.26);
    pen.disc(deep(look, wood, 0.6), w + 0.22, 0, 0.065);
    pen.stroke(deep(look, wood, 0.24), 0.022, (c) => {
      for (let i = 0; i < 6; i++) {
        const y = -h * 0.76 + i * h * 0.3;
        c.moveTo(-w + 0.1, y);
        c.bezierCurveTo(-w * 0.3, y + 0.12, w * 0.3, y - 0.12, w - 0.1, y + 0.04);
      }
    });
  } else if (kind < 0.9) {
    // A cooling rack
    const wire = look.night ? lerpColor(look.ink, look.pale, 0.62) : lerpColor(look.ink, look.pale, 0.3);
    pen.stroke(withAlpha(look.ink, 0.22), 0.05, (c) => c.roundRect(-w + 0.08, -h * 0.9 + 0.1, w * 2, h * 1.8, 0.16));
    pen.stroke(wire, 0.035, (c) => {
      for (let x = -w + 0.2; x < w; x += 0.2) {
        c.moveTo(x, -h * 0.9);
        c.lineTo(x, h * 0.9);
      }
    });
    pen.stroke(wire, 0.075, (c) => c.roundRect(-w, -h * 0.9, w * 2, h * 1.8, 0.16));
  }
}

// ── The baker, a mouse and butter ─────────

function drawBaker(pen: Pen, { crust, scoring, own, random }: Bake, apron: string) {
  const { look } = pen;
  const skin = pick(look.skins, own[3]);
  const shirt = distinct(skin, [pick(look.brights, own[4]), look.pale], 80);
  const cloth = distinct(shirt, [apron, look.pale, look.ink], 80);
  const task = own[5];
  pen.disc(withAlpha(look.ink, 0.28), 0.08, 0.32, 0.58, 0.36);
  if (task < 0.5) {
    // Kneads
    pen.disc(withAlpha(look.pale, 0.55), 0, -0.86, 0.8, 0.44);
    pen.blob(lerpColor(look.pale, near(look, 42, 0.8), 0.28), [[-0.52, -0.86], [-0.3, -1.18], [0.14, -1.14], [0.52, -1.0], [0.5, -0.7], [0.1, -0.58], [-0.36, -0.62]], 0.04);
    pen.curve(lerpColor(look.pale, look.ink, 0.25), 0.03, [[-0.2, -0.96], [0.04, -0.84], [0.28, -0.92]]);
  } else {
    // Dusts a loaf with flour
    pen.at(0, -0.94, 0.42, (p) => boule(p, { crust, scoring, own: [0.6, ...own.slice(1)], random, design: DESIGNS.star }));
    const puff = rolls(random, 24);
    pen.form(withAlpha(look.pale, 0.9), (c) => {
      for (let i = 0; i < 12; i++) {
        const [x, y] = [(puff[i] - 0.5) * 1.0, -0.72 - puff[i + 12] * 0.4];
        c.moveTo(x + 0.03, y);
        c.arc(x, y, 0.02 + puff[(i * 5) % 24] * 0.02, 0, TAU);
      }
    }, 0);
  }
  for (const side of [-1, 1]) {
    const hand: Dot = [side * (task < 0.5 ? 0.26 : 0.34), -0.72];
    pen.limb(skin, [[side * 0.42, 0.04], [side * 0.62, -0.34], hand], [0.12, 0.1, 0.075]);
    pen.limb(shirt, [[side * 0.4, 0.06], [side * 0.6, -0.24], [side * 0.58, -0.4]], [0.17, 0.145, 0.13]);
    pen.ball(skin, hand[0], hand[1] - 0.02, 0.1, 0.085);
    pen.stroke(skin, 0.05, (c) => {
      for (const f of [-1, 0, 1]) {
        c.moveTo(hand[0] + f * 0.05, hand[1] - 0.06);
        c.lineTo(hand[0] + f * 0.075 - side * 0.02, hand[1] - 0.15);
      }
    });
  }
  pen.blob(shirt, [[-0.54, 0.06], [-0.32, -0.2], [0, -0.24], [0.32, -0.2], [0.54, 0.06], [0.36, 0.3], [0, 0.36], [-0.36, 0.3]]);
  pen.stroke(cloth, 0.1, (c) => {
    c.moveTo(-0.24, 0.27);
    c.lineTo(-0.16, -0.16);
    c.moveTo(0.24, 0.27);
    c.lineTo(0.16, -0.16);
  });
  if (own[6] < 0.62) {
    pen.blob(look.pale, Array.from({ length: 18 }, (_, i): Dot => polar(i % 2 ? 0.44 : 0.36, (i * TAU) / 18, 0, -0.04)));
    pen.stroke(deep(look, look.pale, 0.28), 0.028, (c) => {
      for (let i = 0; i < 9; i++) {
        c.moveTo(...polar(0.12, (i * TAU) / 9, 0, -0.04));
        c.lineTo(...polar(0.33, (i * TAU) / 9, 0, -0.04));
      }
    });
    pen.arc(cloth, 0.06, 0, -0.04, 0.29, 3.6, 5.8);
  } else {
    // A headscarf, tied behind
    for (const side of [-1, 1]) pen.poly(cloth, [[side * 0.03, 0.2], [side * 0.26, 0.4], [side * 0.08, 0.44]]);
    pen.ball(skin, 0, -0.32, 0.07, 0.08);
    pen.ball(cloth, 0, -0.04, 0.33, 0.31);
    for (const [x, y] of [[-0.14, -0.14], [0.12, -0.18], [0, 0.02], [-0.18, 0.08], [0.18, 0.06]]) pen.disc(light(look, cloth, 0.75), x, y, 0.045);
  }
}

type Extra = (pen: Pen, own: readonly number[]) => void;

const mouse: Extra = (pen, own) => {
  const { look } = pen;
  const fur = look.single ? lerpColor(look.ink, look.pale, 0.62) : pick([lerpColor(look.ink, look.pale, 0.62), near(look, 28, 0.56), lerpColor(look.ink, look.pale, 0.88)], own[0]);
  const inside = near(look, 5, 0.74);
  pen.disc(withAlpha(look.ink, 0.28), 0.1, 0.16, 0.5, 0.74);
  pen.curve(inside, 0.07, [[0, 0.62], [0.3, 0.9], [0.62, 0.7], [0.8, 0.86]]);
  pen.blob(fur, [[0, -0.42], [0.3, -0.12], [0.4, 0.36], [0.2, 0.7], [-0.2, 0.7], [-0.4, 0.36], [-0.3, -0.12]], 0.06);
  for (const s of [-1, 1]) {
    pen.ball(fur, s * 0.32, -0.42, 0.24, 0.24, 0, 0.06);
    pen.disc(inside, s * 0.32, -0.42, 0.15);
  }
  pen.blob(fur, [[0, -0.92], [0.2, -0.62], [0.22, -0.34], [0, -0.22], [-0.22, -0.34], [-0.2, -0.62]], 0.06);
  for (const s of [-1, 1]) {
    pen.disc(look.ink, s * 0.1, -0.62, 0.045);
    pen.stroke(look.ink, 0.02, (c) => {
      c.moveTo(s * 0.05, -0.84);
      c.lineTo(s * 0.34, -0.92);
      c.moveTo(s * 0.05, -0.82);
      c.lineTo(s * 0.36, -0.78);
    });
  }
  pen.ball(near(look, 5, 0.5), 0, -0.93, 0.06, 0.05, 0, 0);
  // It carries a crumb
  pen.ball(light(look, near(look, 40, 0.8), 0.3), 0, -1.1, 0.17, 0.13, 0.3, 0.05);
  for (const s of [-1, 1]) pen.ball(inside, s * 0.14, -1.0, 0.06, 0.06, 0, 0.03);
};
const butter: Extra = (pen, own) => {
  const { look } = pen;
  const dish = distinct(near(look, 48, 0.86), [pick(look.brights, own[0]), look.ink], 90);
  const fat = light(look, near(look, 48, 0.86), 0.25);
  pen.disc(withAlpha(look.ink, 0.28), 0.08, 0.14, 1.0, 0.68);
  pen.ball(dish, 0, 0, 1.0, 0.66, 0, 0.05);
  pen.stroke(light(look, dish, 0.55), 0.05, (c) => c.ellipse(0, 0, 0.88, 0.55, 0, 0, TAU));
  pen.poly(deep(look, fat, 0.24), [[-0.52, -0.12], [0.4, -0.12], [0.4, 0.34], [-0.52, 0.34]], 0.05);
  pen.poly(fat, [[-0.52, -0.3], [0.4, -0.3], [0.4, 0.12], [-0.52, 0.12]], 0.04);
  pen.poly(light(look, fat, 0.5), [[0.46, 0.1], [0.62, -0.18], [0.74, 0.02], [0.6, 0.24]], 0.04);
  // A knife across it
  pen.at(0.12, -0.12, 1, (p) => {
    p.form(lerpColor(look.ink, look.pale, 0.78), (c) => {
      c.moveTo(-0.62, -0.07);
      c.quadraticCurveTo(-0.72, 0.08, -0.5, 0.08);
      c.lineTo(0.2, 0.05);
      c.lineTo(0.2, -0.07);
      c.closePath();
    }, 0.04);
    p.box(baked(look, 0.5, 0.36), 0.2, -0.09, 0.66, 0.16, 0.07, 0.04);
  }, -0.6);
};
const jam: Extra = (pen, own) => {
  const { look } = pen;
  const fruit = pick([near(look, 350, 0.42), near(look, 28, 0.6), near(look, 290, 0.38)], own[0]);
  pen.disc(withAlpha(look.ink, 0.28), 0.1, 0.16, 0.72);
  pen.ball(light(look, look.bg, 0.6), 0, 0, 0.72, 0.72, 0, 0.05);
  pen.disc(fruit, 0, 0, 0.58);
  for (const [x, y] of [[-0.2, -0.16], [0.2, 0.14], [-0.12, 0.26], [0.24, -0.24]]) pen.disc(deep(look, fruit, 0.35), x, y, 0.15, 0.12, x * 4);
  pen.arc(light(look, fruit, 0.7), 0.06, 0, 0, 0.44, 3.4, 4.6);
  pen.line(lerpColor(look.ink, look.pale, 0.7), 0.13, [0.1, -0.05], [0.86, -0.74]);
  pen.ball(lerpColor(look.ink, look.pale, 0.8), 0, 0.03, 0.2, 0.15, -0.7, 0.04);
};
const sheaf: Extra = (pen, own) => {
  const { look } = pen;
  const straw = near(look, 46, look.night ? 0.84 : 0.7);
  for (let i = -3; i <= 3; i++) pen.at(0, 0.42, 1, (p) => {
    p.line(deep(look, straw, 0.25), 0.05, [0, 0.4], [0, -0.8]);
    for (let k = 0; k < 4; k++) for (const s of [-1, 1]) p.ball(k % 2 ? straw : light(look, straw, 0.25), s * 0.075, -0.74 - k * 0.13, 0.06, 0.1, s * 0.45, 0.03);
  }, i * 0.17);
  pen.box(pick([near(look, 5, 0.45), near(look, 220, 0.42)], own[1]), -0.2, 0.42, 0.4, 0.16, 0.05, 0.04);
};
const slices: Extra = (pen, own) => {
  const { look } = pen;
  for (const i of [0, 1, 2]) pen.at((i - 1) * 0.42, (i - 1) * 0.12, 0.62, (p) => {
    const crumb = lerpColor(look.pale, near(look, 42, 0.8), 0.3);
    const outline: Dot[] = [[-0.66, 0.8], [-0.7, -0.1], [-0.8, -0.5], [-0.4, -0.84], [0.4, -0.84], [0.8, -0.5], [0.7, -0.1], [0.66, 0.8], [0, 0.84]];
    shade(p, (c) => traceSmooth(c, outline), 0.12);
    p.blob(baked(look, 0.42, 0.48), outline, 0.07);
    p.blob(crumb, outline.map(([x, y]): Dot => [x * 0.84, y * 0.86]), 0);
    for (let k = 0; k < 8; k++) p.disc(deep(look, crumb, 0.18), Math.sin(k * 2.4 + own[0] * 6) * 0.42, Math.cos(k * 1.7) * 0.5, 0.07, 0.045, k);
  }, (i - 1) * 0.22 + 0.1);
};
const bowl: Extra = (pen, own) => {
  const { look } = pen;
  const clay = pick(look.brights, own[0]);
  pen.disc(withAlpha(look.ink, 0.28), 0.1, 0.16, 0.86);
  pen.ball(clay, 0, 0, 0.86, 0.86, 0, 0.05);
  pen.disc(deep(look, clay, 0.35), 0, 0, 0.7);
  if (own[1] < 0.5) {
    pen.disc(look.pale, 0.02, 0.04, 0.62);
    pen.disc(deep(look, look.pale, 0.12), 0.2, 0.2, 0.3, 0.2, 0.5);
    pen.at(0.3, -0.22, 1, (p) => {
      p.line(baked(look, 0.3, 0.56), 0.15, [0.2, -0.2], [0.74, -0.68]);
      p.ball(baked(look, 0.3, 0.68), 0, 0, 0.26, 0.2, -0.7, 0.05);
      p.disc(look.pale, -0.01, 0.0, 0.17, 0.12, -0.7);
    });
  } else for (const [x, y, t] of [[-0.24, -0.16, 0.4], [0.26, -0.1, -0.7], [-0.02, 0.3, 1.2]]) {
    const shell = t < 0 ? light(look, near(look, 26, 0.74), 0.3) : look.pale;
    pen.ball(shell, x, y, 0.21, 0.28, t, 0.04);
    pen.disc(light(look, shell, 0.8), x - 0.06, y - 0.08, 0.06, 0.08, t);
  }
};
const buns: Extra = (pen, own) => {
  const { look } = pen;
  for (const [i, [x, y]] of ([[-0.36, -0.28], [0.42, -0.14], [-0.06, 0.44]] as const).entries()) pen.at(x, y, 0.44, (p) => {
    const crust = pick([baked(look, 0.3, 0.62), baked(look, 0.45, 0.48), baked(look, 0.2, 0.7)], (own[0] + i * 0.34) % 1);
    const trace = roundish(10, 0.02);
    shade(p, trace, 0.24);
    crustForm(p, crust, trace, 1);
    openCuts(p, i % 2 ? ring(4, (a) => [cut(0.12, polar(0.05, a), polar(0.74, a))]) : [cut(0.17, [-0.7, 0.1], [0, -0.06], [0.7, 0.08])], crust, 1);
  }, own[1] * 6 + i);
};
const EXTRA_LIST: readonly Extra[] = [mouse, butter, sheaf, jam, slices, mouse, bowl, butter];

// scheme-mode: semantic — bg tints the table, warm hues bake the crust, the palest colour is flour and crumb
export const scoredBreadLoaves: PatternGenerator = {
  name: 'scored-bread-loaves',
  displayName: 'Scored Bread Loaves',
  description:
    'A baker’s table full of fresh sourdough from above. Cuts in the crust have opened into stars, wheat ears, spirals, leaves and nets, dusted with flour, among baguettes, a tortoise loaf, bakers, butter, jam and a mouse with a crumb.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const loafSize = getParam(options, paramDefs, 'loafSize');
    // From three or four narrow cuts to loaves that are opened all over
    const scoring = mix(0.02, 1.15, (getParam(options, paramDefs, 'scoring') - 0.3) / 0.7);
    const bakery = getParam(options, paramDefs, 'bakery');
    const granularity = getParam(options, paramDefs, 'granularity');
    const scene = rolls(forkRand(rand), 6);
    const place = forkPlaces(rand);
    const { width, height } = options;

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights, single } = look;
    const tone = (red: number, level: number) => baked(look, red, level + (night ? 0.07 : 0) - (single && !night ? 0.08 : 0));
    const crusts = [tone(0.3, 0.6), tone(0.42, 0.5), tone(0.2, 0.68), tone(0.55, 0.38), tone(0.36, 0.55)];

    // Loaves shrink more slowly than the control grows and stop at a few pixels.
    const over = getOversampleScale(options);
    const short = Math.min(width, height) / over;
    const unit = Math.max(short / (granularity > 1 ? granularity ** 0.62 : granularity), Math.min(short, 72));
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.004);

    // ── The table
    const hue = brights[Math.floor(scene[0] * brights.length)];
    const table = single ? lerpColor(bg, night ? pale : ink, night ? 0.12 : 0.2) : night ? lerpColor(bg, hue, 0.24) : lerpColor(bg, light(look, hue, 0.1), 0.5);
    pen.flat(table, -w, -h, w * 2, h * 2);
    const plank = 0.17;
    for (let row = Math.floor(-h / plank) - 1; row * plank < h; row++) {
      const own = rolls(place(1, row), 8);
      const board = own[0] < 0.5 ? deep(look, table, 0.05 + own[1] * 0.06) : light(look, table, 0.04 + own[1] * 0.08);
      pen.flat(board, -w, row * plank, w * 2, plank);
      pen.flat(deep(look, table, 0.3), -w, row * plank - 0.0025, w * 2, 0.005);
      pen.stroke(deep(look, board, 0.12), 0.003, (c) => {
        for (let i = 0; i < 3; i++) {
          const y = (row + 0.22 + i * 0.28) * plank;
          for (let k = Math.floor(-w / 0.3) - 1; k * 0.3 < w + 0.3; k++) {
            const bend = Math.sin(k * 1.9 + own[2 + i] * 20) * 0.014;
            if (k * 0.3 <= -w - 0.3) c.moveTo(k * 0.3, y);
            else c.quadraticCurveTo((k - 0.5) * 0.3, y + bend, k * 0.3, y);
          }
        }
      });
    }
    // Flour that has settled on the wood
    for (let row = Math.floor(-h / 0.34) - 1; row <= h / 0.34 + 1; row++) for (let col = Math.floor(-w / 0.34) - 1; col <= w / 0.34 + 1; col++) {
      const own = rolls(place(2, row, col), 34);
      const [x, y] = [(col + own[0]) * 0.34, (row + own[1]) * 0.34];
      pen.form(withAlpha(pale, night ? 0.3 : 0.6), (c) => {
        for (let i = 0; i < 15; i++) {
          const [px, py] = polar(0.17 * Math.sqrt(own[i + 2]), own[i + 17] * TAU, x, y);
          const r = 0.0016 + own[(i * 7) % 30] * 0.004;
          c.moveTo(px + r, py);
          c.arc(px, py, r, 0, TAU);
        }
      }, 0);
    }

    // ── Rows of bread that wander a little
    const r = 0.187 * loafSize;
    const pitch = r * 2.36;
    interface Thing {
      x: number;
      y: number;
      slot: Slot;
      index: number;
      own: readonly number[];
      random: Rand;
      turn: number;
    }
    const things: Thing[] = [];
    const drift = (scene[1] - 0.5) * pitch;
    const first = Math.floor((-h - drift) / pitch) - 1;
    for (let row = first; row * pitch + drift < h + pitch; row++) {
      const start = rolls(place(3, row), 3);
      const from = Math.floor(start[0] * ROW.length);
      const wave = start[1] * TAU;
      const add = (k: number, near: number, way: 1 | -1) => {
        const index = (((from + k) % ROW.length) + ROW.length) % ROW.length;
        const item = ROW[index];
        const random = place(4, row, k);
        const own = rolls(random, 16);
        const half = (item.half + 0.17 + own[13] * 0.08) * r;
        const x = near + way * half;
        if (Math.abs(x) - half < w + 0.1) things.push({ x, y: row * pitch + drift + Math.sin(x * 2.6 + wave) * r * 0.2 + (own[14] - 0.5) * r * 0.16, slot: item, index: from + k + row * 5, own, random, turn: (own[15] - 0.5) * (item.half > 1.5 ? 0.22 : 0.5) });
        return near + way * half * 2;
      };
      const seam = (start[2] - 0.5) * r * 2;
      for (let k = 0, x = seam; x < w + 0.1; k++) x = add(k, x, 1);
      for (let k = -1, x = seam; x > -w - 0.1; k--) x = add(k, x, -1);
    }
    const linens = [pale, light(look, hue, 0.55), ...brights.map((color) => light(look, color, 0.25))];
    for (const { x, y, slot: { half, draw }, own, turn } of things) {
      if (typeof draw === 'string' || own[7] > 0.35 + bakery * 0.55) continue;
      const main = pick(linens, own[8]);
      pen.at(x, y, r, (p) => underlay(p, half, own[9], [main, distinct(main, [pick(brights, own[10]), pale, ink], 80)], own.slice(11)), turn * 0.5 + (own[12] - 0.5) * 0.16);
    }
    for (const { x, y, slot: { draw }, index, own, random, turn } of things) {
      const at = (n: number) => ((n % DESIGN_LIST.length) + DESIGN_LIST.length) % DESIGN_LIST.length;
      const bake: Bake = { crust: pick(crusts, own[2]), design: DESIGN_LIST[at(index * 4 + Math.floor(own[1] * 2))], scoring, own: own.slice(3), random };
      if (draw === 'extras') {
        for (const [i, dy] of [-0.52, 0.52].entries()) {
          const extra = own[3 + i] < 0.15 + bakery * 0.8 ? EXTRA_LIST[(((index + i * 3) % EXTRA_LIST.length) + EXTRA_LIST.length) % EXTRA_LIST.length] : buns;
          pen.at(x + (own[5 + i] - 0.5) * 0.02, y + dy * r, r * 0.53, (p) => extra(p, own.slice(6 + i)), (own[8 + i] - 0.5) * (extra === mouse ? 4 : 0.9), false, 0.05);
        }
      } else if (draw === 'baker') {
        if (own[5] < bakery * 1.05) pen.at(x, y + r * 0.62, r * 1.22, (p) => drawBaker(p, bake, pick(linens, own[6])), turn, false, 0.03);
        else pen.at(x, y, r, (p) => boule(p, bake), turn, false, 0.03);
      } else pen.at(x, y, r, (p) => {
        draw(p, bake);
        // Somebody has found a warm bed
        if (draw === crownLoaf && own[6] < bakery * 0.8) p.at(0, 0.02, 0.36, (q) => mouse(q, own.slice(7)), own[8] * TAU, false, 0.05);
      }, turn, false, 0.03);
    }
    ctx.restore();
  },
};
