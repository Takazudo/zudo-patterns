import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shipSize', label: 'Ship Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'shieldDesigns', label: 'Shield Designs', min: 1, max: 11, step: 1, defaultValue: 11 },
  { type: 'slider', key: 'customers', label: 'Customers', min: 0.5, max: 1, step: 0.05, defaultValue: 1 },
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

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

/** Colours by hue and brightness. `plain` is the brightness that keeps things apart when the palette has hardly any hue. */
type Tone = (hue: number, level: number, plain?: number) => string;

function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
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

interface Salon {
  look: Look;
  hairs: readonly string[];
  cloths: readonly string[];
  metal: string;
  wood: string;
  gold: string;
  red: string;
  towel: string;
  rose: string;
}

type Beard = 'bush' | 'plaits' | 'braid' | 'fork' | 'curlers' | 'none' | 'square' | 'bow' | 'bits';
type Look3 = 'calm' | 'fierce' | 'shut' | 'shock' | 'happy';
interface Norseman {
  skin: string;
  hair: string;
  tunic: string;
  beard: Beard;
  mood: Look3;
  hat?: 'helmet' | 'knit' | 'band' | 'towel' | 'none';
  hatColor?: string;
  hands?: readonly [Dot, Dot];
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  /** Long hair at the sides */
  sides?: boolean;
  /** A cape against the hair that falls */
  cape?: string;
  turn?: number;
}

