import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cardSize', label: 'Card Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'daring', label: 'Daring (low and safe to high and crooked)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'builders', label: 'Builders', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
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

// ── Playing cards. A card is 0.64 wide and one unit high. ─────────

const CARD_W = 0.64;
/** Where the far edge of a card lies: we look from the right and from above */
const DEEP: Dot = [0.4, -0.23];

interface Deck {
  paper: string;
  ink: string;
  red: string;
  gold: string;
  backs: readonly (readonly [string, string])[];
  skin: string;
}

/** Signs of four invented suits, about one unit high */
const SUITS: readonly ((pen: Pen, color: string, paper: string) => void)[] = [
  (pen, color, paper) => { // Fish
    pen.form(color, (c) => {
      c.moveTo(0, -0.5);
      c.bezierCurveTo(0.42, -0.24, 0.36, 0.14, 0.08, 0.26);
      c.lineTo(0.28, 0.5);
      c.quadraticCurveTo(0, 0.4, -0.28, 0.5);
      c.lineTo(-0.08, 0.26);
      c.bezierCurveTo(-0.36, 0.14, -0.42, -0.24, 0, -0.5);
    }, 0);
    pen.disc(paper, 0.08, -0.24, 0.06);
  },
  (pen, color, paper) => { // Boot
    pen.form(color, (c) => {
      c.moveTo(-0.26, -0.5);
      c.lineTo(0.12, -0.5);
      c.lineTo(0.12, 0.06);
      c.quadraticCurveTo(0.46, 0.12, 0.46, 0.4);
      c.lineTo(-0.3, 0.4);
      c.closePath();
    }, 0);
    pen.flat(color, -0.3, 0.42, 0.2, 0.08);
    pen.flat(paper, -0.26, -0.38, 0.38, 0.07);
  },
  (pen, color, paper) => { // Cup
    pen.form(color, (c) => {
      c.moveTo(-0.36, -0.46);
      c.lineTo(0.36, -0.46);
      c.bezierCurveTo(0.36, -0.02, 0.2, 0.1, 0.07, 0.14);
      c.lineTo(0.07, 0.34);
      c.lineTo(0.26, 0.48);
      c.lineTo(-0.26, 0.48);
      c.lineTo(-0.07, 0.34);
      c.lineTo(-0.07, 0.14);
      c.bezierCurveTo(-0.2, 0.1, -0.36, -0.02, -0.36, -0.46);
    }, 0);
    pen.flat(paper, -0.25, -0.34, 0.5, 0.07);
  },
  (pen, color, paper) => { // Key
    pen.disc(color, 0, -0.26, 0.24);
    pen.disc(paper, 0, -0.26, 0.11);
    pen.flat(color, -0.06, -0.1, 0.12, 0.6);
    pen.flat(color, 0, 0.18, 0.24, 0.1);
    pen.flat(color, 0, 0.36, 0.2, 0.1);
  },
];

const PIPS: readonly (readonly Dot[])[] = [
  [[0.32, 0.5]],
  [[0.32, 0.26], [0.32, 0.74]],
  [[0.32, 0.22], [0.32, 0.5], [0.32, 0.78]],
  [[0.2, 0.27], [0.44, 0.27], [0.2, 0.73], [0.44, 0.73]],
  [[0.2, 0.25], [0.44, 0.25], [0.32, 0.5], [0.2, 0.75], [0.44, 0.75]],
  [[0.2, 0.22], [0.44, 0.22], [0.2, 0.5], [0.44, 0.5], [0.2, 0.78], [0.44, 0.78]],
];

