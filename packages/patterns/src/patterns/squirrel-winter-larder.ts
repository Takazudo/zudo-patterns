import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, nearestHue, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'larderSize', label: 'Larder Size', type: 'slider', min: 0.85, max: 1.2, step: 0.01, defaultValue: 1 },
  { key: 'stock', label: 'Stock', type: 'slider', min: 0.4, max: 1, step: 0.01, defaultValue: 0.85 },
  { key: 'squirrels', label: 'Squirrels', type: 'slider', min: 0.5, max: 1, step: 0.01, defaultValue: 0.9 },
  granularityParam({ min: 0.8 }),
];


const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const mod = (value: number, by: number) => ((value % by) + by) % by;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (x: number, y: number, r: number, angle: number): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  let [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  // Equal colours get black or white as their second tone.
  if (contrastRatio(pale, ink) < 1.8) {
    if (lightness(pale) > 5) ink = lerpColor(ink, '#000000', 0.85);
    else pale = lerpColor(pale, '#ffffff', 0.85);
  }
  const strong = fgColors.filter((color) => contrastRatio(color, ink) >= 1.12 && contrastRatio(color, pale) >= 1.12);
  return {
    bg,
    ink,
    pale,
    brights: strong.length > 0 ? strong : [0.62, 0.34, 0.8].map((by) => lerpColor(ink, pale, by)),
    single: strong.length === 0,
    night: bg === ink || (bg !== pale && lightness(bg) < contrastRatio(bg, '#ffffff')),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp01(Math.log(lightness(color) / lightness(ink)) / span);
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

/** The palette colour closest to a hue, at a given brightness */
const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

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

function traceStraight(ctx: Ctx, points: readonly Dot[]) {
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
}

interface Spot {
  x: number;
  y: number;
  /** Half width */
  w: number;
  /** Heading */
  a: number;
}

/** Points along a smooth line, with half a width and a heading at each of them. */
function sampleLimb(points: readonly Dot[], widths: readonly number[], steps: number): Spot[] {
  const at = <T,>(list: readonly T[], i: number) => list[Math.max(0, Math.min(list.length - 1, i))];
  const result: Spot[] = [];
  const last = points.length - 1;
  const add = (x: number, y: number, w: number) => result.push({ x, y, w, a: 0 });
  for (let i = 0; i < last; i++) {
    const [a, b, c, d] = [at(points, i - 1), at(points, i), at(points, i + 1), at(points, i + 2)];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      const w = (i + t) * ((widths.length - 1) / last);
      add(spline(0), spline(1), mix(at(widths, Math.floor(w)), at(widths, Math.floor(w) + 1), w % 1));
    }
  }
  add(points[last][0], points[last][1], at(widths, widths.length - 1));
  result.forEach((spot, i) => {
    const [a, b] = [result[Math.max(0, i - 1)], result[Math.min(result.length - 1, i + 1)]];
    spot.a = Math.atan2(b.y - a.y, b.x - a.x);
  });
  return result;
}

/** The outline of a limb between two of its spots, round at the ends that are free. */
function traceLimb(ctx: Ctx, spots: readonly Spot[], more = 0, roundStart = true, roundEnd = true) {
  spots.forEach(({ x, y, w, a }, i) => {
    const [px, py] = [x + Math.sin(a) * (w + more), y - Math.cos(a) * (w + more)];
    if (i) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  });
  const end = spots[spots.length - 1];
  if (roundEnd) ctx.arc(end.x, end.y, end.w + more, end.a - Math.PI / 2, end.a + Math.PI / 2);
  for (let i = spots.length - 1; i >= 0; i--) {
    const { x, y, w, a } = spots[i];
    ctx.lineTo(x - Math.sin(a) * (w + more), y + Math.cos(a) * (w + more));
  }
  const start = spots[0];
  if (roundStart) ctx.arc(start.x, start.y, start.w + more, start.a + Math.PI / 2, start.a + Math.PI * 1.5);
  ctx.closePath();
}

type Paint = string | CanvasGradient;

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
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.1 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
    ctx.fill();
  }
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceStraight(ctx, points), rim);
  }
  blob(color: Paint, points: readonly Dot[], rim?: number, edge?: string) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim, edge);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), 0);
  }
  /** Many small discs of one colour */
  dots(color: Paint, r: number, spots: readonly Dot[]) {
    this.form(
      color,
      (ctx) => {
        for (const [x, y] of spots) {
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, TAU);
        }
      },
      0,
    );
  }
  /** A smooth patch without a rim */
  patch(color: Paint, points: readonly Dot[]) {
    this.blob(color, points, 0);
  }
  facet(color: Paint, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths along the line, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 70 ? 7 : 4);
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = deep(look, color, 0.72);
      ctx.beginPath();
      traceLimb(ctx, spots, Math.max(rim, 1.1 / pixel) / 2);
      ctx.fill();
    }
    ctx.fillStyle = flatColor ?? color;
    ctx.beginPath();
    traceLimb(ctx, spots);
    ctx.fill();
  }
  line(color: Paint, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))));
  }
  /** Many short lines of one colour */
  lines(color: Paint, width: number, list: readonly (readonly [Dot, Dot])[]) {
    this.stroke(color, width, (ctx) => {
      for (const [from, to] of list) {
        ctx.moveTo(...from);
        ctx.lineTo(...to);
      }
    });
  }
  curve(color: Paint, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: Paint, width: number, x: number, y: number, r: number, from: number, to: number) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: Paint, width: number, trace: (ctx: Ctx) => void) {
    const { ctx } = this;
    ctx.strokeStyle = this.flatColor ?? color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  clip(trace: (ctx: Ctx) => void, draw: () => void, rule: CanvasFillRule = 'nonzero') {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip(rule);
    draw();
    ctx.restore();
  }
}

interface Kit {
  brights: readonly string[];
  nut: string;
  nut2: string;
  nut3: string;
  wood: string;
  cream: string;
  red: string;
  gold: string;
  green: string;
  blue: string;
}

// ── Stock ───────────────────────────────────────────────────────────────────

/** Everything in stock fills a circle of radius 1. */
type Good = (pen: Pen, kit: Kit, tone: number) => void;

