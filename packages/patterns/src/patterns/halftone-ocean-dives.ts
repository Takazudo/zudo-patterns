import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dotSize', label: 'Dot Size (fine to coarse)', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'depth', label: 'Depth (shallow to deep)', min: 0.4, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'swimmers', label: 'Swimmers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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

type Trace = (ctx: Ctx) => void;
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

/** Adds an arm, a leg or a tail to the path: half widths at each point, round ends */
function traceLimb(ctx: Ctx, points: readonly Dot[], widths: readonly number[], more = 0) {
  const spots = sampleLimb(points, widths, points.length < 3 ? 1 : 6);
  const last = spots.length - 1;
  const heading = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  spots.forEach(([x, y, w], i) => {
    const spot: Dot = [x + Math.sin(heading[i]) * (w + more), y - Math.cos(heading[i]) * (w + more)];
    if (i) ctx.lineTo(...spot);
    else ctx.moveTo(...spot);
  });
  const [x1, y1, w1] = spots[last];
  ctx.arc(x1, y1, w1 + more, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
  for (let i = last; i >= 0; i--) {
    const [x, y, w] = spots[i];
    ctx.lineTo(x - Math.sin(heading[i]) * (w + more), y + Math.cos(heading[i]) * (w + more));
  }
  const [x0, y0, w0] = spots[0];
  ctx.arc(x0, y0, w0 + more, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
  ctx.closePath();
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

/** The screen: a grid of dots at 45 degrees, laid through any outline */
class Screen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit */
    readonly pixel: number,
    /** Distance of the dots in units */
    readonly step: number,
  ) {}
  at(x: number, y: number, size: number, draw: (screen: Screen) => void, turn = 0, mirror = false) {
    const { ctx, look, pixel, step } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Screen(ctx, look, pixel * size, step / size));
    ctx.restore();
  }
  fill(color: string, trace: Trace) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    trace(this.ctx);
    this.ctx.fill();
  }
  line(color: string, width: number, trace: Trace) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.9 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  /** Adds one dot to the path. Small ones as octagons, which is many times faster. */
  dot(x: number, y: number, r: number) {
    const { ctx } = this;
    if (r * this.pixel > 2.4) {
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
      return;
    }
    const [a, b] = [r * 1.03, r * 0.73];
    ctx.moveTo(x + a, y);
    ctx.lineTo(x + b, y + b);
    ctx.lineTo(x, y + a);
    ctx.lineTo(x - b, y + b);
    ctx.lineTo(x - a, y);
    ctx.lineTo(x - b, y - b);
    ctx.lineTo(x, y - a);
    ctx.lineTo(x + b, y - b);
    ctx.closePath();
  }
  /**
   * Dots in a box. `size` gives their radius as a share of the grid step, so 0.5
   * makes neighbours touch. Below the smallest size there is no dot at all.
   */
  dots(color: string, [x0, y0, x1, y1]: readonly [number, number, number, number], size: (x: number, y: number) => number, grain = 1) {
    const { ctx, pixel } = this;
    const step = this.step * grain;
    const half = step * Math.SQRT1_2;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let j = Math.floor(y0 / half); j * half <= y1; j++) for (let i = Math.floor(x0 / half / 2); (i * 2 + wrap(j, 2)) * half <= x1; i++) {
      const [x, y] = [(i * 2 + wrap(j, 2)) * half, j * half];
      const r = size(x, y) * step;
      if (r > 0) this.dot(x, y, Math.max(r, 0.65 / pixel));
    }
    ctx.fill();
  }
  /** The screen through an outline */
  through(trace: Trace, draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

// ── Swimmers, one unit tall, feet at y = 0, turned to the right ─────────

interface Pose {
  hip: Dot;
  neck: Dot;
  /** The far hand and foot first */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** Which way elbows and knees bend, 1 or -1 */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  nod?: number;
  mood?: 'smile' | 'shout' | 'shut';
}
type PoseName = 'ready' | 'swan' | 'tuck' | 'pike' | 'glide' | 'star' | 'run' | 'wait' | 'sit' | 'climb' | 'crawl' | 'kick' | 'arch';
const POSES: Record<PoseName, Pose> = {
  ready: { hip: [-0.02, -0.5], neck: [0.03, -0.82], hands: [[0.1, -1.16], [0.16, -1.14]], feet: [[-0.02, -0.02], [0.03, -0.01]] },
  swan: { hip: [-0.02, -0.5], neck: [0.05, -0.83], hands: [[-0.26, -1], [0.4, -0.98]], feet: [[-0.13, -0.04], [-0.09, -0.02]], arms: [-1, 1], nod: 0.24 },
  tuck: { hip: [-0.08, -0.36], neck: [0.06, -0.64], hands: [[0.28, -0.36], [0.25, -0.3]], feet: [[0.17, -0.21], [0.12, -0.17]], arms: [-1, -1], nod: 0.42, mood: 'shout' },
  pike: { hip: [-0.1, -0.5], neck: [0.17, -0.68], hands: [[0.35, -0.42], [0.31, -0.4]], feet: [[0.36, -0.34], [0.3, -0.32]], arms: [1, 1], legs: [1, 1], nod: 0.5, mood: 'shut' },
  glide: { hip: [0, -0.5], neck: [0.01, -0.83], hands: [[0.03, -1.19], [0.05, -1.19]], feet: [[-0.03, -0.02], [0.02, -0.01]] },
  star: { hip: [0, -0.5], neck: [0.01, -0.82], hands: [[-0.29, -1.03], [0.31, -1.03]], feet: [[-0.25, -0.12], [0.27, -0.13]], arms: [1, -1], legs: [1, -1], mood: 'shout' },
  run: { hip: [0, -0.5], neck: [0.1, -0.81], hands: [[-0.16, -0.68], [0.36, -0.86]], feet: [[-0.29, -0.2], [0.26, -0.22]], arms: [1, -1], mood: 'shout' },
  wait: { hip: [-0.01, -0.5], neck: [0.03, -0.81], hands: [[0.13, -0.66], [0.02, -0.64]], feet: [[-0.03, -0.02], [0.06, -0.01]], arms: [-1, 1], nod: 0.16 },
  sit: { hip: [-0.08, -0.06], neck: [-0.05, -0.39], hands: [[0.12, -0.12], [0.05, -0.08]], feet: [[0.28, 0.36], [0.2, 0.37]], nod: 0.1 },
  climb: { hip: [-0.02, -0.48], neck: [0.06, -0.8], hands: [[0.17, -1.06], [0.17, -0.84]], feet: [[0.13, -0.24], [0.13, -0.02]], arms: [1, 1] },
  crawl: { hip: [-0.02, -0.5], neck: [0.02, -0.83], hands: [[0.12, -0.62], [-0.16, -1.1]], feet: [[-0.1, -0.05], [0.09, -0.04]], arms: [1, -1], nod: -0.1 },
  kick: { hip: [0, -0.5], neck: [0.03, -0.82], hands: [[0.34, -0.74], [-0.29, -0.68]], feet: [[-0.18, -0.08], [0.16, -0.08]], arms: [1, 1], nod: -0.1 },
  arch: { hip: [0.1, -0.5], neck: [0, -0.8], hands: [[-0.28, -0.98], [-0.22, -1.02]], feet: [[-0.1, -0.06], [-0.05, -0.04]], arms: [1, 1], nod: -0.5 },
};

interface Swimmer {
  skin: string;
  shade: string;
  hair: string;
  suit: string;
  trim: string;
  cap: string;
  goggles: string;
  /** Trunks, a swimsuit or a suit with sleeves and legs */
  cut: 'trunks' | 'suit' | 'full';
  style: number;
  /** 0.85 is slim, 1.45 is stout */
  build: number;
}

function drawSwimmer(screen: Screen, who: Swimmer, pose: Pose) {
  const { ctx, look, pixel } = screen;
  const { hip, neck, hands, feet, nod = 0, mood = 'smile', arms = [1, 1], legs = [-1, -1] } = pose;
  const { skin, shade, suit, build } = who;
  const thin = 0.8 + (build - 1) * 0.75;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  /** Along the back from the neck (0) to the hip (1), and across it */
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const full = who.cut === 'full';
  const rim = Math.max(0.011, 1 / pixel);
  const limb = (color: string, points: readonly Dot[], widths: readonly number[]) => {
    screen.fill(shade, (c) => traceLimb(c, points, widths, rim / 2));
    screen.fill(color, (c) => traceLimb(c, points, widths));
  };
  const leg = (i: 0 | 1) => {
    const start = at(0.98, i ? 0.014 : -0.014);
    const knee = elbow(start, feet[i], 0.245, 0.24, legs[i]);
    const wide = [0.068 * thin, 0.046 * thin, 0.021];
    limb(skin, [start, knee, feet[i]], wide);
    const shin = Math.atan2(feet[i][1] - knee[1], feet[i][0] - knee[0]);
    limb(skin, [feet[i], polar(0.085, shin - 0.32, ...feet[i])], [0.022, 0.012]);
    if (full) limb(suit, [start, knee, between(knee, feet[i], 0.86)], wide.map((w) => w * 1.04));
    else if (who.cut === 'trunks') limb(suit, [start, between(start, knee, 0.62)], [0.074 * thin, 0.068 * thin]);
  };
  const arm = (i: 0 | 1) => {
    const start = at(0.13, i ? 0.012 : -0.01);
    const joint = elbow(start, hands[i], 0.175, 0.175, arms[i]);
    limb(skin, [start, joint, hands[i]], [0.04 * thin, 0.031 * thin, 0.02]);
    limb(skin, [hands[i], polar(0.05, Math.atan2(hands[i][1] - joint[1], hands[i][0] - joint[0]), ...hands[i])], [0.022, 0.014]);
    if (full) limb(suit, [start, joint, between(joint, hands[i], 0.75)], [0.043 * thin, 0.034 * thin, 0.026 * thin]);
  };
  const torso: Trace = (c) => traceSmooth(c, [at(-0.02, -0.03), at(0.14, -0.078 * thin), at(0.5, -0.066 * build ** 1.4), at(0.95, -0.082 * thin), at(1.14, -0.05 * thin), at(1.14, 0.05 * thin), at(0.95, 0.074 * thin), at(0.55, 0.066 * build ** 2), at(0.2, 0.078 * thin), at(-0.02, 0.034)]);
  arm(0);
  leg(0);
  leg(1);
  screen.line(shade, rim, torso);
  screen.fill(who.cut === 'trunks' ? skin : suit, torso);
  screen.through(torso, () => {
    const band = (color: string, from: number, to: number) => screen.fill(color, (c) => {
      for (const point of [at(from, -0.3), at(from, 0.3), at(to, 0.3), at(to, -0.3)]) c.lineTo(...point);
      c.closePath();
    });
    if (who.cut === 'trunks') {
      band(suit, 0.72, 1.4);
      band(who.trim, 0.72, 0.8);
    } else {
      if (!full) band(skin, -0.3, 0.12);
      if (who.style % 2) for (const a of [0.34, 0.56, 0.78]) band(who.trim, a, a + 0.09);
      else band(who.trim, 0.5, 0.64);
    }
    // The dots of the screen make the shade on the body
    screen.dots(withAlpha(shade, 0.62), [Math.min(neck[0], hip[0]) - 0.16, Math.min(neck[1], hip[1]) - 0.08, Math.max(neck[0], hip[0]) + 0.16, Math.max(neck[1], hip[1]) + 0.12], (x) => 0.1 + Math.max(0, (hip[0] - x) * 2.4), 0.62);
  });
  // Head
  const lean = Math.atan2(neck[0] - hip[0], hip[1] - neck[1]) * 0.8 + nod;
  limb(skin, [at(0.04, 0), [neck[0] + Math.sin(lean) * 0.05, neck[1] - Math.cos(lean) * 0.05]], [0.034, 0.03]);
  screen.at(neck[0] + Math.sin(lean) * 0.118, neck[1] - Math.cos(lean) * 0.118, 0.088, (head) => {
    const line = 0.13;
    if (who.style === 2) {
      head.fill(who.hair, (c) => traceLimb(c, [[-0.7, -0.3], [-1.5, 0.1], [-1.9, 0.9]], [0.34, 0.36, 0.08]));
    } else if (who.style === 4) head.fill(who.hair, (c) => c.ellipse(-0.6, -0.9, 0.5, 0.5, 0, 0, TAU));
    head.line(shade, line, (c) => c.ellipse(0, 0, 0.96, 1, 0, 0, TAU));
    head.fill(skin, (c) => c.ellipse(0, 0, 0.96, 1, 0, 0, TAU));
    const top = who.style === 0 || who.style === 3 || who.style === 5 ? who.cap : who.hair;
    head.fill(top, (c) => {
      c.moveTo(0.92, -0.42);
      c.quadraticCurveTo(0.1, -0.42, -0.36, 0.1);
      c.quadraticCurveTo(-0.5, 0.5, -0.86, 0.5);
      c.bezierCurveTo(-1.3, -0.4, -0.9, -1.16, 0.06, -1.14);
      c.quadraticCurveTo(0.8, -1.08, 0.92, -0.42);
    });
    const feature = distinct(skin, [look.ink, look.pale], 55);
    if (who.style === 0 || who.style === 1) {
      head.line(who.goggles, 0.16, (c) => {
        c.moveTo(-0.9, -0.26);
        c.lineTo(0.2, -0.08);
      });
      for (const x of [0.28, 0.76]) {
        head.fill(who.goggles, (c) => c.ellipse(x, -0.04, 0.25, 0.23, 0, 0, TAU));
        head.fill(lerpColor(who.goggles, look.ink, 0.5), (c) => c.ellipse(x, -0.04, 0.13, 0.12, 0, 0, TAU));
      }
    } else for (const x of [0.28, 0.72]) {
      if (mood === 'shut') head.line(feature, 0.1, (c) => c.arc(x, -0.02, 0.13, 0.1, Math.PI - 0.1));
      else head.fill(feature, (c) => c.ellipse(x, 0, 0.09, 0.13, 0, 0, TAU));
    }
    if (mood === 'shout') head.fill(feature, (c) => c.ellipse(0.52, 0.5, 0.15, 0.18, 0, 0, TAU));
    else head.line(feature, 0.1, (c) => c.arc(0.5, 0.3, 0.25, 0.2 * Math.PI, 0.82 * Math.PI));
  }, lean);
  arm(1);
}

// ── The sea ─────────

interface Sea {
  paper: string;
  /** From the surface down */
  water: readonly string[];
  deep: string;
  sun: string;
  tower: string;
  board: string;
  accent: string;
}

/** Water thrown up: a crown of jets, each a string of dots that starts large and ends small */
function splash(screen: Screen, sea: Sea, own: Rand, size: number, wild: number) {
  screen.fill(sea.paper, (c) => c.ellipse(0, 0.02, size * 0.7, size * 0.14, 0, 0, TAU));
  const jets = 8;
  screen.fill(sea.water[0], () => {
    for (let k = 0; k < jets; k++) {
      const aim = ((k + 0.5) / jets) * 2 - 1;
      const [push, reach] = [0.8 + own() * 0.45, 0.85 + own() * 0.3];
      const dots = 7;
      for (let i = 0; i < dots; i++) {
        const t = i / (dots - 1);
        const x = (Math.sign(aim) * 0.16 + aim * (0.2 + t * 0.9) * reach) * size;
        const y = -(t * 2.3 - t * t * 1.5) * push * (1.15 - Math.abs(aim) * 0.55) * size * wild;
        screen.dot(x, y + 0.015, size * (0.088 - t * 0.062) * (0.85 + own() * 0.3));
      }
    }
    for (let i = 0; i < 11; i++) screen.dot((i / 10 - 0.5) * size * 1.36, 0.035 * size + Math.sin((i / 10) * Math.PI) * size * 0.08, size * 0.075);
  });
}

/** A whale is another grid inside the grid: turned, closer and heavier. One unit long, nose to the right. */
function whale(screen: Screen, sea: Sea) {
  const { ctx } = screen;
  const body: Trace = (c) => {
    c.moveTo(0.5, 0.02);
    c.bezierCurveTo(0.49, -0.15, 0.3, -0.2, 0.08, -0.175);
    c.bezierCurveTo(-0.12, -0.15, -0.26, -0.06, -0.38, -0.05);
    c.bezierCurveTo(-0.42, -0.12, -0.5, -0.16, -0.58, -0.15);
    c.bezierCurveTo(-0.55, -0.08, -0.52, -0.03, -0.46, 0);
    c.bezierCurveTo(-0.53, 0.02, -0.57, 0.07, -0.58, 0.13);
    c.bezierCurveTo(-0.48, 0.13, -0.4, 0.09, -0.35, 0.04);
    c.bezierCurveTo(-0.2, 0.12, 0, 0.18, 0.18, 0.18);
    c.bezierCurveTo(0.38, 0.18, 0.5, 0.14, 0.5, 0.02);
    c.closePath();
  };
  screen.line(sea.paper, 0.035, body);
  screen.fill(sea.paper, body);
  screen.through(body, () => {
    ctx.save();
    ctx.rotate(0.42);
    const cos = Math.cos(0.42);
    const sin = Math.sin(0.42);
    screen.dots(sea.deep, [-0.72, -0.42, 0.62, 0.42], (x, y) => {
      const [wx, wy] = [x * cos - y * sin, x * sin + y * cos];
      const belly = 0.05 + (wx + 0.4) * 0.05;
      return wy < belly ? 0.66 - Math.max(0, -wy - 0.02) * 1.1 : 0.2;
    }, 0.8);
    ctx.restore();
    for (let i = 0; i < 5; i++) screen.line(sea.deep, 0.006, (c) => {
      c.moveTo(0.46 - i * 0.035, 0.07 + i * 0.022);
      c.quadraticCurveTo(0.2, 0.13 + i * 0.018, -0.04 + i * 0.02, 0.09 + i * 0.018);
    });
  });
  // Mouth, eye and fin
  screen.line(sea.paper, 0.014, (c) => {
    c.moveTo(0.5, 0.03);
    c.quadraticCurveTo(0.38, 0.055, 0.29, 0.03);
  });
  screen.fill(sea.paper, () => screen.dot(0.265, -0.012, 0.024));
  screen.fill(sea.deep, () => screen.dot(0.268, -0.012, 0.013));
  const fin: Trace = (c) => {
    c.moveTo(0.16, 0.08);
    c.bezierCurveTo(0.12, 0.2, 0.04, 0.26, -0.06, 0.28);
    c.bezierCurveTo(-0.05, 0.18, 0, 0.1, 0.06, 0.06);
    c.closePath();
  };
  screen.line(sea.paper, 0.02, fin);
  screen.fill(sea.deep, fin);
}

function bubbles(screen: Screen, sea: Sea, own: Rand, x: number, y: number) {
  for (let i = 0; i < 5; i++) {
    const [dx, r] = [own() - 0.5, 0.008 + own() * 0.012];
    screen.fill(sea.paper, () => screen.dot(x + dx * 0.06, y - i * 0.038, r * 1.5));
    screen.line(sea.water[1], 0.005, (c) => c.arc(x + dx * 0.06, y - i * 0.038, r, 0, TAU));
  }
}

/** Fish are dots with a tail */
function school(screen: Screen, sea: Sea, x: number, y: number, color: string) {
  screen.fill(color, (c) => {
    for (let i = 0; i < 9; i++) {
      const [fx, fy] = [x + ((i * 2) % 5) * 0.055 + (i % 3) * 0.012, y + Math.floor(i / 3) * 0.042 + (i % 2) * 0.012];
      const r = 0.0145 + (i % 3) * 0.002;
      screen.dot(fx, fy, r);
      c.moveTo(fx - r * 0.6, fy);
      c.lineTo(fx - r * 2.2, fy - r);
      c.lineTo(fx - r * 2.2, fy + r);
      c.closePath();
    }
  });
}

// scheme-mode: semantic — bg is the paper and the sky, the colour closest to blue is the sea, two others are the suits
export const halftoneOceanDives: PatternGenerator = {
  name: 'halftone-ocean-dives',
  displayName: 'Halftone Ocean Dives',
  description:
    'Divers leap from high boards into a sea made only of printed dots: the splash is large dots, the deep is small ones, a whale is a change in the grid, a swimmer draws a wake, and far below a hand waves out of a single dot.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dotSize = getParam(options, paramDefs, 'dotSize');
    const depth = getParam(options, paramDefs, 'depth');
    const swimmers = getParam(options, paramDefs, 'swimmers');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.92, 150);

    const strong = night ? pale : ink;
    const blue = look.single ? strong : near(look, 208, night ? 0.56 : 0.4);
    const suits = look.single ? [strong, lerpColor(bg, strong, 0.55)] : [near(look, 6, night ? 0.6 : 0.46), near(look, 44, night ? 0.8 : 0.74)];
    const [slideX, slideY, warmFirst, sceneFirst, side] = rolls(forkRand(rand), 5);
    const mirror = side < 0.5;
    if (warmFirst < 0.5) suits.reverse();
    const sea: Sea = {
      paper: bg,
      water: look.single ? [strong, lerpColor(bg, strong, 0.82), lerpColor(bg, strong, 0.5)] : [blue, lerpColor(blue, near(look, 175, night ? 0.62 : 0.5), 0.45), near(look, 175, night ? 0.66 : 0.52)],
      deep: look.single ? strong : lerpColor(blue, strong, night ? 0.25 : 0.55),
      sun: suits[1],
      tower: look.single ? lerpColor(bg, strong, 0.8) : lerpColor(blue, strong, night ? 0.45 : 0.75),
      board: suits[0],
      accent: suits[1],
    };
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const splashAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const step = Math.max(0.0205 * dotSize, (5.6 * Math.sqrt(dotSize)) / unit);
    const screen = new Screen(ctx, look, unit, step);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.12, 1.42];
    const [offX, offY] = [(slideX - 0.5) * across, 0.02 + (slideY - 0.5) * 0.4];

    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const level = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const wave = (x: number) => Math.sin(x * 5.2 + row * 1.7) * 0.012 + Math.sin(x * 11.3 + row) * 0.005;
      const visible = level < halfY + 0.9 && level > -halfY - 0.85;
      if (!visible) continue;

      // The deep: every colour takes over where the one above has faded
      const bottom = 0.74;
      const fade = 0.16 + depth * 0.5;
      const size = (x: number, y: number) => {
        const d = y - level - wave(x);
        if (d < 0) return 0;
        const swell = 0.09 * Math.sin(x * 7 + d * 24 + Math.sin(d * 9 + row) * 1.6) * Math.max(0, 1 - d * 2.6);
        const rest = Math.max(0, 1 - d / (fade * 1.7));
        return d > bottom ? 0 : mix(0.1, 0.55, rest ** 1.15) + swell - Math.max(0, d - bottom + 0.12) * 0.6;
      };
      const reach = halfX + 0.05;
      const bands: readonly [number, number, string][] = [[-0.03, 0.2, sea.water[0]], [0.2, 0.42, sea.water[1]], [0.42, bottom, sea.water[2]]];
      for (const [from, to, color] of bands) {
        const [y0, y1] = [Math.max(-halfY - 0.03, level + from), Math.min(halfY + 0.03, level + to)];
        if (y0 < y1) screen.dots(color, [-reach, y0, reach, y1], (x, y) => (y - level < from || y - level >= to ? 0 : size(x, y)));
      }
      // The surface is a string of large dots
      const bead = step * 1.25;
      screen.fill(sea.water[0], () => {
        for (let i = Math.floor(-reach / bead); i * bead < reach; i++) screen.dot(i * bead, level + wave(i * bead), step * (0.62 + 0.16 * Math.sin(i * 0.9)));
      });

      for (let col = Math.floor((-halfX - shift) / across) - 1; col * across + shift < halfX + across; col++) {
        const x = shift + col * across;
        if (Math.abs(x) > halfX + across * 0.62) continue;
        const [sunX, variant, towerRoll, turned] = rolls(cellAt(row, col), 4);
        const person = (place: Screen, k: number, px: number, py: number, tall: number, pose: PoseName, turn = 0, flip = false, always = false) => {
          const own = wearAt(row, col, k);
          const [there, skinRoll, hairRoll, cutRoll, suitRoll, style, build, capRoll] = rolls(own, 8);
          if (!always && there > swimmers) return;
          const skin = pick(look.skins, skinRoll);
          const suit = distinct(skin, [suits[suitRoll < 0.5 ? 0 : 1], ...suits, strong], 70);
          const who: Swimmer = {
            skin,
            shade: lerpColor(skin, ink, 0.5),
            hair: distinct(skin, [pick(look.hairs, hairRoll), ...look.hairs, ink], 60),
            suit,
            trim: distinct(suit, [bg, suits[suitRoll < 0.5 ? 1 : 0], strong], 80),
            cap: distinct(skin, [suits[capRoll < 0.5 ? 0 : 1], ...suits, strong], 70),
            goggles: distinct(skin, [blue, strong], 60),
            cut: cutRoll < 0.36 ? 'trunks' : cutRoll < 0.8 ? 'suit' : 'full',
            style: Math.floor(style * 6),
            build: 0.88 + build ** 1.6 * 0.56,
          };
          place.at(px, py, tall, (p) => drawSwimmer(p, who, POSES[pose]), turn, flip);
        };
        /** The same, placed and turned about the middle of the body */
        const afloat = (place: Screen, k: number, px: number, py: number, tall: number, pose: PoseName, turn: number, flip = false, always = false) => {
          person(place, k, px - Math.sin(turn) * tall * 0.5, py + Math.cos(turn) * tall * 0.5, tall, pose, turn, flip, always);
        };
        const spray = (place: Screen, k: number, px: number, big: number, wild: number) => place.at(px, 0, 1, (p) => splash(p, sea, splashAt(row, col, k), big, wild));

        const below = (scene: Screen) => {
          scene.at(-0.46 + variant * 0.08, 0.4, 0.86, (w) => whale(w, sea), -0.08 + variant * 0.16);
          school(scene, sea, 0.2, 0.44, sea.accent);
          school(scene, sea, -1, 0.1, suits[0]);
          afloat(scene, 0, 0.4, 0.2, 0.31, 'glide', 1.95);
          bubbles(scene, sea, splashAt(row, col, 8), 0.51, 0.19);
          afloat(scene, 1, 0.8, 0.27, 0.25, 'kick', -0.5, true);
          bubbles(scene, sea, splashAt(row, col, 9), 0.7, 0.14);
          // The hand in the dot
          const [hx, hy] = [0.7, 0.52];
          const skin = pick(look.skins, variant);
          scene.fill(sea.paper, () => scene.dot(hx, hy, 0.085));
          scene.fill(sea.deep, () => scene.dot(hx, hy, 0.066));
          scene.fill(lerpColor(skin, ink, 0.5), (c) => traceLimb(c, [[hx + 0.012, hy + 0.045], [hx - 0.004, hy - 0.05]], [0.02, 0.017], 0.004));
          scene.fill(skin, (c) => {
            traceLimb(c, [[hx + 0.012, hy + 0.045], [hx - 0.004, hy - 0.05]], [0.02, 0.017]);
            scene.dot(hx - 0.004, hy - 0.072, 0.023);
            for (const [a, long] of [[-0.75, 0.046], [-0.3, 0.055], [0.06, 0.057], [0.42, 0.05], [1.15, 0.042]]) traceLimb(c, [[hx - 0.004, hy - 0.074], [hx - 0.004 + Math.sin(a) * long, hy - 0.074 - Math.cos(a) * long]], [0.009, 0.0075]);
          });
          for (const s of [-1, 1]) scene.line(sea.deep, 0.006, (c) => c.arc(hx - 0.004, hy - 0.09, 0.075, Math.PI * 1.5 + s * 0.7 - 0.22, Math.PI * 1.5 + s * 0.7 + 0.22));
        };

        screen.at(x, level, 1, (scene) => {
          // The sun is a print of its own: rings of dots that get smaller
          scene.fill(sea.sun, () => {
            const [sx, sy] = [1.02 + sunX * 0.12, -0.42];
            for (let ring = 0; ring < 5; ring++) for (let i = 0; i < Math.max(1, ring * 7); i++) {
              const [px, py] = polar(ring * 0.031, (i / Math.max(1, ring * 7)) * TAU + ring * 0.2, sx, sy);
              scene.dot(px, py, 0.0165 - ring * 0.0021);
            }
          });

          scene.at(0, 0, 1, below, 0, turned < 0.5);

          // On the surface: one crawls and leaves a wake, one floats on a ring
          scene.fill(sea.paper, (c) => {
            c.moveTo(-0.4, 0.005);
            c.quadraticCurveTo(-0.62, 0.02, -0.96, 0.075);
            c.quadraticCurveTo(-0.7, 0.07, -0.4, 0.045);
            c.closePath();
          });
          scene.fill(sea.water[0], () => {
            for (let i = 0; i < 9; i++) {
              const t = i / 8;
              scene.dot(-0.44 - t * 0.5, -0.004 - Math.sin(t * 9) * 0.004, 0.017 * (1 - t * 0.7));
              scene.dot(-0.46 - t * 0.46, 0.058 + t * 0.03, 0.014 * (1 - t * 0.6));
            }
          });
          person(scene, 2, -0.42, 0.022, 0.3, 'crawl', 1.5);
          {
            const [rx, ry] = [1.02, -0.012];
            person(scene, 3, rx - 0.02, ry - 0.015, 0.25, 'sit', -0.5);
            scene.line(suits[0], 0.036, (c) => c.ellipse(rx, ry, 0.082, 0.03, 0, 0, TAU));
            ctx.setLineDash([0.05, 0.05]);
            scene.line(sea.paper, 0.036, (c) => c.ellipse(rx, ry, 0.082, 0.03, 0, 0, Math.PI));
            ctx.setLineDash([]);
          }

          // The tower stands in the water
          const { tower } = sea;
          const top = -0.62;
          scene.fill(sea.paper, (c) => c.rect(-0.075, top - 0.012, 0.15, 0.012 - top));
          for (const px of [-0.05, 0.05]) scene.fill(tower, (c) => c.rect(px - 0.0095, top, 0.019, -top + 0.3));
          for (let i = 0; i < 6; i++) for (const s of [-1, 1]) scene.line(tower, 0.007, (c) => {
            c.moveTo(-0.05 * s, top + i * 0.11);
            c.lineTo(0.05 * s, top + (i + 1) * 0.11);
          });
          const board = (y: number, from: number, to: number, thick: number) => {
            scene.fill(tower, (c) => c.rect(from, y, to - from, thick + 0.012));
            scene.fill(sea.board, (c) => c.rect(from, y, to - from, thick));
          };
          // A ladder on the left
          for (const px of [-0.125, -0.085]) scene.line(tower, 0.007, (c) => {
            c.moveTo(px, top - 0.06);
            c.lineTo(px, 0.03);
          });
          for (let y = top + 0.03; y < 0.02; y += 0.036) scene.line(tower, 0.006, (c) => {
            c.moveTo(-0.125, y);
            c.lineTo(-0.085, y);
          });
          for (const [y, from, to] of [[top, 0.02, 0.12], [-0.36, -0.36, -0.14]]) scene.line(tower, 0.006, (c) => {
            c.moveTo(from, y);
            c.lineTo(from, y - 0.075);
            c.lineTo(to, y - 0.075);
            c.lineTo(to, y);
          });
          board(top, -0.13, 0.3, 0.018);
          board(-0.36, -0.36, 0.06, 0.018);
          // The low board bends
          scene.line(tower, 0.02, (c) => {
            c.moveTo(-0.04, -0.15);
            c.quadraticCurveTo(0.14, -0.16, 0.29, -0.135);
          });
          person(scene, 4, -0.1, -0.2, 0.19, 'climb', 0);
          person(scene, 5, 0.27, top, 0.2, towerRoll < 0.5 ? 'ready' : 'wait');
          person(scene, 6, 0.08, top, 0.185, 'wait', 0, towerRoll < 0.4);
          person(scene, 7, -0.23, -0.36, 0.185, towerRoll < 0.6 ? 'wait' : 'star', 0, true);
          person(scene, 8, 0.23, -0.135, 0.19, 'sit');

          // In the air
          const airs: readonly (readonly [PoseName, number, number, number, number])[] = [['swan', 0.7, -0.33, 0.36, 2.2], ['star', 0.68, -0.34, 0.34, 0.35], ['arch', 0.7, -0.34, 0.35, -2.2], ['run', 0.66, -0.36, 0.35, 0.3]];
          const [heroPose, hx, hy, tall, turn] = airs[Math.floor(wrap(sceneFirst + variant, 1) * airs.length)];
          afloat(scene, 9, hx, hy, tall, heroPose, turn, false, true);
          afloat(scene, 10, 0.42, -0.36, 0.21, 'tuck', 1.2);
          afloat(scene, 11, -0.54, -0.28, 0.25, 'pike', 2.4, true);

          // Going in
          afloat(scene, 12, -0.8, -0.09, 0.28, 'glide', Math.PI, false);
          spray(scene, 0, -0.8, 0.17, 0.95);
          spray(scene, 1, 0.5, 0.09, 0.8);
        }, 0, mirror);
      }
    }
    ctx.restore();
  },
};
