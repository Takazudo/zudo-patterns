import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boxSize', label: 'Box Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'boxDesigns', label: 'Box Designs', min: 1, max: 11, step: 1, defaultValue: 11 },
  { type: 'slider', key: 'dwellers', label: 'Dwellers', min: 0.2, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top';
type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

function drawHat(pen: Pen, hat: Hat, color: string, front: boolean) {
  const { look } = pen;
  const dome = (low = -0.42, high = -1.5) => (c: Ctx) => {
    c.moveTo(-1.06, low);
    c.bezierCurveTo(-1.1, high, 1.08, high, 1.04, low - 0.06);
    c.quadraticCurveTo(0, low - 0.22, -1.06, low);
  };
  if (hat === 'cap') {
    pen.form(color, dome());
    pen.form(deep(look, color, 0.2), (c) => {
      if (front) {
        c.moveTo(-0.7, -0.56);
        c.quadraticCurveTo(0, -0.2, 0.7, -0.56);
        c.quadraticCurveTo(0, -0.82, -0.7, -0.56);
      } else {
        c.moveTo(0.3, -0.58);
        c.quadraticCurveTo(1.1, -0.72, 1.62, -0.36);
        c.quadraticCurveTo(1, -0.4, 0.3, -0.4);
      }
      c.closePath();
    });
  } else if (hat === 'bobble') {
    pen.form(color, dome(-0.4, -1.7));
    pen.limb(light(look, color, 0.4), [[-1.02, -0.46], [0, -0.62], [1, -0.5]], [0.17, 0.17, 0.17]);
    pen.ball(light(look, color, 0.5), 0, -1.5, 0.3);
  } else if (hat === 'straw') {
    pen.ball(color, 0, -0.55, 1.75, 0.36, front ? 0 : -0.06);
    pen.form(color, (c) => {
      c.moveTo(-0.86, -0.6);
      c.bezierCurveTo(-0.84, -1.6, 0.8, -1.6, 0.84, -0.64);
      c.quadraticCurveTo(0, -0.42, -0.86, -0.6);
    });
    pen.stroke(distinct(color, [near(look, 4, 0.42), look.ink, look.pale], 80), 0.16, (c) => {
      c.moveTo(-0.84, -0.72);
      c.quadraticCurveTo(0, -0.52, 0.82, -0.74);
    });
  } else if (hat === 'top') {
    pen.box(color, -0.72, -1.75, 1.44, 1.15, [0.12, 0.12, 0, 0]);
    pen.box(color, -1.3, -0.74, 2.6, 0.2, 0.1);
    pen.flat(distinct(color, [near(look, 4, 0.42), look.pale], 80), -0.7, -0.98, 1.4, 0.22);
  } else if (hat === 'baker') {
    for (const [x, y, r] of [[-0.62, -1.42, 0.52], [0.6, -1.42, 0.5], [0, -1.66, 0.6]]) pen.ball(color, x, y, r);
    pen.box(color, -0.82, -1.36, 1.64, 0.88, 0.1);
    pen.flat(color, -0.7, -1.5, 1.4, 0.4);
    for (const x of [-0.36, 0.02, 0.4]) pen.line(deep(look, color, 0.22), 0.05, [x, -1.24], [x + 0.02, -0.82]);
  } else if (hat === 'scarf' || hat === 'veil') {
    pen.form(color, (c) => {
      c.moveTo(front ? 1.02 : 0.8, -0.36);
      c.bezierCurveTo(1, -1.5, -0.7, -1.6, -1.12, -0.5);
      c.quadraticCurveTo(-1.34, 0.4, -0.9, front ? 0.3 : 0.95);
      c.quadraticCurveTo(-0.8, 0, front ? -0.72 : -0.5, -0.3);
      c.quadraticCurveTo(0.1, -0.74, front ? 1.02 : 0.8, -0.36);
    });
    if (hat === 'scarf') pen.blob(color, [[-0.95, 0.5], [-1.5, 0.7], [-1.2, 0.9], [-1.3, 1.3], [-0.85, 1]]);
  } else if (hat === 'turban') {
    pen.blob(color, [[-1.12, -0.36], [-1.2, -1], [-0.5, -1.55], [0.4, -1.56], [1.12, -1.04], [1.06, -0.42], [0.1, -0.62]]);
    for (const k of [0, 1, 2]) pen.curve(deep(look, color, 0.35), 0.06, [[-1.05 + k * 0.26, -0.52 - k * 0.32], [-0.1 + k * 0.16, -0.74 - k * 0.3], [1 - k * 0.06, -0.66 - k * 0.3]]);
  } else if (hat === 'helmet') {
    pen.form(color, dome(-0.3, -1.62));
    pen.line(light(look, color, 0.5), 0.12, [-0.4, -1.1], [0.36, -1.12]);
  } else if (hat === 'band') pen.stroke(color, 0.24, (c) => {
    c.moveTo(-0.98, -0.36);
    c.quadraticCurveTo(0, -0.74, 0.94, -0.42);
  });
  else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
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

/** Bold ornament over an area, for cloth, shells and tiles. Clip first. */
function ornament(pen: Pen, kind: number, color: string, second: string, [x0, y0, x1, y1]: readonly [number, number, number, number], step: number) {
  const gap = Math.max(step, 3.2 / pen.pixel);
  const [cols, rows] = [Math.ceil((x1 - x0) / gap), Math.ceil((y1 - y0) / gap)];
  const way = wrap(kind, 8);
  if (way === 0) for (let i = 0; i <= rows; i++) pen.flat(i % 4 === 2 ? second : color, x0, y0 + i * gap, x1 - x0, gap * 0.45);
  else if (way === 1) for (let i = 0; i <= cols; i++) pen.flat(i % 4 === 2 ? second : color, x0 + i * gap, y0, gap * 0.45, y1 - y0);
  else if (way === 3) for (let j = 0; j <= rows; j++) pen.stroke(j % 2 ? color : second, gap * 0.3, (c) => {
    for (let i = 0; i <= cols * 2; i++) c.lineTo(x0 + i * gap * 0.5, y0 + (j + (i % 2 ? 0 : 0.5)) * gap);
  });
  else for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
    const [x, y] = [x0 + (i + (j % 2 ? 0.5 : 0)) * gap, y0 + (j + 0.3) * gap];
    const tone = (i + j) % 3 ? color : second;
    if (way === 2) pen.disc(tone, x, y, gap * 0.27);
    else if (way === 4) { if ((i + j) % 2) pen.flat(color, x0 + i * gap, y0 + j * gap, gap, gap); }
    else if (way === 5) pen.facet(tone, [x, y - gap * 0.42], [x + gap * 0.32, y], [x, y + gap * 0.42], [x - gap * 0.32, y]);
    else if (way === 6) {
      for (let k = 0; k < 5; k++) pen.disc(color, ...polar(gap * 0.22, (k / 5) * TAU - 1.57, x, y), gap * 0.13);
      pen.disc(second, x, y, gap * 0.11);
    } else {
      pen.arc(color, gap * 0.13, x, y, gap * 0.42, 0, Math.PI);
      pen.arc(second, gap * 0.1, x, y, gap * 0.18, 0, Math.PI);
    }
  }
}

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

/** The bend of an arm or a leg that points out and down */
function bent(from: Dot, to: Dot, upper: number, lower: number, side: number, way?: number): Dot {
  if (way) return elbow(from, to, upper, lower, way);
  const [a, b] = [elbow(from, to, upper, lower, 1), elbow(from, to, upper, lower, -1)];
  return a[0] * side + a[1] * 0.8 > b[0] * side + b[1] * 0.8 ? a : b;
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

interface BeastGear {
  /** Cloth on the body */
  top?: string;
  /** Ornament on the cloth */
  cloth?: number;
  trim?: string;
  apron?: string;
  scarf?: string;
  hat?: Hat;
  hatColor?: string;
  glasses?: string;
}

interface BeastPose {
  hands: readonly [Dot, Dot];
  hip?: Dot;
  neck?: Dot;
  feet?: readonly [Dot, Dot];
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  turn?: number;
  nod?: number;
  mood?: Mood;
  /** Shown before everything, about the hand */
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  tail?: boolean;
}

/** Tinted glass in a coloured frame, on a head with a radius of one */
function spectacles(pen: Pen, color: string, dx = 0, y = -0.08, gap = 0.44, r = 0.3) {
  for (const s of [-1, 1]) {
    pen.disc(withAlpha(near(pen.look, 200, 0.75), 0.35), dx + s * gap, y, r);
    pen.arc(color, 0.09, dx + s * gap, y, r, 0, TAU);
  }
  pen.line(color, 0.09, [dx - gap + r, y], [dx + gap - r, y]);
}

function drawBeast(pen: Pen, coat: Coat, pose: BeastPose, gear: BeastGear = {}) {
  const { look, pixel } = pen;
  const { kind, base, mark, muzzle } = coat;
  const { hands, hip = [0, -0.2], neck = [0, -0.58], feet = [[-0.09, 0], [0.09, 0]], arms, legs, turn = 0, nod = 0, mood = 'smile', held, tail = true } = pose;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const bird = kind === 'penguin' || kind === 'duck' || kind === 'owl';
  if (tail) {
    const side = turn > 0 ? -1 : 1;
    const start = at(1, side * 0.1);
    const end = (x: number, y: number): Dot => [start[0] + side * x, start[1] + y];
    if (kind === 'beaver') {
      pen.at(...start, 1, (t) => {
        const flat: Dot[] = [[-0.02, -0.04], [0.14, -0.07], [0.3, -0.04], [0.36, 0.04], [0.3, 0.13], [0.14, 0.13], [-0.02, 0.05]];
        t.blob(deep(look, base, 0.35), flat);
        if (pixel > 40) t.clip((c) => traceSmooth(c, flat), () => {
          for (let i = 0; i < 9; i++) for (const s of [-1, 1]) t.line(withAlpha(look.pale, 0.35), 0.008, [i * 0.06 - 0.1, -0.1], [i * 0.06 - 0.1 + s * 0.2, 0.16]);
        });
      }, 0, side < 0);
    } else if (kind === 'fox' || kind === 'raccoon') {
      pen.limb(base, [start, end(0.18, 0.02), end(0.28, -0.16), end(0.22, -0.32)], [0.04, 0.08, 0.1, 0.02]);
      pen.limb(kind === 'fox' ? muzzle : mark, [end(0.28, -0.19), end(0.22, -0.32)], [0.085, 0.02], 0);
    } else if (kind === 'kangaroo' || kind === 'otter') pen.limb(base, [start, end(0.16, 0.12), end(0.38, 0.16)], [0.09, 0.06, 0.02]);
    else if (kind === 'cat' || kind === 'lion' || kind === 'monkey' || kind === 'mouse' || kind === 'dog') {
      const w = kind === 'mouse' ? 0.014 : 0.026;
      pen.limb(kind === 'mouse' ? coat.inner : base, [start, end(0.16, 0.04), end(0.24, -0.12), end(0.16, -0.24)], [w, w, w, w * 0.7]);
      if (kind === 'lion') pen.ball(mark, ...end(0.16, -0.25), 0.05);
    }
  }
  const leg = (i: 0 | 1) => {
    const start = at(0.96, (i ? 1 : -1) * 0.085);
    const knee = bent(start, feet[i], 0.13, 0.13, i ? 1 : -1, legs?.[i]);
    const tone = bird ? distinct(base, [near(look, 34, 0.62), look.ink], 50) : base;
    pen.limb(tone, [start, knee, feet[i]], bird ? [0.03, 0.026, 0.024] : [0.075, 0.066, 0.05]);
    pen.ball(bird ? tone : kind === 'wombat' || kind === 'beaver' || kind === 'mole' ? deep(look, base, 0.25) : muzzle, feet[i][0] + (turn > 0 ? 0.03 : turn < 0 ? -0.03 : (i ? 1 : -1) * 0.02), feet[i][1] - 0.028, 0.078, 0.036);
  };
  leg(0);
  leg(1);
  const body = [at(-0.06, 0), at(0.02, 0.09), at(0.35, 0.145), at(0.78, 0.19), at(1.08, 0.15), at(1.2, 0), at(1.08, -0.15), at(0.78, -0.19), at(0.35, -0.145), at(0.02, -0.09)];
  const shape = (c: Ctx) => traceSmooth(c, body);
  pen.form(kind === 'hedgehog' ? mark : base, shape);
  pen.clip(shape, () => {
    pen.at(neck[0], neck[1], 1, (b) => {
      b.disc(muzzle, turn * 0.04, spine * 0.72, 0.13, spine * 0.52);
      if (gear.top) {
        b.flat(gear.top, -0.3, -0.1, 0.6, spine * 1.02 + 0.1);
        if (gear.cloth !== undefined && pixel > 30) ornament(b, gear.cloth, gear.trim ?? look.pale, gear.trim ?? look.pale, [-0.24, 0, 0.24, spine], 0.075);
        b.line(deep(look, gear.top, 0.5), 0.014, [-0.3, spine * 1.02], [0.3, spine * 1.02]);
      }
      if (gear.apron) {
        b.form(gear.apron, (c) => {
          c.moveTo(turn * 0.05 - 0.075, 0.06);
          c.lineTo(turn * 0.05 + 0.075, 0.06);
          c.lineTo(turn * 0.05 + 0.1, spine * 0.5);
          c.lineTo(0.2, spine * 0.56);
          c.lineTo(0.17, spine * 1.12);
          c.lineTo(-0.17, spine * 1.12);
          c.lineTo(-0.2, spine * 0.56);
          c.lineTo(turn * 0.05 - 0.1, spine * 0.5);
          c.closePath();
        });
        b.line(deep(look, gear.apron, 0.5), 0.014, [turn * 0.05 - 0.07, spine * 0.72], [turn * 0.05 - 0.05, spine * 0.86], [turn * 0.05 + 0.05, spine * 0.86], [turn * 0.05 + 0.07, spine * 0.72]);
      }
    }, axis);
  });
  const lean = axis * 0.6 + nod;
  pen.at(neck[0] + Math.sin(lean) * 0.17, neck[1] - Math.cos(lean) * 0.17, 0.205, (head) => {
    beastHead(head, coat, mood, turn);
    if (gear.glasses) spectacles(head, gear.glasses, turn * 0.3, kind === 'frog' ? -0.74 : -0.08);
    if (gear.hat && gear.hat !== 'none') head.at(0, kind === 'frog' ? -0.5 : -0.12, 1, (h) => drawHat(h, gear.hat as Hat, gear.hatColor ?? look.pale, true));
  }, lean, false, 0.13);
  if (gear.scarf) {
    pen.limb(gear.scarf, [at(0.02, -0.12), at(0.1, 0), at(0.02, 0.12)], [0.035, 0.042, 0.035]);
    pen.limb(gear.scarf, [at(0.08, 0.06), at(0.42, 0.1)], [0.034, 0.04]);
  }
  for (const i of [0, 1] as const) {
    const start = at(0.2, (i ? 1 : -1) * 0.12);
    const joint = bent(start, hands[i], 0.16, 0.15, i ? 1 : -1, arms?.[i]);
    pen.limb(base, [start, joint, hands[i]], bird ? [0.05, 0.06, 0.02] : [0.05, 0.044, 0.04]);
    if (gear.top) pen.limb(gear.top, [start, joint], [0.058, 0.052]);
    const thing = held?.[i];
    if (thing) pen.at(...hands[i], 1, thing);
    if (!bird) pen.ball(kind === 'wombat' || kind === 'beaver' || kind === 'mole' ? deep(look, base, 0.25) : base, ...hands[i], 0.043);
  }
}

/** Corners of a star, or of a cog with a high `inner` */
const starDots = (x: number, y: number, r: number, inner = 0.45, points = 5, turn = -Math.PI / 2): Dot[] => Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, turn + (i * Math.PI) / points, x, y));

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  hat: Hat;
  hatColor: string;
  /** 0 short, 1 long, 2 bun, 3 pony tail, 4 curls, 5 plaits, 6 bald with a beard, 7 bob */
  style: number;
  /** 0 plain, 1 stripes, 2 dots, 3 a band, 4 diamonds */
  cloth: number;
  legs: 'trousers' | 'shorts' | 'skirt' | 'bare';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
}

