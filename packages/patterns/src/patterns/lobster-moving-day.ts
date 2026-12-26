import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'lobsterSize', label: 'Lobster Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'furniture', label: 'Furniture', min: 0, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'helpers', label: 'Helpers', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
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
const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];

/** Corners of a star, or of a cog with a high `inner` */
const starDots = (x: number, y: number, r: number, inner = 0.45, points = 5, turn = -Math.PI / 2): Dot[] => Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, turn + (i * Math.PI) / points, x, y));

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

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

// ── The way across the seabed. Everybody walks to the right, one place is WIDE. ─────────

const WIDE = 1.95;
const HIGH = 2.72;

interface Shell {
  base: string;
  mark: string;
  belly: string;
  line: string;
}

interface Sea {
  look: Look;
  /** From far away to near */
  water: readonly string[];
  far: string;
  sand: string;
  sand2: string;
  weed: string;
  weed2: string;
  glint: string;
  shells: readonly Shell[];
  paint: readonly string[];
  wood: string;
  dark: string;
  card: string;
  red: string;
  gold: string;
  green: string;
  blue: string;
  pink: string;
}

type Feeling = 'smile' | 'shut' | 'open' | 'puff';

/** A pair of pincers. The wrist is at the origin, the tips are up, one unit long. */
function claw(pen: Pen, shell: Shell, open = 0.2) {
  const { look } = pen;
  pen.form(shell.base, (c) => {
    // The thumb
    c.moveTo(-0.16, -0.28);
    c.bezierCurveTo(-0.46 - open * 0.3, -0.4, -0.44 - open, -0.76, -0.2 - open * 0.9, -0.92);
    c.bezierCurveTo(-0.24 - open * 0.3, -0.7, -0.12, -0.6, 0.02, -0.46);
    c.closePath();
  });
  pen.form(shell.base, (c) => {
    c.moveTo(-0.1, 0.04);
    c.bezierCurveTo(-0.36, -0.12, -0.24, -0.42, -0.06, -0.5);
    c.bezierCurveTo(0.0, -0.66, -0.02, -0.86, -0.08 + open * 0.3, -1.04);
    c.bezierCurveTo(0.38, -0.96, 0.5, -0.4, 0.3, -0.12);
    c.quadraticCurveTo(0.22, 0.04, 0.1, 0.06);
    c.closePath();
  });
  pen.curve(light(look, shell.base, 0.5), 0.06, [[0.24, -0.78], [0.32, -0.54], [0.26, -0.3]]);
  for (const [x, y] of [[0.05, -0.2], [0.14, -0.34], [0.0, -0.34]]) pen.disc(shell.mark, x, y, 0.045);
}

function arm(pen: Pen, shell: Shell, from: Dot, to: Dot, side: number, size: number, open: number, turn = 0) {
  const joint = elbow(from, to, 0.3, 0.28, side);
  pen.limb(shell.base, [from, joint, to], [0.05, 0.06, 0.045]);
  pen.at(...to, size, (p) => claw(p, shell, open), turn, side < 0, 0.075);
}

interface Bearing {
  /** Where the claws are; the far one first */
  hands?: readonly [Dot, Dot];
  turns?: readonly [number, number];
  open?: number;
  feeling?: Feeling;
  plan: number;
  /** Lies between the two arms */
  load?: (pen: Pen) => void;
}