/** From the belt up, on y = 0, about 0.95 high */
function norseman(pen: Pen, salon: Salon, man: Norseman) {
  const { look } = pen;
  const { skin, hair, tunic, beard, mood, hat = 'none', hatColor = salon.metal, hands = [[-0.2, -0.12], [0.2, -0.12]], held, sides = true, cape, turn = 0 } = man;
  const strand = deep(look, hair, 0.3);
  const curler = distinct(hair, [salon.rose, look.pale], 80);
  pen.blob(cape ?? tunic, [[-0.13, -0.46], [0.13, -0.46], [0.27, -0.34], [0.31, 0.06], [-0.31, 0.06], [-0.27, -0.34]]);
  if (!cape) pen.line(light(look, tunic, 0.5), 0.03, [-0.28, -0.08], [0.28, -0.08]);
  const dx = turn * 0.045;
  if (sides) for (const s of [-1, 1]) pen.limb(hair, [[s * 0.16, -0.76], [s * 0.26, -0.58], [s * 0.25, -0.34]], [0.06, 0.08, 0.035]);
  pen.ball(skin, 0, -0.64, 0.205, 0.215);
  for (const s of [-1, 1]) pen.ball(skin, s * 0.21, -0.62, 0.04, 0.05);
  // Hair or something on it
  if (hat === 'none' || hat === 'band') {
    pen.blob(hair, [[-0.23, -0.64], [-0.22, -0.82], [0, -0.92], [0.22, -0.82], [0.23, -0.64], [0.13, -0.74], [0, -0.77], [-0.13, -0.74]]);
    if (hat === 'band') pen.curve(hatColor, 0.045, [[-0.2, -0.75], [0, -0.79], [0.2, -0.75]]);
  } else if (hat === 'towel') {
    pen.blob(salon.towel, [[-0.24, -0.68], [-0.24, -0.86], [0.02, -1.04], [0.24, -0.88], [0.24, -0.68], [0, -0.75]]);
    pen.curve(deep(look, salon.towel, 0.25), 0.022, [[-0.16, -0.76], [0, -0.88], [0.16, -0.94]]);
  } else {
    pen.form(hatColor, (c) => {
      c.moveTo(-0.23, -0.7);
      c.bezierCurveTo(-0.24, -1, 0.24, -1, 0.23, -0.7);
      c.quadraticCurveTo(0, -0.78, -0.23, -0.7);
    });
    if (hat === 'helmet') {
      pen.box(salon.gold, -0.025, -0.93, 0.05, 0.3, 0.02);
      pen.curve(salon.gold, 0.045, [[-0.23, -0.71], [0, -0.77], [0.23, -0.71]]);
    } else {
      pen.limb(light(look, hatColor, 0.5), [[-0.22, -0.71], [0, -0.77], [0.22, -0.71]], [0.036, 0.036, 0.036]);
      pen.ball(light(look, hatColor, 0.5), 0, -0.95, 0.055);
    }
  }
  // Beard
  const tie = (x: number, y: number, r = 0.03) => pen.ball(distinct(hair, [salon.gold, salon.red], 70), x, y, r);
  const plait = (points: readonly Dot[], w: number) => {
    const spots = sampleLimb(points, points.map((_, i) => w * (1 - (i / points.length) * 0.4)), 3);
    for (const [i, [x, y, r]] of spots.entries()) pen.ball(i % 2 ? hair : light(look, hair, 0.14), x, y, r, r * 0.8);
  };
  const chin: Dot[] = beard === 'bush' || beard === 'bow' || beard === 'curlers'
    ? [[-0.22, -0.62], [-0.3, -0.4], [-0.22, -0.14], [0, -0.04], [0.22, -0.14], [0.3, -0.4], [0.22, -0.62], [0, -0.52]]
    : beard === 'fork'
      ? [[-0.22, -0.62], [-0.26, -0.36], [-0.2, -0.02], [-0.04, -0.3], [0.04, -0.3], [0.2, -0.02], [0.26, -0.36], [0.22, -0.62], [0, -0.52]]
      : beard === 'square'
        ? [[-0.22, -0.62], [-0.26, -0.4], [-0.25, -0.14], [-0.2, -0.1], [0.2, -0.1], [0.25, -0.14], [0.26, -0.4], [0.22, -0.62], [0, -0.52]]
        : [[-0.22, -0.62], [-0.2, -0.42], [0, -0.32], [0.2, -0.42], [0.22, -0.62], [0, -0.52]];
  if (beard === 'plaits') for (const s of [-1, 1]) {
    plait([[s * 0.1, -0.42], [s * 0.15, -0.24], [s * 0.13, -0.04]], 0.065);
    tie(s * 0.13, -0.05);
  }
  if (beard === 'braid') {
    plait([[0, -0.4], [0.01, -0.2], [-0.02, 0]], 0.085);
    tie(-0.02, -0.01, 0.036);
  }
  if (beard !== 'none' && beard !== 'bits') {
    pen.blob(hair, chin);
    if (beard === 'bush' || beard === 'square' || beard === 'fork' || beard === 'bow') for (const s of [-1, 1]) pen.curve(strand, 0.022, [[s * 0.12, -0.42], [s * 0.15, -0.3], [s * 0.1, -0.18]]);
    if (beard === 'curlers') for (const [x, y] of [[-0.15, -0.38], [0.15, -0.38], [-0.1, -0.22], [0.1, -0.22], [0, -0.1]]) {
      pen.box(curler, x - 0.07, y - 0.034, 0.14, 0.068, 0.02);
      pen.line(deep(look, curler, 0.4), 0.014, [x - 0.03, y - 0.03], [x - 0.03, y + 0.03]);
    }
    if (beard === 'bow') {
      for (const s of [-1, 1]) pen.poly(salon.red, [[0, -0.14], [s * 0.13, -0.21], [s * 0.13, -0.07]]);
      pen.ball(salon.red, 0, -0.14, 0.03);
    }
  } else if (beard === 'bits') for (const [x, y] of [[-0.12, -0.48], [0.1, -0.47], [0, -0.44]]) pen.disc(hair, x, y, 0.024);
  // Face
  const feature = distinct(skin, [look.ink, look.pale], 55);
  const mouth = distinct(beard === 'none' || beard === 'bits' ? skin : hair, [look.ink, look.pale], 55);
  if (mood === 'shock') pen.disc(mouth, dx, -0.47, 0.035, 0.045);
  else if (mood === 'fierce') pen.arc(mouth, 0.024, dx, -0.42, 0.05, Math.PI * 1.15, Math.PI * 1.85);
  else pen.arc(mouth, 0.024, dx, -0.51, 0.06, 0.4, Math.PI - 0.4);
  if (beard !== 'none' && beard !== 'bits') for (const s of [-1, 1]) pen.limb(light(look, hair, 0.16), [[dx, -0.545], [s * 0.1 + dx, -0.53], [s * 0.18 + dx, -0.57]], [0.034, 0.036, 0.01]);
  for (const s of [-1, 1]) {
    const x = s * 0.08 + dx;
    if (mood === 'shut' || mood === 'happy') pen.arc(feature, 0.022, x, mood === 'happy' ? -0.64 : -0.67, 0.032, mood === 'happy' ? Math.PI : 0, mood === 'happy' ? TAU : Math.PI);
    else pen.disc(feature, x, -0.65, 0.021, 0.026);
    const [inner, outer] = mood === 'fierce' ? [-0.69, -0.74] : mood === 'shock' ? [-0.75, -0.73] : [-0.72, -0.71];
    pen.limb(strand, [[x - s * 0.04, inner], [x + s * 0.05, outer]], [0.017, 0.012], 0);
  }
  pen.ball(lerpColor(skin, near(look, 8, 0.5), look.single ? 0 : 0.2), dx * 1.3, -0.59, 0.042, 0.04, 0, 0.016);
  // Arms
  for (const i of [0, 1] as const) {
    const s = i ? 1 : -1;
    const start: Dot = [s * 0.22, -0.34];
    const free = !cape || Math.hypot(hands[i][0] - s * 0.2, hands[i][1] + 0.12) > 0.05;
    if (!free) continue;
    const joint = bent(start, hands[i], 0.17, 0.17, s);
    pen.limb(cape ? tunic : tunic, [start, joint, hands[i]], [0.062, 0.054, 0.046]);
    const thing = held?.[i];
    if (thing) pen.at(...hands[i], 1, thing);
    pen.ball(skin, ...hands[i], 0.05);
  }
}