/** King, queen and page of the invented suits, one unit tall. The upper half also fills a card. */
function drawCourt(pen: Pen, deck: Deck, who: number, suit: number, robes: readonly [string, string], arms: 'holds' | 'lifts' | 'waves', bust = false) {
  const { look } = pen;
  const [main, second] = robes;
  const rank = who % 3;
  if (!bust) for (const side of [-1, 1]) pen.ball(deck.ink, side * 0.09, -0.02, 0.07, 0.035);
  const robe = (c: Ctx) => {
    c.moveTo(-0.1, -0.68);
    c.quadraticCurveTo(-0.17, -0.5, -0.24, -0.06);
    c.quadraticCurveTo(0, 0, 0.24, -0.06);
    c.quadraticCurveTo(0.17, -0.5, 0.1, -0.68);
    c.closePath();
  };
  pen.form(main, robe);
  pen.clip(robe, () => {
    for (let row = 0; row < 6; row++) for (let i = -2; i <= 2; i++) {
      const [x, y] = [(i + (row % 2) * 0.5) * 0.12, -0.6 + row * 0.11];
      pen.facet(row % 2 ? deck.gold : second, [x, y - 0.045], [x + 0.045, y], [x, y + 0.045], [x - 0.045, y]);
    }
    pen.flat(second, -0.035, -0.7, 0.07, 0.7);
    pen.flat(deck.gold, -0.3, -0.115, 0.6, 0.045);
  });
  const sleeve = (side: number, hand: Dot) => {
    const start: Dot = [side * 0.1, -0.62];
    const joint = elbow(start, hand, 0.17, 0.17, arms === 'holds' ? -side : side);
    pen.limb(second, [start, joint, between(joint, hand, 0.7)], [0.045, 0.06, 0.055]);
    pen.ball(deck.paper, ...between(joint, hand, 0.8), 0.052, 0.045);
    pen.ball(deck.skin, hand[0], hand[1], 0.034);
  };
  if (arms !== 'holds') for (const side of [-1, 1]) sleeve(side, arms === 'lifts' ? [side * 0.19, -0.97] : side > 0 ? [0.27, -0.86] : [-0.22, -0.4]);
  else {
    pen.at(0.22, -0.55, 0.24, (sign) => SUITS[suit](sign, deck.gold, main));
    sleeve(-1, [-0.02, -0.4]);
    sleeve(1, [0.2, -0.43]);
  }
  pen.at(0, -0.8, 0.13, (head) => {
    const hair = rank === 0 ? light(look, deck.ink, 0.62) : rank === 1 ? deck.gold : deep(look, deck.red, 0.4);
    if (rank === 1) head.blob(hair, [[0, -1.1], [1.1, -0.6], [1.35, 0.5], [1.2, 1.5], [-1.2, 1.5], [-1.35, 0.5], [-1.1, -0.6]]);
    else for (const side of [-1, 1]) {
      head.ball(hair, side * 0.95, 0.1, 0.34, 0.5);
      head.ball(hair, side * 1.08, 0.7, 0.3, 0.28);
    }
    head.ball(deck.skin, 0, 0, 0.95, 1.05);
    if (rank === 0) head.blob(hair, [[-0.9, 0.2], [-0.4, 0.42], [0, 0.36], [0.4, 0.42], [0.9, 0.2], [0.74, 1.1], [0, 1.6], [-0.74, 1.1]]);
    for (const side of [-1, 1]) {
      head.disc(look.ink, side * 0.36, 0, 0.11, 0.14);
      head.line(look.ink, 0.1, [side * 0.18, -0.28], [side * 0.56, -0.3]);
      head.disc(lerpColor(deck.skin, deck.red, 0.35), side * 0.58, 0.32, 0.17, 0.13);
    }
    head.curve(look.ink, 0.1, [[-0.28, 0.54], [0, 0.68], [0.28, 0.54]]);
    if (rank === 2) {
      head.blob(second, [[-1.2, -0.5], [-0.8, -1.2], [0.4, -1.4], [1.3, -0.9], [1.1, -0.5]]);
      const plume: readonly Dot[] = [[0.5, -1], [1.15, -1.75], [2.05, -1.5]];
      head.limb(deck.paper, plume, [0.14, 0.27, 0.05], 0.1);
      head.curve(deck.red, 0.07, plume);
    } else {
      head.poly(deck.gold, [[-0.95, -0.55], [-1.1, -1.7], [-0.5, -1.15], [0, -1.9], [0.5, -1.15], [1.1, -1.7], [0.95, -0.55]]);
      for (const x of [-0.5, 0, 0.5]) head.disc(x ? main : deck.red, x, -0.84, 0.14);
    }
  }, 0, false, 0.12);
}

interface Print {
  /** Shows its back, a number of signs or a picture */
  side: 'back' | 'pips' | 'court' | 'gone';
  design: number;
  suit: number;
  count: number;
}

const printOf = (roll: number, more: number): Print => ({
  side: roll < 0.5 ? 'back' : roll < 0.8 ? 'pips' : 'court',
  design: Math.floor(more * 16),
  suit: Math.floor(((roll * 37) % 1) * 4),
  count: Math.floor(((more * 53) % 1) * 6),
});