/** A lobster that walks to the right. One and a half units long, the ground is y = 0. */
function drawLobster(pen: Pen, sea: Sea, shell: Shell, { hands = [[0.76, -0.88], [-0.26, -0.86]], turns = [0.1, -0.1], open = 0.16, feeling = 'smile', plan, load }: Bearing) {
  const { look } = sea;
  const { base, mark, belly, line } = shell;
  const far: Shell = { ...shell, base: deep(look, base, 0.22) };
  for (let k = 0; k < 4; k++) {
    const x = -0.2 + k * 0.14;
    pen.limb(far.base, [[x, -0.3], [x + (k - 1) * 0.07, -0.18], [x + (k - 1.2) * 0.12, -0.03]], [0.03, 0.028, 0.012]);
  }
  arm(pen, far, [0.4, -0.42], hands[0], 1, 0.42, open, turns[0]);
  // The fan, then the rings of the tail
  for (const [x, y, turn] of [[-1.02, -0.4, -0.5], [-1.02, -0.17, 0.62], [-1.08, -0.28, 0.05]]) {
    pen.ball(base, x, y, 0.17, 0.095, turn);
    pen.line(mark, 0.022, [x - 0.1, y - turn * 0.1], [x + 0.06, y + turn * 0.06]);
  }
  for (let k = 5; k >= 0; k--) {
    const [x, y, r] = [-0.34 - k * 0.115, -0.4 + k * 0.02 - Math.sin(k * 0.55) * 0.05, 0.215 - k * 0.018];
    pen.ball(base, x, y, 0.105, r, 0.12);
    if (plan === 0) pen.disc(mark, x - 0.02, y - r * 0.3, 0.045, r * 0.5, 0.12);
    else if (plan === 1) pen.disc(mark, x - 0.01, y - r * 0.45, 0.034);
    else if (plan === 3) pen.disc(k % 2 ? mark : base, x, y, 0.07, r * 0.8, 0.12);
    pen.disc(belly, x + 0.01, y + r * 0.72, 0.066, r * 0.2);
  }
  // Two feelers before, two small ones
  pen.curve(deep(look, base, 0.35), 0.026, [[0.42, -0.56], [0.72, -0.84], [1.0, -0.66], [1.1, -0.2]]);
  pen.curve(deep(look, base, 0.35), 0.026, [[0.4, -0.58], [0.64, -1.1], [0.96, -1.24], [1.16, -1.02]]);
  const carapace: Dot[] = [[-0.36, -0.44], [-0.24, -0.64], [0.06, -0.7], [0.32, -0.66], [0.54, -0.5], [0.42, -0.34], [0.16, -0.22], [-0.18, -0.2], [-0.35, -0.28]];
  for (let k = 0; k < 4; k++) {
    const x = -0.18 + k * 0.15;
    pen.limb(base, [[x, -0.26], [x + (k - 1) * 0.08 + 0.04, -0.15], [x + (k - 1.1) * 0.14 + 0.04, 0]], [0.036, 0.032, 0.012]);
  }
  pen.blob(base, carapace);
  pen.clip((c) => traceSmooth(c, carapace), () => {
    if (plan === 0) for (const x of [-0.24, -0.1, 0.04]) pen.curve(mark, 0.05, [[x, -0.72], [x + 0.04, -0.5], [x, -0.36]]);
    else if (plan === 1) for (const [x, y] of [[-0.22, -0.5], [-0.12, -0.6], [-0.04, -0.46], [0.06, -0.6], [-0.2, -0.36]]) pen.disc(mark, x, y, 0.036);
    else if (plan === 2) pen.disc(mark, -0.16, -0.66, 0.32, 0.17, -0.1);
    else if (plan === 3) for (const [x, y] of [[-0.18, -0.46], [0.02, -0.56]]) {
      pen.disc(mark, x, y, 0.08);
      pen.disc(base, x, y, 0.045);
    }
    pen.disc(belly, 0.02, -0.17, 0.42, 0.11);
  });
  pen.curve(deep(look, base, 0.5), 0.024, [[0.1, -0.68], [0.05, -0.5], [0.12, -0.3]]);
  // The face
  for (const [x, y] of [[0.24, -0.76], [0.42, -0.7]]) {
    pen.limb(base, [[x - 0.02, y + 0.16], [x, y]], [0.034, 0.034]);
    if (feeling === 'shut') {
      pen.ball(base, x, y, 0.082);
      pen.arc(line, 0.026, x, y - 0.012, 0.045, 0.1, Math.PI - 0.1);
    } else {
      pen.ball(look.pale, x, y, 0.084);
      pen.disc(look.ink, x + 0.02, y + (load ? -0.022 : 0), 0.042, 0.048);
    }
  }
  pen.disc(lerpColor(base, look.single ? look.pale : near(look, 355, 0.72), 0.5), 0.2, -0.42, 0.05, 0.036);
  if (feeling === 'open') pen.disc(line, 0.38, -0.44, 0.042, 0.05);
  else if (feeling === 'puff') pen.line(line, 0.028, [0.32, -0.42], [0.42, -0.43]);
  else pen.arc(line, 0.028, 0.34, -0.48, 0.09, 0.35, Math.PI - 0.5);
  load?.(pen);
  arm(pen, shell, [-0.06, -0.4], hands[1], -1, 0.46, open, turns[1]);
}

// ── What has to go ─────────

type Load = (pen: Pen, sea: Sea, k: number) => void;
const legs = (pen: Pen, sea: Sea, xs: readonly number[], y: number, h: number) => {
  for (const x of xs) pen.box(sea.wood, x - 0.035, y, 0.07, h, 0.02, 0.024);
};
const box = (pen: Pen, sea: Sea, x: number, y: number, w: number, h: number, mark: number) => {
  pen.box(sea.card, x - w / 2, y - h, w, h, 0.015);
  pen.flat(light(sea.look, sea.card, 0.45), x - 0.045, y - h, 0.09, h * 0.4);
  const tone = [sea.red, sea.blue, sea.green][mark % 3];
  if (mark % 3 === 0) pen.form(tone, heart(x + w * 0.24, y - h * 0.3, 0.05), 0);
  else if (mark % 3 === 1) pen.facet(tone, ...starDots(x - w * 0.26, y - h * 0.32, 0.07));
  else pen.arc(tone, 0.028, x + w * 0.26, y - h * 0.32, 0.045, 0, TAU);
};
const lamp = (pen: Pen, sea: Sea, x: number, y: number, h: number, color: string) => {
  pen.line(sea.look.ink, 0.05, [x, y], [x, y - h * 0.6]);
  pen.ball(sea.gold, x, y - 0.01, 0.1, 0.03, 0, 0.022);
  pen.poly(color, [[x - 0.1, y - h], [x + 0.1, y - h], [x + 0.19, y - h * 0.5], [x - 0.19, y - h * 0.5]]);
  pen.line(light(sea.look, color, 0.6), 0.03, [x - 0.12, y - h * 0.66], [x + 0.14, y - h * 0.66]);
};

