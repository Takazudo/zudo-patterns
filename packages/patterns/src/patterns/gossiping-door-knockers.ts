import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'doorSize', label: 'Door Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ornament', label: 'Ornament', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'gossip', label: 'Gossip (quiet to loud)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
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

// ── Knockers of cast metal. The head has a radius of one, the ring hangs below. ─────────

interface Metal {
  /** Light from the upper left */
  cast: CanvasGradient;
  base: string;
  shine: string;
  low: string;
  dark: string;
}

function metalOf(ctx: Ctx, look: Look, color: string): Metal {
  const [shine, low] = [light(look, color, 0.62), deep(look, color, 0.48)];
  const cast = ctx.createLinearGradient(-0.8, -1, 0.7, 1.1);
  cast.addColorStop(0, light(look, color, 0.46));
  cast.addColorStop(0.32, color);
  cast.addColorStop(0.62, color);
  cast.addColorStop(1, deep(look, color, 0.42));
  return { cast, base: color, shine, low, dark: deep(look, color, 0.8) };
}

/** What a knocker is doing */
type Mood = 'whisper' | 'yawn' | 'sing' | 'refuse' | 'laugh' | 'listen';
const MOODS: readonly Mood[] = ['whisper', 'yawn', 'sing', 'refuse', 'laugh', 'listen'];

function eyes(pen: Pen, m: Metal, dx: number, y: number, r: number, mood: Mood) {
  for (const side of [-1, 1]) {
    const x = side * dx;
    if (mood === 'yawn' || mood === 'laugh' || mood === 'sing') {
      const up = mood === 'yawn' ? -1 : 1;
      pen.disc(m.low, x, y, r * 1.15, r * 0.9);
      pen.disc(m.base, x, y - r * 0.08, r * 1.05, r * 0.8);
      pen.stroke(m.dark, r * 0.34, (c) => {
        c.moveTo(x - r, y + up * r * 0.25);
        c.quadraticCurveTo(x, y - up * r * 0.85, x + r, y + up * r * 0.25);
      });
    } else {
      const glance = mood === 'whisper' ? 0.42 : mood === 'refuse' ? -0.4 : 0.08;
      pen.disc(m.low, x, y, r * 1.22, r * 1.08);
      pen.disc(m.shine, x, y, r, r * 0.86);
      pen.disc(m.dark, x + glance * r, y + r * 0.06, r * 0.46, r * 0.54);
      if (mood === 'refuse') pen.form(m.base, (c) => {
        c.moveTo(x - r * 1.2, y - r);
        c.lineTo(x + r * 1.2, y - r);
        c.lineTo(x + r * 1.2, y + (side < 0 ? 0.05 : -0.45) * r);
        c.lineTo(x - r * 1.2, y + (side < 0 ? -0.45 : 0.05) * r);
      }, 0);
    }
  }
}

function brows(pen: Pen, m: Metal, dx: number, y: number, w: number, mood: Mood) {
  for (const side of [-1, 1]) {
    const [inner, outer] = mood === 'refuse' ? [0.16, -0.08] : mood === 'yawn' ? [-0.12, 0.05] : mood === 'whisper' ? [side > 0 ? -0.12 : 0.04, side > 0 ? -0.04 : 0.04] : [-0.04, 0.04];
    pen.limb(m.low, [[side * (dx - w), y + inner + 0.03], [side * dx, y - 0.05 + 0.03], [side * (dx + w), y + outer + 0.03]], [0.06, 0.09, 0.03], 0);
    pen.limb(m.shine, [[side * (dx - w), y + inner], [side * dx, y - 0.06], [side * (dx + w), y + outer]], [0.045, 0.07, 0.02], 0);
  }
}

function mouth(pen: Pen, m: Metal, y: number, w: number, mood: Mood) {
  if (mood === 'yawn' || mood === 'sing' || mood === 'laugh') {
    const [rx, ry] = mood === 'yawn' ? [w * 0.72, w * 0.86] : mood === 'sing' ? [w * 0.5, w * 0.6] : [w * 0.95, w * 0.55];
    const trace = (c: Ctx) => {
      if (mood === 'laugh') {
        c.moveTo(-rx, y - ry * 0.4);
        c.quadraticCurveTo(0, y - ry * 0.1, rx, y - ry * 0.4);
        c.bezierCurveTo(rx * 0.9, y + ry * 1.3, -rx * 0.9, y + ry * 1.3, -rx, y - ry * 0.4);
      } else c.ellipse(0, y, rx, ry, 0, 0, TAU);
    };
    pen.form(m.dark, trace, 0.09, m.shine);
    pen.clip(trace, () => pen.disc(m.low, 0, y + ry * 0.95, rx * 0.72, ry * 0.55));
  } else {
    const [bend, shift] = mood === 'refuse' ? [-0.2, 0] : mood === 'whisper' ? [0.02, w * 0.34] : [0.16, 0];
    const half = mood === 'whisper' ? w * 0.42 : w;
    pen.stroke(m.shine, 0.13, (c) => {
      c.moveTo(shift - half * 0.8, y + 0.1);
      c.quadraticCurveTo(shift, y + 0.1 + bend * 2 * w, shift + half * 0.8, y + 0.1);
    });
    pen.stroke(m.dark, 0.09, (c) => {
      c.moveTo(shift - half, y);
      c.quadraticCurveTo(shift, y + bend * 2 * w, shift + half, y);
    });
  }
}

/** The ring hangs straight down from `y`. */
function hangRing(pen: Pen, m: Metal, y: number, r = 0.56, knob = true) {
  pen.disc(m.low, 0, y + r * 2 + 0.08, 0.2, 0.13);
  pen.arc(m.dark, 0.27, 0, y + r, r, 0, TAU);
  pen.arc(m.base, 0.18, 0, y + r, r, 0, TAU);
  pen.arc(m.low, 0.06, 0.02, y + r + 0.03, r, -0.4, Math.PI * 0.9);
  pen.arc(m.shine, 0.055, -0.02, y + r - 0.03, r, Math.PI * 0.72, Math.PI * 1.7);
  if (knob) {
    pen.ball(m.base, 0, y + r * 2, 0.2, 0.16);
    pen.disc(m.shine, -0.05, y + r * 2 - 0.04, 0.09, 0.05);
  }
}

const lobes = (count: number, near: number, far: number, turn = 0): Dot[] => Array.from({ length: count * 2 }, (_, i) => {
  const [r, a] = [i % 2 ? far : near, ((i + turn) / (count * 2)) * TAU];
  return [Math.cos(a) * r, Math.sin(a) * r] as const;
});

type Knocker = (pen: Pen, m: Metal, mood: Mood) => void;