// ── Shields, a radius of one ─────────

function shield(pen: Pen, kind: number, a: string, b: string, metal: string) {
  const rim = (c: Ctx) => c.arc(0, 0, 1, 0, TAU);
  pen.form(a, rim);
  pen.clip(rim, () => {
    if (kind === 0) for (let i = 0; i < 4; i++) pen.form(b, (c) => {
      c.moveTo(0, 0);
      c.quadraticCurveTo(...polar(0.8, (i * TAU) / 4 + 0.7), ...polar(1.1, (i * TAU) / 4));
      c.arc(0, 0, 1.1, (i * TAU) / 4, (i * TAU) / 4 + 0.78);
      c.quadraticCurveTo(...polar(0.8, (i * TAU) / 4 + 1.5), 0, 0);
    }, 0);
    else if (kind === 1) for (const r of [0.72, 0.36]) pen.arc(b, 0.17, 0, 0, r, 0, TAU);
    else if (kind === 2) for (let i = 0; i < 6; i++) pen.disc(b, ...polar(0.64, (i * TAU) / 6), 0.17);
    else if (kind === 3) pen.poly(b, starDots(0, 0, 1.02, 0.44, 7), 0);
    else if (kind === 4) for (let i = -2; i < 3; i++) pen.line(b, 0.18, [-1, i * 0.52 + 0.3], [0, i * 0.52 - 0.2], [1, i * 0.52 + 0.3]);
    else if (kind === 5) pen.stroke(b, 0.17, (c) => {
      for (let i = 0; i < 40; i++) c.lineTo(...polar(0.12 + i * 0.022, i * 0.36));
    });
    else if (kind === 6) for (let i = 0; i < 8; i += 2) pen.form(b, (c) => {
      c.moveTo(0, 0);
      c.arc(0, 0, 1.1, (i * TAU) / 8, ((i + 1) * TAU) / 8);
      c.closePath();
    }, 0);
    else if (kind === 7) pen.blob(b, [[-1.1, -1.1], [1.1, -1.1], [1.1, -0.1], [0.5, 0.26], [0, 0], [-0.5, -0.26], [-1.1, 0.1]], 0);
    else if (kind === 8) for (let i = 0; i < 3; i++) pen.arc(b, 0.15, ...polar(0.42, (i * TAU) / 3 - 1.57), 0.38, 0, TAU);
    else if (kind === 9) {
      pen.blob(b, [[-0.62, 0], [-0.1, -0.32], [0.44, 0], [-0.1, 0.32]], 0);
      pen.facet(b, [0.3, 0], [0.78, -0.3], [0.78, 0.3]);
    } else for (let j = -2; j < 2; j++) for (let i = -2; i < 2; i++) if ((i + j) % 2 === 0) pen.flat(b, i * 0.5, j * 0.5, 0.5, 0.5);
  });
  pen.arc(metal, 0.13, 0, 0, 0.94, 0, TAU);
  pen.ball(metal, 0, 0, 0.24, 0.24, 0, 0.07);
}