/** Each stands on y = 0 about x = 0 and is about 1.1 wide. */
const LOADS: readonly Load[] = [
  (pen, sea, k) => {
    // The sofa, with somebody who has not noticed
    const color = sea.paint[k % sea.paint.length];
    legs(pen, sea, [-0.48, 0.48], -0.1, 0.1);
    pen.box(color, -0.55, -0.66, 1.1, 0.5, 0.14);
    for (const x of [-0.42, 0.02]) pen.box(light(sea.look, color, 0.28), x, -0.36, 0.42, 0.2, 0.06, 0.024);
    for (const s of [-1, 1]) pen.box(color, s * 0.56 - 0.1, -0.46, 0.2, 0.38, 0.09);
    pen.flat(color, -0.5, -0.18, 1, 0.1);
    fish(pen, sea, 0.02, -0.46, 0.34, sea.gold, true);
  },
  (pen, sea, k) => {
    // A palm that was a small plant once
    pen.poly(sea.paint[(k + 1) % sea.paint.length], [[-0.24, -0.36], [0.24, -0.36], [0.17, 0], [-0.17, 0]]);
    pen.box(sea.paint[(k + 1) % sea.paint.length], -0.28, -0.42, 0.56, 0.1, 0.02);
    for (const [x, y] of [[-0.62, -0.62], [0.62, -0.6], [-0.46, -0.98], [0.46, -0.98], [0, -1.12]]) {
      pen.limb(sea.green, [[0, -0.4], [x * 0.5, y * 0.92], [x, y]], [0.03, 0.12, 0.01]);
      pen.curve(deep(sea.look, sea.green, 0.4), 0.018, [[0, -0.42], [x * 0.48, y * 0.9], [x * 0.92, y]]);
    }
  },
  (pen, sea) => {
    // The clock of the grandparents, lying down it still goes
    pen.at(0, -0.24, 1, (p) => {
      p.box(sea.wood, -0.22, -0.62, 0.44, 1.24, 0.04);
      p.poly(sea.wood, [[-0.28, -0.6], [0, -0.78], [0.28, -0.6]]);
      p.ball(sea.look.pale, 0, -0.38, 0.17);
      p.line(toned(sea.look, sea.look.ink, 0.04), 0.03, [0, -0.49], [0, -0.38], [0.08, -0.34]);
      p.box(sea.dark, -0.12, -0.1, 0.24, 0.56, 0.02, 0.02);
      p.line(sea.gold, 0.024, [0, -0.1], [0.03, 0.22]);
      p.ball(sea.gold, 0.03, 0.26, 0.075, 0.075, 0, 0.02);
    }, 1.42);
  },
  (pen, sea) => {
    // The bath was still full
    pen.form(sea.look.pale, (c) => {
      c.moveTo(-0.62, -0.52);
      c.bezierCurveTo(-0.58, 0.02, -0.4, -0.06, 0, -0.06);
      c.bezierCurveTo(0.4, -0.06, 0.58, 0.02, 0.62, -0.52);
      c.closePath();
    });
    for (const s of [-1, 1]) pen.ball(sea.gold, s * 0.34, -0.03, 0.07, 0.05);
    fish(pen, sea, 0.05, -0.62, 0.42, sea.red, false);
    for (const [x, r] of [[-0.42, 0.12], [-0.24, 0.1], [0.3, 0.11], [0.46, 0.13], [-0.08, 0.08]]) pen.ball(lerpColor(sea.look.pale, sea.water[0], 0.16), x, -0.55, r, r * 0.9, 0, 0.024);
    pen.box(sea.look.pale, -0.68, -0.54, 1.36, 0.1, 0.05);
  },
  (pen, sea, k) => {
    // Everything on one stack
    box(pen, sea, 0, 0, 0.96, 0.36, k);
    box(pen, sea, -0.07, -0.36, 0.7, 0.32, k + 1);
    box(pen, sea, 0.05, -0.68, 0.44, 0.26, k + 2);
    pen.limb(sea.look.pale, [[0.26, -0.72], [0.42, -0.72]], [0.1, 0.08]);
    pen.at(0.06, -0.94, 1, (p) => lamp(p, sea, 0, 0, 0.4, sea.pink), 0.14);
  },
  (pen, sea, k) => {
    // The bed, and the child sleeps on
    legs(pen, sea, [-0.6, 0.6], -0.12, 0.12);
    pen.box(sea.wood, -0.68, -0.68, 0.12, 0.6, 0.04);
    pen.box(sea.wood, 0.58, -0.44, 0.12, 0.36, 0.04);
    pen.box(sea.look.pale, -0.58, -0.4, 0.42, 0.18, 0.07);
    const child = sea.shells[(k + 2) % sea.shells.length];
    pen.ball(child.base, -0.34, -0.5, 0.17, 0.15);
    for (const x of [-0.42, -0.26]) {
      pen.ball(child.base, x, -0.64, 0.055);
      pen.arc(child.line, 0.02, x, -0.65, 0.03, 0.1, Math.PI - 0.1);
    }
    pen.arc(child.line, 0.022, -0.34, -0.51, 0.05, 0.3, Math.PI - 0.3);
    const quilt: Dot[] = [[-0.3, -0.46], [0.0, -0.52], [0.58, -0.4], [0.58, -0.12], [-0.3, -0.12]];
    pen.poly(sea.paint[k % sea.paint.length], quilt);
    pen.clip((c) => { for (const p of quilt) c.lineTo(...p); c.closePath(); }, () => {
      for (let i = 0; i < 8; i++) for (let j = 0; j < 4; j++) if ((i + j) % 2) pen.flat(sea.look.pale, -0.3 + i * 0.12, -0.54 + j * 0.12, 0.12, 0.12);
    });
  },
  (pen, sea, k) => {
    // A cupboard whose drawers have ideas of their own
    legs(pen, sea, [-0.42, 0.42], -0.1, 0.1);
    pen.box(sea.wood, -0.5, -0.82, 1, 0.74, 0.03);
    for (let j = 0; j < 3; j++) {
      const out = (j + k) % 3 === 0 ? 0.12 : 0;
      pen.box(sea.paint[(j + k) % sea.paint.length], -0.44 + out, -0.78 + j * 0.23, 0.88, 0.2, 0.02, 0.024);
      for (const x of [-0.2, 0.2]) pen.ball(sea.gold, x + out, -0.68 + j * 0.23, 0.032, 0.032, 0, 0.016);
      if (out) pen.limb(sea.look.pale, [[0.24 + out, -0.76 + j * 0.23], [0.42 + out, -0.7 + j * 0.23], [0.5 + out, -0.54 + j * 0.23]], [0.05, 0.05, 0.04], 0.02);
    }
    lamp(pen, sea, -0.24, -0.82, 0.36, sea.gold);
    pen.ball(sea.red, 0.2, -0.92, 0.12, 0.1);
    pen.limb(sea.red, [[0.3, -0.92], [0.42, -1.0]], [0.03, 0.02], 0.022);
  },
];