const KNOCKERS: readonly Knocker[] = [
  (pen, m, mood) => { // Lion
    pen.form(m.cast, (c) => traceSmooth(c, lobes(13, 1.1, 1.42)));
    for (let i = 0; i < 26; i++) {
      const a = (i / 26) * TAU + 0.12;
      pen.curve(i % 2 ? m.low : m.shine, 0.05, [[Math.cos(a) * 0.86, Math.sin(a) * 0.86], [Math.cos(a + 0.1) * 1.05, Math.sin(a + 0.1) * 1.05], [Math.cos(a) * 1.24, Math.sin(a) * 1.24]]);
    }
    for (const side of [-1, 1]) {
      pen.ball(m.base, side * 0.68, -0.72, 0.24, 0.22);
      pen.disc(m.low, side * 0.68, -0.7, 0.13, 0.12);
    }
    pen.blob(m.cast, [[0, -0.86], [0.56, -0.7], [0.8, -0.2], [0.66, 0.4], [0.3, 0.84], [-0.3, 0.84], [-0.66, 0.4], [-0.8, -0.2], [-0.56, -0.7]]);
    eyes(pen, m, 0.36, -0.22, 0.17, mood);
    brows(pen, m, 0.36, -0.48, 0.24, mood);
    mouth(pen, m, 0.6, 0.4, mood);
    hangRing(pen, m, 0.5);
    for (const side of [-1, 1]) {
      pen.ball(m.base, side * 0.21, 0.36, 0.27, 0.2, side * 0.2, 0.05);
      for (const [x, y] of [[0.2, 0.32], [0.32, 0.38], [0.2, 0.43]]) pen.disc(m.dark, side * x, y, 0.024);
    }
    pen.limb(m.shine, [[0, -0.42], [0, 0]], [0.08, 0.13], 0);
    pen.poly(m.dark, [[-0.19, 0.04], [0.19, 0.04], [0.06, 0.22], [-0.06, 0.22]], 0.03);
    pen.disc(m.shine, -0.06, 0.07, 0.07, 0.025);
  },
  (pen, m, mood) => { // A hand with a ball, or one that says no
    pen.at(0, -0.06, 1.18, (hand) => {
      hand.box(m.low, -0.46, -1.2, 0.92, 0.2, 0.06);
      for (let i = 0; i < 6; i++) hand.ball(m.base, -0.45 + i * 0.18, -0.98, 0.13, 0.15);
      if (mood === 'refuse') {
        // The flat palm: no, thank you
        hand.limb(m.base, [[0, -0.9], [0, -0.45]], [0.3, 0.34]);
        for (const [x, lean, long] of [[-0.33, -0.12, 0.8], [-0.12, -0.04, 0.98], [0.1, 0.04, 0.94], [0.31, 0.12, 0.74]]) hand.limb(m.base, [[x, -0.02], [x + lean * 0.5, long * 0.5], [x + lean, long]], [0.115, 0.115, 0.095]);
        hand.limb(m.base, [[0.32, -0.3], [0.6, 0], [0.74, 0.32]], [0.15, 0.12, 0.1]);
        hand.blob(m.cast, [[-0.34, -0.62], [0.34, -0.62], [0.46, -0.2], [0.42, 0.14], [0, 0.2], [-0.43, 0.14], [-0.44, -0.2]], 0.05);
        hand.curve(m.low, 0.045, [[-0.3, -0.12], [0, -0.02], [0.3, -0.2]]);
        hand.curve(m.low, 0.045, [[-0.08, -0.5], [0.12, -0.3], [0.1, 0.06]]);
      } else {
        const ball = mood === 'yawn' ? 0.42 : 0.5;
        hand.ball(m.cast, 0, 0.72, ball);
        hand.disc(m.shine, -0.16, 0.56, 0.13, 0.08, -0.7);
        hand.blob(m.cast, [[-0.36, -0.86], [0.36, -0.86], [0.5, -0.4], [0.48, 0.02], [0, 0.12], [-0.5, 0.02], [-0.5, -0.4]]);
        hand.limb(m.base, [[0.44, -0.44], [0.66, -0.1], [0.56, 0.36]], [0.15, 0.13, 0.1]);
        for (const [x, long] of [[-0.36, 0.72], [-0.12, 0.92], [0.12, 0.9], [0.34, 0.68]]) {
          hand.limb(m.base, [[x, -0.1], [x * 1.06, 0.3], [x * 0.92, long]], [0.13, 0.125, 0.095]);
          hand.disc(m.shine, x * 0.95 - 0.02, long - 0.02, 0.05, 0.065);
          hand.curve(m.low, 0.035, [[x - 0.08, 0.26], [x, 0.29], [x + 0.08, 0.26]]);
        }
        hand.limb(m.shine, [[-0.24, 0.08], [0, 0.08]], [0.06, 0.06], 0.03);
        hand.ball(m.shine, -0.12, 0.05, 0.09, 0.09, 0, 0.03);
      }
    });
  },
  (pen, m, mood) => { // Dolphin
    pen.form(m.low, (c) => traceSmooth(c, lobes(10, 1.04, 1.24)));
    pen.arc(m.base, 0.07, 0, 0, 0.92, 0, TAU);
    pen.at(0, 0.12, 1.12, (fish) => {
      fish.form(m.cast, (c) => {
        c.moveTo(0.1, -0.98);
        c.bezierCurveTo(-0.6, -0.94, -0.98, -0.3, -0.72, 0.34);
        c.bezierCurveTo(-0.62, 0.62, -0.4, 0.8, -0.18, 0.86);
        c.quadraticCurveTo(0.2, 1.04, 0.56, 0.9);
        c.quadraticCurveTo(0.3, 0.76, 0.24, 0.6);
        c.bezierCurveTo(0.2, 0.2, -0.24, 0, -0.18, -0.36);
        c.quadraticCurveTo(-0.12, -0.66, 0.16, -0.78);
        c.closePath();
      });
      fish.blob(m.base, [[0.08, -0.84], [0.36, -1.2], [0.74, -1.12], [0.52, -0.9], [0.66, -0.62], [0.3, -0.66]]);
      fish.blob(m.base, [[-0.74, -0.32], [-1.14, -0.5], [-1.06, -0.08], [-0.78, 0.06]]);
      fish.blob(m.base, [[-0.14, 0.24], [0.16, 0.1], [0.42, 0.22], [0.2, 0.36], [-0.04, 0.46]]);
      fish.curve(m.shine, 0.09, [[-0.06, -0.86], [-0.5, -0.56], [-0.66, -0.06], [-0.52, 0.36]]);
      fish.curve(m.low, 0.05, [[-0.1, -0.5], [-0.26, -0.14], [-0.06, 0.2]]);
      const awake = mood !== 'yawn' && mood !== 'laugh';
      if (awake) fish.ball(m.shine, -0.18, 0.56, 0.1, 0.1, 0, 0.04);
      if (awake) fish.disc(m.dark, -0.16, 0.57, 0.05);
      else fish.curve(m.dark, 0.05, [[-0.28, 0.56], [-0.18, 0.62], [-0.08, 0.56]]);
      if (mood === 'sing' || mood === 'yawn') fish.blob(m.dark, [[0.02, 0.82], [0.3, 0.86], [0.56, 0.9], [0.36, 1.06], [0.1, 1.02]], 0.05);
      else fish.curve(m.dark, 0.045, [[0.5, 0.88], [0.2, 0.84], [0.02, 0.74]]);
    });
  },
  (pen, m, mood) => { // A mask from the theatre, with ribbons
    for (const side of [-1, 1]) {
      pen.blob(m.base, [[side * 0.7, -0.7], [side * 1.2, -0.94], [side * 1.36, -0.5], [side * 1.08, -0.2], [side * 1.3, 0.3], [side * 1.02, 0.5], [side * 0.8, -0.1]]);
      pen.curve(m.low, 0.05, [[side * 0.86, -0.56], [side * 1.12, -0.6], [side * 0.98, -0.16], [side * 1.1, 0.26]]);
    }
    pen.form(m.cast, (c) => {
      c.moveTo(-0.8, -0.72);
      c.bezierCurveTo(-0.4, -1, 0.4, -1, 0.8, -0.72);
      c.bezierCurveTo(1, 0.1, 0.72, 0.92, 0, 1.02);
      c.bezierCurveTo(-0.72, 0.92, -1, 0.1, -0.8, -0.72);
    });
    for (let i = 0; i < 9; i++) {
      const x = -0.72 + i * 0.18;
      pen.ball(m.base, x, -0.84 - 0.12 * (1 - (x / 0.72) ** 2), 0.12, 0.15, x * 0.5, 0.04);
      pen.disc(m.shine, x - 0.03, -0.88 - 0.12 * (1 - (x / 0.72) ** 2), 0.04, 0.05);
    }
    for (const side of [-1, 1]) pen.disc(withAlpha(m.shine, 0.7), side * 0.52, 0.22, 0.17, 0.12);
    eyes(pen, m, 0.36, -0.22, 0.19, mood);
    brows(pen, m, 0.36, -0.52, 0.27, mood);
    pen.limb(m.shine, [[0.02, -0.34], [0.05, -0.02], [0.02, 0.12]], [0.05, 0.08, 0.13], 0.03);
    mouth(pen, m, 0.52, 0.5, mood === 'listen' ? 'laugh' : mood);
    hangRing(pen, m, 0.66, 0.5);
    pen.ball(m.base, 0, 0.72, 0.16, 0.13);
  },
  (pen, m, mood) => { // A grumpy sun
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * TAU;
      pen.at(0, 0, 1, (ray) => {
        if (i % 2) ray.blob(m.base, [[0.78, -0.13], [1.06, -0.06], [1.24, -0.13], [1.46, 0], [1.24, 0.05], [1.06, 0.12], [0.78, 0.13]]);
        else ray.poly(m.cast, [[0.78, -0.2], [1.5, 0], [0.78, 0.2]]);
      }, a);
    }
    pen.ball(m.cast, 0, 0, 0.92);
    pen.arc(m.low, 0.05, 0, 0, 0.8, 0.3, 2.5);
    for (const side of [-1, 1]) pen.disc(m.shine, side * 0.5, 0.2, 0.18, 0.13);
    const temper = mood === 'listen' ? 'refuse' : mood;
    eyes(pen, m, 0.34, -0.18, 0.17, temper);
    brows(pen, m, 0.34, -0.42, 0.26, mood === 'laugh' ? mood : 'refuse');
    pen.blob(m.base, [[-0.08, -0.22], [0.08, -0.22], [0.2, 0.16], [0.1, 0.26], [-0.1, 0.26], [-0.2, 0.16]], 0.05);
    mouth(pen, m, 0.52, 0.36, temper);
    hangRing(pen, m, 0.74, 0.5);
    pen.ball(m.base, 0, 0.8, 0.17, 0.13);
  },
  (pen, m, mood) => { // Owl
    for (const side of [-1, 1]) pen.blob(m.base, [[side * 0.62, -0.5], [side * 1.12, -0.1], [side * 1.16, 0.6], [side * 0.8, 1.16], [side * 0.5, 0.7]]);
    for (const side of [-1, 1]) for (let i = 0; i < 4; i++) pen.curve(m.low, 0.05, [[side * 0.7, 0.1 + i * 0.22], [side * 0.9, 0.2 + i * 0.2], [side * 1.06, 0.12 + i * 0.2]]);
    pen.form(m.cast, (c) => {
      c.moveTo(-0.92, -1.14);
      c.quadraticCurveTo(-0.5, -0.86, 0, -0.9);
      c.quadraticCurveTo(0.5, -0.86, 0.92, -1.14);
      c.bezierCurveTo(1, -0.4, 0.96, 0.4, 0.6, 1);
      c.quadraticCurveTo(0, 1.24, -0.6, 1);
      c.bezierCurveTo(-0.96, 0.4, -1, -0.4, -0.92, -1.14);
    });
    for (let row = 0; row < 3; row++) for (let i = -2; i <= 2; i++) if (Math.abs(i) + row < 4) pen.arc(m.low, 0.05, (i + (row % 2) * 0.5) * 0.26, 0.5 + row * 0.18, 0.12, 0.2, Math.PI - 0.2);
    for (const side of [-1, 1]) {
      pen.ball(m.base, side * 0.4, -0.3, 0.42);
      for (let i = 0; i < 12; i++) pen.line(m.low, 0.035, [side * 0.4 + Math.cos((i / 12) * TAU) * 0.29, -0.3 + Math.sin((i / 12) * TAU) * 0.29], [side * 0.4 + Math.cos((i / 12) * TAU) * 0.38, -0.3 + Math.sin((i / 12) * TAU) * 0.38]);
    }
    eyes(pen, m, 0.4, -0.3, 0.24, mood);
    brows(pen, m, 0.42, -0.76, 0.34, mood);
    if (mood === 'yawn' || mood === 'sing' || mood === 'laugh') pen.blob(m.dark, [[-0.15, 0.02], [0.15, 0.02], [0.1, 0.36], [-0.1, 0.36]], 0.05);
    hangRing(pen, m, 0.16, 0.6);
    pen.poly(m.shine, [[-0.17, -0.12], [0.17, -0.12], [0, 0.3]], 0.06);
  },
  (pen, m, mood) => { // Ram
    for (const side of [-1, 1]) {
      const horn = Array.from({ length: 22 }, (_, i): Dot => {
        const [a, r] = [-2.1 + i * 0.36, 0.62 - i * 0.021];
        return [side * (0.86 + Math.cos(a) * r), -0.24 + Math.sin(a) * r];
      });
      pen.limb(m.base, horn, horn.map((_, i) => 0.24 - i * 0.0085), 0.08);
      for (let i = 1; i < 20; i += 1.5) {
        const [x, y] = horn[Math.floor(i)];
        const a = -2.1 + Math.floor(i) * 0.36;
        const w = 0.18 - i * 0.006;
        pen.line(i % 2 ? m.low : m.shine, 0.045, [x - side * Math.cos(a) * w, y - Math.sin(a) * w], [x + side * Math.cos(a) * w, y + Math.sin(a) * w]);
      }
    }
    pen.blob(m.cast, [[0, -0.86], [0.44, -0.72], [0.56, -0.2], [0.36, 0.4], [0.32, 0.78], [0, 0.96], [-0.32, 0.78], [-0.36, 0.4], [-0.56, -0.2], [-0.44, -0.72]]);
    for (const [x, y] of [[-0.24, -0.76], [0, -0.84], [0.24, -0.76], [-0.12, -0.62], [0.12, -0.62]]) {
      pen.ball(m.base, x, y, 0.15, 0.13, 0, 0.05);
      pen.disc(m.shine, x - 0.04, y - 0.04, 0.05);
    }
    eyes(pen, m, 0.3, -0.2, 0.14, mood);
    brows(pen, m, 0.32, -0.4, 0.18, mood);
    pen.limb(m.shine, [[0, -0.3], [0, 0.44]], [0.07, 0.12], 0);
    mouth(pen, m, 0.8, 0.24, mood);
    hangRing(pen, m, 0.56, 0.58);
    pen.blob(m.base, [[-0.24, 0.42], [0, 0.36], [0.24, 0.42], [0.2, 0.62], [0, 0.68], [-0.2, 0.62]], 0.05);
    for (const side of [-1, 1]) pen.disc(m.dark, side * 0.12, 0.53, 0.05, 0.035, side * 0.5);
  },
  (pen, m, mood) => { // A face of leaves
    for (const [count, r, size, tone] of [[13, 1.0, 0.44, m.low], [11, 0.82, 0.42, m.base]] as const) for (let i = 0; i < count; i++) {
      const a = (i / count) * TAU + (count === 13 ? 0 : 0.2);
      pen.at(Math.cos(a) * r, Math.sin(a) * r, size, (leaf) => {
        leaf.blob(tone, [[-0.9, 0], [-0.4, -0.42], [0, -0.3], [0.3, -0.5], [0.56, -0.2], [1, 0], [0.56, 0.2], [0.3, 0.5], [0, 0.3], [-0.4, 0.42]], 0.1);
        leaf.line(tone === m.base ? m.low : m.dark, 0.08, [-0.7, 0], [0.8, 0]);
      }, a);
    }
    pen.blob(m.cast, [[0, -0.7], [0.5, -0.56], [0.66, -0.1], [0.5, 0.46], [0, 0.76], [-0.5, 0.46], [-0.66, -0.1], [-0.5, -0.56]]);
    eyes(pen, m, 0.3, -0.16, 0.15, mood);
    for (const side of [-1, 1]) pen.blob(m.base, [[side * 0.04, -0.3], [side * 0.3, -0.52], [side * 0.72, -0.56], [side * 0.56, -0.36], [side * 0.3, -0.3]], 0.05);
    mouth(pen, m, 0.44, 0.3, mood);
    for (const side of [-1, 1]) pen.blob(m.base, [[0, 0.24], [side * 0.26, 0.2], [side * 0.66, 0.42], [side * 0.36, 0.42], [side * 0.14, 0.36]], 0.05);
    pen.limb(m.shine, [[0, -0.22], [0, 0.16]], [0.05, 0.12], 0.03);
    hangRing(pen, m, 0.72, 0.5);
    pen.ball(m.base, 0, 0.76, 0.15, 0.12);
  },
  (pen, m, mood) => { // An elephant that holds the ring with its trunk
    for (const side of [-1, 1]) {
      pen.blob(m.cast, [[side * 0.4, -0.7], [side * 0.9, -1.02], [side * 1.42, -0.7], [side * 1.4, -0.06], [side * 1, 0.4], [side * 0.62, 0.22]]);
      pen.curve(m.low, 0.06, [[side * 0.7, -0.58], [side * 1.08, -0.66], [side * 1.16, -0.16], [side * 0.86, 0.12]]);
    }
    hangRing(pen, m, 0.58, 0.54);
    pen.blob(m.cast, [[0, -0.98], [0.5, -0.84], [0.66, -0.36], [0.5, 0.06], [0.26, 0.26], [-0.26, 0.26], [-0.5, 0.06], [-0.66, -0.36], [-0.5, -0.84]]);
    for (const side of [-1, 1]) pen.limb(m.shine, [[side * 0.32, 0.12], [side * 0.5, 0.42], [side * 0.4, 0.7]], [0.1, 0.08, 0.02]);
    eyes(pen, m, 0.34, -0.3, 0.13, mood);
    brows(pen, m, 0.34, -0.5, 0.18, mood);
    pen.limb(m.base, [[0, -0.2], [0, 0.3], [0.02, 0.66], [0.2, 0.84], [0.36, 0.72], [0.3, 0.56]], [0.24, 0.19, 0.14, 0.12, 0.1, 0.07]);
    for (let i = 0; i < 5; i++) pen.curve(m.low, 0.04, [[-0.17 + i * 0.01, 0.06 + i * 0.12], [0, 0.11 + i * 0.12], [0.17 - i * 0.01, 0.06 + i * 0.12]]);
    pen.poly(m.shine, [[-0.2, -0.76], [0, -0.98], [0.2, -0.76], [0, -0.52]], 0.05);
    pen.disc(m.low, 0, -0.76, 0.07);
    if (mood === 'sing' || mood === 'yawn' || mood === 'laugh') pen.ball(m.dark, 0.3, 0.3, 0.1, 0.13, 0.3, 0.05);
  },
  (pen, m, mood) => { // Frog
    pen.form(m.low, (c) => c.ellipse(0, 0.1, 1.2, 1.0, 0, 0, TAU));
    pen.arc(m.base, 0.06, 0, 0.1, 0.94, 0.2, 2.9);
    for (let i = 0; i < 12; i++) pen.disc(m.shine, Math.cos((i / 12) * TAU) * 1.06, 0.1 + Math.sin((i / 12) * TAU) * 0.87, 0.05);
    for (const side of [-1, 1]) pen.ball(m.base, side * 0.5, -0.62, 0.34);
    pen.blob(m.cast, [[0, -0.62], [0.6, -0.56], [0.94, -0.1], [0.9, 0.26], [0.5, 0.62], [0, 0.7], [-0.5, 0.62], [-0.9, 0.26], [-0.94, -0.1], [-0.6, -0.56]]);
    eyes(pen, m, 0.5, -0.64, 0.22, mood);
    for (const side of [-1, 1]) pen.disc(m.dark, side * 0.1, -0.16, 0.04, 0.03);
    for (const [x, y, r] of [[-0.6, -0.12, 0.08], [0.62, -0.1, 0.07], [-0.74, 0.08, 0.05], [0.5, 0.02, 0.05]]) pen.disc(m.low, x, y, r);
    if (mood === 'yawn' || mood === 'sing') mouth(pen, m, 0.26, mood === 'yawn' ? 0.5 : 0.44, mood);
    else pen.curve(m.dark, 0.09, mood === 'refuse' ? [[-0.72, 0.36], [0, 0.12], [0.72, 0.36]] : [[-0.76, 0.08], [-0.4, 0.3], [0, 0.36], [0.4, 0.3], [0.76, 0.08]]);
    hangRing(pen, m, 0.32, 0.6);
    pen.box(m.base, -0.17, 0.22, 0.34, 0.2, 0.08, 0.05);
  },
  (pen, m, mood) => { // A gentleman whose moustache does the knocking
    pen.form(m.low, (c) => c.ellipse(0, 0, 1.08, 1.34, 0, 0, TAU));
    pen.stroke(m.base, 0.05, (c) => c.ellipse(0, 0, 0.96, 1.21, 0, 0, TAU));
    for (const side of [-1, 1]) pen.ball(m.base, side * 0.72, -0.02, 0.15, 0.22);
    pen.blob(m.cast, [[0, -0.78], [0.5, -0.64], [0.7, -0.1], [0.56, 0.5], [0, 0.96], [-0.56, 0.5], [-0.7, -0.1], [-0.5, -0.64]]);
    for (const side of [-1, 1]) for (let i = 0; i < 4; i++) pen.ball(m.shine, side * (0.64 - i * 0.02), -0.62 + i * 0.17, 0.14, 0.11, side * 0.5, 0.04);
    pen.limb(m.shine, [[-0.44, -0.72], [0, -0.92], [0.44, -0.72]], [0.09, 0.15, 0.09], 0.05);
    eyes(pen, m, 0.3, -0.18, 0.15, mood);
    brows(pen, m, 0.3, -0.42, 0.22, mood);
    mouth(pen, m, 0.6, 0.26, mood);
    pen.blob(m.base, [[-0.07, -0.2], [0.07, -0.2], [0.2, 0.14], [0, 0.26], [-0.2, 0.14]], 0.05);
    pen.at(0, 0.3, 1, (hair) => {
      const swing = mood === 'laugh' || mood === 'sing' ? -0.1 : mood === 'refuse' ? 0.1 : 0;
      for (const side of [-1, 1]) {
        hair.limb(m.shine, [[side * 0.04, 0], [side * 0.4, 0.14 + swing * 0.5], [side * 0.86, 0.02 + swing], [side * 0.98, -0.26 + swing], [side * 0.8, -0.3 + swing]], [0.13, 0.17, 0.12, 0.07, 0.03]);
        hair.curve(m.base, 0.05, [[side * 0.14, -0.03], [side * 0.42, 0.07 + swing * 0.5], [side * 0.76, -0.01 + swing]]);
        hair.curve(m.low, 0.045, [[side * 0.14, 0.08], [side * 0.44, 0.22 + swing * 0.5], [side * 0.8, 0.09 + swing]]);
      }
    });
  },
  (pen, m, mood) => { // Octopus
    for (const side of [-1, 1]) for (let i = 0; i < 4; i++) {
      const base: Dot = [side * (0.14 + i * 0.16), 0.3];
      const far = [0.44, 0.84, 1.12, 1.24][i];
      const low = [1.3, 1.12, 0.66, 0.1][i];
      const curl = Array.from({ length: 7 }, (_, k): Dot => [side * (far + 0.02 + Math.cos(1.6 - k * 0.8) * (0.2 - k * 0.018)), low - 0.18 + Math.sin(1.6 - k * 0.8) * (0.2 - k * 0.018)]);
      pen.limb(m.base, [base, [side * (0.2 + far * 0.4), 0.42 + (low - 0.3) * 0.5], ...curl], [0.17, 0.16, 0.12, 0.1, 0.09, 0.08, 0.07, 0.06, 0.05]);
      for (let k = 1; k < 5; k++) pen.disc(m.shine, side * (0.1 + far * 0.18 * k), 0.36 + (low - 0.28) * 0.18 * k, 0.045);
    }
    pen.blob(m.cast, [[0, -1.16], [0.6, -0.96], [0.84, -0.4], [0.6, 0.14], [0.5, 0.5], [0, 0.6], [-0.5, 0.5], [-0.6, 0.14], [-0.84, -0.4], [-0.6, -0.96]]);
    for (const [x, y, r] of [[-0.36, -0.82, 0.12], [-0.08, -0.96, 0.08], [0.3, -0.84, 0.1], [0.52, -0.56, 0.07], [-0.56, -0.54, 0.07]]) pen.disc(m.shine, x, y, r, r * 0.8);
    eyes(pen, m, 0.3, -0.14, 0.17, mood);
    brows(pen, m, 0.3, -0.42, 0.22, mood);
    mouth(pen, m, 0.24, 0.24, mood);
    hangRing(pen, m, 0.5, 0.48);
    pen.limb(m.base, [[-0.2, 0.5], [0, 0.62], [0.2, 0.5]], [0.09, 0.1, 0.09]);
  },
  (pen, m, mood) => { // Bulldog
    for (const side of [-1, 1]) pen.blob(m.base, [[side * 0.5, -0.8], [side * 0.9, -1.04], [side * 1.22, -0.66], [side * 1, -0.36], [side * 0.74, -0.44]]);
    pen.blob(m.cast, [[0, -0.84], [0.6, -0.8], [0.9, -0.3], [1.04, 0.3], [0.8, 0.8], [0.3, 0.92], [-0.3, 0.92], [-0.8, 0.8], [-1.04, 0.3], [-0.9, -0.3], [-0.6, -0.8]]);
    for (const y of [-0.62, -0.48]) pen.curve(m.low, 0.05, [[-0.26, y], [0, y - 0.08], [0.26, y]]);
    eyes(pen, m, 0.44, -0.2, 0.16, mood);
    brows(pen, m, 0.44, -0.46, 0.24, mood);
    mouth(pen, m, 0.7, 0.4, mood === 'listen' ? 'refuse' : mood);
    hangRing(pen, m, 0.6, 0.54);
    for (const side of [-1, 1]) {
      pen.blob(m.base, [[0, 0.1], [side * 0.42, 0.1], [side * 0.76, 0.42], [side * 0.68, 0.76], [side * 0.36, 0.7], [side * 0.1, 0.5]], 0.05);
      for (const [x, y] of [[0.36, 0.34], [0.5, 0.44], [0.36, 0.5]]) pen.disc(m.dark, side * x, y, 0.028);
    }
    pen.blob(m.dark, [[-0.24, -0.02], [0, -0.1], [0.24, -0.02], [0.16, 0.18], [0, 0.26], [-0.16, 0.18]], 0.04);
    pen.disc(m.shine, -0.08, 0, 0.08, 0.03);
  },
  (pen, m, mood) => { // A lady with a shell in her curls
    for (const side of [-1, 1]) for (let i = 0; i < 6; i++) {
      const a = -Math.PI / 2 + side * (0.36 + i * 0.4);
      const [x, y] = [Math.cos(a) * (0.86 + (i % 2) * 0.06), Math.sin(a) * 0.94];
      pen.ball(i % 2 ? m.low : m.base, x, y, 0.27, 0.27);
      pen.curve(i % 2 ? m.shine : m.low, 0.05, Array.from({ length: 8 }, (_, k): Dot => [x + side * Math.cos(k * 0.85) * (0.18 - k * 0.018), y + Math.sin(k * 0.85) * (0.18 - k * 0.018)]));
    }
    pen.form(m.base, (c) => {
      c.moveTo(-0.14, -0.66);
      c.quadraticCurveTo(-0.6, -0.9, -0.5, -1.16);
      c.quadraticCurveTo(-0.28, -1.5, 0, -1.44);
      c.quadraticCurveTo(0.28, -1.5, 0.5, -1.16);
      c.quadraticCurveTo(0.6, -0.9, 0.14, -0.66);
      c.closePath();
    });
    for (const x of [-0.34, -0.17, 0, 0.17, 0.34]) pen.line(m.low, 0.05, [x * 0.3, -0.74], [x, -1.3 + Math.abs(x) * 0.3]);
    pen.blob(m.cast, [[0, -0.72], [0.46, -0.58], [0.62, -0.1], [0.46, 0.44], [0, 0.82], [-0.46, 0.44], [-0.62, -0.1], [-0.46, -0.58]]);
    for (const side of [-1, 1]) pen.disc(m.shine, side * 0.36, 0.2, 0.13, 0.09);
    eyes(pen, m, 0.27, -0.12, 0.14, mood);
    brows(pen, m, 0.27, -0.34, 0.19, mood);
    pen.limb(m.shine, [[0.02, -0.16], [0.03, 0.12]], [0.035, 0.075], 0.03);
    mouth(pen, m, 0.4, 0.24, mood);
    hangRing(pen, m, 0.72, 0.48);
    pen.ball(m.base, 0, 0.78, 0.15, 0.12);
  },
];

