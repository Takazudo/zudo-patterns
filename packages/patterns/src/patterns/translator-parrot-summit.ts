import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'balloonSize', label: 'Balloon Size', min: 0.85, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'signKinds', label: 'Sign Kinds', min: 4, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'delegates', label: 'Delegates', min: 0.7, max: 1, step: 0.05, defaultValue: 1 },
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

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

// ── The plane ─────────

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

// ── Animals on two legs, one unit tall, standing on y = 0 ─────────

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

/** A heart about its middle, one unit to each side */
const heart = (x: number, y: number, r: number) => (c: Ctx) => {
  c.moveTo(x, y + r * 0.9);
  c.bezierCurveTo(x - r * 1.5, y - r * 0.1, x - r * 0.8, y - r * 1.1, x, y - r * 0.4);
  c.bezierCurveTo(x + r * 0.8, y - r * 1.1, x + r * 1.5, y - r * 0.1, x, y + r * 0.9);
};

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

type BalloonForm = 'oval' | 'box' | 'cloud' | 'burst' | 'wavy' | 'cut' | 'drop' | 'whisper' | 'thought' | 'tilted';

const balloonTrace = (form: BalloonForm, w: number, h: number) => (c: Ctx) => {
  const [a, b] = [w / 2, h / 2];
  if (form === 'box') c.roundRect(-a, -b, w, h, Math.min(a, b) * 0.36);
  else if (form === 'cut') {
    const k = Math.min(a, b) * 0.4;
    for (const [x, y] of [[-a + k, -b], [a - k, -b], [a, -b + k], [a, b - k], [a - k, b], [-a + k, b], [-a, b - k], [-a, -b + k]]) c.lineTo(x, y);
    c.closePath();
  } else if (form === 'tilted') {
    for (const [x, y] of [[-a * 0.9, -b * 0.86], [a * 0.98, -b], [a * 0.86, b * 0.96], [-a, b * 0.8]]) c.lineTo(x, y);
    c.closePath();
  } else if (form === 'burst') {
    for (let i = 0; i < 28; i++) {
      const [x, y] = polar(i % 2 ? 0.8 : i % 4 ? 1 : 1.14, (i / 28) * TAU + 0.1);
      c.lineTo(x * a, y * b);
    }
    c.closePath();
  } else if (form === 'cloud' || form === 'thought') {
    const count = 9;
    for (let i = 0; i < count; i++) {
      const [x, y] = polar(0.8, (i / count) * TAU);
      const from = (i / count) * TAU;
      c.ellipse(x * a, y * b, a * 0.34, b * 0.34, 0, from - 1.35, from + 1.35);
    }
    c.closePath();
  } else if (form === 'wavy') {
    for (let i = 0; i <= 60; i++) {
      const [x, y] = polar(0.95 + Math.sin((i / 60) * TAU * 10) * 0.055, (i / 60) * TAU);
      c.lineTo(x * a, y * b);
    }
    c.closePath();
  } else if (form === 'drop') {
    c.moveTo(-a, b * 0.1);
    c.bezierCurveTo(-a, -b * 1.2, a * 0.7, -b * 1.25, a, -b * 0.3);
    c.bezierCurveTo(a * 1.1, b * 0.8, -a * 0.8, b * 1.4, -a, b * 0.1);
    c.closePath();
  } else c.ellipse(0, 0, a, b, 0, 0, TAU);
};
type Area = readonly [number, number, number, number];
function balloon(pen: Pen, form: BalloonForm, [x, y, w, h]: Area, tip: Dot, fill: string, line: string, picture: (pen: Pen) => void, bow = 0.12) {
  const { ctx, pixel } = pen;
  const width = Math.max(pen.rim * 1.35, 0.9 / pixel);
  const [dx, dy] = [tip[0] - x, tip[1] - y];
  const far = Math.hypot(dx, dy) || 1;
  const [nx, ny] = [-dy / far, dx / far];
  const body = balloonTrace(form, w, h);
  const root = Math.min(w, h) * 0.13;
  // The tail leaves the balloon near its rim
  const start = Math.min(0.8, (0.36 * Math.hypot((w * dx) / far, (h * dy) / far)) / far);
  const [sx, sy] = [x + dx * start, y + dy * start];
  const [mx, my] = [mix(sx, tip[0], 0.5) + nx * bow, mix(sy, tip[1], 0.5) + ny * bow];
  const tail = () => {
    ctx.beginPath();
    ctx.moveTo(sx + nx * root, sy + ny * root);
    ctx.quadraticCurveTo(mx + nx * root * 0.5, my + ny * root * 0.5, tip[0], tip[1]);
    ctx.quadraticCurveTo(mx - nx * root * 0.5, my - ny * root * 0.5, sx - nx * root, sy - ny * root);
    ctx.closePath();
  };
  const outline = () => {
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    body(ctx);
    ctx.restore();
  };
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = line;
  ctx.fillStyle = fill;
  ctx.lineWidth = width * 2;
  if (form === 'thought' || form === 'whisper') {
    outline();
    if (form === 'whisper') {
      ctx.fill();
      ctx.setLineDash([0.06, 0.055]);
      ctx.lineWidth = width * 1.3;
      ctx.stroke();
      ctx.setLineDash([]);
    } else {
      ctx.stroke();
      ctx.fill();
    }
    for (const [t, r] of [[0.32, 0.05], [0.64, 0.036], [0.92, 0.024]]) {
      const u = 1 - t;
      const [bx, by] = [mix(x + dx * start * 1.4, tip[0], t) + nx * bow * 2 * t * u, mix(y + dy * start * 1.4, tip[1], t) + ny * bow * 2 * t * u];
      pen.form(fill, (c) => c.arc(bx, by, r, 0, TAU), width * 2, line);
    }
  } else {
    tail();
    ctx.stroke();
    outline();
    ctx.stroke();
    ctx.fill();
    tail();
    ctx.fill();
  }
  pen.at(x, y, Math.min(w * 0.72, h) * 0.38, picture, 0, false, 0.05);
}
function snailShell(pen: Pen, shell: string, mark: string, style: number) {
  const { look } = pen;
  const spiral = (width: number, color: string) => pen.stroke(color, width, (c) => {
    for (let i = 0; i <= 36; i++) c.lineTo(...polar(0.94 * (1 - i / 39), 0.9 + (i / 36) * TAU * 2, 0.02, 0.02));
  });
  pen.ball(shell, 0, 0, 1);
  pen.clip((c) => c.arc(0, 0, 1, 0, TAU), () => {
    const way = wrap(style, 8);
    if (way === 0) spiral(0.22, mark);
    else if (way === 1) for (let i = 0; i < 12; i++) pen.limb(mark, [polar(0.15, (i / 12) * TAU), polar(0.6, (i / 12) * TAU + 0.25), polar(1.05, (i / 12) * TAU + 0.35)], [0.02, 0.07, 0.13], 0);
    else if (way === 2) for (let i = 0; i < 9; i++) pen.disc(mark, ...polar(0.72, (i / 9) * TAU), 0.14);
    else if (way === 3) for (const r of [0.86, 0.5]) pen.stroke(mark, 0.12, (c) => {
      for (let i = 0; i <= 28; i++) c.lineTo(...polar(r + (i % 2 ? 0.1 : -0.1), (i / 28) * TAU));
    });
    else if (way === 4) for (let i = 0; i < 8; i++) pen.facet(mark, [0, 0], polar(1.2, (i / 8) * TAU), polar(1.2, ((i + 0.5) / 8) * TAU));
    else if (way === 5) for (const x of [-0.75, -0.25, 0.25, 0.75]) pen.line(mark, 0.16, [x, -1], [x, 1]);
    else if (way === 6) for (const r of [0.96, 0.66, 0.36]) pen.arc(mark, 0.13, 0, 0, r, 0, TAU);
    else for (let i = 0; i < 16; i++) if ((i + Math.floor(i / 4)) % 2) pen.flat(mark, -1 + (i % 4) * 0.5, -1 + Math.floor(i / 4) * 0.5, 0.5, 0.5);
    if (way) spiral(0.08, deep(look, shell, 0.72));
    pen.arc(withAlpha(look.pale, 0.5), 0.09, 0, 0, 0.8, Math.PI * 1.05, Math.PI * 1.45);
  });
}
function drawSnail(pen: Pen, skin: string, shell: string, mark: string, style: number, mood: 'awake' | 'sleep' = 'awake', more?: (pen: Pen) => void) {
  const { look } = pen;
  const line = distinct(skin, [look.ink, look.pale], 90);
  for (const [x, k] of [[0.36, -0.06], [0.44, 0.08]] as const) {
    pen.limb(skin, [[x, -0.36], [x + k * 0.5, -0.5], [x + k + 0.02, -0.6]], [0.026, 0.02, 0.018]);
    pen.ball(skin, x + k + 0.02, -0.61, 0.036);
    pen.disc(line, x + k + 0.03, -0.615, 0.018);
  }
  pen.blob(skin, [[-0.58, 0], [-0.4, -0.07], [-0.1, -0.13], [0.14, -0.16], [0.27, -0.36], [0.4, -0.43], [0.53, -0.34], [0.5, -0.16], [0.38, 0], [0, 0.005]]);
  pen.at(-0.1, -0.35, 0.32, (s) => snailShell(s, shell, mark, style));
  if (mood === 'sleep') pen.arc(line, 0.018, 0.44, -0.3, 0.03, 0.2, Math.PI - 0.2);
  pen.arc(line, 0.018, 0.455, -0.265, 0.045, 0.15, 2.2);
  more?.(pen);
}

