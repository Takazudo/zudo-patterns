import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'roundaboutSize', label: 'Roundabout Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'traffic', label: 'Traffic', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'middle', label: 'Green Middle', min: 0.42, max: 0.62, step: 0.02, defaultValue: 0.54 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Pixels per drawing unit, when a unit is `share` of the picture's short side.
 * Things shrink more slowly than the granularity grows and hardly below `smallest`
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

/** How far two colours lie from each other, 0 to 441 */
function apart(one: string, other: string): number {
  const [a, b] = [hexToRgb(one), hexToRgb(other)];
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** The first colour that is easy to tell from `base`, by hue or by brightness */
const distinct = (base: string, candidates: readonly string[], far = 105): string => candidates.find((color) => apart(base, color) >= far) ?? contrastingColor(base, candidates);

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

// ── Everything is seen from straight above. What drives looks up, along minus y. ─────────

interface Kit {
  look: Look;
  /** Strong colours, one after the other, that differ from the road */
  any: (k: number) => string;
  /** The same for things that stand on grass */
  yard: (k: number) => string;
  tone: (hue: number, level: number) => string;
  skin: (k: number) => string;
  hair: (k: number) => string;
  road: string;
  grass: string;
  leaf: string;
  wood: string;
  steel: string;
  glass: string;
}
type Draw = (pen: Pen, kit: Kit) => void;

/** Somebody from above, shoulders 0.17 wide */
function head(pen: Pen, kit: Kit, x: number, y: number, k: number, turn = 0, hands: readonly Dot[] = [[-0.07, -0.05], [0.07, -0.05]], hat?: string, size = 1) {
  pen.at(x, y, size, (p) => {
    const coat = kit.any(k);
    for (const [i, [hx, hy]] of hands.entries()) {
      const side = i ? 1 : -1;
      p.limb(coat, [[side * 0.06, 0.012], [side * 0.075 + hx * 0.2, hy * 0.4], [hx, hy]], [0.024, 0.021, 0.019]);
      p.ball(kit.skin(k), hx, hy, 0.018, 0.018, 0, 0.008);
    }
    p.ball(coat, 0, 0.012, 0.086, 0.046);
    p.ball(kit.skin(k), 0, -0.012, 0.046, 0.05);
    p.blob(kit.hair(k), [[-0.05, -0.012], [-0.03, -0.034], [0.03, -0.034], [0.05, -0.012], [0.042, 0.03], [0, 0.05], [-0.042, 0.03]], 0.009);
    if (hat) {
      p.ball(hat, 0, -0.004, 0.066, 0.064);
      p.ball(light(kit.look, hat, 0.25), 0, 0, 0.036, 0.036, 0, 0.009);
    }
  }, turn);
}

/** Bodywork with windows, w wide and l long */
function body(pen: Pen, kit: Kit, color: string, w: number, l: number, round = 0.07) {
  const { look, glass } = kit;
  for (const side of [-1, 1]) for (const y of [-l * 0.3, l * 0.3]) pen.box(look.ink, side * w * 0.5 - 0.02, y - 0.04, 0.04, 0.08, 0.012, 0);
  pen.box(color, -w / 2, -l / 2, w, l, round);
  for (const side of [-1, 1]) {
    pen.ball(light(look, color, 0.85), side * w * 0.34, -l / 2 + 0.018, 0.024, 0.014, 0, 0.008);
    pen.line(color, 0.024, [side * w * 0.5, -l * 0.17], [side * (w * 0.5 + 0.028), -l * 0.15]);
  }
  pen.poly(glass, [[-w * 0.4, -l * 0.2], [-w * 0.33, -l * 0.1], [w * 0.33, -l * 0.1], [w * 0.4, -l * 0.2], [0, -l * 0.24]], 0.01);
}

function roof(pen: Pen, kit: Kit, color: string, w: number, from: number, to: number) {
  pen.box(light(kit.look, color, 0.24), -w * 0.36, from, w * 0.72, to - from, 0.035, 0.011);
}

function crown(pen: Pen, kit: Kit, x: number, y: number, r: number, color = kit.leaf, fruit?: string) {
  const { look } = kit;
  pen.disc(withAlpha(look.ink, 0.2), x + r * 0.28, y + r * 0.34, r * 1.04);
  const bumps = (s: number, dx = 0, dy = 0): Dot[] => Array.from({ length: 14 }, (_, i) => polar(r * s * (i % 2 ? 0.86 : 1.06), (i / 14) * TAU, x + dx, y + dy));
  pen.blob(color, bumps(1));
  pen.blob(light(look, color, 0.16), bumps(0.62, -r * 0.14, -r * 0.16), 0);
  pen.blob(light(look, color, 0.3), bumps(0.3, -r * 0.24, -r * 0.28), 0);
  if (fruit) for (let i = 0; i < 6; i++) pen.disc(fruit, ...polar(r * (0.35 + (i % 3) * 0.2), i * 2.4 + 1, x, y), r * 0.12);
}

function duck(pen: Pen, kit: Kit, x: number, y: number, size: number, color: string, turn = 0) {
  pen.at(x, y, size, (p) => {
    p.blob(color, [[0, -0.05], [0.045, 0], [0.034, 0.06], [0, 0.1], [-0.034, 0.06], [-0.045, 0]]);
    for (const side of [-1, 1]) p.curve(deep(kit.look, color, 0.3), 0.01, [[side * 0.018, 0.0], [side * 0.028, 0.03], [side * 0.012, 0.062]]);
    p.poly(kit.tone(30, 0.62), [[-0.014, -0.08], [0, -0.112], [0.014, -0.08]], 0.008);
    p.ball(color, 0, -0.058, 0.032);
    for (const side of [-1, 1]) p.disc(kit.look.ink, side * 0.018, -0.068, 0.006);
  }, turn);
}

function cow(pen: Pen, kit: Kit, x: number, y: number, turn: number, k = 0) {
  const { look, tone } = kit;
  const hide = k % 2 ? lerpColor(kit.wood, look.pale, 0.2) : look.pale;
  pen.at(x + 0.02, y + 0.025, 1, (p) => p.disc(withAlpha(look.ink, 0.2), 0, 0.02, 0.066, 0.13), turn);
  pen.at(x, y, 1, (p) => {
    p.curve(hide, 0.014, [[0, 0.12], [0.02, 0.16], [0.012, 0.19]]);
    p.blob(hide, [[-0.05, -0.08], [0.05, -0.08], [0.066, 0.02], [0.05, 0.12], [-0.05, 0.12], [-0.066, 0.02]]);
    const spot = k % 2 ? look.pale : look.ink;
    p.disc(spot, -0.02, 0.05, 0.03, 0.036, 0.4);
    p.disc(spot, 0.03, -0.02, 0.022, 0.03);
    for (const side of [-1, 1]) {
      p.ball(hide, side * 0.05, -0.118, 0.022, 0.011, side * 0.3, 0.008);
      p.line(look.pale, 0.01, [side * 0.02, -0.13], [side * 0.032, -0.155]);
    }
    p.blob(hide, [[-0.03, -0.12], [0, -0.135], [0.03, -0.12], [0.024, -0.185], [-0.024, -0.185]]);
    p.ball(tone(350, 0.72), 0, -0.186, 0.026, 0.017, 0, 0.008);
  }, turn);
}

// ── Traffic. A vehicle has one or more parts that follow the curve on their own. ─────────

type Part = readonly [length: number, width: number, draw: Draw];

const bandRow = (k: number, play: (pen: Pen, kit: Kit, side: number) => void): Part => [0.24, 0.3, (pen, kit) => {
  const { look, tone } = kit;
  for (const side of [-1, 1]) pen.at(side * 0.085, 0, 0.92, (p) => {
    const coat = tone(6, 0.5);
    p.ball(coat, 0, 0.012, 0.086, 0.046);
    for (const s of [-1, 1]) p.ball(kit.any(0) && tone(46, 0.72), s * 0.066, 0.01, 0.02, 0.026, 0, 0.008);
    play(p, kit, side * (k % 2 ? -1 : 1));
    p.ball(lerpColor(look.ink, coat, 0.12), 0, -0.004, 0.05);
    p.ball(look.pale, 0, -0.03, 0.02, 0.026, 0, 0.008);
  });
}];

const TRAFFIC: readonly (readonly Part[])[] = [
  // The driver holds the map, and the boat has seen the whole country
  [
    [0.2, 0.27, (pen, kit) => {
      body(pen, kit, kit.any(0), 0.25, 0.2, 0.05);
      roof(pen, kit, kit.any(0), 0.25, -0.02, 0.08);
      pen.at(0.16, -0.03, 1, (p) => {
        p.poly(kit.look.pale, [[-0.07, -0.05], [-0.02, -0.065], [0.03, -0.05], [0.08, -0.065], [0.08, 0.05], [0.03, 0.065], [-0.02, 0.05], [-0.07, 0.065]]);
        p.curve(kit.tone(6, 0.5), 0.014, [[-0.05, 0.02], [0, -0.03], [0.03, 0.02], [0.06, -0.03]]);
      }, 0.2);
    }],
    [0.62, 0.27, (pen, kit) => {
      const { look, wood } = kit;
      for (const side of [-1, 1]) for (const y of [0.1, 0.22]) pen.box(look.ink, side * 0.125 - 0.02, y - 0.04, 0.04, 0.08, 0.012, 0);
      pen.box(deep(look, kit.steel, 0.35), -0.125, -0.3, 0.25, 0.6, 0.02);
      const hull = look.pale;
      pen.blob(hull, [[0, -0.33], [0.09, -0.16], [0.108, 0.06], [0.085, 0.26], [-0.085, 0.26], [-0.108, 0.06], [-0.09, -0.16]]);
      pen.blob(wood, [[0, -0.25], [0.06, -0.12], [0.076, 0.06], [0.06, 0.22], [-0.06, 0.22], [-0.076, 0.06], [-0.06, -0.12]], 0.01);
      for (const y of [-0.1, -0.05]) pen.line(deep(look, wood, 0.25), 0.008, [-0.055, y], [0.055, y]);
      pen.box(kit.any(2), -0.05, 0.0, 0.1, 0.14, 0.02);
      pen.box(kit.glass, -0.038, 0.012, 0.076, 0.03, 0.008, 0.008);
      head(pen, kit, 0, 0.19, 3, 0, [[-0.1, 0.12], [0.1, 0.12]], look.pale, 0.72);
      for (const y of [-0.2, 0.24]) pen.line(kit.tone(46, 0.7), 0.014, [-0.125, y], [0.125, y]);
    }],
  ],
  [[0.4, 0.25, (pen, kit) => { // A small car, everything on the roof
    const paint = kit.any(1);
    body(pen, kit, paint, 0.24, 0.4, 0.09);
    roof(pen, kit, paint, 0.24, -0.05, 0.15);
    pen.box(kit.any(3), -0.085, -0.04, 0.09, 0.12, 0.014);
    pen.box(kit.wood, 0.01, -0.035, 0.075, 0.075, 0.012);
    pen.ball(kit.any(4), 0.045, 0.09, 0.04);
    pen.line(kit.look.pale, 0.008, [-0.04, -0.04], [-0.04, 0.08]);
    pen.line(kit.look.pale, 0.008, [0.01, 0.0], [0.085, 0.0]);
  }]],
  [ // Hay, and somebody who sleeps on it
    [0.3, 0.27, (pen, kit) => {
      const { look } = kit;
      const paint = kit.tone(120, 0.44);
      for (const side of [-1, 1]) {
        pen.box(look.ink, side * 0.11 - 0.03, 0.0, 0.06, 0.15, 0.02);
        for (const y of [0.03, 0.07, 0.11]) pen.line(lerpColor(look.ink, look.pale, 0.35), 0.01, [side * 0.11 - 0.02, y], [side * 0.11 + 0.02, y]);
        pen.box(look.ink, side * 0.09 - 0.018, -0.13, 0.036, 0.07, 0.012);
      }
      pen.box(paint, -0.055, -0.15, 0.11, 0.18, 0.025);
      for (const y of [-0.11, -0.085, -0.06]) pen.line(deep(look, paint, 0.5), 0.008, [-0.03, y], [0.03, y]);
      pen.box(paint, -0.08, 0.02, 0.16, 0.12, 0.02);
      pen.ball(look.ink, 0, -0.005, 0.034, 0.018, 0, 0.008);
      head(pen, kit, 0, 0.07, 2, 0, [[-0.03, -0.075], [0.03, -0.075]], kit.tone(46, 0.75), 0.95);
    }],
    [0.46, 0.3, (pen, kit) => {
      const { look, wood } = kit;
      const hay = kit.tone(48, 0.72);
      pen.line(look.ink, 0.02, [0, -0.28], [0, -0.2]);
      pen.box(wood, -0.13, -0.22, 0.26, 0.44, 0.012);
      pen.blob(hay, Array.from({ length: 18 }, (_, i): Dot => {
        const a = (i / 18) * TAU;
        return [Math.cos(a) * (i % 2 ? 0.125 : 0.155), Math.sin(a) * (i % 2 ? 0.2 : 0.235)];
      }));
      for (let i = 0; i < 16; i++) {
        const [x, y] = [((i * 7) % 5 - 2) * 0.045, -0.18 + ((i * 5) % 16) * 0.024];
        pen.line(i % 2 ? deep(look, hay, 0.3) : light(look, hay, 0.5), 0.009, [x, y], [x + 0.03, y + (i % 3 - 1) * 0.02]);
      }
      // Hat on the face, arms behind the head
      pen.at(0.01, 0.02, 1, (p) => {
        for (const side of [-1, 1]) p.limb(kit.any(4), [[side * 0.02, 0.06], [side * 0.035, 0.17]], [0.024, 0.02]);
        p.box(kit.any(1), -0.045, -0.05, 0.09, 0.13, 0.03);
        for (const side of [-1, 1]) p.limb(kit.any(1), [[side * 0.04, -0.035], [side * 0.09, -0.07], [side * 0.04, -0.1]], [0.02, 0.018, 0.016]);
        p.ball(look.pale, 0, -0.09, 0.062, 0.056);
        p.ball(kit.any(3), 0, -0.09, 0.032, 0.028, 0, 0.008);
      }, 0.3);
    }],
  ],
  [[0.46, 0.27, (pen, kit) => { // Open car, two scarves
    const { look } = kit;
    const paint = kit.any(2);
    body(pen, kit, paint, 0.25, 0.44, 0.08);
    pen.box(deep(look, kit.wood, 0.2), -0.09, -0.06, 0.18, 0.17, 0.03);
    for (const [side, k] of [[-1, 5], [1, 6]]) {
      head(pen, kit, side * 0.045, 0.02, k, 0, side < 0 ? [[-0.02, -0.075], [0.01, -0.075]] : [[-0.0, -0.02], [0.13, -0.07]], undefined, 0.8);
      pen.curve(kit.any(k + 2), 0.028, [[side * 0.045, 0.06], [side * 0.07, 0.13], [side * 0.05, 0.2], [side * 0.09, 0.29]]);
    }
  }]],
  [ // Mother goes first
    [0.2, 0.12, (pen, kit) => duck(pen, kit, 0, 0, 1.15, kit.look.pale)],
    ...[0.02, -0.02, 0.03, -0.01, 0.02].map((x, i): Part => [0.095, 0.08, (pen, kit) => duck(pen, kit, x, 0, 0.62, kit.tone(50, 0.8), (i % 3 - 1) * 0.3)]),
  ],
  [[0.72, 0.29, (pen, kit) => { // Open bus, everybody waves
    const { look } = kit;
    const paint = kit.tone(6, 0.48);
    for (const side of [-1, 1]) for (const y of [-0.22, 0.2]) pen.box(look.ink, side * 0.14 - 0.02, y - 0.045, 0.04, 0.09, 0.012, 0);
    pen.box(paint, -0.14, -0.36, 0.28, 0.72, 0.045);
    pen.box(kit.glass, -0.11, -0.345, 0.22, 0.045, 0.012, 0.01);
    pen.box(light(look, paint, 0.6), -0.115, -0.27, 0.23, 0.6, 0.02);
    for (let i = 0; i < 4; i++) {
      const y = -0.19 + i * 0.14;
      pen.box(deep(look, paint, 0.2), -0.105, y + 0.03, 0.21, 0.035, 0.01);
      for (const side of [-1, 1]) {
        if ((i + (side > 0 ? 1 : 0)) % 4 === 3) pen.ball(kit.any(i + 1), side * 0.055, y, 0.026, 0.018);
        else head(pen, kit, side * 0.055, y, i * 2 + (side > 0 ? 1 : 0), 0, i % 2 ? [[side * 0.13, -0.07], [side * 0.02, -0.04]] : [[-0.02, -0.05], [0.02, -0.05]], undefined, 0.62);
      }
    }
  }]],
  [[0.62, 0.3, (pen, kit) => { // The veil is longer than the scooter
    const { look } = kit;
    pen.blob(withAlpha(look.pale, 0.82), [[-0.03, -0.02], [0.03, -0.02], [0.08, 0.14], [0.15, 0.3], [0.05, 0.27], [-0.03, 0.31], [-0.12, 0.27], [-0.07, 0.12]], 0.009);
    for (const [a, b] of [[-0.01, -0.06], [0.015, 0.03]]) pen.curve(lerpColor(look.pale, look.ink, 0.22), 0.008, [[a, 0.04], [a * 1.4, 0.14], [b, 0.26]]);
    pen.box(look.ink, -0.018, -0.29, 0.036, 0.09, 0.014, 0);
    pen.box(kit.tone(170, 0.6), -0.045, -0.23, 0.09, 0.2, 0.04);
    pen.line(look.ink, 0.018, [-0.09, -0.19], [0.09, -0.19]);
    pen.disc(kit.tone(46, 0.8), 0, -0.24, 0.018);
    pen.blob(look.pale, [[-0.07, -0.06], [0.07, -0.06], [0.1, 0.05], [0, 0.08], [-0.1, 0.05]]);
    for (const side of [-1, 1]) pen.limb(look.pale, [[side * 0.055, -0.07], [side * 0.1, -0.12], [side * 0.08, -0.185]], [0.02, 0.018, 0.017]);
    pen.ball(kit.skin(1), 0, -0.085, 0.045, 0.048);
    pen.blob(kit.hair(1), [[-0.05, -0.085], [-0.03, -0.106], [0.03, -0.106], [0.05, -0.085], [0.04, -0.045], [0, -0.03], [-0.04, -0.045]], 0.009);
    for (let i = 0; i < 5; i++) pen.disc(i % 2 ? look.pale : kit.tone(340, 0.62), -0.036 + i * 0.018, -0.078 + Math.abs(i - 2) * 0.006, 0.013);
  }], [0.24, 0.16, (pen, kit) => { // He runs as fast as he can
    const { look, tone } = kit;
    pen.limb(look.ink, [[-0.03, 0.02], [-0.035, 0.11]], [0.026, 0.02], 0);
    pen.limb(look.ink, [[0.03, 0.02], [0.03, -0.07]], [0.026, 0.02], 0);
    head(pen, { ...kit, any: () => lerpColor(look.ink, look.pale, 0.2) }, 0, 0.01, 3, 0, [[-0.09, 0.05], [0.07, -0.11]]);
    for (const [x, y] of [[0.05, -0.13], [0.09, -0.135], [0.07, -0.16]]) pen.ball(tone(340, 0.62), x, y, 0.021, 0.021, 0, 0.007);
  }]],
  [ // A band that has played the same tune since May
    [0.14, 0.12, (pen, kit) => {
      head(pen, kit, 0, 0.02, 0, 0, [[-0.1, 0.0], [0.09, -0.1]], undefined, 0.95);
      pen.line(kit.tone(46, 0.72), 0.018, [0.09, -0.17], [0.09, -0.03]);
      pen.ball(kit.tone(46, 0.72), 0.09, -0.17, 0.02);
      pen.ball(kit.look.pale, 0, 0.012, 0.055, 0.058);
    }],
    bandRow(0, (pen, { look, tone }, side) => {
      pen.ball(side > 0 ? look.pale : tone(46, 0.72), 0, -0.085, 0.056, 0.044);
      if (side > 0) for (const s of [-1, 1]) pen.line(tone(30, 0.5), 0.012, [s * 0.06, -0.04], [s * 0.015, -0.095]);
      else pen.ball(deep(look, tone(46, 0.72), 0.4), 0, -0.085, 0.034, 0.026, 0, 0);
    }),
    bandRow(1, (pen, { look, tone }, side) => {
      if (side > 0) {
        pen.limb(tone(46, 0.72), [[0, -0.05], [0, -0.1], [0, -0.14]], [0.01, 0.014, 0.036]);
      } else {
        pen.limb(tone(46, 0.72), [[0.07, 0.05], [0.09, -0.03], [0.06, -0.08]], [0.02, 0.03, 0.05]);
        pen.ball(deep(look, tone(46, 0.72), 0.45), 0.055, -0.085, 0.04, 0.03, 0, 0.008);
      }
    }),
    [0.2, 0.2, (pen, kit) => { // The big drum comes last
      const { look } = kit;
      head(pen, kit, 0, 0.06, 1, 0, [[-0.1, -0.05], [0.1, -0.05]], undefined, 0.95);
      pen.box(kit.any(0), -0.085, -0.09, 0.17, 0.08, 0.02);
      pen.flat(look.pale, -0.085, -0.075, 0.018, 0.05);
      pen.flat(look.pale, 0.067, -0.075, 0.018, 0.05);
    }],
  ],
  [[0.5, 0.26, (pen, kit) => { // Ice cream
    const { look, tone } = kit;
    const paint = lerpColor(tone(340, 0.76), look.pale, 0.25);
    body(pen, kit, paint, 0.26, 0.48, 0.05);
    pen.box(look.pale, -0.105, -0.08, 0.21, 0.29, 0.025, 0.01);
    for (let i = 0; i < 4; i++) pen.flat(tone(200, 0.6), -0.128 - 0.03, -0.05 + i * 0.056, 0.05, 0.028);
    pen.box(look.pale, 0.128, -0.05, 0.03, 0.2, 0.01, 0.009);
    // A cone, lying on the roof
    pen.poly(tone(34, 0.6), [[-0.06, 0.04], [0.06, 0.04], [0, 0.2]]);
    for (const x of [-0.025, 0.01]) pen.line(deep(look, tone(34, 0.6), 0.3), 0.007, [x, 0.05], [x + 0.025, 0.12]);
    for (const [x, y, c] of [[-0.035, 0.02, tone(345, 0.62)], [0.035, 0.02, tone(28, 0.42)], [0, -0.035, look.pale]] as const) pen.ball(c, x, y, 0.044, 0.042);
    pen.disc(tone(6, 0.48), 0.01, -0.07, 0.018);
  }]],
  [[0.4, 0.2, (pen, kit) => { // Three on a bicycle that was made for two
    const { look } = kit;
    pen.line(look.ink, 0.03, [0, -0.2], [0, 0.2]);
    pen.line(kit.tone(200, 0.5), 0.024, [0, -0.14], [0, 0.14]);
    pen.line(look.ink, 0.016, [-0.075, -0.135], [0.075, -0.135]);
    for (const [y, k] of [[0.15, 6], [0.03, 4], [-0.07, 3]]) head(pen, kit, 0, y, k, 0, y < 0 ? [[-0.07, -0.065], [0.07, -0.065]] : [[-0.05, -0.08], [0.05, -0.08]], y > 0.1 ? kit.any(1) : undefined, 0.84);
  }]],
  [[0.5, 0.3, (pen, kit) => { // Camper, asleep
    const { look, tone } = kit;
    const paint = kit.any(5);
    body(pen, kit, paint, 0.26, 0.48, 0.06);
    pen.box(look.pale, -0.105, -0.1, 0.21, 0.31, 0.03, 0.01);
    for (const [x, c] of [[-0.055, tone(6, 0.52)], [0.0, tone(46, 0.72)]] as const) {
      pen.at(x, 0.05, 1, (p) => {
        p.blob(c, [[0, -0.16], [0.027, -0.08], [0.026, 0.1], [0, 0.14], [-0.026, 0.1], [-0.027, -0.08]], 0.01);
        p.line(look.pale, 0.008, [0, -0.13], [0, 0.11]);
      }, 0.05);
    }
    pen.box(kit.glass, 0.045, 0.02, 0.045, 0.09, 0.01, 0.009);
  }]],
  [[0.46, 0.24, (pen, kit) => { // Two carry a sofa, one sits on it
    head(pen, kit, 0, -0.17, 5, 0, [[-0.07, 0.07], [0.07, 0.07]], undefined, 0.9);
    head(pen, kit, 0, 0.19, 2, 0, [[-0.07, -0.07], [0.07, -0.07]], undefined, 0.9);
    const cloth = kit.any(3);
    pen.box(deep(kit.look, cloth, 0.2), -0.12, -0.1, 0.24, 0.22, 0.03);
    pen.box(cloth, -0.06, -0.075, 0.17, 0.17, 0.025, 0.011);
    pen.line(deep(kit.look, cloth, 0.35), 0.01, [-0.055, 0.01], [0.105, 0.01]);
    head(pen, kit, 0.01, -0.03, 7, Math.PI / 2, [[-0.04, -0.09], [0.05, -0.08]], undefined, 0.84);
    pen.ball(kit.look.pale, 0.05, 0.05, 0.026, 0.024);
  }]],
  [[0.36, 0.2, (pen, kit) => { // Horse
    const coat = lerpColor(kit.wood, kit.look.ink, 0.1);
    pen.curve(kit.look.ink, 0.03, [[0, 0.13], [0.012, 0.18], [-0.01, 0.23]]);
    pen.blob(coat, [[-0.045, -0.06], [0.045, -0.06], [0.055, 0.05], [0.045, 0.14], [-0.045, 0.14], [-0.055, 0.05]]);
    pen.limb(coat, [[0, -0.04], [0, -0.12], [0, -0.2]], [0.036, 0.028, 0.02]);
    for (const side of [-1, 1]) pen.facet(coat, [side * 0.008, -0.13], [side * 0.03, -0.12], [side * 0.026, -0.155]);
    pen.line(kit.look.ink, 0.016, [0, -0.05], [0, -0.14]);
    pen.box(kit.tone(6, 0.5), -0.05, 0.0, 0.1, 0.09, 0.015, 0.01);
    head(pen, kit, 0, 0.035, 7, 0, [[-0.03, -0.09], [0.03, -0.09]], kit.any(0));
  }]],
  [[0.44, 0.24, (pen, kit) => { // A dog drives, his ears fly
    const { look } = kit;
    const paint = kit.any(4);
    body(pen, kit, paint, 0.24, 0.42, 0.1);
    pen.box(deep(look, paint, 0.5), -0.08, -0.05, 0.16, 0.16, 0.05);
    const fur = lerpColor(kit.wood, look.pale, 0.35);
    pen.ball(fur, 0, 0.06, 0.06, 0.042);
    for (const side of [-1, 1]) {
      pen.limb(deep(look, fur, 0.4), [[side * 0.03, -0.01], [side * 0.075, 0.02], [side * 0.11, 0.05]], [0.018, 0.026, 0.02]);
      pen.ball(fur, side * 0.04, -0.075, 0.018, 0.018, 0, 0.008);
    }
    pen.blob(fur, [[-0.04, 0.03], [0.04, 0.03], [0.04, -0.02], [0.02, -0.06], [-0.02, -0.06], [-0.04, -0.02]]);
    pen.disc(look.ink, 0, -0.056, 0.014, 0.01);
    pen.disc(look.pale, 0, 0.0, 0.012, 0.03);
  }]],
  [[0.34, 0.26, (pen, kit) => { // Bath tub on wheels
    const { look, tone } = kit;
    for (const side of [-1, 1]) for (const y of [-0.1, 0.1]) pen.box(look.ink, side * 0.12 - 0.018, y - 0.035, 0.036, 0.07, 0.01, 0);
    pen.box(look.pale, -0.12, -0.17, 0.24, 0.34, 0.1);
    pen.box(tone(200, 0.66), -0.092, -0.142, 0.184, 0.284, 0.08, 0.011);
    head(pen, kit, 0, 0.075, 4, 0, [[-0.1, 0.02], [0.05, -0.08]], undefined, 0.95);
    for (const [x, y, r] of [[-0.05, -0.02, 0.03], [0.0, -0.05, 0.036], [0.05, -0.02, 0.026], [-0.03, -0.085, 0.024], [0.03, -0.1, 0.022]]) pen.ball(look.pale, x, y, r, r, 0, 0.007);
    duck(pen, kit, 0.045, -0.085, 0.42, tone(50, 0.78), 0.5);
  }]],
  [[0.52, 0.26, (pen, kit) => { // Fire engine with its cat
    const { look, tone } = kit;
    const paint = tone(6, 0.46);
    body(pen, kit, paint, 0.26, 0.52, 0.035);
    pen.box(kit.steel, -0.1, -0.08, 0.2, 0.31, 0.015, 0.01);
    for (const side of [-1, 1]) pen.line(look.pale, 0.016, [side * 0.045, -0.18], [side * 0.045, 0.24]);
    for (let i = 0; i < 9; i++) pen.line(look.pale, 0.012, [-0.045, -0.165 + i * 0.048], [0.045, -0.165 + i * 0.048]);
    for (const side of [-1, 1]) pen.ball(tone(210, 0.6), side * 0.085, -0.1, 0.02);
    pen.limb(look.ink, [[0.05, 0.11], [0.09, 0.14], [0.08, 0.19]], [0.01, 0.01, 0.008], 0);
    pen.ball(look.ink, 0, 0.09, 0.034, 0.05, 0, 0);
    pen.ball(look.ink, 0, 0.03, 0.03, 0.028, 0, 0);
    for (const side of [-1, 1]) pen.facet(look.ink, [side * 0.004, 0.012], [side * 0.03, -0.014], [side * 0.03, 0.03]);
  }]],
  [[0.36, 0.2, (pen, kit) => { // Pizza, still warm in spring
    const { look, tone } = kit;
    pen.box(look.ink, -0.018, -0.18, 0.036, 0.08, 0.014, 0);
    pen.box(kit.any(2), -0.042, -0.13, 0.084, 0.17, 0.035);
    pen.line(look.ink, 0.018, [-0.085, -0.1], [0.085, -0.1]);
    head(pen, kit, 0, -0.01, 5, 0, [[-0.075, -0.09], [0.075, -0.09]], tone(6, 0.5));
    for (const [d, t] of [[0.012, 0.1], [0, -0.05]]) pen.at(d, 0.115 + d, 1, (p) => p.box(look.pale, -0.085, -0.07, 0.17, 0.14, 0.01), t);
    pen.ball(tone(36, 0.6), 0, 0.115, 0.054, 0.054, 0, 0.009);
    pen.disc(tone(46, 0.76), 0, 0.115, 0.04);
    for (let i = 0; i < 5; i++) pen.disc(tone(6, 0.5), ...polar(0.024, i * 1.256, 0, 0.115), 0.0095);
  }]],
  [[0.5, 0.3, (pen, kit) => { // The grand piano comes to the concert by itself
    const { look, wood } = kit;
    const lacquer = lerpColor(look.ink, look.pale, 0.14);
    head(pen, kit, -0.02, 0.2, 4, 0, [[-0.06, -0.11], [0.08, -0.11]], undefined, 0.95);
    pen.form(lacquer, (c) => {
      c.moveTo(-0.14, 0.1);
      c.lineTo(-0.14, -0.19);
      c.quadraticCurveTo(-0.13, -0.25, -0.06, -0.24);
      c.bezierCurveTo(0.03, -0.22, 0.0, -0.09, 0.09, -0.06);
      c.quadraticCurveTo(0.14, -0.04, 0.14, 0.02);
      c.lineTo(0.14, 0.1);
      c.closePath();
    }, undefined, look.pale);
    pen.form(lerpColor(wood, look.pale, 0.3), (c) => {
      c.moveTo(-0.112, 0.03);
      c.lineTo(-0.112, -0.18);
      c.quadraticCurveTo(-0.1, -0.215, -0.06, -0.21);
      c.bezierCurveTo(0.0, -0.19, -0.02, -0.07, 0.07, -0.035);
      c.quadraticCurveTo(0.11, -0.02, 0.112, 0.03);
      c.closePath();
    }, 0.008);
    for (const [x, y] of [[-0.09, -0.17], [-0.065, -0.17], [-0.04, -0.15], [-0.015, -0.1], [0.01, -0.06], [0.04, -0.03]]) pen.line(look.pale, 0.006, [x, 0.02], [x, y]);
    pen.box(look.pale, -0.125, 0.045, 0.25, 0.048, 0.004, 0.008);
    for (let i = 0; i < 12; i++) if (i % 7 !== 2 && i % 7 !== 6) pen.line(look.ink, 0.009, [-0.11 + i * 0.02, 0.048], [-0.11 + i * 0.02, 0.07]);
  }]],
  [[0.46, 0.22, (pen, kit) => { // First prize
    const { look, tone, wood } = kit;
    for (const side of [-1, 1]) pen.line(wood, 0.018, [side * 0.05, -0.08], [side * 0.065, 0.12]);
    pen.box(kit.any(1), -0.09, -0.2, 0.18, 0.2, 0.03);
    pen.box(look.ink, -0.016, -0.24, 0.032, 0.05, 0.01, 0);
    const skin = tone(28, 0.6);
    pen.ball(skin, 0, -0.1, 0.115, 0.108);
    for (const k of [-0.075, -0.035, 0.035, 0.075]) pen.curve(deep(look, skin, 0.3), 0.011, [[k * 0.4, -0.19], [k * 1.15, -0.1], [k * 0.4, -0.01]]);
    pen.limb(tone(120, 0.42), [[0, -0.1], [0.012, -0.125]], [0.017, 0.012], 0.009);
    head(pen, kit, 0, 0.16, 6, 0, [[-0.065, -0.05], [0.065, -0.05]], tone(46, 0.72));
  }]],
];

// ── The middles, inside of a circle of radius one half ─────────

function tableFor(pen: Pen, kit: Kit, count: number, r: number, k: number, size = 1) {
  for (let i = 0; i < count; i++) {
    const a = (i / count) * TAU + 0.4;
    const [x, y] = polar(r, a);
    head(pen, kit, x, y, k + i, a - Math.PI / 2, [[-0.05, -0.09], [0.06, -0.085]], undefined, size);
  }
}

const MIDDLES: readonly Draw[] = [
  (pen, kit) => { // Picnic, since this morning
    const { look, tone } = kit;
    crown(pen, kit, -0.3, -0.24, 0.13);
    pen.at(0.02, 0.05, 1, (p) => {
      p.flat(withAlpha(look.ink, 0.16), -0.22, -0.16, 0.48, 0.38);
      p.box(look.pale, -0.24, -0.18, 0.48, 0.36, 0.01);
      const red = tone(6, 0.5);
      for (let j = 0; j < 6; j++) for (let i = 0; i < 8; i++) if ((i + j) % 2) p.flat(red, -0.24 + i * 0.06, -0.18 + j * 0.06, 0.06, 0.06);
      p.ball(look.pale, -0.06, 0.02, 0.055);
      p.ball(tone(34, 0.62), -0.06, 0.02, 0.036, 0.036, 0, 0.009);
      p.ball(tone(120, 0.46), 0.08, -0.05, 0.05, 0.036, 0.4);
      for (const t of [-0.02, 0.0, 0.02]) p.line(light(look, tone(120, 0.46), 0.5), 0.007, [0.05 + t, -0.07], [0.1 + t, -0.03]);
      p.box(kit.wood, 0.1, 0.05, 0.11, 0.09, 0.016);
      p.ball(tone(46, 0.72), 0.02, 0.1, 0.02);
    }, -0.18);
    head(pen, kit, -0.29, 0.1, 1, Math.PI / 2, [[-0.04, -0.09], [0.06, -0.09]]);
    head(pen, kit, 0.03, 0.33, 2, 0, [[-0.04, -0.1], [0.07, -0.08]], kit.yard(4));
    head(pen, kit, 0.06, -0.22, 6, Math.PI, [[-0.09, -0.06], [0.04, -0.1]]);
    pen.at(0.36, 0.04, 1, (p) => { // Takes a nap
      for (const side of [-1, 1]) p.limb(kit.yard(0), [[side * 0.02, 0.05], [side * 0.03, 0.17]], [0.026, 0.022]);
      p.box(kit.yard(3), -0.05, -0.07, 0.1, 0.14, 0.03);
      p.ball(look.pale, 0, -0.11, 0.065, 0.06);
      p.ball(kit.yard(1), 0, -0.11, 0.034, 0.03, 0, 0.008);
    }, -0.25);
  },
  (pen, kit) => { // Pond
    const { look, tone, wood } = kit;
    const water = tone(200, 0.6);
    pen.blob(lerpColor(kit.grass, look.pale, 0.4), [[-0.38, -0.08], [-0.2, -0.33], [0.12, -0.33], [0.37, -0.14], [0.35, 0.14], [0.1, 0.35], [-0.24, 0.29]]);
    pen.blob(water, [[-0.33, -0.07], [-0.18, -0.28], [0.11, -0.28], [0.32, -0.12], [0.3, 0.12], [0.08, 0.3], [-0.2, 0.25]], 0.01);
    for (const [x, y] of [[-0.12, -0.2], [0.14, 0.18], [-0.2, 0.1], [0.18, -0.16]]) pen.curve(light(look, water, 0.55), 0.01, [[x - 0.05, y], [x - 0.02, y - 0.014], [x + 0.02, y + 0.012], [x + 0.06, y]]);
    pen.at(-0.03, -0.02, 1, (p) => { // Fishing in all calm
      p.blob(wood, [[0, -0.19], [0.075, -0.06], [0.07, 0.13], [-0.07, 0.13], [-0.075, -0.06]]);
      p.blob(light(look, wood, 0.35), [[0, -0.15], [0.05, -0.05], [0.048, 0.105], [-0.048, 0.105], [-0.05, -0.05]], 0.009);
      for (const y of [-0.05, 0.06]) p.line(wood, 0.024, [-0.06, y], [0.06, y]);
    }, 0.9);
    head(pen, kit, -0.03, -0.01, 0, 1.3, [[-0.02, -0.08], [0.03, -0.08]], tone(46, 0.72), 0.95);
    pen.line(look.ink, 0.01, [0.04, -0.02], [0.2, 0.04]);
    pen.line(withAlpha(look.pale, 0.9), 0.006, [0.2, 0.04], [0.23, 0.1]);
    pen.ball(tone(6, 0.5), 0.23, 0.1, 0.014, 0.014, 0, 0.006);
    duck(pen, kit, -0.18, 0.12, 0.85, look.pale, 1.9);
    duck(pen, kit, 0.12, -0.18, 0.85, tone(28, 0.5), -0.9);
    for (const [x, y] of [[0.02, 0.2], [0.08, 0.23]]) {
      pen.disc(tone(125, 0.52), x, y, 0.036, 0.03);
      pen.disc(water, x + 0.02, y - 0.01, 0.014, 0.01);
    }
    for (let i = 0; i < 6; i++) pen.line(kit.leaf, 0.014, [0.3 + (i % 2) * 0.03, -0.2 + i * 0.028], [0.35 + (i % 3) * 0.024, -0.27 + i * 0.026]);
    crown(pen, kit, -0.34, 0.24, 0.09);
  },
  (pen, kit) => { // The famous hero on the snail, best seen by the shadow
    const { look, steel, tone } = kit;
    const gloom = lerpColor(kit.grass, look.ink, 0.42);
    for (let i = 0; i < 26; i++) pen.disc(pick([tone(340, 0.62), tone(46, 0.74), look.pale], (i % 3) / 3), ...polar(0.43, (i / 26) * TAU), 0.02);
    pen.at(0.04, 0.1, 0.86, (p) => {
      p.limb(gloom, [[-0.24, 0.22], [0.1, 0.22], [0.2, 0.19], [0.25, 0.08]], [0.02, 0.05, 0.05, 0.036], 0);
      for (const dx of [-0.03, 0.03]) {
        p.line(gloom, 0.016, [0.25, 0.08], [0.26 + dx, -0.02]);
        p.disc(gloom, 0.26 + dx, -0.03, 0.017);
      }
      p.disc(gloom, -0.03, 0.09, 0.14);
      p.limb(gloom, [[-0.03, 0.0], [-0.02, -0.13]], [0.05, 0.05], 0);
      p.disc(gloom, -0.02, -0.21, 0.05);
      p.flat(gloom, -0.09, -0.245, 0.14, 0.018);
      p.flat(gloom, -0.055, -0.3, 0.075, 0.07);
      p.line(gloom, 0.026, [0, -0.12], [0.1, -0.17], [0.16, -0.25]);
      p.line(gloom, 0.014, [0.16, -0.25], [0.24, -0.38]);
    });
    pen.box(lerpColor(look.pale, steel, 0.3), -0.29, -0.31, 0.26, 0.26, 0.02);
    pen.box(lerpColor(look.pale, steel, 0.55), -0.26, -0.28, 0.2, 0.2, 0.012, 0.01);
    pen.at(-0.16, -0.18, 0.8, (p) => {
      const bronze = tone(165, 0.5);
      p.limb(bronze, [[-0.15, 0.02], [0, 0], [0.13, 0], [0.18, -0.01]], [0.014, 0.05, 0.036, 0.03]);
      for (const side of [-1, 1]) p.line(bronze, 0.014, [0.19, side * 0.015], [0.235, side * 0.036]);
      p.ball(bronze, -0.02, 0, 0.09, 0.066);
      p.arc(deep(look, bronze, 0.4), 0.012, -0.02, 0, 0.044, 0.5, 5.4);
      p.ball(light(look, bronze, 0.2), 0.0, 0, 0.04, 0.066);
      p.ball(light(look, bronze, 0.34), 0.01, 0, 0.034, 0.034);
      p.line(light(look, bronze, 0.34), 0.02, [0.02, -0.06], [0.1, -0.09]);
    });
    duck(pen, kit, -0.16, -0.2, 0.4, look.pale, 1.4);
    head(pen, kit, -0.28, 0.24, 5, 0.4, [[-0.03, -0.09], [0.05, -0.09]]);
    pen.box(look.ink, -0.275, 0.125, 0.05, 0.034, 0.008, 0);
  },
  (pen, kit) => { // The smallest farm in the country
    const { look, tone, wood } = kit;
    pen.flat(withAlpha(look.ink, 0.2), -0.3, -0.24, 0.32, 0.24);
    const red = tone(6, 0.46);
    pen.box(red, -0.34, -0.3, 0.32, 0.13, 0.006);
    pen.box(light(look, red, 0.2), -0.34, -0.17, 0.32, 0.13, 0.006);
    for (let i = 1; i < 8; i++) for (const y of [-0.29, -0.16]) pen.line(deep(look, red, 0.25), 0.007, [-0.34 + i * 0.04, y], [-0.34 + i * 0.04, y + 0.11]);
    const soil = lerpColor(wood, look.ink, 0.3);
    pen.box(soil, 0.06, -0.33, 0.27, 0.25, 0.03);
    for (let j = 0; j < 4; j++) for (let i = 0; i < 5; i++) pen.ball([tone(115, 0.54), tone(30, 0.6), tone(130, 0.44), tone(340, 0.5)][j], 0.095 + i * 0.05, -0.295 + j * 0.06, 0.02, 0.02, 0, 0.007);
    head(pen, kit, 0.2, 0.0, 3, 0.2, [[-0.02, -0.09], [0.05, -0.09]], tone(46, 0.72));
    pen.line(wood, 0.014, [0.24, -0.04], [0.28, -0.16]);
    cow(pen, kit, -0.2, 0.16, 1.2);
    cow(pen, kit, 0.08, 0.24, -0.5, 1);
    for (let i = 0; i < 9; i++) {
      const a = 0.35 + i * 0.29;
      pen.line(look.pale, 0.02, polar(0.43, a), polar(0.43, a + 0.25));
      pen.disc(look.pale, ...polar(0.43, a), 0.02);
    }
    for (const [x, y, t] of [[0.27, 0.14, 0.5], [0.33, 0.06, 2.4]]) pen.at(x, y, 0.6, (p) => {
      p.ball(look.pale, 0, 0.02, 0.04, 0.055);
      p.ball(look.pale, 0, -0.05, 0.026);
      p.disc(tone(6, 0.5), 0, -0.05, 0.009, 0.024);
      p.facet(tone(36, 0.62), [-0.01, -0.07], [0.01, -0.07], [0, -0.098]);
    }, t);
  },
  (pen, kit) => { // Somebody has moved in
    const { look, tone, wood } = kit;
    const canvas = kit.yard(1);
    pen.at(-0.14, -0.12, 1, (p) => {
      p.flat(withAlpha(look.ink, 0.2), -0.15, -0.13, 0.36, 0.34);
      p.poly(canvas, [[-0.18, -0.16], [0, -0.17], [0, 0.17], [-0.18, 0.16]]);
      p.poly(light(look, canvas, 0.4), [[0.18, -0.16], [0, -0.17], [0, 0.17], [0.18, 0.16]]);
      for (const y of [-0.09, 0.0, 0.09]) {
        p.flat(light(look, canvas, 0.4), -0.18, y - 0.02, 0.18, 0.04);
        p.flat(canvas, 0, y - 0.02, 0.18, 0.04);
      }
      for (const [x, y] of [[-0.24, -0.2], [0.24, -0.2], [-0.24, 0.2], [0.24, 0.2]]) p.line(look.pale, 0.008, [x * 0.75, y * 0.8], [x, y]);
    }, 0.35);
    // Fire with a pot, and the chair of the house
    for (let i = 0; i < 8; i++) pen.ball(kit.steel, ...polar(0.075, i * 0.785, 0.19, 0.17), 0.022, 0.02, i, 0.009);
    pen.blob(tone(26, 0.64), Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.03 : 0.055, i * 0.628, 0.19, 0.17)), 0.008);
    pen.ball(look.ink, 0.19, 0.17, 0.032, 0.032, 0, 0);
    pen.box(kit.yard(3), 0.07, 0.28, 0.12, 0.09, 0.02);
    head(pen, kit, 0.12, 0.31, 6, 0.4, [[-0.02, -0.08], [0.06, -0.09]], undefined);
    // Washing
    pen.line(look.pale, 0.008, [0.16, -0.32], [0.38, -0.04]);
    for (const [t, k] of [[0.14, 0], [0.4, 2], [0.66, 4], [0.86, 5]]) {
      const [x, y] = between([0.16, -0.32], [0.38, -0.04], t);
      pen.at(x, y, 1, (p) => p.box(kit.yard(k), -0.028, -0.01, 0.056, 0.07, 0.008), 0.9);
    }
    pen.box(wood, -0.34, 0.2, 0.1, 0.07, 0.01);
    pen.box(tone(6, 0.5), -0.27, 0.18, 0.02, 0.05, 0.004, 0.008);
    crown(pen, kit, -0.16, 0.31, 0.07);
  },
  (pen, kit) => { // The largest cat in town will not move
    const { look, tone } = kit;
    const fur = tone(30, 0.6);
    pen.disc(withAlpha(look.ink, 0.2), 0.03, 0.05, 0.38, 0.37);
    pen.ball(fur, 0, 0, 0.37, 0.355);
    for (let i = 0; i < 11; i++) {
      const a = -2.5 + i * 0.33;
      pen.limb(deep(look, fur, 0.3), [polar(0.355, a), polar(0.27, a + 0.03), polar(0.19, a + 0.02)], [0.03, 0.022, 0.006], 0);
    }
    pen.limb(fur, [[0.33, 0.1], [0.24, 0.26], [0.05, 0.33], [-0.14, 0.3], [-0.24, 0.2]], [0.05, 0.055, 0.055, 0.05, 0.042]);
    for (const [x, y, t] of [[0.22, 0.27, 0.8], [0.12, 0.315, 1.2], [0.0, 0.325, 1.6]]) pen.at(x, y, 1, (p) => p.line(deep(look, fur, 0.3), 0.026, [-0.04, 0], [0.04, 0]), t);
    pen.at(-0.1, 0.06, 0.155, (h) => {
      for (const side of [-1, 1]) {
        h.poly(fur, [[side * 0.14, -0.78], [side * 0.86, -1.34], [side * 0.98, -0.34]]);
        h.facet(tone(350, 0.62), [side * 0.42, -0.82], [side * 0.8, -1.1], [side * 0.84, -0.58]);
      }
      h.ball(fur, 0, 0, 1.12, 0.94);
      h.ball(look.pale, 0, 0.42, 0.46, 0.32, 0, 0);
      for (const side of [-1, 1]) h.arc(look.ink, 0.1, side * 0.45, -0.06, 0.2, 0.1 * Math.PI, 0.9 * Math.PI);
      h.disc(tone(350, 0.5), 0, 0.26, 0.12, 0.08);
      h.curve(look.ink, 0.07, [[-0.24, 0.48], [-0.1, 0.55], [0, 0.4], [0.1, 0.55], [0.24, 0.48]]);
      for (const side of [-1, 1]) for (const y of [0.3, 0.46]) h.line(look.pale, 0.05, [side * 0.6, y], [side * 1.25, y - 0.06 + (y - 0.3)]);
      for (const x of [-0.24, 0, 0.24]) h.line(deep(look, fur, 0.3), 0.12, [x, -0.84], [x * 0.8, -0.5]);
    }, -0.12, false, 0.09);
    duck(pen, kit, 0.12, -0.1, 0.5, look.pale, 0.7);
  },
  (pen, kit) => { // A maze, and somebody in it since Tuesday
    const { look } = kit;
    const path = lerpColor(kit.grass, look.pale, 0.55);
    pen.disc(path, 0, 0, 0.44);
    for (const [r, gap] of [[0.41, 0.6], [0.3, 3.6], [0.19, 1.6]]) {
      pen.arc(withAlpha(look.ink, 0.18), 0.05, 0.014, 0.02, r, gap + 0.34 * (0.3 / r), gap + TAU - 0.34 * (0.3 / r));
      pen.arc(deep(look, kit.leaf, 0.55), 0.06, 0, 0, r, gap + 0.34 * (0.3 / r), gap + TAU - 0.34 * (0.3 / r));
      pen.arc(kit.leaf, 0.042, 0, 0, r, gap + 0.34 * (0.3 / r), gap + TAU - 0.34 * (0.3 / r));
      for (let i = 0; i < r * 64; i++) {
        const a = gap + 0.42 * (0.3 / r) + i * (0.056 / r);
        if (a < gap + TAU - 0.4 * (0.3 / r)) pen.disc(light(look, kit.leaf, 0.24), ...polar(r + (i % 2 ? 0.006 : -0.008), a), 0.012);
      }
    }
    for (const [a, from, to] of [[2.2, 0.3, 0.41], [5, 0.19, 0.3], [0.1, 0.3, 0.41]]) {
      pen.line(deep(look, kit.leaf, 0.55), 0.06, polar(from, a), polar(to, a));
      pen.line(kit.leaf, 0.042, polar(from, a), polar(to, a));
    }
    pen.ball(kit.steel, 0, 0, 0.085);
    pen.ball(kit.tone(200, 0.68), 0, 0, 0.06, 0.06, 0, 0.01);
    pen.disc(look.pale, 0, 0, 0.02);
    head(pen, kit, ...polar(0.245, 0.4), 4, 1.4, [[-0.1, -0.07], [0.1, -0.07]], undefined, 0.8);
    head(pen, kit, ...polar(0.355, 4.1), 1, -0.4, [[-0.1, -0.05], [0.03, -0.09]], kit.yard(0), 0.8);
  },
  (pen, kit) => { // The neighbours play cards
    const { look, tone, wood } = kit;
    pen.disc(lerpColor(kit.grass, look.pale, 0.4), 0, 0, 0.36);
    tableFor(pen, kit, 7, 0.27, 1, 1.05);
    pen.disc(withAlpha(look.ink, 0.2), 0.02, 0.03, 0.18);
    pen.ball(wood, 0, 0, 0.175);
    pen.ball(tone(140, 0.42), 0, 0, 0.145, 0.145, 0, 0.01);
    for (let i = 0; i < 7; i++) pen.at(...polar(0.115, (i / 7) * TAU + 0.4), 1, (p) => {
      for (const t of [-0.3, 0, 0.3]) p.at(0, 0.02, 1, (q) => q.box(look.pale, -0.014, -0.045, 0.028, 0.042, 0.004, 0.006), t);
    }, (i / 7) * TAU + 0.4 - Math.PI / 2);
    for (const [x, y, t, c] of [[0, 0.01, 0.2, tone(6, 0.5)], [0.02, -0.02, -0.5, look.ink]] as const) pen.at(x, y, 1, (p) => {
      p.box(look.pale, -0.02, -0.03, 0.04, 0.06, 0.005, 0.007);
      p.disc(c, 0, 0, 0.01);
    }, t);
    for (const a of [0.9, 2.7, 4.6]) crown(pen, kit, ...polar(0.42, a), 0.06, kit.leaf, tone(340, 0.62));
  },
  (pen, kit) => { // The final
    const { look, tone } = kit;
    const lines = look.pale;
    pen.at(0, 0, 1, (p) => {
      const turf = lerpColor(kit.grass, kit.leaf, 0.5);
      p.box(turf, -0.36, -0.23, 0.72, 0.46, 0.01, 0.01);
      for (let i = 0; i < 4; i++) p.flat(light(look, turf, 0.12), -0.36 + i * 0.18, -0.23, 0.09, 0.46);
      p.stroke(lines, 0.012, (c) => c.rect(-0.34, -0.21, 0.68, 0.42));
      p.line(lines, 0.012, [0, -0.21], [0, 0.21]);
      p.arc(lines, 0.012, 0, 0, 0.07, 0, TAU);
      for (const side of [-1, 1]) {
        p.stroke(lines, 0.012, (c) => c.rect(side * 0.34, -0.1, side * -0.09, 0.2));
        for (let i = 0; i < 4; i++) p.line(withAlpha(lines, 0.7), 0.006, [side * 0.35, -0.06 + i * 0.04], [side * 0.4, -0.06 + i * 0.04]);
        p.stroke(lines, 0.016, (c) => c.rect(side * 0.34, -0.07, side * 0.06, 0.14));
      }
      for (const [x, y, t, k] of [[-0.28, 0, 1.57, 0], [-0.13, -0.1, 1.2, 0], [-0.08, 0.13, 1, 0], [0.12, 0.03, -1.4, 1], [0.17, -0.13, -2, 1], [0.27, 0.07, -1.57, 1]]) p.at(x, y, 0.72, (q) => {
        const shirt = k ? tone(210, 0.5) : tone(6, 0.5);
        for (const side of [-1, 1]) q.limb(shirt, [[side * 0.06, 0.01], [side * 0.12, -0.03 * side]], [0.022, 0.018]);
        q.ball(shirt, 0, 0.012, 0.08, 0.046);
        q.ball(kit.hair(x * 10 + 5), 0, -0.004, 0.044);
      }, t);
      p.ball(look.pale, 0.05, 0.02, 0.024, 0.024, 0, 0.009);
    }, -0.3);
    pen.at(0.02, -0.37, 1, (p) => p.box(kit.wood, -0.14, -0.02, 0.28, 0.045, 0.01), -0.1);
    for (const [i, x] of [-0.08, 0.02, 0.11].entries()) head(pen, kit, x, -0.37, i + 2, Math.PI, [[-0.09, -0.05], [0.09, -0.05]], undefined, 0.7);
  },
  (pen, kit) => { // Swimming pool, no lifeguard needed
    const { look, tone, wood } = kit;
    pen.disc(lerpColor(look.pale, wood, 0.16), 0, 0, 0.4);
    for (let i = 0; i < 20; i++) pen.line(lerpColor(look.pale, wood, 0.42), 0.007, polar(0.29, i * 0.314), polar(0.4, i * 0.314));
    const water = tone(190, 0.62);
    pen.ball(look.pale, 0, 0, 0.29);
    pen.ball(water, 0, 0, 0.262, 0.262, 0, 0.01);
    for (const [x, y] of [[-0.14, -0.1], [0.05, 0.16], [0.1, -0.16], [-0.1, 0.09]]) pen.curve(light(look, water, 0.6), 0.01, [[x - 0.05, y], [x - 0.02, y - 0.016], [x + 0.02, y + 0.012], [x + 0.06, y]]);
    pen.at(0.09, 0.04, 1, (p) => {
      p.ball(tone(340, 0.66), 0, 0, 0.09);
      for (let i = 0; i < 4; i++) p.at(0, 0, 1, (q) => q.facet(look.pale, polar(0.044, -0.25), polar(0.086, -0.22), polar(0.086, 0.22), polar(0.044, 0.25)), i * 1.57);
      p.ball(water, 0, 0, 0.044, 0.044, 0, 0.01);
      head(p, kit, 0, 0.0, 5, 0, [[-0.11, -0.03], [0.11, -0.03]], undefined, 0.8);
    }, 0.5);
    pen.at(-0.12, -0.02, 1, (p) => {
      p.box(kit.yard(1), -0.055, -0.14, 0.11, 0.27, 0.03);
      for (const y of [-0.06, 0.0, 0.06]) p.line(light(look, kit.yard(1), 0.6), 0.02, [-0.05, y], [0.05, y]);
      for (const side of [-1, 1]) p.limb(kit.skin(2), [[side * 0.018, 0.04], [side * 0.022, 0.12]], [0.02, 0.016]);
      p.box(kit.yard(4), -0.038, -0.05, 0.076, 0.1, 0.025);
      for (const side of [-1, 1]) p.limb(kit.skin(2), [[side * 0.035, -0.035], [side * 0.075, 0.03]], [0.017, 0.015]);
      p.ball(kit.skin(2), 0, -0.08, 0.042);
      p.box(look.ink, -0.034, -0.09, 0.068, 0.02, 0.008, 0);
    }, -0.4);
    pen.box(kit.yard(3), -0.045, -0.4, 0.09, 0.16, 0.01);
    for (const [a, k] of [[0.6, 0], [2.4, 2], [3.9, 5]]) {
      const [x, y] = polar(0.4, a);
      pen.disc(withAlpha(look.ink, 0.2), x + 0.03, y + 0.035, 0.085);
      pen.ball(kit.yard(k), x, y, 0.085);
      for (let i = 0; i < 4; i++) pen.facet(look.pale, [x, y], polar(0.08, i * 1.571, x, y), polar(0.08, i * 1.571 + 0.785, x, y));
    }
  },
];

