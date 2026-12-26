import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'curlSize', label: 'Curl Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'unrolling', label: 'Unrolling (asleep to awake)', min: 0, max: 1, step: 0.05, defaultValue: 0.45 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const nth = <T,>(list: readonly T[], index: number): T => list[wrapIndex(index, list.length)];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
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
  const all = [bg, ...fgColors];
  // A palette without any contrast gets black or white as its second tone
  const flat = all.every((color) => contrastRatio(color, bg) < 1.4);
  const byLight = (flat ? [...all, contrastingColor(bg, ['#ffffff', '#111111'])] : all).sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  return {
    bg,
    ink,
    pale,
    brights: single ? [0.62, 0.34, 0.8].map((by) => lerpColor(ink, pale, by)) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp(Math.log(lightness(color) / lightness(ink)) / span, 0, 1);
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
}

// ── Ferns ─────────

interface Green {
  stem: string;
  leaf: string;
  fur: string;
}

interface Fern {
  /** Length of the whole stem when it lies flat */
  long: number;
  /** Half width at the foot */
  wide: number;
  /** 0 is a tight curl, 1 is a leaf */
  open: number;
  /** Lean of the foot */
  lean?: number;
  /** How much the lower part bends towards the curl */
  bend?: number;
  /** Turns of a tight curl */
  turns?: number;
}

interface Knot {
  x: number;
  y: number;
  w: number;
  heading: number;
  /** Place along the stem, 0 to 1 */
  t: number;
}

/** The line of a stem from its foot at the origin. It curls to the right. */
function spineOf({ long, wide, open, lean = 0, bend = 0.5, turns = 2.7 }: Fern, steps: number): Knot[] {
  const foot = mix(0.26, 0.62, open);
  const total = turns * TAU * (1 - open) ** 1.15 + open * 1.5;
  const tight = 0.88;
  const share = -Math.log(1 - tight) / tight;
  const knots: Knot[] = [];
  let [x, y, heading] = [0, 0, -Math.PI / 2 + lean];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    knots.push({ x, y, w: wide * mix(1, 0.4, t ** 0.8), heading, t });
    const step = long / steps;
    const c = (t - foot) / (1 - foot);
    const turn = c < 0 ? (bend / foot) * (1 / steps) : (total / share / (1 - tight * c)) * (1 / steps / (1 - foot));
    heading += turn / 2;
    x += Math.cos(heading) * step;
    y += Math.sin(heading) * step;
    heading += turn / 2;
  }
  return knots;
}

/** Side leaf from the origin to (1, 0), with round lobes */
function pinna(pen: Pen, color: string, lobes: number) {
  pen.form(color, (c) => {
    c.moveTo(0, 0);
    for (let i = 0; i < lobes; i++) {
      const [a, b] = [i / lobes, (i + 1) / lobes];
      const h = 0.2 * (1 - a * 0.75);
      c.quadraticCurveTo(mix(a, b, 0.15), -h * 1.25, b, -h * (i === lobes - 1 ? 0 : 0.55));
    }
    for (let i = lobes - 1; i >= 0; i--) {
      const [a, b] = [i / lobes, (i + 1) / lobes];
      const h = 0.2 * (1 - a * 0.75);
      c.quadraticCurveTo(mix(a, b, 0.65), h * 1.35, a, i ? h * 0.6 : 0);
    }
    c.closePath();
  });
}

type Face = 'sleep' | 'yawn' | 'awake';

