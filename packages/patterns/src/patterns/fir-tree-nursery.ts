import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'treeSize', label: 'Tree Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'rows', label: 'Rows of Trees', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'caretakers', label: 'Gardeners and Animals', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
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

const DOWN = Math.PI / 2;

interface Green {
  main: string;
  mark: string;
  dark: string;
}

interface Kit {
  look: Look;
  greens: Green[];
  brights: string[];
  pots: string[];
  skins: string[];
  hairs: string[];
  snow: string;
  wood: string;
  glass: string;
  fur: string;
  treeSize: number;
  here: (index: number) => boolean;
}

// ── Trees, tip up, standing on y = 0 ─────────

type Face = 'none' | 'smile' | 'shut' | 'wide' | 'talk';

interface Tree {
  high: number;
  wide: number;
  design: number;
  face?: Face;
  /** Without a pot it grows in the ground */
  pot?: boolean;
  lean?: number;
}

const DESIGNS = 9;

/** Outline from the tip: one plain triangle, or tiers that stick out */
function firOutline(high: number, wide: number, tiers: number): Dot[] {
  if (tiers < 2) return [[0, -high], [wide, 0], [-wide, 0]];
  const right: Dot[] = [];
  for (let i = 1; i <= tiers; i++) {
    const t = i / tiers;
    right.push([wide * mix(0.42, 1, (i - 1) / (tiers - 1)), -high * (1 - t)]);
    if (i < tiers) right.push([wide * mix(0.42, 1, (i - 1) / (tiers - 1)) * 0.5, -high * (1 - t)]);
  }
  return [[0, -high], ...right, ...right.map(([x, y]): Dot => [-x, y]).reverse()];
}

const TIERS = [3, 1, 1, 1, 4, 3, 1, 1, 4];

function firPattern(pen: Pen, kit: Kit, { main, mark, dark }: Green, { high: h, wide: w, design }: Tree) {
  const half = (y: number) => w * (1 + y / h);
  if (design === 0) for (const t of [1 / 3, 2 / 3, 1]) {
    // Layers with a light hem
    const y = -h * (1 - t);
    pen.facet(dark, [-w, y], [w, y], [w, y + h * 0.07], [-w, y + h * 0.07]);
    for (let i = -4; i <= 4; i++) pen.disc(mark, i * w * 0.24, y - h * 0.045, w * 0.075);
  }
  if (design === 1) for (let i = 0; i < 5; i++) pen.facet(i % 2 ? mark : dark, [-w, -h * (i * 0.19 + 0.1)], [w, -h * (i * 0.19 + 0.1)], [w, -h * (i * 0.19 + 0.01)], [-w, -h * (i * 0.19 + 0.01)]);
  if (design === 2) for (let row = 0; row < 5; row++) for (let i = -3; i <= 3; i++) {
    const [x, y] = [(i + (row % 2) / 2) * w * 0.44, -h * (0.09 + row * 0.18)];
    pen.facet(i % 2 ? mark : dark, [x, y - h * 0.075], [x + w * 0.15, y], [x, y + h * 0.075], [x - w * 0.15, y]);
  }
  if (design === 3) for (let i = -3; i <= 3; i++) pen.facet(i % 2 ? mark : dark, [0, -h], [(i + 0.32) * w * 0.3, 0], [(i - 0.32) * w * 0.3, 0]);
  if (design === 4) for (let i = 0; i < 6; i++) {
    const y = -h * (i * 0.16);
    pen.stroke(i % 2 ? mark : dark, h * 0.045, (c) => {
      c.moveTo(-half(y), y);
      c.lineTo(0, y - h * 0.12);
      c.lineTo(half(y), y);
    });
  }
  if (design === 5) {
    // Snow on every storey
    for (const t of [0, 1 / 3, 2 / 3]) {
      const [y, r] = [-h * (1 - t), w * (0.22 + t * 0.55)];
      pen.form(kit.snow, (c) => {
        c.moveTo(-r, y + h * 0.2);
        c.lineTo(-r * 0.4, y - h * 0.04);
        c.lineTo(r * 0.4, y - h * 0.04);
        c.lineTo(r, y + h * 0.2);
        for (let i = 0; i < 4; i++) c.quadraticCurveTo(r * (1 - i * 0.5 - 0.25), y + h * (i % 2 ? 0.13 : 0.26), r * (1 - (i + 1) * 0.5), y + h * 0.17);
        c.closePath();
      }, 0);
    }
  }
  if (design === 6) {
    // Triangles of triangles
    for (let row = 0; row < 5; row++) for (let i = 0; i <= row; i++) {
      const [x, y, s] = [(i - row / 2) * w * 0.4, -h * (1 - row / 5), w * 0.2];
      pen.facet((row + i) % 3 === 0 ? mark : (row + i) % 3 === 1 ? dark : main, [x, y], [x + s, y + h / 5], [x - s, y + h / 5]);
    }
  }
  if (design === 7) {
    // One lit side, with cones
    pen.facet(dark, [0, -h], [w, 0], [0, 0]);
    for (const [x, y] of [[-0.34, 0.16], [0.3, 0.24], [-0.1, 0.46], [0.12, 0.62]] as const) pen.ball(kit.wood, x * w, -y * h, w * 0.085, h * 0.058, 0, 0.012);
  }
  if (design === 8) for (let row = 0; row < 8; row++) for (let i = -4; i <= 4; i++) {
    const [x, y] = [(i + (row % 2) / 2) * w * 0.27, -h * (0.03 + row * 0.12)];
    pen.line(row % 3 === 2 ? mark : dark, h * 0.022, [x, y - h * 0.06], [x + Math.sign(x + 0.001) * w * 0.05, y]);
  }
}