// ── Tools in a hand at (0, 0) ─────────

const comb = (color: string, size: number, turn: number) => (pen: Pen) => pen.at(0, 0, size, (p) => {
  for (let i = 0; i < 8; i++) p.line(color, 0.05, [-0.42 + i * 0.12, 0], [-0.42 + i * 0.12, 0.3]);
  p.box(color, -0.5, -0.12, 1, 0.16, 0.06);
}, turn);
const scissors = (salon: Salon, size: number, turn: number) => (pen: Pen) => pen.at(0, 0, size, (p) => {
  for (const s of [-1, 1]) {
    p.arc(deep(p.look, salon.red, 0.5), 0.13, -0.24, s * 0.15, 0.12, 0, TAU);
    p.arc(salon.red, 0.08, -0.24, s * 0.15, 0.12, 0, TAU);
    p.poly(salon.metal, [[-0.12, s * 0.1], [0.1, -s * 0.04], [0.82, -s * 0.24], [0.12, -s * 0.14 + 0.02]]);
  }
  p.ball(salon.gold, 0.06, 0, 0.05);
}, turn);

interface Chair {
  salon: Salon;
  /** A member of the crew with looks of their own */
  man: (k: number, more: Partial<Norseman>) => Norseman;
  own: readonly number[];
}