/** Clothes for one person. They stand out from the skin and from what lies behind. */
function wearOf(look: Look, rand: Rand, behind: string, colors: readonly string[] = look.brights): Wear {
  const { ink, pale } = look;
  const own = rolls(rand, 13);
  const skin = pick(look.skins, own[0]);
  const clear = (color: string) => contrastRatio(color, behind) >= 1.3;
  const shown = [...colors.slice(Math.floor(own[1] * colors.length)), ...colors, pale, ink].filter(clear);
  const pool = shown.length > 0 ? shown : [clear(pale) ? pale : ink];
  const top = distinct(skin, [...pool, pale, ink], 85);
  const low = distinct(top, [...pool.slice(Math.floor(own[2] * 3)), clear(ink) ? lerpColor(ink, pale, 0.12) : pale, pale, ink], 85);
  const hair = distinct(skin, [own[3] < 0.12 ? lerpColor(ink, pale, 0.72) : pick(look.hairs, own[4]), ...look.hairs, ink], 60);
  return {
    skin,
    hair,
    top,
    low,
    trim: distinct(top, [pick(colors, own[5]), pale, ink], 85),
    shoe: distinct(behind, [distinct(low, [ink, pick(colors, own[6]), pale], 60), ink, pale], 60),
    hat: 'none',
    hatColor: distinct(hair, [pick(colors, own[7]), ...colors, pale], 85),
    style: Math.floor(own[8] * 8),
    cloth: Math.floor(own[9] * 5),
    legs: own[10] < 0.3 ? 'skirt' : own[10] < 0.5 ? 'shorts' : 'trousers',
    sleeve: own[11] < 0.4 ? 0.45 : 0.95,
    build: 0.9 + own[12] ** 2 * 0.42,
    child: false,
  };
}

interface Pose {
  hip: Dot;
  neck: Dot;
  /** The far one first; from the front, the one on the left first */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** Which way elbows and knees bend, 1 or -1 */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  /** Looks to the left (-1), to us (0) or to the right (1) */
  face?: -1 | 0 | 1;
  /** Turn of the head */
  nod?: number;
  mood?: Mood;
  /** Stretched toes */
  point?: boolean;
}

interface Extras {
  /** Drawn behind the person; the pen stands at the neck and turns with the back */
  back?: (pen: Pen) => void;
  /** On the chest, before the near arm */
  chest?: (pen: Pen) => void;
  /** On the head, with a radius of one */
  head?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}