function firTree(pen: Pen, kit: Kit, tree: Tree, id: number, over?: (pen: Pen) => void) {
  const { look } = kit;
  const green = nth(kit.greens, id);
  const { face = 'none', pot = true, lean = 0 } = tree;
  const { high: h, wide: w, design } = tree;
  const foot = pot ? -0.19 : 0;
  if (pot) {
    const clay = nth(kit.pots, id + 1);
    pen.poly(clay, [[-0.13, -0.16], [0.13, -0.16], [0.095, 0.02], [-0.095, 0.02]]);
    pen.facet(light(look, clay, 0.35), [-0.105, -0.13], [-0.06, -0.13], [-0.045, 0.0], [-0.08, 0.0]);
    if (id % 3 === 0) for (const x of [-0.045, 0.0, 0.045]) pen.facet(light(look, clay, 0.6), [x, -0.09], [x + 0.022, -0.045], [x - 0.022, -0.045]);
    pen.box(clay, -0.15, -0.2, 0.3, 0.055, 0.015);
  }
  pen.at(0, foot, 1, (p) => {
    p.poly(kit.wood, [[-0.035 - h * 0.02, 0.02], [0.035 + h * 0.02, 0.02], [0.03, -0.14], [-0.03, -0.14]]);
    p.at(0, -0.08, 1, (q) => {
      const outline = firOutline(h, w, nth(TIERS, design));
      q.poly(green.main, outline, 0.024);
      q.clip((c) => {
        for (const point of outline) c.lineTo(...point);
        c.closePath();
      }, () => firPattern(q, kit, green, tree));
      if (face !== 'none') {
        const [y, s] = [-h * 0.3, Math.max(0.055, w * 0.2)];
        q.ball(light(look, green.main, 0.62), 0, y, s * 1.35, s * 1.12, 0, 0.012);
        for (const side of [-1, 1]) {
          if (face === 'shut' || face === 'talk') q.arc(look.ink, 0.014, side * s * 0.55, y - s * 0.12, s * 0.22, 0.15, Math.PI - 0.15);
          else q.disc(look.ink, side * s * 0.55, y - s * 0.15, s * (face === 'wide' ? 0.22 : 0.16));
          q.disc(withAlpha(near(look, 8, 0.62), 0.75), side * s * 0.85, y + s * 0.28, s * 0.2, s * 0.13);
        }
        if (face === 'talk' || face === 'wide') q.disc(look.ink, 0, y + s * 0.42, s * 0.18, s * 0.22);
        else q.arc(look.ink, 0.014, 0, y + s * 0.18, s * 0.3, 0.3, Math.PI - 0.3);
      }
      over?.(q);
    });
  }, lean);
}