/** The strong tones of a picture, with a grey step for each when there is one colour only */
interface Tones {
  line: string;
  white: string;
  red: string;
  gold: string;
  blue: string;
  green: string;
  plum: string;
  coral: string;
  bright: readonly string[];
}
function tonesOf(look: Look): Tones {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const [red, gold, blue, green, plum, coral] = single
    ? [by(0.45), by(0.86), by(0.3), by(0.6), by(0.38), by(0.74)]
    : [near(look, 4, 0.5), near(look, 44, 0.7), near(look, 210, 0.42), near(look, 155, 0.48), near(look, 300, 0.44), near(look, 18, 0.66)];
  return {
    line: lerpColor(ink, single ? ink : near(look, 230, 0.2), 0.25),
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.45),
    red, gold, blue, green, plum, coral,
    bright: [red, gold, blue, coral, green, plum],
  };
}
const starDots = (x: number, y: number, r: number, points = 5, inner = 0.45, turn = 0): Dot[] => Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, (i / points) * Math.PI - Math.PI / 2 + turn, x, y));

/** A small friendly face for things: eyes, cheeks and a mouth around (x, y) */
function thingFace(pen: Pen, on: string, x: number, y: number, size: number, mood: 'smile' | 'laugh' | 'sleep' | 'open' | 'wink' | 'cross' = 'smile') {
  const { look } = pen;
  const line = distinct(on, [look.ink, look.pale], 90);
  for (const s of [-1, 1]) {
    const ex = x + s * size * 0.42;
    if (mood === 'laugh') pen.arc(line, size * 0.11, ex, y + size * 0.08, size * 0.15, Math.PI * 1.1, TAU - 0.3);
    else if (mood === 'sleep') pen.arc(line, size * 0.11, ex, y - size * 0.06, size * 0.15, 0.3, Math.PI - 0.3);
    else if (mood === 'wink' && s > 0) pen.line(line, size * 0.11, [ex - size * 0.14, y], [ex + size * 0.14, y - size * 0.03]);
    else pen.disc(line, ex, y, size * 0.11, size * 0.14);
    if (mood === 'cross') pen.line(line, size * 0.1, [ex - s * size * 0.2, y - size * 0.18], [ex + s * size * 0.16, y - size * 0.32]);
    pen.disc(withAlpha(look.single ? look.ink : near(look, 5, 0.6), look.single ? 0.2 : 0.55), x + s * size * 0.72, y + size * 0.26, size * 0.15, size * 0.1);
  }
  if (mood === 'laugh') pen.form(line, (c) => {
    c.moveTo(x - size * 0.2, y + size * 0.2);
    c.quadraticCurveTo(x, y + size * 0.26, x + size * 0.2, y + size * 0.2);
    c.quadraticCurveTo(x, y + size * 0.62, x - size * 0.2, y + size * 0.2);
  }, 0);
  else if (mood === 'open') pen.disc(line, x, y + size * 0.34, size * 0.11, size * 0.14);
  else if (mood === 'cross') pen.arc(line, size * 0.1, x, y + size * 0.48, size * 0.16, Math.PI * 1.2, Math.PI * 1.8);
  else pen.arc(line, size * 0.1, x, y + size * 0.14, size * 0.18, 0.2 * Math.PI, 0.8 * Math.PI);
}