/** A whole fern with fur at the foot, folded leaves on the curl and open leaves below it. Returns its line. */
function drawFern(pen: Pen, fern: Fern, { stem, leaf, fur }: Green, face?: Face): Knot[] {
  const { look, pixel } = pen;
  const fine = pixel * fern.wide;
  const knots = spineOf(fern, fine > 7 ? 84 : 52);
  const { open, long, wide } = fern;
  const count = Math.round(mix(26, 22, open));
  const at = (t: number) => knots[Math.min(knots.length - 1, Math.round(t * (knots.length - 1)))];
  for (let i = 0; i < count; i++) {
    const t = 0.26 + (i / count) * 0.73;
    const { x, y, w, heading } = at(t);
    // The leaves open one after the other, from the foot upwards
    const wake = clamp((open * 1.45 - t + 0.12) / 0.32, 0, 1);
    for (const side of wake > 0.05 ? [1, -1] : [-1]) {
      const normal = heading + (side * Math.PI) / 2;
      if (wake < 0.35) {
        const r = w * mix(0.62, 0.9, wake);
        pen.ball(side < 0 ? leaf : deep(look, leaf, 0.16), ...polar(w * 1.12 + r * 0.25, normal, x, y), r);
        continue;
      }
      const size = long * 0.27 * wake * Math.sin(Math.PI * clamp((t - 0.2) / 0.84, 0.05, 1) ** 0.75) ** 0.8 + wide * 0.8;
      const turn = normal - side * mix(0.2, 0.5, t);
      pen.at(...polar(w * 0.6, normal, x, y), size, (p) => {
        if (wake > 0.72) pinna(p, side < 0 ? leaf : deep(look, leaf, 0.16), size * pixel > 34 ? 6 : 4);
        else {
          // Half awake: a small curl of its own
          p.limb(side < 0 ? leaf : deep(look, leaf, 0.16), [[0, 0], [0.4, side * 0.02], [0.72, -side * 0.12], [0.68, -side * 0.36], [0.5, -side * 0.28]], [0.13, 0.13, 0.11, 0.09, 0.05]);
        }
      }, turn, false, pen.rim / size);
    }
  }
  pen.limb(stem, knots.filter((_, i) => i % 2 === 0).map(({ x, y }): Dot => [x, y]), knots.filter((_, i) => i % 2 === 0).map(({ w }) => w));
  if (fine > 4) {
    // Light along the inner side, soft hair on the outer one
    pen.curve(light(look, stem, 0.42), wide * 0.26, knots.filter((k, i) => i % 3 === 0 && k.t > 0.05 && k.t < 0.93).map(({ x, y, w, heading }): Dot => polar(w * 0.36, heading - Math.PI / 2, x, y)), false);
    for (let i = 0; i < 26; i++) {
      const { x, y, w, heading } = at(0.02 + i * 0.0165);
      for (const side of [-1, 1]) pen.line(fur, wide * 0.15, polar(w * 0.75, heading + (side * Math.PI) / 2, x, y), polar(w * (1.5 + (i % 3) * 0.2), heading + side * (Math.PI / 2 - 0.5), x, y));
    }
  }
  const tip = knots[knots.length - 1];
  if (face) {
    // Who looks out of the middle of the curl
    const r = wide * 1.3;
    pen.at(tip.x, tip.y, r, (p) => {
      p.ball(light(look, stem, 0.3), 0, 0, 1);
      const line = deep(look, stem, 0.82);
      for (const side of [-1, 1]) {
        if (face === 'awake') p.disc(line, side * 0.38, -0.12, 0.13, 0.17);
        else p.arc(line, 0.12, side * 0.4, -0.22, 0.2, 0.1 * Math.PI, 0.9 * Math.PI);
        p.disc(near(look, 6, 0.6), side * 0.6, 0.24, 0.15, 0.11);
      }
      if (face === 'yawn') p.disc(line, 0, 0.42, 0.22, 0.3);
      else p.arc(line, 0.1, 0, 0.18, 0.22, 0.15 * Math.PI, 0.85 * Math.PI);
    }, 0, false, 0.12);
  } else pen.ball(light(look, stem, 0.2), tip.x, tip.y, wide * 0.72);
  return knots;
}

// ── Visitors ─────────
// They stand on y = 0 and look to the right. A mouse is about half a unit tall.

interface Kit {
  look: Look;
  greens: Green[];
  brights: string[];
  cream: string;
  fur: string;
  dark: string;
  gold: string;
  wood: string;
  water: string;
  unrolling: number;
  /** Whether visitor number `index` of this place has come */
  here: (index: number) => boolean;
}

function drop(pen: Pen, kit: Kit, x: number, y: number, r: number) {
  pen.form(kit.water, (c) => {
    c.moveTo(x, y - r * 1.8);
    c.bezierCurveTo(x + r * 0.5, y - r * 0.9, x + r, y - r * 0.4, x + r, y + r * 0.1);
    c.arc(x, y + r * 0.1, r, 0, Math.PI);
    c.bezierCurveTo(x - r, y - r * 0.4, x - r * 0.5, y - r * 0.9, x, y - r * 1.8);
  }, 0.01);
  pen.disc(kit.look.pale, x - r * 0.35, y - r * 0.1, r * 0.24, r * 0.34);
}