// ── Between the roads, inside of a circle of radius 0.7 ─────────

function house(pen: Pen, kit: Kit, x: number, y: number, w: number, h: number, turn: number, color: string) {
  const { look } = kit;
  pen.at(x + 0.05, y + 0.06, 1, (p) => p.flat(withAlpha(look.ink, 0.2), -w / 2, -h / 2, w, h), turn);
  pen.at(x, y, 1, (p) => {
    p.box(color, -w / 2, -h / 2, w, h / 2, 0.006);
    p.box(light(look, color, 0.22), -w / 2, 0, w, h / 2, 0.006);
    for (let j = 0; j < 4; j++) for (let i = 0; i * 0.056 < w - 0.05; i++) p.line(withAlpha(look.ink, 0.22), 0.007, [-w / 2 + 0.03 + i * 0.056 + (j % 2) * 0.02, -h / 2 + 0.03 + j * (h / 4)], [-w / 2 + 0.03 + i * 0.056 + (j % 2) * 0.02, -h / 2 + 0.07 + j * (h / 4)]);
    p.line(light(look, color, 0.55), 0.02, [-w / 2, 0], [w / 2, 0]);
    p.box(kit.steel, w * 0.2, -h * 0.34, 0.06, 0.06, 0.006);
    p.disc(look.ink, w * 0.2 + 0.03, -h * 0.34 + 0.03, 0.015);
  }, turn);
}