const acorn: Good = (pen, kit, tone) => {
  const { look } = pen;
  const color = [kit.nut, kit.nut2, kit.nut3][Math.floor(tone * 3)];
  const cap = deep(look, color, 0.42);
  pen.blob(color, [[-0.7, -0.2], [-0.66, 0.36], [-0.34, 0.76], [0, 0.98], [0.34, 0.76], [0.66, 0.36], [0.7, -0.2], [0, -0.4]], 0.1);
  if (pen.pixel > 7) pen.curve(light(look, color, 0.5), 0.13, [[-0.44, 0], [-0.42, 0.32], [-0.24, 0.58]]);
  pen.line(cap, 0.18, [0, -0.7], [0.08, -0.98]);
  pen.form(cap, (c) => {
    c.moveTo(-0.84, -0.16);
    c.bezierCurveTo(-0.86, -0.98, 0.86, -0.98, 0.84, -0.16);
    c.quadraticCurveTo(0, 0.08, -0.84, -0.16);
  }, 0.1);
  if (pen.pixel > 9) pen.lines(light(look, cap, 0.3), 0.07, [-0.45, -0.15, 0.15, 0.45].flatMap((x): [Dot, Dot][] => [[[x, -0.56], [x + 0.12, -0.4]], [[x + 0.02, -0.28], [x + 0.14, -0.14]]]));
};
const hazelnut: Good = (pen, kit) => {
  const color = kit.nut2;
  pen.blob(color, [[0, -0.98], [0.62, -0.68], [0.92, 0.02], [0.6, 0.72], [0, 0.88], [-0.6, 0.72], [-0.92, 0.02], [-0.62, -0.68]], 0.1);
  pen.patch(light(pen.look, color, 0.45), [[-0.72, 0.5], [0, 0.34], [0.72, 0.5], [0.46, 0.8], [0, 0.88], [-0.46, 0.8]]);
  if (pen.pixel > 8) pen.lines(deep(pen.look, color, 0.3), 0.06, [[[0.1, -0.8], [0.18, 0.2]], [[0.4, -0.62], [0.58, 0.18]]]);
  pen.curve(light(pen.look, color, 0.6), 0.12, [[-0.62, -0.1], [-0.5, -0.46], [-0.28, -0.66]]);
};
const walnut: Good = (pen, kit) => {
  const color = light(pen.look, kit.nut, 0.18);
  const dark = deep(pen.look, color, 0.42);
  pen.blob(color, [[0, -0.98], [0.66, -0.76], [0.96, -0.06], [0.72, 0.66], [0, 0.96], [-0.72, 0.66], [-0.96, -0.06], [-0.66, -0.76]], 0.1);
  pen.curve(dark, 0.12, [[0, -0.96], [0.08, -0.3], [-0.06, 0.3], [0, 0.94]]);
  if (pen.pixel > 8) for (const s of [-1, 1]) {
    pen.curve(dark, 0.07, [[s * 0.22, -0.62], [s * 0.5, -0.44], [s * 0.34, -0.14], [s * 0.66, 0.08]]);
    pen.curve(dark, 0.07, [[s * 0.18, 0.12], [s * 0.42, 0.28], [s * 0.26, 0.56], [s * 0.5, 0.6]]);
  }
};
const chestnut: Good = (pen, kit) => {
  const color = deep(pen.look, lerpColor(kit.nut, kit.red, 0.35), 0.22);
  pen.blob(color, [[0, -0.98], [0.4, -0.72], [0.92, -0.3], [0.9, 0.34], [0.5, 0.76], [0, 0.84], [-0.5, 0.76], [-0.9, 0.34], [-0.92, -0.3], [-0.4, -0.72]], 0.1);
  pen.disc(light(pen.look, kit.nut2, 0.5), 0, 0.56, 0.56, 0.24);
  pen.curve(light(pen.look, color, 0.7), 0.14, [[-0.66, 0], [-0.58, -0.3], [-0.32, -0.52]]);
};
const cone: Good = (pen, kit) => {
  const color = deep(pen.look, kit.nut, 0.18);
  pen.ball(deep(pen.look, color, 0.35), 0, 0, 0.72, 0.98, 0, 0.1);
  for (let row = 0; row < 5; row++) for (let i = 0; i < 3 + (row % 2); i++) {
    const y = -0.66 + row * 0.36;
    const wide = 0.7 * Math.sqrt(Math.max(0.1, 1 - (y / 1.05) ** 2));
    const x = (((i + 0.5) / (3 + (row % 2))) * 2 - 1) * wide;
    pen.form(light(pen.look, color, 0.12 + (i % 2) * 0.12), (c) => c.ellipse(x, y, 0.24, 0.22, 0, 0, Math.PI), 0.06);
  }
};
const mushroom: Good = (pen, kit, tone) => {
  const color = tone < 0.6 ? kit.red : kit.nut2;
  pen.blob(kit.cream, [[-0.24, -0.1], [-0.2, 0.4], [-0.36, 0.86], [0, 0.98], [0.36, 0.86], [0.2, 0.4], [0.24, -0.1]], 0.1);
  pen.form(color, (c) => {
    c.moveTo(-0.96, 0.08);
    c.bezierCurveTo(-0.9, -1.2, 0.9, -1.2, 0.96, 0.08);
    c.quadraticCurveTo(0, 0.3, -0.96, 0.08);
  }, 0.1);
  pen.dots(kit.cream, 0.13, [[-0.48, -0.28], [0.06, -0.58], [0.48, -0.2], [0, -0.1]]);
};
const button: Good = (pen, kit, tone) => {
  const color = pick(kit.brights, tone);
  pen.ball(color, 0, 0, 0.95, 0.95, 0, 0.1);
  pen.stroke(deep(pen.look, color, 0.35), 0.09, (c) => c.arc(0, 0, 0.64, 0, TAU));
  pen.dots(deep(pen.look, color, 0.75), 0.13, [[-0.22, -0.22], [0.22, -0.22], [-0.22, 0.22], [0.22, 0.22]]);
  pen.arc(light(pen.look, color, 0.6), 0.1, 0, 0, 0.8, 3.4, 4.6);
};
const key: Good = (pen, kit) => {
  const dark = deep(pen.look, kit.gold, 0.7);
  for (const [color, wide] of [[dark, 0.13], [kit.gold, 0]] as const) {
    pen.stroke(color, 0.2 + wide, (c) => c.ellipse(-0.55, 0, 0.32, 0.32, 0, 0, TAU));
    pen.line(color, 0.19 + wide, [-0.2, 0], [0.92, 0]);
    pen.lines(color, 0.17 + wide, [[[0.6, 0], [0.6, 0.34]], [[0.86, 0], [0.86, 0.42]]]);
  }
  pen.arc(kit.cream, 0.07, -0.55, 0, 0.32, 3.4, 4.8);
};
const apple: Good = (pen, kit, tone) => {
  const color = tone < 0.5 ? kit.red : kit.green;
  pen.line(deep(pen.look, kit.wood, 0.4), 0.14, [0, -0.55], [0.1, -0.98]);
  pen.blob(color, [[0, -0.62], [0.42, -0.78], [0.9, -0.36], [0.78, 0.46], [0.34, 0.9], [0, 0.8], [-0.34, 0.9], [-0.78, 0.46], [-0.9, -0.36], [-0.42, -0.78]], 0.1);
  pen.blob(kit.green, [[0.1, -0.76], [0.4, -1.04], [0.7, -0.96], [0.44, -0.72]], 0.08);
  pen.curve(light(pen.look, color, 0.65), 0.13, [[-0.62, 0.02], [-0.58, -0.32], [-0.38, -0.5]]);
};
const berries: Good = (pen, kit) => {
  for (const [x, y] of [[-0.42, 0.34], [0.46, 0.36], [0.02, -0.4]]) {
    pen.ball(kit.red, x, y, 0.5, 0.5, 0, 0.1);
    pen.disc(light(pen.look, kit.red, 0.7), x - 0.16, y - 0.18, 0.12);
    pen.disc(deep(pen.look, kit.red, 0.6), x + 0.18, y + 0.2, 0.09);
  }
};
const biscuit: Good = (pen, kit) => {
  const color = light(pen.look, kit.nut2, 0.25);
  pen.blob(color, Array.from({ length: 12 }, (_, i): Dot => polar(0, 0, i % 2 ? 0.98 : 0.86, (i / 12) * TAU)), 0.1);
  pen.dots(deep(pen.look, kit.nut, 0.6), 0.13, [[-0.4, -0.3], [0.2, -0.46], [0.48, 0.1], [-0.1, 0.12], [-0.46, 0.36], [0.16, 0.56]]);
};
const bauble: Good = (pen, kit, tone) => {
  const color = pick(kit.brights, tone);
  pen.box(kit.gold, -0.2, -1, 0.4, 0.26, 0.06, 0.08);
  pen.ball(color, 0, 0.1, 0.84, 0.84, 0, 0.1);
  pen.curve(kit.cream, 0.13, [[-0.78, 0.2], [-0.4, 0.02], [0, 0.26], [0.4, 0.02], [0.78, 0.2]]);
  pen.disc(light(pen.look, color, 0.75), -0.34, -0.3, 0.2, 0.13, -0.7);
};
const thimble: Good = (pen, kit) => {
  const color = lerpColor(kit.blue, kit.cream, 0.55);
  pen.form(color, (c) => {
    c.moveTo(-0.72, 0.8);
    c.lineTo(-0.5, -0.5);
    c.quadraticCurveTo(0, -1.2, 0.5, -0.5);
    c.lineTo(0.72, 0.8);
    c.quadraticCurveTo(0, 1.02, -0.72, 0.8);
  }, 0.1);
  pen.dots(deep(pen.look, color, 0.4), 0.075, [[-0.3, -0.36], [0, -0.42], [0.3, -0.36], [-0.36, -0.06], [-0.12, -0.02], [0.12, -0.02], [0.36, -0.06], [-0.4, 0.26], [0, 0.32], [0.4, 0.26]]);
  pen.curve(deep(pen.look, color, 0.4), 0.1, [[-0.66, 0.54], [0, 0.72], [0.66, 0.54]]);
};
const conker: Good = (pen, kit) => {
  const color = kit.green;
  pen.poly(color, Array.from({ length: 22 }, (_, i): Dot => polar(0, 0, i % 2 ? 0.74 : 1, (i / 22) * TAU)), 0.09);
  pen.blob(deep(pen.look, lerpColor(kit.nut, kit.red, 0.3), 0.15), [[-0.52, -0.24], [0, -0.52], [0.52, -0.2], [0.44, 0.3], [0, 0.5], [-0.46, 0.26]], 0.09);
  pen.curve(kit.cream, 0.09, [[-0.3, 0], [-0.22, -0.2], [0, -0.3]]);
};
const snailShell: Good = (pen, kit, tone) => {
  const color = light(pen.look, pick(kit.brights, tone), 0.3);
  pen.ball(color, 0, 0, 0.94, 0.88, 0, 0.1);
  pen.curve(deep(pen.look, color, 0.5), 0.12, Array.from({ length: 20 }, (_, i): Dot => polar(0.06, 0.04, 0.78 * (1 - i / 21), i * 0.68)));
};