// ── Gardeners and animals ─────────

interface Pose {
  hands: readonly [Dot, Dot];
  /** Looks to the right a little */
  look?: number;
  mood?: 'smile' | 'shut';
  pocket?: boolean;
}

/** About 0.8 tall, seen from the front */
function gardener(pen: Pen, kit: Kit, id: number, { hands, look: gaze = 0.02, mood = 'smile', pocket = false }: Pose) {
  const { look, brights } = kit;
  const skin = nth(kit.skins, id * 2 + 1);
  const hair = distinct(skin, [nth(kit.hairs, id), look.ink], 60);
  const coat = distinct(skin, [nth(brights, id), nth(brights, id + 1), look.ink], 95);
  const apron = distinct(coat, [look.pale, nth(brights, id + 2)], 95);
  const hat = distinct(hair, [nth(brights, id + 3), nth(brights, id + 1), look.pale], 90);
  const trousers = distinct(coat, [lerpColor(look.ink, look.pale, 0.2), look.ink], 60);
  for (const x of [-0.065, 0.065]) {
    pen.limb(trousers, [[x, -0.24], [x, -0.06]], [0.052, 0.048]);
    pen.box(lerpColor(look.ink, kit.wood, 0.45), x - 0.05 + (x < 0 ? -0.012 : 0.012), -0.075, 0.1, 0.09, [0.03, 0.03, 0.015, 0.015]);
  }
  if (id % 2) for (const side of [-1, 1]) pen.limb(hair, [[side * 0.09, -0.68], [side * 0.12, -0.58], [side * 0.1, -0.48]], [0.05, 0.04, 0.016]);
  pen.blob(coat, [[-0.11, -0.54], [0, -0.57], [0.11, -0.54], [0.13, -0.38], [0.145, -0.2], [0, -0.17], [-0.145, -0.2], [-0.13, -0.38]]);
  pen.box(apron, -0.085, -0.42, 0.17, 0.23, [0.01, 0.01, 0.04, 0.04], 0.014);
  if (pocket) pen.at(0, -0.24, 1, (p) => firTree(p, kit, { high: 0.17, wide: 0.08, design: 1, pot: false }, id + 1));
  if (pocket) pen.box(light(look, apron, 0.3), -0.07, -0.3, 0.14, 0.1, 0.02, 0.014);
  hands.forEach((hand, i) => {
    const side = i ? 1 : -1;
    const shoulder: Dot = [side * 0.11, -0.49];
    const bend = elbow(shoulder, hand, 0.135, 0.135, side * (hand[1] < -0.5 ? -1 : 1) * -1);
    pen.limb(coat, [shoulder, bend, between(bend, hand, 0.85)], [0.046, 0.042, 0.036]);
    pen.ball(skin, ...hand, 0.034, 0.034, 0, 0.014);
  });
  pen.blob(nth(brights, id + 2), [[-0.09, -0.575], [0, -0.6], [0.09, -0.575], [0.085, -0.525], [0, -0.505], [-0.085, -0.525]], 0.014);
  // Head
  pen.ball(hair, 0, -0.7, 0.118, 0.115);
  pen.ball(skin, gaze * 0.6, -0.675, 0.098, 0.093, 0, 0.012);
  for (const side of [-1, 1]) {
    const x = gaze + side * 0.038;
    if (mood === 'shut') pen.arc(look.ink, 0.013, x, -0.685, 0.017, 0.1, 3);
    else pen.disc(look.ink, x, -0.68, 0.0135);
    pen.disc(withAlpha(near(look, 8, 0.6), 0.6), gaze + side * 0.064, -0.652, 0.018, 0.012);
  }
  pen.arc(deep(look, skin, 0.75), 0.013, gaze, -0.66, 0.026, 0.4, Math.PI - 0.4);
  if (id % 3 === 0) {
    pen.form(hat, (c) => {
      c.moveTo(-0.115, -0.73);
      c.bezierCurveTo(-0.11, -0.88, 0.11, -0.88, 0.115, -0.73);
      c.closePath();
    });
    pen.box(light(look, hat, 0.5), -0.125, -0.765, 0.25, 0.05, 0.02, 0.014);
    pen.ball(light(look, hat, 0.5), 0, -0.865, 0.036, 0.036, 0, 0.014);
  } else {
    pen.ball(near(look, 46, 0.8), 0, -0.745, 0.19, 0.04);
    pen.form(near(look, 46, 0.8), (c) => {
      c.moveTo(-0.1, -0.75);
      c.bezierCurveTo(-0.09, -0.87, 0.09, -0.87, 0.1, -0.75);
      c.closePath();
    });
    pen.line(hat, 0.03, [-0.09, -0.765], [0.09, -0.765]);
  }
}