// ── What is said, and what arrives. Each picture is about two units wide. ─────────

function picture(pen: Pen, kind: number, { line, white, red, gold, blue, green, plum, coral }: Tones) {
  const { look } = pen;
  const wood = lerpColor(gold, line, 0.45);
  if (kind === 0) {
    // Honey
    pen.blob(wood, [[-0.5, -0.5], [0.5, -0.5], [0.82, 0.1], [0.56, 0.86], [-0.56, 0.86], [-0.82, 0.1]]);
    pen.form(gold, (c) => {
      c.moveTo(-0.62, -0.62);
      c.lineTo(0.62, -0.62);
      c.lineTo(0.66, -0.16);
      c.quadraticCurveTo(0.5, 0.34, 0.36, -0.1);
      c.quadraticCurveTo(0.2, 0.0, 0.1, 0.26);
      c.quadraticCurveTo(-0.08, 0.6, -0.2, -0.04);
      c.quadraticCurveTo(-0.5, 0.1, -0.66, -0.16);
      c.closePath();
    });
    pen.limb(lerpColor(gold, white, 0.4), [[0.1, -0.7], [0.5, -1.15]], [0.07, 0.07]);
  } else if (kind === 1) {
    // War, or at least a boxing glove
    pen.blob(red, [[-0.5, -0.1], [-0.44, -0.8], [0.2, -0.96], [0.72, -0.6], [0.66, 0.06], [0.3, 0.34], [-0.36, 0.36]]);
    pen.blob(red, [[-0.42, -0.26], [-0.86, -0.36], [-0.9, 0.02], [-0.5, 0.26], [-0.2, 0.1]]);
    pen.box(white, -0.44, 0.34, 0.84, 0.46, 0.1);
    pen.line(line, 0.09, [-0.2, 0.46], [0.16, 0.68]);
    pen.line(line, 0.09, [0.16, 0.46], [-0.2, 0.68]);
  } else if (kind === 2) {
    pen.form(coral, heart(0, 0, 0.86));
    pen.arc(white, 0.12, -0.32, -0.26, 0.26, Math.PI * 1.05, Math.PI * 1.55);
  } else if (kind === 3) {
    pen.poly(blue, [[-0.4, 0], [-1, -0.46], [-0.84, 0], [-1, 0.46]]);
    pen.blob(blue, [[0.95, 0], [0.4, -0.5], [-0.5, -0.12], [-0.5, 0.12], [0.4, 0.5]]);
    pen.disc(white, 0.5, -0.1, 0.13);
    pen.arc(white, 0.08, 0.05, 0, 0.3, -0.9, 0.9);
  } else if (kind === 4) {
    // A cactus in a pot
    pen.limb(green, [[-0.1, -0.05], [-0.62, -0.05], [-0.62, -0.5]], [0.15, 0.15, 0.15]);
    pen.limb(green, [[0.1, 0.15], [0.62, 0.15], [0.62, -0.32]], [0.15, 0.15, 0.15]);
    pen.box(green, -0.26, -0.98, 0.52, 1.5, 0.26);
    for (const y of [-0.66, -0.3, 0.06]) pen.line(white, 0.07, [-0.08, y], [0.08, y + 0.1]);
    pen.poly(coral, [[-0.5, 0.42], [0.5, 0.42], [0.36, 0.96], [-0.36, 0.96]]);
  } else if (kind === 5) {
    pen.poly(gold, starDots(0, 0, 1, 11, 0.7));
    thingFace(pen, gold, 0, -0.04, 0.6, 'smile');
  } else if (kind === 6) {
    pen.form(lerpColor(blue, white, 0.45), (c) => {
      c.arc(-0.45, -0.18, 0.4, Math.PI * 0.5, Math.PI * 1.45);
      c.arc(0, -0.45, 0.44, Math.PI * 1.1, Math.PI * 1.85);
      c.arc(0.5, -0.16, 0.38, Math.PI * 1.5, Math.PI * 0.5);
      c.closePath();
    });
    for (const x of [-0.5, 0, 0.5]) pen.line(blue, 0.14, [x + 0.06, 0.46], [x - 0.1, 0.84]);
  } else if (kind === 7) {
    // A sock
    const sock: Dot[] = [[-0.4, -0.94], [0.28, -0.94], [0.26, 0.04], [0.72, 0.4], [0.7, 0.84], [0.1, 0.86], [-0.4, 0.4]];
    pen.form(plum, (c) => traceSmooth(c, sock));
    pen.clip((c) => traceSmooth(c, sock), () => {
      for (const y of [-0.62, -0.26, 0.1]) pen.flat(gold, -1, y, 2, 0.16);
    });
  } else if (kind === 8) {
    // An acorn
    pen.blob(gold, [[-0.56, -0.1], [0.56, -0.1], [0.42, 0.52], [0, 0.96], [-0.42, 0.52]]);
    pen.form(wood, (c) => {
      c.moveTo(-0.72, -0.08);
      c.bezierCurveTo(-0.7, -0.9, 0.7, -0.9, 0.72, -0.08);
      c.closePath();
    });
    pen.line(wood, 0.14, [0, -0.7], [0.1, -1]);
  } else if (kind === 9) {
    // Tea
    pen.stroke(white, 0.14, (c) => c.arc(0.66, 0.06, 0.3, -1.6, 1.8));
    pen.form(white, (c) => {
      c.moveTo(-0.72, -0.34);
      c.lineTo(0.72, -0.34);
      c.quadraticCurveTo(0.66, 0.66, 0.2, 0.7);
      c.lineTo(-0.2, 0.7);
      c.quadraticCurveTo(-0.66, 0.66, -0.72, -0.34);
    });
    pen.ball(red, 0, 0.12, 0.2);
    for (const x of [-0.26, 0.2]) pen.curve(blue, 0.09, [[x, -0.5], [x + 0.12, -0.7], [x - 0.04, -0.88], [x + 0.08, -1.06]]);
  } else if (kind === 10) {
    // A ghost
    pen.form(white, (c) => {
      c.moveTo(-0.66, 0.9);
      c.lineTo(-0.62, -0.2);
      c.bezierCurveTo(-0.6, -1.2, 0.6, -1.2, 0.62, -0.2);
      c.lineTo(0.66, 0.9);
      for (const x of [0.33, 0, -0.33]) c.quadraticCurveTo(x + 0.16, 0.5, x, 0.86);
      c.quadraticCurveTo(-0.5, 0.52, -0.66, 0.9);
    });
    thingFace(pen, white, 0, -0.24, 0.66, 'open');
  } else {
    // An umbrella
    pen.curve(line, 0.11, [[0, -0.8], [0, 0.6], [0.2, 0.86], [0.4, 0.6]]);
    pen.form(red, (c) => {
      c.moveTo(-0.96, 0.04);
      c.bezierCurveTo(-0.84, -1.1, 0.84, -1.1, 0.96, 0.04);
      for (const x of [0.64, 0, -0.64]) c.arc(x, 0.04, 0.32, 0, Math.PI, true);
    });
    pen.facet(look.single ? white : gold, [-0.32, 0.02], [0, -0.8], [0.32, 0.02], [0, -0.24]);
  }
}