function beetle(pen: Pen, kit: Kit, id: number, lift = 0) {
  const { dark, look } = kit;
  const shell = nth(kit.brights, id);
  for (const [x, foot] of [[-0.07, -0.11], [0.01, 0.02], [0.08, 0.12]]) pen.line(dark, 0.02, [x, -0.06], [foot, 0]);
  pen.ball(dark, 0.15, -0.12 - lift * 0.05, 0.06, 0.055);
  pen.curve(dark, 0.014, [[0.18, -0.16], [0.22, -0.23], [0.28, -0.23]]);
  pen.disc(kit.cream, 0.17, -0.135 - lift * 0.05, 0.016);
  pen.form(shell, (c) => {
    c.moveTo(-0.17, -0.05);
    c.bezierCurveTo(-0.17, -0.29, 0.1, -0.29, 0.13, -0.05);
    c.closePath();
  });
  const mark = distinct(shell, [dark, look.pale], 90);
  if (id % 2) for (const [x, y] of [[-0.09, -0.11], [0, -0.17], [0.06, -0.09]]) pen.disc(mark, x, y, 0.024);
  else for (const x of [-0.09, 0, 0.08]) pen.curve(mark, 0.02, [[x - 0.015, -0.06], [x, -0.13], [x + 0.02, -0.19]]);
}

/** A gardener with an apron and a straw hat */
function mouse(pen: Pen, kit: Kit, id: number, arm: Dot, hold?: (pen: Pen) => void) {
  const { fur, look, dark } = kit;
  const apron = nth(kit.brights, id);
  const skin = lerpColor(fur, near(look, 8, 0.6), 0.4);
  pen.curve(skin, 0.018, [[-0.07, -0.03], [-0.19, 0], [-0.27, -0.08], [-0.22, -0.15]]);
  for (const x of [-0.04, 0.05]) pen.ball(skin, x + 0.015, -0.015, 0.045, 0.02);
  pen.blob(fur, [[0, -0.3], [0.08, -0.2], [0.095, -0.08], [0.05, -0.01], [-0.06, -0.01], [-0.095, -0.08], [-0.075, -0.2]]);
  pen.blob(apron, [[0.03, -0.26], [0.09, -0.19], [0.1, -0.06], [0.03, -0.03], [-0.04, -0.05], [-0.03, -0.2]]);
  if (hold) pen.at(arm[0], arm[1], 1, hold);
  pen.limb(fur, [[0.03, -0.22], [mix(0.03, arm[0], 0.5) + 0.02, mix(-0.22, arm[1], 0.5) + 0.04], arm], [0.026, 0.022, 0.02]);
  for (const x of [-0.065, 0.055]) {
    pen.ball(fur, x, -0.44, 0.062);
    pen.disc(skin, x, -0.44, 0.04);
  }
  pen.blob(fur, [[-0.09, -0.33], [-0.03, -0.41], [0.07, -0.39], [0.165, -0.305], [0.1, -0.262], [-0.03, -0.262]]);
  pen.disc(dark, 0.165, -0.305, 0.017);
  pen.disc(dark, 0.07, -0.345, 0.015);
  pen.ball(kit.gold, -0.01, -0.425, 0.13, 0.03, -0.1);
  pen.form(kit.gold, (c) => {
    c.moveTo(-0.075, -0.42);
    c.bezierCurveTo(-0.07, -0.51, 0.05, -0.52, 0.055, -0.43);
    c.closePath();
  });
}

/** A clock with a face but without numbers */
function clock(pen: Pen, kit: Kit) {
  const { gold, cream, dark } = kit;
  for (const x of [-0.07, 0.07]) pen.ball(gold, x, -0.13, 0.036);
  for (const x of [-0.06, 0.06]) pen.line(gold, 0.022, [x, 0.08], [x * 1.4, 0.13]);
  pen.ball(gold, 0, 0, 0.12);
  pen.disc(cream, 0, 0, 0.092);
  for (let i = 0; i < 8; i++) pen.disc(dark, ...polar(0.074, (i / 8) * TAU), 0.008);
  pen.line(dark, 0.014, [0.045, -0.03], [0, 0], [-0.02, -0.06]);
}