/** Stands upright, looks to the right */
function hare(pen: Pen, kit: Kit, id: number, hand: Dot) {
  const { look, fur } = kit;
  const vest = nth(kit.brights, id + 1);
  pen.ball(look.pale, -0.1, -0.08, 0.045, 0.045, 0, 0.014);
  for (const [x, turn] of [[-0.02, -0.22], [0.045, 0.12]] as const) {
    pen.ball(fur, x, -0.56, 0.032, 0.115, turn);
    pen.disc(lerpColor(fur, near(look, 5, 0.65), 0.5), x, -0.55, 0.014, 0.075, turn);
  }
  pen.blob(fur, [[-0.07, -0.29], [0.05, -0.3], [0.09, -0.12], [0.07, 0.0], [-0.08, 0.0], [-0.1, -0.13]]);
  pen.blob(vest, [[-0.07, -0.29], [0.05, -0.3], [0.085, -0.16], [0.0, -0.13], [-0.095, -0.15]], 0.014);
  for (const x of [-0.03, 0.07]) pen.ball(fur, x, -0.005, 0.062, 0.028, 0, 0.014);
  pen.blob(fur, [[-0.075, -0.4], [0.0, -0.47], [0.08, -0.43], [0.115, -0.365], [0.05, -0.31], [-0.05, -0.32]]);
  pen.disc(look.pale, 0.08, -0.36, 0.034, 0.028);
  pen.disc(near(look, 5, 0.6), 0.112, -0.378, 0.013);
  pen.disc(look.ink, 0.045, -0.405, 0.014);
  pen.limb(fur, [[0.02, -0.25], [mix(0.02, hand[0], 0.5), Math.max(-0.25, hand[1]) + 0.05], hand], [0.03, 0.026, 0.024]);
}

function squirrel(pen: Pen, kit: Kit) {
  const { look, wood } = kit;
  const red = near(look, 18, 0.58);
  pen.blob(red, [[-0.04, 0.0], [-0.16, -0.02], [-0.2, -0.18], [-0.13, -0.33], [-0.22, -0.38], [-0.08, -0.42], [-0.01, -0.28], [-0.06, -0.14]]);
  pen.blob(red, [[-0.06, 0.0], [-0.06, -0.14], [0.01, -0.2], [0.075, -0.12], [0.07, 0.0]]);
  pen.disc(look.pale, 0.04, -0.08, 0.03, 0.055);
  pen.poly(red, [[-0.02, -0.29], [-0.015, -0.36], [0.03, -0.3]]);
  pen.blob(red, [[-0.04, -0.23], [0.01, -0.305], [0.075, -0.275], [0.11, -0.22], [0.04, -0.18]]);
  pen.disc(look.ink, 0.045, -0.25, 0.013);
  pen.disc(look.ink, 0.108, -0.222, 0.011);
  pen.ball(wood, 0.125, -0.12, 0.034, 0.048, 0.3, 0.014);
  pen.limb(red, [[0.03, -0.15], [0.09, -0.13]], [0.02, 0.018], 0.014);
}

function robin(pen: Pen, kit: Kit) {
  const { look } = kit;
  pen.poly(deep(look, kit.fur, 0.3), [[-0.05, -0.06], [-0.13, -0.05], [-0.05, -0.02]], 0.012);
  pen.ball(kit.fur, 0, -0.06, 0.062, 0.055, 0, 0.014);
  pen.disc(near(look, 14, 0.58), 0.025, -0.055, 0.036, 0.038);
  pen.disc(look.ink, 0.03, -0.09, 0.011);
  pen.facet(near(look, 42, 0.75), [0.058, -0.085], [0.09, -0.073], [0.058, -0.063]);
}