// ── Those at the table ─────────

interface Headset {
  band: string;
  pad: string;
}
/** Over a head with a radius of one */
function headset(pen: Pen, { band, pad }: Headset, wide = 1) {
  pen.stroke(band, 0.13, (c) => c.ellipse(0, -0.16, wide * 1.02, 1.0, 0, Math.PI * 1.02, TAU - 0.06));
  for (const s of [-1, 1]) pen.box(pad, s * wide * 1.02 - 0.17, -0.3, 0.34, 0.6, 0.16);
}

/** One unit tall, looks to the right, wings out as it explains */
function parrot(pen: Pen, body: string, wing: string, belly: string, { line, white, gold }: Tones, set: Headset, open: boolean, lift: number) {
  const { look } = pen;
  const far = deep(look, wing, 0.18);
  const feather = (side: number, tone: string, trim: string) => {
    const at = (x: number, y: number): Dot => [side * x, y - lift * x * 0.6];
    pen.blob(trim, [at(0.1, -0.62), at(0.42, -0.72), at(0.72, -0.66), at(0.62, -0.5), at(0.66, -0.36), at(0.5, -0.34), at(0.46, -0.2), at(0.3, -0.28), at(0.08, -0.36)]);
    pen.blob(tone, [at(0.08, -0.64), at(0.34, -0.7), at(0.5, -0.6), at(0.38, -0.42), at(0.1, -0.38)], 0);
  };
  feather(1, far, gold);
  pen.blob(body, [[0, -0.92], [0.2, -0.78], [0.25, -0.4], [0.14, 0], [-0.14, 0], [-0.26, -0.36], [-0.2, -0.76]]);
  pen.blob(belly, [[0.08, -0.58], [0.2, -0.4], [0.12, -0.02], [-0.04, -0.02], [-0.06, -0.36]], 0);
  feather(-1, wing, gold);
  for (const [x, y] of [[-0.16, -1.16], [-0.06, -1.22], [0.05, -1.2]] as const) pen.limb(gold, [[-0.02, -0.95], [x, y]], [0.05, 0.022]);
  pen.ball(body, 0.02, -0.82, 0.225, 0.215);
  pen.disc(lerpColor(white, body, 0.18), 0.1, -0.82, 0.1, 0.088);
  const beak = distinct(body, [line, gold, white], 70);
  if (open) pen.blob(beak, [[0.17, -0.74], [0.3, -0.7], [0.26, -0.6], [0.16, -0.64]]);
  pen.blob(beak, [[0.16, -0.94], [0.32, -0.92], [0.42, -0.78], [0.37, -0.64], [0.3, -0.74], [0.16, -0.74]]);
  pen.disc(line, 0.1, -0.84, 0.035, 0.042);
  pen.disc(white, 0.09, -0.855, 0.012);
  pen.at(-0.02, -0.82, 0.23, (h) => {
    h.stroke(set.band, 0.15, (c) => c.ellipse(0, -0.05, 1.02, 1.08, 0, Math.PI * 1.1, TAU - 0.5));
    h.ball(set.pad, -0.38, 0.06, 0.36, 0.4);
  }, 0, false, 0.08);
  pen.curve(set.band, 0.026, [[-0.08, -0.72], [0.04, -0.6], [0.2, -0.58]]);
}