/** Fills an upright card with its print. */
function drawPrint(pen: Pen, deck: Deck, print: Print) {
  const { look } = pen;
  const { side, design, suit, count } = print;
  const color = suit % 2 ? deck.red : deck.ink;
  const tiny = pen.pixel < 40;
  if (side === 'back') {
    const [tone, tone2] = deck.backs[design % deck.backs.length];
    const kind = Math.floor(design / 4) % 4;
    pen.flat(tone, 0.05, 0.05, CARD_W - 0.1, 0.9, 0.03);
    if (tiny && kind !== 2) {
      pen.flat(tone2, 0.2, 0.3, CARD_W - 0.4, 0.4, 0.08);
      return;
    }
    if (kind === 0) {
      pen.clip((c) => c.rect(0.07, 0.07, CARD_W - 0.14, 0.86), () => pen.stroke(deck.paper, 0.014, (c) => {
        for (let i = -6; i < 8; i++) {
          c.moveTo(i * 0.11, 0);
          c.lineTo(i * 0.11 + 0.6, 1);
          c.moveTo(i * 0.11 + 0.6, 0);
          c.lineTo(i * 0.11, 1);
        }
      }));
      pen.ball(tone2, CARD_W / 2, 0.5, 0.13, 0.17, 0, 0.02);
      pen.disc(deck.paper, CARD_W / 2, 0.5, 0.06, 0.08);
    } else if (kind === 1) {
      pen.form(tone2, (c) => {
        for (let row = 0; row < 8; row++) for (let i = 0; i < 4 - (row % 2); i++) {
          const [x, y] = [0.125 + (i + (row % 2) * 0.5) * 0.13, 0.12 + row * 0.108];
          c.moveTo(x, y - 0.054);
          c.lineTo(x + 0.05, y);
          c.lineTo(x, y + 0.054);
          c.lineTo(x - 0.05, y);
          c.closePath();
        }
      }, 0);
    } else if (kind === 2) for (const [inset, shade] of [[0.1, deck.paper], [0.13, tone2], [0.19, deck.paper], [0.215, tone]] as const) pen.flat(shade, inset, inset, CARD_W - inset * 2, 1 - inset * 2, 0.04);
    else pen.stroke(tone2, 0.024, (c) => {
      for (let row = 0; row < 7; row++) for (let i = 0; i < 4 - (row % 2); i++) {
        const [x, y] = [0.13 + (i + (row % 2) * 0.5) * 0.127, 0.1 + row * 0.125];
        c.moveTo(x - 0.056, y);
        c.arc(x, y, 0.056, Math.PI, 0, true);
      }
    });
    return;
  }
  if (side === 'pips') {
    const spots = PIPS[count];
    const size = count === 0 ? 0.42 : count < 3 ? 0.24 : 0.19;
    for (const [x, y] of spots) pen.at(x, y, size, (sign) => SUITS[suit](sign, color, deck.paper), y > 0.52 ? Math.PI : 0);
    if (!tiny) for (const turn of [0, 1]) pen.at(turn ? CARD_W - 0.07 : 0.07, turn ? 0.93 : 0.07, 0.085, (sign) => SUITS[suit](sign, color, deck.paper), turn * Math.PI);
    return;
  }
  const robes = deck.backs[design % deck.backs.length];
  pen.stroke(robes[0], 0.014, (c) => c.rect(0.07, 0.06, CARD_W - 0.14, 0.88));
  if (side === 'gone') {
    // Somebody has stepped out: only the outline is left
    pen.form(lerpColor(deck.paper, look.ink, 0.12), (c) => {
      c.moveTo(0.16, 0.9);
      c.quadraticCurveTo(0.22, 0.6, 0.26, 0.42);
      c.bezierCurveTo(0.18, 0.36, 0.2, 0.2, 0.22, 0.13);
      c.lineTo(0.32, 0.19);
      c.lineTo(0.42, 0.13);
      c.bezierCurveTo(0.44, 0.2, 0.46, 0.36, 0.38, 0.42);
      c.quadraticCurveTo(0.42, 0.6, 0.48, 0.9);
      c.closePath();
    }, 0.012, robes[0]);
    return;
  }
  for (const turn of [0, 1]) pen.at(turn ? CARD_W : 0, turn ? 1 : 0, 1, (half) => half.clip((c) => c.rect(0.07, 0.06, CARD_W - 0.14, 0.44), () => half.at(0.32, 1.02, 0.86, (figure) => drawCourt(figure, deck, design, suit, robes, 'holds', true), 0, false, 0.02)), turn * Math.PI);
}

/** A card anywhere in space: its upper left corner, the way across and the way down */
interface Sheet {
  at: Dot;
  across: Dot;
  down: Dot;
  /** Light falls from the right: 0 is bright, 1 is in the shade */
  shade: number;
  print: Print;
  level: number;
}

function drawSheet(pen: Pen, deck: Deck, { at, across, down, shade, print }: Sheet) {
  const { ctx, look, pixel } = pen;
  const corner = (u: number, v: number): Dot => [at[0] + across[0] * u + down[0] * v, at[1] + across[1] * u + down[1] * v];
  const r = 0.045;
  const outline = () => {
    ctx.beginPath();
    ctx.save();
    ctx.transform(across[0], across[1], down[0], down[1], at[0], at[1]);
    ctx.roundRect(0, 0, 1, 1, [r]);
    ctx.restore();
  };
  // The near edge is as thick as the cardboard
  const [a, b] = [corner(0, 0.03), corner(0, 0.97)];
  pen.line(deep(look, deck.paper, 0.75), 0.05, a, b);
  outline();
  ctx.lineWidth = Math.max(0.018, 1.1 / pixel);
  ctx.strokeStyle = deep(look, deck.paper, 0.78);
  ctx.stroke();
  ctx.fillStyle = deck.paper;
  ctx.fill();
  ctx.save();
  ctx.transform(across[0] / CARD_W, across[1] / CARD_W, down[0], down[1], at[0], at[1]);
  drawPrint(new Pen(ctx, look, pixel * 0.8, 0.014), deck, print);
  ctx.restore();
  if (shade > 0) {
    outline();
    ctx.fillStyle = withAlpha(look.ink, shade * 0.42);
    ctx.fill();
  }
  pen.line(light(look, deck.paper, 0.5), 0.028, a, b);
}