// ── Doors. One unit wide, the sill at y = 0, the top at -1.5. ─────────

interface Timber {
  door: string;
  low: string;
  high: string;
  trim: string;
  iron: string;
  glass: string;
  ornament: number;
}

const TOP = -1.5;
const panel = (pen: Pen, { low, high, door }: Timber, x: number, y: number, w: number, h: number, r = 0) => {
  pen.flat(low, x, y, w, h, r);
  pen.flat(high, x + 0.012, y + 0.014, w - 0.012, h - 0.014, r);
  pen.flat(low, x + 0.028, y + 0.03, w - 0.056, h - 0.06, r * 0.8);
  pen.flat(door, x + 0.038, y + 0.042, w - 0.07, h - 0.082, r * 0.7);
};
const stud = (pen: Pen, wood: Timber, x: number, y: number, r: number) => {
  pen.disc(wood.low, x + r * 0.25, y + r * 0.35, r * 1.15);
  pen.disc(wood.iron, x, y, r);
  pen.disc(light(pen.look, wood.iron, 0.6), x - r * 0.3, y - r * 0.35, r * 0.35);
};

/** Each design draws inside its own outline: square, or round at the top. */
const DOORS: readonly { arch: boolean; draw: (pen: Pen, wood: Timber) => void }[] = [
  { arch: false, draw: (pen, wood) => { // Six panels
    for (const x of [-0.44, 0.06]) {
      panel(pen, wood, x, TOP + 0.07, 0.38, 0.26);
      panel(pen, wood, x, TOP + 0.38, 0.38, 0.5);
      panel(pen, wood, x, TOP + 0.93, 0.38, 0.5);
    }
  } },
  { arch: true, draw: (pen, wood) => { // Two wings with long iron hinges
    for (let i = -4; i <= 4; i++) pen.line(wood.low, 0.012, [i * 0.115, TOP - 0.5], [i * 0.115, 0]);
    pen.line(deep(pen.look, wood.low, 0.4), 0.02, [0, TOP - 0.5], [0, 0]);
    for (const y of [-1.36, -0.24]) for (const side of [-1, 1]) {
      pen.limb(wood.iron, [[side * 0.5, y], [side * 0.12, y]], [0.036, 0.024], 0.01);
      for (const k of [-1, 1]) pen.curve(wood.iron, 0.028, [[side * 0.3, y], [side * 0.2, y + k * 0.09], [side * 0.1, y + k * 0.08], [side * 0.12, y + k * 0.03]]);
      if (wood.ornament > 0.5) for (const x of [0.44, 0.34, 0.22]) stud(pen, wood, side * x, y, 0.017);
    }
  } },
  { arch: false, draw: (pen, wood) => { // Rows of big nails
    for (let i = 0; i < 6; i++) pen.line(wood.low, 0.01, [-0.5, TOP + 0.24 * (i + 1)], [0.5, TOP + 0.24 * (i + 1)]);
    const count = wood.ornament > 0.6 ? 6 : 4;
    for (let row = 0; row < 7; row++) for (let i = 0; i < count; i++) stud(pen, wood, -0.42 + (i * 0.84) / (count - 1), TOP + 0.1 + row * 0.215, wood.ornament > 0.6 ? 0.03 : 0.036);
  } },
  { arch: false, draw: (pen, wood) => { // Diamonds
    for (const [x, y, w, h] of [[-0.43, TOP + 0.08, 0.4, 0.42], [0.03, TOP + 0.08, 0.4, 0.42], [-0.43, -0.48, 0.4, 0.42], [0.03, -0.48, 0.4, 0.42]]) {
      const [cx, cy] = [x + w / 2, y + h / 2];
      pen.flat(wood.low, x, y, w, h);
      pen.facet(wood.high, [x + 0.02, cy], [cx, y + 0.02], [cx, cy]);
      pen.facet(wood.door, [cx, y + 0.02], [x + w - 0.02, cy], [cx, cy]);
      pen.facet(lerpColor(wood.door, wood.low, 0.4), [x + 0.02, cy], [cx, y + h - 0.02], [cx, cy]);
      pen.facet(lerpColor(wood.door, wood.low, 0.75), [cx, y + h - 0.02], [x + w - 0.02, cy], [cx, cy]);
    }
    panel(pen, wood, -0.43, -0.96, 0.86, 0.4);
  } },
  { arch: true, draw: (pen, wood) => { // Coloured glass above, a panel below
    const pane = (c: Ctx) => {
      c.moveTo(-0.38, -1.14);
      c.lineTo(-0.38, TOP);
      c.arc(0, TOP, 0.38, Math.PI, TAU);
      c.lineTo(0.38, -1.14);
      c.closePath();
    };
    pen.form(wood.glass, pane, 0.03, wood.low);
    pen.clip(pane, () => {
      const tones = [wood.glass, light(pen.look, wood.trim, 0.2), lerpColor(wood.glass, wood.iron, 0.5)];
      for (let i = 0; i < 8; i++) pen.form(tones[i % 3], (c) => {
        c.moveTo(0, -1.14);
        c.arc(0, -1.14, 1, Math.PI + (i / 8) * Math.PI, Math.PI + ((i + 1) / 8) * Math.PI);
        c.closePath();
      }, 0.018, wood.low);
      pen.form(wood.trim, (c) => c.arc(0, -1.14, 0.17, 0, TAU), 0.02, wood.low);
    });
    panel(pen, wood, -0.4, -0.52, 0.37, 0.44);
    panel(pen, wood, 0.03, -0.52, 0.37, 0.44);
  } },
  { arch: true, draw: (pen, wood) => { // Planks with a little barred window
    for (let i = -2; i <= 2; i++) pen.line(wood.low, 0.014, [i * 0.2 + 0.1, TOP - 0.5], [i * 0.2 + 0.1, 0]);
    for (const [x, y] of [[-0.3, -1.1], [0.32, -0.7], [-0.1, -0.4], [0.12, -1.3], [-0.42, -0.3]]) pen.curve(wood.low, 0.009, [[x, y], [x + 0.02, y + 0.1], [x - 0.01, y + 0.22]]);
    pen.box(wood.iron, -0.17, TOP - 0.16, 0.34, 0.27, 0.02, 0.014);
    pen.flat(wood.glass, -0.135, TOP - 0.125, 0.27, 0.2);
    for (const x of [-0.07, 0, 0.07]) pen.line(wood.iron, 0.018, [x, TOP - 0.14], [x, TOP + 0.09]);
    for (const y of [-0.9 - 0.42, -0.2]) {
      pen.flat(wood.iron, -0.5, y - 0.035, 1, 0.07);
      for (let i = 0; i < 5; i++) stud(pen, wood, -0.4 + i * 0.2, y, 0.018);
    }
  } },
  { arch: false, draw: (pen, wood) => { // A rising sun of slats
    pen.flat(wood.low, -0.44, -0.6, 0.88, 0.54);
    for (let i = 0; i < 9; i++) {
      const [a, b] = [Math.PI + (i / 9) * Math.PI, Math.PI + ((i + 0.86) / 9) * Math.PI];
      pen.clip((c) => c.rect(-0.43, -0.59, 0.86, 0.52), () => pen.facet(i % 2 ? wood.high : wood.door, [0, -0.08], [Math.cos(a) * 1.2, -0.08 + Math.sin(a) * 1.2], [Math.cos(b) * 1.2, -0.08 + Math.sin(b) * 1.2]));
    }
    pen.form(wood.trim, (c) => {
      c.arc(0, -0.07, 0.13, Math.PI, TAU);
      c.closePath();
    }, 0.012);
    for (const x of [-0.44, -0.14, 0.16]) panel(pen, wood, x, TOP + 0.07, 0.28, 0.3);
    panel(pen, wood, -0.44, -1.07, 0.88, 0.42);
  } },
  { arch: true, draw: (pen, wood) => { // A big round and whiplash lines
    pen.ball(wood.high, 0, -1.02, 0.44, 0.44, 0, 0.022);
    pen.disc(wood.door, 0.01, -1.01, 0.405);
    for (const side of [-1, 1]) {
      pen.curve(wood.low, 0.026, [[side * 0.06, -0.04], [side * 0.1, -0.3], [side * 0.36, -0.42], [side * 0.4, -0.2], [side * 0.26, -0.17], [side * 0.26, -0.26]]);
      pen.curve(wood.high, 0.02, [[side * 0.2, -0.04], [side * 0.44, -0.3], [side * 0.46, -0.6]]);
      pen.curve(wood.low, 0.022, [[side * 0.06, -1.54], [side * 0.2, -1.7], [side * 0.34, -1.6], [side * 0.26, -1.52]]);
    }
    if (wood.ornament > 0.45) for (const side of [-1, 1]) pen.at(side * 0.33, -0.5, 1, (bud) => bud.blob(wood.trim, [[0, -0.09], [0.05, -0.02], [0, 0.04], [-0.05, -0.02]], 0.01));
  } },
  { arch: false, draw: (pen, wood) => { // A stable door in two halves, with a cross
    for (let i = -3; i <= 3; i++) pen.line(wood.low, 0.01, [i * 0.14, TOP], [i * 0.14, 0]);
    pen.flat(wood.high, -0.5, TOP, 1, 0.075);
    pen.flat(wood.high, -0.5, -0.66, 1, 0.07);
    pen.flat(deep(pen.look, wood.low, 0.5), -0.5, -0.592, 1, 0.018);
    pen.flat(wood.high, -0.5, -0.574, 1, 0.07);
    pen.flat(wood.high, -0.5, -0.08, 1, 0.08);
    for (const [a, b] of [[-1, 1], [1, -1]]) {
      pen.line(wood.low, 0.092, [a * 0.42, -0.49], [b * 0.42, -0.1]);
      pen.line(wood.high, 0.07, [a * 0.42, -0.495], [b * 0.42, -0.105]);
    }
    if (wood.ornament > 0.4) for (const x of [-0.44, 0.44]) for (const y of [TOP + 0.038, -0.63, -0.54, -0.04]) stud(pen, wood, x, y, 0.018);
  } },
];