function fish(pen: Pen, sea: Sea, x: number, y: number, size: number, color: string, asleep: boolean) {
  const { look } = sea;
  pen.at(x, y, size, (p) => {
    p.poly(color, [[-0.4, 0], [-0.78, -0.3], [-0.78, 0.3]], 0.07);
    p.ball(color, 0, 0, 0.5, 0.33, 0, 0.07);
    for (const a of [-0.2, 0.0]) p.curve(light(look, color, 0.6), 0.08, [[a, -0.24], [a - 0.06, 0], [a, 0.24]]);
    const line = distinct(color, [toned(look, look.ink, 0.04), look.pale], 90);
    if (asleep) p.arc(line, 0.06, 0.26, -0.08, 0.08, 0.1, Math.PI - 0.1);
    else {
      p.ball(look.pale, 0.26, -0.08, 0.1, 0.1, 0, 0.05);
      p.disc(look.ink, 0.28, -0.08, 0.05);
    }
    p.arc(line, 0.05, 0.34, 0.05, 0.1, 0.3, 2);
  });
}

// ── Stories ─────────

interface Troop {
  sea: Sea;
  own: readonly number[];
  shell: (k: number) => Shell;
  plan: (k: number) => number;
  load: number;
  furniture: number;
  helpers: number;
}