/** Two at a time, about 1.3 wide. The mast stands at x = 0.78. */
const SERVICES: readonly ((pen: Pen, chair: Chair) => void)[] = [
  // Braided to the mast
  (pen, { salon, man }) => {
    const he = man(0, { beard: 'none', mood: 'shock', hat: 'helmet', hands: [[-0.3, -0.5], [0.3, -0.16]] });
    pen.at(-0.32, 0, 1, (p) => norseman(p, salon, { ...he, beard: 'bush' }));
    const spots = sampleLimb([[-0.24, -0.2], [0.1, -0.12], [0.44, -0.3], [0.78, -0.52]], [0.11, 0.085, 0.075, 0.06], 5);
    for (const [i, [x, y, r]] of spots.entries()) pen.ball(i % 2 ? he.hair : light(pen.look, he.hair, 0.16), x, y, r, r * 0.86);
    for (const y of [-0.62, -0.54, -0.46, -0.38]) pen.limb(he.hair, [[0.69, y + 0.03], [0.87, y - 0.03]], [0.04, 0.04]);
    pen.at(0.32, 0, 0.8, (p) => norseman(p, salon, man(1, { beard: 'square', mood: 'happy', hat: 'knit', hands: [[-0.12, -0.24], [0.26, -0.42]] })));
  },
  // A little off the sides
  (pen, { salon, man }) => {
    pen.at(0.2, 0, 1.08, (p) => norseman(p, salon, man(0, { beard: 'fork', mood: 'fierce', hat: 'none', cape: salon.towel })));
    pen.at(-0.42, 0, 0.94, (p) => norseman(p, salon, man(1, { beard: 'plaits', mood: 'shock', hat: 'band', turn: 1, hands: [[-0.3, -0.24], [0.27, -0.6]], held: [comb(salon.gold, 0.26, 0.2), scissors(salon, 0.42, -0.1)] })));
  },
  // The sheep waits its turn
  (pen, { salon, man }) => {
    pen.at(-0.3, 0.12, 0.98, (p) => drawBeast(p, coatOf(pen.look, 'sheep', salon.wood), { hands: [[-0.12, -0.36], [0.12, -0.36]], mood: 'shut', held: [null, (h) => {
      // It reads what lies about in every salon
      h.poly(salon.red, [[-0.12, -0.12], [-0.27, -0.09], [-0.27, 0.1], [-0.12, 0.08]]);
      h.poly(light(h.look, salon.red, 0.4), [[-0.12, -0.12], [0.03, -0.09], [0.03, 0.1], [-0.12, 0.08]]);
    }] }, {}));
    pen.at(0.3, 0, 1, (p) => norseman(p, salon, man(0, { beard: 'curlers', mood: 'shut', hat: 'towel', cape: salon.rose })));
  },
  // The mirror is a shield
  (pen, { salon, man }) => {
    pen.at(-0.3, 0, 1, (p) => norseman(p, salon, man(0, { beard: 'bow', mood: 'happy', turn: 1, hat: 'none', hands: [[-0.2, -0.12], [0.12, -0.22]] })));
    pen.at(0.42, 0, 0.94, (p) => norseman(p, salon, man(1, { beard: 'square', mood: 'calm', hat: 'band', turn: -1, hands: [[-0.26, -0.22], [0.26, -0.3]] })));
    pen.at(0.1, -0.36, 0.2, (p) => {
      p.ball(salon.metal, 0, 0, 1);
      p.arc(salon.gold, 0.18, 0, 0, 0.9, 0, TAU);
      for (const x of [-0.3, 0.1]) p.line(light(p.look, salon.metal, 0.8), 0.13, [x - 0.2, 0.3], [x + 0.2, -0.3]);
    }, 0, false, 0.1);
  },
  // For the big job a big comb
  (pen, { salon, man }) => {
    pen.at(0.1, 0, 1.1, (p) => norseman(p, salon, man(0, { beard: 'bush', mood: 'calm', hat: 'helmet' })));
    pen.at(0.12, -0.24, 1, comb(salon.gold, 0.52, 0));
    pen.at(-0.46, 0, 0.84, (p) => norseman(p, salon, man(1, { beard: 'braid', mood: 'happy', hat: 'knit', turn: 1, hands: [[-0.24, -0.3], [0.33, -0.34]] })));
  },
  // Dried with the bellows
  (pen, { salon, man }) => {
    pen.at(0.32, 0, 1, (p) => norseman(p, salon, man(0, { beard: 'plaits', mood: 'shut', hat: 'none', cape: salon.towel })));
    pen.at(-0.44, 0, 0.92, (p) => norseman(p, salon, man(1, { beard: 'fork', mood: 'happy', hat: 'band', turn: 1, hands: [[0.12, -0.24], [0.2, -0.56]] })));
    pen.at(-0.24, -0.36, 1, (p) => {
      p.poly(salon.red, [[-0.16, -0.18], [0.12, -0.03], [0.12, 0.03], [-0.16, 0.18], [-0.2, 0]]);
      for (const x of [-0.12, -0.05, 0.02]) p.line(deep(p.look, salon.red, 0.5), 0.02, [x, -0.14 + (x + 0.16) * 0.5], [x, 0.14 - (x + 0.16) * 0.5]);
      p.box(salon.gold, 0.1, -0.025, 0.12, 0.05, 0.01);
      for (const y of [-0.06, 0, 0.06]) p.line(p.look.pale, 0.02, [0.27, y * 1.2], [0.36, y * 2]);
    });
  },
  // Too much off
  (pen, { salon, man }) => {
    const he = man(0, { beard: 'bits', mood: 'shock', hat: 'helmet', hands: [[-0.13, -0.42], [0.2, -0.12]] });
    pen.at(0.24, 0, 1, (p) => norseman(p, salon, he));
    pen.at(-0.42, 0, 0.94, (p) => norseman(p, salon, man(1, { beard: 'curlers', mood: 'happy', hat: 'knit', hands: [[-0.28, -0.2], [0.3, -0.36]], held: [scissors(salon, 0.36, 2.4), (h) => {
      h.blob(he.hair, [[-0.12, -0.02], [-0.16, 0.16], [0, 0.32], [0.16, 0.16], [0.12, -0.02], [0, 0.04]]);
    }] })));
  },
  // Father and son, the same cut
  (pen, { salon, man }) => {
    const he = man(0, { beard: 'braid', mood: 'happy', hat: 'band', hands: [[-0.28, -0.3], [0.2, -0.12]], held: [comb(salon.gold, 0.26, 0.4), null] });
    pen.at(0.22, 0, 1.06, (p) => norseman(p, salon, he));
    pen.at(-0.4, 0, 0.72, (p) => norseman(p, salon, { ...he, beard: 'none', mood: 'happy', hands: [[-0.32, -0.3], [0.3, -0.56]] }));
  },
];