// ── What stands around a door, in the door's own units ─────────

interface Stone {
  stone: string;
  low: string;
  high: string;
  leaf: string;
  bloom: string;
}

const column = (pen: Pen, s: Stone, x: number, top: number) => {
  pen.box(s.stone, x - 0.075, top, 0.15, -top, 0, 0.014);
  for (const dx of [-0.03, 0.012]) pen.flat(s.low, x + dx, top + 0.12, 0.018, -top - 0.24);
  pen.box(s.high, x - 0.1, top, 0.2, 0.08, 0.02, 0.014);
  pen.box(s.high, x - 0.1, -0.09, 0.2, 0.09, 0.01, 0.014);
};
const garland = (pen: Pen, s: Stone, from: Dot, to: Dot, sag: number) => {
  for (let i = 0; i <= 10; i++) {
    const t = i / 10;
    const [x, y] = [mix(from[0], to[0], t), mix(from[1], to[1], t) + sag * 4 * t * (1 - t)];
    pen.disc(i % 2 ? s.leaf : deep(pen.look, s.leaf, 0.3), x, y, 0.05, 0.036, i);
    if (i % 3 === 1) pen.disc(s.bloom, x, y, 0.026);
  }
};

/** Light over a square door, spread like a fan. Now and then a cat looks out. */
function fanLight(pen: Pen, wood: Timber, s: Stone, cat: boolean) {
  const y = TOP - 0.04;
  const half = (r: number) => (c: Ctx) => {
    c.arc(0, y, r, Math.PI, TAU);
    c.closePath();
  };
  pen.form(s.stone, half(0.63), 0.016);
  pen.form(s.low, half(0.53), 0);
  pen.form(wood.glass, half(0.48), 0.016);
  if (cat) {
    const fur = pen.look.ink;
    pen.form(fur, (c) => c.ellipse(0.1, y, 0.2, 0.2, 0, Math.PI, TAU), 0);
    pen.disc(fur, -0.02, y - 0.24, 0.12, 0.1);
    for (const side of [-1, 1]) pen.facet(fur, [-0.02 + side * 0.11, y - 0.24], [-0.02 + side * 0.1, y - 0.4], [-0.02 + side * 0.02, y - 0.32]);
    for (const side of [-1, 1]) pen.disc(wood.glass, -0.02 + side * 0.045, y - 0.25, 0.022, 0.026);
  }
  for (let i = 1; i < 6; i++) {
    const a = Math.PI + (i / 6) * Math.PI;
    pen.line(s.high, 0.02, [Math.cos(a) * 0.14, y + Math.sin(a) * 0.14], [Math.cos(a) * 0.48, y + Math.sin(a) * 0.48]);
  }
  pen.stroke(s.high, 0.024, (c) => c.arc(0, y, 0.32, Math.PI, TAU));
  pen.form(s.high, half(0.13), 0.012);
  pen.box(s.high, -0.09, y - 0.7, 0.18, 0.2, [0.03, 0.03, 0.05, 0.05], 0.014);
}