const FLAG_SHAPES = 6;
/** A little flag on a stand. No layout of a real one. */
function deskFlag(pen: Pen, kind: number, ground: string, mark: string, pole: string) {
  pen.line(pole, 0.022, [0, 0], [0, -0.3]);
  pen.ball(pole, 0, 0, 0.05, 0.016, 0, 0);
  pen.form(ground, (c) => {
    c.moveTo(0.01, -0.3);
    c.quadraticCurveTo(0.09, -0.33, 0.16, -0.3);
    c.quadraticCurveTo(0.2, -0.285, 0.24, -0.3);
    c.lineTo(0.24, -0.15);
    c.quadraticCurveTo(0.2, -0.135, 0.16, -0.15);
    c.quadraticCurveTo(0.09, -0.18, 0.01, -0.15);
    c.closePath();
  });
  const way = wrap(kind, FLAG_SHAPES);
  if (way === 0) {
    pen.facet(mark, [0.06, -0.225], [0.125, -0.27], [0.19, -0.225], [0.125, -0.18]);
    pen.disc(ground, 0.125, -0.225, 0.016);
  } else if (way === 1) for (const [x, y] of [[0.075, -0.25], [0.125, -0.215], [0.175, -0.25]] as const) pen.disc(mark, x, y, 0.017, 0.024);
  else if (way === 2) pen.curve(mark, 0.02, [[0.05, -0.21], [0.085, -0.25], [0.12, -0.21], [0.155, -0.25], [0.19, -0.21]]);
  else if (way === 3) {
    pen.disc(mark, 0.125, -0.21, 0.03, 0.024);
    for (const x of [-0.035, 0, 0.035]) pen.disc(mark, 0.125 + x, -0.25 - (x ? 0 : 0.008), 0.012);
  } else if (way === 4) pen.stroke(mark, 0.018, (c) => {
    for (let i = 0; i <= 20; i++) c.lineTo(...polar(0.05 * (1 - i / 22), i * 0.6, 0.125, -0.225));
  });
  else pen.limb(mark, [[0.07, -0.19], [0.13, -0.235], [0.19, -0.265]], [0.004, 0.03, 0.004], 0);
}