// ── The ship. Gunwale at y = 0, 3.7 long, to the right. ─────────

const railY = (x: number) => -0.52 * Math.max(0, Math.abs(x / 1.8) - 0.42) ** 1.6 * 2.4;

function dragon(pen: Pen, salon: Salon, color: string, happy: boolean) {
  const { look } = pen;
  const shine = light(look, color, 0.45);
  pen.limb(color, [[1.62, 0.12], [1.86, -0.3], [1.92, -0.66], [1.82, -0.94]], [0.16, 0.13, 0.11, 0.12]);
  for (const [x, y] of [[1.84, -0.18], [1.95, -0.42], [1.96, -0.66]]) pen.arc(shine, 0.03, x - 0.04, y, 0.055, 0, TAU);
  pen.blob(color, [[1.68, -1.0], [1.8, -1.16], [2.02, -1.14], [2.3, -1.02], [2.36, -0.9], [2.1, -0.86], [2.28, -0.78], [2.2, -0.7], [1.94, -0.74], [1.74, -0.82]]);
  pen.disc(shine, 2.27, -0.98, 0.026);
  if (happy) pen.arc(distinct(color, [look.ink, look.pale], 90), 0.032, 1.98, -0.98, 0.045, Math.PI, TAU);
  else pen.disc(distinct(color, [look.ink, look.pale], 90), 1.98, -1.0, 0.034);
  // The dragon has its curlers in as well
  const pink = distinct(color, [salon.rose, look.pale], 80);
  for (const [x, y, a] of [[1.9, -1.2, 0.2], [1.72, -1.1, -0.6], [1.66, -0.92, -1.2], [1.74, -0.72, -1.4]]) pen.at(x, y, 1, (p) => {
    p.box(pink, -0.1, -0.05, 0.2, 0.1, 0.03);
    for (const t of [-0.04, 0.04]) p.line(deep(look, pink, 0.4), 0.018, [t, -0.045], [t, 0.045]);
  }, a);
}

function sail(pen: Pen, salon: Salon, a: string, b: string, mark: number) {
  const outline = (c: Ctx) => {
    c.moveTo(-0.96, -1.98);
    c.lineTo(0.96, -1.98);
    c.quadraticCurveTo(1.14, -1.5, 0.98, -1.02);
    c.quadraticCurveTo(0, -0.84, -0.98, -1.02);
    c.quadraticCurveTo(-0.8, -1.5, -0.96, -1.98);
  };
  pen.form(a, outline);
  pen.clip(outline, () => {
    for (let i = -2; i < 3; i++) pen.form(b, (c) => {
      c.moveTo(i * 0.44 - 0.11, -2);
      c.quadraticCurveTo(i * 0.44 + 0.03, -1.5, i * 0.44 - 0.11, -0.8);
      c.lineTo(i * 0.44 + 0.11, -0.8);
      c.quadraticCurveTo(i * 0.44 + 0.25, -1.5, i * 0.44 + 0.11, -2);
    }, 0);
  });
  pen.ball(a, 0.04, -1.5, 0.32);
  const sign = distinct(a, [pen.look.ink, pen.look.pale], 90);
  pen.at(0.04, -1.5, 1, (p) => {
    if (mark === 0) for (const s of [-1, 1]) p.limb(sign, [[0, -0.02], [s * 0.12, 0.04], [s * 0.25, -0.06]], [0.05, 0.06, 0.012], 0);
    else if (mark === 1) p.at(0.02, 0.06, 1, comb(sign, 0.42, 0.3));
    else p.at(-0.06, 0.02, 1, scissors({ ...salon, metal: lerpColor(pen.look.ink, pen.look.pale, 0.6) }, 0.36, -0.5));
  });
}

const [WIDE, HIGH] = [4.7, 1.96];