const SURROUNDS: Record<'square' | 'arch', readonly ((pen: Pen, wood: Timber, s: Stone, cat: boolean) => void)[]> = {
  square: [
    (pen, wood, s, cat) => {
      fanLight(pen, wood, s, cat);
      for (const x of [-0.58, 0.58]) column(pen, s, x, TOP - 0.05);
      if (wood.ornament > 0.6) for (const side of [-1, 1]) garland(pen, s, [side * 0.1, TOP - 0.68], [side * 0.68, TOP - 0.1], -0.09);
    },
    (pen, wood, s) => { // A gable on columns
      for (const x of [-0.58, 0.58]) column(pen, s, x, TOP - 0.02);
      pen.box(s.stone, -0.7, TOP - 0.14, 1.4, 0.13, 0, 0.014);
      pen.poly(s.high, [[-0.76, TOP - 0.14], [0, TOP - 0.56], [0.76, TOP - 0.14]], 0.016);
      pen.facet(s.low, [-0.5, TOP - 0.19], [0, TOP - 0.46], [0.5, TOP - 0.19]);
      pen.ball(s.high, 0, TOP - 0.28, 0.085, 0.085, 0, 0.012);
      pen.disc(s.low, 0, TOP - 0.28, 0.04);
      if (wood.ornament > 0.5) for (const side of [-1, 1]) pen.curve(s.high, 0.026, [[side * 0.1, TOP - 0.24], [side * 0.22, TOP - 0.28], [side * 0.32, TOP - 0.22]]);
      if (wood.ornament > 0.7) for (let i = 0; i < 11; i++) pen.flat(s.low, -0.63 + i * 0.12, TOP - 0.1, 0.055, 0.06);
    },
    (pen, wood, s) => { // A shell for a roof
      for (const side of [-1, 1]) {
        pen.box(s.stone, side * 0.58 - 0.07, TOP, 0.14, -TOP, 0, 0.014);
        pen.blob(s.high, [[side * 0.5, TOP + 0.02], [side * 0.68, TOP + 0.02], [side * 0.66, TOP + 0.24], [side * 0.55, TOP + 0.32], [side * 0.52, TOP + 0.16]], 0.014);
      }
      pen.form(s.high, (c) => {
        c.moveTo(-0.72, TOP + 0.02);
        for (let i = 0; i < 7; i++) {
          const [a, b] = [Math.PI + (i / 7) * Math.PI, Math.PI + ((i + 1) / 7) * Math.PI];
          c.quadraticCurveTo(Math.cos((a + b) / 2) * 0.84, TOP + Math.sin((a + b) / 2) * 0.66, Math.cos(b) * 0.72, TOP + 0.02 + Math.sin(b) * 0.54);
        }
        c.closePath();
      }, 0.018);
      for (let i = 1; i < 7; i++) {
        const a = Math.PI + (i / 7) * Math.PI;
        pen.line(s.low, 0.024, [Math.cos(a) * 0.12, TOP - 0.02 + Math.sin(a) * 0.06], [Math.cos(a) * 0.68, TOP + 0.02 + Math.sin(a) * 0.5]);
      }
      pen.ball(s.stone, 0, TOP, 0.13, 0.09, 0, 0.014);
      if (wood.ornament > 0.55) garland(pen, s, [-0.62, TOP + 0.06], [0.62, TOP + 0.06], 0.05);
    },
    (pen, wood, s) => { // A flat roof on curls, with plants on it
      for (const side of [-1, 1]) pen.box(s.stone, side * 0.57 - 0.06, TOP - 0.05, 0.12, -TOP + 0.05, 0, 0.014);
      for (const x of wood.ornament > 0.55 ? [-0.5, 0, 0.5] : [0]) {
        pen.poly(s.stone, [[x - 0.09, TOP - 0.3], [x + 0.09, TOP - 0.3], [x + 0.06, TOP - 0.18], [x - 0.06, TOP - 0.18]], 0.012);
        pen.ball(s.leaf, x, TOP - 0.42, 0.14, 0.13, 0, 0.014);
        for (const [dx, dy] of [[-0.05, -0.04], [0.05, 0], [0, 0.05]]) pen.disc(s.bloom, x + dx, TOP - 0.42 + dy, 0.024);
      }
      pen.box(s.high, -0.72, TOP - 0.18, 1.44, 0.12, 0.02, 0.014);
      pen.flat(s.low, -0.72, TOP - 0.1, 1.44, 0.035);
      for (const side of [-1, 1]) pen.curve(wood.iron, 0.04, [[side * 0.6, TOP + 0.26], [side * 0.6, TOP + 0.02], [side * 0.69, TOP - 0.03], [side * 0.7, TOP + 0.06], [side * 0.65, TOP + 0.06]]);
    },
  ],
  arch: [
    (pen, wood, s) => { // Wedges of stone
      for (let i = 0; i < 6; i++) for (const side of [-1, 1]) {
        const w = i % 2 ? 0.15 : 0.22;
        pen.box(i % 2 ? s.high : s.stone, side > 0 ? 0.5 : -0.5 - w, -(i + 1) * 0.25, w, 0.25, 0.01, 0.014);
      }
      for (let i = 0; i < 9; i++) {
        const [a, b] = [Math.PI + (i / 9) * Math.PI, Math.PI + ((i + 1) / 9) * Math.PI];
        const far = i === 4 ? 0.8 : i % 2 ? 0.67 : 0.72;
        pen.form(i === 4 ? s.high : i % 2 ? s.high : s.stone, (c) => {
          c.arc(0, TOP, far, a, b);
          c.arc(0, TOP, 0.5, b, a, true);
          c.closePath();
        }, 0.014);
      }
      if (wood.ornament > 0.5) {
        pen.disc(s.low, 0, TOP - 0.64, 0.06);
        pen.disc(s.bloom, 0, TOP - 0.64, 0.036);
      }
    },
    (pen, wood, s) => { // Smooth mouldings and leaves
      for (const [r, tone] of [[0.68, s.stone], [0.61, s.low], [0.58, s.high]] as const) pen.form(tone, (c) => {
        c.moveTo(-r, 0);
        c.lineTo(-r, TOP);
        c.arc(0, TOP, r, Math.PI, TAU);
        c.lineTo(r, 0);
        c.closePath();
      }, r > 0.65 ? 0.016 : 0);
      if (wood.ornament > 0.55) for (let i = 0; i < 15; i++) {
        const a = Math.PI + ((i + 0.5) / 15) * Math.PI;
        pen.disc(i % 3 === 1 ? s.bloom : s.leaf, Math.cos(a) * 0.65, TOP + Math.sin(a) * 0.65, 0.055, 0.034, a + (i % 2 ? 0.7 : 2.3));
      }
      pen.box(s.high, -0.08, TOP - 0.76, 0.16, 0.26, [0.03, 0.03, 0.06, 0.06], 0.014);
      for (const side of [-1, 1]) pen.box(s.high, side * 0.6 - 0.12, TOP, 0.24, 0.09, 0.02, 0.014);
    },
  ],
};