/** Something on the raised claws */
function carrier(pen: Pen, troop: Troop, load: Load, feeling: Feeling, k = 0) {
  const wobble = (troop.own[3] - 0.5) * 0.12;
  drawLobster(pen, troop.sea, troop.shell(k), { plan: troop.plan(k), feeling, open: 0.1, load: (p) => p.at(0.24, -1.18, 1, (q) => load(q, troop.sea, Math.floor(troop.own[4] * 30)), wobble) });
}
const STORIES: readonly ((pen: Pen, troop: Troop) => void)[] = [
  ...LOADS.map((load, i) => (pen: Pen, troop: Troop) => carrier(pen, troop, load, (['smile', 'open', 'puff', 'smile', 'open', 'shut', 'puff'] as const)[i])),
  (pen, troop) => {
    // The vase did not survive
    const { sea } = troop;
    const vase = sea.blue;
    drawLobster(pen, sea, troop.shell(0), { plan: troop.plan(0), feeling: 'open', open: 0.02, hands: [[0.8, -0.96], [-0.2, -0.96]], turns: [-0.4, 0.4], load: (p) => {
      p.poly(vase, [[0.02, -1.72], [0.22, -1.72], [0.17, -1.56], [0.24, -1.46], [0.14, -1.36], [0.22, -1.26], [0.1, -1.12], [-0.06, -1.24], [-0.1, -1.44], [0.06, -1.58]]);
      p.poly(vase, [[0.36, -1.76], [0.54, -1.7], [0.48, -1.54], [0.64, -1.38], [0.56, -1.16], [0.38, -1.1], [0.42, -1.26], [0.32, -1.38], [0.42, -1.48]]);
      for (const [x, y] of [[0.02, -1.38], [0.52, -1.3]]) for (let i = 0; i < 4; i++) p.disc(sea.look.pale, ...polar(0.045, (i / 4) * TAU, x, y), 0.032);
      for (const [x, y, t] of [[0.26, -1.98, 0.2], [0.04, -1.94, 0.6], [0.5, -1.98, 1]]) {
        p.curve(sea.green, 0.03, [[0.28, -1.5], [x, y + 0.2], [x, y]]);
        for (let i = 0; i < 5; i++) p.disc(sea.pink, ...polar(0.07, (i / 5) * TAU + t, x, y), 0.052);
        p.disc(sea.gold, x, y, 0.04);
      }
      for (const [x, y] of [[0.3, -0.98], [0.84, -1.4], [-0.3, -1.4], [0.2, -0.86]]) p.poly(vase, [[x, y], [x + 0.1, y + 0.03], [x + 0.03, y + 0.1]], 0.02);
    } });
  },
  (pen, troop) => {
    // One has moved into the box
    const { sea } = troop;
    const shell = troop.shell(0);
    for (let k = 0; k < 6; k++) pen.limb(shell.base, [[-0.4 + k * 0.17, -0.2], [-0.46 + k * 0.2, -0.1], [-0.5 + k * 0.21, 0]], [0.036, 0.03, 0.012]);
    for (const [s, x] of [[-1, -0.55], [1, 0.62]] as const) arm(pen, shell, [x * 0.8, -0.5], [x + s * 0.14, -0.84], s, 0.44, 0.2, s * 0.3);
    pen.curve(deep(sea.look, shell.base, 0.35), 0.026, [[0.1, -1.1], [0.3, -1.6], [0.7, -1.66], [0.9, -1.4]]);
    pen.curve(deep(sea.look, shell.base, 0.35), 0.026, [[-0.1, -1.1], [-0.3, -1.6], [-0.7, -1.66], [-0.9, -1.4]]);
    pen.poly(deep(sea.look, sea.card, 0.35), [[-0.6, -0.94], [0.6, -0.94], [0.5, -1.02], [-0.5, -1.02]]);
    for (const x of [-0.17, 0.17]) {
      pen.limb(shell.base, [[x * 0.8, -0.84], [x, -1.16]], [0.045, 0.04]);
      pen.ball(sea.look.pale, x, -1.2, 0.12);
      pen.disc(sea.look.ink, x + 0.03, -1.19, 0.06, 0.068);
    }
    pen.poly(sea.card, [[-0.6, -0.94], [0.6, -0.94], [0.56, -0.14], [-0.56, -0.14]]);
    for (const s of [-1, 1]) pen.poly(light(sea.look, sea.card, 0.2), [[s * 0.6, -0.94], [s * 0.2, -0.94], [s * 0.32, -0.74], [s * 0.72, -0.76]]);
    // Curtains and a door bell already
    pen.box(sea.water[0], -0.22, -0.66, 0.44, 0.3, 0.02, 0.026);
    for (const s of [-1, 1]) pen.facet(sea.red, [s * 0.21, -0.65], [s * 0.02, -0.65], [s * 0.18, -0.37], [s * 0.21, -0.37]);
    pen.box(sea.green, -0.26, -0.36, 0.52, 0.07, 0.02, 0.022);
    for (const x of [-0.16, 0, 0.16]) pen.ball(sea.pink, x, -0.4, 0.05, 0.05, 0, 0.018);
    pen.ball(sea.gold, 0.42, -0.42, 0.04, 0.04, 0, 0.018);
  },
  (pen, troop) => {
    // The hermit crab only changes the shirt
    const { sea } = troop;
    const shell = sea.shells[3 % sea.shells.length];
    const shirt = (p: Pen, x: number, y: number, size: number, color: string, plan: number) => p.at(x, y, size, (q) => {
      const cut: Dot[] = [[-0.16, -0.36], [-0.5, -0.24], [-0.42, 0.02], [-0.27, -0.03], [-0.27, 0.4], [0.27, 0.4], [0.27, -0.03], [0.42, 0.02], [0.5, -0.24], [0.16, -0.36], [0, -0.28]];
      q.poly(color, cut, 0.045);
      q.clip((c) => { for (const d of cut) c.lineTo(...d); c.closePath(); }, () => {
        if (plan) for (let i = 0; i < 4; i++) q.flat(sea.look.pale, -0.5, -0.2 + i * 0.17, 1, 0.075);
        else for (const [a, b] of [[-0.14, -0.1], [0.12, 0.02], [-0.1, 0.2], [0.14, 0.28], [0.3, -0.16], [-0.34, -0.14]]) q.disc(sea.look.pale, a, b, 0.055);
      });
    });
    // The old house stands beside
    pen.blob(sea.pink, [[-0.92, 0], [-1.02, -0.3], [-0.82, -0.62], [-0.52, -0.74], [-0.3, -0.5], [-0.26, -0.16], [-0.36, 0]]);
    pen.curve(deep(sea.look, sea.pink, 0.4), 0.034, [[-0.34, -0.06], [-0.76, -0.06], [-0.88, -0.32], [-0.68, -0.54], [-0.5, -0.42], [-0.56, -0.26], [-0.66, -0.3]]);
    for (const [a, b] of [[-0.94, -0.2], [-0.8, -0.56], [-0.5, -0.66], [-0.34, -0.36]]) pen.disc(sea.look.pale, a, b, 0.036);
    pen.line(sea.wood, 0.045, [-0.2, 0], [-0.2, -1.42]);
    pen.line(sea.wood, 0.045, [1.0, 0], [1.0, -1.42]);
    pen.curve(sea.look.ink, 0.02, [[-0.2, -1.38], [0.4, -1.3], [1.0, -1.38]]);
    shirt(pen, 0.12, -1.12, 0.46, sea.gold, 0);
    shirt(pen, 0.72, -1.12, 0.46, sea.blue, 1);
    for (const s of [-1, 1]) for (const k of [0, 1]) pen.limb(shell.base, [[0.4 + s * 0.12, -0.18], [0.4 + s * (0.26 + k * 0.1), -0.22], [0.4 + s * (0.3 + k * 0.14), 0]], [0.036, 0.032, 0.012]);
    pen.ball(shell.base, 0.4, -0.34, 0.24, 0.3);
    shirt(pen, 0.4, -0.3, 0.62, sea.red, 1);
    for (const s of [-1, 1]) arm(pen, shell, [0.4 + s * 0.22, -0.36], [0.4 + s * 0.4, -0.6], s, 0.32, 0.16, s * 0.2);
    for (const s of [-1, 1]) {
      pen.limb(shell.base, [[0.4 + s * 0.08, -0.6], [0.4 + s * 0.11, -0.74]], [0.032, 0.03]);
      pen.ball(sea.look.pale, 0.4 + s * 0.11, -0.78, 0.08);
      pen.disc(sea.look.ink, 0.42 + s * 0.11, -0.78, 0.04, 0.046);
    }
    pen.ball(shell.base, 0.4, -0.58, 0.18, 0.12);
    pen.arc(shell.line, 0.026, 0.4, -0.62, 0.07, 0.3, Math.PI - 0.3);
  },
  (pen, troop) => {
    // The jellyfish packs the lamps, all at the same time
    const { sea } = troop;
    pen.box(sea.card, -0.5, -0.42, 1.0, 0.42, 0.01);
    for (const [x, color] of [[-0.28, sea.red], [0.26, sea.gold]] as const) lamp(pen, sea, x, -0.36, 0.42, color);
    pen.poly(sea.card, [[-0.5, -0.36], [0.5, -0.36], [0.5, 0], [-0.5, 0]]);
    pen.form(sea.red, heart(0.26, -0.18, 0.07), 0);
    const jelly = distinct(sea.water[1], [sea.pink, sea.gold], 60);
    const grips: readonly (readonly [Dot, string])[] = [[[-0.82, -0.72], sea.green], [[0.84, -0.86], sea.blue], [[-0.02, -0.5], sea.pink]];
    for (const [k, [[x, y], color]] of grips.entries()) {
      pen.curve(deep(sea.look, jelly, 0.25), 0.055, [[(k - 1) * 0.22, -1.3], [x * 0.5 + (k === 2 ? 0.14 : 0), y - 0.42], [x, y - 0.44]]);
      if (k < 2) lamp(pen, sea, x, y, 0.44, color);
    }
    for (const x of [-0.3, -0.12, 0.08, 0.28]) pen.curve(jelly, 0.05, [[x, -1.28], [x + 0.07, -1.1], [x - 0.05, -0.92], [x + 0.03, -0.74]]);
    pen.form(jelly, (c) => {
      c.moveTo(-0.52, -1.3);
      c.bezierCurveTo(-0.56, -2.06, 0.56, -2.06, 0.52, -1.3);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.39 - i * 0.26, -1.16, 0.26 - i * 0.26, -1.3);
      c.closePath();
    });
    for (const [x, y] of [[-0.24, -1.68], [0.06, -1.74], [0.3, -1.62]]) pen.disc(light(sea.look, jelly, 0.5), x, y, 0.06, 0.045);
    const ink = distinct(jelly, [toned(sea.look, sea.look.ink, 0.04), sea.look.pale], 90);
    for (const s of [-1, 1]) pen.disc(ink, s * 0.17, -1.48, 0.042, 0.054);
    pen.arc(ink, 0.03, 0, -1.46, 0.08, 0.3, Math.PI - 0.3);
  },
  (pen, troop) => {
    // The lorry comes from the best firm, and slowly
    const { sea } = troop;
    const skin = light(sea.look, sea.gold, 0.25);
    pen.limb(skin, [[-1.06, -0.06], [-0.2, -0.1], [0.62, -0.12], [0.86, -0.42], [0.86, -0.72]], [0.03, 0.12, 0.14, 0.14, 0.15]);
    for (const x of [0.78, 0.96]) {
      pen.limb(skin, [[x, -0.78], [x + (x - 0.86) * 0.7, -1.02]], [0.026, 0.024]);
      pen.ball(sea.look.pale, x + (x - 0.86) * 0.7, -1.05, 0.07);
      pen.disc(sea.look.ink, x + (x - 0.86) * 0.7 + 0.02, -1.05, 0.034, 0.04);
    }
    pen.arc(toned(sea.look, sea.look.ink, 0.04), 0.028, 0.92, -0.72, 0.08, 0.3, Math.PI - 0.5);
    const cart = sea.paint[Math.floor(troop.own[4] * 30) % sea.paint.length];
    pen.at(0.12, -0.34, 0.86, (p) => LOADS[4](p, sea, 1));
    pen.at(-0.62, -0.62, 0.84, (p) => {
      if (troop.furniture > 0.2) p.at(-0.06, -0.02, 0.9, (q) => LOADS[1](q, sea, 2));
    });
    // Before the load, a wall with a shell for a wheel
    pen.box(cart, -1.0, -0.72, 1.5, 0.54, 0.05);
    pen.line(light(sea.look, cart, 0.6), 0.06, [-0.94, -0.6], [0.44, -0.6]);
    for (const x of [-0.7, 0.22]) {
      pen.ball(sea.pink, x, -0.2, 0.2);
      pen.curve(deep(sea.look, sea.pink, 0.45), 0.034, Array.from({ length: 13 }, (_, i): Dot => polar(0.16 - i * 0.012, i * 0.95, x, -0.2)));
    }
    pen.form(sea.look.pale, heart(-0.24, -0.38, 0.1), 0.02);
  },
];