/** What goes on the pile, with its size in units and how often */
const GOODS: readonly [Good, number, number][] = [
  [acorn, 0.046, 9], [hazelnut, 0.038, 5], [walnut, 0.052, 4], [chestnut, 0.045, 4], [cone, 0.066, 3], [mushroom, 0.056, 2.4], [button, 0.034, 2.2],
  [apple, 0.068, 1.3], [berries, 0.036, 2], [biscuit, 0.05, 1.2], [bauble, 0.044, 1.2], [thimble, 0.036, 1.2], [conker, 0.056, 1.6], [snailShell, 0.04, 1],
];
const WEIGHT = GOODS.reduce((sum, [, , often]) => sum + often, 0);

function goodAt(roll: number): number {
  let left = roll * WEIGHT;
  return Math.max(0, GOODS.findIndex(([, , often]) => (left -= often) < 0));
}

// ── Packing ─────────────────────────────────────────────────────────────────

interface Lying {
  x: number;
  y: number;
  r: number;
  a: number;
  kind: number;
  tone: number;
}
const BULGE = 2.5;
/** Half the height of a chamber with half axes a and b at x */
const vault = (x: number, a: number, b: number) => (Math.abs(x) >= a ? 0 : b * (1 - Math.abs(x / a) ** BULGE) ** (1 / BULGE));

/** How far a ball falls at x before it touches the floor or the pile */
function fall(pile: readonly Lying[], x: number, r: number, a: number, b: number): number {
  let y = vault(x, a - r, b - r);
  for (const other of pile) {
    const dx = other.x - x;
    const reach = other.r + r;
    if (Math.abs(dx) < reach) y = Math.min(y, other.y - Math.sqrt(reach * reach - dx * dx));
  }
  return y;
}

/** Everything drops into the deepest free hollow, until the pile has grown up to the line `top`. */
function heap(rand: Rand, a: number, b: number, top: (x: number) => number, sorted: number): Lying[] {
  const pile: Lying[] = [];
  for (let n = 0, full = 0; n < 130 && full < 7; n++) {
    const [kindRoll, sizeRoll, turn, offset, tone, stray] = rolls(rand, 6);
    const kind = sorted >= 0 && stray < 0.86 ? sorted : goodAt(kindRoll);
    const r = GOODS[kind][1] * mix(0.8, 1.16, sizeRoll);
    let [best, bestX, bestY] = [-Infinity, 0, 0];
    for (let i = 0; i < 30; i++) {
      const x = mix(-a + r, a - r, (i + offset) / 30);
      const y = fall(pile, x, r, a, b);
      const depth = y - top(x);
      if (depth > best) [best, bestX, bestY] = [depth, x, y];
    }
    if (best < r * 0.5) full++;
    else pile.push({ x: bestX, y: bestY, r, a: turn * TAU, kind, tone });
  }
  return pile;
}

// ── Squirrels ───────────────────────────────────────────────────────────────

interface Fur {
  coat: string;
  belly: string;
  tail: string;
  striped: boolean;
}
type Mood = 'open' | 'happy' | 'shut' | 'worried' | 'wide';

function brush(pen: Pen, color: string, points: readonly Dot[], widths: readonly number[]) {
  const { look } = pen;
  const spots = sampleLimb(points, widths, 5);
  const side = (s: number) => spots.map(({ x, y, w, a }, i): Dot => polar(x, y, w * (i % 2 ? 1.1 : 0.98), a + (s * Math.PI) / 2));
  const last = spots[spots.length - 1];
  pen.blob(color, [...side(-1), polar(last.x, last.y, last.w * 1.5, last.a), ...side(1).reverse()]);
  pen.curve(light(look, color, 0.14), widths[1] * 0.9, spots.slice(3, -3).map(({ x, y }): Dot => [x, y]));
  if (pen.pixel > 45) for (const [tone, near2, far2] of [[light(look, color, 0.42), 0.12, 0.42], [deep(look, color, 0.34), 0.56, 0.9]] as const) pen.lines(tone, 0.016, spots.slice(2, -1).flatMap(({ x, y, w, a }, i): [Dot, Dot][] => [1, -1].map((s) => {
    const inner = polar(x, y, w * (near2 + (i % 2) * 0.1), a + s * 1.3);
    return [inner, polar(...inner, w * (far2 - near2), a + s * 0.62)];
  })));
}