function wateringCan(pen: Pen, kit: Kit, color: string) {
  pen.arc(color, 0.022, -0.02, -0.1, 0.075, Math.PI, TAU);
  pen.limb(color, [[0.08, -0.02], [0.2, -0.13]], [0.02, 0.016], 0.02);
  pen.poly(color, [[0.17, -0.17], [0.24, -0.11], [0.2, -0.09], [0.15, -0.14]]);
  pen.box(color, -0.1, -0.1, 0.19, 0.16, 0.02);
  for (const [x, y] of [[0.26, -0.08], [0.24, -0.02], [0.3, -0.02], [0.27, 0.05], [0.32, 0.06]] as const) pen.line(kit.glass, 0.016, [x, y], [x + 0.012, y + 0.036]);
}

/** Sledge with its load */
function sledge(pen: Pen, kit: Kit, color: string, load: (pen: Pen) => void) {
  for (const x of [-0.2, 0.18]) pen.line(kit.wood, 0.028, [x, -0.02], [x, -0.12]);
  pen.curve(kit.wood, 0.032, [[-0.34, 0.0], [0.24, 0.0], [0.38, -0.05], [0.38, -0.15]]);
  pen.at(0, -0.15, 1, load);
  pen.box(color, -0.33, -0.15, 0.64, 0.05, 0.015);
}

/** A cold frame with a pointed glass roof */
function glassFrame(pen: Pen, kit: Kit, color: string, inside: (pen: Pen) => void) {
  const house: Dot[] = [[-0.42, 0], [-0.42, -0.34], [0, -0.68], [0.42, -0.34], [0.42, 0]];
  pen.facet(withAlpha(kit.glass, 0.5), ...house);
  inside(pen);
  pen.facet(withAlpha(kit.look.pale, 0.35), [-0.32, -0.02], [-0.18, -0.02], [0.12, -0.56], [0.02, -0.65]);
  for (const x of [-0.14, 0.14]) pen.line(color, 0.022, [x, 0], [x, -0.57]);
  pen.line(color, 0.022, [-0.42, -0.34], [0.42, -0.34]);
  pen.stroke(color, 0.04, (c) => {
    for (const point of house) c.lineTo(...point);
    c.closePath();
  });
}

function bow(pen: Pen, color: string) {
  for (const side of [-1, 1]) {
    pen.poly(color, [[0, 0], [side * 0.05, 0.13], [side * 0.1, 0.1]], 0.014);
    pen.blob(color, [[0, 0], [side * 0.08, -0.06], [side * 0.13, 0.0], [side * 0.08, 0.05]], 0.014);
  }
  pen.ball(color, 0, 0, 0.026, 0.026, 0, 0.014);
}

type Scene = (pen: Pen, kit: Kit, id: number) => void;

const plant = (pen: Pen, kit: Kit, x: number, tree: Tree, id: number, over?: (pen: Pen) => void) => pen.at(x, 0, kit.treeSize, (p) => firTree(p, kit, tree, id, over));