// scheme-mode: semantic — a cool sea from the ground, wood from the warm hues, sails and shields in the strong colours
export const vikingHairdresserBoats: PatternGenerator = {
  name: 'viking-hairdresser-boats',
  displayName: 'Viking Hairdresser Boats',
  description:
    'Before every voyage the crew goes to the floating salon: one beard is braided to the mast, the fiercest of all wants only a little off the sides, a sheep waits its turn, the mirror is a shield and the dragon wears curlers.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const shipSize = getParam(options, paramDefs, 'shipSize');
    const shieldDesigns = getParam(options, paramDefs, 'shieldDesigns');
    const customers = getParam(options, paramDefs, 'customers');
    const { pen, hx, hy, see, look, tone } = openStage(ctx, options, colors, getParam(options, paramDefs, 'granularity'), 0.25 * shipSize, 50, 0.02);
    const { ink, pale, night } = look;
    const [slideX, slideY, order, hour] = rolls(forkRand(rand), 4);
    const place = forkPlaces(rand);
    const people = forkPlaces(rand);
    const services = deckOf(rand, SERVICES.length);
    const shields = deckOf(rand, 11);

    const salon: Salon = {
      look,
      hairs: [tone(22, 0.6, 0.7), tone(44, 0.78, 0.88), tone(20, 0.36, 0.24), lerpColor(ink, pale, 0.8), tone(10, 0.48, 0.44), lerpColor(ink, pale, 0.24)],
      cloths: [tone(6, 0.5, 0.3), tone(212, 0.4, 0.16), tone(46, 0.72, 0.76), tone(150, 0.44, 0.26), tone(300, 0.44, 0.36)],
      metal: lerpColor(pale, tone(212, 0.55, 0.5), 0.38),
      wood: tone(26, 0.42, 0.34),
      gold: tone(45, 0.78, 0.86),
      red: tone(6, 0.52, 0.34),
      towel: lerpColor(pale, tone(200, 0.8, 0.9), 0.2),
      rose: tone(345, 0.74, 0.82),
    };
    const seaHue = [205, 185, 225][Math.floor(hour * 3)];
    const seas = [0, 1, 2].map((i) => (night ? lerpColor(ink, tone(seaHue, 0.36 + i * 0.08, 0.26 + i * 0.1), 0.62) : lerpColor(tone(seaHue, 0.68 + i * 0.07, 0.62 + i * 0.1), pale, 0.22)));
    const foam = night ? lerpColor(seas[2], pale, 0.62) : lerpColor(seas[0], pale, 0.74);
    pen.flat(seas[0], -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);

    const start = Math.floor(order * 88);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH + 0.5];
    const STEP = 0.78;
    /** A row of curled waves whose crests are at y */
    const waves = (y: number, shift: number, color: string, down: number) => {
      const from = repeats(shift, STEP, hx, STEP * 2);
      pen.form(color, (c) => {
        c.moveTo(shift + from[0] * STEP, y + down);
        for (const i of from) {
          const x = shift + i * STEP;
          c.lineTo(x, y + 0.2);
          c.bezierCurveTo(x + 0.2, y + 0.16, x + 0.24, y - 0.14, x + 0.52, y - 0.13);
          c.bezierCurveTo(x + 0.76, y - 0.12, x + 0.8, y + 0.1, x + 0.64, y + 0.12);
          c.bezierCurveTo(x + 0.62, y + 0.16, x + 0.7, y + 0.2, x + STEP, y + 0.2);
        }
        c.lineTo(shift + (from[from.length - 1] + 1) * STEP, y + down);
        c.closePath();
      }, 0.02);
      pen.stroke(foam, 0.045, (c) => {
        for (const i of from) {
          const x = shift + i * STEP;
          c.moveTo(x + 0.1, y + 0.17);
          c.bezierCurveTo(x + 0.26, y + 0.1, x + 0.28, y - 0.07, x + 0.52, y - 0.065);
          c.bezierCurveTo(x + 0.7, y - 0.05, x + 0.7, y + 0.07, x + 0.6, y + 0.07);
          c.bezierCurveTo(x + 0.52, y + 0.06, x + 0.52, y - 0.01, x + 0.58, y - 0.005);
        }
      });
    };

    for (const row of repeats(offY, HIGH, hy, 2.2)) {
      const y = offY + row * HIGH;
      const shift = offX + wrap(row, 2) * WIDE * 0.5;
      const roll = wrap(row, 2) * 0.4;
      waves(y - 0.72, offX + roll, seas[1], 1.2);
      waves(y - 0.24, offX + roll + 0.36, seas[0], 1.2);
      for (const col of repeats(shift, WIDE, hx, 2.6)) {
        const x = shift + col * WIDE;
        if (!see(x, y - 0.8, 2.5)) continue;
        const own = rolls(place(row, col), 12);
        const index = start + col + row * 3;
        const cloth = (k: number) => salon.cloths[wrap(index + k, 5)];
        const hull = [salon.wood, deep(look, salon.wood, 0.25), light(look, salon.wood, 0.2)][wrap(index, 3)];
        const crew = (slot: number, k: number, more: Partial<Norseman>): Norseman => {
          const mine = rolls(people(row, col, slot, k), 5);
          const skin = pick(look.skins, mine[0]);
          const hair = distinct(skin, [salon.hairs[Math.floor(mine[1] * 6)], ...salon.hairs], 62);
          return { skin, hair, tunic: distinct(hair, [cloth(k + slot + 1), cloth(k + slot + 2), pale], 70), beard: 'bush', mood: 'calm', hatColor: more.hat === 'knit' ? cloth(k + 3) : more.hat === 'band' ? salon.red : salon.metal, ...more };
        };
        pen.at(x, y, 1, (p) => {
          // Mast, yard and sail
          p.limb(salon.wood, [[0, 0.1], [0, -2.06]], [0.055, 0.04]);
          const main = cloth(0);
          sail(p, salon, distinct(main, [pale, salon.gold], 90), main, wrap(index, 3));
          p.limb(salon.wood, [[-1.06, -1.98], [1.06, -1.98]], [0.036, 0.036]);
          // The stern ends in a curl
          p.limb(hull, [[-1.6, 0.14], [-1.88, -0.36], [-1.86, -0.8], [-1.62, -0.92], [-1.52, -0.74], [-1.64, -0.64]], [0.15, 0.11, 0.08, 0.06, 0.05, 0.03]);
          dragon(p, salon, hull, own[0] < 0.6);
          for (const side of [-1, 1]) if (own[side < 0 ? 1 : 2] < customers) {
            const slot = side < 0 ? 0 : 1;
            const service = SERVICES[dealt(services, index * 2 + slot)];
            p.at(side * 0.78, 0.04, 0.98, (q) => service(q, { salon, man: (k, more) => crew(slot, k, more), own }), 0, side > 0);
          }
          // Hull of overlapping planks
          const board = (c: Ctx) => {
            const xs = Array.from({ length: 19 }, (_, i) => -1.76 + (i / 18) * 3.52);
            for (const at of xs) c.lineTo(at, railY(at));
            c.quadraticCurveTo(1.5, 0.66, 0.9, 0.72);
            c.lineTo(-0.9, 0.72);
            c.quadraticCurveTo(-1.5, 0.66, -1.76, railY(-1.76));
            c.closePath();
          };
          p.form(hull, board);
          p.clip(board, () => {
            for (const k of [0.17, 0.33, 0.49]) p.stroke(deep(look, hull, 0.4), 0.026, (c) => {
              for (let i = 0; i <= 18; i++) c.lineTo(-1.76 + (i / 18) * 3.52, railY(-1.76 + (i / 18) * 3.52) * (1 - k) + k);
            });
          });
          for (let i = 0; i < 7; i++) {
            const at = -1.26 + i * 0.42;
            const kind = dealt(shields.filter((k) => k < shieldDesigns), index * 7 + i);
            const a = cloth(i * 2 + 1);
            p.at(at, railY(at) + 0.17, 0.205, (q) => shield(q, kind, a, distinct(a, [i % 2 ? pale : salon.gold, pale, ink], 90), salon.metal), 0, false, 0.1);
          }
        }, Math.sin(col * 2 + row) * 0.03);
      }
      waves(y + 0.36, offX + roll + 0.1, seas[2], 1.4);
      waves(y + 0.7, offX + roll + 0.5, seas[0], 1.4);
    }
    ctx.restore();
  },
};
