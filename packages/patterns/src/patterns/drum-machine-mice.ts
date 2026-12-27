import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cellSize', label: 'Cell Size', min: 0.88, max: 1.12, step: 0.04, defaultValue: 1 },
  { type: 'slider', key: 'wireRoutes', label: 'Wire Routes', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'players', label: 'Players', min: 0.75, max: 1, step: 0.05, defaultValue: 1 },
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

// ── People, one unit tall, standing on y = 0 ─────────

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

interface Gear {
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

function drawBeast(pen: Pen, coat: Coat, pose: BeastPose, gear: Gear = {}) {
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

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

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
/** A person or an animal at a place of the plane */
const put = (pen: Pen, x: number, y: number, size: number, draw: (pen: Pen) => void, mirror = false, turn = 0) => pen.at(x, y, size, draw, turn, mirror, 0.024);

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

// ── The band. Mice are one unit tall and stand on y = 0. ─────────

interface Band {
  tones: Tones;
  coat: Coat;
  shirt: string;
  drum: string;
  skin: string;
  brass: string;
}
const stick = (tones: Tones, turn: number) => (h: Pen) => {
  const [x, y] = polar(0.24, turn);
  h.line(lerpColor(tones.gold, tones.white, 0.4), 0.04, polar(-0.05, turn), [x, y]);
  h.disc(tones.white, x, y, 0.036);
};

function barrel(pen: Pen, { tones, drum, skin }: Band, x: number, y: number, w: number, h: number) {
  const shell = (c: Ctx) => c.roundRect(x - w, y - h, w * 2, h, [0, 0, w * 0.3, w * 0.3]);
  pen.form(drum, shell);
  pen.clip(shell, () => {
    for (let i = 0; i < 4; i++) pen.line(tones.white, 0.024, [x - w + i * w * 0.5, y - h], [x - w * 0.75 + i * w * 0.5, y], [x - w * 0.5 + i * w * 0.5, y - h]);
  });
  pen.ball(skin, x, y - h, w * 1.04, w * 0.3);
}

const JOBS = 12;
function player(pen: Pen, job: number, band: Band, swing: number) {
  const { tones, coat, shirt, brass, drum } = band;
  const { line, white, red, gold, blue } = tones;
  const gear: Gear = { top: shirt };
  const mood: Mood = swing < 0.4 ? 'laugh' : swing < 0.75 ? 'smile' : 'open';
  const lift = 0.06 + swing * 0.12;
  if (job === 7) {
    // Has slept through the chorus
    for (const s of [-1, 1]) pen.line(line, 0.03, [s * 0.52, -0.86], [s * 0.4, -0.42]);
    pen.at(-0.24, -0.5, 0.2, (h) => beastHead(h, coat, 'sleep'), -0.5, false, 0.13);
    pen.form(red, (c) => {
      c.moveTo(-0.46, -0.5);
      c.quadraticCurveTo(0, -0.5, 0.46, -0.52);
      c.quadraticCurveTo(0.3, -0.06, 0, -0.06);
      c.quadraticCurveTo(-0.3, -0.06, -0.46, -0.5);
    });
    for (const x of [-0.16, 0.08, 0.3]) pen.line(white, 0.035, [x, -0.46], [x * 0.8, -0.14]);
    pen.limb(coat.inner, [[0.34, -0.5], [0.46, -0.66], [0.38, -0.78]], [0.018, 0.018, 0.01]);
    pen.line(drum, 0.04, [-0.36, -0.02], [-0.1, -0.02]);
    return;
  }
  if (job === 8) {
    // The fuse plays a solo
    for (let i = 0; i < 9; i++) pen.line(gold, 0.028, polar(0.5, i * 0.7, 0, -0.56), polar(0.58, i * 0.7, 0, -0.56));
    pen.limb(line, [[-0.1, -0.16], [-0.12, 0]], [0.03, 0.05]);
    pen.limb(line, [[0.1, -0.16], [0.13, 0]], [0.03, 0.05]);
    pen.box(lerpColor(gold, white, 0.65), -0.24, -0.86, 0.48, 0.62, 0.08);
    pen.box(brass, -0.27, -1.0, 0.54, 0.2, 0.05);
    pen.box(brass, -0.27, -0.32, 0.54, 0.18, 0.05);
    pen.curve(red, 0.03, [[-0.02, -0.8], [0.05, -0.74], [-0.05, -0.7]]);
    thingFace(pen, lerpColor(gold, white, 0.65), 0, -0.58, 0.26, 'laugh');
    pen.limb(line, [[-0.24, -0.5], [-0.42, -0.42], [-0.3, -0.28]], [0.024, 0.024, 0.03], 0);
    pen.limb(line, [[0.24, -0.5], [0.42, -0.6 - lift], [0.34, -0.76 - lift]], [0.024, 0.024, 0.03], 0);
    pen.at(0.02, -0.26, 1, (g) => {
      g.blob(red, [[-0.3, 0.1], [-0.34, -0.06], [-0.18, -0.09], [-0.08, -0.05], [0.04, -0.1], [0.1, 0.02], [0, 0.12], [-0.14, 0.09]]);
      g.line(line, 0.05, [0, 0], [0.44, -0.2]);
      g.line(white, 0.012, [-0.2, 0.04], [0.42, -0.19]);
    }, -0.35);
    return;
  }
  const maraca = (s: number, color: string) => (h: Pen) => {
    h.line(brass, 0.045, [0, 0.08], [s * 0.05, -0.12]);
    h.ball(color, s * 0.07, -0.19, 0.09, 0.11);
    h.line(white, 0.024, [s * 0.07 - 0.07, -0.18], [s * 0.07 + 0.07, -0.2]);
  };
  const play = (hands: readonly [Dot, Dot], held: BeastPose['held'], more: BeastPose = { hands }) => drawBeast(pen, coat, { ...more, hands, mood, held }, gear);
  if (job === 0) {
    play([[-0.3, -0.52 - lift], [0.3, -0.66 + lift]], [stick(tones, 1.0), stick(tones, 2.1)]);
    barrel(pen, band, 0, 0, 0.25, 0.26);
  } else if (job === 1) {
    // The big one, seen from the front
    play([[-0.36, -0.6], [0.36, -0.74 - lift * 0.4]], [stick(tones, 1.2), stick(tones, 1.9)]);
    pen.ball(drum, 0, -0.25, 0.31, 0.27);
    pen.ball(band.skin, 0, -0.25, 0.25, 0.21);
    pen.facet(red, ...starDots(0, -0.24, 0.12));
  } else if (job === 2) {
    play([[-0.3 - lift, -0.4], [0.3 + lift, -0.4]], [(h) => h.ball(brass, 0.05, 0, 0.07, 0.21, 0.1), (h) => h.ball(brass, -0.05, 0, 0.07, 0.21, -0.1)]);
    for (const k of [-1, 0, 1]) pen.line(gold, 0.028, [k * 0.09, -0.32 - Math.abs(k) * -0.03], [k * 0.15, -0.2 + Math.abs(k) * -0.02]);
  } else if (job === 3) {
    play([[-0.18, -0.36], [0.24, -0.66 - lift]], [stick(tones, 0.2), stick(tones, 1.4)]);
    pen.line(line, 0.032, [0.32, 0], [0.32, -0.46]);
    for (const y of [-0.42, -0.36]) pen.ball(brass, 0.32, y, 0.24, 0.04);
  } else if (job === 4) {
    play([[-0.26, -0.44], [0.32, -0.6 - lift]], [(h) => h.poly(brass, [[-0.09, -0.1], [0.07, -0.1], [0.13, 0.17], [-0.15, 0.17]]), stick(tones, 2.6)]);
  } else if (job === 5) {
    play([[-0.07, -0.36], [0.09, -0.38]], undefined);
    for (const s of [-1, 1]) for (const k of [0, 1]) pen.line(gold, 0.03, [s * (0.2 + k * 0.03), -0.42 + k * 0.12], [s * (0.32 + k * 0.03), -0.48 + k * 0.14]);
  } else if (job === 6) {
    play([[-0.26, -0.56], [0.3, -0.36 - lift]], [(h) => h.stroke(brass, 0.042, (c) => {
      c.moveTo(0, 0.02);
      c.lineTo(0.15, 0.3);
      c.lineTo(-0.15, 0.3);
      c.closePath();
    }), stick(tones, 3.0)]);
  } else if (job === 9) {
    for (const s of [-1, 1]) pen.arc(gold, 0.024, s * 0.36, -0.86, 0.2, s < 0 ? 3.4 : 4.7, s < 0 ? 4.6 : 5.9);
    play([[-0.32, -0.56 - lift], [0.32, -0.56 - lift]], [maraca(-1, blue), maraca(1, red)]);
  } else if (job === 10) {
    play([[-0.2, -0.34], [0.34, -0.78 - lift * 0.5]], [null, (h) => {
      h.ball(red, 0, -0.08, 0.17, 0.17);
      h.disc(band.skin, 0, -0.08, 0.115, 0.115);
      for (let i = 0; i < 6; i++) h.ball(brass, ...polar(0.165, i * 1.047, 0, -0.08), 0.035, 0.035, 0, 0.01);
    }]);
  } else {
    // Hits only on seven, and counts on a wire with eight beads
    pen.line(line, 0.028, [-0.46, 0], [-0.46, -1.0]);
    pen.line(line, 0.028, [0.46, 0], [0.46, -1.0]);
    pen.line(line, 0.028, [-0.46, -1.0], [0.46, -1.0]);
    play([[-0.26, -0.36], [0.24, -0.34]], [null, stick(tones, -0.4)]);
    pen.ball(brass, 0, -0.17, 0.2, 0.19);
    pen.ball(lerpColor(brass, line, 0.3), 0, -0.17, 0.08);
    for (let i = 0; i < 8; i++) pen.ball(i === 6 ? red : white, -0.36 + i * 0.103, i === 6 ? -1.06 : -1.0, i === 6 ? 0.07 : 0.042);
  }
}

// scheme-mode: semantic — bg tints the dark case, foregrounds for pads, wires and drums
export const drumMachineMice: PatternGenerator = {
  name: 'drum-machine-mice',
  displayName: 'Drum Machine Mice',
  description:
    'Behind every pad of the drum machine sits a mouse with one job: one hits only on seven, one has slept through the chorus, the fuse plays a solo, and one of the cables carries cheese.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const routes = getParam(options, paramDefs, 'wireRoutes');
    const players = getParam(options, paramDefs, 'players');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const tones = tonesOf(look);
    const { line, white, red, gold, blue, green, plum, coral } = tones;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.355, 94) * cellSize;
    const own = forkRand(rand);
    const [slideX, slideY, firstJob, firstTone] = rolls(own, 4);
    const jobDeck = deckOf(own, JOBS);
    const cellAt = forkPlaces(rand);
    const { pen, hx, hy } = openScene(options, ctx, look, unit, 0.012);
    const by = (level: number) => lerpColor(ink, pale, level);

    // Eight pads and eight rooms make one machine
    const cell = 0.54;
    const side = 0.62;
    const colW = cell * 8 + side;
    const rowH = 1.36;
    const [offX, offY] = [(slideX - 0.5) * colW, (slideY - 0.5) * 0.9];
    const table = night ? lerpColor(bg, single ? pale : plum, 0.3) : lerpColor(bg, single ? ink : near(look, 30, 0.6), single ? 0.2 : 0.4);
    const cases = single ? [by(0.14), by(0.22)] : [lerpColor(near(look, 230, 0.2), ink, 0.35), lerpColor(near(look, 280, 0.22), ink, 0.3), lerpColor(near(look, 170, 0.2), ink, 0.35)];
    const glow = single ? by(0.9) : near(look, 44, 0.84);
    const brass = single ? by(0.76) : near(look, 42, 0.62);
    const padTones = single ? [by(0.96), by(0.8), by(0.88)] : [near(look, 4, 0.56), near(look, 40, 0.74), near(look, 160, 0.64), near(look, 210, 0.62), near(look, 300, 0.6), near(look, 18, 0.68)];
    const wires = single ? [by(0.86), by(0.6), by(0.74)] : [near(look, 4, 0.52), near(look, 44, 0.72), near(look, 160, 0.56), near(look, 205, 0.6), near(look, 330, 0.66)];
    const furs = single ? [by(0.7), by(0.94), by(0.55), by(0.8)] : [by(0.66), by(0.92), near(look, 26, 0.56), near(look, 350, 0.78), near(look, 34, 0.76), lerpColor(by(0.5), blue, 0.3)];

    pen.flat(table, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    for (const row of repeats(offY, rowH, hy, 1)) {
      const slide = offX + wrap(row, 3) * colW * 0.37;
      for (const col of repeats(slide, colW, hx, colW * 0.6)) {
        const place = col + row * 2;
        const body = cases[wrap(place, cases.length)];
        const roll = rolls(cellAt(row, col), 6);
        pen.at(slide + col * colW, row * rowH + offY, 1, (p) => {
          const [x0, y0] = [-colW / 2 + 0.05, -rowH / 2 + 0.05];
          const [w, h] = [colW - 0.1, rowH - 0.1];
          const shown = (x: number, r: number) => Math.abs(slide + col * colW + x) < hx + r;
          p.box(lerpColor(body, ink, 0.4), x0, y0 + 0.04, w, h, 0.1, 0);
          p.box(body, x0, y0, w, h, 0.1, 0.02);
          p.flat(lerpColor(body, pale, 0.14), x0 + 0.04, y0 + 0.012, w - 0.08, 0.018, 0.01);
          const start = x0 + side - 0.12;
          const middle = (i: number) => start + (i + 0.5) * cell;
          const padY = y0 + 0.24;
          const [wireTop, wireLow] = [padY + 0.18, padY + 0.42];
          const roomY = y0 + h - 0.05;
          const tone = Math.floor(firstTone * padTones.length) + place;

          // Which pads are lit: the beat, and a few more
          const beats = Array.from({ length: 8 }, (_, i) => i % 4 === wrap(place, 2) * 2 || cellAt(row, col, 1, i)() < 0.34);
          // Every pad has its room. The wires swap places when there are more routes.
          const order = [0, 1, 2, 3, 4, 5, 6, 7];
          const swaps = [[0, 1], [2, 4], [5, 7], [3, 6], [1, 2], [4, 5]] as const;
          for (const [i, [a, b]] of swaps.entries()) if (cellAt(row, col, 2, i)() < routes * (i < 3 ? 1 : 0.6)) [order[a], order[b]] = [order[b], order[a]];

          // ── The rooms ─────────
          for (let i = 0; i < 8; i++) {
            const x = middle(i);
            if (!shown(x, 0.4)) continue;
            const mine = rolls(cellAt(row, col, 3, i), 4);
            const from = order.indexOf(i);
            const lit = beats[from];
            const wall = lit ? (single ? glow : lerpColor(glow, padTones[wrap(from + tone, padTones.length)], 0.24)) : lerpColor(body, single ? pale : blue, single ? 0.3 : 0.42);
            const [rw, rh] = [cell - 0.045, 0.6];
            p.box(wall, x - rw / 2, roomY - rh, rw, rh, [0.09, 0.09, 0.03, 0.03], 0.014);
            p.clip((c) => c.roundRect(x - rw / 2, roomY - rh, rw, rh, [0.09, 0.09, 0.03, 0.03]), () => {
              if (lit) p.facet(lerpColor(wall, white, 0.45), [x - 0.07, roomY - rh], [x + 0.07, roomY - rh], [x + 0.25, roomY], [x - 0.25, roomY]);
              p.flat(lerpColor(wall, line, 0.38), x - rw / 2, roomY - 0.06, rw, 0.08);
            });
            const job = jobDeck[wrap(i + place * 8 + Math.floor(firstJob * JOBS) + row * 5, JOBS)];
            const fur = distinct(wall, [furs[wrap(i * 3 + place + Math.floor(mine[0] * 2), furs.length)], ...furs], 62);
            const base = coatOf(look, 'mouse', wall);
            const coat: Coat = { ...base, base: fur, muzzle: lerpColor(fur, white, 0.55), inner: lerpColor(fur, single ? pale : near(look, 355, 0.68), 0.6), line: distinct(fur, [ink, pale], 90), lip: distinct(lerpColor(fur, white, 0.55), [ink, pale], 90) };
            const drum = distinct(wall, [[red, blue, green, plum][wrap(i + place, 4)], blue, red, white], 80);
            const shirt = distinct(fur, [distinct(wall, [[blue, coral, green, plum, red][wrap(i * 2 + place, 5)], white], 60), red, white, ink], 60);
            if (mine[1] < players || job === 8) put(p, x, roomY - 0.035, 0.475, (q) => player(q, job, { tones, coat, shirt, drum, skin: white, brass: distinct(wall, [brass, lerpColor(brass, white, 0.5), line], 50) }, mine[2]), mine[3] < 0.5);
            else {
              // A stool and two sticks, nobody home
              p.box(drum, x - 0.09, roomY - 0.17, 0.18, 0.045, 0.02);
              for (const s of [-1, 1]) p.line(drum, 0.02, [x + s * 0.06, roomY - 0.13], [x + s * 0.09, roomY - 0.04]);
            }
          }

          // ── Wires with right turns. Each has a lane of its own. ─────────
          const paths = order.map((to, i) => {
            const lane = wireTop + 0.03 + ((i * 3) % 8) * ((wireLow - wireTop - 0.04) / 7);
            return { i, to, points: [[middle(i), padY + 0.1], [middle(i), lane], [middle(to), lane], [middle(to), wireLow + 0.045]] as Dot[] };
          });
          const cheese = wrap(place * 3 + 1, 8);
          for (const { i, to, points } of [...paths].sort((a, b) => Math.abs(b.i - b.to) - Math.abs(a.i - a.to))) {
            const color = i === cheese ? lerpColor(white, body, 0.22) : wires[wrap(i + place, wires.length)];
            const route = (c: Ctx) => {
              const [a, b, d, e] = points;
              c.moveTo(...a);
              if (i === to) c.lineTo(...e);
              else {
                const r = 0.03;
                c.arcTo(b[0], b[1], d[0], d[1], r);
                c.arcTo(d[0], d[1], e[0], e[1], r);
                c.lineTo(...e);
              }
            };
            const wide = i === cheese ? 0.075 : 0.05;
            p.stroke(body, wide + 0.036, route);
            p.stroke(color, wide, route);
            p.box(brass, middle(to) - 0.045, wireLow + 0.02, 0.09, 0.045, 0.012, 0.01);
            if (i === cheese) {
              // This one carries cheese
              const [, b, d] = points;
              for (const u of i === to ? [0.5] : [0.2, 0.5, 0.8]) {
                const at: Dot = i === to ? [b[0], mix(padY + 0.2, wireLow, u)] : [mix(b[0], d[0], u), b[1]];
                p.poly(gold, [[at[0] - 0.055, at[1] + 0.035], [at[0] + 0.055, at[1] + 0.035], [at[0] + 0.045, at[1] - 0.05]], 0.01);
                p.disc(lerpColor(gold, line, 0.4), at[0] + 0.02, at[1] + 0.008, 0.012);
              }
            }
          }

          // ── Pads ─────────
          for (let i = 0; i < 8; i++) {
            const x = middle(i);
            const color = padTones[wrap(i + tone, padTones.length)];
            const lit = beats[i];
            const [pw, ph] = [cell * 0.8, 0.27];
            if (lit) p.box(withAlpha(color, 0.3), x - pw / 2 - 0.035, padY - ph / 2 - 0.035, pw + 0.07, ph + 0.07, 0.085, 0);
            p.box(lit ? color : lerpColor(body, color, 0.36), x - pw / 2, padY - ph / 2, pw, ph, 0.055, 0.014);
            if (lit) {
              p.box(lerpColor(color, white, 0.6), x - pw / 2 + 0.045, padY - ph / 2 + 0.04, pw - 0.09, ph - 0.08, 0.03, 0);
              p.flat(color, x - pw / 2 + 0.085, padY - ph / 2 + 0.08, pw - 0.17, ph - 0.16, 0.02);
            } else p.flat(lerpColor(body, color, 0.52), x - pw / 2 + 0.04, padY - ph / 2 + 0.035, pw - 0.08, 0.03, 0.015);
          }

          // ── Knobs, a speaker and an owner with a paw on the dial ─────────
          const kx = x0 + side / 2 - 0.05;
          if (shown(kx, 0.5)) {
            for (const [i, y] of [y0 + 0.23, y0 + 0.6].entries()) {
              const r = i ? 0.13 : 0.17;
              const turn = roll[1 + i] * 4.2 + 2.4;
              for (let k = 0; k < 9; k++) p.disc(k / 8 <= roll[1 + i] ? gold : lerpColor(body, pale, 0.3), ...polar(r + 0.05, 2.4 + (k / 8) * 4.2, kx, y), 0.016);
              p.ball([red, blue, coral, green][wrap(place + i, 4)], kx, y, r);
              p.disc(withAlpha(white, 0.2), kx - r * 0.2, y - r * 0.25, r * 0.55);
              p.line(white, 0.032, polar(r * 0.35, turn, kx, y), polar(r * 0.82, turn, kx, y));
            }
            const sy = y0 + h - 0.27;
            p.box(lerpColor(body, ink, 0.5), kx - 0.21, sy - 0.2, 0.42, 0.4, 0.06, 0.012);
            for (const [r, tone2] of [[0.17, brass], [0.13, lerpColor(body, pale, 0.2)], [0.07, brass]] as const) p.disc(tone2, kx, sy, r);
          }
          for (const x of [x0 + 0.06, x0 + w - 0.06]) for (const y of [y0 + 0.06, y0 + h - 0.06]) p.disc(lerpColor(body, pale, 0.45), x, y, 0.02);
        });
      }
    }
    ctx.restore();
  },
};