/** Hair and hats behind, face, hair and hats in front. The head has a radius of one. */
function drawHead(pen: Pen, { skin, hair, style, hat, hatColor }: Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor'>, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => drawHead(other, { skin, hair, style, hat, hatColor }, 1, mood), 0, true);
    return;
  }
  const { look } = pen;
  const front = face === 0;
  const under = hat === 'baker' || hat === 'helmet' || hat === 'turban';
  // What hangs down behind
  if (hat === 'veil') pen.blob(hatColor, [[0.3, -1.2], [-0.9, -1.05], [-1.35, 0], [-1.45, 1.5], [-0.5, 1.9], [front ? 0.5 : 0, 1.5], [front ? 1.35 : 0.6, 0.6], [front ? 1.3 : 0.8, -0.6]]);
  else if (style === 1) pen.blob(hair, front ? [[0, -1.15], [1.05, -0.7], [1.2, 0.5], [1.05, 1.5], [0, 1.2], [-1.05, 1.5], [-1.2, 0.5], [-1.05, -0.7]] : [[-0.1, -1.12], [-1.05, -0.7], [-1.35, 0.3], [-1.3, 1.4], [-0.55, 1.45], [0, 0.8]]);
  else if (style === 7) pen.blob(hair, front ? [[0, -1.15], [1.1, -0.6], [1.15, 0.6], [0.6, 0.9], [-0.6, 0.9], [-1.15, 0.6], [-1.1, -0.6]] : [[-0.1, -1.12], [-1.1, -0.6], [-1.22, 0.5], [-0.7, 0.95], [0, 0.7]]);
  else if (style === 2 && !under) pen.ball(hair, front ? 0 : -0.62, -1.12, 0.46);
  else if (style === 3) pen.limb(hair, front ? [[0.5, -0.7], [1.25, -0.4], [1.3, 0.6]] : [[-0.7, -0.5], [-1.5, -0.3], [-1.6, 0.7]], [0.3, 0.36, 0.1]);
  else if (style === 5) for (const side of front ? [-1, 1] : [-1]) pen.limb(hair, [[side * 0.75, 0.1], [side * 1.12, 0.7], [side * 1.05, 1.45]], [0.3, 0.27, 0.12]);
  if (style === 4 && !under) for (let i = 0; i < 9; i++) pen.ball(hair, ...polar(0.92, Math.PI * (0.86 + i * 0.16), front ? 0 : -0.14, -0.1), 0.36);
  if (front) for (const side of [-1, 1]) pen.ball(skin, side * 0.98, 0.12, 0.18, 0.24);
  pen.ball(skin, 0, 0, 0.96, 1);
  // Hair over the forehead
  if (style === 6) {
    if (front) pen.form(hair, (c) => {
      c.moveTo(-0.96, 0.05);
      c.bezierCurveTo(-1.05, 1.6, 1.05, 1.6, 0.96, 0.05);
      c.quadraticCurveTo(0.7, 0.5, 0, 0.42);
      c.quadraticCurveTo(-0.7, 0.5, -0.96, 0.05);
    });
    else pen.form(hair, (c) => {
      c.moveTo(-0.5, -0.1);
      c.bezierCurveTo(-0.6, 1.4, 0.7, 1.7, 0.95, 0.5);
      c.quadraticCurveTo(0.5, 0.42, 0.2, 0.44);
      c.quadraticCurveTo(-0.2, 0.4, -0.5, -0.1);
    });
  } else if (front) pen.form(hair, (c) => {
    c.moveTo(-1, 0.16);
    c.bezierCurveTo(-1.32, -1.46, 1.32, -1.46, 1, 0.16);
    c.quadraticCurveTo(0.86, -0.3, 0.5, -0.5);
    c.quadraticCurveTo(-0.1, -0.36, -0.42, -0.56);
    c.quadraticCurveTo(-0.84, -0.3, -1, 0.16);
  });
  else pen.form(hair, (c) => {
    c.moveTo(0.86, -0.5);
    c.quadraticCurveTo(0.2, -0.42, -0.12, -0.3);
    c.quadraticCurveTo(-0.2, 0.05, -0.42, 0.25);
    c.quadraticCurveTo(-0.6, 0.6, -0.78, 0.62);
    c.quadraticCurveTo(-1.2, 0.1, -0.98, -0.5);
    c.quadraticCurveTo(-0.6, -1.2, 0.08, -1.13);
    c.quadraticCurveTo(0.7, -1.05, 0.86, -0.5);
  });
  if (!front) pen.disc(deep(look, skin, 0.12), -0.3, 0.2, 0.17, 0.22);
  // Face
  const feature = distinct(skin, [look.ink, look.pale], 55);
  const [cx, gap] = front ? [0, 0.36] : [0.5, 0.24];
  const cheek = lerpColor(skin, look.single ? look.ink : near(look, 8, 0.5), 0.24);
  for (const side of [-1, 1]) {
    const x = cx + side * gap;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(feature, 0.1, x, mood === 'sleep' ? -0.06 : 0.08, 0.14, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(feature, x, 0, 0.09, 0.125);
    if (front || side < 0) pen.disc(cheek, front ? side * 0.6 : 0.12, 0.36, mood === 'puff' ? 0.28 : 0.19, mood === 'puff' ? 0.24 : 0.13);
  }
  if (style !== 6 || mood !== 'smile') {
    const [mx, my] = [front ? 0 : 0.54, 0.4];
    if (mood === 'laugh') pen.form(feature, (c) => {
      c.moveTo(mx - 0.26, my);
      c.quadraticCurveTo(mx, my + 0.06, mx + 0.26, my);
      c.quadraticCurveTo(mx, my + 0.56, mx - 0.26, my);
    }, 0);
    else if (mood === 'open') pen.disc(feature, mx, my + 0.12, 0.13, 0.17);
    else if (mood === 'puff' || mood === 'sleep') pen.line(feature, 0.09, [mx - 0.08, my + 0.08], [mx + 0.08, my + 0.08]);
    else pen.arc(feature, 0.095, mx, my - 0.1, 0.25, 0.2 * Math.PI, 0.8 * Math.PI);
  }
  drawHat(pen, hat, hatColor, front);
}

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  const { look, pixel } = pen;
  const { hip, neck, hands, feet, face = 1, nod = 0, mood, point = false } = pose;
  const { skin, top, low, trim, shoe, build, cloth, sleeve } = wear;
  const front = face === 0;
  const way = face < 0 ? -1 : 1;
  const arms = pose.arms ?? (front ? [1, -1] : [way, way]);
  const legs = pose.legs ?? (front ? [1, -1] : [-way, -way]);
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  /** A place on the body: along the back from the neck (0) to the hip (1), and across it */
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const thin = 0.86 + (build - 1) * 0.6;

  const arm = (i: 0 | 1) => {
    const side = i ? 1 : -1;
    const start = at(0.16, front ? side * 0.074 * build : side * way * 0.026);
    const joint = elbow(start, hands[i], 0.168, 0.162, arms[i]);
    const tone = i || front ? top : deep(look, top, 0.16);
    pen.limb(skin, [start, joint, hands[i]], [0.036 * thin, 0.03 * thin, 0.022 * thin]);
    if (sleeve > 0) pen.limb(tone, sleeve > 0.6 ? [start, joint, between(joint, hands[i], sleeve * 0.82)] : [start, between(start, joint, sleeve * 1.7)], [0.046 * thin, 0.038 * thin, 0.034 * thin]);
    pen.ball(skin, hands[i][0], hands[i][1], 0.031);
    const held = extra.held?.[i];
    if (held) pen.at(hands[i][0], hands[i][1], 1, held);
  };
  const leg = (i: 0 | 1) => {
    const start = at(1, (i ? 1 : -1) * (front ? 0.044 * build : 0.022 * way));
    const ankle = feet[i];
    const knee = elbow(start, ankle, 0.228, 0.222, legs[i]);
    const wide = [0.058 * thin, 0.047 * thin, 0.034 * thin];
    if (wear.legs === 'trousers') pen.limb(i || front ? low : deep(look, low, 0.16), [start, knee, between(knee, ankle, 0.96)], wide);
    else {
      pen.limb(skin, [start, knee, ankle], [0.052 * thin, 0.04 * thin, 0.028 * thin]);
      if (wear.legs === 'shorts') pen.limb(low, [start, between(start, knee, 0.8)], [0.062 * thin, 0.056 * thin]);
    }
    const shin = Math.atan2(ankle[1] - knee[1], ankle[0] - knee[0]);
    const toe = front ? (i ? 1 : -1) : way;
    pen.at(ankle[0], ankle[1], 1, (foot) => {
      if (point) foot.limb(shoe, [[-0.012, 0], [0.085, 0]], [0.03, 0.014]);
      else foot.form(shoe, (c) => {
        c.moveTo(-0.02, -0.036);
        c.lineTo(0.03, -0.036);
        c.lineTo(0.034, 0.08);
        c.quadraticCurveTo(0.012, 0.1, 0, 0.07);
        c.quadraticCurveTo(-0.012, 0.03, -0.024, 0.026);
        c.closePath();
      });
    }, point ? shin : shin + (front ? toe * 0.5 : 0), !point && toe > 0 ? false : !point);
  };

  if (extra.back) pen.at(neck[0], neck[1], 1, extra.back, axis);
  arm(0);
  leg(0);
  leg(1);
  if (wear.legs === 'skirt') {
    // The hem swings with the knees
    const knees = ([0, 1] as const).map((i) => elbow(hip, feet[i], 0.228, 0.222, legs[i]));
    const [a, b] = knees[0][0] < knees[1][0] ? [knees[0], knees[1]] : [knees[1], knees[0]];
    const drop = Math.max(a[1], b[1], hip[1] + 0.1) + 0.02;
    const [x0, x1] = [Math.min(a[0] - 0.05, hip[0] - 0.13 * build), Math.max(b[0] + 0.05, hip[0] + 0.13 * build)];
    const skirt = (c: Ctx) => {
      c.moveTo(...at(0.72, -0.062 * build));
      c.quadraticCurveTo(hip[0] - 0.11 * build, hip[1] + 0.02, x0, drop);
      c.quadraticCurveTo((x0 + x1) / 2, drop + 0.05, x1, drop);
      c.quadraticCurveTo(hip[0] + 0.11 * build, hip[1] + 0.02, ...at(0.72, 0.062 * build));
      c.closePath();
    };
    pen.form(low, skirt);
    if (pixel > 60) pen.clip(skirt, () => pen.stroke(trim, 0.022, (c) => {
      c.moveTo(x0, drop - 0.034);
      c.quadraticCurveTo((x0 + x1) / 2, drop + 0.016, x1, drop - 0.034);
    }));
  }
  pen.limb(skin, [at(0.08, 0), at(-0.16, 0)], [0.034, 0.032]);
  const w = front ? 1 : 0.88;
  const body = [at(0.02, -0.045 * w), at(0.12, -0.094 * build * w), at(0.45, -0.076 * build * w), at(0.78, -0.074 * build ** 1.5 * w), at(1.06, -0.08 * build * w), at(1.14, 0), at(1.06, 0.08 * build * w), at(0.78, 0.074 * build ** 1.5 * w), at(0.45, 0.076 * build * w), at(0.12, 0.094 * build * w), at(0.02, 0.045 * w), at(0.07, 0)];
  const shape = (c: Ctx) => traceSmooth(c, body);
  if (wear.legs === 'trousers' || wear.legs === 'shorts') {
    pen.form(low, shape);
    pen.clip(shape, () => pen.facet(top, at(-0.2, -0.3), at(-0.2, 0.3), at(0.9, 0.3), at(0.9, -0.3)));
  } else pen.form(top, shape);
  if (pixel > 46 && cloth > 0) pen.clip(shape, () => {
    if (cloth === 1) for (const a of [0.2, 0.42, 0.64, 0.86]) pen.line(trim, 0.03, at(a, -0.2), at(a, 0.2));
    if (cloth === 2) for (let i = 0; i < 15; i++) pen.disc(trim, ...at(0.14 + Math.floor(i / 3) * 0.18, ((i % 3) - 1) * 0.062 + (Math.floor(i / 3) % 2) * 0.03), 0.014);
    if (cloth === 3) pen.facet(trim, at(0.3, -0.2), at(0.3, 0.2), at(0.56, 0.2), at(0.56, -0.2));
    if (cloth === 4) for (let i = 0; i < 9; i++) {
      const [a, b] = [0.2 + Math.floor(i / 3) * 0.28, ((i % 3) - 1) * 0.07 + (Math.floor(i / 3) % 2) * 0.035];
      pen.facet(trim, at(a - 0.11, b), at(a, b + 0.03), at(a + 0.11, b), at(a, b - 0.03));
    }
  });
  if (extra.chest) pen.at(neck[0], neck[1], 1, extra.chest, axis);
  const size = wear.child ? 0.128 : 0.106;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];