const TAIL_UP: readonly Dot[] = [[-0.12, -0.08], [-0.4, -0.1], [-0.52, -0.42], [-0.4, -0.76], [-0.5, -1.02], [-0.72, -1.0]];
const TAIL_WIDE = [0.08, 0.15, 0.19, 0.19, 0.15, 0.07] as const;

function drawHead(pen: Pen, kit: Kit, { coat, belly, striped }: Fur, x: number, y: number, turn: number, mood: Mood, full = false) {
  const { look } = pen;
  pen.at(x, y, 1, (head) => {
    for (const [ex, tip] of [[-0.02, -0.02], [-0.13, -0.17]]) {
      head.blob(coat, [[ex + 0.075, -0.13], [ex + 0.05, -0.25], [tip, -0.33], [ex - 0.05, -0.22], [ex - 0.055, -0.09]]);
      head.lines(deep(look, coat, 0.4), 0.02, [[[tip, -0.31], [tip - 0.035, -0.41]], [[tip + 0.012, -0.31], [tip + 0.014, -0.42]]]);
      head.patch(light(look, coat, 0.35), [[ex + 0.04, -0.14], [ex + 0.03, -0.22], [tip + 0.005, -0.28], [ex - 0.02, -0.16]]);
    }
    head.blob(coat, [[-0.2, 0.02], [-0.18, -0.13], [-0.04, -0.2], [0.1, -0.17], [0.2, -0.06], [0.27, 0.03], [0.24, 0.1], [0.1, 0.17], [-0.08, 0.17]]);
    if (striped) head.lines(kit.cream, 0.03, [[[0.14, -0.09], [-0.12, -0.12]]]);
    if (full) head.ball(light(look, coat, 0.2), 0.1, 0.1, 0.17, 0.145);
    head.patch(belly, [[0.27, 0.03], [0.17, 0.01], [0.07, 0.06], [0.04, 0.14], [0.12, 0.165], [0.24, 0.1]]);
    head.disc(look.ink, 0.27, 0.015, 0.035, 0.028);
    head.curve(look.ink, 0.016, [[0.25, 0.07], [0.2, 0.095], [0.15, 0.08]]);
    head.form(kit.cream, (c) => c.rect(0.195, 0.09, 0.034, 0.042), 0.012);
    head.disc(withAlpha(kit.red, 0.4), 0.02, 0.07, 0.05, 0.036);
    const [ex, ey] = [0.085, -0.05];
    if (mood === 'happy') head.arc(look.ink, 0.024, ex, ey + 0.02, 0.045, Math.PI * 1.08, Math.PI * 1.92);
    else if (mood === 'shut') head.arc(look.ink, 0.024, ex, ey - 0.012, 0.045, 0.3, Math.PI - 0.3);
    else {
      head.disc(light(look, coat, 0.7), ex, ey, 0.072, 0.066);
      head.disc(look.ink, ex + 0.008, ey, mood === 'wide' ? 0.042 : 0.05);
      head.disc(look.pale, ex + 0.024, ey - 0.018, 0.017);
      if (mood === 'worried') head.line(look.ink, 0.022, [ex - 0.07, ey - 0.085], [ex + 0.045, ey - 0.12]);
    }
  }, turn);
}

function drawArm(pen: Pen, { coat }: Fur, from: Dot, to: Dot, bend = 0.09) {
  const [mx, my] = between(from, to, 0.5);
  const far = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
  pen.limb(coat, [from, [mx - ((to[1] - from[1]) / far) * bend, my + ((to[0] - from[0]) / far) * bend], to], [0.066, 0.05, 0.04]);
  const a = Math.atan2(to[1] - my, to[0] - mx);
  pen.lines(deep(pen.look, coat, 0.5), 0.024, [-0.5, 0, 0.5].map((s): [Dot, Dot] => [polar(...to, 0.02, a + s), polar(...to, 0.062, a + s)]));
}

interface Pose {
  mood?: Mood;
  lean?: number;
  head?: readonly [number, number, number];
  full?: boolean;
  /** Where the hands are, the far one first */
  hands?: readonly [Dot, Dot];
  /** Drawn between body and near arm, and on top of everything */
  held?: (pen: Pen) => void;
  over?: (pen: Pen) => void;
  tail?: readonly Dot[];
  scarf?: boolean;
}

/** Sits on y = 0, looks to the right and is about 1.15 units high */
function drawSquirrel(pen: Pen, kit: Kit, fur: Fur, { mood = 'open', lean = 0, head = [0.1, -0.74, 0], full, hands = [[0.3, -0.4], [0.24, -0.36]], held, over, tail = TAIL_UP, scarf }: Pose) {
  const { coat, belly } = fur;
  const { look } = pen;
  pen.at(0, 0, 1, (own) => {
    brush(own, fur.tail, tail, TAIL_WIDE);
    drawArm(own, { ...fur, coat: deep(look, coat, 0.2) }, [0.12, -0.52], hands[0], 0.05);
    own.ball(deep(look, coat, 0.22), 0.2, -0.03, 0.12, 0.045);
    const body: Dot[] = [[-0.16, 0.01], [-0.26, -0.18], [-0.2, -0.42], [-0.07, -0.62], [0.1, -0.64], [0.21, -0.48], [0.25, -0.24], [0.2, -0.01]];
    own.blob(coat, body);
    own.clip((c) => traceSmooth(c, body), () => {
      own.patch(belly, [[0.13, -0.62], [0.09, -0.4], [0.07, -0.16], [0.14, 0.05], [0.4, 0.05], [0.4, -0.6]]);
      if (fur.striped) for (const [color, x] of [[look.ink, 0], [kit.cream, 0.045], [look.ink, 0.09]] as const) own.curve(color, 0.035, [[-0.08 + x, -0.62], [-0.19 + x, -0.38], [-0.21 + x, -0.1]]);
    });
    own.ball(coat, -0.04, -0.15, 0.19, 0.165, -0.3);
    own.ball(coat, 0.1, -0.025, 0.14, 0.045);
    drawHead(own, kit, fur, ...head, mood, full);
    if (scarf) {
      own.curve(deep(look, kit.red, 0.6), 0.135, [[-0.06, -0.62], [0.08, -0.565], [0.21, -0.59]]);
      own.curve(kit.red, 0.1, [[-0.06, -0.62], [0.08, -0.565], [0.21, -0.59]]);
      own.blob(kit.red, [[-0.06, -0.64], [-0.02, -0.58], [-0.1, -0.36], [-0.21, -0.4]]);
      own.lines(kit.cream, 0.03, [[[-0.09, -0.52], [-0.02, -0.5]], [[-0.13, -0.45], [-0.06, -0.42]]]);
    }
    held?.(own);
    drawArm(own, fur, [0.03, -0.5], hands[1]);
    over?.(own);
  }, lean);
}