// ── Buildings: for every storey the places where two cards lean on each other ─────────

const FOOT = 0.33;
const RISE = Math.sqrt(1 - FOOT * FOOT);
const STOREY = RISE + 0.035;
const SLOT = 0.69;

const rowOf = (count: number, from: number) => Array.from({ length: count }, (_, i) => from + i);
const BUILDINGS: readonly { name: string; storeys: readonly (readonly number[])[]; flags?: boolean; falls?: boolean }[] = [
  { name: 'pyramid', storeys: [rowOf(4, 0), rowOf(3, 0.5), rowOf(2, 1), [1.5]] },
  { name: 'castle', storeys: [rowOf(4, 0), rowOf(4, 0), [0, 3], [0, 3]], flags: true },
  { name: 'bridge', storeys: [[0, 3], [0, 3], [1, 2], [1.5]] },
  { name: 'tower', storeys: [[1, 2], [1, 2], [1, 2], [1, 2], [1.5]], flags: true },
  { name: 'falling house', storeys: [rowOf(4, 0), rowOf(3, 0.5), rowOf(2, 1), [1.5]], falls: true },
  { name: 'gate', storeys: [[0, 2.6], [0, 2.6], [0, 1.3, 2.6], [0.65, 1.95], [1.3]] },
  { name: 'hourglass', storeys: [rowOf(3, 0.5), rowOf(2, 1), [1.5], rowOf(2, 1), rowOf(3, 0.5)] },
  { name: 'stairs', storeys: [rowOf(4, 0), rowOf(3, 0), rowOf(2, 0), [0]] },
];

interface House {
  sheets: Sheet[];
  height: number;
  /** Tips of the highest pairs */
  tips: Dot[];
  middle: number;
}

function build(rand: Rand, index: number, daring: number, lean: number): House {
  const plan = BUILDINGS[index];
  const storeys = plan.storeys.slice(0, Math.max(2, Math.round(mix(1.6, plan.storeys.length, Math.min(1, daring * 1.25)))));
  const middle = 1.5 * SLOT;
  // The higher, the more crooked
  const bend = ([x, y]: Dot): Dot => [x - middle + lean * (-y) ** 1.7, y];
  const sheets: Sheet[] = [];
  let tips: Dot[] = [];
  const free = plan.falls ? Math.max(1, storeys.length - 2) : 99;
  storeys.forEach((slots, level) => {
    const y = -level * STOREY;
    const loose = level >= free;
    const place = (from: Dot, to: Dot, shade: number) => {
      const print = printOf(rand(), rand());
      const [turn, dx, dy, spin] = rolls(rand, 4);
      const [a, b] = [bend(from), bend(to)];
      if (!loose) {
        sheets.push({ at: b, across: DEEP, down: [a[0] - b[0], a[1] - b[1]], shade, print, level });
        return;
      }
      // Tumbles through the air
      const angle = (turn - 0.5) * 3.4;
      const [cx, cy] = [(a[0] + b[0]) / 2 + (dx - 0.32) * (0.7 + (level - free) * 0.7), (a[1] + b[1]) / 2 + (dy - 0.5) * 0.7 - 0.1];
      const down: Dot = [Math.sin(angle), Math.cos(angle)];
      const across: Dot = [Math.cos(angle + spin * 0.7) * 0.5, -Math.sin(angle + spin * 0.7) * 0.5];
      sheets.push({ at: [cx - (down[0] + across[0]) / 2, cy - (down[1] + across[1]) / 2], across, down, shade: shade * 0.5, print, level });
    };
    if (level) {
      // Flat cards carry the next storey
      const below = storeys[level - 1];
      const [from, to] = [Math.min(slots[0], below[0]) - 0.5, Math.max(slots[slots.length - 1], below[below.length - 1]) + 0.5];
      const gaps = below.length > 1 && below.length < 4 && slots.every((slot) => below.includes(slot)) && slots.length > 1 && slots[1] - slots[0] > 1.4;
      const spans = gaps ? slots.map((slot) => [slot - 0.62, slot + 0.62]) : [[from + (slots[0] > below[0] ? 0.3 : 0), to - (slots[slots.length - 1] < below[below.length - 1] ? 0.3 : 0)]];
      for (const [left, right] of spans) {
        const count = Math.max(1, Math.round((right - left) / 1.3));
        for (let i = 0; i < count; i++) {
          const [x0, x1] = [mix(left, right, i / count) - (i ? 0.1 : 0), mix(left, right, (i + 1) / count)];
          const lift = (i % 2) * 0.012;
          place([x1 * SLOT, y + 0.018 - lift], [x0 * SLOT, y + 0.018 - lift], 0);
        }
      }
    }
    for (const slot of slots) {
      const x = slot * SLOT;
      place([x - FOOT, y], [x - 0.008, y - RISE], 0.75);
      place([x + FOOT, y], [x + 0.008, y - RISE], 0);
    }
    if (!loose) tips = slots.map((slot) => bend([slot * SLOT, y - RISE]));
  });
  return { sheets, height: storeys.length * STOREY, tips, middle };
}

