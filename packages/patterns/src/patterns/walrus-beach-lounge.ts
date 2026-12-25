import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'walrusSize', label: 'Walrus Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crowding', label: 'Crowding', min: 0.45, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'comforts', label: 'Comforts', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const frac = (value: number) => value - Math.floor(value);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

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
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  let [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  // A palette of equal colours gets black or white as its second tone.
  if (contrastRatio(pale, ink) < 2) [pale, ink] = night ? ['#ffffff', ink] : [pale, '#000000'];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  const warm = hasWarmth(fgColors) && !single;
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#2a2224', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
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

/** Points along a smooth line, with a half width at each of them. */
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

/** Outline of an arm, a neck or a tail: half widths at each point, round ends */
const limbOf = (points: readonly Dot[], widths: readonly number[], steps = 6): Trace => (ctx) => {
  const spots = sampleLimb(points, widths, points.length < 3 ? 1 : steps);
  const last = spots.length - 1;
  const heading = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  spots.forEach(([x, y, w], i) => {
    const [px, py] = [x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w];
    if (i) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  });
  const [x1, y1, w1] = spots[last];
  ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
  for (let i = last; i >= 0; i--) {
    const [x, y, w] = spots[i];
    ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
  }
  const [x0, y0, w0] = spots[0];
  ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
  ctx.closePath();
};

const blobOf = (points: readonly Dot[]): Trace => (ctx) => traceSmooth(ctx, points);

const ballOf = (x: number, y: number, rx: number, ry = rx, turn = 0): Trace => (ctx) => {
  ctx.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
};

const polyOf = (points: readonly Dot[]): Trace => (ctx) => {
  points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point)));
  ctx.closePath();
};