/** Colours by hue and brightness. `plain` is the brightness that keeps things apart when the palette has hardly any hue. */
type Tone = (hue: number, level: number, plain?: number) => string;

function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
}

type Feel = 'smile' | 'laugh' | 'shut' | 'sleep' | 'open' | 'proud' | 'cross' | 'puzzled' | 'shy' | 'wink';

/** Eyes and a mouth on any thing, about one unit to each side */
function drawFace(pen: Pen, base: string, feel: Feel, blush?: string, look2 = 0) {
  const { look } = pen;
  const dark = distinct(base, [look.ink, look.pale], 100);
  const dx = look2 * 0.18;
  for (const s of [-1, 1]) {
    const x = s * 0.42 + dx;
    if (blush) pen.disc(lerpColor(blush, base, 0.35), s * 0.72 + dx, 0.2, 0.19, 0.13);
    if (feel === 'shut' || feel === 'laugh' || feel === 'proud' || (feel === 'wink' && s > 0)) pen.arc(dark, 0.12, x, 0.04, 0.17, Math.PI + 0.15, TAU - 0.15);
    else if (feel === 'sleep') pen.arc(dark, 0.12, x, -0.12, 0.17, 0.15, Math.PI - 0.15);
    else {
      pen.disc(dark, x, -0.06, 0.13, feel === 'open' || feel === 'puzzled' ? 0.19 : 0.16);
      pen.disc(distinct(dark, [look.pale, look.ink], 90), x - 0.04, -0.12, 0.045);
    }
    if (feel === 'cross') pen.line(dark, 0.1, [x - s * 0.17, -0.27], [x + s * 0.17, -0.4]);
    if (feel === 'puzzled') pen.line(dark, 0.09, [x - 0.16, -0.38 - (s > 0 ? 0.12 : 0)], [x + 0.16, -0.38 - (s > 0 ? 0.16 : 0)]);
  }
  if (feel === 'laugh' || feel === 'open') pen.form(dark, (c) => {
    if (feel === 'open') c.ellipse(dx, 0.4, 0.13, 0.17, 0, 0, TAU);
    else {
      c.moveTo(dx - 0.3, 0.26);
      c.quadraticCurveTo(dx, 0.34, dx + 0.3, 0.26);
      c.bezierCurveTo(dx + 0.26, 0.72, dx - 0.26, 0.72, dx - 0.3, 0.26);
    }
  }, 0);
  else if (feel === 'cross') pen.arc(dark, 0.1, dx, 0.58, 0.2, Math.PI * 1.2, Math.PI * 1.8);
  else if (feel === 'puzzled') pen.curve(dark, 0.1, [[dx - 0.2, 0.4], [dx - 0.05, 0.34], [dx + 0.08, 0.42], [dx + 0.22, 0.36]]);
  else if (feel === 'sleep' || feel === 'shy') pen.arc(dark, 0.1, dx, 0.28, 0.1, 0.2, Math.PI - 0.2);
  else pen.arc(dark, 0.1, dx, 0.16, 0.26, 0.25 * Math.PI, 0.75 * Math.PI);
}

interface Stage extends Scene {
  look: Look;
  tone: Tone;
  unit: number;
}

/** Colours and an endless plane whose unit is `share` of the short side. The caller restores the context. */
function openStage(ctx: Ctx, options: PatternOptions, colors: { bg: string; fgColors: readonly string[] }, granularity: number, share: number, smallest: number, rim: number): Stage {
  const look = lookOf(colors.bg, colors.fgColors);
  const unit = unitOf(options, granularity, share, smallest);
  return { ...openScene(options, ctx, look, unit, rim), look, tone: toneOf(look), unit };
}

/** Upright, about one unit tall, feet on y = 0 */
const upright = (left: Dot, right: Dot, more: Partial<Pose> = {}): Pose => ({ hip: [0, -0.46], neck: [0, -0.78], hands: [left, right], feet: [[-0.08, -0.03], [0.08, -0.03]], face: 0, ...more });

/** An arm seen from above that reaches from `from` to `to`; four fingers and a thumb are half closed */
function reachingArm(pen: Pen, skin: string, sleeve: string, trim: string, from: Dot, to: Dot, size: number, side: number, hold?: (hand: Pen) => void) {
  const turn = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const wrist: Dot = [to[0] - Math.cos(turn) * size * 0.55, to[1] - Math.sin(turn) * size * 0.55];
  pen.limb(skin, [from, wrist], [size * 0.3, size * 0.21]);
  pen.limb(sleeve, [from, between(from, wrist, 0.72)], [size * 0.42, size * 0.36]);
  const cuff = between(from, wrist, 0.72);
  pen.at(cuff[0], cuff[1], size, (p) => p.box(trim, -0.02, -0.42, 0.16, 0.84, 0.06), turn);
  pen.at(to[0], to[1], size, (p) => {
    p.limb(skin, [[-0.42, side * 0.14], [-0.14, side * 0.42], [0.08, side * 0.4]], [0.13, 0.1, 0.085]);
    for (const [k, y] of [-0.27, -0.09, 0.09, 0.25].entries()) p.limb(skin, [[-0.12, -side * y], [0.2 - Math.abs(k - 1.2) * 0.04, -side * y * 1.06]], [0.095, 0.082]);
    p.ball(skin, -0.26, 0, 0.3, 0.33);
    p.disc(skin, -0.2, 0, 0.3, 0.3);
    hold?.(p);
  }, turn);
}

interface Food {
  tone: Tone;
  rice: string;
  nori: string;
  red: string;
  orange: string;
  yellow: string;
  green: string;
  leaf: string;
  brown: string;
  crust: string;
  pink: string;
  water: string;
  metal: string;
}
interface Meal {
  food: Food;
  /** Inside of the box */
  floor: string;
  /** Whether somebody lives here; without them only the food is left */
  lives: boolean;
  own: readonly number[];
  person: (p: Pen, x: number, y: number, size: number, pose: Pose, k: number, hat?: Hat, extra?: Extras) => void;
  beast: (p: Pen, kind: Kind, x: number, y: number, size: number, pose: BeastPose, gear?: BeastGear) => void;
}

// ── Outlines, about 1.2 wide and 0.9 high ─────────

