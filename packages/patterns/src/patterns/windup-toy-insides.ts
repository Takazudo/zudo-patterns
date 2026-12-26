import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'toySize', label: 'Toy Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'gearing', label: 'Gearing (few and coarse to many and fine)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'workshop', label: 'Workshop', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Paint = string | CanvasGradient;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/** The numbers from `first` to `last` in an order of their own */
function shuffledOrder(rand: Rand, count: number): number[] {
  const keys = rolls(rand, count);
  return keys.map((_, i) => i).sort((a, b) => keys[a] - keys[b]);
}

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
    brights: single ? tones([0.6, 0.34, 0.78]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a5840', '#e3ab82', '#74483a', '#b0764f'] : tones([0.98, 0.76, 0.64, 0.88, 0.7, 0.82]),
    hairs: warm ? ['#33252a', '#6b4027', '#26211f', '#b0622f', '#d9a24e', '#4a3029'] : tones(night ? [0.3, 0.44, 0.22, 0.36, 0.5, 0.26] : [0.08, 0.3, 0.02, 0.36, 0.42, 0.16]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp(Math.log(lightness(color) / lightness(ink)) / span);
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
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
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
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 4);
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
    if (rim > 0) paint(edge ?? deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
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
  /** A cord with a dark rim */
  cord(color: string, width: number, trace: (ctx: Ctx) => void, rim = this.rim) {
    this.stroke(deep(this.look, color, 0.72), Math.max(width, 0.7 / this.pixel) + Math.max(rim, 1.2 / this.pixel), trace);
    this.stroke(color, width, trace);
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

const soft = (pen: Pen, x: number, y: number, rx: number, ry = rx * 0.2, alpha = 0.24) => pen.disc(withAlpha(pen.look.ink, alpha), x, y, rx, ry);

// ── Wheels that mesh ─────────

interface Gear {
  x: number;
  y: number;
  teeth: number;
  /** Size of one tooth. Two wheels run together only when it is the same. */
  module: number;
  /** Angle of the first tooth */
  phase: number;
}

/** The next wheel of a train, touching the last one in the direction `angle`: its gap takes the tooth. */
function meshed(last: Gear, teeth: number, angle: number): Gear {
  const [x, y] = polar(((last.teeth + teeth) * last.module) / 2, angle, last.x, last.y);
  const passed = ((angle - last.phase) * last.teeth) / TAU;
  return { x, y, teeth, module: last.module, phase: angle + Math.PI - ((0.5 - passed) * TAU) / teeth };
}

function drawGear(pen: Pen, { x, y, teeth, module: m, phase }: Gear, color: string, kind = 0) {
  const { look } = pen;
  const r = (teeth * m) / 2;
  const step = TAU / teeth;
  pen.form(color, (c) => {
    for (let i = 0; i < teeth; i++) {
      const a = phase + i * step;
      for (const [turn, radius] of [[-0.29, r - m * 0.95], [-0.15, r + m * 0.8], [0.15, r + m * 0.8], [0.29, r - m * 0.95]]) c.lineTo(...polar(radius, a + turn * step, x, y));
    }
    c.closePath();
  }, 0.012);
  const inner = r - m * 1.9;
  const hole = deep(look, color, 0.62);
  if (inner > m * 1.4) {
    if (kind === 0) for (let i = 0; i < 5; i++) pen.disc(hole, ...polar(inner * 0.6, phase + (i / 5) * TAU, x, y), inner * 0.24);
    else if (kind === 1) for (let i = 0; i < 4; i++) {
      const [a, b] = [phase + (i / 4) * TAU + 0.2, phase + ((i + 1) / 4) * TAU - 0.2];
      pen.form(hole, (c) => {
        c.arc(x, y, inner, a, b);
        c.arc(x, y, inner * 0.36, b, a, true);
        c.closePath();
      }, 0);
    } else {
      pen.arc(hole, m * 0.3, x, y, inner, 0, TAU);
      pen.arc(light(look, color, 0.5), m * 0.3, x, y, inner * 0.72, 3.4, 5);
    }
  }
  pen.ball(light(look, color, 0.55), x, y, Math.max(m * 0.95, 0.016), undefined, 0, 0.009);
}

// ── The bench ─────────

interface Shop {
  pen: Pen;
  look: Look;
  /** The tin, the second colour of the paint, and one for small things */
  tin: string;
  paint: string;
  trim: string;
  dark: string;
  gold: string;
  steel: string;
  copper: string;
  /** Teeth and size of a tooth for a wheel with this radius */
  wheel: (radius: number) => { teeth: number; module: number };
  /** Shows the additional wheels */
  more: boolean;
  mouse: (x: number, y: number, size: number, k: number, pose: MousePose, mirror?: boolean) => void;
}

/** A start of a train: a wheel with about this radius. */
const starting = (shop: Shop, x: number, y: number, radius: number, phase = 0.2): Gear => ({ x, y, phase, ...shop.wheel(radius) });
const follow = (last: Gear, radius: number, angle: number) => meshed(last, Math.max(7, Math.round((radius * 2) / last.module)), angle);

/** An opening with a folded edge. What is inside is drawn on dark ground. */
function opened(shop: Shop, trace: (c: Ctx) => void, inside: () => void) {
  const { pen, look, dark, steel, tin } = shop;
  pen.form(dark, trace, 0.075, deep(look, tin, 0.66));
  pen.clip(trace, inside);
  pen.stroke(light(look, steel, 0.45), 0.032, trace);
  pen.stroke(deep(look, tin, 0.7), 0.009, trace);
}

/** The key with two wings */
function windKey(shop: Shop, x: number, y: number, turn: number, size = 1) {
  const { pen, look, gold } = shop;
  pen.at(x, y, size, (p) => {
    p.box(shop.steel, -0.022, -0.1, 0.044, 0.12, 0.01);
    for (const s of [-1, 1]) p.form(gold, (c) => {
      c.ellipse(s * 0.085, -0.17, 0.085, 0.07, s * -0.3, 0, TAU);
    });
    for (const s of [-1, 1]) p.disc(deep(look, gold, 0.6), s * 0.092, -0.172, 0.036, 0.026, s * -0.3);
    p.ball(gold, 0, -0.145, 0.034);
    p.arc(light(look, gold, 0.6), 0.012, -0.09, -0.17, 0.06, 3.5, 4.8);
  }, turn);
}

/** Printed ornament, cut to the outline */
function printed(pen: Pen, trace: (c: Ctx) => void, color: string, kind: number, [x0, y0, x1, y1]: readonly [number, number, number, number]) {
  pen.clip(trace, () => {
    const gap = 0.105;
    if (kind === 1) for (let x = x0; x < x1; x += gap) pen.flat(color, x, y0, gap * 0.45, y1 - y0);
    else for (let j = 0; y0 + j * gap < y1 + gap; j++) for (let i = 0; x0 + i * gap < x1 + gap; i++) {
      const [x, y] = [x0 + (i + (j % 2) * 0.5) * gap, y0 + j * gap];
      if (kind === 0) pen.disc(color, x, y, 0.024);
      else if (kind === 2) pen.stroke(color, 0.018, (c) => c.arc(x, y, gap * 0.5, 0, Math.PI));
      else if (kind === 3) pen.facet(color, [x, y - 0.045], [x + 0.03, y], [x, y + 0.045], [x - 0.03, y]);
      else for (let k = 0; k < 4; k++) pen.disc(color, ...polar(0.02, k * 1.57 + 0.78, x, y), 0.016);
    }
  });
}

/** A light streak, as on new tin */
const gleam = (pen: Pen, points: readonly Dot[], width = 0.03) => pen.curve(withAlpha(pen.look.pale, 0.55), width, points);
const rivets = (shop: Shop, spots: readonly Dot[]) => {
  for (const [x, y] of spots) shop.pen.ball(light(shop.look, shop.steel, 0.4), x, y, 0.014, undefined, 0, 0.007);
};
const eye = (shop: Shop, x: number, y: number, r = 0.035) => {
  const { pen, look } = shop;
  pen.disc(look.ink, x, y, r, r * 1.15);
  pen.disc(look.pale, x - r * 0.3, y - r * 0.4, r * 0.34);
};
const roller = (shop: Shop, x: number, y: number, r: number) => {
  const { pen, look, trim } = shop;
  pen.ball(trim, x, y, r);
  pen.ball(light(look, trim, 0.7), x, y, r * 0.58, undefined, 0, 0.009);
  pen.disc(look.ink, x, y, r * 0.16);
};
/** A flat rod with an eye at both ends */
const rod = (pen: Pen, color: string, a: Dot, b: Dot, width = 0.032) => {
  pen.limb(color, [a, b], [width / 2, width / 2], 0.012);
  for (const [x, y] of [a, b]) pen.ball(light(pen.look, color, 0.5), x, y, width * 0.72, undefined, 0, 0.01);
};
/** A flat spring wound up around its middle */
function spiral(pen: Pen, color: string, x: number, y: number, r: number, turns: number, from = 0, width = 0.02) {
  const steps = Math.round(turns * 14);
  const points = Array.from({ length: steps + 1 }, (_, i): Dot => polar(mix(r * 0.12, r, i / steps), from + (i / steps) * turns * TAU, x, y));
  pen.cord(color, width, (c) => traceSmooth(c, points, false), 0.012);
}
/** A spring that is pressed along a line, seen from the side */
function coil(pen: Pen, color: string, a: Dot, b: Dot, r: number, loops: number, width = 0.02) {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const far = Math.hypot(dx, dy);
  const [nx, ny] = [-dy / far, dx / far];
  const back = deep(pen.look, color, 0.5);
  for (const front of [false, true]) for (let i = 0; i < loops; i++) {
    const at = (t: number, side: number): Dot => [a[0] + dx * t + nx * r * side, a[1] + dy * t + ny * r * side];
    const t = i / loops;
    if (front) pen.cord(color, width, (c) => {
      c.moveTo(...at(t, -1));
      c.lineTo(...at(t + 0.5 / loops, 1));
    }, 0.01);
    else pen.line(back, width, at(t + 0.5 / loops, 1), at(t + 1 / loops, -1));
  }
}

// ── The mechanics. One unit tall, standing on y = 0. ─────────

interface MousePose {
  hands: readonly [Dot, Dot];
  held?: (pen: Pen, shop: Pick<Shop, 'steel' | 'gold' | 'copper' | 'trim'>) => void;
  sleeps?: boolean;
  climbs?: boolean;
}

function drawMouse(pen: Pen, fur: string, coat: string, cap: string, pose: MousePose, shop: Pick<Shop, 'steel' | 'gold' | 'copper' | 'trim'>) {
  const { look } = pen;
  const pink = lerpColor(fur, look.single ? look.pale : near(look, 355, 0.7), 0.55);
  pen.limb(pink, [[-0.16, -0.1], [-0.5, -0.02], [-0.7, -0.22], [-0.86, -0.12]], [0.04, 0.035, 0.028, 0.012]);
  const [a, b] = pose.hands;
  pen.limb(deep(look, coat, 0.2), [[-0.1, -0.5], elbow([-0.1, -0.5], a, 0.2, 0.2, 1), a], [0.065, 0.055, 0.05]);
  pen.ball(pink, a[0], a[1], 0.055);
  for (const s of [-1, 1]) {
    pen.limb(fur, [[s * 0.1, -0.2], [s * 0.12, -0.05]], [0.08, 0.06]);
    pen.ball(pink, s * 0.12 + 0.05, -0.035, 0.12, 0.05);
  }
  const body: Dot[] = [[0, -0.62], [0.2, -0.5], [0.27, -0.24], [0.14, -0.1], [-0.14, -0.1], [-0.27, -0.24], [-0.2, -0.5]];
  pen.blob(coat, body);
  pen.line(deep(look, coat, 0.4), 0.025, [0.05, -0.56], [0.07, -0.12]);
  for (const y of [-0.42, -0.26]) pen.disc(look.pale, 0.12, y, 0.028);
  if (pose.held) pose.held(pen, shop);
  pen.limb(coat, [[0.12, -0.5], elbow([0.12, -0.5], b, 0.2, 0.2, -1), b], [0.07, 0.058, 0.05]);
  pen.ball(pink, b[0], b[1], 0.058);
  // Head to the right, with large ears
  pen.at(0.04, -0.78, 1, (p) => {
    for (const [x, y, r] of [[-0.2, -0.2, 0.17], [0.13, -0.24, 0.16]]) {
      p.ball(fur, x, y, r);
      p.disc(pink, x, y + 0.01, r * 0.62);
    }
    p.blob(fur, [[-0.24, 0.02], [-0.16, -0.2], [0.06, -0.24], [0.24, -0.08], [0.42, 0.06], [0.38, 0.13], [0.1, 0.2], [-0.16, 0.18]]);
    p.ball(near(look, 355, 0.56), 0.42, 0.06, 0.05, undefined, 0, 0.02);
    if (pose.sleeps) p.arc(look.ink, 0.03, 0.12, -0.04, 0.05, 0.2, 2.9);
    else p.disc(distinct(fur, [look.ink, look.pale]), 0.13, -0.03, 0.036, 0.046);
    for (const k of [-1, 1]) p.line(withAlpha(look.ink, 0.7), 0.012, [0.3, 0.1], [0.5, 0.12 + k * 0.06]);
    p.form(cap, (c) => {
      c.moveTo(-0.2, -0.16);
      c.quadraticCurveTo(-0.06, -0.42, 0.17, -0.2);
      c.quadraticCurveTo(0.3, -0.2, 0.36, -0.12);
      c.quadraticCurveTo(0.1, -0.16, -0.2, -0.16);
    });
  });
}

const POSES = {
  oil: {
    hands: [[0.36, -0.46], [0.42, -0.5]],
    held: (pen, { copper }) => {
      pen.poly(copper, [[0.3, -0.34], [0.52, -0.34], [0.47, -0.54], [0.36, -0.54]]);
      pen.limb(copper, [[0.42, -0.54], [0.56, -0.72], [0.76, -0.7]], [0.035, 0.022, 0.014]);
      pen.disc(near(pen.look, 45, 0.7), 0.79, -0.62, 0.03, 0.045);
    },
  },
  driver: {
    hands: [[0.3, -0.5], [0.4, -0.62]],
    held: (pen, { steel, trim }) => pen.at(0.36, -0.56, 1, (p) => {
      p.box(steel, 0.08, -0.025, 0.5, 0.05, 0.01);
      p.poly(steel, [[0.56, -0.05], [0.68, -0.018], [0.68, 0.018], [0.56, 0.05]]);
      p.box(trim, -0.26, -0.07, 0.36, 0.14, 0.05);
    }, -0.3),
  },
  carry: {
    hands: [[-0.14, -1.14], [0.24, -1.16]],
    held: (pen, { gold }) => pen.at(0.05, -1.27, 1, (p) => {
      p.box(gold, -0.5, -0.05, 0.7, 0.1, 0.03);
      p.box(gold, -0.46, 0, 0.08, 0.17, 0.02);
      p.box(gold, -0.3, 0, 0.08, 0.13, 0.02);
      p.ball(gold, 0.36, 0, 0.19);
      p.disc(deep(pen.look, gold, 0.6), 0.36, 0, 0.09);
    }, -0.06),
  },
  wave: { hands: [[-0.36, -0.78], [0.3, -0.3]] },
  pull: { hands: [[0.44, -0.42], [0.42, -0.34]] },
  plan: {
    hands: [[0.2, -0.36], [0.5, -0.4]],
    held: (pen) => {
      const { look } = pen;
      const paper = light(look, near(look, 205, 0.6), 0.5);
      pen.poly(paper, [[0.14, -0.6], [0.6, -0.68], [0.66, -0.3], [0.2, -0.22]]);
      pen.arc(deep(look, paper, 0.6), 0.025, 0.4, -0.45, 0.1, 0, TAU);
      pen.line(deep(look, paper, 0.6), 0.022, [0.27, -0.33], [0.56, -0.38]);
    },
  },
  climb: { hands: [[0.26, -0.72], [0.28, -0.56]], climbs: true },
} satisfies Record<string, MousePose>;

// ── Ten toys, about one unit tall, standing on y = 0 ─────────

type Toy = (shop: Shop) => void;

const duck: Toy = (shop) => {
  const { pen, look, tin, paint, trim, gold, steel, copper } = shop;
  windKey(shop, -0.24, -0.62, -0.28);
  const body: Dot[] = [[-0.64, -0.68], [-0.42, -0.6], [-0.12, -0.66], [0.1, -0.7], [0.36, -0.7], [0.48, -0.44], [0.36, -0.2], [0, -0.1], [-0.36, -0.18], [-0.54, -0.42]];
  const beak = near(look, 30, 0.62);
  pen.blob(beak, [[0.44, -0.93], [0.62, -0.96], [0.72, -0.9], [0.6, -0.85], [0.68, -0.82], [0.54, -0.78], [0.42, -0.82]]);
  pen.limb(tin, [[0.24, -0.56], [0.27, -0.76], [0.3, -0.88]], [0.22, 0.17, 0.19]);
  pen.blob(tin, body);
  pen.limb(tin, [[0.24, -0.56], [0.27, -0.76], [0.3, -0.88]], [0.2, 0.165, 0.19], 0);
  printed(pen, (c) => traceSmooth(c, body), paint, 2, [-0.6, -0.7, 0.5, -0.05]);
  pen.stroke(trim, 0.05, (c) => {
    c.moveTo(0.11, -0.72);
    c.quadraticCurveTo(0.28, -0.64, 0.44, -0.73);
  });
  gleam(pen, [[0.16, -0.94], [0.2, -1.02], [0.29, -1.04]]);
  eye(shop, 0.38, -0.93);
  const window: Dot[] = [[-0.38, -0.5], [-0.1, -0.56], [0.2, -0.55], [0.34, -0.42], [0.24, -0.24], [-0.02, -0.18], [-0.3, -0.24]];
  opened(shop, (c) => traceSmooth(c, window), () => {
    const first = starting(shop, -0.26, -0.4, 0.11);
    const second = follow(first, 0.07, 0.42);
    const third = follow(second, 0.135, -0.36);
    const fourth = follow(third, 0.065, 0.5);
    rod(pen, steel, [0.1, -0.46], [0.36, -0.68]);
    drawGear(pen, first, gold, 1);
    drawGear(pen, third, copper, 0);
    drawGear(pen, second, steel, 2);
    drawGear(pen, fourth, gold, 2);
    if (shop.more) {
      drawGear(pen, follow(first, 0.05, 1.15), copper, 2);
      drawGear(pen, follow(third, 0.05, 1.7), steel, 2);
    }
  });
  rivets(shop, [[-0.46, -0.5], [-0.42, -0.24], [0.42, -0.5], [0.34, -0.24]]);
  for (const x of [-0.22, 0.2]) roller(shop, x, -0.095, 0.095);
};

const monkey: Toy = (shop) => {
  const { pen, look, tin, paint, trim, copper } = shop;
  const fur = lerpColor(near(look, 24, 0.36), look.ink, 0.08);
  const face = light(look, near(look, 32, 0.74), 0.4);
  windKey(shop, 0.33, -0.36, 1.35);
  for (const s of [-1, 1]) {
    pen.limb(fur, [[s * 0.16, -0.18], [s * 0.36, -0.22], [s * 0.38, -0.05]], [0.09, 0.085, 0.06]);
    pen.ball(face, s * 0.42, -0.045, 0.1, 0.045);
  }
  const coat = (c: Ctx) => traceSmooth(c, [[0, -0.63], [0.24, -0.56], [0.32, -0.3], [0.26, -0.08], [0, -0.04], [-0.26, -0.08], [-0.32, -0.3], [-0.24, -0.56]]);
  pen.form(tin, coat);
  printed(pen, coat, paint, 1, [-0.4, -0.7, 0.4, 0]);
  opened(shop, (c) => c.roundRect(-0.2, -0.5, 0.4, 0.39, 0.09), () => {
    // The spring sleeps under a blanket
    const iron = light(look, copper, 0.15);
    pen.box(trim, -0.2, -0.17, 0.4, 0.08, 0.02, 0.01);
    coil(pen, iron, [-0.02, -0.17], [-0.02, -0.33], 0.075, 5, 0.026);
    pen.ball(iron, -0.02, -0.36, 0.074, 0.062, 0, 0.014);
    for (const s of [-1, 1]) pen.arc(look.ink, 0.012, -0.02 + s * 0.03, -0.365, 0.017, 0.2, 2.9);
    pen.arc(look.ink, 0.01, -0.02, -0.347, 0.014, 0.4, 2.7);
    pen.form(near(look, 355, 0.56), (c) => {
      c.moveTo(-0.09, -0.39);
      c.quadraticCurveTo(-0.02, -0.5, 0.09, -0.46);
      c.quadraticCurveTo(0.04, -0.42, 0.05, -0.39);
      c.quadraticCurveTo(-0.02, -0.42, -0.09, -0.39);
    }, 0.012);
    pen.ball(look.pale, 0.1, -0.455, 0.018, undefined, 0, 0.008);
    [[0.1, -0.35, 0.011], [0.14, -0.39, 0.015], [0.165, -0.445, 0.02]].forEach(([x, y, r]) => pen.arc(look.pale, 0.008, x, y, r, 0, TAU));
    pen.form(paint, (c) => {
      c.moveTo(-0.13, -0.15);
      c.lineTo(-0.11, -0.25);
      c.quadraticCurveTo(-0.02, -0.21, 0.08, -0.25);
      c.lineTo(0.11, -0.15);
      c.closePath();
    }, 0.012);
  });
  rivets(shop, [[-0.25, -0.5], [0.25, -0.5], [-0.27, -0.12], [0.27, -0.12]]);
  // Two brass plates
  for (const s of [-1, 1]) {
    pen.limb(tin, [[s * 0.23, -0.54], [s * 0.42, -0.46], [s * 0.36, -0.66]], [0.07, 0.062, 0.05]);
    pen.ball(shop.gold, s * 0.37, -0.72, 0.045, 0.17, s * 0.22);
    pen.line(light(look, shop.gold, 0.6), 0.012, [s * 0.37 - 0.02, -0.82], [s * 0.36 - 0.01, -0.66]);
    pen.ball(face, s * 0.415, -0.7, 0.04);
  }
  for (const s of [-1, 1]) {
    pen.ball(fur, s * 0.23, -0.84, 0.085);
    pen.disc(face, s * 0.24, -0.84, 0.05);
  }
  pen.ball(fur, 0, -0.84, 0.22, 0.21);
  pen.blob(face, [[0, -0.9], [0.09, -0.95], [0.16, -0.86], [0.13, -0.77], [0.15, -0.7], [0, -0.64], [-0.15, -0.7], [-0.13, -0.77], [-0.16, -0.86], [-0.09, -0.95]], 0.008);
  for (const s of [-1, 1]) eye(shop, s * 0.075, -0.85, 0.028);
  pen.arc(look.ink, 0.016, 0, -0.77, 0.07, 0.25, Math.PI - 0.25);
  // Page's cap
  pen.box(tin, -0.12, -1.14, 0.24, 0.13, 0.03);
  pen.flat(trim, -0.12, -1.05, 0.24, 0.035);
  pen.ball(trim, 0, -1.15, 0.024);
};

const frog: Toy = (shop) => {
  const { pen, look, gold, steel, copper, trim } = shop;
  const skin = near(look, 130, 0.48);
  windKey(shop, 0, -0.78, 0);
  for (const s of [-1, 1]) {
    pen.blob(skin, [[s * 0.26, -0.4], [s * 0.54, -0.42], [s * 0.6, -0.16], [s * 0.42, -0.02], [s * 0.24, -0.1]]);
    pen.blob(skin, [[s * 0.3, -0.06], [s * 0.62, -0.08], [s * 0.7, 0], [s * 0.3, 0.01]]);
  }
  const body = (c: Ctx) => traceSmooth(c, [[0, -0.86], [0.3, -0.8], [0.47, -0.56], [0.44, -0.24], [0.26, -0.05], [-0.26, -0.05], [-0.44, -0.24], [-0.47, -0.56], [-0.3, -0.8]]);
  pen.form(skin, body);
  printed(pen, body, light(look, skin, 0.35), 0, [-0.5, -0.9, 0.5, 0]);
  for (const s of [-1, 1]) {
    pen.ball(skin, s * 0.24, -0.86, 0.12);
    pen.ball(near(look, 48, 0.82), s * 0.24, -0.87, 0.07, undefined, 0, 0.012);
    pen.disc(look.ink, s * 0.24, -0.87, 0.045, 0.022);
  }
  pen.curve(look.ink, 0.02, [[-0.32, -0.67], [-0.16, -0.615], [0, -0.6], [0.16, -0.615], [0.32, -0.67]]);
  gleam(pen, [[-0.4, -0.6], [-0.42, -0.5], [-0.42, -0.4]]);
  opened(shop, (c) => c.ellipse(0, -0.32, 0.35, 0.26, 0, 0, TAU), () => {
    // A very small frog on a bicycle that stands still
    const crank = starting(shop, -0.02, -0.2, 0.06);
    const driven = follow(crank, 0.095, -0.2);
    drawGear(pen, follow(driven, 0.06, -0.95), copper, 2);
    if (shop.more) drawGear(pen, follow(crank, 0.09, 2.85), copper, 1);
    drawGear(pen, driven, gold, 1);
    drawGear(pen, crank, steel, 2);
    const frame = light(look, trim, 0.35);
    for (const [p0, p1] of [[[-0.02, -0.2], [-0.1, -0.33]], [[-0.02, -0.2], [0.13, -0.33]], [[-0.1, -0.33], [0.13, -0.33]], [[0.13, -0.33], [0.13, -0.4]]] as [Dot, Dot][]) pen.cord(frame, 0.024, (c) => {
      c.moveTo(...p0);
      c.lineTo(...p1);
    }, 0.012);
    pen.limb(frame, [[0.08, -0.41], [0.17, -0.4]], [0.012, 0.012], 0.01);
    pen.at(-0.09, -0.34, 1.12, (p) => {
      const green = light(look, near(look, 110, 0.72), 0.35);
      p.limb(deep(look, green, 0.3), [[0, 0], [0.1, 0.0], [0.03, 0.09]], [0.024, 0.02, 0.013], 0.01);
      p.limb(green, [[0.0, 0], [0.045, -0.08]], [0.044, 0.036], 0.012);
      p.limb(green, [[0, 0.004], [0.105, 0.045], [0.08, 0.14]], [0.027, 0.021, 0.014], 0.01);
      p.limb(green, [[0.05, -0.065], [0.1, -0.02], [0.155, -0.035]], [0.018, 0.015, 0.014], 0.01);
      p.ball(green, 0.075, -0.13, 0.062, 0.046, 0, 0.012);
      for (const ex of [0.05, 0.1]) {
        p.ball(green, ex, -0.17, 0.021, undefined, 0, 0.01);
        p.disc(look.ink, ex + 0.004, -0.172, 0.01);
      }
      p.curve(look.ink, 0.009, [[0.06, -0.115], [0.09, -0.107], [0.118, -0.12]]);
    });
  });
  for (const s of [-1, 1]) {
    pen.limb(skin, [[s * 0.36, -0.42], [s * 0.42, -0.22], [s * 0.38, -0.04]], [0.07, 0.05, 0.045]);
    pen.ball(skin, s * 0.38, -0.02, 0.085, 0.035);
  }
};

const bear: Toy = (shop) => {
  const { pen, look, tin, paint, trim, gold, steel, copper } = shop;
  const fur = near(look, 28, 0.44);
  const snout = light(look, fur, 0.6);
  windKey(shop, -0.36, -0.42, -1.3);
  for (const s of [-1, 1]) {
    pen.limb(fur, [[s * 0.16, -0.2], [s * 0.18, -0.06]], [0.11, 0.1]);
    pen.ball(fur, s * 0.2, -0.045, 0.14, 0.06);
  }
  const body = (c: Ctx) => traceSmooth(c, [[0, -0.7], [0.26, -0.62], [0.36, -0.36], [0.28, -0.13], [0, -0.09], [-0.28, -0.13], [-0.36, -0.36], [-0.26, -0.62]]);
  pen.form(tin, body);
  printed(pen, body, paint, 3, [-0.4, -0.75, 0.4, 0]);
  opened(shop, (c) => c.roundRect(-0.23, -0.56, 0.46, 0.39, 0.06), () => {
    const main = starting(shop, -0.07, -0.34, 0.13);
    const small = follow(main, 0.055, -0.62);
    const low1 = follow(main, 0.07, 0.72);
    drawGear(pen, main, gold, 1);
    drawGear(pen, small, copper, 2);
    drawGear(pen, low1, steel, 0);
    if (shop.more) {
      drawGear(pen, follow(small, 0.05, -0.1), gold, 2);
      drawGear(pen, follow(main, 0.05, 2.2), copper, 2);
    }
  });
  // The door that was in front, open to the left
  pen.poly(light(look, tin, 0.2), [[-0.25, -0.56], [-0.46, -0.62], [-0.46, -0.13], [-0.25, -0.17]]);
  pen.line(deep(look, tin, 0.4), 0.012, [-0.42, -0.56], [-0.42, -0.19]);
  // Arms with sticks, and the little drum
  pen.limb(tin, [[0.27, -0.58], [0.46, -0.44], [0.5, -0.62]], [0.085, 0.075, 0.065]);
  pen.cord(gold, 0.022, (c) => {
    c.moveTo(0.5, -0.66);
    c.lineTo(0.34, -0.9);
  });
  pen.ball(look.pale, 0.34, -0.92, 0.04);
  pen.ball(fur, 0.5, -0.66, 0.062);
  for (const s of [-1, 1]) {
    pen.ball(fur, s * 0.19, -1.05, 0.085);
    pen.disc(snout, s * 0.19, -1.045, 0.045);
  }
  pen.ball(fur, 0, -0.89, 0.24, 0.21);
  pen.ball(snout, 0, -0.82, 0.11, 0.085, 0, 0.012);
  pen.disc(look.ink, 0, -0.86, 0.04, 0.028);
  pen.curve(look.ink, 0.014, [[-0.05, -0.8], [0, -0.785], [0.05, -0.8]]);
  for (const s of [-1, 1]) eye(shop, s * 0.1, -0.93, 0.026);
  gleam(pen, [[-0.18, -0.95], [-0.13, -1.03], [-0.05, -1.065]]);
  pen.blob(trim, [[0, -0.69], [0.13, -0.75], [0.14, -0.62], [0, -0.67], [-0.14, -0.62], [-0.13, -0.75]]);
  // A mouse on a ladder with the oil
  const wood = near(look, 34, 0.62);
  for (const x of [0.33, 0.45]) pen.cord(wood, 0.02, (c) => {
    c.moveTo(x + 0.1, 0.02);
    c.lineTo(x - 0.06, -0.42);
  });
  for (let i = 0; i < 6; i++) pen.line(wood, 0.018, [0.42 - i * 0.026, -0.02 - i * 0.075], [0.53 - i * 0.026, -0.02 - i * 0.075]);
  shop.mouse(0.42, -0.15, 0.32, 0, POSES.oil, true);
};

const rabbit: Toy = (shop) => {
  const { pen, look, tin, paint, trim, gold, steel, copper } = shop;
  const white = lerpColor(look.pale, tin, 0.1);
  const pink = near(look, 355, 0.68);
  windKey(shop, -0.36, -0.36, -1.4);
  for (const [s, bend] of [[-1, 0.06], [1, -0.02]]) {
    pen.limb(white, [[s * 0.07, -0.95], [s * 0.12, -1.14], [s * (0.15 + bend), -1.32]], [0.055, 0.07, 0.035]);
    pen.limb(pink, [[s * 0.08, -1.0], [s * 0.12, -1.14], [s * (0.145 + bend), -1.27]], [0.02, 0.034, 0.014], 0);
  }
  for (const s of [-1, 1]) pen.ball(white, s * 0.17, -0.045, 0.17, 0.07);
  const body = (c: Ctx) => traceSmooth(c, [[0, -0.66], [0.22, -0.6], [0.33, -0.34], [0.28, -0.1], [0, -0.05], [-0.28, -0.1], [-0.33, -0.34], [-0.22, -0.6]]);
  pen.form(tin, body);
  printed(pen, body, paint, 4, [-0.4, -0.7, 0.4, 0]);
  opened(shop, (c) => c.ellipse(0, -0.32, 0.235, 0.215, 0, 0, TAU), () => {
    const a = starting(shop, -0.1, -0.26, 0.085);
    const b = follow(a, 0.115, -0.62);
    drawGear(pen, a, copper, 0);
    drawGear(pen, b, gold, 1);
    if (shop.more) drawGear(pen, follow(b, 0.05, 1.7), steel, 2);
    spiral(pen, steel, -0.1, -0.45, 0.05, 2.4, 1, 0.011);
  });
  pen.limb(tin, [[-0.21, -0.55], [-0.42, -0.62], [-0.27, -0.76]], [0.065, 0.058, 0.05]);
  pen.ball(white, -0.24, -0.79, 0.055);
  // Head: it cannot believe it
  pen.at(0.02, -0.82, 1, (p) => {
    p.ball(white, 0, 0, 0.21, 0.18);
    for (const s of [-1, 1]) {
      p.disc(withAlpha(pink, 0.7), s * 0.13, 0.055, 0.042, 0.03);
      p.disc(look.ink, 0.02 + s * 0.075, -0.02, 0.026, 0.038);
      p.disc(look.pale, 0.012 + s * 0.075, -0.037, 0.01);
      p.arc(look.ink, 0.013, 0.02 + s * 0.08, -0.08, 0.04, 1.2 * Math.PI, 1.8 * Math.PI);
    }
    p.ball(pink, 0.02, 0.04, 0.024, 0.018, 0, 0.008);
    p.disc(look.ink, 0.02, 0.105, 0.032, 0.04);
  }, 0.14);
  for (const [x, y, a] of [[-0.3, -1.02, -2.4], [0.33, -1.0, -0.7], [0.36, -0.88, -0.2]]) pen.line(trim, 0.02, polar(0.02, a, x, y), polar(0.1, a, x, y));
  // The mirror shows the wheels again
  pen.limb(tin, [[0.22, -0.55], [0.46, -0.44], [0.47, -0.26]], [0.065, 0.058, 0.05]);
  pen.at(0.47, -0.22, 1, (p) => {
    p.box(gold, -0.022, 0, 0.044, 0.16, 0.02);
    const glass = light(look, near(look, 205, 0.66), 0.35);
    p.ball(gold, 0, -0.15, 0.17, 0.19);
    p.ball(glass, 0, -0.15, 0.135, 0.155, 0, 0.01);
    p.clip((c) => c.ellipse(0, -0.15, 0.135, 0.155, 0, 0, TAU), () => {
      const m = starting(shop, 0.03, -0.13, 0.075);
      drawGear(p, m, gold, 1);
      drawGear(p, follow(m, 0.06, 3.7), copper, 0);
      p.line(withAlpha(look.pale, 0.7), 0.03, [-0.12, -0.12], [0, -0.3]);
    });
    p.ball(white, 0, 0.015, 0.05);
  }, 0.12);
};

const elephant: Toy = (shop) => {
  const { pen, look, tin, paint, trim, gold, steel, copper } = shop;
  const skin = lerpColor(near(look, 215, 0.5), look.single ? look.pale : lerpColor(look.ink, look.pale, 0.55), 0.35);
  windKey(shop, -0.12, -0.8, -0.1);
  pen.limb(skin, [[-0.52, -0.56], [-0.64, -0.42], [-0.62, -0.28]], [0.03, 0.022, 0.014]);
  for (const x of [-0.32, 0.12]) pen.limb(deep(look, skin, 0.2), [[x, -0.3], [x, -0.05]], [0.09, 0.09]);
  const body = (c: Ctx) => traceSmooth(c, [[-0.54, -0.5], [-0.42, -0.74], [-0.1, -0.82], [0.2, -0.76], [0.34, -0.5], [0.26, -0.22], [-0.1, -0.16], [-0.44, -0.2]]);
  pen.limb(skin, [[0.4, -0.66], [0.62, -0.58], [0.72, -0.74], [0.66, -0.94]], [0.12, 0.08, 0.06, 0.042]);
  pen.form(skin, body);
  pen.clip(body, () => {
    pen.poly(tin, [[-0.36, -0.9], [0.14, -0.9], [0.18, -0.12], [-0.4, -0.12]]);
    printed(pen, (c) => c.rect(-0.39, -0.9, 0.56, 0.8), paint, 3, [-0.4, -0.9, 0.2, -0.1]);
    pen.line(trim, 0.035, [-0.4, -0.225], [0.2, -0.225]);
  });
  for (const x of [-0.42, 0.24]) {
    pen.limb(skin, [[x, -0.3], [x + 0.01, -0.06]], [0.11, 0.1]);
    for (const k of [-0.05, 0.01, 0.07]) pen.arc(light(look, skin, 0.5), 0.014, x + k, -0.012, 0.02, Math.PI, TAU);
  }
  opened(shop, (c) => c.roundRect(-0.36, -0.68, 0.5, 0.4, 0.1), () => {
    // An eccentric wheel lifts the rod to the trunk
    const drive = starting(shop, -0.22, -0.47, 0.1);
    const big = follow(drive, 0.13, 0.12);
    if (shop.more) {
      drawGear(pen, follow(drive, 0.06, -1.3), steel, 2);
      drawGear(pen, follow(drive, 0.055, 1.9), gold, 2);
    }
    drawGear(pen, drive, copper, 0);
    drawGear(pen, big, gold, 1);
    rod(pen, steel, polar(0.08, -0.9, big.x, big.y), [0.2, -0.62], 0.036);
  });
  pen.ball(skin, 0.36, -0.72, 0.22, 0.2);
  pen.blob(deep(look, skin, 0.12), [[0.2, -0.88], [0.34, -0.78], [0.3, -0.54], [0.14, -0.46], [0.02, -0.62], [0.06, -0.82]]);
  pen.blob(lerpColor(skin, near(look, 355, 0.66), 0.4), [[0.18, -0.81], [0.27, -0.74], [0.24, -0.58], [0.14, -0.53], [0.08, -0.64], [0.1, -0.77]], 0);
  pen.limb(look.pale, [[0.52, -0.58], [0.62, -0.5], [0.72, -0.52]], [0.028, 0.022, 0.008]);
  eye(shop, 0.45, -0.76, 0.028);
  // A ball on the trunk
  pen.ball(trim, 0.66, -1.06, 0.105);
  pen.arc(look.pale, 0.02, 0.66, -1.06, 0.06, 3.3, 4.6);
  gleam(pen, [[0.3, -0.87], [0.38, -0.9], [0.46, -0.87]]);
};

const owl: Toy = (shop) => {
  const { pen, look, tin, paint, trim, gold, steel, copper } = shop;
  windKey(shop, 0.4, -0.4, 1.35);
  for (const s of [-1, 1]) for (const k of [-0.05, 0, 0.05]) pen.limb(gold, [[s * 0.14, -0.08], [s * 0.14 + k, -0.01]], [0.028, 0.018]);
  const body = (c: Ctx) => {
    c.moveTo(-0.3, -1.1);
    c.quadraticCurveTo(0, -0.98, 0.3, -1.1);
    c.bezierCurveTo(0.36, -0.8, 0.46, -0.6, 0.4, -0.3);
    c.quadraticCurveTo(0.3, -0.04, 0, -0.04);
    c.quadraticCurveTo(-0.3, -0.04, -0.4, -0.3);
    c.bezierCurveTo(-0.46, -0.6, -0.36, -0.8, -0.3, -1.1);
  };
  pen.form(tin, body);
  printed(pen, body, light(look, tin, 0.4), 2, [-0.5, -0.7, 0.5, 0]);
  opened(shop, (c) => {
    c.moveTo(-0.24, -0.16);
    c.lineTo(-0.24, -0.4);
    c.arc(0, -0.4, 0.24, Math.PI, TAU);
    c.lineTo(0.24, -0.16);
    c.closePath();
  }, () => {
    // A pendulum below the wheels
    pen.cord(steel, 0.016, (c) => {
      c.moveTo(0, -0.52);
      c.lineTo(0.09, -0.22);
    });
    pen.ball(gold, 0.093, -0.22, 0.06);
    pen.arc(light(look, gold, 0.6), 0.01, 0.093, -0.22, 0.035, 3.4, 4.8);
    const top = starting(shop, 0, -0.5, 0.075);
    const left = follow(top, 0.085, 2.6);
    const right = follow(top, 0.075, 0.5);
    drawGear(pen, left, copper, 0);
    drawGear(pen, right, gold, 0);
    drawGear(pen, top, steel, 1);
    if (shop.more) drawGear(pen, follow(left, 0.06, 1.5), gold, 2);
  });
  for (const s of [-1, 1]) {
    const wing = (c: Ctx) => traceSmooth(c, [[s * 0.38, -0.76], [s * 0.5, -0.5], [s * 0.42, -0.16], [s * 0.29, -0.26], [s * 0.3, -0.58]]);
    pen.form(paint, wing);
    pen.clip(wing, () => {
      for (let i = 0; i < 4; i++) pen.arc(deep(look, paint, 0.35), 0.014, s * 0.42, -0.64 + i * 0.12, 0.1, 0.3, Math.PI - 0.3);
    });
    // Eyes like dials, without any numbers
    pen.ball(trim, s * 0.165, -0.86, 0.155);
    pen.ball(light(look, gold, 0.5), s * 0.165, -0.86, 0.108, undefined, 0, 0.012);
    for (let i = 0; i < 8; i++) pen.line(look.ink, 0.012, polar(0.082, i * 0.785, s * 0.165, -0.86), polar(0.098, i * 0.785, s * 0.165, -0.86));
    pen.disc(look.ink, s * 0.165, -0.86, 0.048);
    pen.disc(look.pale, s * 0.165 - 0.016, -0.877, 0.015);
  }
  pen.poly(gold, [[-0.045, -0.82], [0.045, -0.82], [0, -0.71]]);
};

const penguin: Toy = (shop) => {
  const { pen, look, tin, trim, gold, steel, copper } = shop;
  const coat = lerpColor(look.night ? lerpColor(look.ink, look.pale, 0.24) : look.ink, tin, 0.24);
  windKey(shop, -0.3, -0.5, -1.2);
  const orange = near(look, 32, 0.6);
  for (const s of [-1, 1]) pen.blob(orange, [[s * 0.04, -0.06], [s * 0.2, -0.07], [s * 0.28, -0.01], [s * 0.04, 0]]);
  // Flippers go up and down with the cams
  pen.limb(coat, [[-0.24, -0.62], [-0.44, -0.72], [-0.56, -0.88]], [0.06, 0.066, 0.03]);
  pen.limb(coat, [[0.24, -0.62], [0.42, -0.48], [0.5, -0.3]], [0.06, 0.066, 0.03]);
  const body = (c: Ctx) => traceSmooth(c, [[0, -1.08], [0.2, -1], [0.26, -0.78], [0.34, -0.44], [0.27, -0.12], [0, -0.04], [-0.27, -0.12], [-0.34, -0.44], [-0.26, -0.78], [-0.2, -1]]);
  pen.form(coat, body);
  pen.blob(look.pale, [[0, -0.98], [0.11, -1], [0.17, -0.88], [0.1, -0.76], [0, -0.74], [-0.1, -0.76], [-0.17, -0.88], [-0.11, -1]], 0.01);
  opened(shop, (c) => traceSmooth(c, [[0, -0.68], [0.17, -0.62], [0.24, -0.38], [0.17, -0.14], [0, -0.1], [-0.17, -0.14], [-0.24, -0.38], [-0.17, -0.62]]), () => {
    pen.box(steel, -0.018, -0.72, 0.036, 0.64, 0, 0.012);
    for (const [y, x, c] of [[-0.56, 0.035, copper], [-0.45, -0.04, gold]] as const) pen.ball(c, x, y, 0.12, 0.034, 0, 0.012);
    rod(pen, steel, [-0.12, -0.54], [-0.26, -0.66], 0.028);
    rod(pen, steel, [0.12, -0.44], [0.27, -0.58], 0.028);
    const crown = starting(shop, 0, -0.27, 0.105);
    drawGear(pen, crown, gold, 1);
    drawGear(pen, follow(crown, 0.055, 0.7), copper, 2);
    drawGear(pen, follow(crown, 0.055, 2.5), copper, 2);
    if (shop.more) drawGear(pen, follow(crown, 0.045, -0.55), steel, 2);
  });
  for (const s of [-1, 1]) eye(shop, s * 0.072, -0.9, 0.024);
  pen.blob(orange, [[-0.05, -0.84], [0, -0.87], [0.05, -0.84], [0, -0.77]], 0.012);
  // Hat and scarf
  pen.limb(trim, [[-0.2, -0.735], [0, -0.7], [0.2, -0.735]], [0.045, 0.05, 0.045]);
  pen.limb(trim, [[0.15, -0.73], [0.21, -0.6], [0.19, -0.48]], [0.045, 0.042, 0.04]);
  pen.form(tin, (c) => {
    c.moveTo(-0.2, -1.0);
    c.bezierCurveTo(-0.2, -1.24, 0.2, -1.24, 0.2, -1.0);
    c.quadraticCurveTo(0, -1.06, -0.2, -1.0);
  });
  pen.ball(trim, 0, -1.19, 0.05);
};

const snail: Toy = (shop) => {
  const { pen, look, tin, paint, trim, gold, steel, copper } = shop;
  const flesh = light(look, near(look, 40, 0.7), 0.25);
  for (const x of [-0.42, -0.06, 0.3]) roller(shop, x, -0.075, 0.075);
  for (const [x, y] of [[0.5, -0.86], [0.66, -0.82]]) {
    pen.cord(flesh, 0.03, (c) => {
      c.moveTo(0.52, -0.6);
      c.lineTo(x, y);
    });
    pen.ball(trim, x, y, 0.044);
    pen.disc(look.ink, x + 0.012, y, 0.02);
  }
  pen.blob(flesh, [[-0.66, -0.13], [-0.4, -0.26], [0.2, -0.28], [0.34, -0.44], [0.44, -0.64], [0.6, -0.66], [0.68, -0.52], [0.6, -0.34], [0.5, -0.16], [0.3, -0.09], [-0.5, -0.09]]);
  pen.curve(look.ink, 0.016, [[0.55, -0.47], [0.6, -0.46], [0.645, -0.49]]);
  pen.disc(withAlpha(near(look, 5, 0.55), 0.5), 0.53, -0.52, 0.034, 0.024);
  windKey(shop, -0.14, -0.97, 0.05);
  const [x, y, r] = [-0.14, -0.55, 0.42];
  const shell = (c: Ctx) => c.arc(x, y, r, 0, TAU);
  pen.form(tin, shell);
  pen.clip(shell, () => {
    for (let i = 0; i < 14; i++) pen.form(i % 2 ? paint : tin, (c) => {
      c.moveTo(x, y);
      c.arc(x, y, r, (i / 14) * TAU, ((i + 1) / 14) * TAU);
      c.closePath();
    }, 0);
  });
  opened(shop, (c) => c.arc(x, y, 0.315, 0, TAU), () => {
    // The great spring that drives it, and the wheel that lets it out slowly
    spiral(pen, steel, x - 0.04, y - 0.04, 0.23, 4.3, 0.6, 0.024);
    const rim = starting(shop, x + 0.15, y + 0.14, 0.085);
    drawGear(pen, starting(shop, x - 0.04, y - 0.04, 0.06), copper, 2);
    drawGear(pen, rim, gold, 1);
    drawGear(pen, follow(rim, 0.055, 2.75), copper, 2);
    if (shop.more) drawGear(pen, follow(rim, 0.05, -0.9), copper, 2);
  });
  rivets(shop, Array.from({ length: 8 }, (_, i) => polar(0.37, i * 0.785 + 0.4, x, y)));
  pen.arc(withAlpha(look.pale, 0.6), 0.028, x, y, 0.37, 3.5, 4.4);
};

const hen: Toy = (shop) => {
  const { pen, look, tin, paint, gold, steel, copper } = shop;
  const red = near(look, 5, 0.5);
  windKey(shop, 0.12, -0.7, 0.3);
  for (const x of [-0.1, 0.1]) {
    pen.cord(gold, 0.03, (c) => {
      c.moveTo(x, -0.16);
      c.lineTo(x, -0.03);
    });
    pen.limb(gold, [[x - 0.09, -0.015], [x + 0.07, -0.015]], [0.02, 0.02]);
  }
  // Tail feathers
  for (const [i, turn] of [0.5, 0.1, -0.3].entries()) pen.at(0.42, -0.52, 1, (p) => p.blob([paint, red, tin][i], [[0, 0.06], [0.16, -0.1], [0.24, -0.34], [0.1, -0.36], [-0.04, -0.14]]), turn);
  for (const [x, y] of [[-0.42, -1.06], [-0.34, -1.11], [-0.26, -1.06]]) pen.ball(red, x, y, 0.055);
  pen.poly(gold, [[-0.51, -0.93], [-0.66, -0.87], [-0.5, -0.83]]);
  const body = (c: Ctx) => traceSmooth(c, [[-0.34, -1.05], [-0.2, -0.96], [-0.12, -0.72], [0.1, -0.64], [0.42, -0.7], [0.5, -0.46], [0.36, -0.2], [0, -0.11], [-0.34, -0.2], [-0.48, -0.5], [-0.5, -0.86], [-0.44, -1.02]]);
  pen.form(tin, body);
  printed(pen, body, paint, 0, [-0.55, -1.1, 0.55, -0.1]);
  pen.blob(red, [[-0.5, -0.8], [-0.43, -0.76], [-0.45, -0.66], [-0.53, -0.68]]);
  eye(shop, -0.4, -0.91, 0.03);
  opened(shop, (c) => traceSmooth(c, [[-0.36, -0.52], [-0.16, -0.62], [0.2, -0.58], [0.4, -0.52], [0.36, -0.32], [0.08, -0.2], [-0.2, -0.22], [-0.36, -0.34]]), () => {
    // Eggs roll down two rails to the hatch
    const rail = (a: Dot, b: Dot) => pen.cord(steel, 0.022, (c) => {
      c.moveTo(...a);
      c.lineTo(...b);
    }, 0.012);
    const shell = light(look, near(look, 40, 0.8), 0.6);
    const lift = starting(shop, 0.24, -0.4, 0.1);
    drawGear(pen, lift, gold, 1);
    drawGear(pen, follow(lift, 0.06, 1.9), copper, 2);
    if (shop.more) drawGear(pen, follow(lift, 0.055, -0.6), copper, 2);
    rail([-0.36, -0.36], [0.12, -0.44]);
    rail([-0.4, -0.38], [0.02, -0.24]);
    for (const [ex, ey, t] of [[0.07, -0.485, 1.4], [-0.1, -0.455, 1.4], [-0.24, -0.43, 1.6], [-0.14, -0.35, 1.9], [-0.01, -0.305, 1.9]]) pen.ball(shell, ex, ey, 0.046, 0.058, t, 0.012);
  });
  pen.blob(deep(look, tin, 0.16), [[-0.04, -0.7], [0.22, -0.72], [0.4, -0.8], [0.34, -0.62], [0.12, -0.58]]);
  // The last one is already out
  pen.ball(light(look, near(look, 40, 0.8), 0.6), 0.36, -0.052, 0.045, 0.054, 0.3);
};

const TOYS: readonly Toy[] = [duck, monkey, elephant, bear, snail, rabbit, frog, owl, hen, penguin];
/** What a mouse does beside each toy: place, pose, turned */
const HELPERS: readonly (readonly [number, number, keyof typeof POSES, boolean])[] = [
  [-0.62, 0.05, 'driver', false],
  [0.62, 0.05, 'plan', true],
  [-0.68, 0.06, 'pull', false],
  [-0.56, 0.06, 'carry', false],
  [0.62, 0.05, 'oil', true],
  [-0.56, 0.05, 'wave', false],
  [0.72, 0.06, 'carry', true],
  [0.62, 0.05, 'driver', true],
  [0.68, 0.06, 'wave', true],
  [0.56, 0.06, 'plan', true],
];

/** Small things that lie on the bench */
function litter(pen: Pen, shop: Pick<Shop, 'gold' | 'steel' | 'copper' | 'trim' | 'wheel'>, kind: number, turn: number) {
  const { look } = pen;
  const { gold, steel, copper, trim } = shop;
  if (kind === 0) pen.at(0, 0, 1, (p) => {
    // Screwdriver
    p.box(steel, 0.05, -0.014, 0.24, 0.028, 0.006);
    p.box(trim, -0.13, -0.035, 0.19, 0.07, 0.03);
    p.line(light(look, trim, 0.5), 0.012, [-0.1, -0.012], [0.02, -0.012]);
  }, turn * 0.5 - 0.25);
  else if (kind === 1) for (const [x, y, t] of [[-0.08, 0, 0.4], [0.06, 0.03, 2.2], [0.02, -0.05, 4]]) pen.at(x, y, 1, (p) => {
    // Screws
    p.poly(steel, [[0, -0.012], [0.09, -0.005], [0.09, 0.005], [0, 0.012]], 0.01);
    p.box(light(look, steel, 0.4), -0.022, -0.026, 0.024, 0.052, 0.008, 0.01);
    for (const k of [0.02, 0.04, 0.06]) p.line(look.ink, 0.006, [k, -0.012], [k + 0.008, 0.012]);
  }, t + turn);
  else if (kind === 2) pen.at(0, 0.02, 1, (p) => {
    p.ctx.scale(1, 0.55);
    drawGear(p, { x: 0, y: 0, phase: turn, ...shop.wheel(0.11) }, gold, 1);
  });
  else if (kind === 3) {
    // A jar of small wheels
    pen.box(withAlpha(light(look, near(look, 200, 0.7), 0.5), 0.7), -0.075, -0.2, 0.15, 0.21, 0.03, 0.012);
    for (const [x, y, c] of [[-0.03, -0.03, gold], [0.03, -0.035, copper], [0, -0.085, steel], [-0.04, -0.1, copper], [0.04, -0.1, gold]] as const) pen.ball(c, x, y, 0.028, undefined, 0, 0.008);
    pen.box(trim, -0.085, -0.235, 0.17, 0.045, 0.012);
  } else if (kind === 4) pen.at(0, 0, 0.9, (p) => {
    // A spanner
    p.limb(steel, [[-0.12, 0], [0.12, 0]], [0.02, 0.02]);
    for (const s of [-1, 1]) {
      p.ball(steel, s * 0.15, 0, 0.052);
      p.poly(shop.steel, [[s * 0.16, -0.018], [s * 0.22, -0.026], [s * 0.22, 0.026], [s * 0.16, 0.018]], 0);
      p.facet(deep(look, steel, 0.7), [s * 0.155, -0.018], [s * 0.215, -0.022], [s * 0.215, 0.022], [s * 0.155, 0.018]);
    }
  }, turn * 0.6);
  else {
    // A loose spring
    coil(pen, copper, [-0.12, 0.0], [0.12, -0.01], 0.045, 7, 0.016);
  }
}

// scheme-mode: semantic — bg for the wall, foregrounds for tin, paint and brass
export const windupToyInsides: PatternGenerator = {
  name: 'windup-toy-insides',
  displayName: 'Wind-up Toy Insides',
  description:
    'Printed tin toys with their backs open on a workbench: gears mesh in a duck, a spring sleeps in a monkey, a tiny frog pedals in a frog, a rabbit sees its own wheels in a mirror, and mice with oil and drivers keep it all running.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const toySize = getParam(options, paramDefs, 'toySize');
    const gearing = getParam(options, paramDefs, 'gearing');
    const workshop = getParam(options, paramDefs, 'workshop');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.44, 84);
    const own = forkRand(rand);
    const order = shuffledOrder(own, TOYS.length);
    const [slideX, slideY, hueRoll] = rolls(own, 3);
    const placeAt = forkPlaces(rand);
    const thingAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const across = 1.34 * toySize + 0.12;
    const down = 1.62;
    const offX = (slideX - 0.5) * across;
    const offY = 0.62 + (slideY - 0.5) * 0.3;

    const colors = single ? [look.brights[0], look.brights[1], look.brights[2]] : look.brights;
    const tins = colors.map((color, i) => (single ? [0.58, 0.4, 0.72].map((level) => toned(look, look.brights[0], level))[i % 3] : toned(look, color, 0.52)));
    const gold = single ? toned(look, look.brights[0], 0.82) : near(look, 44, 0.74);
    const steel = lerpColor(ink, pale, 0.68);
    const copper = single ? toned(look, look.brights[0], 0.66) : near(look, 18, 0.58);
    const wood = single ? toned(look, look.brights[0], night ? 0.3 : 0.66) : lerpColor(near(look, 32, night ? 0.32 : 0.6), bg, night ? 0.1 : 0.34);
    const size = 1.45 - gearing * 0.9;
    const wheel = (radius: number) => {
      const teeth = Math.max(8, Math.round((radius * 2) / (0.03 * size)));
      return { teeth, module: (radius * 2) / teeth };
    };

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const top = ground + 0.36 - down;
      const shift = offX + (wrapIndex(row, 2) ? across * 0.5 : 0);
      const hue = tins[wrapIndex(row + Math.floor(hueRoll * 7), tins.length)];
      const wall = night ? toned(look, lerpColor(bg, hue, 0.5), 0.2) : lerpColor(bg, hue, single ? 0.16 : 0.3);
      const reach = halfX + 0.1;
      pen.flat(wall, -reach, top, reach * 2, down);
      // Board with holes, and light from the lamps
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      for (let col = from; col <= to; col++) pen.facet(withAlpha(night ? pale : light(look, bg, 0.5), night ? 0.07 : 0.4), [shift + (col + 0.5) * across - 0.12, top + 0.24], [shift + (col + 0.5) * across + 0.12, top + 0.24], [shift + (col + 0.5) * across + 0.62, ground + 0.1], [shift + (col + 0.5) * across - 0.62, ground + 0.1]);
      if (unit > 60) {
        ctx.fillStyle = lerpColor(wall, ink, 0.22);
        ctx.beginPath();
        for (let y = top + 0.1; y < ground - 0.1; y += 0.13) for (let i = Math.floor((-halfX - shift) / 0.13); shift + i * 0.13 < halfX; i++) {
          ctx.moveTo(shift + i * 0.13 + 0.011, y);
          ctx.arc(shift + i * 0.13, y, 0.011, 0, TAU);
        }
        ctx.fill();
      }
      for (let col = from; col <= to; col++) {
        const x = shift + (col + 0.5) * across;
        const shade = tins[wrapIndex(col * 2 + row, tins.length)];
        // Lamp
        pen.line(ink, 0.014, [x, top], [x, top + 0.12]);
        pen.form(shade, (c) => {
          c.moveTo(x - 0.15, top + 0.24);
          c.quadraticCurveTo(x - 0.13, top + 0.1, x, top + 0.09);
          c.quadraticCurveTo(x + 0.13, top + 0.1, x + 0.15, top + 0.24);
          c.closePath();
        });
        pen.disc(light(look, near(look, 48, 0.85), 0.4), x, top + 0.25, 0.05, 0.026);
        // Tools on hooks, as quiet shapes
        const hang = lerpColor(wall, ink, night ? 0.5 : 0.3);
        const quiet = night ? lerpColor(wall, pale, 0.16) : hang;
        for (const [k, dx] of [-0.44, 0.44].entries()) if ((wrapIndex(col, 3) + k) / 4 < workshop) pen.at(x + dx, top + 0.24, 1, (p) => {
          if (wrapIndex(col + k, 3) === 0) {
            p.limb(quiet, [[0, 0], [0, 0.26]], [0.018, 0.018], 0);
            p.ball(quiet, 0, 0, 0.05, undefined, 0, 0);
            p.ball(quiet, 0, 0.28, 0.05, undefined, 0, 0);
          } else if (wrapIndex(col + k, 3) === 1) {
            p.flat(quiet, -0.014, 0, 0.028, 0.3);
            p.flat(quiet, -0.09, -0.02, 0.18, 0.07, 0.015);
          } else {
            for (const s of [-1, 1]) p.limb(quiet, [[s * 0.05, 0.3], [s * 0.03, 0.14], [s * -0.015, 0.0]], [0.018, 0.018, 0.014], 0);
          }
        });
      }
      // The bench
      pen.box(wood, -reach, ground - 0.1, reach * 2, 0.36, 0);
      for (let i = Math.floor((-halfX - shift) / 0.9) - 1; shift + i * 0.9 < halfX; i++) {
        const x = shift + i * 0.9;
        pen.line(deep(look, wood, 0.2), 0.01, [x, ground + 0.02 + wrapIndex(i, 3) * 0.06], [x + 0.62, ground + 0.02 + wrapIndex(i, 3) * 0.06]);
      }
      pen.box(deep(look, wood, 0.34), -reach, ground + 0.25, reach * 2, 0.12, 0);

      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        const cell = placeAt(row, col);
        const [paintRoll, turnRoll, helper] = rolls(cell, 3);
        const serial = wrapIndex(col + row * 4, TOYS.length);
        const which = order[serial];
        const hues = wrapIndex(col + row * 2 + Math.floor(hueRoll * 5), tins.length);
        const tin = tins[hues];
        const paint = distinct(tin, [light(look, tins[wrapIndex(hues + 1 + Math.floor(paintRoll * 3), tins.length)], 0.4), pale, light(look, tin, 0.6), ink], 90);
        const trim = distinct(tin, [tins[wrapIndex(hues + 2, tins.length)], tins[wrapIndex(hues + 1, tins.length)], pale, ink], 80);
        const mirror = turnRoll < 0.5;
        const mice = [lerpColor(ink, pale, 0.62), lerpColor(ink, pale, 0.86), single ? lerpColor(ink, pale, 0.45) : near(look, 26, 0.46)];
        pen.at(x, ground + 0.04, toySize, (spot) => {
          soft(spot, 0, 0, 0.6, 0.075);
          const shop: Shop = {
            pen: spot,
            look,
            tin,
            paint,
            trim,
            dark: lerpColor(ink, tin, single ? 0.02 : 0.12),
            gold,
            steel,
            copper,
            wheel,
            more: gearing > 0.42,
            mouse: (mx, my, scale, k, pose, turned = false) => spot.at(mx, my, scale, (p) => drawMouse(p, mice[wrapIndex(k + col, 3)], distinct(tin, [tins[wrapIndex(hues + 3 + k, tins.length)], pale, ink], 80), trim, pose, { steel, gold, copper, trim }), 0, turned, 0.045),
          };
          TOYS[which](shop);
          const [mx, my, pose, turned] = HELPERS[which];
          if (helper < workshop) shop.mouse(mx, my + 0.03, 0.34 / toySize, 1, POSES[pose], turned);
        }, 0, mirror);
        // Between the toys
        const loose = thingAt(row, col);
        for (let k = 0; k < 4; k++) {
          const [there, kindRoll, dx, turn] = rolls(loose, 4);
          if (there > workshop) continue;
          pen.at(x + across * (0.34 + k * 0.17) - 0.08 + dx * 0.05, ground + 0.13 + (k % 2) * 0.05, 1.05, (p) => litter(p, { gold, steel, copper, trim, wheel }, Math.floor(kindRoll * 6), turn * 2 - 1));
        }
      }
    }
    ctx.restore();
  },
};