// ── The people around the cards ─────────

/** Cheeks full of air: nobody may breathe now */
const holdsBreath = (skin: string) => (head: Pen) => {
  const { look } = head;
  head.ball(lerpColor(skin, look.single ? look.ink : near(look, 6, 0.5), 0.3), 0.5, 0.34, 0.46, 0.42, 0, 0.1);
  for (const x of [0.26, 0.76]) {
    head.disc(look.ink, x, -0.18, 0.09, 0.15);
    head.line(look.ink, 0.08, [x - 0.14, -0.48], [x + 0.12, -0.54]);
  }
  head.line(look.ink, 0.1, [0.86, 0.36], [0.98, 0.35]);
};

const freeCard = (pen: Pen, deck: Deck, print: Print, x: number, y: number, size: number, turn: number, squeeze = 0.8) => {
  const [c, s] = [Math.cos(turn) * size, Math.sin(turn) * size];
  drawSheet(pen, deck, { at: [x, y], across: [c * CARD_W * squeeze, s * CARD_W * squeeze], down: [-s, c], shade: 0, print, level: 0 });
};

const BUILDERS: readonly ((pen: Pen, wear: Outfit, deck: Deck, print: Print) => void)[] = [
  (pen, wear) => // Holds his breath, hands up so that nothing is touched
    drawPerson(pen, wear, { hip: [-0.03, -0.45], neck: [-0.04, -0.77], hands: [[0.2, -0.7], [0.17, -0.62]], feet: [[-0.1, 0], [0.08, 0]] }, holdsBreath(wear.skin)),
  (pen, wear, deck, print) => { // Carries the next card
    drawPerson(pen, wear, { hip: [0, -0.44], neck: [0.05, -0.76], hands: [[0.28, -1.03], [-0.06, -1.04]], feet: [[-0.2, 0], [0.18, 0]], arms: [1, -1] });
    pen.at(0.12, -1.06, 1, (top) => freeCard(top, deck, print, -0.68, -0.08, 1.24, -Math.PI / 2 + 0.05, 0.36));
  },
  (pen, wear) => { // Hush!
    drawPerson(pen, wear, { hip: [-0.04, -0.44], neck: [0.02, -0.75], hands: [[-0.18, -0.56], [0.17, -0.83]], feet: [[-0.16, 0], [0.06, 0]], arms: [-1, 1] });
    pen.line(wear.skin, 0.034, [0.17, -0.84], [0.175, -0.92]);
  },
  (pen, wear) => // Pushes against the wall
    drawPerson(pen, wear, { hip: [-0.12, -0.4], neck: [0.06, -0.69], hands: [[0.3, -0.72], [0.31, -0.6]], feet: [[-0.36, 0], [-0.06, 0]], nod: -0.2 }, holdsBreath(wear.skin)),
];

function drawCat(pen: Pen, fur: string, dark: string, blush: string) {
  // Asleep and much too close
  pen.ball(fur, 0, -0.26, 0.62, 0.27);
  for (const x of [-0.2, 0, 0.2]) pen.curve(dark, 0.045, [[x - 0.02, -0.51 + Math.abs(x) * 0.06], [x + 0.04, -0.42], [x + 0.02, -0.34]]);
  pen.limb(fur, [[0.52, -0.14], [0.44, -0.02], [0, 0.0], [-0.24, -0.03]], [0.08, 0.085, 0.075, 0.05]);
  for (const x of [0.36, 0.2, 0.04]) pen.line(dark, 0.045, [x, -0.05], [x - 0.02, 0.05]);
  pen.blob(fur, [[-0.74, -0.52], [-0.58, -0.44], [-0.42, -0.46], [-0.28, -0.56], [-0.22, -0.26], [-0.36, -0.08], [-0.62, -0.08], [-0.78, -0.24]]);
  for (const x of [-0.68, -0.32]) pen.facet(blush, [x - 0.03, -0.45], [x + 0.05, -0.4], [x - 0.01, -0.36]);
  for (const x of [-0.62, -0.38]) pen.curve(dark, 0.026, [[x - 0.06, -0.26], [x, -0.22], [x + 0.06, -0.26]]);
  pen.facet(blush, [-0.53, -0.2], [-0.47, -0.2], [-0.5, -0.16]);
  for (const side of [-1, 1]) for (const y of [-0.17, -0.13]) pen.line(dark, 0.012, [-0.5 + side * 0.12, y], [-0.5 + side * 0.32, y + 0.02]);
}