/** The outer edge of circles that all touch the middle, stretched by `sx` and `sy` */
function lobes(circles: readonly (readonly [number, number, number])[], sx = 1, sy = 1): (c: Ctx) => void {
  const edge = Array.from({ length: 90 }, (_, i): Dot => {
    const a = (i / 90) * TAU;
    let far = 0;
    for (const [x, y, r] of circles) {
      const along = x * Math.cos(a) + y * Math.sin(a);
      const inside = along * along - x * x - y * y + r * r;
      if (inside > 0) far = Math.max(far, along + Math.sqrt(inside));
    }
    return [Math.cos(a) * far * sx, Math.sin(a) * far * sy];
  });
  return (c) => {
    for (const point of edge) c.lineTo(...point);
    c.closePath();
  };
}
const petals = (count: number, r: number, bump: number, sx: number, sy: number, shift = 0) =>
  lobes([[0, 0, r], ...Array.from({ length: count }, (_, i) => [...polar(r, ((i + shift) / count) * TAU), bump] as const)], sx, sy);
const SHAPES: readonly ((c: Ctx) => void)[] = [
  (c) => c.roundRect(-0.6, -0.44, 1.2, 0.88, 0.14),
  (c) => c.ellipse(0, 0, 0.66, 0.48, 0, 0, TAU),
  // A cat
  (c) => traceSmooth(c, [[-0.6, 0.06], [-0.56, -0.3], [-0.5, -0.62], [-0.22, -0.46], [0.22, -0.46], [0.5, -0.62], [0.56, -0.3], [0.6, 0.06], [0.44, 0.38], [0, 0.48], [-0.44, 0.38]]),
  (c) => c.roundRect(-0.6, -0.44, 1.2, 0.88, 0.44),
  // A bear
  lobes([[0, 0.03, 0.48], [-0.36, -0.36, 0.15], [0.36, -0.36, 0.15]], 1.26, 0.96),
  petals(7, 0.36, 0.2, 1.24, 0.9),
  // A heart
  (c) => traceSmooth(c, [[0, -0.36], [0.3, -0.52], [0.62, -0.34], [0.6, 0.02], [0.34, 0.32], [0, 0.52], [-0.34, 0.32], [-0.6, 0.02], [-0.62, -0.34], [-0.3, -0.52]]),
  // A house
  (c) => {
    for (const [x, y] of [[-0.56, 0.46], [-0.56, -0.26], [-0.3, -0.52], [0.3, -0.52], [0.56, -0.26], [0.56, 0.46]]) c.lineTo(x, y);
    c.closePath();
  },
  // A fish
  (c) => traceSmooth(c, [[-0.74, -0.3], [-0.56, -0.2], [-0.24, -0.46], [0.24, -0.46], [0.6, -0.16], [0.66, 0.06], [0.44, 0.34], [0, 0.48], [-0.34, 0.4], [-0.56, 0.24], [-0.74, 0.34], [-0.66, 0.02]]),
  (c) => {
    for (let i = 0; i < 8; i++) {
      const [x, y] = polar(0.52, (i / 8) * TAU + Math.PI / 8);
      c.lineTo(x * 1.26, y * 0.94);
    }
    c.closePath();
  },
  // A cloud
  petals(5, 0.32, 0.25, 1.2, 0.84, 0.5),
];

// ── Food with a life of its own ─────────

function riceBall(pen: Pen, food: Food, x: number, y: number, r: number, feel: Feel, towel?: string) {
  pen.at(x, y, r, (p) => {
    p.blob(food.rice, [[0, -0.98], [0.42, -0.72], [0.92, 0.3], [0.78, 0.76], [0, 0.86], [-0.78, 0.76], [-0.92, 0.3], [-0.42, -0.72]]);
    p.box(food.nori, -0.32, 0.38, 0.64, 0.5, 0.06, 0.03);
    p.at(0, -0.1, 0.52, (q) => drawFace(q, food.rice, feel, food.pink));
    if (towel) p.box(towel, -0.42, -1.12, 0.84, 0.28, 0.1);
  }, 0, false, 0.06);
}
function sausage(pen: Pen, food: Food, x: number, y: number, r: number, turn = 0) {
  pen.at(x, y, r, (p) => {
    for (const k of [-1.5, -0.5, 0.5, 1.5]) p.limb(food.red, [[k * 0.26, 0.3], [k * 0.42, 0.74], [k * 0.66, 0.94]], [0.17, 0.14, 0.08]);
    p.box(food.red, -0.56, -0.86, 1.12, 1.3, [0.56, 0.56, 0.2, 0.2]);
    p.at(0, -0.16, 0.5, (q) => drawFace(q, food.red, 'laugh'));
  }, turn, false, 0.06);
}
function broccoli(pen: Pen, food: Food, x: number, y: number, r: number) {
  pen.at(x, y, r, (p) => {
    p.limb(light(p.look, food.green, 0.35), [[0, 0], [0, 0.8]], [0.2, 0.28]);
    for (const [a, b, s] of [[-0.44, -0.16, 0.4], [0.46, -0.14, 0.38], [0, -0.5, 0.5], [0.02, 0, 0.36]]) p.ball(food.leaf, a, b, s);
    for (const [a, b] of [[-0.5, -0.24], [0.44, -0.26], [-0.08, -0.66], [0.16, -0.42]]) p.disc(light(p.look, food.leaf, 0.3), a, b, 0.1);
  }, 0, false, 0.06);
}
function tomato(pen: Pen, food: Food, x: number, y: number, r: number, feel?: Feel) {
  pen.at(x, y, r, (p) => {
    p.ball(food.red, 0, 0, 1, 0.94);
    p.poly(food.leaf, starDots(0, -0.78, 0.5, 0.35), 0.04);
    if (feel) p.at(0, 0.12, 0.62, (q) => drawFace(q, food.red, feel));
    else p.disc(light(p.look, food.red, 0.5), -0.4, -0.3, 0.18, 0.12, -0.7);
  }, 0, false, 0.06);
}
function carrot(pen: Pen, food: Food, x: number, y: number, r: number, turn: number) {
  pen.at(x, y, r, (p) => {
    for (const k of [-1, 0, 1]) p.limb(food.leaf, [[k * 0.1, -0.8], [k * 0.36, -1.36]], [0.09, 0.12]);
    p.blob(food.orange, [[-0.36, -0.76], [0, -0.92], [0.36, -0.76], [0.2, 0.3], [0, 0.96], [-0.2, 0.3]]);
    for (const [a, b] of [[-0.14, -0.4], [0.12, -0.06], [-0.04, 0.28]]) p.line(deep(p.look, food.orange, 0.3), 0.07, [a - 0.09, b], [a + 0.09, b]);
  }, turn, false, 0.06);
}
function sandwich(pen: Pen, food: Food, tomatoSlice = true) {
  pen.poly(food.rice, [[-0.9, 0.42], [0, -0.7], [0.9, 0.42]]);
  pen.poly(food.crust, [[-0.98, 0.5], [0.98, 0.5], [0.98, 0.72], [-0.98, 0.72]]);
  pen.limb(food.green, [[-0.96, 0.46], [-0.5, 0.54], [0, 0.44], [0.5, 0.54], [0.96, 0.46]], [0.09, 0.1, 0.09, 0.1, 0.09]);
  if (tomatoSlice) pen.box(food.red, -0.8, 0.52, 1.6, 0.12, 0.05, 0.02);
}
function flag(pen: Pen, x: number, y: number, color: string, mark: string) {
  pen.line(deep(pen.look, color, 0.6), 0.02, [x, y], [x, y - 0.26]);
  pen.poly(color, [[x, y - 0.26], [x + 0.17, y - 0.24], [x + 0.13, y - 0.18], [x + 0.17, y - 0.11], [x, y - 0.12]]);
  pen.disc(mark, x + 0.07, y - 0.185, 0.026);
}
const wall = (pen: Pen, color: string, a: Dot, b: Dot) => pen.limb(color, [a, b], [0.022, 0.022]);

// ── What goes on inside. `over` comes above the rim. ─────────