function snail(pen: Pen, kit: Kit, id: number) {
  const { cream, dark, look } = kit;
  const shell = nth(kit.brights, id);
  pen.limb(cream, [[-0.3, -0.005], [-0.08, -0.03], [0.14, -0.05], [0.22, -0.2]], [0.01, 0.036, 0.042, 0.04]);
  for (const x of [0.18, 0.27]) {
    pen.line(cream, 0.018, [0.22, -0.21], [x, -0.32]);
    pen.disc(dark, x, -0.33, 0.018);
  }
  pen.arc(dark, 0.011, 0.23, -0.18, 0.026, 0.1 * Math.PI, 0.7 * Math.PI);
  pen.ball(shell, -0.03, -0.2, 0.17, 0.165);
  const coil: Dot[] = [];
  for (let i = 0; i < 26; i++) coil.push(polar(0.145 * (1 - i / 27), 1.6 + i * 0.5, -0.03, -0.2));
  pen.curve(light(look, shell, 0.62), 0.026, coil);
}

function frog(pen: Pen, kit: Kit) {
  const color = nth(kit.greens, 1).leaf;
  const { dark, look, cream } = kit;
  pen.ball(deep(look, color, 0.2), -0.12, -0.05, 0.09, 0.05, -0.3);
  pen.blob(color, [[-0.18, -0.04], [-0.12, -0.2], [0.04, -0.27], [0.18, -0.2], [0.18, -0.08], [0.06, 0], [-0.1, 0]]);
  pen.disc(light(look, color, 0.5), 0.1, -0.06, 0.08, 0.05);
  for (const x of [0.02, 0.15]) {
    pen.ball(color, x, -0.27, 0.05);
    pen.disc(cream, x + 0.01, -0.275, 0.032);
    pen.disc(dark, x + 0.018, -0.272, 0.017);
  }
  pen.curve(dark, 0.013, [[0, -0.18], [0.1, -0.15], [0.2, -0.18]]);
  pen.limb(color, [[0.1, -0.08], [0.14, -0.01], [0.2, 0]], [0.026, 0.02, 0.022]);
}

/** A nightcap for a curl that wants to sleep on */
function nightcap(pen: Pen, color: string, trim: string) {
  pen.form(color, (c) => {
    c.moveTo(-0.17, 0.02);
    c.bezierCurveTo(-0.14, -0.2, 0.08, -0.26, 0.26, -0.12);
    c.quadraticCurveTo(0.3, -0.02, 0.27, 0.05);
    c.quadraticCurveTo(0.2, -0.07, 0.15, -0.02);
    c.quadraticCurveTo(0, -0.06, -0.17, 0.02);
  });
  pen.limb(trim, [[-0.17, 0.02], [0, -0.02], [0.16, 0]], [0.028, 0.028, 0.028]);
  pen.ball(trim, 0.27, 0.08, 0.04);
}

type Scene = (pen: Pen, kit: Kit, id: number) => void;
const topOf = (knots: readonly Knot[]) => knots.reduce((best, knot) => (knot.y < best.y ? knot : best));