const LANDS: readonly Draw[] = [
  (pen, kit) => { // A farm house behind its washing
    house(pen, kit, 0.02, -0.12, 0.44, 0.32, 0.2, kit.yard(0));
    crown(pen, kit, -0.34, 0.12, 0.14);
    crown(pen, kit, -0.18, 0.32, 0.1, kit.leaf, kit.tone(6, 0.5));
    pen.line(kit.look.pale, 0.008, [0.06, 0.32], [0.44, 0.16]);
    for (const [i, t] of [0.16, 0.36, 0.56, 0.78].entries()) pen.at(...between([0.06, 0.32], [0.44, 0.16], t), 1, (p) => p.box(kit.yard(i + 2), -0.03, -0.006, 0.06, 0.08, 0.008), -0.4);
    head(pen, kit, 0.32, 0.36, 3, -0.3, [[-0.05, -0.1], [0.06, -0.09]]);
  },
  (pen, kit) => { // Cherries for everyone
    for (const [i, [x, y]] of ([[-0.32, -0.2], [0, -0.32], [0.33, -0.2], [-0.4, 0.14], [0.36, 0.2], [0, 0.36]] as const).entries()) crown(pen, kit, x, y, 0.13, i % 2 ? kit.leaf : light(kit.look, kit.leaf, 0.1), kit.tone(6, 0.5));
    for (const side of [-1, 1]) pen.line(kit.wood, 0.018, [-0.02 + side * 0.04, 0.02], [0.02 + side * 0.03, -0.24]);
    for (let i = 0; i < 6; i++) pen.line(kit.wood, 0.014, between([-0.06, 0.0], [-0.01, -0.22], i / 5), between([0.02, 0.0], [0.05, -0.22], i / 5));
    head(pen, kit, 0.01, -0.12, 6, 0.1, [[-0.05, -0.1], [0.07, -0.08]], kit.tone(46, 0.72));
    pen.ball(kit.wood, 0.14, 0.08, 0.06);
    for (const [x, y] of [[0.12, 0.06], [0.16, 0.07], [0.14, 0.1]]) pen.disc(kit.tone(6, 0.5), x, y, 0.02);
  },
  (pen, kit) => { // Cows look at the traffic
    cow(pen, kit, -0.24, -0.22, -0.7);
    cow(pen, kit, 0.2, -0.26, 0.5, 1);
    cow(pen, kit, 0.04, 0.06, 2.6);
    cow(pen, kit, 0.36, 0.14, 1.7);
    cow(pen, kit, -0.3, 0.22, -2.2, 1);
    pen.box(kit.wood, -0.02, 0.32, 0.22, 0.09, 0.02);
    pen.box(kit.tone(200, 0.62), 0.0, 0.34, 0.18, 0.05, 0.01, 0.01);
    crown(pen, kit, -0.5, 0.02, 0.08);
  },
  (pen, kit) => { // A village
    house(pen, kit, -0.22, -0.24, 0.3, 0.24, -0.35, kit.yard(1));
    house(pen, kit, 0.24, -0.16, 0.28, 0.26, 0.5, kit.yard(3));
    house(pen, kit, -0.08, 0.24, 0.34, 0.24, 0.12, kit.yard(5));
    pen.blob(kit.tone(195, 0.64), [[0.24, 0.16], [0.38, 0.12], [0.44, 0.22], [0.34, 0.34], [0.22, 0.28]]);
    crown(pen, kit, -0.42, 0.08, 0.1);
    crown(pen, kit, 0.02, -0.04, 0.07);
    crown(pen, kit, 0.2, 0.44, 0.07);
  },
  (pen, kit) => { // Even up there somebody asks for the way
    const { look } = kit;
    pen.disc(withAlpha(look.ink, 0.2), 0.12, 0.14, 0.4);
    for (let i = 0; i < 12; i++) {
      const color = [kit.yard(0), look.pale, kit.yard(2), kit.tone(46, 0.74)][i % 4];
      pen.form(color, (c) => {
        c.moveTo(-0.02, -0.04);
        c.arc(-0.02, -0.04, 0.4, (i / 12) * TAU, ((i + 1) / 12) * TAU);
        c.closePath();
      }, 0.01);
    }
    pen.stroke(look.ink, 0.016, (c) => c.arc(-0.02, -0.04, 0.4, 0, TAU));
    pen.arc(kit.yard(4), 0.05, -0.02, -0.04, 0.22, 0, TAU);
    pen.ball(kit.yard(1), -0.02, -0.04, 0.07);
    pen.at(0.33, 0.29, 1, (p) => {
      p.box(kit.wood, -0.08, -0.07, 0.16, 0.14, 0.02);
      head(p, kit, 0, 0, 2, 2.2, [[-0.09, -0.09], [0.09, -0.09]]);
    }, 0.4);
  },
  (pen, kit) => { // Sunflowers and the one who guards them
    const { look, tone } = kit;
    for (let j = 0; j < 6; j++) for (let i = 0; i < 7; i++) {
      const [x, y] = [-0.42 + i * 0.14 + (j % 2) * 0.05, -0.36 + j * 0.145];
      if (Math.hypot(x, y) > 0.52 || Math.hypot(x - 0.02, y) < 0.12) continue;
      pen.disc(kit.leaf, x + 0.03, y + 0.03, 0.05, 0.03, 0.6);
      pen.blob(tone(46, 0.74), Array.from({ length: 14 }, (_, k) => polar(k % 2 ? 0.034 : 0.056, k * 0.449, x, y)), 0.008);
      pen.disc(tone(24, 0.34), x, y, 0.024);
    }
    pen.line(kit.wood, 0.024, [-0.14, 0.0], [0.18, 0.0]);
    head(pen, kit, 0.02, 0, 0, 0, [[-0.13, 0.0], [0.13, 0.0]], tone(40, 0.66), 1.05);
    for (const x of [-0.1, 0.14]) {
      pen.ball(look.ink, x, -0.02, 0.016, 0.03, 0.3, 0);
      pen.facet(tone(36, 0.62), [x - 0.006, -0.048], [x + 0.02, -0.05], [x + 0.014, -0.075]);
    }
  },
];