interface Inside {
  inside: (pen: Pen, meal: Meal) => void;
  over?: (pen: Pen, meal: Meal) => void;
}
const LUNCHES: readonly Inside[] = [
  { // The rice takes a bath
    inside: (pen, { food, lives }) => {
      pen.flat(food.water, -0.8, -0.7, 1.6, 1.4);
      const wave = light(pen.look, food.water, 0.4);
      for (let j = -2; j < 4; j++) for (let i = -3; i < 4; i++) pen.arc(wave, 0.018, i * 0.24 + (j % 2) * 0.12, j * 0.17, 0.09, 0.3, Math.PI - 0.3);
      if (!lives) return;
      riceBall(pen, food, -0.29, -0.1, 0.2, 'shut', food.red);
      riceBall(pen, food, 0.08, -0.16, 0.18, 'laugh', food.yellow);
      riceBall(pen, food, 0.36, 0.04, 0.17, 'smile', food.green);
      pen.form(light(pen.look, food.water, 0.12), (c) => {
        c.moveTo(-0.8, 0.12);
        for (let i = 0; i < 8; i++) c.quadraticCurveTo(-0.7 + i * 0.2, 0.05, -0.6 + i * 0.2, 0.12);
        c.lineTo(0.8, 0.8);
        c.lineTo(-0.8, 0.8);
        c.closePath();
      }, 0.014);
      // The duck is an egg
      pen.at(-0.02, 0.22, 0.12, (p) => {
        p.ball(food.yellow, 0, 0.2, 1, 0.6);
        p.ball(food.yellow, 0.6, -0.5, 0.52);
        p.poly(food.orange, [[1, -0.6], [1.5, -0.4], [1, -0.3]]);
        p.disc(p.look.ink, 0.7, -0.6, 0.1);
      }, 0, false, 0.09);
    },
  },
  { // A family is moving in
    inside: (pen, { food, lives, person, floor }) => {
      pen.flat(light(pen.look, food.crust, 0.35), -0.8, -0.7, 1.6, 1.4);
      for (let i = -5; i < 6; i++) pen.line(food.crust, 0.012, [i * 0.14, -0.6], [i * 0.14, 0.6]);
      pen.flat(light(pen.look, food.pink, 0.4), -0.8, -0.7, 0.62, 1.4);
      wall(pen, floor, [-0.18, -0.7], [-0.18, 0.02]);
      pen.box(food.red, 0.1, -0.35, 0.42, 0.16, 0.05);
      pen.box(food.red, 0.06, -0.26, 0.5, 0.12, 0.05);
      pen.box(food.crust, -0.46, -0.34, 0.2, 0.18, 0.02);
      pen.line(food.brown, 0.03, [-0.46, -0.25], [-0.26, -0.25]);
      tomato(pen, food, 0.44, 0.26, 0.09);
      if (!lives) return;
      person(pen, -0.34, 0.34, 0.44, upright([-0.2, -0.56], [0.2, -0.56], { face: 0, mood: 'open' }), 0, 'none', { held: [null, (h) => h.at(-0.2, -0.04, 1, (b) => {
        b.box(food.crust, -0.2, -0.17, 0.4, 0.3, 0.02);
        b.line(food.brown, 0.03, [-0.2, -0.02], [0.2, -0.02]);
      })] });
      person(pen, -0.02, 0.36, 0.42, upright([-0.18, -0.46], [0.24, -0.72], { face: 1 }), 1, 'scarf', { held: [null, (h) => {
        h.line(food.brown, 0.03, [0, 0.2], [0, -0.3]);
        h.poly(food.yellow, [[-0.09, -0.3], [0.09, -0.3], [0.15, -0.1], [-0.15, -0.1]]);
      }] });
      person(pen, 0.22, 0.34, 0.3, upright([-0.28, -0.9], [0.28, -0.9], { face: 0, mood: 'laugh' }), 2);
    },
  },
  { // The sandwich has already left
    inside: (pen, { food, floor }) => {
      const crumb = food.crust;
      for (const [x, y, r] of [[-0.3, 0.1, 0.03], [-0.1, -0.12, 0.022], [-0.38, -0.12, 0.02], [-0.2, 0.22, 0.026], [0.02, 0.18, 0.02], [-0.02, -0.28, 0.026]]) pen.disc(crumb, x, y, r);
      for (let i = 0; i < 6; i++) pen.disc(deep(pen.look, floor, 0.42), -0.34 + i * 0.12, 0.02 - (i % 2) * 0.08 - i * 0.015, 0.036, 0.022, -0.2);
      wall(pen, deep(pen.look, floor, 0.3), [0.24, 0.02], [0.24, 0.7]);
      for (const [x, y] of [[0.34, 0.16], [0.44, 0.24], [0.34, 0.32]]) pen.ball(food.yellow, x, y, 0.06);
      flag(pen, -0.36, 0.34, food.orange, food.yellow);
    },
    over: (pen, { food, lives }) => {
      if (!lives) return;
      pen.at(0.52, -0.3, 0.26, (p) => {
        const [a, b] = [p.look.ink, food.brown];
        p.limb(b, [[-0.34, 0.7], [-0.62, 1.16]], [0.09, 0.08]);
        p.limb(b, [[0.34, 0.7], [0.5, 1.2]], [0.09, 0.08]);
        p.ball(a, -0.56, 1.2, 0.2, 0.1);
        p.ball(a, 0.6, 1.24, 0.2, 0.1);
        sandwich(p, food);
        p.at(0, 0.04, 0.42, (q) => drawFace(q, food.rice, 'proud', food.pink));
        p.limb(b, [[0.72, 0.4], [1.06, 0.7]], [0.08, 0.07]);
        p.box(food.orange, 0.78, 0.74, 0.62, 0.46, 0.08);
        p.arc(food.brown, 0.08, 1.09, 0.74, 0.14, Math.PI, TAU);
        p.limb(b, [[-0.72, 0.4], [-1.06, 0.02]], [0.08, 0.07]);
        p.box(food.green, -0.3, -0.92, 0.6, 0.3, [0.2, 0.2, 0, 0]);
        p.limb(food.green, [[-0.52, -0.6], [0.52, -0.6]], [0.07, 0.07]);
      }, 0.1, false, 0.06);
    },
  },
  { // The apple keeps watch
    inside: (pen, { food, lives, floor }) => {
      pen.flat(light(pen.look, food.yellow, 0.45), -0.8, -0.7, 0.9, 1.4);
      wall(pen, deep(pen.look, floor, 0.3), [0.1, -0.7], [0.1, 0.7]);
      for (let i = 0; i < 5; i++) pen.at(0.23 + (i % 2) * 0.17, -0.26 + Math.floor(i / 2) * 0.19 + (i % 2) * 0.09, 0.085, (p) => {
        p.ball(food.tone(290, 0.44, 0.34), 0, 0, 1);
        if (lives) p.at(0, 0, 0.7, (q) => drawFace(q, food.tone(290, 0.44, 0.34), i === 2 ? 'sleep' : 'smile'));
      }, 0, false, 0.1);
      pen.at(-0.2, 0.06, 0.27, (p) => {
        p.blob(food.red, [[0, -0.7], [0.46, -0.86], [0.92, -0.46], [0.86, 0.34], [0.4, 0.86], [0, 0.76], [-0.4, 0.86], [-0.86, 0.34], [-0.92, -0.46], [-0.46, -0.86]]);
        if (!lives) {
          p.limb(food.brown, [[0, -0.7], [0.1, -1.1]], [0.06, 0.07]);
          p.disc(light(p.look, food.red, 0.6), -0.5, -0.36, 0.14, 0.24, 0.5);
          return;
        }
        p.at(0, 0.1, 0.62, (q) => drawFace(q, food.red, 'cross'));
        // A walnut for a helmet, a skewer for a spear
        p.form(food.crust, (c) => {
          c.arc(0, -0.62, 0.62, Math.PI, TAU);
          c.closePath();
        });
        for (const x of [-0.3, 0, 0.3]) p.arc(food.brown, 0.06, x, -0.66, 0.16, Math.PI, TAU);
        p.limb(food.brown, [[0.84, 0.2], [1.12, 0.1]], [0.09, 0.09]);
        p.line(food.brown, 0.09, [1.14, 0.9], [1.14, -1.02]);
        p.poly(food.metal, [[1.14, -1.4], [1.3, -0.98], [0.98, -0.98]]);
        p.limb(food.brown, [[-0.84, 0.2], [-1.1, 0.4]], [0.09, 0.09]);
        p.ball(food.orange, -1.14, 0.38, 0.38, 0.44);
        p.disc(food.yellow, -1.14, 0.38, 0.17);
      }, 0, false, 0.06);
    },
  },
  { // The cat's own lunch
    inside: (pen, { food, floor }) => {
      const bone = light(pen.look, food.rice, 0.3);
      pen.at(-0.12, -0.08, 0.32, (p) => {
        for (const [color, more] of [[deep(p.look, bone, 0.6), 0.07], [bone, 0]] as const) {
          p.stroke(color, 0.1 + more, (c) => {
            c.moveTo(-0.9, 0);
            c.lineTo(0.6, 0);
            for (const x of [-0.5, -0.16, 0.18]) {
              c.moveTo(x - 0.1, -0.36);
              c.lineTo(x, 0);
              c.lineTo(x - 0.1, 0.36);
            }
          });
          p.facet(color, [-0.8 - more, 0], [-1.26 - more, -0.4 - more], [-1.1 - more, 0], [-1.26 - more, 0.4 + more]);
        }
        p.blob(bone, [[0.46, -0.36], [0.84, -0.3], [1.16, 0.04], [0.84, 0.32], [0.46, 0.36]]);
        p.line(p.look.ink, 0.06, [0.68, -0.14], [0.8, 0]);
        p.line(p.look.ink, 0.06, [0.8, -0.14], [0.68, 0]);
      }, 0.12);
      wall(pen, deep(pen.look, floor, 0.3), [-0.7, 0.13], [0.7, 0.13]);
      for (let i = 0; i < 14; i++) pen.ball(i % 3 ? food.brown : food.crust, -0.42 + (i % 7) * 0.11, 0.2 + Math.floor(i / 7) * 0.09 + (i % 2) * 0.03, 0.05, 0.036, i);
      pen.at(0.38, 0.24, 0.1, (p) => {
        p.limb(food.pink, [[-0.8, 0.2], [-1.4, 0.5], [-1.9, 0.1]], [0.08, 0.07, 0.05]);
        p.ball(food.metal, 0, 0, 1, 0.66);
        p.ball(food.pink, 0.4, -0.56, 0.3);
        p.disc(p.look.ink, 0.62, -0.14, 0.1);
      }, 0, false, 0.09);
    },
  },
  { // Sausages at sea
    inside: (pen, { food, lives }) => {
      for (let i = -4; i < 6; i++) pen.curve(i % 2 ? food.yellow : light(pen.look, food.yellow, 0.35), 0.085, Array.from({ length: 9 }, (_, k): Dot => [-0.8 + k * 0.2, i * 0.095 + (k % 2 ? 0.045 : -0.045)]));
      broccoli(pen, food, 0.36, -0.12, 0.17);
      if (!lives) return;
      sausage(pen, food, -0.28, -0.06, 0.19, -0.2);
      sausage(pen, food, 0.06, 0.16, 0.17, 0.15);
      for (let i = 0; i < 2; i++) pen.curve(food.yellow, 0.085, Array.from({ length: 9 }, (_, k): Dot => [-0.8 + k * 0.2, 0.3 + i * 0.1 + (k % 2 ? 0.04 : -0.04)]));
    },
  },
  { // Steam bath for dumplings
    inside: (pen, { food, lives }) => {
      for (let i = -6; i < 7; i++) pen.flat(i % 2 ? food.crust : light(pen.look, food.crust, 0.3), i * 0.11, -0.7, 0.11, 1.4);
      for (const [i, [x, y]] of ([[-0.3, -0.12], [0.04, -0.2], [0.34, 0], [-0.14, 0.2], [0.2, 0.24]] as Dot[]).entries()) pen.at(x, y, 0.16, (p) => {
        p.ball(food.rice, 0, 0.1, 1, 0.84);
        for (const k of [-1, 0, 1]) p.curve(deep(p.look, food.rice, 0.24), 0.07, [[k * 0.4, -0.3], [k * 0.14, -0.62], [0, -0.74]]);
        p.ball(food.rice, 0, -0.76, 0.2, 0.15);
        if (lives) p.at(0, 0.16, 0.56, (q) => drawFace(q, food.rice, (['shut', 'laugh', 'open', 'sleep', 'smile'] as const)[i], food.pink));
      }, 0, false, 0.07);
      for (const x of [-0.12, 0.22]) pen.curve(light(pen.look, food.water, 0.6), 0.03, [[x, 0.04], [x + 0.05, -0.02], [x - 0.02, -0.1], [x + 0.04, -0.18]]);
    },
  },
  { // Camping
    inside: (pen, { food, lives, person }) => {
      pen.flat(food.green, -0.8, -0.7, 1.6, 1.4);
      for (const [x, y] of [[-0.5, 0.02], [-0.12, -0.3], [0.44, -0.06], [0.1, 0.3], [-0.3, 0.3]]) for (const k of [-1, 0, 1]) pen.line(food.leaf, 0.022, [x, y], [x + k * 0.04, y - 0.07]);
      pen.at(-0.24, -0.04, 0.3, (p) => {
        sandwich(p, food, false);
        p.facet(food.brown, [0, -0.36], [0.28, 0.42], [-0.28, 0.42]);
      }, 0, false, 0.05);
      broccoli(pen, food, 0.4, -0.28, 0.15);
      broccoli(pen, food, 0.14, -0.32, 0.12);
      for (const s of [-1, 1]) pen.limb(food.brown, [[0.16 - s * 0.1, 0.32], [0.16 + s * 0.1, 0.27]], [0.02, 0.02]);
      pen.blob(food.orange, [[0.08, 0.26], [0.11, 0.12], [0.16, 0.05], [0.21, 0.12], [0.24, 0.26]]);
      pen.blob(food.yellow, [[0.12, 0.26], [0.16, 0.13], [0.2, 0.26]], 0);
      if (!lives) return;
      person(pen, 0.4, 0.38, 0.38, { hip: [0, -0.2], neck: [0.02, -0.52], hands: [[-0.3, -0.44], [-0.26, -0.36]], feet: [[-0.28, -0.03], [-0.2, 0]], face: -1, mood: 'smile' }, 0, 'bobble', { held: [(h) => {
        h.line(food.brown, 0.024, [0, 0], [-0.26, -0.06]);
        h.box(food.rice, -0.34, -0.12, 0.12, 0.1, 0.03);
      }, null] });
      person(pen, -0.08, 0.38, 0.36, { hip: [0, -0.2], neck: [-0.02, -0.52], hands: [[0.24, -0.42], [0.2, -0.36]], feet: [[0.26, -0.03], [0.18, 0]], face: 1, mood: 'laugh' }, 1);
    },
  },
  { // A day on the fried egg
    inside: (pen, { food, lives, person }) => {
      pen.flat(food.tone(200, 0.6, 0.5), -0.8, -0.7, 1.6, 1.4);
      pen.blob(food.rice, [[-0.44, -0.2], [-0.16, -0.36], [0.2, -0.3], [0.48, -0.16], [0.4, 0.14], [0.48, 0.3], [0.1, 0.36], [-0.2, 0.28], [-0.48, 0.24], [-0.38, 0.02]]);
      pen.ball(food.yellow, 0, -0.02, 0.25, 0.22);
      pen.disc(light(pen.look, food.yellow, 0.6), -0.1, -0.12, 0.05, 0.03, -0.6);
      if (!lives) return;
      person(pen, 0.04, 0.05, 0.4, { hip: [0.1, 0.02], neck: [-0.2, -0.04], hands: [[-0.42, -0.16], [-0.36, 0.1]], feet: [[0.5, 0.02], [0.46, 0.12]], face: 0, mood: 'shut', legs: [1, 1] }, 0, 'straw');
      pen.line(food.brown, 0.02, [-0.3, 0.2], [-0.28, -0.12]);
      pen.form(food.red, (c) => {
        c.moveTo(-0.5, -0.08);
        c.quadraticCurveTo(-0.28, -0.44, -0.06, -0.1);
        c.quadraticCurveTo(-0.28, -0.16, -0.5, -0.08);
      });
      pen.limb(food.yellow, [[0.36, 0.2], [0.34, 0.02]], [0.034, 0.03]);
      pen.at(0.38, 0.12, 0.09, (p) => {
        p.ball(food.pink, 0, 0, 1, 0.9);
        p.at(0, 0, 0.7, (q) => drawFace(q, food.pink, 'smile'));
      }, 0, false, 0.1);
    },
  },
  { // In the broccoli wood
    inside: (pen, { food, lives, beast }) => {
      pen.flat(light(pen.look, food.leaf, 0.42), -0.8, -0.7, 1.6, 1.4);
      for (const [x, y, r] of [[-0.46, -0.24, 0.17], [-0.16, -0.3, 0.15], [0.16, -0.28, 0.17], [0.46, -0.2, 0.15]]) broccoli(pen, food, x, y, r);
      if (lives) {
        beast(pen, 'rabbit', -0.12, 0.34, 0.44, { hands: [[-0.2, -0.36], [0.22, -0.42]], held: [null, (h) => carrot(h, food, 0.02, -0.08, 0.17, 2.7)] }, { top: food.red });
        beast(pen, 'fox', 0.26, 0.34, 0.38, { hands: [[-0.2, -0.36], [0.2, -0.36]], mood: 'puff', turn: -0.8 });
      } else carrot(pen, food, 0, 0.1, 0.2, 1.2);
      broccoli(pen, food, -0.44, 0.16, 0.16);
      broccoli(pen, food, 0.48, 0.2, 0.14);
    },
  },
  { // Full, and all of them at school
    inside: (pen, { food, lives, floor }) => {
      pen.flat(food.rice, -0.8, -0.7, 0.86, 1.4);
      pen.ball(food.red, -0.26, -0.02, 0.1);
      if (lives) pen.at(-0.26, -0.02, 0.062, (p) => drawFace(p, food.red, 'laugh'));
      for (const [x, y] of [[-0.42, -0.2], [-0.12, -0.22], [-0.42, 0.18], [-0.1, 0.2], [-0.27, 0.26], [-0.26, -0.28]]) for (const k of [-1, 1]) pen.line(food.nori, 0.022, [x + k * 0.03, y], [x + k * 0.03 + 0.02, y + 0.02]);
      wall(pen, deep(pen.look, floor, 0.3), [0.06, -0.7], [0.06, 0.7]);
      wall(pen, deep(pen.look, floor, 0.3), [0.06, 0], [0.8, 0]);
      for (const [i, [x, y]] of ([[0.18, -0.24], [0.36, -0.16], [0.2, -0.08]] as Dot[]).entries()) tomato(pen, food, x, y, 0.085, lives ? (['smile', 'sleep', 'open'] as const)[i] : undefined);
      for (const [x, y] of [[0.17, 0.16], [0.33, 0.14], [0.25, 0.28]]) pen.at(x, y, 0.09, (p) => {
        p.box(food.yellow, -0.9, -0.66, 1.8, 1.32, 0.3);
        p.curve(deep(p.look, food.yellow, 0.3), 0.12, [[-0.4, 0.1], [0, -0.3], [0.36, 0], [0, 0.24]]);
      }, 0, false, 0.09);
    },
  },
];