const PAIRS: readonly (readonly [BalloonForm, BalloonForm])[] = [['oval', 'burst'], ['cloud', 'box'], ['drop', 'wavy'], ['cut', 'cloud'], ['tilted', 'oval'], ['wavy', 'cut'], ['thought', 'burst'], ['box', 'drop']];

// scheme-mode: semantic — bg tints the hall, foregrounds for delegates, parrots and pictures
export const translatorParrotSummit: PatternGenerator = {
  name: 'translator-parrot-summit',
  displayName: 'Translator Parrot Summit',
  description:
    'At the summit of the animals the parrot translates, more or less: the bear offers honey and the fox hears war. The mole has a banana for an earphone, and the snail agrees to the last question but nine.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const balloonSize = getParam(options, paramDefs, 'balloonSize');
    const signs = getParam(options, paramDefs, 'signKinds');
    const delegates = getParam(options, paramDefs, 'delegates');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const tones = tonesOf(look);
    const { line, white, red, gold, blue, green, plum, coral, bright } = tones;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.385, 98);
    const own = forkRand(rand);
    const [slideX, slideY, firstPair, firstBeast, firstBird] = rolls(own, 5);
    const signDeck = deckOf(own, 12);
    const beastDeck = deckOf(own, 13);
    const cellAt = forkPlaces(rand);
    const { pen, hx, hy } = openScene(options, ctx, look, unit, 0.012);
    const by = (level: number) => lerpColor(ink, pale, level);

    const [colW, rowH] = [2.16, 1.5];
    const [offX, offY] = [(slideX - 0.5) * colW, (slideY - 0.5) * 0.8 + 0.4];
    const walls = single
      ? [by(night ? 0.2 : 0.72), by(night ? 0.28 : 0.62)]
      : [near(look, 170, night ? 0.3 : 0.66), near(look, 215, night ? 0.3 : 0.6)].map((tone) => lerpColor(tone, bg, night ? 0.3 : 0.2));
    const wood = single ? by(0.3) : lerpColor(near(look, 24, 0.36), ink, 0.1);
    const top = single ? by(0.48) : near(look, 28, 0.52);
    const paper = lerpColor(white, single ? pale : gold, 0.1);
    const kinds: readonly Kind[] = ['fox', 'mole', 'rabbit', 'lion', 'pig', 'owl', 'koala', 'frog', 'sheep', 'penguin', 'raccoon', 'elephant', 'dog'];
    const birds = single
      ? [[by(0.9), by(0.5), white], [by(0.42), by(0.8), white]]
      : [[red, blue, gold], [gold, green, white], [blue, red, gold], [green, red, gold], [coral, plum, white]];

    for (const row of repeats(offY, rowH, hy, 1.4)) {
      const y0 = row * rowH + offY;
      const slide = offX + wrap(row, 2) * colW * 0.5;
      const wall = walls[wrap(row, 2)];
      const ceiling = y0 - rowH + 0.36;
      // The hall
      pen.flat(wall, -hx - 0.1, ceiling, hx * 2 + 0.2, rowH);
      const panel = colW / 4;
      for (const i of repeats(slide, panel, hx)) {
        pen.box(lerpColor(wall, night ? pale : ink, 0.08), slide + i * panel - panel * 0.4, ceiling + 0.14, panel * 0.8, 1.2, [panel * 0.4, panel * 0.4, 0, 0], 0);
      }
      pen.flat(lerpColor(wall, ink, 0.4), -hx - 0.1, ceiling, hx * 2 + 0.2, 0.05);
      for (const i of repeats(slide, 0.18, hx)) pen.disc(gold, slide + i * 0.18, ceiling + 0.075, 0.03);
      pen.flat(lerpColor(wall, single ? ink : plum, 0.55), -hx - 0.1, y0 + 0.14, hx * 2 + 0.2, 0.3);

      for (const col of repeats(slide, colW, hx, 1.2)) {
        const place = col + row * 3;
        const roll = rolls(cellAt(row, col), 8);
        pen.at(slide + col * colW, y0, 1, (p) => {
          const half = colW / 2 - 0.06;
          /** The table bends towards us in the middle */
          const bend = (x: number) => 0.13 * (1 - (x / half) ** 2) - 0.06;
          const slots = [-0.78, -0.43, 0.43, 0.78];
          const speaker = 1;

          // ── Delegates ─────────
          for (const [i, x] of slots.entries()) {
            const mine = rolls(cellAt(row, col, 1 + i), 5);
            const kind: Kind = i === speaker ? 'bear' : i === 2 ? (wrap(place, 3) === 0 ? 'fox' : kinds[beastDeck[wrap(place * 2 + Math.floor(firstBeast * 13), 13)]]) : i === 0 && wrap(place, 2) === 0 ? 'mole' : kinds[beastDeck[wrap(place * 2 + i + Math.floor(firstBeast * 13), 13)]];
            const y = bend(x);
            const here = i === speaker || i === 2 || mine[0] < delegates;
            const chair = distinct(wall, [red, plum, ink], 60);
            p.box(chair, x - 0.17, y - 0.42, 0.34, 0.5, [0.14, 0.14, 0, 0]);
            if (!here) {
              p.ball(gold, x, y - 0.27, 0.03);
              continue;
            }
            const coat = coatOf(look, kind === 'bear' && wrap(place, 3) === 1 ? 'raccoon' : kind, chair);
            const suit = distinct(coat.base, [distinct(chair, [bright[wrap(place + i * 2, 6)], blue, white], 60), ink, white], 70);
            const shape = (c: Ctx) => traceSmooth(c, [[x - 0.08, y - 0.23], [x + 0.08, y - 0.23], [x + 0.19, y - 0.1], [x + 0.2, y + 0.1], [x - 0.2, y + 0.1], [x - 0.19, y - 0.1]]);
            p.form(suit, shape);
            p.facet(white, [x - 0.06, y - 0.24], [x + 0.06, y - 0.24], [x, y - 0.06]);
            const tie = distinct(suit, [red, gold, line], 80);
            p.facet(tie, [x, y - 0.22], [x + 0.024, y - 0.1], [x, y - 0.04], [x - 0.024, y - 0.1]);
            const mood: Mood = i === speaker ? 'laugh' : i === 2 ? 'open' : pick(['smile', 'open', 'shut', 'smile', 'puff'] as const, mine[1]);
            const turn = i < 2 ? 0.45 : -0.45;
            p.at(x, y - 0.34, 0.142, (h) => {
              beastHead(h, coat, mood, turn);
              const wide = kind === 'frog' ? 1.1 : kind === 'sheep' ? 1.1 : 1;
              if (kind === 'mole') {
                // The wrong earphone
                h.stroke(line, 0.13, (c) => c.ellipse(0, -0.16, 1.02, 1.0, 0, Math.PI * 1.02, TAU - 0.06));
                h.blob(gold, [[-1.24, -0.62], [-0.98, -0.5], [-0.84, 0.1], [-1.0, 0.72], [-1.26, 0.86], [-1.2, 0.3]]);
                h.box(line, 0.86, -0.3, 0.34, 0.6, 0.16);
              } else if (kind !== 'rabbit' && kind !== 'elephant' && mine[2] < 0.8) headset(h, { band: line, pad: distinct(coat.base, [bright[wrap(place + i, 6)], white, line], 80) }, wide);
            }, (mine[3] - 0.5) * 0.16, false, 0.11);
          }

          // ── The table ─────────
          const edge = (dy: number) => (c: Ctx) => {
            for (let i = 0; i <= 12; i++) {
              const x = -half + (i / 12) * half * 2;
              c.lineTo(x, bend(x) + dy);
            }
          };
          const front = (c: Ctx) => {
            edge(0.02)(c);
            c.lineTo(half - 0.04, 0.36);
            c.lineTo(-half + 0.04, 0.36);
            c.closePath();
          };
          p.form(wood, front);
          p.clip(front, () => {
            for (let i = -4; i <= 4; i++) p.box(lerpColor(wood, single ? pale : coral, i % 2 ? 0.16 : 0.28), i * 0.23 - 0.095, bend(i * 0.23) + 0.15, 0.19, 0.4, 0.03, 0);
          });
          p.form(top, (c) => {
            edge(0)(c);
            for (let i = 12; i >= 0; i--) {
              const x = -half + (i / 12) * half * 2;
              c.lineTo(x, bend(x) + 0.095);
            }
            c.closePath();
          });
          // Paws, glasses of water, flags and lamps
          for (const [i, x] of slots.entries()) {
            const y = bend(x);
            const ground = [green, plum, blue, gold, white][wrap(place + i, 5)];
            if (i !== 1 && i !== 2) p.at(x + (i < 2 ? -0.19 : 0.15), y + 0.07, 0.8, (f) => deskFlag(f, i + place * 5, ground, distinct(ground, [white, gold, line], 100), line));
            p.poly(white, [[x - 0.05, y + 0.03], [x + 0.07, y + 0.03], [x + 0.1, y + 0.075], [x - 0.04, y + 0.08]], 0.007);
          }
          for (const x of [-0.6, 0.6]) {
            const y = bend(x) + 0.05;
            p.line(line, 0.022, [x, y], [x, y - 0.12]);
            p.form(gold, (c) => {
              c.arc(x, y - 0.12, 0.07, Math.PI, TAU);
              c.closePath();
            });
          }
          // The snail agrees to the last question but nine
          if (wrap(place, 2) === 1) {
            const sx = roll[0] < 0.5 ? -0.3 : 0.3;
            p.at(sx, bend(sx) + 0.075, 0.24, (s) => drawSnail(s, distinct(top, [lerpColor(gold, white, 0.4), white, ink], 60), distinct(top, [coral, plum, white], 60), white, place, 'awake', (q) => {
              q.line(line, 0.05, [0.62, -0.02], [0.78, -0.7]);
              q.ball(green, 0.82, -0.86, 0.24);
              q.curve(white, 0.08, [[0.7, -0.86], [0.8, -0.75], [0.96, -0.98]]);
            }), 0, sx > 0, 0.04);
          }

          // ── The parrot ─────────
          const [body, wing, belly] = birds[wrap(place + Math.floor(firstBird * birds.length), birds.length)];
          const plumage = distinct(wall, [body, white], 60);
          p.box(line, -0.12, bend(0) + 0.02, 0.24, 0.05, 0.02);
          p.line(line, 0.04, [0, bend(0) + 0.03], [0, bend(0) - 0.05]);
          p.at(0, bend(0) - 0.03, 0.6, (b) => parrot(b, plumage, distinct(plumage, [wing, white, line], 70), belly, tones, { band: line, pad: distinct(plumage, [gold, red, line], 80) }, roll[1] < 0.7, 0.3 + roll[2] * 0.8), 0, false, 0.02);

          // ── Two balloons joined: what was said, and what arrives ─────────
          const [first, second] = PAIRS[wrap(place + Math.floor(firstPair * PAIRS.length), PAIRS.length)];
          const honest = wrap(place, 3) === 0;
          const a = honest ? 0 : signDeck[wrap(place * 2, 12)] % signs;
          const b = honest ? 1 : (a + 1 + (signDeck[wrap(place * 2 + 1, 12)] % (signs - 1))) % signs;
          const [bw, bh] = [0.72 * balloonSize, 0.44 * balloonSize];
          const cy = -0.84 - roll[3] * 0.04;
          const cx = 0.47;
          balloon(p, second, [cx, cy, bw, bh], [0.24, bend(0) - 0.5], [lerpColor(coral, white, 0.62), lerpColor(gold, white, 0.6), lerpColor(blue, white, 0.7)][wrap(place, 3)], line, (q) => picture(q, b, tones), -0.06);
          balloon(p, first, [-cx, cy, bw, bh], [-0.44, bend(-0.44) - 0.53], paper, line, (q) => picture(q, a, tones), 0.03);
          // The arrow between them
          p.poly(red, [[-0.12, cy - 0.04], [0.02, cy - 0.04], [0.02, cy - 0.1], [0.14, cy], [0.02, cy + 0.1], [0.02, cy + 0.04], [-0.12, cy + 0.04]]);
        });
      }
    }
    ctx.restore();
  },
};