// scheme-mode: semantic — the sea stays blue or green, the sand warm, and lobsters come in all bright colours
export const lobsterMovingDay: PatternGenerator = {
  name: 'lobster-moving-day',
  displayName: 'Lobster Moving Day',
  description:
    'The lobsters move house, and everything is carried with claws. A vase does not survive it, a jellyfish packs all the lamps at once, a hermit crab only changes the shirt, a snail is the lorry, and one lobster has moved into the box.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const lobsterSize = getParam(options, paramDefs, 'lobsterSize');
    const furniture = getParam(options, paramDefs, 'furniture');
    const helpers = getParam(options, paramDefs, 'helpers');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.172, 29) * lobsterSize;
    const [slideX, slideY, order] = rolls(forkRand(rand), 3);
    const place = forkPlaces(rand);
    const storyDeck = deckOf(rand, STORIES.length);
    const shellDeck = deckOf(rand, 6);

    const few = fewHues(look);
    const tone = (hue: number, level: number, plain: number) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
    const blue = tone(200, 0.6, 0.62);
    const water = night ? [0.5, 0.66, 0.8].map((by) => lerpColor(tone(205, 0.36, 0.3), ink, by)) : [0.42, 0.24, 0.06].map((by) => lerpColor(tone(200, 0.68, 0.68), pale, by));
    const sea: Sea = {
      look,
      water,
      far: night ? lerpColor(water[0], pale, 0.08) : deep(look, water[2], 0.1),
      sand: night ? lerpColor(ink, tone(38, 0.6, 0.5), 0.42) : lerpColor(tone(40, 0.84, 0.86), pale, 0.15),
      sand2: night ? lerpColor(ink, tone(38, 0.6, 0.5), 0.56) : deep(look, tone(40, 0.8, 0.8), 0.1),
      weed: tone(150, 0.44, 0.36),
      weed2: tone(120, 0.6, 0.5),
      glint: night ? lerpColor(blue, pale, 0.4) : pale,
      shells: ([[6, 0.5, 0.32], [212, 0.42, 0.18], [40, 0.74, 0.76], [300, 0.46, 0.26], [345, 0.68, 0.62], [165, 0.5, 0.42]] as readonly (readonly [number, number, number])[]).map(([hue, level, plain], k) => {
        const own = tone(hue, level, plain);
        const base = distinct(water[1], [own, deep(look, own, 0.35), light(look, own, 0.4)], 55);
        return { base, mark: k === 2 ? tone(20, 0.5, 0.4) : light(look, base, 0.55), belly: light(look, base, 0.6), line: distinct(base, [toned(look, ink, 0.04), pale], 95) };
      }),
      paint: [tone(6, 0.5, 0.36), tone(150, 0.46, 0.28), tone(300, 0.44, 0.24), tone(212, 0.38, 0.16), tone(345, 0.7, 0.66)],
      wood: tone(28, 0.46, 0.44),
      dark: lerpColor(ink, pale, 0.18),
      card: tone(34, 0.7, 0.68),
      red: tone(6, 0.5, 0.3),
      gold: tone(46, 0.82, 0.92),
      green: tone(145, 0.48, 0.32),
      blue: tone(212, 0.44, 0.22),
      pink: tone(345, 0.74, 0.74),
    };

    ctx.fillStyle = water[0];
    ctx.fillRect(0, 0, options.width, options.height);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.034);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH + 0.9];
    const start = Math.floor(order * 132);
    const grid = 0.3;
    const xs = Array.from({ length: Math.ceil((hx * 2 + 1) / grid) + 1 }, (_, i) => Math.floor((-hx - 0.5) / grid) * grid + i * grid);
    const layer = (color: string, y: number, high: number, phase: number, low: number) => pen.form(color, (c) => {
      for (const x of xs) c.lineTo(x, y + Math.sin((x - offX) * 1.1 + phase) * high + Math.sin((x - offX) * 0.47 + phase * 2) * high);
      c.lineTo(xs[xs.length - 1], low);
      c.lineTo(xs[0], low);
      c.closePath();
    }, 0);
    for (const row of repeats(offY, HIGH, hy, HIGH * 1.2)) {
      const y0 = offY + row * HIGH;
      const way = wrap(row, 2) ? -1 : 1;
      // Water in flat layers
      pen.flat(water[0], -hx - 1, y0 - HIGH + 0.3, hx * 2 + 2, HIGH);
      layer(water[1], y0 - 1.62, 0.09, row * 1.7 + 1, y0 + 0.4);
      layer(water[2], y0 - 0.9, 0.08, row * 2.3 + 2, y0 + 0.4);
      const cols = repeats(offX, WIDE, hx, WIDE * 1.2).map((col) => ({ col, x: offX + (col + wrap(row, 2) / 2) * WIDE, own: rolls(place(row, col), 20) }));
      for (const { col, x, own } of cols) {
        // Far away: rocks with a gate, or a ship that has stopped moving
        const a = x + WIDE / 2;
        if (!see(a, y0 - 0.7, 1.4)) continue;
        const wide = wrap(col + row, 3);
        pen.at(a, y0 + 0.02, 1, (p) => {
          if (wide === 0) {
            p.form(sea.far, (c) => {
              c.moveTo(-1.0, 0);
              c.lineTo(-0.86, -0.66);
              c.lineTo(-0.3, -0.5);
              c.lineTo(0.5, -0.56);
              c.lineTo(0.94, -0.92);
              c.lineTo(0.78, 0);
              c.closePath();
            }, 0);
            p.line(sea.far, 0.09, [-0.1, -0.5], [0.1, -1.66]);
            p.facet(sea.far, [0.06, -1.56], [0.62, -0.96], [0.34, -0.9], [0.3, -0.74], [-0.04, -0.72]);
            for (const k of [-0.5, -0.1, 0.3]) p.disc(water[1], k, -0.32, 0.085);
          } else if (wide === 1) {
            p.blob(sea.far, [[-0.9, 0.06], [-0.84, -0.7], [-0.4, -1.12], [0.2, -1.02], [0.72, -0.86], [0.92, 0.06]], 0);
            p.disc(water[2], -0.02, -0.28, 0.32, 0.42);
          } else for (const [b, h] of [[-0.6, 1.1], [-0.2, 1.5], [0.2, 1.2], [0.56, 0.9]]) p.limb(sea.far, [[b, 0], [b + 0.09, -h * 0.4], [b - 0.07, -h * 0.7], [b + 0.08, -h]], [0.07, 0.07, 0.06, 0.01], 0);
        });
        for (let k = 0; k < 4; k++) pen.arc(sea.glint, 0.026, a + (own[k] - 0.5) * 0.5, y0 - 1.0 - k * 0.26 - own[k + 4] * 0.1, 0.04 + own[k + 8] * 0.05, 0, TAU);
      }
      layer(sea.sand, y0 - 0.1, 0.035, row, y0 + 0.36);
      layer(sea.sand2, y0 + 0.17, 0.03, row + 2, y0 + 0.36);
      for (const { col, x, own } of cols) {
        if (see(x, y0 - 0.9, 1.6)) {
          const story = dealt(storyDeck, col + row * 5 + start);
          const n = col * 5 + row * 2 + start;
          const troop: Troop = { sea, own, shell: (k) => sea.shells[dealt(shellDeck, n + k)], plan: (k) => Math.floor(own[12 + k] * 4), load: story, furniture, helpers };
          pen.disc(withAlpha(ink, 0.2), x, y0 + 0.02, 0.9, 0.06);
          pen.at(x, y0, 1, (p) => {
            if (own[16] > furniture * 1.3 + 0.1) drawLobster(p, sea, troop.shell(0), { plan: troop.plan(0), feeling: 'smile' });
            else STORIES[story](p, troop);
          }, 0, way < 0);
        }
        // Children and small helpers between them
        const a = x + (WIDE / 2) * 0.98;
        if (!see(a, y0, 0.9) || own[17] > helpers) continue;
        const small = Math.floor(own[18] * 5);
        pen.at(a, y0 + 0.22, 1, (p) => {
          if (small < 3) p.at(0.05, 0, 0.42, (q) => drawLobster(q, sea, sea.shells[dealt(shellDeck, col + row + start + 3)], { plan: Math.floor(own[19] * 4), feeling: small ? 'smile' : 'puff', load: (r) => {
            if (small === 0) box(r, sea, 0.24, -1.14, 0.7, 0.5, col + 60);
            else if (small === 1) r.at(0.24, -1.14, 1.2, (s) => lamp(s, sea, 0, 0, 0.6, sea.red));
            else r.at(0.26, -1.4, 1.1, (s) => fish(s, sea, 0, 0, 1, sea.gold, false));
          } }), 0, false, 0.05);
          else if (small === 3) {
            p.poly(sea.red, starDots(0, -0.12, 0.2, 0.5));
            for (const s of [-1, 1]) p.disc(toned(look, ink, 0.04), s * 0.045, -0.14, 0.018, 0.024);
            p.arc(toned(look, ink, 0.04), 0.016, 0, -0.12, 0.04, 0.3, Math.PI - 0.3);
          } else {
            for (const [b, h] of [[-0.14, 0.6], [0.02, 0.8], [0.16, 0.5]]) p.limb(b ? sea.weed : sea.weed2, [[b, 0], [b + 0.06, -h * 0.4], [b - 0.04, -h * 0.7], [b + 0.05, -h]], [0.045, 0.05, 0.04, 0.008], 0.024);
            p.ball(sea.pink, 0.3, -0.05, 0.1, 0.075);
          }
        }, 0, way < 0);
      }
    }
    ctx.restore();
  },
};