// ── Beside the boxes ─────────

function besides(pen: Pen, food: Food, what: number, color: string) {
  if (what === 0) for (const s of [-1, 1]) pen.limb(color, [[-0.34, s * 0.05], [0.34, s * 0.03]], [0.026, 0.014]);
  else if (what === 1) {
    pen.limb(food.metal, [[-0.32, 0], [0.12, 0]], [0.03, 0.02]);
    pen.form(food.metal, (c) => c.roundRect(0.08, -0.08, 0.12, 0.16, 0.05));
    for (const y of [-0.06, 0, 0.06]) pen.limb(food.metal, [[0.18, y], [0.32, y]], [0.016, 0.012]);
  } else if (what === 2) {
    pen.box(color, -0.17, -0.2, 0.34, 0.42, 0.03);
    pen.poly(light(pen.look, color, 0.4), [[-0.17, -0.2], [-0.1, -0.32], [0.1, -0.32], [0.17, -0.2]]);
    pen.line(food.rice, 0.034, [0.04, -0.28], [0.08, -0.44], [0.16, -0.48]);
    pen.at(0, 0.02, 0.12, (p) => drawFace(p, color, 'smile'), 0, false, 0.1);
  } else if (what === 3) {
    pen.ball(color, 0, 0, 0.22);
    pen.disc(food.brown, 0, 0, 0.16);
    pen.disc(light(pen.look, food.brown, 0.35), -0.03, -0.04, 0.06, 0.04);
    pen.stroke(color, 0.05, (c) => c.arc(0.25, 0, 0.07, -1.6, 1.6));
  } else {
    pen.ball(food.crust, 0, 0, 0.17);
    for (const [x, y] of [[-0.07, -0.05], [0.06, -0.08], [0.03, 0.06], [-0.05, 0.08], [0.1, 0.02]]) pen.disc(food.brown, x, y, 0.026);
  }
}