// scheme-mode: semantic — bg tints the fields, foregrounds paint vehicles, people and roofs
export const roundaboutMerryTraffic: PatternGenerator = {
  name: 'roundabout-merry-traffic',
  displayName: 'Merry Roundabouts',
  description:
    'Roundabouts from above that nobody wants to leave: a hay cart, a marching band, a bride on a scooter, ducks in a row and a lost lorry with a boat. The green middles hold a picnic, a pond, a tiny farm and a huge cat.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const roundaboutSize = getParam(options, paramDefs, 'roundaboutSize');
    const traffic = getParam(options, paramDefs, 'traffic');
    const middle = getParam(options, paramDefs, 'middle');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.345 * roundaboutSize, 90);
    const [slideX, slideY, slant, firstMiddle, firstCar, firstLand] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const carAt = forkPlaces(rand);
    const landAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const colors = single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const strong = colors.map((color) => toned(look, color, night ? 0.54 : 0.5));
    const green = single ? lerpColor(bg, look.brights[0], 0.34) : near(look, 115, night ? 0.36 : 0.68);
    const grass = night ? lerpColor(bg, green, 0.62) : lerpColor(bg, green, 0.62);
    const road = night ? lerpColor(bg, pale, single ? 0.24 : 0.2) : lerpColor(ink, bg, single ? 0.42 : 0.34);
    const kerb = night ? lerpColor(road, pale, 0.62) : lerpColor(pale, bg, 0.4);
    const paint = lerpColor(road, pale, 0.78);
    const [skinFrom, hairFrom] = [Math.floor(slideX * 97), Math.floor(slideY * 89)];
    const from = (base: string, list: readonly string[]) => (k: number) => distinct(base, [list[wrap(Math.floor(k), list.length)], list[wrap(Math.floor(k) + 1, list.length)], pale, ink], 62);
    const wood = single ? lerpColor(ink, pale, 0.52) : lerpColor(near(look, 32, 0.5), near(look, 20, 0.44), 0.4);
    const kitFor = (start: number): Kit => ({
      look,
      any: (k) => from(road, strong)(k + start),
      yard: (k) => from(grass, strong)(k + start),
      tone: (hue, level) => near(look, hue, level),
      skin: (k) => look.skins[wrap(Math.floor(k) * 3 + start + skinFrom, look.skins.length)],
      hair: (k) => look.hairs[wrap(Math.floor(k) * 5 + start * 2 + hairFrom, look.hairs.length)],
      road,
      grass,
      leaf: single ? lerpColor(ink, look.brights[0], 0.7) : near(look, 135, night ? 0.42 : 0.44),
      wood,
      steel: lerpColor(pale, ink, 0.3),
      glass: single ? lerpColor(pale, look.brights[0], 0.35) : lerpColor(near(look, 200, 0.7), pale, 0.4),
    });

    // The net of roads: a square lattice, a little slanted, that no point fits exactly
    const gap = 2.72;
    const lean = 0.12 + slant * 0.16;
    const [cos, sin] = [Math.cos(lean) * gap, Math.sin(lean) * gap];
    const centre = (i: number, j: number): Dot => {
      const [jx, jy] = rolls(placeAt(i, j, 1), 2);
      return [(i + slideX - 0.5) * cos - (j + slideY - 0.5) * sin + (jx - 0.5) * 0.22, (i + slideX - 0.5) * sin + (j + slideY - 0.5) * cos + (jy - 0.5) * 0.22];
    };
    const reach = Math.ceil(Math.hypot(halfX, halfY) / gap) + 2;
    const seen = ([x, y]: Dot, r: number) => Math.abs(x) < halfX + r && Math.abs(y) < halfY + r;
    const spots: { i: number; j: number; at: Dot }[] = [];
    for (let j = -reach; j <= reach; j++) for (let i = -reach; i <= reach; i++) if (seen(centre(i, j), gap * 1.5)) spots.push({ i, j, at: centre(i, j) });

    pen.flat(grass, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    // Fields first
    for (const { i, j, at } of spots) {
      const corners = [at, centre(i + 1, j), centre(i + 1, j + 1), centre(i, j + 1)];
      const heart = between(between(corners[0], corners[2], 0.5), between(corners[1], corners[3], 0.5), 0.5);
      if (!seen(heart, 1.5)) continue;
      const own = rolls(landAt(i, j), 5);
      const what = wrap(i + j * 2 + Math.floor(firstLand * LANDS.length), LANDS.length);
      const tint = [grass, lerpColor(grass, near(look, 48, 0.74), 0.3), lerpColor(grass, green, 0.6), lerpColor(grass, wood, 0.2)][Math.floor(own[0] * 4)];
      const field = (c: Ctx) => corners.forEach(([x, y], k) => (k ? c.lineTo(x, y) : c.moveTo(x, y)));
      pen.clip(field, () => {
        pen.at(heart[0], heart[1], 1, (p) => {
          p.flat(tint, -2.2, -2.2, 4.4, 4.4);
          for (let k = -14; k < 15; k++) {
            if (what % 2) p.line(lerpColor(tint, ink, 0.1), 0.02, [-2.2, k * 0.13], [2.2, k * 0.13]);
            else for (let m = -8; m < 9; m++) p.line(lerpColor(tint, ink, 0.2), 0.009, [m * 0.24 + (k % 2) * 0.11, k * 0.17], [m * 0.24 + (k % 2) * 0.11 + 0.012, k * 0.17 - 0.03]);
          }
        }, own[1] * 3);
      });
      pen.at(heart[0], heart[1], 1.28, (p) => LANDS[what](p, kitFor(Math.floor(own[2] * 40))), (own[3] - 0.5) * 0.7, false, 0.0105);
    }

    // Kerb, then the road, so that all parts join
    const arms = spots.flatMap(({ i, j, at }) => [[at, centre(i + 1, j)], [at, centre(i, j + 1)]] as const);
    for (const [color, wide, ring] of [[lerpColor(kerb, ink, 0.7), 0.56, 1.03], [kerb, 0.535, 1.017], [road, 0.47, 0.985]] as const) {
      for (const [a, b] of arms) pen.line(color, wide, a, b);
      for (const { at } of spots) if (seen(at, 1.1)) pen.disc(color, at[0], at[1], ring);
    }

    // Arms: lines, crossings and who uses them
    for (const [n, [a, b]] of arms.entries()) {
      const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (!seen(between(a, b, 0.5), 1)) continue;
      const { i, j } = spots[Math.floor(n / 2)];
      const own = rolls(placeAt(i, j, 2 + (n % 2)), 6);
      const kit = kitFor(Math.floor(own[0] * 60));
      pen.at(a[0], a[1], 1, (p) => {
        // Here x runs along the road
        for (let x = 1.3; x < long - 1.02; x += 0.13) p.line(paint, 0.018, [x, 0], [x + 0.07, 0]);
        for (const x of [1.02, long - 1.02]) for (let k = 0; k < 4; k++) if (k % 2 === (x > 1.1 ? 0 : 1)) p.flat(paint, x - 0.012, -0.2 + k * 0.1, 0.024, 0.1);
        for (let k = 0; k < 6; k++) p.flat(paint, 1.11, -0.215 + k * 0.075, 0.13, 0.044);
        if (own[1] < 0.75) p.at(1.175, (own[2] - 0.5) * 0.3, 1, (q) => {
          const who = Math.floor(own[3] * 4);
          if (who === 0) { // With a balloon
            head(q, kit, 0, 0, 1, 0, [[-0.05, -0.05], [0.07, -0.05]], undefined, 0.8);
            q.line(pale, 0.006, [0.06, -0.04], [0.1, 0.06]);
            q.ball(kit.any(3), 0.11, 0.1, 0.05, 0.058);
          } else if (who === 1) { // In no hurry at all
            q.ball(lerpColor(wood, pale, 0.25), 0, 0, 0.05, 0.062);
            for (let k = 0; k < 12; k++) q.line(ink, 0.009, polar(0.02, k * 0.52), polar(0.058, k * 0.52 + 0.1));
            q.poly(lerpColor(wood, pale, 0.55), [[-0.024, -0.05], [0, -0.098], [0.024, -0.05]], 0.009);
            q.disc(ink, 0, -0.096, 0.01);
          } else if (who === 2) { // Shopping for the week
            head(q, kit, 0, 0.03, 4, 0, [[-0.045, -0.07], [0.045, -0.07]], kit.any(2), 0.85);
            q.box(kit.steel, -0.055, -0.15, 0.11, 0.12, 0.014);
            for (const [x, y, k] of [[-0.02, -0.12, 0], [0.025, -0.1, 3], [-0.015, -0.07, 5]]) q.disc(kit.any(k), x, y, 0.022);
          } else {
            head(q, kit, -0.05, 0, 2, 0, [[-0.06, -0.05], [0.04, -0.02]], undefined, 0.85);
            head(q, kit, 0.06, 0.03, 5, 0, [[-0.05, -0.03], [0.06, -0.05]], undefined, 0.62);
          }
        }, own[2] > 0.5 ? 0 : Math.PI);
        // One comes in on the left, and nobody ever comes out
        if (own[4] < traffic) p.at(long - 1.34, -0.118, 0.76, (q) => {
          const [car] = TRAFFIC[[1, 3, 16, 9, 14][Math.floor(own[5] * 5)]];
          q.at(0.03, 0.03, 1, (s) => s.box(withAlpha(ink, 0.24), -car[1] / 2, -car[0] / 2, car[1], car[0], 0.06, 0));
          car[2](q, kit);
        }, Math.PI / 2);
      }, Math.atan2(b[1] - a[1], b[0] - a[0]));
    }

    // Rings
    for (const { i, j, at: [x, y] } of spots) {
      if (!seen([x, y], 1.05)) continue;
      const own = rolls(placeAt(i, j), 4);
      const lane = (middle + 0.985) / 2 + 0.02;
      for (let k = 0; k < 24; k++) pen.arc(paint, 0.014, x, y, 0.93, k * 0.2618, k * 0.2618 + 0.13);
      pen.disc(lerpColor(kerb, ink, 0.7), x, y, middle + 0.045);
      pen.disc(kerb, x, y, middle + 0.032);
      for (let k = 0; k < 22; k++) pen.line(lerpColor(kerb, ink, 0.4), 0.01, polar(middle, k * 0.2856, x, y), polar(middle + 0.034, k * 0.2856, x, y));
      pen.ball(lerpColor(grass, green, 0.5), x, y, middle, middle, 0, 0.011);
      const serial = i * 3 + j * 4;
      pen.at(x, y, middle / 0.5, (p) => MIDDLES[wrap(serial + Math.floor(firstMiddle * MIDDLES.length), MIDDLES.length)](p, kitFor(Math.floor(own[0] * 60))), (own[1] - 0.5) * 0.5, false, 0.0125);

      // Everybody drives clockwise, one after the other, and the last one closes the circle
      const lucky = rolls(carAt(i, j), 12);
      const first = wrap((i * 5 + j * 9) + Math.floor(firstCar * TRAFFIC.length), TRAFFIC.length);
      const queue: { parts: readonly Part[]; long: number }[] = [];
      let used = 0;
      for (let n = 0; n < TRAFFIC.length && queue.length < 11; n++) {
        const parts = TRAFFIC[(first + n * 7) % TRAFFIC.length];
        const long = parts.reduce((sum, part) => sum + part[0], 0);
        if ((used + long + (queue.length + 1) * 0.06) / lane > TAU) continue;
        queue.push({ parts, long });
        used += long;
      }
      const space = (TAU * lane - used) / queue.length;
      let along = own[2] * TAU * lane;
      for (const [n, { parts, long }] of queue.entries()) {
        const kit = kitFor(Math.floor(own[3] * 50) + n * 3);
        const drift = (lucky[n] - 0.5) * 0.05;
        if (lucky[n] < traffic) {
          let back = along + long;
          const places = parts.map(([length, wide, draw]) => {
            back -= length / 2;
            const angle = back / lane;
            back -= length / 2;
            return { at: polar(lane + drift, angle, x, y), angle, length, wide, draw };
          });
          for (const { at, angle, length, wide } of places) pen.at(at[0] + 0.025, at[1] + 0.035, 1, (p) => p.box(withAlpha(ink, 0.24), -wide / 2, -length / 2 + 0.01, wide, length - 0.02, 0.05, 0), angle + Math.PI);
          for (const { at, angle, draw } of places.reverse()) pen.at(at[0], at[1], 1, (p) => draw(p, kit), angle + Math.PI);
        }
        along += long + space;
      }
    }
    ctx.restore();
  },
};