/** A good in somebody's hands */
const carry = (pen: Pen, kit: Kit, good: Good, x: number, y: number, r: number, turn = 0, tone = 0.1) => pen.at(x, y, r, (own) => good(own, kit, tone), turn, false, 0.1);

function drawPaper(pen: Pen, kit: Kit, points: readonly Dot[], rows: number) {
  pen.poly(kit.cream, points);
  const [a, b, c, d] = points;
  for (let i = 0; i < rows; i++) {
    const t = (i + 0.7) / (rows + 0.4);
    const [left, right] = [between(a, d, t), between(b, c, t)];
    carry(pen, kit, i % 3 === 2 ? walnut : acorn, ...between(left, right, 0.24), 0.035);
    pen.line(kit.green, 0.022, between(left, right, 0.52), [between(left, right, 0.62)[0], between(left, right, 0.62)[1] + 0.02], between(left, right, 0.86));
  }
}

type Scene = (pen: Pen, kit: Kit, fur: Fur, tone: number) => void;

const SCENES: readonly Scene[] = [
  // Counts on its fingers
  (pen, kit, fur) => drawSquirrel(pen, kit, fur, { mood: 'open', head: [0.1, -0.74, -0.1], hands: [[0.36, -0.42], [0.42, -0.68]], over: (own) => {
    for (const [i, x] of [0.52, 0.66, 0.8].entries()) carry(own, kit, acorn, x, -0.09, 0.085, 0, i * 0.33);
  } }),
  // Which one is larger?
  (pen, kit, fur) => drawSquirrel(pen, kit, fur, { mood: 'wide', head: [0.1, -0.76, 0.05], hands: [[0.44, -0.6], [0.32, -0.26]], held: (own) => {
    carry(own, kit, walnut, 0.5, -0.7, 0.12);
    carry(own, kit, acorn, 0.42, -0.3, 0.13, 0.4, 0.5);
  } }),
  // Has forgotten where the rest is
  (pen, kit, fur) => {
    drawSquirrel(pen, kit, fur, { mood: 'worried', head: [0.09, -0.74, 0.12], hands: [[0.28, -0.36], [0.02, -0.94]] });
    pen.dots(kit.cream, 0.03, [[0.36, -0.92]]);
    pen.dots(kit.cream, 0.045, [[0.45, -1.02]]);
    pen.blob(kit.cream, [[0.42, -1.2], [0.52, -1.38], [0.72, -1.44], [0.94, -1.36], [1.02, -1.18], [0.92, -1.02], [0.7, -0.98], [0.5, -1.04]]);
    for (let i = 0; i < 8; i++) pen.arc(pen.look.ink, 0.024, 0.72, -1.2, 0.12, (i / 8) * TAU, (i / 8 + 0.07) * TAU);
  },
  // Too much, but nobody has to know
  (pen, kit, fur) => drawSquirrel(pen, kit, fur, { mood: 'wide', full: true, hands: [[0.34, -0.64], [0.08, -0.6]] }),
  // The best acorn of the year
  (pen, kit, fur) => drawSquirrel(pen, kit, fur, { mood: 'happy', head: [0.08, -0.74, 0.18], hands: [[0.46, -0.26], [0.36, -0.24]], held: (own) => carry(own, kit, acorn, 0.33, -0.3, 0.27, 0.12, 0.4) }),
  // Up with it
  (pen, kit, fur) => drawSquirrel(pen, kit, fur, { mood: 'happy', head: [0.1, -0.72, -0.25], hands: [[0.38, -1.02], [0.2, -1.06]], held: (own) => carry(own, kit, hazelnut, 0.3, -1.16, 0.14) }),
  // The list
  (pen, kit, fur) => drawSquirrel(pen, kit, fur, { mood: 'open', head: [0.1, -0.74, 0.16], hands: [[0.6, -0.64], [0.36, -0.44]], held: (own) => drawPaper(own, kit, [[0.36, -0.7], [0.72, -0.66], [0.64, -0.06], [0.3, -0.1]], 5) }),
  // Tea from an acorn cup
  (pen, kit, fur) => drawSquirrel(pen, kit, fur, { mood: 'happy', hands: [[0.4, -0.5], [0.36, -0.46]], held: (own) => {
    own.form(deep(own.look, kit.nut, 0.3), (c) => {
      c.moveTo(0.29, -0.6);
      c.quadraticCurveTo(0.3, -0.42, 0.42, -0.42);
      c.quadraticCurveTo(0.54, -0.42, 0.55, -0.6);
    });
    own.ball(light(own.look, kit.nut, 0.2), 0.42, -0.6, 0.13, 0.035);
    for (const x of [0.38, 0.47]) own.curve(withAlpha(kit.cream, 0.75), 0.024, [[x, -0.68], [x + 0.035, -0.76], [x - 0.02, -0.85], [x + 0.02, -0.94]]);
  } }),
  // What does this key open?
  (pen, kit, fur) => drawSquirrel(pen, kit, fur, { mood: 'wide', head: [0.1, -0.74, -0.04], hands: [[0.46, -0.76], [0.34, -0.38]], held: (own) => {
    carry(own, kit, key, 0.54, -0.42, 0.17, 0.5);
    own.stroke(deep(own.look, kit.wood, 0.5), 0.05, (c) => c.arc(0.42, -0.79, 0.13, 0, TAU));
    own.disc(withAlpha(kit.blue, 0.35), 0.42, -0.79, 0.12);
  } }),
  // Looks in with a lamp
  (pen, kit, fur) => drawSquirrel(pen, kit, fur, { mood: 'open', head: [0.1, -0.75, 0.04], hands: [[0.52, -0.82], [0.24, -0.34]], held: (own) => drawLamp(own, kit, 0.54, -0.78, 0.26) }),
  // A cap as a hat, a leaf as a cape
  (pen, kit, fur) => drawSquirrel(pen, kit, fur, { mood: 'open', hands: [[0.34, -0.5], [0.16, -0.32]], over: (own) => {
    own.at(0.05, -0.93, 0.25, (hat) => {
      const color = deep(hat.look, kit.nut, 0.35);
      hat.line(color, 0.2, [0, -0.5], [0.1, -0.9]);
      hat.form(color, (c) => {
        c.moveTo(-0.84, 0.1);
        c.bezierCurveTo(-0.86, -0.8, 0.86, -0.8, 0.84, 0.1);
        c.quadraticCurveTo(0, 0.34, -0.84, 0.1);
      }, 0.11);
      hat.lines(light(hat.look, color, 0.3), 0.08, [-0.4, 0, 0.4].map((x): [Dot, Dot] => [[x - 0.06, -0.3], [x + 0.08, -0.08]]));
    }, -0.12);
    carry(own, kit, mushroom, 0.42, -0.56, 0.16, 0.2);
  } }),
  // Asleep on top, under its own tail
  (pen, kit, fur) => {
    const { coat, belly } = fur;
    pen.ball(coat, 0, -0.2, 0.42, 0.23);
    pen.patch(belly, [[0.02, -0.1], [0.24, -0.16], [0.36, -0.06], [0.14, 0.0], [-0.06, -0.01]]);
    drawHead(pen, kit, fur, 0.32, -0.17, 0.2, 'shut');
    brush(pen, fur.tail, [[-0.36, -0.12], [-0.56, -0.22], [-0.44, -0.44], [-0.16, -0.46], [0.08, -0.36], [0.2, -0.26]], [0.08, 0.13, 0.17, 0.17, 0.13, 0.06]);
    pen.ball(withAlpha(pen.look.pale, 0.55), 0.66, -0.27, 0.075, 0.075, 0, 0);
  },
  // Head first
  (pen, kit, fur) => {
    brush(pen, fur.tail, [[-0.02, -0.42], [-0.18, -0.6], [-0.42, -0.66], [-0.5, -0.9], [-0.34, -1.08], [-0.18, -1.02]], [0.07, 0.14, 0.17, 0.16, 0.12, 0.05]);
    pen.blob(fur.coat, [[-0.22, 0.06], [-0.24, -0.24], [-0.1, -0.46], [0.12, -0.46], [0.24, -0.22], [0.22, 0.06]]);
    for (const [x, tx, ty] of [[-0.06, -0.12, -0.72], [0.12, 0.28, -0.74]]) {
      pen.limb(fur.coat, [[x, -0.36], [(x + tx) / 2 + 0.05, -0.56], [tx, ty]], [0.09, 0.055, 0.045]);
      pen.ball(light(pen.look, fur.coat, 0.3), tx + 0.03, ty - 0.03, 0.05, 0.1, 0.5);
    }
  },
  // Only the head shows
  (pen, kit, fur, tone) => {
    drawHead(pen, kit, fur, 0, -0.16, -0.06, 'happy');
    for (const x of [-0.16, 0.3]) pen.ball(fur.coat, x, -0.02, 0.06, 0.05);
    carry(pen, kit, tone < 0.5 ? button : biscuit, -0.03, -0.4, 0.13, 0.3, tone);
  },
];