const [WIDE, HIGH] = [1.62, 1.3];

// scheme-mode: semantic — a checked cloth from the ground, boxes in the foreground colours, food in its natural hues
export const lunchBoxSurprises: PatternGenerator = {
  name: 'lunch-box-surprises',
  displayName: 'Lunch Box Surprises',
  description:
    'Every lunch box hides another life: in one the rice takes a bath, in one a tiny family is moving in, a sandwich has already left with its suitcase, the apple keeps watch, and somebody has been given the lunch of the cat.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const boxSize = getParam(options, paramDefs, 'boxSize');
    const boxDesigns = getParam(options, paramDefs, 'boxDesigns');
    const dwellers = getParam(options, paramDefs, 'dwellers');
    const { pen, hx, hy, see, look, tone } = openStage(ctx, options, colors, getParam(options, paramDefs, 'granularity'), 0.33 * boxSize, 68, 0.012);
    const { ink, pale, night } = look;
    const [slideX, slideY, order, cloth, weave] = rolls(forkRand(rand), 5);
    const place = forkPlaces(rand);
    const dress = forkPlaces(rand);
    const lunchDeck = deckOf(rand, LUNCHES.length);
    const shapeDeck = deckOf(rand, SHAPES.length);
    const armRand = forkRand(rand);

    const food: Food = {
      tone,
      rice: lerpColor(pale, tone(46, 0.9, 0.95), 0.12),
      nori: lerpColor(ink, tone(150, 0.3, 0.2), 0.3),
      red: tone(6, 0.52, 0.42),
      orange: tone(24, 0.66, 0.6),
      yellow: tone(46, 0.8, 0.82),
      green: tone(110, 0.68, 0.62),
      leaf: tone(140, 0.44, 0.34),
      brown: tone(24, 0.32, 0.24),
      crust: tone(34, 0.66, 0.7),
      pink: tone(350, 0.72, 0.72),
      water: tone(195, 0.68, 0.6),
      metal: lerpColor(pale, tone(210, 0.6, 0.6), 0.35),
    };
    const paints = [tone(212, 0.44, 0.3), tone(6, 0.5, 0.42), tone(150, 0.46, 0.5), tone(44, 0.76, 0.7), tone(300, 0.46, 0.24), tone(345, 0.72, 0.8), tone(188, 0.6, 0.6), lerpColor(ink, pale, 0.24)];

    // Checks: two bands of colour cross
    const hue = [6, 212, 150, 44, 345][Math.floor(cloth * 5)];
    const ground = night ? lerpColor(ink, tone(hue, 0.34, 0.3), 0.42) : lerpColor(tone(hue, 0.9, 0.95), pale, 0.6);
    const strong = night ? lerpColor(ground, tone(hue, 0.52, 0.5), 0.5) : lerpColor(ground, tone(hue, 0.66, 0.62), 0.55);
    pen.flat(ground, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    const check = 0.26 + 0.1 * weave;
    for (const k of repeats(slideX, check * 2, hx)) pen.flat(withAlpha(strong, 0.5), slideX + k * check * 2, -hy - 0.1, check, hy * 2 + 0.2);
    for (const k of repeats(slideY, check * 2, hy)) pen.flat(withAlpha(strong, 0.5), -hx - 0.1, slideY + k * check * 2, hx * 2 + 0.2, check);

    const shade = withAlpha(ink, night ? 0.4 : 0.22);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];
    const start = Math.floor(order * 121);
    for (const row of repeats(offY, HIGH, hy)) {
      const shift = offX + wrap(row, 2) * WIDE * 0.5;
      for (const col of repeats(shift, WIDE, hx)) {
        const own = rolls(place(row, col), 14);
        const x = shift + col * WIDE + (own[0] - 0.5) * 0.12;
        const y = offY + row * HIGH + (own[1] - 0.5) * 0.12;
        if (!see(x, y, 1)) continue;
        const index = start + col + row * 4;
        const shape = SHAPES[dealt(shapeDeck.filter((k) => k < boxDesigns), index * 3)];
        const color = paints[wrap(index * 5 + Math.floor(own[2] * 2), 8)];
        const second = distinct(color, [paints[wrap(index * 5 + 3, 8)], pale, ink], 90);
        const lunch = LUNCHES[dealt(lunchDeck, index)];
        const turn = (own[3] - 0.5) * 0.34;
        const box = distinct(ground, [color, deep(look, color, 0.4), light(look, color, 0.4)], 50);
        const meal: Meal = {
          food,
          floor: light(look, box, 0.5),
          lives: own[4] < dwellers,
          own: own.slice(5),
          person: (p, px, py, size, pose, k, hat = 'none', extra = {}) => {
            const wear = wearOf(look, dress(row, col, k), food.rice, paints);
            p.at(px, py, size, (q) => drawPerson(q, { ...wear, hat, child: k > 1, build: 1 }, pose, extra), 0, false, 0.028);
          },
          beast: (p, kind, px, py, size, pose, gear = {}) => p.at(px, py, size, (q) => drawBeast(q, coatOf(look, kind, food.leaf), pose, gear), 0, false, 0.028),
        };
        // Things beside the box, then its lid, then the box
        const [bx, by] = [shift + (col + 0.5) * WIDE, offY + row * HIGH + 0.02];
        pen.at(bx, by, 1, (p) => besides(p, food, Math.floor(own[6] * 5), paints[wrap(index + 2, 8)]), own[6] < 0.4 ? 1.57 + (own[7] - 0.5) * 0.4 : (own[7] - 0.5) * 0.7);
        const s = own[8] < 0.5 ? -1 : 1;
        pen.at(x + s * 0.2, y - 0.16, 0.94, (p) => {
          p.at(0.03, 0.05, 1, (q) => q.form(shade, shape, 0));
          p.form(color, shape, 0.03);
          p.clip(shape, () => ornament(p, index, second, light(look, second, 0.4), [-0.8, -0.7, 0.8, 0.7], 0.19));
          p.stroke(deep(look, color, 0.4), 0.03, shape);
        }, turn + s * (0.24 + own[9] * 0.16));
        pen.at(x, y, 1, (p) => {
          p.at(0.03, 0.07, 1, (q) => q.form(shade, shape, 0));
          p.form(box, shape, 0.03);
          p.at(0, 0, 0.88, (q) => {
            q.form(meal.floor, shape, 0.026);
            q.clip(shape, () => lunch.inside(q, meal));
            q.stroke(deep(look, box, 0.5), 0.026, shape);
          });
          p.stroke(light(look, box, 0.45), 0.018, (c) => c.ellipse(-0.2, -0.05, 0.4, 0.36, 0, Math.PI * 1.02, Math.PI * 1.2));
          lunch.over?.(p, meal);
        }, turn);
      }
    }

    // Children reach in from the edges of what is seen
    const scale = getOversampleScale(options);
    const [ex, ey] = [hx / scale, hy / scale];
    for (let i = -14; i <= 14; i++) {
      const own = rolls(armRand, 7);
      const down = i % 2 === 0 ? 1 : -1;
      const x = i * 1.05 + (own[0] - 0.5) * 0.7;
      if (Math.abs(x) > ex + 0.2) continue;
      const lean = (own[1] - 0.5) * 0.7;
      const skin = pick(look.skins, own[2]);
      const sleeve = distinct(skin, [paints[Math.floor(own[3] * 8)], ...paints], 90);
      const to: Dot = [x + lean * 0.5, down * (ey - 0.24 - own[4] * 0.16)];
      reachingArm(pen, skin, sleeve, distinct(sleeve, [pale, ink], 80), [x, down * (ey + 0.36)], to, 0.23, own[5] < 0.5 ? 1 : -1, (hand) => {
        if (own[6] < 0.36) {
          for (const s of [-1, 1]) hand.limb(food.brown, [[-0.3, s * 0.1], [1.4, s * 0.12]], [0.05, 0.03], 0.03);
          hand.at(1.45, 0, 0.26, (q) => q.ball(food.red, 0, 0, 1), 0, false, 0.12);
        } else if (own[6] < 0.68) {
          hand.limb(food.metal, [[-0.2, 0], [0.9, 0]], [0.06, 0.05], 0.04);
          for (const s of [-1, 0, 1]) hand.limb(food.metal, [[0.9, 0], [1.02, s * 0.14], [1.34, s * 0.14]], [0.05, 0.05, 0.035], 0.04);
        }
      });
    }
    ctx.restore();
  },
};