const boxOf = (x: number, y: number, w: number, h: number, r: number | number[] = 0): Trace => (ctx) => ctx.roundRect(x, y, w, h, r);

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
  /** One shape made of one or more outlines: the rim goes round all of them together. */
  form(color: string | CanvasGradient, traces: Trace | readonly Trace[], rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    const list = typeof traces === 'function' ? [traces] : traces;
    if (rim > 0) {
      // Round corners cost much and do not show on small things
      ctx.lineJoin = pixel < 60 ? 'bevel' : 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      for (const trace of list) {
        ctx.beginPath();
        trace(ctx);
        ctx.stroke();
      }
    }
    ctx.fillStyle = color;
    for (const trace of list) {
      ctx.beginPath();
      trace(ctx);
      ctx.fill();
    }
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, ballOf(x, y, rx, ry, turn), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.form(color, boxOf(x, y, w, h, r), 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.form(color, ballOf(x, y, rx, ry, turn), 0);
  }
  facet(color: string, ...points: Dot[]) {
    this.form(color, polyOf(points), 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point))));
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: string, width: number, x: number, y: number, r: number, from = 0, to = TAU) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: Trace) {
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
  clip(traces: Trace | readonly Trace[], draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    for (const trace of typeof traces === 'function' ? [traces] : traces) trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

// ── Cells that press against each other ─────────

interface Site {
  x: number;
  y: number;
  /** Bigger bodies push the border away from themselves */
  weight: number;
}

/** The part of the plane that belongs to `site`: a box cut by the borders to all neighbours. x counts less than y, so cells lie flat. */
function cellOf(site: Site, others: readonly Site[], reach: number, squash: number): Dot[] {
  let cell: Dot[] = [[-reach / squash, -reach], [reach / squash, -reach], [reach / squash, reach], [-reach / squash, reach]];
  for (const other of others) {
    const [dx, dy] = [(other.x - site.x) * squash * squash, other.y - site.y];
    const limit = ((other.x - site.x) * dx + dy * dy + site.weight - other.weight) / 2;
    const side = ([x, y]: Dot) => x * dx + y * dy - limit;
    const next: Dot[] = [];
    cell.forEach((a, i) => {
      const b = cell[(i + 1) % cell.length];
      const [sa, sb] = [side(a), side(b)];
      if (sa <= 0) next.push(a);
      if (sa < 0 !== sb < 0 && sa !== sb) next.push(between(a, b, sa / (sa - sb)));
    });
    cell = next;
    if (cell.length < 3) return [];
  }
  return cell;
}

/** A polygon as a soft body: straight where neighbours press, round at the corners */
const softOf = (cell: readonly Dot[], shrink: number, grow = 0.38): Trace => (c) => {
  const points = cell.map(([x, y]): Dot => {
    const far = Math.hypot(x, y) || 1;
    return [x * (1 - shrink / far), y * (1 - shrink / far)];
  });
  points.forEach((point, i) => {
    const [before, after] = [points[(i + points.length - 1) % points.length], points[(i + 1) % points.length]];
    const [a, b] = [between(point, before, grow), between(point, after, grow)];
    if (i) c.lineTo(...a);
    else c.moveTo(...a);
    c.quadraticCurveTo(...point, ...b);
  });
  c.closePath();
};

// ── Walruses: sizes in body lengths, the cell is about 1.2 wide and 0.8 high ─────────

type Mood = 'sleep' | 'calm' | 'laugh' | 'grump' | 'gasp' | 'glance';
type Lie = 'belly' | 'back' | 'sit';
interface Skin {
  main: string;
  soft: string;
  dark: string;
  pad: string;
}
interface Kit {
  look: Look;
  red: string;
  gold: string;
  blue: string;
  green: string;
  plum: string;
  wood: string;
  sand: string;
  tint: (roll: number, level: number) => string;
}

/** Seen from the front, about 0.5 wide, chin at y = 0.24 */
function drawFace(pen: Pen, skin: Skin, mood: Mood, tusk: number, own: number) {
  const { look } = pen;
  const { ink, pale } = look;
  const { main, soft, dark, pad } = skin;
  pen.form(main, blobOf([[-0.215, 0.06], [-0.2, -0.11], [-0.1, -0.215], [0.1, -0.215], [0.2, -0.11], [0.215, 0.06], [0.13, 0.19], [-0.13, 0.19]]));
  if (pen.pixel > 90) {
    for (const [y, s] of [[-0.165, 0.055], [-0.135, 0.08]] as const) pen.curve(dark, 0.008, [[-s, y], [0, y - 0.012], [s, y]]);
    for (const s of [-1, 1]) pen.curve(dark, 0.008, [[s * 0.195, -0.04], [s * 0.17, -0.02], [s * 0.185, 0.01]]);
  }
  // Tusks grow out from under the whisker pads
  for (const s of [-1, 1]) pen.form(pale, limbOf([[s * 0.075, 0.12], [s * 0.088, 0.12 + tusk * 0.6], [s * 0.07, 0.13 + tusk]], [0.028, 0.024, 0.007]));
  if (mood === 'gasp' || mood === 'laugh') pen.form(ink, ballOf(0, 0.17, mood === 'gasp' ? 0.045 : 0.06, 0.05), 0);
  pen.form(pad, [ballOf(-0.085, 0.085, 0.108, 0.092, 0.2), ballOf(0.085, 0.085, 0.108, 0.092, -0.2)]);
  pen.form(deep(look, main, 0.62), blobOf([[-0.055, -0.012], [0, -0.028], [0.055, -0.012], [0.025, 0.028], [-0.025, 0.028]]), pen.rim * 0.6);
  if (pen.pixel > 60) {
    for (const s of [-1, 1]) for (const [x, y] of [[0.06, 0.07], [0.1, 0.055], [0.14, 0.075], [0.075, 0.115], [0.12, 0.115]]) pen.disc(dark, s * x, y, 0.0085);
    pen.stroke(lerpColor(pale, ink, 0.12), 0.0075, (c) => {
      for (const s of [-1, 1]) for (const [x, y, ex, ey] of [[0.14, 0.075, 0.3, 0.05], [0.13, 0.1, 0.29, 0.12], [0.11, 0.125, 0.25, 0.19]]) {
        c.moveTo(s * x, y);
        c.quadraticCurveTo(s * (x + ex) * 0.5, y - 0.02, s * ex, ey);
      }
    });
  }
  for (const s of [-1, 1]) {
    const x = s * 0.098;
    if (mood === 'sleep' || mood === 'laugh') pen.arc(ink, 0.014, x, mood === 'laugh' ? -0.055 : -0.085, 0.032, mood === 'laugh' ? 1.1 * Math.PI : 0.12 * Math.PI, mood === 'laugh' ? 1.9 * Math.PI : 0.88 * Math.PI);
    else {
      pen.form(soft, ballOf(x, -0.075, 0.042, 0.037), pen.rim * 0.5);
      const gaze = mood === 'glance' ? (own < 0.5 ? -0.013 : 0.013) : 0;
      pen.disc(ink, x + gaze, -0.072, 0.024, 0.026);
      pen.disc(pale, x + gaze + 0.008, -0.081, 0.008);
      if (mood === 'grump') pen.line(ink, 0.016, [x - s * 0.045, -0.095], [x + s * 0.045, -0.122]);
      if (mood === 'gasp') pen.arc(ink, 0.01, x, -0.1, 0.045, 1.2 * Math.PI, 1.8 * Math.PI);
    }
  }
}

/** A flipper with five rounded ends */
function drawFlipper(pen: Pen, skin: Skin, from: Dot, to: Dot, wide = 0.085) {
  const a = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const tips: Trace[] = [-2, -1, 0, 1, 2].map((k) => limbOf([to, polar(wide * (1.25 - Math.abs(k) * 0.16), a + k * 0.36, ...to)], [wide * 0.42, wide * 0.24]));
  pen.form(skin.dark, [limbOf([from, between(from, to, 0.5), to], [wide * 0.8, wide * 0.78, wide * 0.62]), ...tips], pen.rim);
  if (pen.pixel > 100) for (const k of [-1, 0, 1]) pen.line(deep(pen.look, skin.dark, 0.4), 0.007, polar(wide * 0.2, a + k * 0.4, ...to), polar(wide * 0.85, a + k * 0.3, ...to));
}

// ── Things that make a beach nicer ─────────

type Prop = (pen: Pen, kit: Kit, own: number) => void;

const hats: readonly Prop[] = [
  // Straw hat
  (p, { gold, red }) => {
    p.form(gold, [ballOf(0, -0.16, 0.29, 0.06), (c) => {
      c.moveTo(-0.15, -0.16);
      c.bezierCurveTo(-0.14, -0.34, 0.14, -0.34, 0.15, -0.16);
      c.closePath();
    }]);
    p.curve(red, 0.035, [[-0.145, -0.185], [0, -0.165], [0.145, -0.185]]);
    if (p.pixel > 80) for (const s of [0.19, 0.24]) p.stroke(deep(p.look, gold, 0.3), 0.007, (c) => c.ellipse(0, -0.16, s, 0.042, 0, 0.1, Math.PI - 0.1));
  },
  // Handkerchief with four knots
  (p, { red, look }) => {
    p.form(red, (c) => {
      c.moveTo(-0.19, -0.13);
      c.bezierCurveTo(-0.16, -0.27, 0.16, -0.27, 0.19, -0.13);
      c.quadraticCurveTo(0, -0.19, -0.19, -0.13);
      c.closePath();
    });
    for (const s of [-1, 1]) p.form(red, ballOf(s * 0.2, -0.13, 0.034, 0.024, s * 0.5));
    for (const x of [-0.09, 0, 0.09]) p.disc(look.pale, x, -0.205, 0.014);
  },
  // Bathing cap with flowers
  (p, { blue, look, gold }) => {
    p.form(light(look, blue, 0.35), (c) => {
      c.moveTo(-0.205, -0.1);
      c.bezierCurveTo(-0.2, -0.29, 0.2, -0.29, 0.205, -0.1);
      c.quadraticCurveTo(0, -0.17, -0.205, -0.1);
      c.closePath();
    });
    for (const [x, y] of [[-0.12, -0.17], [0, -0.215], [0.12, -0.17]]) {
      for (let k = 0; k < 5; k++) p.disc(look.pale, ...polar(0.022, k * 1.257, x, y), 0.017);
      p.disc(gold, x, y, 0.013);
    }
  },
  // Sun glasses with tinted lenses
  (p, { plum, look }) => {
    for (const s of [-1, 1]) {
      p.form(plum, ballOf(s * 0.098, -0.072, 0.07, 0.056), 0.014, look.ink);
      p.line(light(look, plum, 0.6), 0.012, [s * 0.098 - 0.03, -0.08], [s * 0.098 - 0.005, -0.1]);
    }
    p.line(look.ink, 0.018, [-0.03, -0.08], [0.03, -0.08]);
  },
  // Sleeping mask
  (p, { plum, gold }) => {
    p.form(plum, blobOf([[-0.2, -0.08], [-0.12, -0.14], [0, -0.115], [0.12, -0.14], [0.2, -0.08], [0.11, -0.02], [0, -0.05], [-0.11, -0.02]]));
    for (const s of [-1, 1]) p.arc(gold, 0.012, s * 0.1, -0.095, 0.034, 0.15 * Math.PI, 0.85 * Math.PI);
  },
];

/** Things between the flippers: they stand at (0, 0) and are about 0.3 wide */
const props = {
  book: (p, { tint, look }, own) => {
    const cover = tint(own, 0.42);
    p.form(cover, polyOf([[-0.19, -0.13], [0, -0.1], [0.19, -0.13], [0.19, 0.12], [0, 0.15], [-0.19, 0.12]]));
    for (const s of [-1, 1]) p.stroke(light(look, cover, 0.6), 0.012, (c) => c.rect(s * 0.095 - 0.055, -0.07, 0.11, 0.15));
    p.disc(light(look, cover, 0.6), 0.095, 0, 0.032);
    p.line(deep(look, cover, 0.4), 0.014, [0, -0.1], [0, 0.15]);
  },
  drink: (p, { wood, look, red, green }) => {
    p.line(red, 0.02, [0.03, -0.1], [0.09, -0.28]);
    p.form(wood, ballOf(0, 0, 0.12, 0.115));
    p.form(look.pale, ballOf(0, -0.075, 0.085, 0.032));
    p.form(green, limbOf([[-0.05, -0.08], [-0.13, -0.19]], [0.026, 0.008]));
    for (const y of [0, 0.045]) p.curve(deep(look, wood, 0.4), 0.009, [[-0.07, y], [0, y + 0.02], [0.07, y]]);
  },
  cards: (p, { look, red, blue, green }) => {
    for (let k = 0; k < 4; k++) p.at(0, 0.1, 1, (card) => {
      card.form(look.pale, boxOf(-0.055, -0.25, 0.11, 0.17, 0.014));
      const color = [red, blue, green, look.ink][k];
      if (k % 2) card.facet(color, [0, -0.2], [0.03, -0.16], [0, -0.12], [-0.03, -0.16]);
      else card.disc(color, 0, -0.165, 0.027);
    }, -0.5 + k * 0.33);
  },
  brush: (p, { blue, look, green }) => {
    p.form(blue, limbOf([[0, 0.05], [0.03, -0.2]], [0.018, 0.016]));
    p.form(look.pale, polyOf([[-0.03, -0.29], [0.02, -0.3], [0.035, -0.17], [-0.012, -0.16]]));
    p.form(blue, limbOf([[0.028, -0.17], [0.045, -0.3]], [0.018, 0.02]));
    for (const [x, y, r] of [[-0.05, -0.3, 0.022], [-0.08, -0.25, 0.015], [-0.055, -0.21, 0.012]]) p.ball(light(look, green, 0.75), x, y, r, r, 0, p.rim * 0.5);
  },
  ice: (p, { gold, red, look, plum }) => {
    p.form(gold, polyOf([[-0.075, -0.04], [0.075, -0.04], [0, 0.18]]));
    p.line(deep(look, gold, 0.35), 0.009, [-0.03, -0.03], [0.02, 0.1]);
    p.line(deep(look, gold, 0.35), 0.009, [0.04, -0.03], [-0.016, 0.11]);
    p.form(light(look, red, 0.4), ballOf(-0.04, -0.08, 0.07));
    p.form(light(look, plum, 0.45), ballOf(0.045, -0.09, 0.066));
    p.form(look.pale, ballOf(0, -0.165, 0.065));
  },
  fish: (p, { blue, look }) => {
    p.form(light(look, blue, 0.3), [blobOf([[-0.17, 0], [-0.05, -0.065], [0.1, -0.05], [0.17, 0], [0.09, 0.05], [-0.05, 0.06]]), polyOf([[-0.14, 0], [-0.25, -0.07], [-0.25, 0.07]])]);
    p.disc(look.ink, 0.11, -0.012, 0.014);
    p.arc(deep(look, blue, 0.2), 0.01, 0.045, 0, 0.045, -1, 1);
  },
  shell: (p, { red, look }) => {
    const shell = light(look, red, 0.45);
    p.form(shell, blobOf([[-0.13, 0.03], [-0.09, -0.09], [0.05, -0.11], [0.15, -0.02], [0.08, 0.09], [-0.05, 0.1]]));
    p.curve(deep(look, shell, 0.4), 0.012, Array.from({ length: 11 }, (_, k) => polar(0.075 - k * 0.0065, k * 0.8, 0.02, 0)));
  },
  scratcher: (p, { wood, look }) => {
    p.form(wood, limbOf([[-0.05, 0.12], [0.1, -0.26]], [0.018, 0.016]));
    p.form(wood, limbOf([[0.1, -0.26], [0.18, -0.33], [0.24, -0.27]], [0.02, 0.022, 0.012]));
    p.line(deep(look, wood, 0.5), 0.01, [0.17, -0.31], [0.2, -0.27]);
  },
  lotion: (p, { gold, look, red }) => {
    p.form(gold, boxOf(-0.055, -0.12, 0.11, 0.2, 0.025));
    p.form(look.pale, boxOf(-0.03, -0.17, 0.06, 0.05, 0.01));
    p.disc(red, 0, -0.03, 0.034);
    p.form(look.pale, blobOf([[-0.01, -0.18], [0.05, -0.23], [0.13, -0.2], [0.09, -0.16], [0.02, -0.16]]));
  },
  knit: (p, { red, look, gold }) => {
    for (let k = 0; k < 4; k++) p.form(k % 2 ? red : light(look, red, 0.5), boxOf(-0.11, -0.05 + k * 0.05, 0.22, 0.055, 0.02));
    for (const s of [-1, 1]) {
      p.line(look.ink, 0.018, [s * 0.18, -0.16], [-s * 0.1, -0.03]);
      p.disc(gold, s * 0.18, -0.16, 0.018);
    }
  },
} satisfies Record<string, Prop>;
type PropName = keyof typeof props;

interface Scene {
  lie: Lie;
  mood: Mood;
  prop?: PropName;
  hat?: number;
  towel?: boolean;
  /** Extra guest on the body */
  guest?: 'baby' | 'gull' | 'ball';
  wave?: boolean;
}

const SCENES: readonly Scene[] = [
  { lie: 'belly', mood: 'sleep' },
  { lie: 'back', mood: 'calm', prop: 'book', hat: 0 },
  { lie: 'sit', mood: 'glance', prop: 'cards' },
  { lie: 'belly', mood: 'grump', guest: 'gull' },
  { lie: 'back', mood: 'sleep', hat: 4, towel: true },
  { lie: 'sit', mood: 'glance', prop: 'cards', hat: 1 },
  { lie: 'belly', mood: 'gasp', prop: 'brush' },
  { lie: 'back', mood: 'laugh', prop: 'drink', hat: 3 },
  { lie: 'sit', mood: 'laugh', wave: true, hat: 2 },
  { lie: 'belly', mood: 'sleep', guest: 'baby', towel: true },
  { lie: 'back', mood: 'calm', prop: 'ice', hat: 1 },
  { lie: 'sit', mood: 'calm', prop: 'knit' },
  { lie: 'belly', mood: 'laugh', prop: 'scratcher', hat: 0 },
  { lie: 'back', mood: 'glance', prop: 'fish', guest: 'ball' },
  { lie: 'sit', mood: 'calm', prop: 'lotion', hat: 3 },
  { lie: 'belly', mood: 'calm', prop: 'shell', hat: 2 },
  { lie: 'back', mood: 'sleep', hat: 0, towel: true },
];

function drawGull(pen: Pen, { look, gold }: Kit) {
  pen.line(gold, 0.016, [-0.02, 0], [-0.02, -0.08]);
  pen.line(gold, 0.016, [0.03, 0], [0.03, -0.08]);
  pen.form(look.pale, blobOf([[-0.2, -0.1], [-0.05, -0.18], [0.06, -0.26], [0.13, -0.27], [0.15, -0.2], [0.1, -0.09], [-0.03, -0.06]]));
  pen.form(deep(look, look.pale, 0.4), blobOf([[-0.23, -0.11], [-0.06, -0.165], [0.04, -0.12], [-0.05, -0.08]]));
  pen.form(gold, polyOf([[0.14, -0.245], [0.22, -0.215], [0.14, -0.205]]));
  pen.disc(look.ink, 0.11, -0.24, 0.013);
}

function drawCrab(pen: Pen, color: string, kit: Kit) {
  const { look } = kit;
  for (const s of [-1, 1]) {
    for (let k = 0; k < 3; k++) pen.stroke(deep(look, color, 0.35), 0.035, (c) => {
      c.moveTo(s * 0.12, 0.02 + k * 0.03);
      c.lineTo(s * (0.27 + k * 0.01), -0.04 + k * 0.07);
      c.lineTo(s * (0.32 - k * 0.02), 0.08 + k * 0.05);
    });
    pen.form(color, limbOf([[s * 0.15, -0.05], [s * 0.27, -0.14]], [0.035, 0.035]));
    pen.form(color, [blobOf([[s * 0.25, -0.13], [s * 0.2, -0.26], [s * 0.27, -0.33], [s * 0.29, -0.23]]), blobOf([[s * 0.27, -0.13], [s * 0.38, -0.2], [s * 0.38, -0.31], [s * 0.3, -0.24]])]);
    pen.line(look.ink, 0.024, [s * 0.05, -0.1], [s * 0.065, -0.2]);
    pen.form(look.pale, ballOf(s * 0.065, -0.22, 0.045));
    pen.disc(look.ink, s * 0.065 + 0.013, -0.215, 0.021);
  }
  pen.form(color, blobOf([[-0.2, 0.0], [-0.12, -0.11], [0.12, -0.11], [0.2, 0.0], [0.1, 0.1], [-0.1, 0.1]]));
  pen.arc(look.ink, 0.018, 0, 0.0, 0.045, 1.15 * Math.PI, 1.85 * Math.PI);
}

function drawParasol(pen: Pen, a: string, b: string, kit: Kit) {
  const { look } = kit;
  pen.line(look.ink, 0.045, [0, 0.42], [0, -0.5]);
  pen.line(look.pale, 0.028, [0, 0.42], [0, -0.5]);
  const dome: Trace = (c) => {
    c.moveTo(-0.6, -0.12);
    c.bezierCurveTo(-0.5, -0.68, 0.5, -0.68, 0.6, -0.12);
    for (let k = 5; k >= 0; k--) c.quadraticCurveTo(-0.6 + (k + 0.5) * 0.2, -0.04, -0.6 + k * 0.2, -0.12);
    c.closePath();
  };
  pen.form(a, dome);
  pen.clip(dome, () => {
    for (let k = 0; k < 6; k += 2) pen.form(b, (c) => {
      const [x0, x1] = [-0.6 + k * 0.2, -0.6 + (k + 1) * 0.2];
      c.moveTo(0, -0.56);
      c.quadraticCurveTo(x0 * 0.95, -0.5, x0, -0.02);
      c.lineTo(x1, -0.02);
      c.quadraticCurveTo(x1 * 0.95, -0.5, 0, -0.56);
      c.closePath();
    }, 0);
  });
  pen.stroke(look.ink, pen.rim, dome);
  pen.form(b, ballOf(0, -0.55, 0.035));
}

// scheme-mode: semantic — skins in warm and quiet hues at different levels, towels in all colours
export const walrusBeachLounge: PatternGenerator = {
  name: 'walrus-beach-lounge',
  displayName: 'Walrus Beach Lounge',
  description:
    'A beach so full of walruses that no sand is left. The soft bodies press together like cells and fold where they touch. They snore, read, play cards, knit, brush tusks and squeeze in one more friend, ice floes drift by, and a small crab looks for the sea.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const walrusSize = getParam(options, paramDefs, 'walrusSize');
    const crowding = getParam(options, paramDefs, 'crowding');
    const comforts = getParam(options, paramDefs, 'comforts');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 8);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const level = (day: number, dark: number) => (night ? dark : day);
    // Bodies shrink more slowly than the slider grows, so faces stay readable.
    const short = Math.min(width, height) / getOversampleScale(options);
    const unit = Math.max(short / granularity ** 0.62, Math.min(short, 84));
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.0045);

    const Z = 0.33 * walrusSize;
    const [stepX, stepY] = [Z * 1.2, Z * 0.86];
    const sea = near(look, 205, level(0.48, 0.24));
    const sand = near(look, 40, level(0.8, 0.42));
    const skins = [[16, 0.46], [350, 0.62], [28, 0.66], [225, 0.52], [20, 0.34], [300, 0.5]].map(([hue, tone]): Skin => {
      const main = lerpColor(near(look, hue, tone * level(1, 0.92)), near(look, 24, tone), 0.35);
      return { main, soft: light(look, main, 0.24), dark: deep(look, main, 0.26), pad: light(look, main, 0.42) };
    });
    const kit: Kit = {
      look,
      red: near(look, 4, 0.5),
      gold: near(look, 45, 0.76),
      blue: near(look, 212, 0.44),
      green: near(look, 140, 0.44),
      plum: near(look, 285, 0.34),
      wood: near(look, 26, 0.44),
      sand,
      tint: (roll, tone) => toned(look, pick(brights, roll), tone),
    };
    // ── Beaches with a strip of sea between them
    const beach = stepY * 5;
    const strip = stepY * 1.75;
    const period = beach + strip;
    const shift = (0.1 + scene[0] * 0.62) * period;
    const shore = (x: number, k: number) => Math.sin(x * 2.1 + scene[1] * 6 + k * 2) * 0.045 + Math.sin(x * 5.2 + scene[1] * 11 + k) * 0.018;
    /** Below 0 on the beach, above 0 in the water */
    const wet = (x: number, y: number) => {
      const k = Math.floor((y - shift) / period);
      const t = y - shift - k * period;
      return Math.min(t - beach - shore(x, k), period + shore(x, k + 0.5) - t);
    };
    pen.flat(deep(look, sand, level(0.34, 0.4)), -w, -h, w * 2, h * 2);
    for (let k = Math.floor((-h - shift) / period) - 1; shift + k * period < h + 0.2; k++) {
      const [top, bottom] = [shift + k * period + beach, shift + (k + 1) * period];
      const edge = (at: (x: number) => number): Dot[] => {
        const line: Dot[] = [];
        for (let x = Math.floor(-w / 0.08) * 0.08 - 0.08; x < w + 0.16; x += 0.08) line.push([x, at(x)]);
        return line;
      };
      const upper = (d: number) => edge((x) => top + shore(x, k) + d);
      const lower = (d: number) => edge((x) => bottom + shore(x, k + 0.5) - d).reverse();
      for (const [d, color] of [[-0.05, sand], [-0.012, pale], [0.012, light(look, sea, 0.3)], [0.035, sea]] as const) pen.form(color, polyOf([...upper(d), ...lower(d)]), 0);
      for (let i = Math.floor(-w / 0.3) - 1; i * 0.3 < w; i++) for (const t of [0.35, 0.68]) {
        const own = rolls(place(5, k, i, t * 100), 2);
        const [x, y] = [(i + own[0]) * 0.3, mix(top, bottom, t + (own[1] - 0.5) * 0.1)];
        pen.curve(light(look, sea, 0.36), 0.007, [[x - 0.05, y], [x - 0.02, y - 0.012], [x + 0.01, y], [x + 0.04, y - 0.012], [x + 0.07, y]]);
      }
    }
    // ── Who lies where
    interface Body extends Site { col: number; row: number; own: number[]; wet: boolean; home: boolean }
    const [originX, originY] = [scene[2] * stepX, shift + stepY * 0.55];
    const bodies = new Map<string, Body>();
    const bodyAt = (col: number, row: number): Body => {
      const key = `${col},${row}`;
      const known = bodies.get(key);
      if (known) return known;
      const own = rolls(place(1, col, row), 20);
      const x = originX + (col + wrapIndex(row, 2) * 0.5 + (own[0] - 0.5) * 0.34) * stepX;
      const y = originY + (row + (own[1] - 0.5) * 0.26) * stepY;
      const isWet = wet(x, y) > -0.02 * Z;
      const body: Body = { x, y, col, row, own, weight: (isWet ? -0.42 : own[2] ** 3 * 0.42 - 0.08) * Z * Z, wet: isWet, home: own[3] < 0.35 + crowding * 0.64 };
      bodies.set(key, body);
      return body;
    };
    const cells: { body: Body; cell: Dot[]; skin: Skin }[] = [];
    const [r0, r1] = [Math.floor((-h - originY) / stepY) - 1, Math.ceil((h - originY) / stepY) + 1];
    const [c0, c1] = [Math.floor((-w - originX) / stepX) - 2, Math.ceil((w - originX) / stepX) + 1];
    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
      const body = bodyAt(col, row);
      if (body.x < -w - Z || body.x > w + Z || body.y < -h - Z * 0.9 || body.y > h + Z * 1.1) continue;
      const others: Body[] = [];
      for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) if (dr || dc) others.push(bodyAt(col + dc, row + dr));
      const cell = cellOf(body, others, Z * 0.85, 0.74);
      if (cell.length > 2) cells.push({ body, cell, skin: nth(skins, col * 2 + row * 3 + Math.floor(body.own[4] * 2)) });
    }
    const scenes = Math.floor(scene[3] * SCENES.length);
    const sceneOf = ({ col, row }: Body): Scene => nth(SCENES, col * 5 + row * 7 + scenes);

    // ── First all bodies, so that heads and flippers lie on the neighbours
    for (const { body, cell, skin } of cells) {
      const { x, y, own } = body;
      if (body.wet) {
        // Ice floes, some with a guest
        if (own[5] > 0.72) continue;
        pen.at(x, y, 1, (p) => {
          const floe = softOf(cell, Z * (0.16 + own[6] * 0.1), 0.16);
          p.at(0, Z * 0.07, 1, (q) => q.form(lerpColor(sea, pale, 0.45), floe));
          p.form(lerpColor(pale, sea, 0.06), floe);
          p.clip(floe, () => {
            p.line(lerpColor(pale, sea, 0.34), 0.007, [-Z * 0.4, Z * 0.05], [-Z * 0.1, -Z * 0.06], [Z * 0.05, Z * 0.08], [Z * 0.5, Z * 0.02]);
            p.line(lerpColor(pale, sea, 0.34), 0.005, [-Z * 0.1, -Z * 0.06], [-Z * 0.02, -Z * 0.4]);
          });
        });
        continue;
      }
      if (!body.home) {
        // Free sand is gone in no time: somebody has already put down a towel
        pen.at(x, y, 1, (p) => {
          const spot = softOf(cell, Z * 0.02);
          p.form(sand, spot, 0);
          p.clip(spot, () => {
            for (let k = 0; k < 9; k++) p.disc(deep(look, sand, 0.2), (frac(own[6] + k * 0.618) - 0.5) * Z, (frac(own[7] + k * 0.382) - 0.5) * Z * 0.8, 0.004);
          });
          p.at(0, 0, Z, (q) => {
            const [a, b] = [kit.tint(own[8], 0.5), light(look, kit.tint(own[8], 0.5), 0.6)];
            q.form(a, boxOf(-0.36, -0.16, 0.72, 0.34, 0.02));
            for (let k = 0; k < 4; k++) q.flat(b, -0.3 + k * 0.18, -0.16, 0.07, 0.34);
          }, (own[9] - 0.5) * 0.8, false, 0.014);
        });
        continue;
      }
      const act = sceneOf(body);
      pen.at(x, y, 1, (p) => {
        const shape = softOf(cell, Z * mix(0.06, 0.012, crowding));
        p.form(skin.main, shape, 0.006);
        p.clip(shape, () => {
          // Light from above left, a dark lower rim
          p.form(skin.dark, shape, 0);
          p.at(-Z * 0.03, -Z * 0.05, 0.97, (q) => q.form(skin.main, shape, 0));
          p.at(-Z * 0.08, -Z * 0.12, 0.62, (q) => q.form(lerpColor(skin.main, skin.soft, 0.55), shape, 0));
          if (unit * Z > 34) {
            // Folds where the neighbours press
            cell.forEach((corner, i) => {
              const next = cell[(i + 1) % cell.length];
              if (Math.hypot(next[0] - corner[0], next[1] - corner[1]) < Z * 0.3) return;
              for (const [t, long] of [[0.32, 0.2], [0.5, 0.27], [0.68, 0.18]]) {
                const [ex, ey] = between(corner, next, t);
                const bend = 0.04 * Z * (t < 0.5 ? 1 : -1);
                p.curve(skin.dark, 0.006, [[ex * 0.97, ey * 0.97], [ex * (1 - long * 0.5) + bend, ey * (1 - long * 0.5)], [ex * (1 - long) + bend * 0.6, ey * (1 - long)]]);
              }
            });
            for (let k = 0; k < 8; k++) p.disc(skin.dark, (frac(own[6] + k * 0.618) - 0.5) * Z * 0.8, (frac(own[7] + k * 0.382) - 0.62) * Z * 0.6, 0.0032 + 0.002 * (k % 3));
          }
          if (act.lie === 'back') p.at(0, 0, Z, (q) => q.form(light(look, skin.main, 0.5), ballOf(own[10] < 0.5 ? 0.1 : -0.1, 0.06, 0.34, 0.24), 0));
          if (act.towel && own[11] < comforts + 0.1) p.at(0, 0, Z, (q) => {
            const [a, b] = [kit.tint(own[8], 0.5), light(look, kit.tint(own[8], 0.5), 0.62)];
            const s = own[10] < 0.5 ? 1 : -1;
            q.form(a, boxOf(-0.2 + s * 0.1, -0.7, 0.4, 1.4, 0), 0.014);
            for (let k = 0; k < 9; k++) q.flat(b, -0.2 + s * 0.1, -0.68 + k * 0.17, 0.4, 0.07);
          }, 0.14);
        });
      });
    }

    // ── Heads, flippers and comforts from the back to the front
    const drawWalrus = (p: Pen, body: Body, skin: Skin, act: Scene, room: number) => {
      const { own } = body;
      const s = own[10] < 0.5 ? -1 : 1;
      const cosy = own[11] < comforts + 0.1;
      const mood = act.mood === 'grump' && own[12] < 0.4 ? 'gasp' : act.mood;
      const tusk = 0.13 + own[13] * 0.12;
      const hold = (x: number, y: number, turn = 0, size = 1) => {
        if (act.prop && cosy) p.at(x, y, size, (q) => props[act.prop as PropName](q, kit, own[14]), turn, false, p.rim / size);
      };
      const face = (x: number, y: number, turn: number, size = 1) => p.at(x, y, size, (head) => {
        drawFace(head, skin, act.hat === 4 && cosy ? 'calm' : mood, tusk, own[15]);
        if (act.hat !== undefined && cosy) hats[act.hat](head, kit, own[14]);
      }, turn);
      const guest = (x: number, y: number) => {
        if (act.guest === 'gull') p.at(x, y, 1, (q) => drawGull(q, kit), 0, s > 0);
        if (act.guest === 'baby') p.at(x, y, 1, (q) => {
          const child: Skin = { ...skin, main: light(look, skin.main, 0.2), pad: light(look, skin.main, 0.6) };
          q.form(child.main, blobOf([[-0.24, 0.03], [-0.16, -0.13], [0.06, -0.15], [0.2, -0.03], [0.14, 0.09], [-0.12, 0.1]]));
          q.at(0.13 * -s, -0.12, 0.58, (r) => drawFace(r, child, 'sleep', 0.02, 0));
        });
        if (act.guest === 'ball' && cosy) p.at(x, y - 0.12, 1, (q) => {
          q.form(look.pale, ballOf(0, 0, 0.13));
          for (const [k, color] of [[0, kit.red], [1, kit.blue], [2, kit.gold]] as const) q.form(color, (c) => {
            c.moveTo(0, 0);
            c.arc(0, 0, 0.13, k * 2.094, k * 2.094 + 1.05);
            c.closePath();
          }, 0);
        });
      };
      if (act.lie === 'belly') {
        for (const k of [0, 1]) drawFlipper(p, skin, [-s * room * 0.72, 0.12 + k * 0.1], [-s * (room * 0.92), 0.17 + k * 0.13], 0.075);
        guest(-s * 0.12, -0.24);
        drawFlipper(p, skin, [s * 0.05, 0.14], [s * 0.1, 0.33]);
        if (act.prop === 'brush') hold(s * 0.52, 0.02, s * -0.7);
        else if (act.prop === 'scratcher') hold(-s * 0.05, -0.12, -s * 0.9);
        else hold(s * 0.54, -0.02, 0);
        if (act.prop && cosy) drawFlipper(p, skin, [s * 0.2, 0.0], act.prop === 'scratcher' ? [-s * 0.02, -0.02] : [s * 0.5, 0.05], 0.07);
        face(s * 0.28, -0.05, s * 0.1);
        if (mood === 'sleep' && own[16] < 0.6) for (const [k, r] of [[0, 0.03], [1, 0.045], [2, 0.062]]) p.ball(lerpColor(pale, sea, 0.2), s * (0.42 + k * 0.08), -0.2 - k * 0.11, r, r, 0, p.rim * 0.7);
      } else if (act.lie === 'back') {
        for (const k of [0, 1]) drawFlipper(p, skin, [-s * room * 0.66, 0.02 + k * 0.1], [-s * room * 0.86, -0.12 + k * 0.1], 0.08);
        guest(-s * 0.16, -0.02);
        const at: Dot = [-s * 0.08, 0.02];
        hold(at[0], at[1] - 0.05, s * -0.12, 1.1);
        for (const k of [-1, 1]) drawFlipper(p, skin, [s * 0.16, k * 0.2 + 0.05], [at[0] + (act.prop && cosy ? s * 0.07 : 0) + s * 0.06, at[1] + k * (act.prop && cosy ? 0.12 : 0.055) + 0.02], 0.062);
        face(s * 0.3, -0.06, s * 0.42);
      } else {
        p.form(light(look, skin.main, 0.36), ballOf(0, 0.2, 0.2, 0.17), 0);
        for (const k of [-1, 1]) if (!(act.wave && k === s)) drawFlipper(p, skin, [k * 0.23, 0.08], act.prop && cosy ? [k * 0.1, 0.24] : [k * 0.38, 0.27], 0.07);
        if (act.wave) drawFlipper(p, skin, [s * 0.24, -0.02], [s * 0.42, -0.3], 0.08);
        face(0, -0.1, s * 0.06);
        hold(0, 0.29, 0, 1);
        if (act.prop && cosy) for (const k of [-1, 1]) p.form(skin.dark, ballOf(k * 0.12, 0.3, 0.055, 0.045, k * 0.5));
      }
    };
    for (const { body, cell, skin } of cells) {
      const { x, y, own } = body;
      if (!body.wet && !body.home) continue;
      if (body.wet) {
        if (own[5] > 0.44) continue;
        pen.at(x, y - Z * 0.1, Z * 0.62, (p) => {
          p.form(skin.main, blobOf([[-0.5, 0.2], [-0.46, -0.02], [-0.2, -0.2], [0.2, -0.2], [0.46, 0.0], [0.5, 0.2], [0.2, 0.3], [-0.2, 0.3]]));
          if (own[17] < comforts * 0.7) p.at(own[10] < 0.5 ? 0.34 : -0.34, -0.2, 0.9, (q) => drawParasol(q, kit.tint(own[8], 0.5), light(look, kit.tint(own[8], 0.5), 0.7), kit));
          drawWalrus(p, body, skin, sceneOf(body), 0.55);
        }, 0, false, 0.014);
        continue;
      }
      const room = Math.min(0.66, Math.max(...cell.map(([cx]) => Math.abs(cx))) / Z);
      pen.at(x, y, Z, (p) => drawWalrus(p, body, skin, sceneOf(body), room), 0, false, 0.0135);
    }
    // ── On top: parasols, and the crab on its long way to the water
    for (const { body, cell } of cells) {
      const { x, y, own, col, row } = body;
      if (body.wet) continue;
      const [cx, cy] = cell[Math.floor(own[18] * cell.length)];
      if (own[17] < comforts * 0.1) pen.at(x + cx, y + cy - Z * 0.1, Z * 0.82, (p) => drawParasol(p, kit.tint(own[8], 0.5), light(look, kit.tint(own[8], 0.5), 0.72), kit), (own[14] - 0.5) * 0.4, false, 0.014);
      else if (wrapIndex(col * 3 + row * 5 + scenes, 11) === 4) pen.at(x + cx, y + cy, Z * 0.44, (p) => {
        drawCrab(p, distinct(skins[0].main, [kit.red, kit.gold], 60), kit);
        for (let k = 1; k < 5; k++) p.disc(ink, -0.36 - k * 0.11, 0.12 + (k % 2) * 0.06, 0.018);
      }, (own[14] - 0.5) * 0.5, own[10] < 0.5, 0.026);
    }
    ctx.restore();
  },
};