const SCENES: readonly Scene[] = [
  // The clock says that it is spring
  (pen, kit, id) => {
    drawFern(pen, { long: 3.1, wide: 0.088, open: kit.unrolling * 0.1, lean: -0.2 }, nth(kit.greens, id), kit.unrolling > 0.7 ? 'awake' : 'yawn');
    if (kit.here(0)) pen.at(-0.52, 0, 1.1, (p) => mouse(p, kit, id, [0.17, -0.34], (q) => clock(q, kit)));
    pen.at(0.74, 0, 1, (p) => drawFern(p, { long: 1.3, wide: 0.05, open: 0.02, lean: 0.1 }, nth(kit.greens, id + 1)));
  },
  // Three beetles pull at a sleeper
  (pen, kit, id) => {
    const { look, cream } = kit;
    const knots = drawFern(pen, { long: 2.9, wide: 0.086, open: 0.02 + kit.unrolling * 0.14, lean: -0.32, bend: 0.6 }, nth(kit.greens, id + 1), 'sleep');
    const top = topOf(knots);
    pen.at(top.x + 0.03, top.y - 0.03, 1, (p) => nightcap(p, nth(kit.brights, id), cream), 0.2);
    const hook = knots.reduce((best, knot) => (knot.x > best.x ? knot : best));
    pen.curve(cream, 0.022, [[hook.x, hook.y], [mix(hook.x, 0.95, 0.5), mix(hook.y, -0.1, 0.62)], [0.95, -0.13], [1.4, -0.11]]);
    [0.86, 1.18].forEach((x, k) => {
      if (kit.here(k)) pen.at(x, 0, 1, (p) => beetle(p, kit, id + k), 0.1);
    });
    pen.curve(light(look, cream, 0.2), 0.012, [[top.x + 0.34, top.y - 0.02], [top.x + 0.4, top.y - 0.1], [top.x + 0.38, top.y - 0.18]]);
  },
  // A snail compares
  (pen, kit, id) => {
    drawFern(pen, { long: 2.7, wide: 0.086, open: 0.05 + kit.unrolling * 0.24, lean: 0.12, bend: 0.3 }, nth(kit.greens, id + 2), kit.unrolling > 0.5 ? undefined : 'sleep');
    if (kit.here(0)) pen.at(-0.46, 0, 1.25, (p) => snail(p, kit, id));
    pen.at(0.62, 0, 1, (p) => drawFern(p, { long: 1.7, wide: 0.058, open: kit.unrolling * 0.3, lean: 0.25 }, nth(kit.greens, id)));
  },
  // Half awake, and somebody walks up along the back
  (pen, kit, id) => {
    const knots = drawFern(pen, { long: 2.9, wide: 0.076, open: 0.24 + kit.unrolling * 0.32, lean: -0.42, bend: 0.4, turns: 2.4 }, nth(kit.greens, id));
    [0.34, 0.47].forEach((t, k) => {
      const { x, y, w, heading } = knots[Math.round(t * (knots.length - 1))];
      if (kit.here(k)) pen.at(...polar(w, heading - Math.PI / 2, x, y), 0.8, (p) => beetle(p, kit, id + k + 1), heading);
    });
    if (kit.here(2)) pen.at(0.5, 0, 1, (p) => frog(p, kit), 0, true);
  },
  // Rolled out like a carpet
  (pen, kit, id) => {
    pen.at(-1.1, -0.03, 1, (p) => {
      p.ctx.rotate(Math.PI / 2);
      p.ctx.scale(-1, 1);
      drawFern(p, { long: 3.3, wide: 0.08, open: 0.16 + kit.unrolling * 0.26, lean: 0, bend: -0.02, turns: 2.6 }, nth(kit.greens, id + 1));
    }, 0, false);
    if (kit.here(0)) pen.at(1.02, 0.02, 1.05, (p) => mouse(p, kit, id + 1, [0.2, -0.26]), 0, true);
    if (kit.here(1)) pen.at(-0.42, -0.06, 1, (p) => beetle(p, kit, id), 0.02);
  },
  // The oldest one is already a roof
  (pen, kit, id) => {
    const { wood, brights, cream } = kit;
    if (kit.here(0)) {
      pen.box(wood, 0.02, -0.17, 0.86, 0.045, 0.015);
      for (const x of [0.12, 0.76]) pen.line(wood, 0.036, [x, -0.14], [x, 0]);
      pen.at(0.26, -0.16, 0.95, (p) => mouse(p, kit, id + 2, [0.14, -0.2], (q) => {
        q.box(cream, -0.03, -0.05, 0.08, 0.075, [0.005, 0.005, 0.03, 0.03]);
      }));
    }
    if (kit.here(1)) pen.at(0.64, -0.17, 1, (p) => frog(p, kit), 0, true);
    const knots = drawFern(pen, { long: 2.5, wide: 0.066, open: 0.86 + kit.unrolling * 0.14, lean: -0.12, bend: 0.55 }, nth(kit.greens, id + 2));
    for (const t of [0.62, 0.8, 0.96]) {
      const { x, y } = knots[Math.round(t * (knots.length - 1))];
      drop(pen, kit, x + 0.12, y + 0.34 - t * 0.12, 0.036);
    }
    if (kit.here(2)) pen.at(-0.36, 0, 1, (p) => beetle(p, kit, id + brights.length + 1));
  },
  // A nursery bed: coins, curls and hooks, the smallest with a cap
  (pen, kit, id) => {
    for (const [k, x, long, wide, open] of [[0, -0.72, 1.7, 0.066, 0], [1, -0.2, 2.6, 0.082, 0.04], [2, 0.36, 2, 0.07, 0.02], [3, 0.84, 1.3, 0.054, 0]] as const) {
      const knots = drawFern(pen, { long, wide, open: open + kit.unrolling * 0.09 * k, lean: (k % 2) * 0.24 - 0.14, turns: 2.4 }, nth(kit.greens, id + k), k === 1 ? 'sleep' : k === 2 ? 'yawn' : undefined);
      const top = topOf(knots);
      if (k === 3 || k === 0) pen.at(top.x, top.y - 0.02, 0.72, (p) => nightcap(p, nth(kit.brights, id + k), kit.cream), 0.1);
    }
    if (kit.here(0)) pen.at(1.2, 0, 1, (p) => {
      // Water for everybody
      mouse(p, kit, id, [0.17, -0.27], (q) => {
        const can = nth(kit.brights, id + 1);
        q.line(can, 0.03, [0.09, 0.02], [0.2, -0.07]);
        q.arc(can, 0.018, 0.02, -0.05, 0.05, Math.PI, TAU);
        q.box(can, -0.04, -0.05, 0.13, 0.12, 0.015);
        for (const [dx, dy] of [[0.23, -0.02], [0.26, 0.05], [0.22, 0.1]]) q.disc(kit.water, dx, dy, 0.014);
      });
    }, 0, true);
  },
];

