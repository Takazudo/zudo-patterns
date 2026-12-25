import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pageSize', label: 'Page Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'solved', label: 'Solved (only dots to coloured in)', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'helpers', label: 'Helpers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86', '#7d4e37'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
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
    /** Draws everything in this one colour, for shadows */
    readonly flatColor?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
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
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const trace = (more: number) => {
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
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = deep(look, color, 0.72);
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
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
    ctx.strokeStyle = this.flatColor ?? color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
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

// ── Small people, one unit tall, feet at y = 0, turned to the right ─────────

interface Outfit {
  skin: string;
  hair: string;
  top: string;
  low: string;
  shoe: string;
  hat: string;
  /** Hair and hat, 0 to 7 */
  style: number;
  skirt: boolean;
}

function outfitOf(look: Look, rand: Rand, ground: string, colors: readonly string[] = look.brights): Outfit {
  const [skinRoll, hairRoll, topRoll, lowRoll, shoeRoll, hatRoll, style, skirt] = rolls(rand, 8);
  const skin = distinct(ground, [pick(look.skins, skinRoll), ...look.skins], 45);
  const top = distinct(skin, [...[pick(colors, topRoll), ...colors].filter((color) => contrastRatio(color, ground) > 1.25), look.ink, look.pale], 85);
  const low = distinct(top, [...[pick(colors, lowRoll), look.ink, ...colors].filter((color) => contrastRatio(color, ground) > 1.25), look.ink, look.pale], 85);
  const hair = distinct(skin, [pick(look.hairs, hairRoll), ...look.hairs, look.ink], 60);
  return { skin, hair, top, low, shoe: distinct(ground, [shoeRoll < 0.5 ? look.ink : top, look.ink, look.pale], 70), hat: distinct(hair, [pick(colors, hatRoll), ...colors, look.pale], 85), style: Math.floor(style * 8), skirt: skirt < 0.4 };
}

interface Pose {
  hip: Dot;
  neck: Dot;
  /** The far hand and foot first */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** Turn of the head */
  nod?: number;
  /** Which way elbows and knees bend, 1 or -1 */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
}

function drawPerson(pen: Pen, wear: Outfit, pose: Pose, face?: (head: Pen) => void) {
  const { look } = pen;
  const { hip, neck, hands, feet, nod = 0, arms = [1, 1], legs = [-1, -1] } = pose;
  const lean = Math.atan2(neck[0] - hip[0], hip[1] - neck[1]);
  const across = (from: Dot, side: number): Dot => [from[0] + Math.cos(lean) * side, from[1] + Math.sin(lean) * side];
  const leg = (i: 0 | 1) => {
    const start = across(hip, i ? 0.035 : -0.035);
    const foot: Dot = [feet[i][0], feet[i][1] - 0.03];
    const knee = elbow(start, foot, 0.225, 0.225, legs[i]);
    pen.limb(wear.skirt ? wear.skin : wear.low, [start, knee, foot], wear.skirt ? [0.036, 0.032, 0.026] : [0.052, 0.045, 0.036]);
    pen.form(wear.shoe, (c) => {
      c.moveTo(foot[0] - 0.04, foot[1] - 0.012);
      c.lineTo(foot[0] + 0.02, foot[1] - 0.014);
      c.quadraticCurveTo(foot[0] + 0.095, foot[1] + 0.0, foot[0] + 0.09, foot[1] + 0.03);
      c.lineTo(foot[0] - 0.04, foot[1] + 0.03);
      c.closePath();
    });
  };
  const arm = (i: 0 | 1) => {
    const start: Dot = [across(neck, i ? 0.03 : -0.02)[0], neck[1] + 0.055];
    const joint = elbow(start, hands[i], 0.165, 0.165, arms[i]);
    pen.limb(i ? wear.top : deep(look, wear.top, 0.18), [start, joint, between(joint, hands[i], 0.75)], [0.042, 0.034, 0.03]);
    pen.ball(wear.skin, hands[i][0], hands[i][1], 0.033);
  };
  arm(0);
  leg(0);
  leg(1);
  const [a, b, c, d] = [across(neck, -0.07), across(neck, 0.075), across(hip, 0.09), across(hip, -0.085)];
  if (wear.skirt) {
    pen.form(wear.low, (path) => {
      path.moveTo(...across(hip, -0.07));
      path.lineTo(...across(hip, 0.07));
      path.quadraticCurveTo(hip[0] + 0.12, hip[1] + 0.1, hip[0] + 0.17, hip[1] + 0.2);
      path.quadraticCurveTo(hip[0], hip[1] + 0.24, hip[0] - 0.16, hip[1] + 0.2);
      path.quadraticCurveTo(hip[0] - 0.11, hip[1] + 0.1, ...across(hip, -0.07));
    });
  }
  pen.form(wear.top, (path) => {
    path.moveTo(a[0], a[1] + 0.03);
    path.quadraticCurveTo(neck[0], neck[1] - 0.02, b[0], b[1] + 0.03);
    path.quadraticCurveTo(b[0] + 0.02, mix(b[1], c[1], 0.5), ...c);
    path.quadraticCurveTo(hip[0], hip[1] + 0.035, ...d);
    path.quadraticCurveTo(a[0] - 0.012, mix(a[1], d[1], 0.5), a[0], a[1] + 0.03);
  });
  pen.limb(wear.skin, [[neck[0], neck[1] + 0.02], [neck[0] + Math.sin(lean) * 0.05, neck[1] - 0.05]], [0.032, 0.03], 0);
  pen.at(neck[0] + Math.sin(lean + nod) * 0.115, neck[1] - Math.cos(lean + nod) * 0.115, 0.108, (head) => drawHead(head, wear, face), lean * 0.6 + nod, false, 0.13);
  arm(1);
}

/** A head of radius one, looking to the right */
function drawHead(pen: Pen, { skin, hair, hat, style }: Outfit, face?: (head: Pen) => void) {
  const { look } = pen;
  const feature = distinct(skin, [look.ink, look.pale], 55);
  if (style === 1 || style === 5) pen.blob(hair, [[-0.2, -1.1], [-1.05, -0.7], [-1.35, 0.2], [-1.2, 1.1], [-0.6, 1.25], [0, 0.8]]);
  if (style === 2) pen.ball(hair, -0.75, -0.95, 0.5);
  if (style === 6) pen.limb(hair, [[-0.8, -0.4], [-1.5, -0.1], [-1.5, 0.7]], [0.32, 0.34, 0.12]);
  pen.ball(skin, 0, 0, 0.98, 1);
  pen.form(hair, (c) => {
    c.moveTo(0.86, -0.5);
    c.quadraticCurveTo(0.2, -0.42, -0.12, -0.3);
    c.quadraticCurveTo(-0.2, 0.05, -0.42, 0.25);
    c.quadraticCurveTo(-0.6, 0.6, -0.78, 0.62);
    c.quadraticCurveTo(-1.2, 0.1, -0.98, -0.5);
    c.quadraticCurveTo(-0.6, -1.2, 0.08, -1.13);
    c.quadraticCurveTo(0.7, -1.05, 0.86, -0.5);
  });
  pen.disc(lerpColor(skin, hair, 0.12), -0.3, 0.2, 0.17, 0.22);
  if (face) face(pen);
  else {
    pen.disc(feature, 0.28, -0.02, 0.09, 0.12);
    pen.disc(feature, 0.72, -0.02, 0.08, 0.12);
    pen.stroke(feature, 0.1, (c) => {
      c.moveTo(0.3, 0.48);
      c.quadraticCurveTo(0.55, 0.66, 0.74, 0.42);
    });
  }
  if (style === 0 || style === 4) {
    pen.form(hat, (c) => {
      c.moveTo(-1.08, -0.42);
      c.quadraticCurveTo(-1.02, -1.42, 0.02, -1.42);
      c.quadraticCurveTo(0.95, -1.38, 1.02, -0.52);
      c.closePath();
    });
    if (style === 0) pen.form(deep(look, hat, 0.2), (c) => {
      c.moveTo(0.3, -0.58);
      c.quadraticCurveTo(1.1, -0.72, 1.62, -0.36);
      c.quadraticCurveTo(1.0, -0.4, 0.3, -0.4);
      c.closePath();
    });
    else pen.ball(light(look, hat, 0.4), -0.05, -1.5, 0.24);
  }
  if (style === 3) {
    pen.box(hat, -0.72, -1.55, 1.44, 0.95, [0.35, 0.35, 0, 0]);
    pen.box(hat, -1.35, -0.72, 2.7, 0.2, 0.1);
  }
  if (style === 7) pen.stroke(hat, 0.22, (c) => c.arc(0, 0, 1.02, Math.PI * 1.02, Math.PI * 1.86));
}

// ── The pictures: dots in the order of the line, on a sheet 100 wide and 80 high ─────────

interface Riddle {
  name: string;
  dots: readonly Dot[];
  hue: number;
  level: number;
  /** Printed on the page from the beginning */
  printed: (pen: Pen, ink: string) => void;
  /** Added with crayons at the end, inside the outline */
  crayon?: (pen: Pen, tones: Tones) => void;
  /** Crayon around the picture */
  scene?: 'sea' | 'grass' | 'sky';
  /** The number of dots after which the line goes wrong, and the way it takes instead */
  wrong?: { after: number; way: readonly Dot[] };
}

interface Tones {
  main: string;
  dark: string;
  light: string;
  other: string;
}

const eye = (pen: Pen, ink: string, x: number, y: number, r = 2) => {
  pen.disc(ink, x, y, r, r * 1.15);
};
const strokes = (pen: Pen, ink: string, width: number, ...lines: readonly (readonly Dot[])[]) => {
  for (const line of lines) pen.curve(ink, width, line);
};
const mounds = (pen: Pen, ink: string, y: number) => {
  for (let i = 0; i < 6; i++) strokes(pen, ink, 0.9, [[4 + i * 17, y], [8 + i * 17, y - 2], [12 + i * 17, y]]);
};

const RIDDLES: readonly Riddle[] = [
  {
    name: 'whale',
    dots: [[8, 46], [12, 34], [22, 26], [36, 22], [50, 25], [62, 32], [72, 38], [80, 33], [83, 23], [78, 13], [88, 17], [95, 10], [97, 22], [92, 33], [88, 45], [80, 56], [66, 64], [50, 68], [34, 67], [20, 62], [11, 55]],
    hue: 212,
    level: 0.4,
    printed: (pen, ink) => {
      eye(pen, ink, 23, 43, 2.2);
      strokes(pen, ink, 1.4, [[9, 50], [18, 53], [27, 50]], [[34, 19], [33, 10], [26, 5], [21, 9]], [[36, 19], [38, 10], [45, 5], [50, 9]]);
    },
    crayon: (pen, t) => pen.blob(t.light, [[8, 52], [24, 57], [44, 56], [60, 62], [50, 70], [30, 70], [14, 62]], 0),
    scene: 'sea',
  },
  {
    name: 'dragon',
    dots: [[4, 64], [11, 57], [19, 59], [27, 53], [33, 44], [35, 35], [21, 8], [34, 13], [44, 6], [48, 18], [59, 16], [55, 33], [62, 31], [66, 20], [67, 5], [74, 12], [84, 13], [96, 21], [95, 28], [84, 29], [78, 32], [75, 42], [74, 52], [76, 62], [81, 74], [69, 74], [65, 63], [55, 65], [48, 65], [51, 75], [37, 75], [36, 65], [24, 68], [12, 70]],
    hue: 130,
    level: 0.4,
    printed: (pen, ink) => {
      eye(pen, ink, 80, 19);
      eye(pen, ink, 92, 22, 0.9);
      strokes(pen, ink, 1.3, [[36, 33], [30, 22], [22, 10]], [[42, 33], [42, 20], [44, 8]], [[49, 32], [54, 24], [58, 17]]);
    },
    crayon: (pen, t) => {
      pen.blob(t.other, [[37, 34], [20, 6], [44, 4], [60, 14], [55, 34]], 0);
      pen.blob(t.light, [[76, 34], [70, 46], [68, 58], [52, 62], [70, 66], [78, 58]], 0);
      for (const [x, y] of [[40, 46], [50, 44], [46, 54], [58, 52], [60, 42]]) pen.disc(t.dark, x, y, 2);
    },
    scene: 'grass',
  },
  {
    name: 'horse',
    dots: [[24, 8], [16, 15], [6, 27], [8, 34], [16, 32], [23, 31], [24, 42], [28, 52], [27, 74], [34, 74], [37, 57], [54, 58], [61, 60], [60, 74], [67, 74], [71, 58], [75, 44], [86, 52], [93, 64], [92, 44], [84, 33], [71, 30], [55, 33], [40, 29], [33, 17]],
    hue: 26,
    level: 0.42,
    printed: (pen, ink) => {
      eye(pen, ink, 18, 21, 1.8);
      eye(pen, ink, 9, 29, 0.9);
    },
    scene: 'grass',
    wrong: { after: 7, way: [[27, 60], [36, 72], [50, 75], [62, 72], [71, 60], [83, 58], [92, 48], [90, 36], [80, 31], [72, 36], [66, 29], [56, 25], [54, 17], [48, 14], [43, 18], [43, 25], [36, 27], [33, 17], [24, 8]] },
  },
  {
    name: 'cat',
    dots: [[31, 5], [40, 15], [52, 15], [61, 5], [63, 26], [57, 36], [66, 47], [70, 62], [80, 65], [89, 57], [86, 46], [92, 40], [97, 50], [96, 64], [86, 74], [68, 76], [46, 76], [26, 76], [24, 62], [28, 46], [36, 36], [29, 26]],
    hue: 30,
    level: 0.56,
    printed: (pen, ink) => {
      for (const x of [39, 53]) eye(pen, ink, x, 23, 2);
      pen.facet(ink, [44, 28], [48, 28], [46, 31]);
      strokes(pen, ink, 1.1, [[42, 33], [46, 31], [50, 33]], [[34, 28], [22, 26]], [[34, 31], [22, 33]], [[58, 28], [70, 26]], [[58, 31], [70, 33]], [[40, 74], [40, 62]], [[52, 74], [52, 62]]);
    },
    crayon: (pen, t) => {
      for (const [a, b, c] of [[[42, 14], [50, 14], [46, 21]], [[24, 50], [36, 53], [25, 57]], [[24, 61], [35, 63], [25, 67]], [[68, 50], [57, 53], [69, 57]], [[70, 62], [59, 63], [70, 67]]] as const) pen.facet(t.dark, a, b, c);
      pen.blob(t.light, [[40, 42], [52, 42], [54, 56], [46, 60], [38, 56]], 0);
    },
  },
  {
    name: 'rocket',
    dots: [[50, 3], [60, 13], [66, 27], [66, 49], [81, 62], [81, 76], [66, 67], [59, 72], [41, 72], [34, 67], [19, 76], [19, 62], [34, 49], [34, 27], [40, 13]],
    hue: 8,
    level: 0.42,
    printed: (pen, ink) => {
      pen.stroke(ink, 1.6, (c) => c.arc(50, 32, 7.5, 0, TAU));
      for (const [x, y] of [[12, 14], [84, 20], [90, 44], [10, 42], [76, 8]]) {
        pen.line(ink, 1.1, [x - 3, y], [x + 3, y]);
        pen.line(ink, 1.1, [x, y - 3], [x, y + 3]);
      }
    },
    crayon: (pen, t) => {
      pen.flat(t.light, 34, 20, 32, 38);
      pen.disc(t.other, 50, 32, 7);
      pen.flat(t.dark, 30, 52, 40, 5);
    },
    scene: 'sky',
  },
  {
    name: 'fish',
    dots: [[5, 41], [16, 27], [32, 19], [40, 7], [56, 9], [61, 20], [73, 30], [81, 36], [95, 19], [92, 40], [96, 61], [81, 46], [71, 54], [57, 62], [50, 74], [39, 64], [23, 58], [11, 50]],
    hue: 20,
    level: 0.54,
    printed: (pen, ink) => {
      eye(pen, ink, 20, 36, 2.4);
      strokes(pen, ink, 1.3, [[32, 24], [37, 40], [32, 57]], [[9, 45], [15, 47], [19, 45]]);
    },
    crayon: (pen, t) => {
      for (const x of [43, 57, 71]) pen.limb(t.light, [[x, 8], [x + 5, 40], [x, 70]], [3.2, 3.6, 3.2], 0);
      pen.facet(t.dark, [78, 40], [97, 16], [97, 64]);
    },
    scene: 'sea',
  },
  {
    name: 'elephant',
    dots: [[15, 72], [7, 63], [9, 45], [14, 27], [26, 14], [40, 12], [51, 16], [66, 13], [82, 19], [90, 33], [97, 50], [91, 47], [91, 75], [77, 75], [76, 57], [61, 59], [53, 57], [53, 75], [39, 75], [38, 53], [31, 46], [23, 48], [18, 57], [22, 65]],
    hue: 220,
    level: 0.58,
    printed: (pen, ink) => {
      eye(pen, ink, 21, 30, 1.9);
      strokes(pen, ink, 1.5, [[33, 18], [46, 20], [52, 32], [46, 44], [36, 40], [33, 28]], [[18, 42], [12, 49]], [[10, 52], [16, 53]], [[9, 58], [14, 58]]);
    },
    crayon: (pen, t) => {
      pen.blob(t.other, [[36, 22], [45, 23], [49, 32], [44, 40], [37, 37]], 0);
      for (const x of [41, 48, 80, 87]) pen.disc(t.light, x, 75, 2.6, 2.4);
    },
    scene: 'grass',
  },
  {
    name: 'rooster',
    dots: [[20, 4], [27, 11], [34, 4], [38, 14], [40, 26], [50, 38], [62, 38], [71, 25], [69, 9], [84, 11], [94, 25], [89, 36], [96, 46], [82, 54], [71, 64], [56, 69], [40, 67], [28, 57], [24, 43], [24, 33], [15, 33], [17, 25], [6, 20], [17, 14]],
    hue: 10,
    level: 0.44,
    printed: (pen, ink) => {
      eye(pen, ink, 24, 18, 1.9);
      strokes(pen, ink, 1.4, [[42, 46], [54, 48], [66, 44], [60, 56], [48, 58], [42, 46]], [[46, 69], [45, 77], [38, 78]], [[45, 77], [51, 78]], [[58, 69], [59, 77], [52, 78]], [[59, 77], [65, 78]]);
    },
    crayon: (pen, t) => {
      pen.blob(t.other, [[66, 36], [70, 8], [98, 20], [98, 48], [80, 56]], 0);
      pen.blob(t.light, [[43, 46], [54, 48], [65, 45], [60, 55], [49, 57]], 0);
      pen.facet(t.light, [18, 14], [4, 20], [18, 25]);
    },
    scene: 'grass',
  },
  {
    name: 'boat',
    dots: [[9, 58], [46, 58], [46, 50], [13, 50], [28, 28], [46, 5], [51, 3], [62, 18], [76, 36], [86, 50], [51, 50], [51, 58], [92, 58], [79, 73], [50, 74], [22, 73]],
    hue: 6,
    level: 0.42,
    printed: (pen, ink) => {
      for (const x of [34, 50, 66]) pen.stroke(ink, 1.4, (c) => c.arc(x, 65, 2.6, 0, TAU));
      strokes(pen, ink, 1.3, [[10, 16], [15, 12], [19, 16], [23, 12], [28, 16]]);
    },
    crayon: (pen, t) => {
      pen.flat(t.light, 0, 0, 49, 52);
      pen.flat(t.other, 50, 0, 50, 52);
    },
    scene: 'sea',
  },
  {
    name: 'dinosaur',
    dots: [[3, 48], [16, 43], [28, 35], [42, 29], [56, 31], [66, 27], [71, 15], [76, 5], [86, 3], [96, 9], [94, 16], [84, 18], [82, 29], [79, 42], [75, 53], [76, 75], [65, 75], [62, 59], [46, 59], [45, 75], [34, 75], [32, 56], [19, 54]],
    hue: 100,
    level: 0.52,
    printed: (pen, ink) => {
      eye(pen, ink, 85, 9, 1.7);
      eye(pen, ink, 93, 11, 0.8);
      strokes(pen, ink, 1.2, [[82, 14], [88, 15], [92, 14]]);
    },
    crayon: (pen, t) => {
      for (const [x, y, r] of [[30, 43, 3], [42, 37, 4], [54, 40, 3.4], [66, 38, 3.6], [44, 48, 2.6], [58, 50, 3], [76, 22, 2.4], [18, 48, 2.2]]) pen.disc(t.dark, x, y, r);
    },
    scene: 'grass',
  },
  {
    name: 'butterfly',
    dots: [[50, 23], [60, 8], [79, 3], [94, 14], [91, 33], [76, 42], [89, 54], [83, 71], [66, 73], [54, 57], [50, 70], [46, 57], [34, 73], [17, 71], [11, 54], [24, 42], [9, 33], [6, 14], [21, 3], [40, 8]],
    hue: 290,
    level: 0.46,
    printed: (pen, ink) => {
      pen.limb(ink, [[50, 26], [50, 64]], [2, 1.3], 0);
      strokes(pen, ink, 1.2, [[50, 22], [46, 10], [40, 6]], [[50, 22], [54, 10], [60, 6]]);
      for (const side of [-1, 1]) pen.stroke(ink, 1.4, (c) => c.arc(50 + side * 28, 22, 5, 0, TAU));
    },
    crayon: (pen, t) => {
      for (const side of [-1, 1]) {
        pen.disc(t.other, 50 + side * 28, 22, 10, 9);
        pen.disc(t.light, 50 + side * 28, 22, 5);
        pen.disc(t.light, 50 + side * 25, 58, 7);
        pen.disc(t.dark, 50 + side * 25, 58, 3);
      }
    },
  },
  {
    name: 'rabbit',
    dots: [[34, 30], [28, 13], [33, 2], [41, 11], [45, 26], [51, 26], [54, 11], [62, 2], [68, 13], [62, 30], [67, 40], [62, 50], [73, 58], [79, 70], [72, 77], [50, 77], [26, 77], [20, 70], [26, 58], [36, 50], [30, 40]],
    hue: 34,
    level: 0.7,
    printed: (pen, ink) => {
      for (const x of [42, 55]) eye(pen, ink, x, 37, 1.9);
      pen.facet(ink, [46.5, 41], [50.5, 41], [48.5, 44]);
      strokes(pen, ink, 1.1, [[44, 46], [48.5, 44], [53, 46]], [[40, 77], [38, 70], [44, 66]], [[58, 77], [60, 70], [54, 66]]);
    },
    crayon: (pen, t) => {
      for (const [x, lean] of [[35, 3], [61, -3]]) pen.limb(t.other, [[x, 8], [x + lean, 24]], [2.6, 3], 0);
      pen.disc(t.light, 49, 63, 11, 10);
      pen.disc(t.other, 36, 43, 3);
      pen.disc(t.other, 61, 43, 3);
    },
    scene: 'grass',
  },
  {
    name: 'castle',
    dots: [[7, 76], [7, 25], [17, 5], [28, 25], [28, 42], [36, 42], [36, 35], [46, 35], [46, 42], [54, 42], [54, 35], [64, 35], [64, 42], [72, 42], [72, 25], [83, 5], [93, 25], [93, 76], [61, 76], [61, 62], [50, 53], [39, 62], [39, 76]],
    hue: 44,
    level: 0.68,
    printed: (pen, ink) => {
      for (const x of [17.5, 82.5]) {
        pen.box(ink, x - 2.4, 34, 4.8, 9, [2.4, 2.4, 0, 0], 0);
        pen.line(ink, 1.3, [x - 9, 25], [x + 9, 25]);
      }
      for (const [x, y] of [[34, 50], [62, 48], [13, 56], [22, 64], [78, 58], [88, 50], [30, 66], [68, 68]]) pen.line(ink, 1.1, [x - 3, y], [x + 3, y]);
    },
    crayon: (pen, t) => {
      pen.facet(t.other, [4, 26], [17, 2], [31, 26]);
      pen.facet(t.other, [69, 26], [83, 2], [96, 26]);
    },
    scene: 'grass',
  },
  {
    name: 'swan',
    dots: [[6, 31], [15, 21], [26, 18], [33, 27], [31, 40], [27, 51], [37, 46], [51, 38], [67, 34], [82, 28], [95, 18], [94, 37], [85, 54], [70, 66], [50, 71], [30, 69], [15, 59], [15, 46], [22, 36], [18, 32]],
    hue: 200,
    level: 0.84,
    printed: (pen, ink) => {
      eye(pen, ink, 21, 25, 1.7);
      strokes(pen, ink, 1.4, [[42, 50], [56, 46], [72, 44]], [[46, 57], [60, 54], [76, 50]], [[14, 24], [16, 29], [14, 33]]);
    },
    crayon: (pen, t) => pen.facet(t.other, [4, 31], [16, 19], [17, 34]),
    scene: 'sea',
  },
];

// ── A page of the book ─────────

interface Page {
  riddle: Riddle;
  /** 0 to 1: how much of the line is there */
  drawn: number;
  coloured: boolean;
  wrong: boolean;
}

interface Inks {
  paper: string;
  ink: string;
  line: string;
  tones: Tones;
  sea: string;
  grass: string;
  air: string;
}

const trace = (points: readonly Dot[], closed = false) => (c: Ctx) => {
  points.forEach(([x, y]) => c.lineTo(x, y));
  if (closed) c.closePath();
};

/** Zigzag of a crayon across a shape */
const scribble = (pen: Pen, color: string, inside: (c: Ctx) => void, [x0, y0, x1, y1]: readonly [number, number, number, number], width: number, slant: number) => pen.clip(inside, () => pen.stroke(color, width, (c) => {
  const step = width * 1.7;
  let side = 0;
  for (let t = x0 - (y1 - y0) * slant; t < x1 + step; t += step) {
    c.lineTo(t + (side ? (y1 - y0) * slant : 0), side ? y0 : y1);
    c.lineTo(t + step * 0.5 + (side ? 0 : (y1 - y0) * slant), side ? y1 : y0);
    side = 1 - side;
  }
}));

/** Draws the picture into a field of 100 by 80. Returns where the line has got to and where it goes next. */
function drawRiddle(pen: Pen, page: Page, inks: Inks): { end: Dot; next: Dot } {
  const { riddle, drawn, coloured, wrong } = page;
  const { dots } = riddle;
  const { paper, ink, line, tones } = inks;
  if (coloured) {
    const all = [0, 0, 100, 80] as const;
    if (riddle.scene === 'sea') scribble(pen, inks.sea, (c) => c.rect(-3, 48, 106, 34), [-3, 48, 103, 82], 4.4, 0.25);
    if (riddle.scene === 'grass') scribble(pen, inks.grass, (c) => c.rect(-3, 68, 106, 13), [-3, 68, 103, 81], 3.6, 0.5);
    if (riddle.scene === 'sky') scribble(pen, inks.air, (c) => c.rect(-3, -2, 106, 84), [-3, -2, 103, 82], 4.8, 0.4);
    pen.form(lerpColor(paper, tones.main, 0.6), trace(dots, true), 0);
    pen.clip(trace(dots, true), () => riddle.crayon?.(pen, tones));
    scribble(pen, withAlpha(tones.main, 0.62), trace(dots, true), all, 2.6, 0.6);
  }
  if (riddle.scene === 'sea') for (const y of [70, 77]) strokes(pen, coloured ? deep(pen.look, inks.sea, 0.4) : lerpColor(paper, ink, 0.45), 1.1, Array.from({ length: 13 }, (_, i): Dot => [i * 8.4, y + (i % 2 ? 1.4 : -1.4)]));
  if (riddle.scene === 'grass') mounds(pen, coloured ? deep(pen.look, inks.grass, 0.4) : lerpColor(paper, ink, 0.45), 78);

  const count = drawn >= 1 ? dots.length + 1 : Math.round(drawn * dots.length);
  let way: readonly Dot[] = [...dots, dots[0]].slice(0, count);
  if (wrong && riddle.wrong) way = [...dots.slice(0, riddle.wrong.after), ...riddle.wrong.way];
  if (way.length > 1) {
    pen.stroke(line, 2.3, trace(way));
  }
  riddle.printed(pen, ink);
  // Small dots first, big dots last: that is the order
  dots.forEach(([x, y], i) => {
    const r = 0.85 + (i / (dots.length - 1)) * 1.75;
    pen.disc(paper, x, y, r + 0.7);
    pen.disc(ink, x, y, r);
  });
  if (wrong) {
    // Lid, steam and handle for the pot
    strokes(pen, line, 1.4, [[40, 27], [54, 28], [68, 32]], [[74, 40], [82, 38], [85, 46], [76, 52]], [[4, 20], [1, 14], [5, 9], [2, 4]]);
  }
  const last = Math.max(1, Math.min(dots.length, count));
  return { end: dots[last - 1], next: dots[last % dots.length] };
}

function drawPencil(pen: Pen, look: Look, color: string, long: number) {
  const wood = lerpColor(near(look, 36, 0.8), look.pale, 0.3);
  pen.poly(wood, [[0, 0], [0.09, -0.032], [0.09, 0.032]]);
  pen.facet(deep(look, color, 0.2), [0, 0], [0.036, -0.013], [0.036, 0.013]);
  pen.box(color, 0.09, -0.032, long, 0.064);
  pen.flat(light(look, color, 0.45), 0.09, -0.019, long, 0.016);
  pen.flat(deep(look, color, 0.35), 0.09, 0.014, long, 0.016);
  pen.box(lerpColor(look.ink, look.pale, 0.66), 0.09 + long, -0.034, 0.045, 0.068);
  pen.box(near(look, 350, 0.6), 0.135 + long, -0.032, 0.055, 0.064, [0, 0.02, 0.02, 0]);
}

const HAUL: Pose = { hip: [-0.02, -0.42], neck: [0.13, -0.7], hands: [[0.16, -0.52], [0.05, -0.62]], feet: [[-0.24, 0], [0.12, 0]], nod: 0.1 };

// ── Things on the table ─────────

const THINGS: readonly ((pen: Pen, look: Look, colors: readonly string[], ground: string) => void)[] = [
  (pen, look, colors) => { // A glass of juice from above, and the ring it left
    pen.arc(withAlpha(near(look, 30, 0.5), 0.7), 0.022, -0.2, 0.1, 0.11, 0.4, 5.6);
    pen.disc(withAlpha(look.ink, 0.25), 0.02, 0.025, 0.135);
    pen.ball(lerpColor(look.pale, near(look, 205, 0.7), 0.24), 0, 0, 0.13, 0.13, 0, 0.012);
    pen.disc(near(look, 30, 0.6), 0, 0, 0.104);
    pen.arc(light(look, near(look, 40, 0.7), 0.4), 0.016, 0, 0, 0.076, 3.2, 4.8);
    pen.line(look.ink, 0.042, [-0.02, 0.02], [0.17, -0.17]);
    pen.line(colors[0], 0.027, [-0.02, 0.02], [0.17, -0.17]);
    pen.line(look.pale, 0.01, [0.04, -0.04], [0.08, -0.08]);
  },
  (pen, look, colors) => { // Rubber and crumbs
    pen.at(0, 0, 1, (rubber) => {
      rubber.flat(withAlpha(look.ink, 0.25), -0.1, -0.05, 0.25, 0.13, 0.02);
      rubber.box(look.pale, -0.12, -0.065, 0.24, 0.12, 0.022, 0.012);
      rubber.box(colors[0], -0.12, -0.065, 0.15, 0.12, [0.022, 0, 0, 0.022], 0.012);
      rubber.flat(look.pale, -0.09, -0.018, 0.09, 0.026);
    }, 0.4);
    for (let i = 0; i < 9; i++) pen.limb(lerpColor(look.ink, look.pale, 0.5), [[0.12 + (i % 3) * 0.05 + (i % 2) * 0.02, 0.08 + Math.floor(i / 3) * 0.035], [0.14 + (i % 3) * 0.05, 0.095 + Math.floor(i / 3) * 0.03]], [0.008, 0.006], 0);
  },
  (pen, look, colors) => { // Sharpener with shavings
    pen.box(colors[1 % colors.length], -0.08, -0.06, 0.16, 0.12, 0.015, 0.012);
    pen.poly(lerpColor(look.ink, look.pale, 0.72), [[-0.055, -0.045], [0.06, -0.02], [0.06, 0.03], [-0.055, 0.045]], 0.01);
    pen.disc(look.ink, 0, 0, 0.013);
    for (const [x, y, turn] of [[0.15, 0.03, 0.3], [0.2, -0.07, 1.6], [0.14, 0.12, 2.4]]) pen.at(x, y, 1, (curl) => {
      curl.form(lerpColor(near(look, 36, 0.8), look.pale, 0.2), (c) => {
        c.arc(0, 0, 0.055, 0, 4);
        c.arc(0.004, 0.004, 0.024, 4, 0, true);
        c.closePath();
      }, 0.01);
      curl.arc(colors[0], 0.011, 0, 0, 0.053, 0.2, 3.8);
    }, turn);
  },
  (pen, look) => { // A biscuit, half eaten
    const dough = near(look, 34, 0.6);
    pen.disc(withAlpha(look.ink, 0.25), 0.02, 0.02, 0.12);
    pen.form(dough, (c) => {
      c.arc(0, 0, 0.12, 0.7, TAU - 0.5);
      c.arc(0.09, 0.0, 0.055, -1.4, 1.5, true);
      c.closePath();
    }, 0.012);
    for (const [x, y] of [[-0.05, -0.05], [-0.06, 0.04], [0.0, 0.07], [0.02, -0.06], [-0.01, 0.0]]) pen.disc(deep(look, dough, 0.6), x, y, 0.014);
    for (const [x, y] of [[0.13, 0.04], [0.16, -0.02], [0.14, 0.09], [0.19, 0.05]]) pen.disc(dough, x, y, 0.011);
  },
];

// scheme-mode: semantic — bg for the table, foregrounds for lines and crayons
export const dotToDotAdventures: PatternGenerator = {
  name: 'dot-to-dot-adventures',
  displayName: 'Dot to Dot Adventures',
  description:
    'Pages of a dot-to-dot puzzle book in every stage: only dots, half drawn, done and coloured in. A whale, a dragon, a cat, a rocket, and a horse whose line went wrong and became a teapot. Small helpers pull the line.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pageSize = getParam(options, paramDefs, 'pageSize');
    const solved = getParam(options, paramDefs, 'solved');
    const helpers = getParam(options, paramDefs, 'helpers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.52, 84);
    const [slideX, slideY, firstRiddle, firstHue, stepRoll] = rolls(forkRand(rand), 5);
    const stride = pick([1, 3, 5, 9, 11, 13], stepRoll);
    const pageAt = forkPlaces(rand);
    const crewAt = forkPlaces(rand);
    const thingAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.01);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.02, 1.05];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.5];
    const colors = look.single ? [look.brights[0], look.brights[1], look.brights[2]] : look.brights;
    const white = toned(look, look.single ? pale : lerpColor(pale, near(look, 48, 0.94), 0.1), night ? 0.95 : 0.99);
    const table = night ? toned(look, lerpColor(bg, near(look, 215, 0.3), 0.3), 0.12) : lerpColor(bg, look.single ? ink : near(look, 32, 0.5), look.single ? 0.3 : 0.42);
    pen.flat(table, -halfX, -halfY, halfX * 2, halfY * 2);
    for (let i = Math.floor(-halfY / 0.34) - 1; i * 0.34 < halfY; i++) {
      pen.flat(deep(look, table, night ? 0.5 : 0.18), -halfX, i * 0.34 + 0.1, halfX * 2, 0.012);
      for (let k = Math.floor(-halfX / 0.9) - 1; k * 0.9 < halfX; k++) pen.curve(deep(look, table, night ? 0.4 : 0.1), 0.007, [[k * 0.9 + i * 0.37, i * 0.34 + 0.2], [k * 0.9 + 0.3 + i * 0.37, i * 0.34 + 0.23], [k * 0.9 + 0.6 + i * 0.37, i * 0.34 + 0.19]]);
    }

    const later: (() => void)[] = [];
    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down); row++) {
      const cy = offY + (row + 0.5) * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      for (let col = Math.floor((-halfX - shift) / across) - 1; col <= Math.ceil((halfX - shift) / across); col++) {
        const x0 = shift + col * across;
        const [flip, ...lots] = rolls(pageAt(row, col), 16);
        const left = flip < 0.5;
        const sheets = [
          { x: x0 + (left ? 0.67 : 1.35), y: cy, size: 1 },
          { x: x0 + (left ? 1.65 : 0.36), y: cy - 0.255, size: 0.525 },
          { x: x0 + (left ? 1.67 : 0.34), y: cy + 0.27, size: 0.525 },
        ];
        sheets.forEach(({ x, y, size }, k) => {
          const [tilt, stage, amount, hue, slip] = lots.slice(k * 5, k * 5 + 5);
          const serial = (col + row * 2) * 3 + k;
          const riddle = RIDDLES[wrap(serial * stride + Math.floor(firstRiddle * RIDDLES.length), RIDDLES.length)];
          const [w, h] = [1.27 * size * pageSize, 0.98 * size * pageSize];
          if (Math.abs(x) - w * 0.62 > halfX || Math.abs(y) - h * 0.7 > halfY) return;
          const done = Math.max(0, Math.min(1, stage * 0.92 + (solved - 0.5) * 1.3 + 0.04));
          const wrong = riddle.wrong !== undefined && done > 0.3 && done < 0.86;
          const page: Page = { riddle, wrong, coloured: done >= 0.7 && !wrong, drawn: done < 0.17 ? 0 : done < 0.48 ? 0.3 + amount * 0.52 : 1 };
          const paper = tilt < 0.42 ? lerpColor(white, colors[wrap(serial + 1, colors.length)], look.single ? 0.16 : 0.26) : white;
          const line = distinct(paper, [toned(look, colors[wrap(serial + Math.floor(firstHue * 7) + Math.floor(hue * 2), colors.length)], 0.42), toned(look, colors[0], 0.34), ink], 110);
          // Palettes seldom hold an orange, so it is mixed from red and yellow
          const main = look.single ? toned(look, colors[0], riddle.level) : riddle.hue > 14 && riddle.hue < 40 ? lerpColor(near(look, 46, riddle.level + 0.1), near(look, 8, riddle.level - 0.06), 0.4) : near(look, riddle.hue, riddle.level);
          const inks: Inks = {
            paper,
            ink: toned(look, ink, night ? 0.06 : 0),
            line: page.coloured ? deep(look, main, 0.45) : line,
            tones: { main, dark: deep(look, main, 0.4), light: light(look, main, 0.72), other: distinct(main, [near(look, wrap(riddle.hue + 180, 360), 0.56), near(look, 46, 0.74), pale], 80) },
            sea: lerpColor(paper, near(look, 205, 0.6), 0.62),
            grass: lerpColor(paper, near(look, 120, 0.5), 0.66),
            air: lerpColor(paper, near(look, 220, 0.5), 0.5),
          };
          const [there, what, dress, wish] = rolls(crewAt(row, col, k), 4);
          pen.at(x + (slip - 0.5) * 0.05, y, 1, (sheet) => {
            sheet.flat(withAlpha(ink, night ? 0.45 : 0.24), -w / 2 + 0.022, -h / 2 + 0.028, w, h, 0.02);
            sheet.box(paper, -w / 2, -h / 2, w, h, 0.02, 0.008);
            // Torn out of the book: holes along the edge
            for (let i = 0; i < 9; i++) sheet.disc(deep(look, table, 0.2), -w / 2 + 0.034 * Math.sqrt(size), -h / 2 + ((i + 0.5) * h) / 9, 0.013 * Math.sqrt(size));
            sheet.stroke(lerpColor(paper, toned(look, colors[wrap(serial, colors.length)], 0.5), 0.8), 0.011 * Math.sqrt(size), (c) => c.roundRect(-w / 2 + 0.08 * size, -h / 2 + 0.045 * size, w - 0.125 * size, h - 0.09 * size, 0.05 * size));
            const field = (w * 0.8) / 100;
            const [fx, fy] = [-w * 0.4 + 0.022 * size, -h * 0.415];
            const spot = ([px, py]: Dot): Dot => [fx + px * field, fy + py * field];
            const place: { end: Dot; next: Dot } = { end: [0, 0], next: [0, 0] };
            sheet.at(fx, fy, field, (plane) => Object.assign(place, drawRiddle(plane, page, inks)), 0, false, 0.8);

            // Who draws the line?
            const [ex, ey] = spot(place.end);
            const [nx, ny] = spot(place.next);
            const open = page.drawn > 0 && page.drawn < 1 && !wrong;
            const tall = size > 0.8 ? 0.27 : 0.2;
            const wear = outfitOf(look, forkRand(() => dress), paper);
            if (open && there < helpers) {
              const back = nx < ex;
              const [px, py] = [mix(ex, nx, 0.66) + (back ? -1 : 1) * tall * 0.24, mix(ey, ny, 0.66) + tall * 0.5];
              const rope: Dot = [px + (back ? -1 : 1) * tall * 0.0, py - tall * 0.67];
              sheet.curve(inks.line, 2.3 * field, [[ex, ey], [mix(ex, rope[0], 0.5), mix(ey, rope[1], 0.5) + 0.02], rope]);
              sheet.disc(withAlpha(ink, 0.2), px, py, tall * 0.26, tall * 0.05);
              sheet.at(px, py, tall, (body) => {
                drawPerson(body, wear, HAUL);
                body.line(inks.line, (2.3 * field) / tall, [-0.02, -0.68], [0.05, -0.62], [0.16, -0.52]);
                body.ball(wear.skin, 0.05, -0.62, 0.036);
              }, 0, back, 0.02);
            } else if (open) sheet.at(ex, ey, size > 0.8 ? 1 : 0.7, (tool) => drawPencil(tool, look, inks.line, 0.3 + wish * 0.2), 0.5 + what * 0.5 + (ex > w * 0.1 ? 0.9 : 0));
            else if (there < helpers * 0.8) {
              // Somebody looks at it
              const side = what < 0.5 ? -1 : 1;
              const [px, py] = [side * w * 0.4, h * 0.45];
              sheet.disc(withAlpha(ink, 0.2), px, py, tall * 0.2, tall * 0.045);
              sheet.at(px, py, tall, (body) => {
                if (wrong) drawPerson(body, wear, { hip: [0, -0.45], neck: [-0.02, -0.77], hands: [[-0.2, -0.98], [0.24, -0.96]], feet: [[-0.1, 0], [0.1, 0]], arms: [-1, 1], nod: -0.2 });
                else if (page.coloured) {
                  drawPerson(body, wear, { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.08, -0.5], [0.2, -0.62]], feet: [[-0.1, 0], [0.1, 0]] });
                  body.box(inks.tones.main, 0.16, -0.98, 0.1, 0.86, 0.02, 0.02);
                  body.poly(inks.tones.main, [[0.17, -0.98], [0.21, -1.12], [0.25, -0.98]], 0.02);
                  body.flat(paper, 0.16, -0.72, 0.1, 0.42);
                  body.ball(wear.skin, 0.2, -0.6, 0.036);
                } else drawPerson(body, wear, { hip: [0, -0.45], neck: [0.01, -0.77], hands: [[-0.1, -0.48], [0.14, -0.86]], feet: [[-0.08, 0], [0.08, 0]], nod: -0.15 });
              }, 0, side > 0, 0.02);
            }
          }, (tilt - 0.5) * (k ? 0.16 : 0.09));
        });
        // Between the pages
        for (const [k, px, py] of [[0, x0 + (left ? 1.31 : 0.7), cy + 0.5], [1, x0 + (left ? 1.31 : 0.7), cy - 0.02]] as const) {
          const [there, what, turn, hue, where] = rolls(thingAt(row, col, k), 5);
          if (there > 0.2 + helpers * 0.5) continue;
          const start = Math.floor(hue * colors.length);
          const own = colors.map((_color, i) => toned(look, colors[(start + i) % colors.length], 0.46));
          const [tx, ty] = [px + (where - 0.5) * 0.16, py + (hue - 0.5) * 0.1];
          later.push(() => {
            if (what < 0.5) {
              for (const n of what < 0.2 ? [0, 1] : [0]) {
                const angle = turn * TAU + n * 0.5;
                pen.at(tx - Math.cos(angle) * 0.25 + n * 0.07 + 0.018, ty - Math.sin(angle) * 0.25 + 0.024, 1, (shade) => shade.flat(withAlpha(ink, 0.26), 0.04, -0.032, 0.58, 0.064, 0.02), angle);
                pen.at(tx - Math.cos(angle) * 0.25 + n * 0.07, ty - Math.sin(angle) * 0.25, 1, (tool) => drawPencil(tool, look, own[n % own.length], 0.4), angle);
              }
            } else pen.at(tx, ty, 1, (spot) => THINGS[Math.min(3, Math.floor((what - 0.5) * 8))](spot, look, own, table), (turn - 0.5) * 1.6);
          });
        }
      }
    }
    for (const draw of later) draw();
    ctx.restore();
  },
};