// ── Walls, drawn for one house of a given width, from the street at y = 0 up to `top` ─────────

const WALLS: readonly ((pen: Pen, wall: string, x: number, w: number, top: number) => void)[] = [
  (pen, wall, x, w, top) => { // Bricks
    const [h, long] = [0.042, 0.115];
    for (let row = 0; row * h < -top; row++) {
      const y = -(row + 1) * h;
      pen.flat(pen.look.night ? light(pen.look, wall, 0.12) : light(pen.look, wall, 0.4), x, y + h - 0.006, w, 0.006);
      for (let i = 0; i * long < w; i++) {
        const left = x + (i + (row % 2) * 0.5) * long;
        if (left < x + w) pen.flat(pen.look.night ? light(pen.look, wall, 0.12) : light(pen.look, wall, 0.4), left, y, 0.006, h);
        if ((row * 7 + i * 5) % 11 === 0) pen.flat(deep(pen.look, wall, 0.12), left + 0.006, y, Math.min(long - 0.006, x + w - left - 0.006), h - 0.006);
      }
    }
  },
  (pen, wall, x, w, top) => { // Big blocks
    for (let row = 0; row * 0.13 < -top; row++) {
      const y = -(row + 1) * 0.13;
      pen.flat(deep(pen.look, wall, 0.2), x, y, w, 0.008);
      pen.flat(light(pen.look, wall, 0.3), x, y + 0.008, w, 0.006);
      for (const at of row % 2 ? [0.32, 0.86] : [0.08, 0.6]) pen.flat(deep(pen.look, wall, 0.2), x + at * w, y, 0.008, 0.13);
    }
  },
  (pen, wall, x, w, top) => { // Boards
    for (let y = -0.062; y > top; y -= 0.062) {
      pen.flat(deep(pen.look, wall, 0.2), x, y, w, 0.009);
      pen.flat(light(pen.look, wall, 0.24), x, y + 0.009, w, 0.009);
    }
  },
  (pen, wall, x, w, top) => { // Plaster with a painted border
    const border = light(pen.look, wall, 0.5);
    pen.flat(border, x + 0.03, top, 0.02, -top);
    pen.flat(border, x + w - 0.05, top, 0.02, -top);
    pen.flat(deep(pen.look, wall, 0.18), x, -0.17, w, 0.17);
    for (let y = -0.24; y > top; y -= 0.115) for (const dx of [0.04, w - 0.04]) {
      pen.disc(border, x + dx, y, 0.026);
      pen.disc(wall, x + dx, y, 0.012);
    }
  },
];

// ── What the knockers say, in pictures. A picture has a radius of one. ─────────

const NEWS: readonly ((pen: Pen, ink: string, tone: string) => void)[] = [
  (pen, ink, tone) => { // A fish
    pen.blob(tone, [[-0.95, 0], [-0.4, -0.5], [0.3, -0.36], [0.62, 0], [0.3, 0.36], [-0.4, 0.5]], 0.12);
    pen.poly(tone, [[0.5, 0], [1, -0.46], [0.94, 0.46]], 0.12);
    pen.disc(ink, -0.5, -0.1, 0.11);
  },
  (pen, ink, tone) => { // No parcels today
    pen.box(tone, -0.72, -0.5, 1.44, 1.1, 0.06, 0.12);
    pen.line(ink, 0.12, [0, -0.5], [0, 0.6]);
    pen.line(ink, 0.12, [-0.72, 0], [0.72, 0]);
    pen.line(ink, 0.24, [-0.95, -0.85], [0.95, 0.9]);
  },
  (pen, ink, tone) => { // The cat
    pen.blob(tone, [[-0.8, -0.86], [-0.3, -0.5], [0.3, -0.5], [0.8, -0.86], [0.86, 0.2], [0.4, 0.74], [-0.4, 0.74], [-0.86, 0.2]], 0.12);
    for (const side of [-1, 1]) pen.disc(ink, side * 0.36, 0, 0.12, 0.17);
    pen.facet(ink, [-0.14, 0.28], [0.14, 0.28], [0, 0.46]);
  },
  (pen, ink, tone) => { // A key
    pen.arc(ink, 0.5, -0.5, 0, 0.36, 0, TAU);
    pen.line(ink, 0.36, [-0.1, 0], [0.92, 0]);
    pen.line(ink, 0.28, [0.6, 0], [0.6, 0.42]);
    pen.line(ink, 0.28, [0.9, 0], [0.9, 0.34]);
    pen.arc(tone, 0.24, -0.5, 0, 0.36, 0, TAU);
    pen.line(tone, 0.14, [-0.1, 0], [0.9, 0]);
  },
  (pen, ink, tone) => { // A cup with steam
    pen.arc(ink, 0.16, 0.62, 0.18, 0.28, -1.4, 1.4);
    pen.form(tone, (c) => {
      c.moveTo(-0.7, -0.2);
      c.lineTo(0.6, -0.2);
      c.quadraticCurveTo(0.56, 0.74, 0.1, 0.76);
      c.lineTo(-0.2, 0.76);
      c.quadraticCurveTo(-0.66, 0.74, -0.7, -0.2);
    }, 0.12);
    for (const x of [-0.36, 0.06]) pen.curve(ink, 0.11, [[x, -0.4], [x + 0.14, -0.6], [x - 0.06, -0.76], [x + 0.08, -0.96]]);
  },
  (pen, ink) => { // Not much
    for (const x of [-0.6, 0, 0.6]) pen.disc(ink, x, 0, 0.2);
  },
  (pen, ink, tone) => { // A hat
    pen.form(tone, (c) => c.roundRect(-0.5, -0.76, 1, 1.1, 0.12), 0.12);
    pen.flat(ink, -0.5, 0.02, 1, 0.24);
    pen.box(tone, -0.95, 0.3, 1.9, 0.26, 0.13, 0.12);
  },
  (pen, ink, tone) => { // A bone
    for (const end of [-1, 1]) for (const side of [-1, 1]) pen.ball(tone, end * 0.66, side * 0.22, 0.27, 0.27, 0, 0.12);
    pen.flat(tone, -0.66, -0.2, 1.32, 0.4);
    pen.line(ink, 0.08, [-0.44, -0.24], [0.44, -0.24]);
  },
];

const note = (pen: Pen, color: string, edge: string, x: number, y: number, size: number, turn: number) => pen.at(x, y, size, (n) => {
  for (const [tone, more] of [[edge, 0.2], [color, 0]] as const) {
    n.disc(tone, -0.3, 0.6, 0.36 + more, 0.28 + more, -0.4);
    n.line(tone, 0.16 + more * 2, [0, 0.52], [0, -0.8]);
    n.line(tone, 0.24 + more * 2, [0, -0.76], [0.56, -0.5], [0.56, -0.2]);
  }
}, turn);