function drawWindow(pen: Pen, look: Look, frame: string, cloth: string, sky: string) {
  // The gust lifts the curtains
  pen.box(frame, -0.72, -2.1, 1.44, 2.1, 0.03);
  pen.flat(sky, -0.62, -2, 1.24, 1.9);
  for (const [x, y, r] of [[-0.3, -1.5, 0.16], [0.26, -1.2, 0.2], [-0.1, -0.8, 0.12]]) for (const [dx, k] of [[-1, 0.7], [0, 1], [1, 0.7]]) pen.disc(light(look, sky, 0.6), x + dx * r, y, r * k, r * k * 0.7);
  pen.flat(frame, -0.04, -2, 0.08, 1.9);
  pen.flat(frame, -0.62, -1.18, 1.24, 0.07);
  // One wing stands open
  pen.poly(frame, [[0.62, -2], [1.02, -2.14], [1.02, -0.02], [0.62, -0.1]]);
  pen.poly(light(look, sky, 0.35), [[0.69, -1.92], [0.95, -2.01], [0.95, -0.12], [0.69, -0.18]], 0.015);
  pen.box(frame, -0.84, -0.06, 1.68, 0.13, 0.03);
  for (const [x, sway] of [[-0.7, 0.62], [0.36, 0.9]]) {
    pen.form(cloth, (c) => {
      c.moveTo(x - 0.06, -2.2);
      c.lineTo(x + 0.34, -2.2);
      c.bezierCurveTo(x + 0.3, -1.6, x + sway, -1.3, x + sway + 0.24, -0.72);
      c.quadraticCurveTo(x + sway - 0.1, -0.8, x + sway - 0.22, -0.56);
      c.bezierCurveTo(x + 0.1, -0.9, x - 0.02, -1.4, x - 0.06, -2.2);
    });
    for (const k of [0.1, 0.22]) pen.curve(deep(look, cloth, 0.3), 0.022, [[x + k, -2.12], [x + k + 0.05, -1.6], [x + k + sway * 0.55, -1.1], [x + k * 0.6 + sway * 0.86, -0.78]]);
  }
  pen.line(look.ink, 0.07, [-0.95, -2.22], [1.05, -2.22]);
  for (const x of [-0.95, 1.05]) pen.ball(cloth, x, -2.22, 0.07);
}

const gust = (pen: Pen, color: string, x: number, y: number, long: number) => {
  for (const [dy, share] of [[0, 1], [0.17, 0.72], [0.36, 0.86]]) {
    const end = x + long * share;
    pen.curve(color, 0.035, [[x + dy * 0.6, y + dy], [x + long * 0.35, y + dy - 0.1], [end - 0.2, y + dy + 0.04], [end, y + dy - 0.06], [end - 0.04, y + dy - 0.22], [end - 0.17, y + dy - 0.18], [end - 0.13, y + dy - 0.1]]);
  }
};