/** Outside it is cold: these wear scarves. */
const OUTSIDE: readonly Scene[] = [
  (pen, kit, fur) => drawSquirrel(pen, kit, fur, { mood: 'open', scarf: true, hands: [[0.38, -0.44], [0.32, -0.38]], held: (own) => carry(own, kit, acorn, 0.4, -0.48, 0.15, 0.3, 0.4) }),
  // It was here somewhere
  (pen, kit, fur) => drawSquirrel(pen, kit, fur, { mood: 'worried', scarf: true, head: [0.12, -0.74, 0.05], hands: [[0.34, -0.4], [0.28, -0.9]] }),
  // Snowflakes taste of nothing
  (pen, kit, fur) => drawSquirrel(pen, kit, fur, { mood: 'happy', scarf: true, head: [0.08, -0.74, -0.5], hands: [[0.44, -0.66], [0.38, -0.5]] }),
  // Digs in the snow
  (pen, kit, fur) => {
    brush(pen, fur.tail, [[-0.2, -0.36], [-0.44, -0.46], [-0.6, -0.72], [-0.46, -0.98], [-0.6, -1.14], [-0.76, -1.06]], TAIL_WIDE);
    pen.blob(fur.coat, [[-0.3, 0.02], [-0.36, -0.28], [-0.16, -0.5], [0.12, -0.38], [0.34, -0.12], [0.36, 0.02]]);
    pen.ball(fur.coat, -0.14, -0.16, 0.18, 0.17);
    pen.blob(light(pen.look, kit.cream, 0.5), [[0.04, 0.04], [0.08, -0.12], [0.2, -0.16], [0.28, -0.27], [0.42, -0.24], [0.5, -0.12], [0.62, -0.09], [0.66, 0.04]]);
    pen.dots(light(pen.look, kit.cream, 0.5), 0.04, [[0.16, -0.36], [0.02, -0.5], [0.4, -0.4], [0.54, -0.28]]);
  },
];

function drawLamp(pen: Pen, kit: Kit, x: number, y: number, size: number) {
  const { ctx, look } = pen;
  pen.at(x, y, size, (own) => {
    const glow = ctx.createRadialGradient(0, 0.5, 0.1, 0, 0.5, 2.6);
    glow.addColorStop(0, withAlpha(light(look, kit.gold, 0.4), 0.34));
    glow.addColorStop(1, withAlpha(kit.gold, 0));
    own.disc(glow, 0, 0.5, 2.6);
    const metal = deep(look, kit.wood, 0.55);
    own.stroke(metal, 0.09, (c) => c.arc(0, 0.1, 0.17, Math.PI, TAU));
    own.poly(metal, [[-0.34, 0.26], [-0.14, 0.06], [0.14, 0.06], [0.34, 0.26]], 0.05);
    own.box(light(look, kit.gold, 0.5), -0.27, 0.26, 0.54, 0.5, 0.06, 0.07);
    own.patch(kit.gold, [[0, 0.34], [0.12, 0.54], [0, 0.7], [-0.12, 0.54]]);
    own.box(metal, -0.33, 0.74, 0.66, 0.12, 0.03, 0.05);
  }, 0, false, 0.07);
}