// ── Street life ─────────

/** A cat, one unit tall, feet at y = 0 */
function drawCat(pen: Pen, fur: string, dark: string, eye: string, kind: number) {
  if (kind === 0) {
    pen.limb(fur, [[0.24, -0.08], [0.56, -0.06], [0.62, -0.3], [0.48, -0.4]], [0.07, 0.06, 0.055, 0.04]);
    pen.blob(fur, [[-0.12, -0.62], [0.14, -0.6], [0.34, -0.26], [0.32, 0], [-0.22, 0], [-0.2, -0.3]]);
    pen.line(dark, 0.03, [-0.06, -0.02], [-0.06, -0.2]);
  } else {
    pen.limb(fur, [[0.52, -0.34], [0.74, -0.5], [0.7, -0.82]], [0.06, 0.055, 0.04]);
    for (const x of [-0.3, -0.14, 0.34, 0.48]) pen.limb(fur, [[x, -0.3], [x, -0.04]], [0.07, 0.05]);
    pen.blob(fur, [[-0.34, -0.5], [0.1, -0.52], [0.52, -0.46], [0.56, -0.22], [0.1, -0.16], [-0.34, -0.2]]);
    for (const x of [0, 0.16, 0.32]) pen.line(dark, 0.045, [x, -0.5], [x + 0.03, -0.36]);
  }
  const [hx, hy] = kind === 0 ? [-0.05, -0.74] : [-0.44, -0.6];
  pen.blob(fur, [[hx - 0.24, hy - 0.26], [hx - 0.08, hy - 0.18], [hx + 0.08, hy - 0.18], [hx + 0.24, hy - 0.26], [hx + 0.25, hy + 0.06], [hx + 0.1, hy + 0.2], [hx - 0.1, hy + 0.2], [hx - 0.25, hy + 0.06]]);
  for (const side of [-1, 1]) {
    pen.disc(eye, hx + side * 0.1, hy, 0.055, 0.06);
    pen.disc(dark, hx + side * 0.1, hy, 0.02, 0.05);
  }
  pen.facet(dark, [hx - 0.035, hy + 0.07], [hx + 0.035, hy + 0.07], [hx, hy + 0.11]);
}

const parcel = (pen: Pen, card: string, tape: string, x: number, y: number, w: number, h: number) => {
  pen.box(card, x - w / 2, y - h, w, h, w * 0.04);
  pen.flat(tape, x - w * 0.08, y - h, w * 0.16, h);
  pen.flat(tape, x - w / 2, y - h * 0.6, w, h * 0.12);
  pen.curve(tape, w * 0.07, [[x, y - h], [x - w * 0.22, y - h - w * 0.16], [x - w * 0.08, y - h - w * 0.2], [x, y - h], [x + w * 0.08, y - h - w * 0.2], [x + w * 0.22, y - h - w * 0.16], [x, y - h]]);
};

const VISITORS: readonly { pose: Pose; before?: (pen: Pen, wear: Outfit, tone: string) => void; after?: (pen: Pen, wear: Outfit, tone: string) => void }[] = [
  { // The postman, who has something
    pose: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.08, -0.46], [0.3, -0.7]], feet: [[-0.07, 0], [0.08, 0]] },
    before: (pen, wear, tone) => pen.box(tone, -0.24, -0.52, 0.22, 0.17, 0.03),
    after: (pen, wear, tone) => {
      pen.line(deep(pen.look, tone, 0.4), 0.02, [-0.13, -0.5], [0.05, -0.74]);
      pen.box(pen.look.pale, 0.26, -0.8, 0.19, 0.125, 0.01);
      pen.line(pen.look.ink, 0.012, [0.265, -0.795], [0.355, -0.73], [0.445, -0.795]);
    },
  },
  { // The postman with a pile of parcels
    pose: { hip: [-0.03, -0.46], neck: [-0.06, -0.78], hands: [[0.24, -0.46], [0.26, -0.44]], feet: [[-0.08, 0], [0.1, 0]], nod: -0.15 },
    after: (pen, wear, tone) => {
      parcel(pen, tone, pen.look.ink, 0.25, -0.44, 0.3, 0.2);
      parcel(pen, light(pen.look, tone, 0.4), pen.look.ink, 0.24, -0.64, 0.22, 0.16);
    },
  },
  { // On tiptoe with flowers
    pose: { hip: [0.02, -0.48], neck: [0.04, -0.8], hands: [[0.1, -0.52], [0.26, -0.64]], feet: [[-0.04, -0.02], [0.08, -0.02]], nod: -0.2 },
    after: (pen, wear, tone) => {
      pen.poly(pen.look.pale, [[0.24, -0.52], [0.17, -0.76], [0.4, -0.74]]);
      for (const [x, y] of [[0.19, -0.8], [0.29, -0.86], [0.38, -0.78], [0.28, -0.77]]) {
        pen.ball(tone, x, y, 0.05);
        pen.disc(pen.look.pale, x, y, 0.02);
      }
    },
  },
  { // An ear for the gossip
    pose: { hip: [-0.05, -0.46], neck: [0.03, -0.76], hands: [[0.24, -0.6], [-0.05, -0.9]], feet: [[-0.13, 0], [0.05, 0]], nod: 0.12, arms: [1, -1] },
  },
];