// scheme-mode: semantic — bg for the wall, foregrounds for cards, cloth and people
export const cardHouseBuilders: PatternGenerator = {
  name: 'card-house-builders',
  displayName: 'Card House Builders',
  description:
    'Pyramids, bridges, castles and crooked towers of leaning playing cards with invented suits. Builders hold their breath, a cat sleeps too close, a gust blows from the window and court figures step out of their cards to help.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cardSize = getParam(options, paramDefs, 'cardSize');
    const daring = getParam(options, paramDefs, 'daring');
    const builders = getParam(options, paramDefs, 'builders');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.17 * cardSize, 27);
    const [slideX, slideY, firstHouse, firstHue, stepRoll] = rolls(forkRand(rand), 5);
    const stride = pick([1, 3, 5, 7], stepRoll);
    const houseAt = forkPlaces(rand);
    const crewAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [3.95, 4.55];
    const [offX, offY] = [(slideX - 0.5) * across, 1.75 + (slideY - 0.5) * 0.5];
    const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.3)] : look.brights;
    const card = colors.map((color) => toned(look, color, night ? 0.5 : 0.4));
    const paper = toned(look, look.single ? pale : lerpColor(pale, near(look, 45, 0.9), 0.12), night ? 0.94 : 0.98);
    const deck: Deck = {
      paper,
      ink: toned(look, near(look, 225, 0.2), look.single ? 0.04 : 0.14),
      red: near(look, 4, look.single ? 0.45 : 0.38),
      gold: near(look, 45, 0.72),
      backs: card.map((tone, i) => [tone, light(look, distinct(tone, [...card.slice(i + 1), ...card], 70), 0.35)] as const),
      skin: look.skins[0],
    };
    const reach = halfX + 0.2;
    const windy = night ? light(look, bg, 0.6) : lerpColor(bg, near(look, 210, 0.36), 0.62);

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const table = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const hue = colors[wrap(row + Math.floor(firstHue * 7), colors.length)];
      const other = colors[wrap(row + 1 + Math.floor(firstHue * 7), colors.length)];
      const wall = night ? toned(look, lerpColor(bg, hue, 0.3), 0.08) : lerpColor(bg, hue, look.single ? 0.1 : 0.13);
      const stripe = night ? toned(look, lerpColor(bg, hue, 0.4), 0.13) : lerpColor(bg, hue, look.single ? 0.2 : 0.24);
      const cloth = night ? toned(look, lerpColor(bg, other, 0.6), 0.26) : lerpColor(bg, other, look.single ? 0.4 : 0.55);
      const top = table + 0.72 - down;
      pen.flat(wall, -reach, top, reach * 2, down);
      for (let i = Math.floor((-reach - shift) / 0.49); i * 0.49 + shift < reach; i++) pen.flat(stripe, shift + i * 0.49, top, 0.2, down);

      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const cells = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        const [leanRoll, seedRoll, view, windRoll, catRoll] = rolls(houseAt(row, col), 5);
        const index = wrap((col + row * 3) * stride + Math.floor(firstHouse * BUILDINGS.length), BUILDINGS.length);
        const lean = (leanRoll - 0.42) * 0.11 * daring;
        return { x: shift + col * across, col, index, house: build(forkRand(() => seedRoll), index, daring, lean), view, windRoll, catRoll };
      });

      // Windows and pictures on the wall
      for (const { x, view, windRoll } of cells) {
        const at = x + across / 2 - 0.05;
        const frame = night ? toned(look, lerpColor(bg, pale, 0.4), 0.5) : paper;
        if (view < 0.5) {
          pen.at(at, table - 1.5, 0.94, (glass) => drawWindow(glass, look, frame, toned(look, other, night ? 0.5 : 0.52), night ? near(look, 225, 0.2) : near(look, 205, 0.76)), 0, false, 0.02);
          gust(pen, windy, at + 0.3, table - 2.1 + windRoll * 0.4, 1.9);
        } else {
          // A lamp hangs over the work
          pen.line(ink, 0.03, [at, top], [at, table - 2.62]);
          pen.facet(withAlpha(near(look, 48, 0.9), night ? 0.12 : 0.3), [at - 0.4, table - 2.25], [at + 0.4, table - 2.25], [at + 1.25, table - 0.5], [at - 1.25, table - 0.5]);
          pen.disc(near(look, 48, 0.92), at, table - 2.24, 0.2, 0.13);
          pen.form(toned(look, hue, night ? 0.46 : 0.4), (c) => {
            c.moveTo(at - 0.5, table - 2.2);
            c.quadraticCurveTo(at - 0.4, table - 2.66, at, table - 2.68);
            c.quadraticCurveTo(at + 0.4, table - 2.66, at + 0.5, table - 2.2);
            c.closePath();
          });
        }
      }

      // The table
      pen.flat(cloth, -reach, table - 0.5, reach * 2, 1.05);
      pen.flat(light(look, cloth, 0.3), -reach, table - 0.5, reach * 2, 0.03);
      for (let i = Math.floor((-reach - shift) / 0.8) - 1; i * 0.8 + shift < reach + 1; i++) pen.line(light(look, cloth, 0.2), 0.022, [shift + i * 0.8 + 0.42, table - 0.47], [shift + i * 0.8 - 0.42, table + 0.55]);
      pen.flat(deep(look, cloth, 0.35), -reach, table + 0.52, reach * 2, 0.2);
      pen.flat(light(look, cloth, 0.35), -reach, table + 0.5, reach * 2, 0.035);
      for (let i = Math.floor((-reach - shift) / 0.3) - 1; i * 0.3 + shift < reach; i++) pen.form(light(look, cloth, 0.12), (c) => {
        c.moveTo(shift + i * 0.3, table + 0.53);
        c.quadraticCurveTo(shift + i * 0.3 + 0.15, table + 0.78, shift + i * 0.3 + 0.3, table + 0.53);
        c.closePath();
      }, 0.012);

      const person = (col: number, k: number) => {
        const [there, what, where, dress] = rolls(crewAt(row, col, k), 4);
        return { there: there < builders, what, where, wear: outfitOf(look, forkRand(() => dress), k === 0 ? wall : cloth) };
      };
      for (const { x, col, house } of cells) {
        // Behind the house: a ladder with somebody who sets the next card
        const climber = person(col, 0);
        if (climber.there && climber.what < 0.7) {
          const high = Math.min(house.height, 2.9) * 0.8;
          const [foot, head]: [Dot, Dot] = [[x - 1.86, table - 0.1], [x - 1.86 + high * 0.24, table - 0.1 - high]];
          const wood = near(look, 34, night ? 0.6 : 0.46);
          for (const [tone, more] of [[deep(look, wood, 0.7), 0.03], [wood, 0]] as const) {
            for (let i = 1; i < high / 0.2; i++) {
              const [sx, sy] = between(foot, head, (i * 0.2) / high);
              pen.line(tone, 0.035 + more, [sx - 0.12, sy], [sx + 0.12, sy]);
            }
            for (const side of [-0.12, 0.12]) pen.line(tone, 0.045 + more, [foot[0] + side, foot[1]], [head[0] + side, head[1]]);
          }
          const [hx, hy] = between(foot, head, 0.62);
          pen.at(hx - 0.04, hy, 0.7, (body) => {
            drawPerson(body, climber.wear, { hip: [-0.02, -0.42], neck: [0.03, -0.74], hands: [[0.16, -0.62], [0.36, -0.94]], feet: [[0.08, -0.14], [0.02, 0]], nod: -0.15 }, holdsBreath(climber.wear.skin));
            freeCard(body, deck, printOf(0.2, climber.where), 0.38, -1.66, 0.95, 0.12, 0.7);
          }, 0, false, 0.02);
        }
      }
      for (const { x, col, index, house } of cells) {
        const { sheets, tips } = house;
        pen.facet(withAlpha(ink, 0.24), [x - 1.5, table + 0.02], [x + 1.45, table + 0.02], [x + 2.0, table - 0.26], [x - 0.9, table - 0.26]);

        const place = (list: readonly Sheet[]) => list.forEach((sheet) => drawSheet(pen, deck, { ...sheet, at: [x + sheet.at[0], table + sheet.at[1]] }));
        place(sheets);
        const plan = BUILDINGS[index];
        if (plan.flags) for (const [tx, ty] of tips) {
          const [fx, fy] = [x + tx + DEEP[0] * 0.5, table + ty + DEEP[1] * 0.5];
          pen.line(ink, 0.03, [fx, fy + 0.04], [fx, fy - 0.42]);
          pen.poly(toned(look, hue, night ? 0.56 : 0.44), [[fx, fy - 0.42], [fx + 0.34, fy - 0.33], [fx, fy - 0.22]]);
        }
        if (plan.falls) for (const [dx, dy, r] of [[-0.9, -2.5, 0.5], [0.8, -2.8, 0.6], [1.5, -2, 0.44]]) for (const k of [0, 0.14]) pen.arc(windy, 0.035, x + dx, table + dy, r + k, -0.5, 0.5);

        // A court figure has left its card and holds something up
        const court = person(col, 1);
        const robes = deck.backs[Math.floor(court.where * 97) % deck.backs.length];
        const who = Math.floor(court.what * 12);
        if (court.there) {
          const side = plan.name === 'bridge' ? 0 : plan.name === 'gate' ? -0.16 : 1.72;
          if (side < 1) pen.at(x + side, table - 0.06, 1.5, (figure) => drawCourt(figure, deck, who, who % 4, robes, 'lifts'), 0, false, 0.014);
          else {
            drawSheet(pen, deck, { at: [x + 1.38, table - 1.06], across: [0.62, 0.05], down: [-0.14, 1.02], shade: 0.1, print: { side: 'gone', design: Math.floor(court.where * 97), suit: 0, count: 0 }, level: 0 });
            pen.disc(withAlpha(ink, 0.26), x + 2.02, table + 0.1, 0.24, 0.05);
            pen.at(x + 2.02, table + 0.09, 0.98, (figure) => drawCourt(figure, deck, who, who % 4, robes, 'waves'), 0, court.where < 0.5, 0.016);
          }
        }
      }
      for (const { x, col, catRoll, windRoll } of cells) {
        // In front of the house
        const sleeper = catRoll < 0.42;
        const catX = x + (windRoll - 0.5) * 1.1;
        if (sleeper) {
          const fur = distinct(cloth, [pick([toned(look, near(look, 28, 0.5), 0.6), ink, pale], windRoll), ink, pale], 90);
          pen.disc(withAlpha(ink, 0.26), catX + 0.05, table + 0.34, 0.76, 0.09);
          pen.at(catX, table + 0.36, 1.12, (cat) => drawCat(cat, fur, distinct(fur, [ink, deep(look, fur, 0.6), pale], 70), near(look, 350, 0.66)), 0, windRoll < 0.5, 0.022);
        }
        for (const k of [2, 3, 4]) {
          const { there, what, where, wear } = person(col, k);
          if (!there) continue;
          const act = k === 2 && sleeper ? 2 : Math.floor(what * 4) === 2 ? 0 : Math.floor(what * 4);
          const px = act === 2 ? catX + (windRoll < 0.5 ? 1.12 : -1.12) : k === 2 ? x - 1.0 + where * 0.5 : k === 3 ? x + 0.55 + where * 0.6 : x - 1.95 + where * 0.25;
          if (k === 3 && sleeper && Math.abs(px - catX) < 1) continue;
          if (k === 2 && act !== 2 && sleeper) continue;
          const mirror = act === 2 ? windRoll < 0.5 : px > x;
          pen.disc(withAlpha(ink, 0.26), px, table + 0.3, 0.19, 0.04);
          pen.at(px, table + 0.3, 0.76, (body) => BUILDERS[act](body, wear, deck, printOf((where * 7) % 1, what)), 0, mirror, 0.02);
        }
      }
      // Two cards ride on the wind
      for (const { x, view, windRoll, catRoll } of cells) if (view < 0.5) for (const k of [0, 1]) freeCard(pen, deck, printOf((windRoll * (k + 3)) % 1, catRoll), x + across / 2 + 0.7 + k * 0.62, table - 2.9 + k * 0.42 + windRoll * 0.4, 0.62, -0.5 + k * 1.1 + windRoll, 0.7);
    }
    ctx.restore();
  },
};
