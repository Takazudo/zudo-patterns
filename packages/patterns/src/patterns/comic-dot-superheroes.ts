import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'panelSize', label: 'Panel Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dotScreen', label: 'Dot Screen', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'heroes', label: 'Heroes', min: 0.5, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';
/** The whole numbers from the first to the last place of a row that can show */
function span(from: number, to: number, step: number, shift: number, margin = 1): number[] {
  const first = Math.floor((from - shift) / step) - margin;
  const last = Math.ceil((to - shift) / step) + margin;
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
}

interface Scene {
  pen: Pen;
  /** Half the picture, in units */
  hx: number;
  hy: number;
  /** Whether a circle can show in the picture */
  see: (x: number, y: number, radius: number) => boolean;
}

/** An endless plane around the middle of the canvas. The caller restores the context. */
function openScene(options: PatternOptions, ctx: Ctx, look: Look, unit: number, rim: number): Scene {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  const [hx, hy] = [options.width / 2 / unit, options.height / 2 / unit];
  return { pen: new Pen(ctx, look, unit, rim), hx, hy, see: (x, y, radius) => Math.abs(x) < hx + radius && Math.abs(y) < hy + radius };
}

/** The numbers below `count` in a random order. Draws one number. */
function deckOf(rand: Rand, count: number): number[] {
  const random = forkRand(rand);
  const deck = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];
type Kind = 'mouse' | 'cat' | 'bear' | 'rabbit' | 'fox' | 'frog' | 'wombat' | 'beaver' | 'otter' | 'dog' | 'pig' | 'mole' | 'goat' | 'sheep' | 'kangaroo' | 'lion' | 'monkey' | 'penguin' | 'duck' | 'elephant' | 'hedgehog' | 'owl' | 'raccoon' | 'koala';
interface Coat {
  kind: Kind;
  base: string;
  mark: string;
  muzzle: string;
  nose: string;
  inner: string;
  /** For eyes and mouth on the fur, and on the muzzle */
  line: string;
  lip: string;
}

const FURS: Record<Kind, readonly [hue: number, level: number]> = {
  mouse: [-1, 0.66], cat: [32, 0.6], bear: [24, 0.38], rabbit: [-1, 0.86], fox: [18, 0.52], frog: [120, 0.55], wombat: [24, 0.44], beaver: [22, 0.36],
  otter: [24, 0.4], dog: [36, 0.72], pig: [350, 0.72], mole: [250, 0.46], goat: [-1, 0.9], sheep: [-1, 0.94], kangaroo: [22, 0.56], lion: [42, 0.68],
  monkey: [24, 0.4], penguin: [220, 0.2], duck: [48, 0.8], elephant: [215, 0.58], hedgehog: [28, 0.42], owl: [30, 0.46], raccoon: [-1, 0.52], koala: [-1, 0.6],
};

/** The natural colour as far as the palette has it, and clear of what lies behind */
function coatOf(look: Look, kind: Kind, behind: string, shift = 0): Coat {
  const [hue, level] = FURS[kind];
  const wanted = hue < 0 ? lerpColor(look.ink, look.pale, level) : near(look, hue, Math.max(0.12, Math.min(0.95, level + shift)));
  // A pale fur has its dark outline on a pale ground
  let base = level > 0.8 && !look.night ? wanted : distinct(behind, [wanted, light(look, wanted, 0.35), deep(look, wanted, 0.4), look.pale, look.ink], 58);
  // Fur is never so dark that eyes would have to be pale
  if (kind !== 'penguin') for (let k = 0; k < 7 && distinct(base, [look.ink, look.pale], 90) !== look.ink; k++) base = lerpColor(base, look.pale, 0.1);
  const muzzle = distinct(base, [kind === 'sheep' || kind === 'goat' ? deep(look, base, 0.24) : light(look, base, 0.62), deep(look, base, 0.35)], 34);
  const line = distinct(base, [look.ink, look.pale], 90);
  return { kind, base, mark: distinct(base, [deep(look, base, 0.45), light(look, base, 0.5)], 40), muzzle, nose: kind === 'pig' ? deep(look, base, 0.2) : line, inner: lerpColor(base, look.single ? look.pale : near(look, 355, 0.68), 0.6), line, lip: distinct(muzzle, [look.ink, look.pale], 90) };
}

/** Which animals have which ears */
const EARS: Partial<Record<Kind, 'round' | 'point' | 'long' | 'flop' | 'wide'>> = {
  mouse: 'wide', cat: 'point', bear: 'round', rabbit: 'long', fox: 'point', wombat: 'round', beaver: 'round', otter: 'round', dog: 'flop', pig: 'point', goat: 'flop', sheep: 'flop',
  kangaroo: 'long', lion: 'round', monkey: 'round', hedgehog: 'round', raccoon: 'point', koala: 'wide',
};