const SCENES: Scene[] = [
  // Water for the small one
  (pen, kit, id) => {
    plant(pen, kit, 0.12, { high: 0.42, wide: 0.19, design: 0, face: 'shut' }, id);
    plant(pen, kit, 0.52, { high: 0.68, wide: 0.24, design: 3 }, id + 1);
    plant(pen, kit, 0.88, { high: 0.4, wide: 0.17, design: 6 }, id + 2);
    if (kit.here(0)) pen.at(-0.52, 0, 1, (p) => {
      p.at(0.27, -0.42, 1, (q) => wateringCan(q, kit, nth(kit.brights, id + 3)), 0.25);
      gardener(p, kit, id, { hands: [[-0.17, -0.27], [0.25, -0.53]], look: 0.03 });
    });
  },
  // How tall are you today
  (pen, kit, id) => {
    plant(pen, kit, 0.0, { high: 0.86, wide: 0.27, design: 5, face: 'smile' }, id);
    plant(pen, kit, 0.7, { high: 0.5, wide: 0.2, design: 2 }, id + 1);
    pen.box(near(kit.look, 46, 0.82), 0.3, -1.12, 0.055, 1.12, 0.01, 0.016);
    for (let i = 1; i < 11; i++) pen.line(kit.look.ink, 0.014, [0.3, -i * 0.1], [i % 5 ? 0.325 : 0.345, -i * 0.1]);
    if (kit.here(0)) pen.at(-0.58, 0, 1, (p) => gardener(p, kit, id + 1, { hands: [[-0.17, -0.29], [0.23, -0.62]], look: 0.03 }));
    if (kit.here(1)) pen.at(0.33, -1.12, 1, (p) => robin(p, kit), 0, true);
  },
  // Friends
  (pen, kit, id) => {
    plant(pen, kit, -0.36, { high: 0.7, wide: 0.24, design: 1, face: 'shut', lean: 0.24 }, id);
    plant(pen, kit, 0.22, { high: 0.56, wide: 0.23, design: 8, face: 'smile', lean: -0.08 }, id + 1);
    plant(pen, kit, 0.68, { high: 0.36, wide: 0.16, design: 3 }, id + 2);
    if (kit.here(1)) pen.at(0.96, 0, 1, (p) => squirrel(p, kit), 0, true);
    if (kit.here(0)) pen.at(-0.8, 0, 1, (p) => gardener(p, kit, id + 6, { hands: [[-0.12, -0.36], [0.08, -0.36]], mood: 'shut', look: 0.03 }));
  },
  // The old one tells a story
  (pen, kit, id) => {
    pen.at(0.32, 0.02, 1, (p) => firTree(p, kit, { high: 1.08, wide: 0.5, design: 4, face: 'talk', pot: false }, id, (q) => {
      for (const side of [-1, 1]) q.curve(kit.snow, 0.034, [[side * 0.02, -0.41], [side * 0.07, -0.435], [side * 0.12, -0.4]]);
      q.blob(kit.snow, [[-0.11, -0.21], [0, -0.235], [0.11, -0.21], [0.075, -0.11], [0, -0.03], [-0.075, -0.11]], 0.014);
    }));
    plant(pen, kit, -0.36, { high: 0.36, wide: 0.17, design: 7, face: 'wide', lean: 0.1 }, id + 1);
    plant(pen, kit, -0.76, { high: 0.46, wide: 0.18, design: 0, face: 'smile', lean: 0.1 }, id + 2);
    if (kit.here(0)) pen.at(-0.08, 0.05, 0.86, (p) => hare(p, kit, id, [0.08, -0.12]));
  },
  // A bow for somebody who did not ask
  (pen, kit, id) => {
    const ribbon = nth(kit.brights, id);
    plant(pen, kit, 0.12, { high: 0.74, wide: 0.27, design: 7, face: 'wide' }, id, (p) => p.at(0, -0.44, 1.15, (q) => bow(q, ribbon)));
    plant(pen, kit, 0.58, { high: 0.42, wide: 0.18, design: 1 }, id + 1);
    plant(pen, kit, 0.93, { high: 0.6, wide: 0.2, design: 5 }, id + 2);
    if (kit.here(0)) pen.at(-0.36, 0, 1.12, (p) => {
      hare(p, kit, id + 1, [0.22, -0.42]);
      p.curve(ribbon, 0.024, [[0.22, -0.42], [0.2, -0.3], [0.26, -0.22], [0.2, -0.12]]);
    });
    if (kit.here(1)) pen.at(-0.78, 0, 1, (p) => gardener(p, kit, id + 4, { hands: [[-0.13, -0.42], [0.12, -0.42]], mood: 'shut' }));
  },
  // The smallest travels in the pocket, the others on the sledge
  (pen, kit, id) => {
    const color = nth(kit.brights, id + 2);
    pen.at(0.42, 0, 1, (p) => sledge(p, kit, color, (q) => {
      plant(q, kit, -0.16, { high: 0.44, wide: 0.17, design: 2, face: 'smile' }, id + 1);
      plant(q, kit, 0.16, { high: 0.34, wide: 0.16, design: 8 }, id + 2);
    }), 0, true);
    if (kit.here(0)) {
      pen.curve(kit.wood, 0.018, [[0.05, -0.12], [-0.12, -0.2], [-0.26, -0.36]]);
      pen.at(-0.44, 0, 1, (p) => gardener(p, kit, id + 2, { hands: [[-0.2, -0.62], [0.18, -0.36]], look: -0.03, pocket: true }));
    }
  },
  // Under glass
  (pen, kit, id) => {
    pen.at(-0.2, 0, 1.08, (p) => glassFrame(p, kit, nth(kit.brights, id + 1), (q) => {
      for (const [k, x] of [-0.28, 0, 0.28].entries()) q.at(x, 0, 0.8 * kit.treeSize, (r) => firTree(r, kit, { high: 0.26 + (k % 2) * 0.14, wide: 0.14, design: k * 2 + 1, face: k === 1 ? 'shut' : 'none' }, id + k));
    }));
    plant(pen, kit, 0.62, { high: 0.62, wide: 0.22, design: 6 }, id + 3);
    if (kit.here(0)) pen.at(-0.2, -0.72, 1, (p) => robin(p, kit));
    if (kit.here(1)) pen.at(0.95, 0, 1, (p) => squirrel(p, kit), 0, true);
  },
  // Somebody is brushed free of snow
  (pen, kit, id) => {
    plant(pen, kit, -0.02, { high: 0.72, wide: 0.27, design: 5, face: 'shut' }, id);
    plant(pen, kit, -0.52, { high: 0.44, wide: 0.18, design: 4 }, id + 1);
    plant(pen, kit, -0.9, { high: 0.6, wide: 0.21, design: 2 }, id + 2);
    if (kit.here(0)) pen.at(0.58, 0, 1, (p) => {
      p.line(kit.wood, 0.028, [0.14, -0.3], [-0.26, -0.68]);
      p.poly(near(kit.look, 46, 0.75), [[-0.2, -0.68], [-0.26, -0.61], [-0.4, -0.7], [-0.29, -0.82]]);
      gardener(p, kit, id + 5, { hands: [[-0.14, -0.565], [0.11, -0.33]], look: -0.03 });
      for (const [x, y] of [[-0.42, -0.86], [-0.5, -0.74], [-0.48, -0.6]] as const) p.ball(kit.snow, x, y, 0.024, 0.024, 0, 0.01);
    });
  },
];