// scheme-mode: semantic — bg for the street, foregrounds for doors, metal and walls
export const gossipingDoorKnockers: PatternGenerator = {
  name: 'gossiping-door-knockers',
  displayName: 'Gossiping Door Knockers',
  description: 'Old front doors with cast metal knockers: a lion, an owl, a dolphin, a hand and a grumpy sun whisper, yawn, sing and refuse the postman, while cats and parcels wait on the steps.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const doorSize = getParam(options, paramDefs, 'doorSize');
    const ornament = getParam(options, paramDefs, 'ornament');
    const gossip = getParam(options, paramDefs, 'gossip');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.64, 96);
    const [slideX, slideY, firstKnocker, firstDoor, firstHue, stepRoll, doorStep] = rolls(forkRand(rand), 7);
    const stride = pick([1, 3, 5, 9, 11], stepRoll);
    const doorStride = pick([1, 2, 4, 5], doorStep);
    const houseAt = forkPlaces(rand);
    const talkAt = forkPlaces(rand);
    const streetAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.006);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [0.66, 1.1];
    const [offX, offY] = [(slideX - 0.5) * across, 0.5 + (slideY - 0.5) * 0.1];
    const colors = look.single ? [look.brights[0], ink, look.brights[1]] : look.brights;
    const [kerb, eaves] = [0.09, -down + 0.09];
    const brass = near(look, 44, 0.66);
    const metals = [brass, brass, near(look, 22, 0.52), lerpColor(near(look, 210, 0.7), pale, 0.4), near(look, 165, 0.55)];
    const pavement = night ? toned(look, lerpColor(bg, near(look, 220, 0.3), 0.3), 0.2) : lerpColor(bg, ink, 0.3);

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const street = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / across) - 2, Math.ceil((halfX - shift) / across) + 1];
      const talk = (col: number): Mood => {
        const [speaks, , mood] = rolls(talkAt(row, col), 3);
        return speaks < gossip ? pick(MOODS.slice(0, 5), mood) : 'listen';
      };
      const houses = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        const [paint, wallPaint, wallKind, ring, frame, metal, tone, cat] = rolls(houseAt(row, col), 8);
        const serial = col + row * 5;
        const hue = (roll: number, step: number) => colors[wrap(col * step + row * 3 + Math.floor(firstHue * 7) + Math.floor(roll * 2), colors.length)];
        const wall = night ? toned(look, lerpColor(bg, hue(wallPaint, 1), 0.5), 0.2) : lerpColor(bg, look.single ? ink : hue(wallPaint, 1), look.single ? 0.1 + wallPaint * 0.16 : 0.42);
        const bright = tone < 0.16;
        const color = hue(paint, 2);
        const door = distinct(wall, [toned(look, color, bright ? 0.8 : night ? 0.4 : 0.27), ...colors.map((other) => toned(look, other, night ? 0.42 : 0.24)), toned(look, color, night ? 0.6 : 0.08)], 62);
        const pickMetal = [...metals.slice(Math.floor(metal * metals.length)), ...metals].map((m) => (bright ? toned(look, m, 0.34) : m));
        const cast = pickMetal.find((m) => contrastRatio(m, door) > 1.75) ?? toned(look, pickMetal[0], lightness(door) > 5 ? 0.2 : 0.8);
        const mood = talk(col);
        return {
          x: shift + (col + 0.5) * across,
          col,
          wall,
          wallKind: Math.floor(wallKind * WALLS.length),
          design: DOORS[wrap(serial * doorStride + Math.floor(firstDoor * DOORS.length), DOORS.length)],
          knocker: KNOCKERS[wrap(serial * stride + Math.floor(firstKnocker * KNOCKERS.length), KNOCKERS.length)],
          mood: mood === 'listen' && ring < 0.3 ? ('yawn' as const) : mood,
          frame,
          cat: cat < 0.4,
          cast,
          wood: { door, low: deep(look, door, 0.42), high: light(look, door, 0.2), trim: brass, iron: bright ? deep(look, door, 0.75) : deep(look, lerpColor(door, pale, 0.12), 0.72), glass: night ? near(look, 45, 0.74) : lerpColor(near(look, 205, 0.7), pale, 0.45), ornament } satisfies Timber,
          stone: { stone: light(look, wall, night ? 0.42 : 0.6), low: deep(look, light(look, wall, 0.4), 0.3), high: light(look, wall, night ? 0.62 : 0.84), leaf: near(look, 130, night ? 0.5 : 0.36), bloom: distinct(wall, [colors[wrap(col + 1, colors.length)], brass, pale], 70) } satisfies Stone,
        };
      });

      const size = 0.385 * doorSize;
      const sill = -0.07;
      for (const { x, wall, wallKind, design, knocker, mood, frame, cat, cast, wood, stone } of houses) pen.at(x, street, 1, (front) => {
        front.clip((c) => c.rect(-across / 2, eaves - 0.01, across, -eaves + 0.01), () => {
          front.flat(wall, -across / 2, eaves - 0.01, across + 0.01, -eaves + 0.01);
          WALLS[wallKind](front, wall, -across / 2, across, eaves);
          front.flat(withAlpha(ink, 0.16), across / 2 - 0.02, eaves, 0.02, -eaves);
        });
        front.at(0, sill, size, (gate) => {
          const kind = design.arch ? 'arch' : 'square';
          const trace = (c: Ctx) => {
            c.moveTo(-0.5, 0);
            c.lineTo(-0.5, TOP);
            if (design.arch) c.arc(0, TOP, 0.5, Math.PI, TAU);
            c.lineTo(0.5, TOP);
            c.lineTo(0.5, 0);
            c.closePath();
          };
          pick(SURROUNDS[kind], frame)(gate, wood, stone, cat);
          gate.form(wood.door, trace, 0.03);
          gate.clip(trace, () => {
            design.draw(gate, wood);
            gate.flat(withAlpha(ink, 0.22), -0.5, TOP - 0.6, 0.03, 2.2);
            gate.stroke(withAlpha(ink, 0.24), 0.06, trace);
          });
          gate.ball(cast, 0.42, -0.62, 0.042, 0.042, 0, 0.014);
          // The knocker, with its shadow on the wood
          const [ky, radius] = [design.arch ? -1.03 : -0.98, 0.345];
          const under = new Pen(ctx, look, gate.pixel, 0, lerpColor(wood.door, ink, 0.55));
          under.at(0.045, ky + 0.05, radius, (dark) => knocker(dark, metalOf(ctx, look, cast), mood));
          const nudge = mood === 'refuse' ? 0.07 : mood === 'laugh' ? -0.05 : 0;
          gate.at(0, ky, radius, (head) => knocker(head, metalOf(ctx, look, cast), mood), nudge, false, 0.07);
        });
        // Steps
        for (const [w, y, h] of [[size * 1.36, sill, 0.036], [size * 1.64, sill + 0.036, 0.04]]) {
          front.box(stone.high, -w / 2, y, w, h, 0.006, 0.006);
          front.flat(stone.low, -w / 2, y + h * 0.6, w, h * 0.4);
        }
      });
      // Eaves and pavement
      pen.flat(night ? toned(look, pavement, 0.34) : deep(look, bg, 0.12), -halfX - 0.1, street + eaves - 0.012, halfX * 2 + 0.2, 0.034);
      pen.flat(deep(look, pavement, 0.4), -halfX - 0.1, street + eaves + 0.022, halfX * 2 + 0.2, 0.008);
      pen.flat(pavement, -halfX - 0.1, street, halfX * 2 + 0.2, kerb);
      for (let i = Math.floor((-halfX - shift) / 0.165) - 1; i * 0.165 + shift < halfX + 0.2; i++) pen.line(deep(look, pavement, 0.35), 0.005, [shift + i * 0.165 + 0.01, street], [shift + i * 0.165 - 0.015, street + kerb - 0.026]);
      pen.flat(light(look, pavement, 0.3), -halfX - 0.1, street + kerb - 0.03, halfX * 2 + 0.2, 0.012);
      pen.flat(deep(look, pavement, 0.5), -halfX - 0.1, street + kerb - 0.018, halfX * 2 + 0.2, 0.018);

      // Lanterns, plants, cats, parcels and visitors between the doors
      for (const { x, col, wall, stone } of houses) {
        const [what, side, paint, detail, up, ...more] = rolls(streetAt(row, col), 6);
        const gap = x + across / 2;
        const [tone, second] = [colors[Math.floor(paint * colors.length)], colors[(Math.floor(paint * colors.length) + 1) % colors.length]];
        const fur = distinct(wall, [pick([ink, toned(look, near(look, 28, 0.5), 0.5), pale, deep(look, wall, 0.6)], detail), ink, pale], 90);
        const card = near(look, 32, 0.6);
        pen.at(gap, street, 1, (spot) => {
          if (up < 0.62) spot.at(0, -0.93, 1, (lamp) => {
            const shade = night ? near(look, 45, 0.86) : lerpColor(near(look, 48, 0.85), pale, 0.3);
            if (night) for (const r of [0.15, 0.1]) lamp.disc(withAlpha(shade, 0.16), 0, 0.09, r);
            lamp.curve(ink, 0.013, [[0, 0.02], [0.03, -0.03], [-0.02, -0.05], [-0.03, 0]]);
            lamp.poly(ink, [[-0.05, 0.05], [0, 0.005], [0.05, 0.05]], 0);
            lamp.poly(shade, [[-0.04, 0.05], [0.04, 0.05], [0.028, 0.135], [-0.028, 0.135]], 0.008);
            lamp.line(ink, 0.006, [0, 0.05], [0, 0.135]);
            lamp.flat(ink, -0.032, 0.133, 0.064, 0.014, 0.004);
          });
          const kind = what < 0.36 ? 0 : what < 0.58 ? 1 : what < 0.76 ? 2 : what < 0.9 ? 3 : 4;
          spot.disc(withAlpha(ink, 0.28), 0, 0.034, kind === 0 ? 0.12 : 0.09, 0.014);
          if (kind === 0) {
            const visitor = pick(VISITORS, more[0]);
            const wear = outfitOf(look, forkRand(() => detail), wall);
            if (VISITORS.indexOf(visitor) < 2) wear.style = 0;
            spot.at(side < 0.5 ? 0.03 : -0.03, 0.034, 0.45, (body) => {
              visitor.before?.(body, wear, card);
              drawPerson(body, wear, visitor.pose);
              visitor.after?.(body, wear, visitor === VISITORS[2] ? distinct(wall, [tone, second, ink], 80) : card);
            }, 0, side < 0.5, 0.016);
          } else if (kind === 1) spot.at(0, 0.034, 0.25, (cat) => drawCat(cat, fur, distinct(fur, [ink, pale], 80), near(look, 70, 0.86), detail < 0.6 ? 0 : 1), 0, side < 0.5);
          else if (kind === 2) {
            spot.poly(light(look, tone, 0.2), [[-0.07, -0.09], [0.07, -0.09], [0.05, 0.034], [-0.05, 0.034]]);
            spot.line(deep(look, near(look, 28, 0.3), 0.3), 0.016, [0, -0.08], [0, -0.3]);
            for (const [y, r] of detail < 0.5 ? [[-0.17, 0.085], [-0.32, 0.07], [-0.44, 0.05]] : [[-0.34, 0.1]]) {
              spot.ball(stone.leaf, 0, y, r, r * 0.95);
              for (let i = 0; i < 6; i++) spot.disc(i % 2 ? light(look, stone.leaf, 0.3) : deep(look, stone.leaf, 0.3), Math.cos(i * 2.4) * r * 0.62, y + Math.sin(i * 2.4) * r * 0.58, r * 0.2, r * 0.14, i);
            }
          } else if (kind === 3) {
            parcel(spot, card, ink, 0, 0.034, 0.17, 0.12);
            parcel(spot, light(look, card, 0.4), distinct(card, [tone, ink], 80), side < 0.5 ? -0.02 : 0.02, -0.086, 0.12, 0.085);
          } else for (const dx of [-0.05, 0.02]) {
            spot.box(lerpColor(pale, near(look, 205, 0.8), 0.2), dx, -0.06, 0.044, 0.094, [0.018, 0.018, 0.006, 0.006]);
            spot.box(tone, dx + 0.007, -0.078, 0.03, 0.022, 0.006);
          }
        });
      }

      // What is said from door to door
      for (const { x, col, mood, cast, design } of houses) {
        const [speaks, , , side, picture, paint] = rolls(talkAt(row, col), 6);
        if (speaks >= gossip) continue;
        const ky = street + sill + size * (design.arch ? -1.03 : -0.98);
        const dir = mood === 'whisper' || side < 0.5 ? 1 : -1;
        const loud = 0.75 + gossip * 0.45;
        const tone = colors[Math.floor(paint * colors.length)];
        const [sound, edge] = [pale, ink];
        const mouthY = ky + size * 0.17;
        if (mood === 'sing') for (const [dx, dy, s, turn] of [[0.17, -0.02, 0.036, 0.2], [0.24, -0.11, 0.044, -0.1], [0.33, -0.04, 0.036, 0.3]]) note(pen, light(look, tone, 0.45), edge, x + dir * dx, ky + dy, s * loud, dir * turn);
        else if (mood === 'whisper') for (const r of [0.05, 0.085, 0.12]) for (const [color, w] of [[edge, 0.024], [sound, 0.012]] as const) pen.arc(color, w * loud, x + 0.14, mouthY, r * loud, -0.62, 0.62);
        else if (mood === 'laugh') for (const [a, r] of [[-2.7, 0.215], [-2.3, 0.225], [-0.85, 0.225], [-0.45, 0.215]]) for (const [color, w] of [[edge, 0.026], [sound, 0.013]] as const) pen.line(color, w, [x + Math.cos(a) * r, ky + Math.sin(a) * r], [x + Math.cos(a) * (r + 0.06 * loud), ky + Math.sin(a) * (r + 0.06 * loud)]);
        else if (mood === 'refuse') for (const sideOf of [-1, 1]) for (const r of [0.2, 0.235]) for (const [color, w] of [[edge, 0.022], [sound, 0.01]] as const) pen.arc(color, w, x, ky, r, sideOf < 0 ? Math.PI - 0.3 : -0.3, sideOf < 0 ? Math.PI + 0.3 : 0.3);
        if (mood === 'sing' || mood === 'laugh') continue;
        // A bubble with a picture in it, in the gap to the next door
        const s = 0.078 * loud;
        const [bx, by] = [x + (dir * across) / 2, ky - 0.115];
        const news = mood === 'refuse' ? 1 : mood === 'yawn' ? 5 : Math.floor(picture * NEWS.length);
        pen.at(bx, by, s, (bubble) => {
          bubble.form(lerpColor(pale, cast, 0.06), (c) => {
            c.ellipse(0, 0, 1.5, 1.2, 0, 0, TAU);
            c.closePath();
            const tip: Dot = [-dir * 1.8, 1.5];
            if (dir > 0) {
              c.moveTo(-1.25, 0.4);
              c.lineTo(-0.4, 1);
              c.lineTo(...tip);
            } else {
              c.moveTo(1.25, 0.4);
              c.lineTo(...tip);
              c.lineTo(0.4, 1);
            }
            c.closePath();
          }, 0.13);
          bubble.at(0, 0, 0.72, (sign) => NEWS[news](sign, ink, distinct(pale, [light(look, tone, 0.1), ...colors, look.brights[0]], 60)));
        });
      }
    }
    ctx.restore();
  },
};