// scheme-mode: semantic — wood, nuts and fur from the warm palette colours, winter outside in a tint of the background
export const squirrelWinterLarder: PatternGenerator = {
  name: 'squirrel-winter-larder',
  displayName: 'Squirrel Winter Larder',
  description:
    'Hollow trunks in the snow, packed with acorns, hazelnuts, walnuts, pine cones, mushrooms, buttons and a spare key. By lamplight squirrels count, sort, forget, hug the best nut and fall asleep on top of the pile. A cosy autumn and winter forest.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const larderSize = getParam(options, paramDefs, 'larderSize');
    const stock = getParam(options, paramDefs, 'stock');
    const squirrels = getParam(options, paramDefs, 'squirrels');
    // Nuts shrink more slowly than the slider grows, so they stay readable. An oversampled canvas keeps their size.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.72 * getOversampleScale(options);
    const unit = Math.min(width, height) / (granularity * 1.06);

    const look = lookOf(bg, fgColors);
    const { brights, night, ink, pale } = look;
    const place = forkPlaces(rand);
    const [shiftX, shiftY, start, startFur, tint] = rolls(place(0), 5);
    const few = fewHues(look);
    const brown = lerpColor(nearestHue(brights, 24), nearestHue(brights, 48), 0.4);
    const kit: Kit = {
      brights: brights.map((color) => toned(look, color, 0.6)),
      nut: toned(look, brown, night ? 0.6 : 0.52),
      nut2: toned(look, lerpColor(brown, nearestHue(brights, 45), 0.5), night ? 0.74 : 0.66),
      nut3: toned(look, lerpColor(brown, nearestHue(brights, 100), 0.4), night ? 0.64 : 0.58),
      wood: toned(look, lerpColor(brown, lerpColor(ink, pale, 0.5), 0.32), night ? 0.4 : 0.56),
      cream: lerpColor(pale, nearestHue(brights, 45), 0.08),
      red: near(look, 6, 0.5),
      gold: near(look, 45, 0.78),
      green: near(look, 125, 0.52),
      blue: near(look, 210, 0.55),
    };
    const bark = deep(look, kit.wood, 0.52);
    const heart = light(look, kit.wood, 0.3);
    const inside = deep(look, lerpColor(kit.wood, brown, 0.4), night ? 0.8 : 0.72);
    const cold = nearestHue(brights, pick([205, 220, 190], tint));
    const sky = night ? lerpColor(ink, toned(look, cold, 0.42), 0.5) : lerpColor(bg, toned(look, cold, 0.68), 0.42);
    const snow = lerpColor(pale, cold, 0.04);
    // Lamplight has to win against the dark.
    const glowing = night ? 0.08 : 0;
    const furs: readonly Fur[] = (few
      ? [[0.62, 0.7], [0.74, 0.62], [0.56, 0.66]].map((tones) => tones.map((tone) => toned(look, brown, tone + glowing)))
      : ([[nearestHue(brights, 14), 0.54, 0.5], [lerpColor(brown, lerpColor(ink, pale, 0.5), 0.8), 0.62, 0.68], [brown, 0.6, 0.52], [nearestHue(brights, 38), 0.7, 0.6]] as const).map(([color, ...tones]) => tones.map((tone) => toned(look, color, tone + glowing)))
    ).map(([coat, tail], i) => ({ coat, tail, belly: lerpColor(kit.cream, coat, 0.1), striped: i === 3 }));

    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const pen = new Pen(ctx, look, unit, 0.0045);
    const seen = (x: number, y: number, reach: number) => Math.abs(x) < halfW + reach && Math.abs(y) < halfH + reach;

    const TREE = 1.06;
    const ROOM = 0.52;
    const HALF = 0.385;
    const cols = Math.ceil(halfW / TREE) + 2;
    const rows = Math.ceil(halfH / ROOM) + 2;

    // ── A forest far behind
    const mist = [lerpColor(sky, toned(look, cold, night ? 0.5 : 0.46), 0.16), lerpColor(sky, toned(look, cold, night ? 0.56 : 0.4), 0.26)];
    for (let i = -Math.ceil(halfW / 0.1) - 2; i <= halfW / 0.1 + 2; i++) {
      const [dx, wide, tone, lean] = rolls(place(9, i), 4);
      const x = (i + dx) * 0.1;
      const half = 0.01 + wide * 0.02;
      const [top, bottom] = [-1, 1].map((s) => x + (lean - 0.5) * 0.06 * s * halfH);
      pen.facet(mist[tone < 0.5 ? 0 : 1], [top - half, -halfH], [top + half, -halfH], [bottom + half, halfH], [bottom - half, halfH]);
    }
    const flakes: Dot[] = [];
    const large: Dot[] = [];
    for (let j = -Math.ceil(halfH / 0.075) - 1; j <= halfH / 0.075 + 1; j++) for (let i = -Math.ceil(halfW / 0.075) - 1; i <= halfW / 0.075 + 1; i++) {
      const [dx, dy, there] = rolls(place(10, i, j), 3);
      if (there < 0.75) (there < 0.25 ? large : flakes).push([(i + dx) * 0.075, (j + dy) * 0.075]);
    }
    pen.dots(withAlpha(snow, 0.9), 0.0052, flakes);
    pen.dots(snow, 0.0095, large);

    const drawGood = ({ x, y, r, a, kind, tone }: Lying) => pen.at(x, y, r * 1.07, (own) => GOODS[kind][0](own, kit, tone), kind === 5 || kind === 11 ? Math.sin(a) * 0.7 : a, false, 0.1);

    for (let col = -cols; col <= cols; col++) {
      const treeX = (col + shiftX) * TREE;
      if (!seen(treeX, 0, TREE * 0.75)) continue;
      const [slip, growth] = rolls(place(1, col), 2);
      const edge = (s: number, y: number) => treeX + s * (HALF + Math.sin(y * 5.2 + col * 2 + s) * 0.014 + Math.sin(y * 12.7 + s * 2 + col) * 0.007);
      const roomY = (row: number) => (row + shiftY + slip) * ROOM;
      // The room in the middle and every second one from there are never empty.
      const middle = Math.round(-shiftY - slip);
      const shape = (row: number) => {
        const [wide, high, lean, twin] = rolls(place(2, col, row), 4);
        return { x: treeX + (lean - 0.5) * 0.03, y: roomY(row) + (wide - high) * 0.02, a: mix(0.262, 0.294, wide) * larderSize, b: mix(0.182, 0.206, high) * larderSize, twins: twin < 0.2 };
      };

      // ── Branches with snow on them reach into the gap on the right.
      for (let row = -rows; row <= rows; row++) {
        const [dy, kindRoll, toneRoll, who, size] = rolls(place(3, col, row), 5);
        const y = roomY(row) + 0.18 + (dy - 0.5) * 0.12;
        const from = edge(1, y) - 0.03;
        if (!seen(from + 0.15, y, 0.4) || kindRoll > 0.85) continue;
        const reach = 0.2 + size * 0.05;
        const line: Dot[] = [[from, y + 0.035], [from + reach * 0.45, y + 0.004], [from + reach, y - 0.014]];
        pen.limb(bark, line, [0.028, 0.018, 0.008]);
        pen.limb(bark, [[from + reach * 0.5, y + 0.004], [from + reach * 0.72, y + 0.05], [from + reach * 0.86, y + 0.06]], [0.01, 0.007, 0.004]);
        pen.blob(snow, [[from - 0.005, y + 0.014], [from + reach * 0.16, y - 0.014], [from + reach * 0.45, y - 0.026], [from + reach * 0.75, y - 0.034], [from + reach * 0.99, y - 0.026], [from + reach * 0.96, y - 0.014], [from + reach * 0.45, y - 0.004]], 0.003);
        for (const t of [0.24, 0.4, 0.56]) pen.poly(lerpColor(snow, cold, 0.3), [[from + reach * t - 0.007, y + 0.012], [from + reach * t, y + 0.045 + t * 0.03], [from + reach * t + 0.007, y + 0.012]], 0.003);
        if (toneRoll < squirrels * 0.62) pen.at(from + reach * 0.5, y - 0.02, 0.17, (own) => OUTSIDE[mod(row + col + Math.floor(who * 4), 4)](own, kit, furs[mod(Math.floor(size * 9) + Math.floor(startFur * 4), furs.length)], who), 0, who < 0.5, 0.026);
      }

      // ── The trunk, cut open
      const first = Math.floor(-halfH / 0.05) - 2;
      const last = Math.ceil(halfH / 0.05) + 2;
      const side = (s: number, inset: number) => Array.from({ length: last - first + 1 }, (_, i): Dot => [edge(s, (first + i) * 0.05) - s * inset, (first + i) * 0.05]);
      const trunk = (inset: number) => (c: Ctx) => traceStraight(c, [...side(-1, inset), ...side(1, inset).reverse()]);
      pen.form(bark, trunk(0), 0.006);
      pen.lines(deep(look, bark, 0.4), 0.004, Array.from({ length: Math.ceil((last - first) / 1.5) }, (_, i): [Dot, Dot] => {
        const notch = Math.floor(first / 1.5) + i;
        const y = notch * 0.075;
        const s = mod(notch, 2) ? 1 : -1;
        return [[edge(s, y) - s * 0.012, y], [edge(s, y + 0.04) - s * 0.016, y + 0.04]];
      }));
      pen.form(heart, trunk(0.03), 0);
      const here = Array.from({ length: rows * 2 + 1 }, (_, i) => shape(i - rows)).filter(({ y }) => Math.abs(y) < halfH + 0.6);
      // The grain runs around every hollow.
      pen.clip(trunk(0.03), () => {
        const inner = HALF - 0.03;
        for (let k = 0; k < 11; k++) {
          const home = ((k + 0.5) / 11) * 2 - 1;
          pen.curve(k % 3 === 1 ? lerpColor(heart, bark, 0.4) : lerpColor(heart, kit.wood, 0.75), k % 3 === 1 ? 0.0042 : 0.007, Array.from({ length: last - first + 1 }, (_, i): Dot => {
            const y = (first + i) * 0.05;
            let push = 0;
            for (const { y: cy, a, b } of here) push = Math.max(push, vault(y - cy, b * 1.32, a * 1.12));
            return [treeX + Math.sign(home) * (push + Math.abs(home) * (inner - push)) + Math.sin(y * 7 + k + growth * 9) * 0.006, y];
          }));
        }
      });

      // ── Shafts with ladders between the rooms
      for (let row = -rows; row <= rows; row++) {
        const [where, there] = rolls(place(4, col, row), 2);
        const [above, below] = [shape(row), shape(row + 1)];
        if (there > 0.72 || !seen(treeX, (above.y + below.y) / 2, 0.5)) continue;
        const x = treeX + (where < 0.5 ? -1 : 1) * 0.12 * larderSize;
        const [y0, y1] = [above.y + above.b * 0.7, below.y - below.b * 0.7];
        pen.box(inside, x - 0.052, y0, 0.104, y1 - y0, 0.01, 0.007);
        const rungs: [Dot, Dot][] = [];
        for (let y = above.y + above.b * 0.96; y < y1; y += 0.03) rungs.push([[x - 0.024, y], [x + 0.024, y]]);
        for (const [color, wide] of [[deep(look, kit.wood, 0.6), 0.0125], [kit.nut2, 0.0075]] as const) pen.lines(color, wide, [[[x - 0.026, y0 + 0.04], [x - 0.026, y1]], [[x + 0.026, y0 + 0.04], [x + 0.026, y1]], ...rungs]);
      }

      // ── The rooms
      for (let row = -rows; row <= rows; row++) {
        const whole = shape(row);
        if (!seen(whole.x, whole.y, 0.36)) continue;
        // Some rooms are two small ones next to each other.
        for (const half of whole.twins ? [-1, 1] : [0]) {
          const { x, y, a, b } = half ? { x: whole.x + half * whole.a * 0.54, y: whole.y + half * 0.012, a: whole.a * 0.47, b: whole.b * 0.88 } : whole;
          const own = place(5, col, row, half);
          const [sideRoll, sceneRoll, furRoll, thereRoll, kindRoll, sortRoll, keyRoll, slope, secondRoll] = rolls(own, 9);
          const s = sideRoll < 0.5 ? -1 : 1;
          const walls = Array.from({ length: 26 }, (_, i): Dot => {
            const t = (i / 26) * TAU;
            const [c, d] = [Math.cos(t), Math.sin(t)];
            const wobble = 1 + Math.sin(i * 1.7 + row * 3 + col) * 0.012;
            return [Math.sign(c) * Math.abs(c) ** (2 / BULGE) * (a + 0.006) * wobble, Math.sign(d) * Math.abs(d) ** (2 / BULGE) * (b + 0.006) * wobble];
          });
          ctx.save();
          ctx.translate(x, y);
          pen.blob(lerpColor(heart, pale, 0.3), walls.map(([wx, wy]): Dot => [wx * 1.055, wy * 1.075]), 0.005);
          pen.blob(inside, walls, 0.006);
          pen.clip((c) => traceSmooth(c, walls), () => {
            const lampX = -s * a * 0.18;
            const glow = ctx.createRadialGradient(lampX + s * a * 0.3, -b * 0.5, 0.01, lampX + s * a * 0.3, -b * 0.3, a * 1.15);
            glow.addColorStop(0, withAlpha(light(look, kit.gold, 0.25), night ? 0.4 : 0.62));
            glow.addColorStop(0.5, withAlpha(kit.gold, night ? 0.14 : 0.24));
            glow.addColorStop(1, withAlpha(kit.gold, 0));
            pen.form(glow, (c) => c.rect(-a * 1.1, -b * 1.1, a * 2.2, b * 2.2), 0);

            // One side is full up to the ceiling, the other one leaves room for somebody.
            const present = thereRoll < squirrels || (half <= 0 && mod(row - middle, 2) === 0);
            const low = present ? Math.max(0.12, 0.3 + (0.85 - stock) * 0.7) : mix(0.7, -0.62, stock);
            const high = -1.12 + (1 - stock) * 1.9;
            const top = (px: number) => {
              const t = clamp01(((px * s) / a + 0.42 + slope * 0.16) / 0.9);
              return b * mix(Math.min(high, low), low, t * t * (3 - 2 * t)) + Math.sin(px * 22 + row) * 0.006;
            };
            const sorted = kindRoll < 0.3 ? [0, 1, 3, 4, 6][Math.floor(sortRoll * 5)] : -1;
            const pile = heap(place(6, col, row, half), a, b, top, sorted);
            const seatX = s * a * mix(0.3, 0.42, furRoll);
            const seat = Math.min(b * 0.8, fall(pile, seatX, 0.03, a, b) + 0.052);
            if (present) {
              const fur = furs[mod(Math.floor(furRoll * 11) + Math.floor(startFur * 4), furs.length)];
              const scene = half ? SCENES[SCENES.length - 1 - Math.floor(sceneRoll * 1.6)] : SCENES[mod(Math.floor(start * SCENES.length) + row * 5 + col * 3 + Math.floor(sceneRoll * 2), SCENES.length)];
              const size = Math.min((half ? 0.19 : 0.232) * larderSize, (seat + b * 1.02) / 1.14);
              for (const good of pile) if (good.y < seat - 0.015) drawGood(good);
              pen.at(seatX, seat, size, (squirrel) => scene(squirrel, kit, fur, secondRoll), 0, s > 0 === secondRoll < 0.8, 0.024);
            }
            for (const good of pile) if (!present || good.y >= seat - 0.015) drawGood(good);
            // The spare key lies on top.
            if (keyRoll < 0.6) {
              const kx = -s * a * 0.25;
              pen.at(kx, fall(pile, kx, 0.02, a, b) + 0.008, 0.052, (own2) => key(own2, kit, 0), -s * 0.3 + keyRoll, false, 0.1);
            }
            if (secondRoll < 0.66 || !present) drawLamp(pen, kit, present ? -s * a * 0.1 : lampX, -vault(a * 0.1, a, b) - 0.004, 0.075);
            // Shade below the upper edge
            pen.stroke(withAlpha(look.ink, 0.34), 0.022, (c) => traceSmooth(c, walls.map(([wx, wy]): Dot => [wx, wy + 0.004])));
          });
          ctx.restore();
        }
      }
    }
  },
};