// scheme-mode: semantic
export const firTreeNursery: PatternGenerator = {
  name: 'fir-tree-nursery',
  displayName: 'Fir Tree Nursery',
  description: 'A school for young fir trees: bold triangles in pots stand on terraces, one is watered, one measured, one leans to a friend, an old tree tells a story, a hare ties a bow and a gardener carries the smallest in a pocket',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const treeSize = getParam(options, paramDefs, 'treeSize');
    const rows = getParam(options, paramDefs, 'rows');
    const caretakers = getParam(options, paramDefs, 'caretakers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.305, 57);
    const [slideX, slideY, firstScene, firstGreen, strideRoll] = rolls(forkRand(rand), 5);
    const sceneAt = forkPlaces(rand);
    const backAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // ── Colours
    const level = (day: number, dark: number) => (night ? dark : day);
    const warm = hasWarmth(fgColors) && !single;
    const green = (hue: number, main: number, mark: number, second = hue): Green => ({ main: near(look, hue, main), mark: near(look, second, mark), dark: near(look, hue, main - 0.16) });
    const snow = lerpColor(pale, near(look, 210, 0.8), 0.06);
    const kit: Omit<Kit, 'here'> = {
      look, snow, treeSize,
      greens: [green(150, level(0.42, 0.56), 0.8, 150), green(170, level(0.52, 0.64), 0.86, 45), green(140, level(0.36, 0.48), 0.72, 95), green(95, level(0.6, 0.7), 0.88, 60), green(200, level(0.4, 0.54), 0.82, 200)],
      brights: single ? [0.5, 0.72, 0.36].map((by) => toned(look, brights[0], by)) : brights.map((color) => toned(look, color, 0.6)),
      pots: [near(look, 16, 0.56), near(look, 32, 0.66), near(look, 350, 0.5), near(look, 215, 0.5)],
      skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37'] : [0.98, 0.76, 0.88].map((by) => lerpColor(ink, pale, by)),
      hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e'] : [0.1, 0.34, 0.2].map((by) => lerpColor(ink, pale, by)),
      wood: near(look, 24, 0.38),
      glass: near(look, 205, 0.82),
      fur: lerpColor(near(look, 28, 0.6), pale, 0.25),
    };
    const airs = [near(look, 205, level(0.86, 0.2)), near(look, 38, level(0.92, 0.24)), near(look, 150, level(0.86, 0.18))];
    const soil = near(look, 26, level(0.56, 0.36));

    // ── Terraces from the top down
    const [across, down] = [2.12, 1.5];
    const [offX, offY] = [(slideX - 0.5) * across, 0.55 + (slideY - 0.5) * 0.6];
    const stride = pick([1, 3, 5], strideRoll);
    const [from, to] = [Math.floor((-halfX - offX) / across) - 1, Math.ceil((halfX - offX) / across) + 1];
    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const air = nth(airs, row);
      pen.flat(air, -halfX, ground - down + 0.34, halfX * 2, down - 0.32);
      // The wood they will belong to one day
      for (const [layer, pitch, by] of [[0, 0.62, 0.1], [1, 0.44, 0.19]] as const) {
        const tone = lerpColor(air, near(look, 160, level(0.4, 0.62)), by);
        for (let i = Math.floor((-halfX - offX) / pitch) - 1; offX + i * pitch < halfX + pitch; i++) {
          const own = rolls(backAt(row, i, layer), 3);
          const [x, h] = [offX + (i + own[0] * 0.5) * pitch, (layer ? 0.5 : 0.86) + own[1] * 0.26];
          if (own[2] < 0.25 + rows * 0.75) pen.facet(tone, [x, ground - h - 0.1], [x + pitch * 0.62, ground], [x - pitch * 0.62, ground]);
        }
      }
      // Ground with snow, and a wall of triangles
      const wall = 0.24;
      pen.box(lerpColor(snow, air, 0.25), -halfX - 1, ground - 0.09, halfX * 2 + 2, 0.2, 0);
      pen.flat(soil, -halfX - 1, ground + 0.1, halfX * 2 + 2, wall);
      const step = across / 10;
      for (let i = Math.floor((-halfX - offX) / step) - 1; offX + i * step < halfX + step; i++) {
        const x = offX + i * step;
        pen.facet(wrapIndex(i, 2) ? deep(look, soil, 0.25) : light(look, soil, night ? 0.15 : 0.3), [x, ground + 0.12], [x + step * 0.46, ground + wall + 0.08], [x - step * 0.46, ground + wall + 0.08]);
      }
      pen.form(snow, (c) => {
        const wave = across / 7;
        c.moveTo(offX + from * across, ground + 0.06);
        for (let i = from * 7; offX + i * wave < halfX + wave; i++) c.quadraticCurveTo(offX + (i + 0.5) * wave, ground + 0.12 + wrapIndex(i * 3, 4) * 0.025, offX + (i + 1) * wave, ground + 0.1);
        c.lineTo(halfX + across, ground + 0.03);
        c.lineTo(offX + from * across, ground + 0.03);
        c.closePath();
      }, 0);
      pen.line(lerpColor(soil, ink, 0.45), 0.024, [-halfX - 1, ground + 0.1 + wall], [halfX + 1, ground + 0.1 + wall]);
      for (let col = from; col <= to; col++) {
        const own = rolls(sceneAt(row, col), 5);
        const x = offX + (col + wrapIndex(row, 2) * 0.5) * across;
        const scene = nth(SCENES, (col + row * 3) * stride + Math.floor(firstScene * SCENES.length));
        const id = col * 2 + row * 3 + Math.floor(firstGreen * 15) + 60;
        // Small ones wait in the row behind
        for (const [k, bx] of [-0.98, 1.02].entries()) if (own[2 + k] < rows) pen.at(x + bx, ground - 0.05, 0.8 * treeSize, (p) => firTree(p, kit as Kit, { high: 0.46 + own[4] * 0.2, wide: 0.18, design: wrapIndex(id * 2 + k * 5, DESIGNS) }, id + k + 1));
        pen.at(x, ground + 0.02, 0.98, (p) => scene(p, { ...kit, here: (i) => own[i] < caretakers }, id), 0, own[4] < 0.5);
      }
    }
    ctx.restore();
  },
};