// scheme-mode: semantic
export const fernCurlNursery: PatternGenerator = {
  name: 'fern-curl-nursery',
  displayName: 'Fern Curl Nursery',
  description: 'In spring the ferns wake up: furry spiral curls of every size stretch, yawn and unroll like a carpet, a snail compares, beetles pull at a sleeper, a gardener mouse holds a clock without numbers, and the oldest is a roof',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const curlSize = getParam(options, paramDefs, 'curlSize');
    const unrolling = getParam(options, paramDefs, 'unrolling');
    const visitors = getParam(options, paramDefs, 'visitors');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.32 * curlSize ** 0.5, 58);
    const [slideX, slideY, firstScene, strideRoll, firstGreen] = rolls(forkRand(rand), 5);
    const sceneAt = forkPlaces(rand);
    const leafAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // ── Colours: the forest floor is dark in every palette, the curls shine
    const lime = lerpColor(near(look, 95, 0.74), near(look, 50, 0.8), single ? 0 : 0.35);
    const greens: Green[] = [
      { stem: lime, leaf: near(look, 140, 0.6), fur: near(look, 24, 0.62) },
      { stem: near(look, 48, 0.78), leaf: lerpColor(near(look, 48, 0.7), near(look, 130, 0.5), 0.45), fur: near(look, 12, 0.56) },
      { stem: near(look, 150, 0.66), leaf: near(look, 165, 0.5), fur: near(look, 42, 0.74) },
      { stem: near(look, 14, 0.62), leaf: lerpColor(near(look, 14, 0.6), near(look, 45, 0.76), 0.55), fur: near(look, 340, 0.72) },
    ];
    const soil = (level: number) => toned(look, lerpColor(near(look, 150, 0.3), bg, night ? 0.25 : 0), level);
    const floors = [soil(0.13), soil(0.2), soil(0.27), soil(0.34)];
    const strong = (single ? [0.5, 0.86, 0.66] : [...brights]).map((color) => (typeof color === 'number' ? toned(look, brights[0], color) : toned(look, color, 0.62)));
    const base = {
      look,
      greens,
      brights: strong,
      cream: toned(look, lerpColor(pale, near(look, 42, 0.8), 0.14), 0.95),
      fur: lerpColor(pale, near(look, 26, 0.5), single ? 0.3 : 0.38),
      dark: lerpColor(ink, floors[0], 0.2),
      gold: near(look, 44, 0.8),
      wood: near(look, 26, 0.5),
      water: lerpColor(near(look, 205, 0.68), pale, 0.3),
      unrolling,
    };

    // ── Rows of beds, small and dim behind, large in front
    const [across, down] = [2.5, 1.5];
    const [offX, offY] = [(slideX - 0.5) * across, 0.5 + (slideY - 0.5) * 0.5];
    const stride = pick([1, 2, 3, 4, 5], strideRoll);
    pen.flat(floors[0], -halfX, -halfY, halfX * 2, halfY * 2);
    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      // Dim leaves and curls
      for (const [layer, pitch, tone, size] of [[0, 0.52, floors[1], 1.95], [1, 0.5, floors[2], 1.2]] as const) {
        for (let i = Math.floor((-halfX - offX) / pitch) - 2; offX + i * pitch < halfX + 1.2; i++) {
          const own = rolls(leafAt(row, i, layer), 5);
          const x = offX + (i + own[0] * 0.8) * pitch;
          const foot = ground - 0.1 - layer * 0.02;
          const long = size * (0.64 + own[1] * 0.36);
          const line = spineOf({ long, wide: 0.05, open: own[2] < 0.35 ? 0.04 : 0.9, lean: (own[3] - 0.5) * 0.6, bend: 0.5 }, 40);
          // No leaf reaches up to the bed behind it
          pen.at(x, foot, Math.min(1, 1.08 / -topOf(line).y), (p) => {
            if (own[2] >= 0.35) for (const { x: px, y: py, heading, t } of line.filter((k, n) => n % 3 === 0 && k.t > 0.2)) for (const side of [-1, 1]) p.at(px, py, long * 0.24 * Math.sin(Math.PI * t ** 0.8) + 0.03, (q) => q.facet(tone, [0, -0.16], [0.6, -0.14], [1, 0], [0.6, 0.14], [0, 0.16]), heading + side * 1.2);
            p.limb(tone, line.filter((_, n) => n % 2 === 0).map((k): Dot => [k.x, k.y]), [0.05 * (own[2] < 0.35 ? 1.2 : 0.6)], 0);
          }, 0, own[4] < 0.5);
        }
      }
      const [from, to] = [Math.floor((-halfX - offX) / across) - 1, Math.ceil((halfX - offX) / across) + 1];
      // The bed, with a rim of moss
      const moss = (low: number, bump: number, color: string, rim: number) => pen.form(color, (c) => {
        c.moveTo(-halfX - 1, ground + 1.75);
        const first = Math.floor((-halfX - offX) / bump) - 1;
        c.lineTo(offX + first * bump, ground + low);
        for (let i = first; offX + i * bump < halfX + 1; i++) c.quadraticCurveTo(offX + (i + 0.5) * bump, ground + low - bump * 0.62, offX + (i + 1) * bump, ground + low);
        c.lineTo(halfX + 1.4, ground + 1.75);
        c.closePath();
      }, rim, floors[2]);
      moss(-0.05, 0.23, floors[3], 0.016);
      for (let col = from; col <= to; col++) {
        const x = offX + (col + wrapIndex(row, 2) * 0.5) * across;
        if (Math.abs(x) > halfX + 2) continue;
        const own = rolls(sceneAt(row, col), 6);
        const scene = nth(SCENES, (col * 2 + row * 3) * stride + Math.floor(firstScene * SCENES.length));
        const id = col + row * 2 + Math.floor(firstGreen * 4) + 40;
        const kit: Kit = { ...base, here: (index) => own[index + 2] < visitors };
        pen.at(x, ground, 0.98 * curlSize ** 0.5, (p) => scene(p, kit, id), 0, own[0] < 0.4);
        // Small shoots between the beds
        const gap = x + across * (0.47 + own[1] * 0.06);
        pen.at(gap, ground + 0.02, 1, (p) => {
          drawFern(p, { long: 1.15 + own[5] * 0.7, wide: 0.05, open: 0.02 + unrolling * 0.2 * own[1], lean: -0.2 }, nth(greens, id + 2));
          p.at(0.13, 0, 1, (q) => drawFern(q, { long: 0.8, wide: 0.04, open: 0, lean: 0.35, turns: 2.2 }, nth(greens, id + 3)));
        }, 0, own[5] < 0.5);
      }
      moss(0.09, 0.31, floors[0], 0.016);
      // Drops in the moss
      for (let i = Math.floor((-halfX - offX) / 0.55) - 1; offX + i * 0.55 < halfX + 0.5; i++) {
        const own = rolls(leafAt(row, i, 7), 3);
        if (own[0] < 0.6) drop(pen, base as Kit, offX + (i + own[1]) * 0.55, ground + 0.04 + own[2] * 0.08, 0.026 + own[2] * 0.016);
      }
    }
    ctx.restore();
  },
};