/** A head with a radius of one. `turn` from -1 to 1 looks to a side. */
function beastHead(pen: Pen, coat: Coat, mood: Mood = 'smile', turn = 0) {
  const { look } = pen;
  const { kind, base, mark, muzzle, nose, inner, line, lip } = coat;
  const ears = EARS[kind];
  const dx = turn * 0.3;
  if (kind === 'lion') pen.form(mark, (c) => {
    for (let i = 0; i < 14; i++) c.arc(...polar(1.12, (i / 14) * TAU, 0, 0.02), 0.34, (i / 14) * TAU - 1.3, (i / 14) * TAU + 1.3);
    c.closePath();
  });
  if (kind === 'hedgehog') pen.poly(mark, Array.from({ length: 34 }, (_, i): Dot => polar(i % 2 ? 1.08 : 1.48, (i / 34) * TAU, -dx * 0.6, -0.12)));
  if (kind === 'sheep') pen.form(base, (c) => {
    for (let i = 0; i < 10; i++) c.arc(...polar(0.92, (i / 10) * TAU, 0, -0.16), 0.4, (i / 10) * TAU - 1.2, (i / 10) * TAU + 1.2);
    c.closePath();
  });
  if (kind === 'goat') for (const s of [-1, 1]) pen.limb(light(look, nose, 0.35), [[s * 0.3, -0.7], [s * 0.5, -1.4], [s * 0.95, -1.66]], [0.17, 0.14, 0.04]);
  if (kind === 'elephant') for (const s of [-1, 1]) {
    const ear: Dot[] = [[s * 0.6, -0.72], [s * 1.35, -0.95], [s * 1.9, -0.35], [s * 1.7, 0.5], [s * 1.1, 0.75], [s * 0.7, 0.4]];
    pen.blob(base, ear);
    pen.blob(inner, ear.map(([x, y]): Dot => [s * 1.15 + (x - s * 1.15) * 0.66, y * 0.66 - 0.03]), 0);
  }
  if (ears) for (const s of [-1, 1]) {
    if (kind === 'otter') pen.ball(base, s * 0.9 + dx * 0.4, -0.5, 0.22);
    else if (ears === 'round') {
      pen.ball(base, s * 0.7 + dx * 0.4, -0.66, 0.34);
      pen.disc(inner, s * 0.7 + dx * 0.4, -0.64, 0.18);
    } else if (ears === 'wide') {
      pen.ball(base, s * 0.92 + dx * 0.4, -0.62, 0.55);
      pen.disc(inner, s * 0.92 + dx * 0.4, -0.6, 0.35);
    } else if (ears === 'point') {
      const up = kind === 'pig' ? 0.24 : 0;
      pen.poly(base, [[s * 0.2, -0.72], [s * 0.86, -1.36 + up], [s * 1.0, -0.2]]);
      pen.facet(inner, [s * 0.44, -0.74], [s * 0.8, -1.1 + up], [s * 0.84, -0.5]);
    } else if (ears === 'long') {
      pen.limb(base, [[s * 0.36, -0.6], [s * 0.48, -1.35], [s * (kind === 'rabbit' ? 0.62 : 0.86), -1.95]], [0.2, 0.3, 0.12]);
      pen.limb(inner, [[s * 0.4, -0.85], [s * 0.49, -1.35], [s * (kind === 'rabbit' ? 0.58 : 0.76), -1.76]], [0.08, 0.15, 0.05], 0);
    } else pen.limb(kind === 'dog' ? mark : muzzle, [[s * 0.66, -0.56], [s * 1.18, -0.3], [s * 1.2, 0.35]], [0.2, 0.3, 0.2]);
  }
  if (kind === 'frog') for (const s of [-1, 1]) pen.ball(base, s * 0.5 + dx, -0.72, 0.38);
  const wide = kind === 'frog' || kind === 'otter' ? 1.14 : kind === 'wombat' || kind === 'beaver' ? 1.08 : kind === 'goat' || kind === 'kangaroo' || kind === 'sheep' ? 0.8 : 1;
  const face = kind === 'sheep' ? muzzle : base;
  const skull: Dot[] = [[0, -0.92], [0.62 * wide, -0.76], [0.98 * wide, -0.12], [0.9 * wide, 0.5], [0.42 * wide, 0.9], [0, 0.96], [-0.42 * wide, 0.9], [-0.9 * wide, 0.5], [-0.98 * wide, -0.12], [-0.62 * wide, -0.76]];
  const outline = (c: Ctx) => traceSmooth(c, skull);
  pen.form(face, outline);
  pen.clip(outline, () => {
    if (kind === 'cat') for (const x of [-0.3, 0, 0.3]) pen.limb(mark, [[x * 1.2 + dx, -1], [x * 0.8 + dx, -0.5]], [0.11, 0.03], 0);
    if (kind === 'fox') for (const s of [-1, 1]) pen.disc(muzzle, s * 0.72 + dx, 0.62, 0.62, 0.5);
    if (kind === 'raccoon') for (const s of [-1, 1]) pen.disc(mark, s * 0.46 + dx, -0.05, 0.42, 0.27, s * 0.35);
    if (kind === 'penguin' || kind === 'owl' || kind === 'monkey') for (const s of [-1, 1]) pen.disc(muzzle, s * 0.38 + dx, 0.05, 0.5, 0.52);
    if (kind === 'monkey') pen.disc(muzzle, dx, 0.5, 0.68, 0.48);
    if (kind === 'hedgehog') pen.disc(muzzle, dx, 0.3, 0.78, 0.72);
    if (kind === 'dog') pen.disc(mark, 0.5 + dx, -0.2, 0.42, 0.5, 0.2);
  });
  const patched = kind === 'penguin' || kind === 'owl' || kind === 'monkey' || kind === 'hedgehog' || kind === 'sheep';
  const [ey, gap] = kind === 'frog' ? [-0.74, 0.5] : [-0.08, kind === 'goat' || kind === 'kangaroo' || kind === 'sheep' ? 0.4 : 0.44];
  for (const s of [-1, 1]) {
    const tone = kind === 'raccoon' ? distinct(mark, [look.pale, look.ink], 90) : kind === 'dog' && s > 0 ? distinct(mark, [look.ink, look.pale], 90) : patched ? lip : line;
    const x = s * gap + dx;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(tone, 0.11, x, mood === 'sleep' ? ey - 0.08 : ey + 0.1, 0.17, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else {
      pen.disc(tone, x, ey, 0.13, 0.17);
      pen.disc(distinct(tone, [look.pale, look.ink], 90), x - 0.04, ey - 0.06, 0.045);
    }
    if (kind !== 'frog' && kind !== 'raccoon') pen.disc(withAlpha(inner, 0.7), s * 0.68 + dx, 0.24, 0.18, 0.12);
  }
  const mx = dx * 1.7;
  if (kind === 'duck' || kind === 'penguin' || kind === 'owl') {
    const bill = distinct(muzzle, [look.single ? look.ink : near(look, 34, 0.62), look.ink, look.pale], 60);
    if (kind === 'duck') {
      if (mood === 'open' || mood === 'laugh') pen.ball(deep(look, bill, 0.35), mx, 0.52, 0.4, 0.26);
      pen.ball(bill, mx, 0.34, 0.6, 0.24);
      for (const s of [-1, 1]) pen.disc(deep(look, bill, 0.6), mx + s * 0.14, 0.27, 0.05, 0.03);
    } else pen.poly(bill, [[mx - 0.2, 0.12], [mx + 0.2, 0.12], [mx, 0.56]]);
    return;
  }
  if (kind === 'elephant') {
    pen.limb(base, [[mx, 0.1], [mx * 1.2, 0.7], [mx * 1.4 + 0.1, 1.25], [mx * 1.4 + 0.42, 1.42]], [0.32, 0.27, 0.2, 0.16]);
    for (const y of [0.45, 0.72, 0.98]) pen.arc(mark, 0.05, mx * 1.2, y - 0.1, 0.24, 0.8, 2.34);
    for (const s of [-1, 1]) pen.limb(look.pale, [[mx * 0.6 + s * 0.42, 0.55], [mx * 0.6 + s * 0.62, 0.85]], [0.1, 0.05]);
    return;
  }
  if (kind === 'pig') {
    pen.ball(nose, mx, 0.28, 0.42, 0.3);
    for (const s of [-1, 1]) pen.disc(deep(look, nose, 0.7), mx + s * 0.15, 0.28, 0.07, 0.11);
  } else if (kind !== 'frog' && kind !== 'sheep' && kind !== 'monkey' && kind !== 'hedgehog') {
    const big = kind === 'goat' || kind === 'kangaroo' ? 1.1 : 1;
    pen.disc(muzzle, mx, 0.42 * big, 0.5, 0.38 * big);
  }
  const my = kind === 'frog' ? 0.14 : 0.44;
  const mouth = kind === 'frog' ? line : lip;
  // The nose
  if (kind === 'mole') pen.ball(inner, mx, 0.16, 0.26, 0.2);
  else if (kind === 'koala') pen.ball(nose, mx, 0.12, 0.22, 0.34);
  else if (kind === 'wombat') pen.ball(nose, mx, 0.16, 0.34, 0.2);
  else if (kind === 'frog') for (const s of [-1, 1]) pen.disc(line, mx + s * 0.12, -0.18, 0.04);
  else if (kind === 'monkey') for (const s of [-1, 1]) pen.disc(lip, mx + s * 0.09, 0.26, 0.05);
  else if (kind !== 'pig') pen.form(kind === 'mouse' || kind === 'rabbit' || kind === 'cat' ? deep(look, inner, 0.25) : lip, (c) => {
    c.moveTo(mx - 0.2, 0.12);
    c.quadraticCurveTo(mx, 0.04, mx + 0.2, 0.12);
    c.quadraticCurveTo(mx + 0.12, 0.33, mx, 0.35);
    c.quadraticCurveTo(mx - 0.12, 0.33, mx - 0.2, 0.12);
  }, 0);
  if (kind === 'beaver') {
    for (const s of [-1, 1]) pen.box(look.pale, mx + (s < 0 ? -0.17 : 0), 0.58, 0.17, 0.32, [0, 0, 0.05, 0.05], 0.06);
  }
  if (mood === 'open' || mood === 'laugh') pen.form(deep(look, near(look, 5, 0.35), 0.3), (c) => {
    const [w, h] = mood === 'open' ? [0.17, 0.4] : [0.3, 0.46];
    c.moveTo(mx - w, my + 0.1);
    c.quadraticCurveTo(mx, my + 0.16, mx + w, my + 0.1);
    c.bezierCurveTo(mx + w, my + h, mx - w, my + h, mx - w, my + 0.1);
  }, 0);
  else if (kind === 'frog') pen.arc(mouth, 0.09, mx, -0.25, 0.7, 0.2 * Math.PI, 0.8 * Math.PI);
  else if (mood === 'puff') pen.line(mouth, 0.09, [mx - 0.14, my + 0.2], [mx + 0.14, my + 0.2]);
  else for (const s of [-1, 1]) pen.arc(mouth, 0.075, mx + s * 0.15, my + 0.02, 0.15, s < 0 ? 0.1 : 0.15 * Math.PI, s < 0 ? 0.85 * Math.PI : Math.PI - 0.1);
  if (kind === 'goat') pen.poly(base, [[mx - 0.2, 0.86], [mx + 0.2, 0.86], [mx + 0.05, 1.35]]);
  if ((kind === 'mouse' || kind === 'cat' || kind === 'otter' || kind === 'rabbit') && pen.pixel > 9) for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(withAlpha(line, 0.8), 0.035, [mx + s * 0.42, 0.38 + k * 0.07], [mx + s * 1.12, 0.36 + k * 0.17]);
  if (kind === 'sheep') pen.form(base, (c) => {
    for (const x of [-0.34, 0, 0.34]) c.ellipse(x + dx, -0.78, 0.27, 0.27, 0, 0, TAU);
  }, 0);
}

type Mien = Mood | 'angry' | 'worried';

// ── Shapes and cloth ─────────

/** A closed outline with straight edges */
const outline = (points: readonly Dot[]) => (c: Ctx) => {
  c.moveTo(...points[0]);
  for (const point of points.slice(1)) c.lineTo(...point);
  c.closePath();
};

// ── This pattern ─────────

interface Ink {
  look: Look;
  black: string;
  paper: string;
  /** Yellow, red and blue */
  three: readonly [string, string, string];
}

interface Hero {
  suit: string;
  cape: string;
  mask: string;
  skin: string;
  hair: string;
  boots: string;
  /** 0 short, 1 bun, 2 curls, 3 bald with a beard, 4 pony tail */
  style: number;
  stout: number;
}

interface Stance {
  hands: readonly [Dot, Dot];
  feet?: readonly [Dot, Dot];
  hip?: Dot;
  neck?: Dot;
  arms?: readonly [number, number];
  mood: Mien;
  /** The cape flies to this side */
  wind?: number;
  mark?: 'star' | 'heart' | 'drop' | 'sock';
}

const starOf = (r: number, x = 0, y = 0, n = 5, inner = 0.46): Dot[] => Array.from({ length: n * 2 }, (_, i) => polar(i % 2 ? r * inner : r, -Math.PI / 2 + (i / (n * 2)) * TAU, x, y));

/** An everyday hero in slippers, thick black lines, one unit tall on y = 0 */
function drawHero(pen: Pen, { black, paper, look }: Ink, hero: Hero, { hands, feet = [[-0.13, 0], [0.13, 0]], hip = [0, -0.36], neck = [0, -0.68], arms = [1, -1], mood, wind = 0, mark = 'star' }: Stance) {
  const { suit, cape, mask, skin, hair, boots, style, stout } = hero;
  const rim = 0.034;
  // The cape, its hem swings
  pen.poly(cape, [[neck[0] - 0.12, neck[1] + 0.02], [neck[0] + 0.12, neck[1] + 0.02], [hip[0] + 0.24 + wind * 0.4, hip[1] + 0.16 - Math.abs(wind) * 0.1], [hip[0] + 0.12 + wind * 0.44, hip[1] + 0.1], [hip[0] + wind * 0.5, hip[1] + 0.22 - Math.abs(wind) * 0.12], [hip[0] - 0.12 + wind * 0.42, hip[1] + 0.12], [hip[0] - 0.24 + wind * 0.4, hip[1] + 0.2]], rim);
  for (const [i, foot] of feet.entries()) {
    const start: Dot = [hip[0] + (i ? 0.065 : -0.065) * stout, hip[1]];
    pen.limb(suit, [start, elbow(start, foot, 0.2, 0.2, i ? -1 : 1), foot], [0.075, 0.06, 0.045], rim);
    // Slippers with a pompom
    const way = i ? 1 : -1;
    pen.ball(boots, foot[0] + way * 0.04, foot[1] - 0.02, 0.105, 0.052, 0, rim * 0.8);
    pen.ball(paper, foot[0] + way * 0.09, foot[1] - 0.055, 0.033, 0.033, 0, 0.018);
  }
  pen.blob(suit, [[neck[0] - 0.12, neck[1] + 0.02], [neck[0], neck[1] - 0.03], [neck[0] + 0.12, neck[1] + 0.02], [mix(neck[0], hip[0], 0.6) + 0.13 * stout, mix(neck[1], hip[1], 0.62)], [hip[0] + 0.12 * stout, hip[1] + 0.03], [hip[0], hip[1] + 0.07], [hip[0] - 0.12 * stout, hip[1] + 0.03], [mix(neck[0], hip[0], 0.6) - 0.13 * stout, mix(neck[1], hip[1], 0.62)]], rim);
  pen.limb(cape, [[hip[0] - 0.12 * stout, hip[1] - 0.02], [hip[0] + 0.12 * stout, hip[1] - 0.02]], [0.032, 0.032], 0.02);
  const [cx, cy] = [mix(neck[0], hip[0], 0.4), mix(neck[1], hip[1], 0.4)];
  pen.ball(paper, cx, cy, 0.085, 0.08, 0, 0.02);
  if (mark === 'star') pen.poly(cape, starOf(0.06, cx, cy), 0);
  else if (mark === 'heart') pen.form(cape, (c) => {
    c.moveTo(cx, cy + 0.055);
    c.bezierCurveTo(cx - 0.11, cy - 0.03, cx - 0.04, cy - 0.08, cx, cy - 0.025);
    c.bezierCurveTo(cx + 0.04, cy - 0.08, cx + 0.11, cy - 0.03, cx, cy + 0.055);
  }, 0);
  else if (mark === 'drop') pen.blob(cape, [[cx, cy - 0.065], [cx + 0.04, cy + 0.015], [cx, cy + 0.05], [cx - 0.04, cy + 0.015]], 0);
  else pen.poly(cape, [[cx - 0.03, cy - 0.055], [cx + 0.02, cy - 0.055], [cx + 0.02, cy + 0.01], [cx + 0.055, cy + 0.03], [cx + 0.05, cy + 0.055], [cx - 0.03, cy + 0.04]], 0);
  // Head: large, with a mask over the eyes
  pen.at(neck[0], neck[1] - 0.16, 0.185, (h) => {
    if (style === 1) h.ball(hair, 0, -1.2, 0.42);
    if (style === 4) h.limb(hair, [[0.6, -0.7], [1.35, -0.5], [1.5, 0.5]], [0.34, 0.36, 0.1]);
    if (style === 2) for (let k = 0; k < 9; k++) h.ball(hair, ...polar(0.92, Math.PI * (0.92 + k * 0.145), 0, -0.1), 0.38);
    for (const s of [-1, 1]) h.ball(skin, s * 0.96, 0.12, 0.2, 0.24);
    h.ball(skin, 0, 0, 0.98, 1);
    if (style === 3) h.form(hair, (c) => {
      c.moveTo(-0.96, 0.2);
      c.bezierCurveTo(-1, 1.5, 1, 1.5, 0.96, 0.2);
      c.quadraticCurveTo(0, 0.74, -0.96, 0.2);
    });
    else h.form(hair, (c) => {
      c.moveTo(-1, 0);
      c.bezierCurveTo(-1.28, -1.5, 1.28, -1.5, 1, 0);
      c.quadraticCurveTo(0.7, -0.56, 0.1, -0.52);
      c.quadraticCurveTo(-0.7, -0.56, -1, 0);
    });
    h.form(mask, (c) => {
      c.moveTo(-1, -0.28);
      c.quadraticCurveTo(-0.4, -0.46, 0, -0.26);
      c.quadraticCurveTo(0.4, -0.46, 1, -0.28);
      c.quadraticCurveTo(1.02, 0.3, 0.46, 0.27);
      c.quadraticCurveTo(0.14, 0.24, 0, 0.08);
      c.quadraticCurveTo(-0.14, 0.24, -0.46, 0.27);
      c.quadraticCurveTo(-1.02, 0.3, -1, -0.28);
    }, 0.1);
    for (const s of [-1, 1]) {
      h.ball(paper, s * 0.44, -0.04, 0.23, 0.21, 0, 0.08);
      if (mood === 'laugh' || mood === 'shut' || mood === 'sleep') h.arc(black, 0.1, s * 0.44, 0.04, 0.12, Math.PI, TAU);
      else h.disc(black, s * 0.44 + (mood === 'worried' ? 0 : 0.05), mood === 'worried' ? 0.04 : -0.03, 0.105);
      if (mood === 'worried') h.line(black, 0.1, [s * 0.68, -0.44], [s * 0.26, -0.62]);
    }
    if (mood === 'laugh') h.form(black, (c) => {
      c.arc(0, 0.42, 0.28, 0, Math.PI);
      c.closePath();
    }, 0);
    else if (mood === 'open') h.disc(black, 0, 0.56, 0.16, 0.2);
    else if (mood === 'worried') {
      h.arc(black, 0.1, 0, 0.78, 0.24, Math.PI + 0.3, TAU - 0.3);
      h.blob(look.pale, [[0.72, 0.3], [0.86, 0.56], [0.72, 0.68], [0.6, 0.54]], 0.07);
    } else h.arc(black, 0.1, 0, 0.36, 0.27, 0.3, Math.PI - 0.3);
  }, wind * 0.06, false, 0.15);
  for (const [i, hand] of hands.entries()) {
    const start: Dot = [neck[0] + (i ? 0.11 : -0.11) * stout, neck[1] + 0.07];
    pen.limb(suit, [start, elbow(start, hand, 0.17, 0.17, arms[i]), hand], [0.052, 0.046, 0.04], rim);
    pen.ball(skin, ...hand, 0.055, 0.055, 0, rim * 0.8);
  }
}

/** A dog that can fly, but only home */
function flyingDog(pen: Pen, { black, paper, three }: Ink, fur: string) {
  const [, red] = three;
  pen.poly(red, [[0.12, -0.12], [0.08, 0.05], [-0.62, 0.14], [-0.5, 0.02], [-0.66, -0.08], [-0.5, -0.16], [-0.6, -0.28]], 0.034);
  pen.limb(fur, [[-0.24, 0.02], [-0.42, -0.04], [-0.52, -0.2]], [0.05, 0.045, 0.02], 0.034);
  for (const [x, y] of [[0.36, 0.12], [0.38, 0.22]]) pen.limb(fur, [[0.12, 0.06], [x, y]], [0.06, 0.045], 0.034);
  for (const [x, y] of [[-0.44, 0.14], [-0.4, 0.24]]) pen.limb(fur, [[-0.16, 0.06], [x, y]], [0.06, 0.04], 0.034);
  pen.blob(fur, [[-0.26, -0.06], [0, -0.13], [0.2, -0.12], [0.22, 0.06], [0, 0.14], [-0.24, 0.1]], 0.034);
  pen.at(0.3, -0.2, 0.19, (h) => {
    h.ball(fur, 0, 0, 1, 0.94);
    h.box(paper, 0.2, -0.02, 1.15, 0.68, 0.34);
    h.ball(black, 1.28, 0.08, 0.2, 0.17);
    h.curve(black, 0.1, [[0.5, 0.5], [0.8, 0.62], [1.15, 0.46]]);
    h.box(red, -0.62, -0.42, 1.5, 0.52, 0.25);
    for (const x of [0.02, 0.56]) {
      h.ball(paper, x, -0.16, 0.2, 0.2, 0, 0.07);
      h.disc(black, x + 0.06, -0.15, 0.1);
    }
    h.limb(fur, [[-0.4, -0.7], [-1.1, -0.72], [-1.5, -0.3]], [0.24, 0.3, 0.2]);
  }, 0, false, 0.15);
}

/** A small car, held up or parked; its wheels stand on y = 0 */
function car(pen: Pen, color: string, glass: string, black: string, paper: string) {
  pen.form(color, (c) => {
    c.moveTo(-0.36, -0.08);
    c.lineTo(-0.36, -0.22);
    c.quadraticCurveTo(-0.24, -0.26, -0.2, -0.4);
    c.lineTo(0.12, -0.4);
    c.quadraticCurveTo(0.2, -0.26, 0.36, -0.22);
    c.lineTo(0.36, -0.08);
    c.closePath();
  }, 0.034);
  pen.poly(glass, [[-0.17, -0.24], [-0.14, -0.35], [-0.04, -0.35], [-0.04, -0.24]], 0.02);
  pen.poly(glass, [[0.0, -0.24], [0.0, -0.35], [0.1, -0.35], [0.17, -0.24]], 0.02);
  for (const x of [-0.2, 0.2]) {
    pen.ball(black, x, -0.07, 0.085, 0.085, 0, 0);
    pen.disc(paper, x, -0.07, 0.035);
  }
}

// scheme-mode: semantic
export const comicDotSuperheroes: PatternGenerator = {
  name: 'comic-dot-superheroes',
  displayName: 'Comic Dot Superheroes',
  description:
    'The heroes of the street have small powers. One can open every jar, one always finds a parking space, a dog flies but only home, and the villain has taken the last biscuit and feels terrible.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const panelSize = getParam(options, paramDefs, 'panelSize');
    const dotScreen = getParam(options, paramDefs, 'dotScreen');
    const heroes = getParam(options, paramDefs, 'heroes');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.335 * panelSize, 80);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.03);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, 11);
    const tints = deckOf(rand, 3);
    const [shiftX, shiftY] = rolls(forkRand(rand), 2);

    const black = lerpColor(ink, '#000000', single ? 0 : 0.35);
    const paper = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const inks: Ink = {
      look, black, paper,
      three: single ? [lerpColor(ink, pale, 0.84), lerpColor(ink, pale, 0.4), lerpColor(ink, pale, 0.6)] : [near(look, 48, 0.8), near(look, 4, 0.5), near(look, 212, 0.5)],
    };
    const { three } = inks;
    const [yellow, red, blue] = three;
    const gutter = night ? lerpColor(bg, pale, 0.06) : paper;

    const row = 1.4;
    const cell = 1.3;
    const [sx, sy] = [shiftX * cell, shiftY * row];
    pen.flat(gutter, -hx, -hy, hx * 2, hy * 2);
    // The slanted walls between two panels, shared by both neighbours
    const wall = (i: number, j: number): [number, number] => {
      const own = rolls(place(i, j, 40), 2);
      const x = sx + i * cell + wrap(j, 2) * 0.5 + (own[0] - 0.5) * 0.2;
      const lean = (own[1] < 0.5 ? -1 : 1) * (0.07 + own[1] * 0.06);
      return [x + lean, x - lean];
    };
    for (const j of span(-hy, hy, row, sy, 1)) for (const i of span(-hx, hx, cell, sx, 2)) {
      const [top, low] = [sy + j * row, sy + (j + 1) * row - 0.075];
      const [a, b, c2, d] = [...wall(i, j), ...wall(i + 1, j)];
      const x = (a + b + c2 + d) / 4;
      if (!see(x, (top + low) / 2, 1.05)) continue;
      const own = rolls(place(i, j), 12);
      const what = dealt(deck, i + j * 4);
      const tilt = (own[0] - 0.5) * 0.1;
      const gap = 0.036;
      const frame: Dot[] = [[a + gap, top + tilt], [c2 - gap, top - tilt], [d - gap, low - tilt], [b + gap, low + tilt]];
      const n = dealt(tints, i + j);
      const ground = what === 5 ? blue : three[n];
      const base = light(look, ground, 0.62);
      const s = own[1] < 0.5 ? -1 : 1;
      const [cx, cy] = [x, (top + low) / 2 - 0.06];
      pen.clip(outline(frame), () => {
        pen.poly(base, frame, 0);
        // Coarse dots that grow to the lower corner; they drop out when they get too small
        const step = Math.max(0.115, 5.4 / pen.pixel) / dotScreen;
        const [cols, rows] = [Math.ceil(1.7 / step), Math.ceil(1.6 / (step * 0.87))];
        const rays = own[2] < 0.42;
        if (rays) for (let k = 0; k < 14; k++) {
          const angle = (k / 14) * TAU + own[3];
          pen.facet(k % 2 ? paper : ground, [cx, cy], polar(1.6, angle, cx, cy), polar(1.6, angle + TAU / 28 + 0.04, cx, cy));
        }
        pen.ctx.fillStyle = ground;
        pen.ctx.beginPath();
        for (let q = 0; q < rows; q++) for (let p = 0; p < cols; p++) {
          const [px, py] = [x - 0.85 + (p + (q % 2) * 0.5) * step, top - 0.06 + q * step * 0.87];
          const t = Math.max(0, Math.min(1, 0.5 + (py - cy) * 0.62 + (px - cx) * 0.3 * s));
          const r = step * (0.14 + t * 0.4);
          if (r * pen.pixel < 0.8) continue;
          pen.ctx.moveTo(px + r, py);
          pen.ctx.arc(px, py, r, 0, TAU);
        }
        if (!rays) pen.ctx.fill();
        else {
          // On rays the screen only rims the panel
          pen.ctx.save();
          pen.ctx.clip();
          pen.disc(withAlpha(ground, 0), cx, cy, 0.1);
          pen.flat(ground, x - 1, low - 0.36, 2, 0.5);
          pen.ctx.restore();
        }
        // A burst without a word behind the hero
        const burst = Array.from({ length: 26 }, (_, k): Dot => polar(k % 2 ? 0.43 : 0.56 + ((k * 7) % 5) * 0.022, (k / 26) * TAU + own[4], cx, cy - 0.04));
        pen.poly(black, burst.map(([px, py]): Dot => [px + 0.035, py + 0.04]), 0);
        pen.poly(what === 9 ? light(look, blue, 0.5) : rays ? light(look, ground, 0.72) : paper, burst, 0.034);
        const floor = low - 0.12;
        if (own[5] < heroes) {
          const color = (k: number) => three[wrap(n + k, 3)];
          const hero: Hero = {
            suit: color(1), cape: color(2), mask: what === 9 ? black : color(2), boots: color(0),
            skin: pick(look.skins, own[6]), hair: pick(look.hairs, own[7]), style: Math.floor(own[8] * 5), stout: 0.95 + own[9] ** 2 * 0.5,
          };
          hero.hair = distinct(hero.skin, [hero.hair, ...look.hairs, black], 60);
          const act = (stance: Stance, change: Partial<Hero> = {}, dx = 0, size = 1.02, before?: (p: Pen) => void, after?: (p: Pen) => void, flip = s < 0) => pen.at(cx, floor, size, (p) => {
            before?.(p);
            p.at(dx, 0, 1, (q) => drawHero(q, inks, { ...hero, ...change }, stance));
            after?.(p);
          }, 0, flip);
          if (what === 0) act({ hands: [[-0.1, -0.52], [0.16, -0.78]], arms: [1, -1], mood: 'laugh', wind: -0.6 }, { style: 1 }, -0.12, 1.02, undefined, (p) => {
            // Opens every jar
            p.box(paper, 0.0, -0.62, 0.3, 0.36, 0.05, 0.034);
            for (const [px, py] of [[0.07, -0.5], [0.16, -0.55], [0.23, -0.47], [0.1, -0.38], [0.2, -0.35]]) p.ball(red, px, py, 0.045, 0.045, 0, 0.014);
            p.box(yellow, 0.02, -0.98, 0.28, 0.09, 0.02, 0.034);
            for (const k of [-1, 0, 1]) p.line(black, 0.03, [0.16 + k * 0.12, -0.86], [0.16 + k * 0.17, -0.75]);
            p.ball(hero.skin, -0.02, -0.46, 0.055, 0.055, 0, 0.026);
          });
          else if (what === 1) act({ hands: [[-0.23, -0.98], [0.23, -0.98]], arms: [-1, 1], mood: 'smile', wind: 0.5 }, {}, 0, 0.88, undefined, (p) => p.at(0, -1.0, 0.92, (q) => car(q, color(0) === base ? red : yellow, light(look, blue, 0.6), black, paper)));
          else if (what === 2) {
            // Flies, but only home
            pen.at(cx + s * 0.34, floor + 0.05, 1, (p) => {
              p.poly(yellow, [[-0.26, -0.3], [0.26, -0.3], [0.26, 0], [-0.26, 0]], 0.034);
              p.form(black, (c) => {
                c.arc(0, -0.13, 0.12, Math.PI, TAU);
                c.lineTo(0.12, 0);
                c.lineTo(-0.12, 0);
                c.closePath();
              }, 0);
              p.poly(red, [[-0.35, -0.27], [0, -0.56], [0.35, -0.27]], 0.034);
            });
            pen.at(cx - s * 0.1, cy - 0.12, 1.02, (p) => {
              for (const y of [-0.1, 0.04, 0.18]) p.line(black, 0.03, [-0.72, y - 0.1], [-0.95, y - 0.16]);
              flyingDog(p, inks, near(look, 30, 0.62));
            }, 0.22 * s, s < 0);
          } else if (what === 9) act({ hands: [[-0.08, -0.42], [0.12, -0.46]], mood: 'worried', mark: 'drop', feet: [[-0.1, 0], [0.1, 0]] }, { suit: blue, cape: black, style: 0 }, -0.06, 1.02, undefined, (p) => {
            // The last biscuit, one bite is gone
            p.ball(yellow, 0.08, -0.4, 0.13, 0.125, 0, 0.034);
            for (const [px, py] of [[0.03, -0.44], [0.12, -0.36], [0.06, -0.34]]) p.disc(black, px, py, 0.02);
            p.box(red, 0.34, -0.2, 0.26, 0.2, 0.02, 0.034);
            p.poly(paper, [[0.32, -0.2], [0.62, -0.2], [0.68, -0.34], [0.4, -0.36]], 0.034);
            for (const [px, py] of [[0.2, -0.04], [0.26, -0.08], [0.16, -0.1]]) p.disc(yellow, px, py, 0.02);
          });
          else if (what === 3) act({ hands: [[-0.28, -0.5], [0.2, -0.86]], arms: [-1, 1], mood: 'smile', wind: -0.7, mark: 'drop' }, {}, -0.06, 1.02, undefined, (p) => {
            // Always has the umbrella
            p.line(black, 0.04, [0.14, -0.7], [0.18, -1.12]);
            p.form(red, (c) => {
              c.moveTo(-0.3, -0.98);
              c.bezierCurveTo(-0.22, -1.4, 0.54, -1.4, 0.62, -0.98);
              for (const k of [0, 1, 2, 3]) c.quadraticCurveTo(0.505 - k * 0.23, -1.09, 0.39 - k * 0.23, -0.98);
            }, 0.034);
            for (const [px, py] of [[-0.5, -0.9], [0.62, -0.78], [0.5, -0.5], [-0.46, -0.6]]) p.blob(blue, [[px, py - 0.07], [px + 0.04, py + 0.02], [px, py + 0.06], [px - 0.04, py + 0.02]], 0.022);
          });
          else if (what === 4) act({ hands: [[-0.24, -0.86], [0.26, -0.7]], arms: [-1, 1], mood: 'laugh', wind: 0.6, mark: 'sock' }, {}, 0, 1.02, undefined, (p) => {
            // Finds the second sock
            for (const [px, py, turn] of [[-0.26, -0.92, 0.2], [0.3, -0.76, -0.25]]) p.at(px, py, 1, (q) => {
              const sock: Dot[] = [[-0.06, -0.1], [0.08, -0.1], [0.08, 0.14], [0.2, 0.2], [0.17, 0.3], [-0.02, 0.27], [-0.06, 0.18]];
              q.poly(paper, sock, 0.034);
              q.clip(outline(sock), () => {
                for (const y of [-0.05, 0.05, 0.15]) q.flat(red, -0.1, y, 0.3, 0.045);
              });
            }, turn);
          });
          else if (what === 5) act({ hands: [[-0.26, -0.44], [0.19, -0.62]], mood: 'shut', mark: 'heart', wind: -0.3 }, { suit: yellow, cape: red, style: 1 }, -0.1, 1.02, undefined, (p) => {
            // Keeps every tea hot
            p.at(0.32, -0.5, 1, (q) => {
              q.arc(black, 0.075, 0.19, -0.12, 0.07, -1.4, 1.5);
              q.form(paper, (c) => {
                c.moveTo(-0.17, -0.24);
                c.lineTo(0.17, -0.24);
                c.quadraticCurveTo(0.16, 0, 0, 0);
                c.quadraticCurveTo(-0.16, 0, -0.17, -0.24);
              }, 0.034);
              q.flat(red, -0.15, -0.17, 0.3, 0.05);
              for (const e of [-0.08, 0.06]) q.curve(black, 0.034, [[e, -0.31], [e + 0.05, -0.4], [e - 0.03, -0.49], [e + 0.03, -0.58]]);
            });
          });
          else if (what === 6) act({ hands: [[-0.18, -0.52], [0.18, -0.52]], arms: [1, -1], mood: 'smile', wind: 0.6, mark: 'heart' }, { style: 3 }, 0, 1.02, undefined, (p) => {
            // Talks cats out of trees
            const coat = coatOf(look, 'cat', hero.suit);
            p.ball(coat.base, 0, -0.42, 0.17, 0.14, 0, 0.034);
            p.limb(coat.base, [[0.13, -0.38], [0.3, -0.4], [0.34, -0.56]], [0.035, 0.035, 0.02], 0.03);
            p.at(-0.03, -0.56, 0.135, (h) => beastHead(h, coat, 'shut'), 0, false, 0.17);
            for (const e of [-1, 1]) p.ball(hero.skin, e * 0.17, -0.42, 0.055, 0.055, 0, 0.026);
          });
          else if (what === 7) act({ hands: [[-0.3, -0.62], [0.26, -0.84]], arms: [-1, 1], mood: 'open', wind: -0.7 }, {}, -0.1, 1.02, undefined, (p) => {
            // The toast never lands on the butter side
            p.at(0.36, -0.98, 1, (q) => {
              const slice: Dot[] = [[-0.15, 0.14], [-0.15, -0.06], [-0.18, -0.13], [-0.08, -0.18], [0.08, -0.18], [0.18, -0.13], [0.15, -0.06], [0.15, 0.14]];
              q.poly(near(look, 32, 0.56), slice, 0.034);
              q.poly(yellow, slice.map(([px, py]): Dot => [px * 0.7, py * 0.7]), 0.012);
            }, 0.4);
            for (const k of [0, 1, 2]) p.arc(black, 0.026, 0.36, -0.94, 0.28 + k * 0.001, 0.4 + k * 2.1, 1.2 + k * 2.1);
          });
          else if (what === 8) act({ hands: [[-0.3, -0.4], [0.24, -0.66]], mood: 'smile', wind: -0.5, mark: 'drop' }, { style: 2 }, -0.12, 1.02, undefined, (p) => {
            // Even the oldest pot plant stands up again
            p.at(0.24, -0.66, 1, (q) => {
              q.box(blue, -0.02, -0.12, 0.2, 0.17, 0.03, 0.034);
              q.limb(blue, [[0.17, -0.04], [0.28, -0.14]], [0.022, 0.03], 0.028);
              for (const k of [0, 1, 2]) q.disc(blue, 0.32 + k * 0.03, -0.06 + k * 0.08, 0.02);
            });
            p.box(red, 0.32, -0.18, 0.24, 0.18, [0.01, 0.01, 0.05, 0.05], 0.034);
            const green = near(look, 135, 0.45);
            p.limb(green, [[0.44, -0.18], [0.44, -0.4]], [0.02, 0.018], 0.028);
            for (const e of [-1, 1]) p.blob(green, [[0.44, -0.24], [0.44 + e * 0.1, -0.36], [0.44 + e * 0.17, -0.3], [0.44 + e * 0.08, -0.22]], 0.028);
            p.ball(yellow, 0.44, -0.46, 0.075, 0.075, 0, 0.03);
          });
          else act({ hip: [0, -0.46], neck: [0.02, -0.78], hands: [[-0.2, -0.46], [0.3, -1.12]], arms: [1, 1], feet: [[-0.2, -0.12], [0.14, -0.22]], mood: 'laugh', wind: -0.8 }, {}, 0, 1, (p) => {
            // Jumps over any puddle
            p.ball(blue, 0, 0.0, 0.42, 0.075, 0, 0.034);
            for (const e of [-1, 1]) p.blob(blue, [[e * 0.4, -0.16], [e * 0.44, -0.09], [e * 0.4, -0.05], [e * 0.36, -0.09]], 0.022);
          });
        } else pen.at(cx, cy - 0.04, 1, (p) => {
          // Off duty: the mask and the slippers wait
          const color = three[wrap(n + 1, 3)];
          for (const e of [-1, 1]) {
            p.limb(three[wrap(n + 2, 3)], [[e * 0.26, -0.12], [e * 0.36, -0.02], [e * 0.33, 0.14]], [0.03, 0.035, 0.02], 0.03);
            p.at(e * 0.13, 0.27, 1, (q) => {
              q.ball(color, 0, 0, 0.12, 0.07, 0, 0.032);
              q.ball(paper, e * 0.05, -0.05, 0.045, 0.045, 0, 0.022);
            });
          }
          p.form(color, (c) => {
            c.moveTo(-0.3, -0.2);
            c.quadraticCurveTo(-0.12, -0.27, 0, -0.18);
            c.quadraticCurveTo(0.12, -0.27, 0.3, -0.2);
            c.quadraticCurveTo(0.3, 0.06, 0.13, 0.05);
            c.quadraticCurveTo(0.04, 0.04, 0, -0.03);
            c.quadraticCurveTo(-0.04, 0.04, -0.13, 0.05);
            c.quadraticCurveTo(-0.3, 0.06, -0.3, -0.2);
          }, 0.034);
          for (const e of [-1, 1]) p.ball(paper, e * 0.14, -0.09, 0.075, 0.06, 0, 0.022);
        });
      });
      // The thick frame comes last
      pen.ctx.lineJoin = 'miter';
      pen.stroke(black, 0.05, outline(frame));
    }
    ctx.restore();
  },
};
