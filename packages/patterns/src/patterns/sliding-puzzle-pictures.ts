import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'disorder', label: 'Disorder (nearly solved to hopeless)', min: 0.05, max: 1, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'workers', label: 'Workers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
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

// ── The pictures. Each fills a square from 0 to 1. ─────────

type Picture = (pen: Pen, tint: string) => void;

const leaf = (pen: Pen, color: string, x: number, y: number, long: number, turn: number) => pen.at(x, y, long, (l) => {
  l.form(color, (c) => {
    c.moveTo(0, 0);
    c.quadraticCurveTo(0.42, -0.42, 1, 0);
    c.quadraticCurveTo(0.42, 0.42, 0, 0);
  }, 0.03);
  l.line(deep(pen.look, color, 0.4), 0.04, [0.08, 0], [0.8, 0]);
}, turn);
const cloud = (pen: Pen, color: string, x: number, y: number, r: number) => {
  for (const [dx, dy, k] of [[-1.1, 0.1, 0.7], [0, -0.2, 1], [1.1, 0.12, 0.65]]) pen.disc(color, x + dx * r, y + dy * r, r * k, r * k * 0.86);
  pen.flat(color, x - r * 1.5, y + r * 0.1, r * 3, r * 0.6, r * 0.3);
};
const waves = (pen: Pen, color: string, crest: string, y: number, high: number, shift: number) => {
  const trace = (c: Ctx) => {
    for (let i = -1; i < 7; i++) {
      const x = (i + shift) * 0.2;
      c.quadraticCurveTo(x + 0.05, y - high, x + 0.1, y);
      c.quadraticCurveTo(x + 0.15, y + high * 0.7, x + 0.2, y);
    }
  };
  pen.form(color, (c) => {
    c.moveTo(-0.2 + shift * 0.2, y);
    trace(c);
    c.lineTo(1.4, 1.1);
    c.lineTo(-0.3, 1.1);
    c.closePath();
  }, 0);
  pen.stroke(crest, 0.014, (c) => {
    c.moveTo(-0.2 + shift * 0.2, y);
    trace(c);
  });
};
const sun = (pen: Pen, color: string, ray: string, x: number, y: number, r: number) => {
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU + 0.1;
    pen.facet(ray, [x + Math.cos(a - 0.09) * r, y + Math.sin(a - 0.09) * r], [x + Math.cos(a) * r * 1.75, y + Math.sin(a) * r * 1.75], [x + Math.cos(a + 0.09) * r, y + Math.sin(a + 0.09) * r]);
  }
  pen.disc(color, x, y, r);
};

const PICTURES: readonly Picture[] = [
  (pen, tint) => { // A tiger
    const { look } = pen;
    const [fur, white, dark] = [lerpColor(near(look, 44, 0.66), near(look, 10, 0.56), 0.42), toned(look, near(look, 40, 0.9), 0.97), toned(look, near(look, 20, 0.05), 0.03)];
    const green = near(look, 130, 0.3);
    pen.flat(look.single ? toned(look, tint, 0.36) : deep(look, green, 0.2), 0, 0, 1, 1);
    for (const [x, y, long, turn] of [[-0.05, 0.3, 0.5, -0.7], [0.1, -0.05, 0.5, 0.9], [1.05, 0.28, 0.5, 3.8], [0.86, -0.06, 0.46, 2.2], [-0.06, 0.72, 0.42, 0.3], [1.06, 0.7, 0.44, 2.8], [0.5, -0.1, 0.34, 1.5]]) leaf(pen, light(look, green, 0.24), x, y, long, turn);
    pen.blob(fur, [[0.2, 1.1], [0.16, 0.84], [0.5, 0.7], [0.84, 0.84], [0.8, 1.1]], 0.014);
    for (const x of [0.26, 0.38, 0.62, 0.74]) pen.facet(dark, [x - 0.03, 1], [x + 0.03, 1], [x + (0.5 - x) * 0.2, 0.86]);
    for (const side of [-1, 1]) {
      pen.ball(fur, 0.5 + side * 0.27, 0.2, 0.115, 0.115, 0, 0.014);
      pen.disc(white, 0.5 + side * 0.27, 0.21, 0.062);
    }
    pen.blob(fur, [[0.5, 0.1], [0.72, 0.16], [0.86, 0.38], [0.84, 0.62], [0.66, 0.84], [0.5, 0.88], [0.34, 0.84], [0.16, 0.62], [0.14, 0.38], [0.28, 0.16]], 0.014);
    for (const side of [-1, 1]) {
      pen.disc(white, 0.5 + side * 0.155, 0.36, 0.085, 0.1);
      pen.blob(white, [[0.5 + side * 0.02, 0.6], [0.5 + side * 0.26, 0.56], [0.5 + side * 0.34, 0.64], [0.5 + side * 0.2, 0.78], [0.5 + side * 0.04, 0.8]], 0);
      for (const [y, long, dy] of [[0.4, 0.13, -0.02], [0.5, 0.15, 0], [0.6, 0.12, 0.02]]) pen.facet(dark, [0.5 + side * 0.37, y - 0.024], [0.5 + side * (0.37 - long), y + dy], [0.5 + side * 0.36, y + 0.03]);
      for (const [x, y] of [[0.12, 0.13], [0.2, 0.19]]) pen.facet(dark, [0.5 + side * (x - 0.03), y - 0.02], [0.5 + side * (x + 0.03), y - 0.01], [0.5 + side * x * 0.8, y + 0.09]);
      pen.ball(near(look, 80, 0.78), 0.5 + side * 0.15, 0.4, 0.056, 0.05, 0, 0.018);
      pen.disc(dark, 0.5 + side * 0.145, 0.4, 0.024, 0.034);
      for (const y of [0.66, 0.71]) pen.line(dark, 0.008, [0.5 + side * 0.17, y], [0.5 + side * 0.44, y + (y - 0.68) * 1.6]);
    }
    pen.facet(dark, [0.47, 0.11], [0.53, 0.11], [0.5, 0.28]);
    pen.disc(white, 0.5, 0.77, 0.1, 0.08);
    pen.blob(near(look, 5, 0.42), [[0.41, 0.54], [0.5, 0.52], [0.59, 0.54], [0.5, 0.64]], 0.014);
    pen.stroke(dark, 0.016, (c) => {
      c.moveTo(0.38, 0.7);
      c.quadraticCurveTo(0.46, 0.76, 0.5, 0.65);
      c.quadraticCurveTo(0.54, 0.76, 0.62, 0.7);
    });
  },
  (pen, tint) => { // A castle
    const { look } = pen;
    const sky = look.single ? toned(look, tint, 0.72) : near(look, 205, 0.72);
    const [wall, roof, dark] = [near(look, 30, 0.84), near(look, 8, 0.34), toned(look, near(look, 230, 0.1), 0.1)];
    pen.flat(sky, 0, 0, 1, 1);
    sun(pen, near(look, 46, 0.9), light(look, near(look, 46, 0.84), 0.1), 0.16, 0.18, 0.09);
    cloud(pen, light(look, sky, 0.75), 0.82, 0.16, 0.07);
    cloud(pen, light(look, sky, 0.6), 0.5, 0.1, 0.045);
    pen.form(near(look, 130, 0.46), (c) => c.ellipse(0.2, 1, 0.6, 0.42, 0, 0, TAU), 0);
    pen.form(near(look, 130, 0.34), (c) => c.ellipse(0.75, 1.04, 0.6, 0.38, 0, 0, TAU), 0);
    const tower = (x: number, y: number, w: number, tall: number) => {
      pen.box(wall, x - w / 2, y, w, 0.9 - y, 0, 0.012);
      pen.flat(deep(look, wall, 0.2), x + w * 0.2, y, w * 0.3, 0.9 - y);
      pen.poly(roof, [[x - w * 0.68, y], [x, y - tall], [x + w * 0.68, y]], 0.012);
      pen.line(dark, 0.01, [x, y - tall], [x, y - tall - 0.08]);
      pen.facet(near(look, 46, 0.7), [x, y - tall - 0.08], [x + 0.08, y - tall - 0.055], [x, y - tall - 0.03]);
      pen.form(dark, (c) => {
        c.arc(x, y + 0.09, w * 0.16, Math.PI, TAU);
        c.lineTo(x + w * 0.16, y + 0.15);
        c.lineTo(x - w * 0.16, y + 0.15);
        c.closePath();
      }, 0);
    };
    tower(0.5, 0.34, 0.2, 0.18);
    pen.box(wall, 0.26, 0.56, 0.48, 0.34, 0, 0.012);
    for (let i = 0; i < 6; i++) pen.box(wall, 0.26 + i * 0.084, 0.52, 0.055, 0.05, 0, 0.012);
    pen.flat(wall, 0.262, 0.565, 0.476, 0.05);
    for (const [x, y] of [[0.36, 0.64], [0.46, 0.6], [0.6, 0.63], [0.67, 0.69], [0.33, 0.74]]) pen.flat(deep(look, wall, 0.22), x, y, 0.06, 0.02);
    tower(0.2, 0.46, 0.17, 0.2);
    tower(0.8, 0.44, 0.17, 0.2);
    pen.form(dark, (c) => {
      c.arc(0.5, 0.76, 0.085, Math.PI, TAU);
      c.lineTo(0.585, 0.9);
      c.lineTo(0.415, 0.9);
      c.closePath();
    }, 0);
    pen.blob(near(look, 40, 0.66), [[0.43, 0.88], [0.57, 0.88], [0.66, 1.1], [0.3, 1.1]], 0);
    waves(pen, near(look, 215, 0.42), light(look, near(look, 210, 0.7), 0.4), 0.95, 0.016, 0.3);
  },
  (pen, tint) => { // A ship
    const { look } = pen;
    const sky = look.single ? toned(look, tint, 0.82) : near(look, 44, 0.86);
    const [hull, sail, stripe, sea] = [near(look, 20, 0.2), toned(look, near(look, 45, 0.95), 0.97), near(look, 6, 0.42), near(look, 210, 0.32)];
    pen.flat(sky, 0, 0, 1, 1);
    for (let i = 0; i < 9; i++) pen.facet(light(look, sky, 0.5), [0.84, 0.7], [0.84 + Math.cos(2.9 + i * 0.4) * 1.4, 0.7 + Math.sin(2.9 + i * 0.4) * 1.4], [0.84 + Math.cos(3.1 + i * 0.4) * 1.4, 0.7 + Math.sin(3.1 + i * 0.4) * 1.4]);
    pen.disc(near(look, 24, 0.58), 0.84, 0.66, 0.15);
    waves(pen, light(look, sea, 0.3), light(look, sea, 0.7), 0.7, 0.02, 0.4);
    pen.line(deep(look, hull, 0.4), 0.022, [0.46, 0.76], [0.46, 0.06]);
    pen.line(deep(look, hull, 0.4), 0.018, [0.72, 0.76], [0.72, 0.24]);
    const canvas = (x: number, y: number, w: number, h: number) => {
      const trace = (c: Ctx) => {
        c.moveTo(x - w / 2, y);
        c.lineTo(x + w / 2, y);
        c.quadraticCurveTo(x + w * 0.42, y + h * 0.6, x + w * 0.62, y + h);
        c.quadraticCurveTo(x, y + h * 0.84, x - w * 0.42, y + h);
        c.quadraticCurveTo(x - w * 0.6, y + h * 0.6, x - w / 2, y);
      };
      pen.form(sail, trace, 0.014);
      pen.clip(trace, () => {
        for (let i = 0; i < 3; i++) pen.flat(stripe, x - w * 0.36 + i * w * 0.32, y - 0.05, w * 0.15, h * 1.3);
      });
    };
    canvas(0.46, 0.1, 0.24, 0.17);
    canvas(0.46, 0.3, 0.38, 0.28);
    canvas(0.73, 0.32, 0.22, 0.23);
    pen.poly(sail, [[0.24, 0.62], [0.4, 0.26], [0.36, 0.63]], 0.012);
    pen.facet(stripe, [0.46, 0.06], [0.62, 0.035], [0.46, 0]);
    pen.form(hull, (c) => {
      c.moveTo(0.1, 0.62);
      c.quadraticCurveTo(0.3, 0.72, 0.62, 0.69);
      c.quadraticCurveTo(0.8, 0.66, 0.88, 0.58);
      c.quadraticCurveTo(0.88, 0.86, 0.72, 0.92);
      c.lineTo(0.3, 0.92);
      c.quadraticCurveTo(0.16, 0.84, 0.1, 0.62);
    }, 0.014);
    pen.curve(near(look, 44, 0.66), 0.024, [[0.14, 0.7], [0.4, 0.765], [0.66, 0.75], [0.86, 0.68]]);
    for (const [x, y] of [[0.32, 0.82], [0.46, 0.83], [0.6, 0.825], [0.74, 0.8]]) pen.ball(near(look, 46, 0.8), x, y, 0.024, 0.024, 0, 0.012);
    waves(pen, sea, light(look, sea, 0.6), 0.87, 0.03, 0);
    waves(pen, deep(look, sea, 0.3), light(look, sea, 0.4), 0.95, 0.024, 0.55);
    for (const [x, y, s] of [[0.14, 0.24, 1], [0.24, 0.14, 0.7], [0.9, 0.18, 0.8]]) pen.curve(look.ink, 0.014, [[x - 0.05 * s, y - 0.02 * s], [x - 0.02 * s, y - 0.026 * s], [x, y], [x + 0.02 * s, y - 0.026 * s], [x + 0.05 * s, y - 0.02 * s]]);
  },
  (pen, tint) => { // Grandmother
    const { look } = pen;
    const [paper, skin] = [look.single ? toned(look, tint, 0.62) : near(look, 330, 0.6), look.skins[0]];
    const [hair, knit, dark] = [toned(look, near(look, 220, 0.9), 0.93), look.single ? toned(look, tint, 0.2) : near(look, 165, 0.32), toned(look, near(look, 230, 0.1), 0.06)];
    pen.flat(paper, 0, 0, 1, 1);
    for (let row = 0; row < 7; row++) for (let i = 0; i < 6; i++) {
      const [x, y] = [(i + (row % 2) * 0.5) * 0.19, row * 0.16 + 0.04];
      for (let k = 0; k < 4; k++) pen.disc(light(look, paper, 0.5), x + Math.cos(k * 1.57) * 0.018, y + Math.sin(k * 1.57) * 0.018, 0.015);
      pen.disc(near(look, 46, 0.72), x, y, 0.01);
    }
    pen.ball(hair, 0.5, 0.1, 0.13, 0.105, 0, 0.014);
    for (const r of [0.08, 0.045]) pen.arc(deep(look, hair, 0.34), 0.01, 0.5, 0.1, r, 0.4, 5);
    pen.line(near(look, 6, 0.46), 0.022, [0.34, 0.04], [0.66, 0.15]);
    pen.blob(knit, [[0.06, 1.1], [0.1, 0.86], [0.34, 0.76], [0.66, 0.76], [0.9, 0.86], [0.94, 1.1]], 0.014);
    for (let i = 0; i < 9; i++) for (const y of [0.88, 0.96]) pen.line(light(look, knit, 0.4), 0.012, [0.14 + i * 0.09, y - 0.02], [0.165 + i * 0.09, y + 0.02], [0.19 + i * 0.09, y - 0.02]);
    pen.blob(hair, [[0.5, 0.14], [0.74, 0.2], [0.84, 0.42], [0.78, 0.62], [0.68, 0.6], [0.32, 0.6], [0.22, 0.62], [0.16, 0.42], [0.26, 0.2]], 0.014);
    pen.blob(skin, [[0.5, 0.26], [0.7, 0.32], [0.755, 0.5], [0.7, 0.7], [0.5, 0.815], [0.3, 0.7], [0.245, 0.5], [0.3, 0.32]], 0.012);
    for (const side of [-1, 1]) {
      pen.blob(hair, [[0.5, 0.235], [0.5 + side * 0.2, 0.25], [0.5 + side * 0.3, 0.42], [0.5 + side * 0.19, 0.36]], 0.012);
      pen.disc(lerpColor(skin, look.single ? look.ink : near(look, 6, 0.5), 0.24), 0.5 + side * 0.17, 0.6, 0.055, 0.045);
      pen.curve(deep(look, hair, 0.3), 0.016, [[0.5 + side * 0.06, 0.405], [0.5 + side * 0.12, 0.38], [0.5 + side * 0.18, 0.4]]);
      pen.ball(lerpColor(near(look, 200, 0.8), look.pale, 0.25), 0.5 + side * 0.12, 0.48, 0.085, 0.076, 0, 0.026);
      pen.curve(dark, 0.018, [[0.5 + side * 0.165, 0.49], [0.5 + side * 0.12, 0.462], [0.5 + side * 0.075, 0.49]]);
      pen.line(dark, 0.014, [0.5 + side * 0.205, 0.47], [0.5 + side * 0.26, 0.45]);
      pen.disc(near(look, 46, 0.7), 0.5 + side * 0.265, 0.62, 0.02, 0.026);
    }
    pen.line(dark, 0.014, [0.465, 0.47], [0.5, 0.455], [0.535, 0.47]);
    pen.curve(deep(look, skin, 0.4), 0.014, [[0.51, 0.5], [0.535, 0.57], [0.49, 0.585]]);
    pen.curve(near(look, 4, 0.34), 0.024, [[0.4, 0.665], [0.5, 0.71], [0.6, 0.665]]);
    for (let i = 0; i < 7; i++) pen.ball(look.pale, 0.35 + i * 0.05, 0.82 + Math.sin((i / 6) * Math.PI) * 0.05, 0.024, 0.024, 0, 0.01);
  },
  (pen, tint) => { // An owl at night
    const { look } = pen;
    const [night, coat, dark] = [look.single ? toned(look, tint, 0.14) : near(look, 230, 0.16), near(look, 28, 0.36), toned(look, near(look, 230, 0.04), 0.04)];
    const cream = near(look, 42, 0.86);
    pen.flat(night, 0, 0, 1, 1);
    pen.disc(near(look, 48, 0.9), 0.52, 0.38, 0.42);
    for (const [x, y, r] of [[0.26, 0.24, 0.05], [0.8, 0.5, 0.06], [0.7, 0.14, 0.035]]) pen.disc(near(look, 48, 0.76), x, y, r);
    for (const [x, y] of [[0.05, 0.1], [0.1, 0.62], [0.95, 0.08], [0.93, 0.74], [0.04, 0.36]]) pen.disc(cream, x, y, 0.014);
    pen.limb(near(look, 24, 0.14), [[-0.1, 0.9], [0.4, 0.86], [1.1, 0.92]], [0.06, 0.045, 0.035], 0.01);
    for (const [x, y, turn] of [[0.12, 0.86, -0.9], [0.06, 0.94, 0.6], [0.88, 0.86, -2], [0.94, 0.95, 1.2]]) leaf(pen, near(look, 130, 0.36), x, y, 0.2, turn);
    for (const side of [-1, 1]) pen.blob(deep(look, coat, 0.25), [[0.5 + side * 0.2, 0.42], [0.5 + side * 0.36, 0.52], [0.5 + side * 0.33, 0.74], [0.5 + side * 0.2, 0.92], [0.5 + side * 0.14, 0.7]], 0.014);
    pen.form(coat, (c) => {
      c.moveTo(0.2, 0.1);
      c.quadraticCurveTo(0.36, 0.2, 0.5, 0.18);
      c.quadraticCurveTo(0.64, 0.2, 0.8, 0.1);
      c.bezierCurveTo(0.84, 0.36, 0.82, 0.64, 0.68, 0.84);
      c.quadraticCurveTo(0.5, 0.94, 0.32, 0.84);
      c.bezierCurveTo(0.18, 0.64, 0.16, 0.36, 0.2, 0.1);
    }, 0.014);
    pen.disc(cream, 0.5, 0.7, 0.19, 0.17);
    for (let row = 0; row < 3; row++) for (let i = 0; i < 4 - (row % 2); i++) pen.arc(coat, 0.018, 0.38 + (i + (row % 2) * 0.5) * 0.08, 0.6 + row * 0.08, 0.032, 0.1, Math.PI - 0.1);
    for (const side of [-1, 1]) {
      pen.ball(cream, 0.5 + side * 0.14, 0.36, 0.145, 0.145, 0, 0.014);
      for (let i = 0; i < 10; i++) pen.line(coat, 0.01, [0.5 + side * 0.14 + Math.cos(i * 0.628) * 0.1, 0.36 + Math.sin(i * 0.628) * 0.1], [0.5 + side * 0.14 + Math.cos(i * 0.628) * 0.13, 0.36 + Math.sin(i * 0.628) * 0.13]);
      pen.ball(near(look, 40, 0.68), 0.5 + side * 0.14, 0.36, 0.078, 0.078, 0, 0.012);
      pen.disc(dark, 0.5 + side * 0.13, 0.36, 0.046);
      pen.disc(look.pale, 0.5 + side * 0.13 - 0.016, 0.342, 0.014);
      for (const dx of [-0.03, 0, 0.03]) pen.ball(near(look, 40, 0.6), 0.5 + side * 0.09 + dx, 0.875, 0.016, 0.03, 0, 0.01);
    }
    pen.poly(near(look, 32, 0.54), [[0.45, 0.42], [0.55, 0.42], [0.5, 0.54]], 0.012);
  },
  (pen, tint) => { // A whale
    const { look } = pen;
    const sky = look.single ? toned(look, tint, 0.86) : near(look, 195, 0.8);
    const [skin, belly, sea] = [near(look, 222, 0.24), near(look, 40, 0.93), near(look, 180, 0.46)];
    pen.flat(sky, 0, 0, 1, 1);
    cloud(pen, light(look, sky, 0.7), 0.76, 0.12, 0.06);
    cloud(pen, light(look, sky, 0.7), 0.16, 0.24, 0.05);
    waves(pen, light(look, sea, 0.35), light(look, sea, 0.8), 0.56, 0.02, 0.2);
    for (const side of [-1, 1]) {
      pen.limb(light(look, near(look, 205, 0.8), 0.4), [[0.34, 0.36], [0.34 + side * 0.03, 0.18], [0.34 + side * 0.13, 0.1], [0.34 + side * 0.18, 0.2]], [0.014, 0.028, 0.032, 0.012], 0.01);
      pen.disc(light(look, near(look, 205, 0.8), 0.4), 0.34 + side * 0.2, 0.27, 0.018, 0.026);
    }
    pen.form(skin, (c) => {
      c.moveTo(0.04, 0.62);
      c.bezierCurveTo(0.04, 0.36, 0.3, 0.32, 0.46, 0.38);
      c.bezierCurveTo(0.64, 0.45, 0.74, 0.62, 0.82, 0.42);
      c.bezierCurveTo(0.72, 0.4, 0.68, 0.28, 0.7, 0.22);
      c.bezierCurveTo(0.8, 0.22, 0.86, 0.3, 0.86, 0.32);
      c.bezierCurveTo(0.88, 0.24, 0.94, 0.2, 1.01, 0.22);
      c.bezierCurveTo(1.02, 0.32, 0.96, 0.4, 0.9, 0.43);
      c.bezierCurveTo(0.92, 0.7, 0.76, 0.9, 0.44, 0.9);
      c.bezierCurveTo(0.16, 0.9, 0.04, 0.78, 0.04, 0.62);
    }, 0.014);
    pen.form(belly, (c) => {
      c.moveTo(0.05, 0.68);
      c.bezierCurveTo(0.24, 0.74, 0.4, 0.68, 0.56, 0.78);
      c.bezierCurveTo(0.6, 0.84, 0.5, 0.89, 0.42, 0.89);
      c.bezierCurveTo(0.18, 0.89, 0.07, 0.8, 0.05, 0.68);
    }, 0);
    for (const dy of [0.04, 0.09, 0.14]) pen.curve(deep(look, belly, 0.35), 0.01, [[0.1 + dy * 0.4, 0.7 + dy], [0.3, 0.71 + dy], [0.5, 0.745 + dy * 0.9]]);
    pen.disc(look.pale, 0.24, 0.585, 0.034);
    pen.disc(look.ink, 0.235, 0.59, 0.02);
    pen.curve(look.pale, 0.012, [[0.06, 0.67], [0.18, 0.69], [0.28, 0.65]]);
    pen.blob(deep(look, skin, 0.3), [[0.4, 0.7], [0.5, 0.72], [0.6, 0.92], [0.44, 0.86]], 0.012);
    for (const [x, y] of [[0.3, 0.44], [0.38, 0.42], [0.36, 0.49], [0.52, 0.5]]) pen.disc(light(look, skin, 0.3), x, y, 0.014);
    waves(pen, sea, light(look, sea, 0.8), 0.82, 0.03, 0.6);
    waves(pen, deep(look, sea, 0.3), light(look, sea, 0.5), 0.92, 0.026, 0.1);
    pen.poly(near(look, 6, 0.42), [[0.76, 0.78], [0.96, 0.78], [0.92, 0.85], [0.8, 0.85]], 0.012);
    pen.poly(look.pale, [[0.86, 0.6], [0.86, 0.76], [0.96, 0.76]], 0.012);
  },
  (pen, tint) => { // Balloons
    const { look } = pen;
    const sky = look.single ? toned(look, tint, 0.8) : near(look, 24, 0.82);
    pen.flat(sky, 0, 0, 1, 1);
    pen.disc(light(look, sky, 0.6), 0.86, 0.5, 0.17);
    cloud(pen, light(look, sky, 0.75), 0.12, 0.5, 0.06);
    cloud(pen, light(look, sky, 0.75), 0.7, 0.08, 0.05);
    pen.blob(near(look, 260, 0.46), [[-0.2, 1.1], [0.02, 0.7], [0.24, 0.6], [0.5, 0.74], [0.8, 0.58], [1.2, 0.76], [1.2, 1.1]], 0);
    pen.blob(near(look, 130, 0.44), [[-0.2, 1.1], [0.1, 0.8], [0.44, 0.84], [0.7, 0.76], [1.2, 0.9], [1.2, 1.1]], 0);
    pen.blob(near(look, 130, 0.28), [[-0.2, 1.2], [0.2, 0.94], [0.6, 0.9], [1.2, 1], [1.2, 1.2]], 0);
    for (const x of [0.1, 0.2, 0.62, 0.72, 0.88]) pen.poly(near(look, 150, 0.18), [[x - 0.04, 0.95], [x, 0.8], [x + 0.04, 0.95]], 0.01);
    const balloon = (x: number, y: number, r: number, hues: readonly string[]) => {
      for (const side of [-1, 1]) pen.line(look.ink, 0.01, [x + side * r * 0.36, y + r], [x + side * r * 0.2, y + r * 1.5]);
      const trace = (c: Ctx) => {
        c.moveTo(x, y - r);
        c.bezierCurveTo(x + r * 1.36, y - r, x + r * 1.1, y + r * 0.44, x + r * 0.3, y + r * 1.12);
        c.lineTo(x - r * 0.3, y + r * 1.12);
        c.bezierCurveTo(x - r * 1.1, y + r * 0.44, x - r * 1.36, y - r, x, y - r);
      };
      pen.form(hues[0], trace, 0.014);
      pen.clip(trace, () => {
        for (const [w, i] of [[0.72, 1], [0.4, 2], [0.13, 1]]) pen.form(hues[i], (c) => c.ellipse(x, y, r * w, r * 1.6, 0, 0, TAU), 0);
        pen.disc(withAlpha(look.pale, 0.35), x - r * 0.5, y - r * 0.44, r * 0.18, r * 0.3, 0.5);
      });
      pen.box(near(look, 34, 0.42), x - r * 0.24, y + r * 1.46, r * 0.48, r * 0.34, r * 0.06, 0.012);
    };
    balloon(0.4, 0.33, 0.27, [near(look, 6, 0.42), near(look, 44, 0.84), near(look, 200, 0.38)]);
    balloon(0.83, 0.34, 0.11, [near(look, 200, 0.4), look.pale, near(look, 44, 0.66)]);
    balloon(0.1, 0.18, 0.075, [near(look, 280, 0.38), near(look, 44, 0.8), near(look, 6, 0.46)]);
    pen.disc(look.ink, 0.38, 0.7, 0.026, 0.026);
    pen.disc(look.ink, 0.44, 0.7, 0.022, 0.022);
  },
  (pen, tint) => { // A parrot
    const { look } = pen;
    const back = look.single ? toned(look, tint, 0.76) : near(look, 48, 0.82);
    const [red, blue, gold, dark] = [near(look, 4, 0.42), near(look, 215, 0.32), near(look, 46, 0.76), toned(look, near(look, 230, 0.05), 0.05)];
    pen.flat(back, 0, 0, 1, 1);
    pen.disc(light(look, back, 0.55), 0.5, 0.42, 0.44);
    for (const [x, y, long, turn] of [[-0.05, 0.12, 0.36, 0.5], [-0.04, 0.48, 0.34, 0.1], [1.05, 0.14, 0.4, 2.6], [1.04, 0.55, 0.36, 3], [0.98, 0.9, 0.36, 3.8], [0.02, 0.96, 0.34, -0.7], [0.36, -0.04, 0.24, 1.2]]) leaf(pen, near(look, 130, 0.36), x, y, long, turn);
    for (const [dx, color] of [[0.07, blue], [0, gold], [-0.05, red]] as const) pen.limb(color, [[0.52, 0.7], [0.56 + dx * 0.4, 0.88], [0.58 + dx, 1.12]], [0.05, 0.045, 0.035], 0.012);
    pen.limb(near(look, 24, 0.26), [[-0.1, 0.8], [0.5, 0.78], [1.1, 0.84]], [0.034, 0.03, 0.036], 0.012);
    pen.blob(red, [[0.42, 0.06], [0.6, 0.1], [0.68, 0.28], [0.74, 0.5], [0.66, 0.74], [0.5, 0.82], [0.36, 0.7], [0.3, 0.46], [0.27, 0.26], [0.3, 0.12]], 0.014);
    pen.blob(gold, [[0.52, 0.34], [0.7, 0.36], [0.78, 0.56], [0.68, 0.78], [0.56, 0.64]], 0.014);
    pen.blob(blue, [[0.58, 0.48], [0.76, 0.46], [0.82, 0.68], [0.76, 0.9], [0.64, 0.76]], 0.014);
    for (const [y, dx] of [[0.56, 0], [0.64, 0.02], [0.72, 0.03]]) pen.curve(light(look, blue, 0.4), 0.014, [[0.64 + dx, y], [0.7 + dx, y + 0.03], [0.76 + dx, y]]);
    pen.disc(look.pale, 0.42, 0.22, 0.09, 0.085);
    pen.disc(dark, 0.42, 0.21, 0.032);
    pen.disc(look.pale, 0.41, 0.2, 0.01);
    for (const y of [0.255, 0.28]) pen.line(red, 0.009, [0.37, y], [0.46, y]);
    pen.blob(gold, [[0.34, 0.15], [0.22, 0.18], [0.16, 0.3], [0.2, 0.4], [0.26, 0.32], [0.34, 0.3]], 0.014);
    pen.blob(dark, [[0.27, 0.33], [0.34, 0.31], [0.33, 0.4], [0.26, 0.39]], 0);
    for (const x of [0.42, 0.52]) for (const dx of [-0.018, 0.018]) pen.ball(deep(look, gold, 0.3), x + dx, 0.79, 0.016, 0.034, 0, 0.01);
  },
  (pen, tint) => { // A steam engine
    const { look } = pen;
    const sky = look.single ? toned(look, tint, 0.68) : near(look, 40, 0.78);
    const [body, trim, dark] = [look.single ? toned(look, tint, 0.24) : near(look, 150, 0.3), near(look, 4, 0.42), toned(look, near(look, 230, 0.06), 0.06)];
    pen.flat(sky, 0, 0, 1, 1);
    pen.blob(near(look, 260, 0.52), [[-0.2, 1], [0.04, 0.56], [0.24, 0.42], [0.46, 0.62], [0.7, 0.4], [1.2, 0.64], [1.2, 1]], 0);
    for (const [x, y, r] of [[0.26, 0.25, 0.08], [0.38, 0.14, 0.1], [0.56, 0.1, 0.12], [0.76, 0.12, 0.13], [0.95, 0.09, 0.13]]) pen.ball(light(look, sky, 0.7), x, y, r, r * 0.86, 0, 0.012);
    for (const [x, y, r] of [[0.4, 0.16, 0.07], [0.58, 0.12, 0.09], [0.78, 0.14, 0.1]]) pen.disc(look.pale, x, y, r, r * 0.8);
    pen.flat(near(look, 130, 0.38), 0, 0.84, 1, 0.16);
    for (let i = 0; i < 8; i++) pen.flat(near(look, 26, 0.24), 0.02 + i * 0.13, 0.89, 0.07, 0.06);
    pen.flat(dark, 0, 0.865, 1, 0.024);
    pen.poly(dark, [[0.2, 0.42], [0.32, 0.42], [0.29, 0.33], [0.34, 0.27], [0.18, 0.27], [0.23, 0.33]], 0.01);
    pen.form(trim, (c) => {
      c.arc(0.46, 0.44, 0.06, Math.PI, TAU);
      c.closePath();
    }, 0.012);
    pen.box(body, 0.14, 0.42, 0.5, 0.26, 0.04, 0.014);
    for (const x of [0.24, 0.38, 0.52]) pen.flat(near(look, 46, 0.72), x, 0.42, 0.022, 0.26);
    pen.box(near(look, 46, 0.76), 0.09, 0.46, 0.07, 0.18, 0.02, 0.012);
    pen.disc(look.pale, 0.12, 0.38, 0.04);
    pen.stroke(dark, 0.012, (c) => c.arc(0.12, 0.38, 0.04, 0, TAU));
    pen.box(trim, 0.6, 0.27, 0.32, 0.43, 0.02, 0.014);
    pen.box(body, 0.56, 0.22, 0.4, 0.07, 0.03, 0.014);
    pen.box(lerpColor(near(look, 200, 0.8), look.pale, 0.2), 0.66, 0.34, 0.2, 0.15, 0.02, 0.014);
    pen.disc(look.skins[0], 0.75, 0.43, 0.045);
    pen.form(dark, (c) => {
      c.arc(0.75, 0.415, 0.05, Math.PI, TAU);
      c.closePath();
    }, 0);
    pen.box(dark, 0.1, 0.68, 0.82, 0.05, 0.01, 0.01);
    pen.poly(trim, [[0.12, 0.7], [0.02, 0.85], [0.18, 0.85]], 0.012);
    for (const [x, r] of [[0.28, 0.085], [0.48, 0.085], [0.76, 0.12]]) {
      pen.ball(trim, x, 0.86 - r, r, r, 0, 0.022);
      for (let i = 0; i < 4; i++) pen.line(near(look, 46, 0.78), 0.014, [x - Math.cos(i * 0.785) * r * 0.8, 0.86 - r - Math.sin(i * 0.785) * r * 0.8], [x + Math.cos(i * 0.785) * r * 0.8, 0.86 - r + Math.sin(i * 0.785) * r * 0.8]);
      pen.disc(dark, x, 0.86 - r, r * 0.26);
    }
    pen.line(near(look, 46, 0.86), 0.024, [0.28, 0.8], [0.48, 0.8], [0.76, 0.77]);
  },
  (pen, tint) => { // A cat in the window
    const { look } = pen;
    const wall = look.single ? toned(look, tint, 0.54) : near(look, 12, 0.5);
    const [fur, white, dark] = [look.single ? toned(look, tint, 0.12) : near(look, 226, 0.14), look.pale, look.ink];
    const sky = near(look, 200, 0.76);
    pen.flat(wall, 0, 0, 1, 1);
    for (let row = 0; row < 11; row++) {
      pen.flat(light(look, wall, 0.35), 0, row * 0.092, 1, 0.01);
      for (let i = 0; i < 6; i++) pen.flat(light(look, wall, 0.35), (i + (row % 2) * 0.5) * 0.2, row * 0.092, 0.01, 0.092);
    }
    pen.box(white, 0.12, 0.06, 0.76, 0.76, 0.02, 0.014);
    pen.flat(sky, 0.17, 0.11, 0.66, 0.66);
    pen.disc(near(look, 48, 0.88), 0.7, 0.24, 0.09);
    cloud(pen, light(look, sky, 0.7), 0.34, 0.24, 0.05);
    pen.flat(white, 0.48, 0.11, 0.04, 0.66);
    pen.flat(white, 0.17, 0.38, 0.66, 0.035);
    for (const side of [-1, 1]) pen.blob(near(look, 46, 0.76), [[0.5 + side * 0.36, 0.06], [0.5 + side * 0.14, 0.08], [0.5 + side * 0.2, 0.3], [0.5 + side * 0.34, 0.5], [0.5 + side * 0.37, 0.3]], 0.012);
    pen.limb(fur, [[0.52, 0.76], [0.74, 0.76], [0.78, 0.9], [0.7, 0.96]], [0.05, 0.04, 0.034, 0.024], 0.014);
    pen.blob(fur, [[0.36, 0.42], [0.54, 0.46], [0.66, 0.62], [0.62, 0.8], [0.3, 0.8], [0.28, 0.6]], 0.014);
    pen.blob(fur, [[0.22, 0.2], [0.34, 0.27], [0.46, 0.27], [0.58, 0.2], [0.59, 0.42], [0.5, 0.53], [0.3, 0.53], [0.21, 0.42]], 0.014);
    for (const side of [-1, 1]) {
      pen.facet(near(look, 350, 0.7), [0.4 + side * 0.16, 0.24], [0.4 + side * 0.09, 0.285], [0.4 + side * 0.16, 0.32]);
      pen.ball(near(look, 80, 0.84), 0.4 + side * 0.085, 0.39, 0.038, 0.042, 0, 0.01);
      pen.disc(dark, 0.4 + side * 0.085, 0.39, 0.013, 0.034);
      for (const y of [0.45, 0.475]) pen.line(white, 0.007, [0.4 + side * 0.07, y], [0.4 + side * 0.25, y + (y - 0.46) * 2]);
    }
    pen.facet(near(look, 350, 0.7), [0.375, 0.435], [0.425, 0.435], [0.4, 0.465]);
    pen.blob(white, [[0.35, 0.56], [0.46, 0.56], [0.45, 0.72], [0.36, 0.72]], 0);
    pen.box(white, 0.06, 0.79, 0.88, 0.06, 0.02, 0.014);
    pen.box(near(look, 20, 0.36), 0.7, 0.66, 0.15, 0.13, 0.01, 0.012);
    for (const [x, y] of [[0.72, 0.58], [0.78, 0.53], [0.84, 0.6]]) {
      pen.line(near(look, 130, 0.3), 0.014, [0.775, 0.66], [x, y]);
      for (let k = 0; k < 5; k++) pen.disc(near(look, 330, 0.7), x + Math.cos(k * 1.257) * 0.028, y + Math.sin(k * 1.257) * 0.028, 0.02);
      pen.disc(near(look, 46, 0.76), x, y, 0.017);
    }
  },
];

// ── A tray of tiles that can only be pushed ─────────

/** Leaves out what lies outside a window or is too small to see, because a tile shows only a small part of its picture. */
class WindowPen extends Pen {
  constructor(
    base: Pen,
    readonly view: readonly [number, number, number, number],
  ) {
    super(base.ctx, base.look, base.pixel, base.rim, base.flatColor);
  }
  private misses(x0: number, y0: number, x1: number, y1: number, more = 0.03) {
    const [left, top, right, bottom] = this.view;
    if (Math.max(x1 - x0, y1 - y0) * this.pixel < 2.4) return true;
    return x1 + more < left || x0 - more > right || y1 + more < top || y0 - more > bottom;
  }
  private missesAll(points: readonly Dot[], more = 0.05) {
    const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
    return this.misses(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), more);
  }
  override at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    if (!this.misses(x - size, y - size, x + size, y + size)) super.at(x, y, size, draw, turn, mirror, rim);
  }
  override box(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    if (!this.misses(x, y, x + w, y + h)) super.box(color, x, y, w, h, r, rim);
  }
  override poly(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    if (!this.missesAll(points)) super.poly(color, points, rim);
  }
  override blob(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    if (!this.missesAll(points, 0.12)) super.blob(color, points, rim);
  }
  override ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    const r = Math.max(rx, ry);
    if (!this.misses(x - r, y - r, x + r, y + r)) super.ball(color, x, y, rx, ry, turn, rim);
  }
  override limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    if (!this.missesAll(points, 0.12)) super.limb(color, points, widths, rim);
  }
  override line(color: string, width: number, ...points: Dot[]) {
    if (!this.missesAll(points)) super.line(color, width, ...points);
  }
  override curve(color: string, width: number, points: readonly Dot[], closed = false) {
    if (!this.missesAll(points)) super.curve(color, width, points, closed);
  }
  override arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    if (!this.misses(x - r, y - r, x + r, y + r)) super.arc(color, width, x, y, r, from, to);
  }
}

interface Board {
  side: number;
  /** For each field the tile that lies there, or -1 for the free one */
  tiles: number[];
  free: number;
  /** The neighbour that is on its way into the free field, and how far it has come */
  moving: number;
  progress: number;
}

/** Starts solved and only makes legal moves, so every tray can be solved again. */
function shuffled(rand: Rand, side: number, moves: number): Board {
  const tiles = Array.from({ length: side * side }, (_, i) => i);
  const corner = pick([side * side - 1, side * side - 1, 0, side - 1], rand());
  tiles[corner] = -1;
  const neighbours = (field: number) => [
    ...(field % side > 0 ? [field - 1] : []),
    ...(field % side < side - 1 ? [field + 1] : []),
    ...(field >= side ? [field - side] : []),
    ...(field < side * (side - 1) ? [field + side] : []),
  ];
  let [free, last] = [corner, -1];
  for (let i = 0; i < moves; i++) {
    const next = pick(neighbours(free).filter((field) => field !== last), rand());
    tiles[free] = tiles[next];
    tiles[next] = -1;
    [free, last] = [next, free];
  }
  // Workers push sideways when they can
  const level = neighbours(free).filter((field) => Math.floor(field / side) === Math.floor(free / side));
  const moving = pick(rand() < 0.75 ? level : neighbours(free), rand());
  return { side, tiles, free, moving, progress: 0.1 + rand() * 0.28 };
}

const hardHat = (color: string) => (head: Pen) => {
  const { look } = head;
  const feature = look.ink;
  head.disc(feature, 0.28, 0.06, 0.1, 0.13);
  head.disc(feature, 0.72, 0.06, 0.09, 0.13);
  head.stroke(feature, 0.1, (c) => {
    c.moveTo(0.3, 0.5);
    c.quadraticCurveTo(0.55, 0.7, 0.76, 0.46);
  });
  head.form(color, (c) => {
    c.moveTo(-1.12, -0.3);
    c.bezierCurveTo(-1.1, -1.5, 1.02, -1.5, 1.04, -0.34);
    c.closePath();
  });
  head.box(color, -1.2, -0.44, 2.75, 0.24, 0.12);
  head.box(light(look, color, 0.4), -0.2, -1.32, 0.36, 0.86, 0.16, 0.06);
};

const PUSH: Pose = { hip: [-0.1, -0.4], neck: [0.1, -0.68], hands: [[0.34, -0.66], [0.36, -0.54]], feet: [[-0.34, 0], [-0.04, 0]], nod: -0.3 };
const PULL: Pose = { hip: [-0.16, -0.36], neck: [-0.24, -0.68], hands: [[0.12, -0.56], [0.02, -0.54]], feet: [[0.02, 0], [0.18, 0]], nod: 0.15 };
const LIFT: Pose = { hip: [0, -0.4], neck: [0, -0.7], hands: [[0.12, -0.99], [-0.13, -0.99]], feet: [[-0.1, 0], [0.1, 0]], nod: -0.3, arms: [1, -1] };
const RIDE: Pose = { hip: [0, -0.45], neck: [0, -0.77], hands: [[0.05, -0.99], [0.2, -0.56]], feet: [[-0.07, 0], [0.07, 0]], nod: -0.25 };

/** The tray with its picture. The outer size is one plus the frame on both sides, the lower edge is at y = 0. */
function drawBoard(pen: Pen, board: Board, picture: Picture, tint: string, frame: string, worker?: { wear: Outfit; hat: string }) {
  const { look } = pen;
  const { side, tiles, free, moving, progress } = board;
  const edge = 0.055;
  const step = 1 / side;
  const [left, top] = [-0.5, -1 - edge];
  // A tray of plastic with a dark floor and tracks
  pen.box(frame, left - edge, top - edge, 1 + edge * 2, 1 + edge * 2, 0.06, 0.014);
  pen.stroke(light(look, frame, 0.5), 0.012, (c) => {
    c.moveTo(left - edge * 0.6, -edge);
    c.lineTo(left - edge * 0.6, top - edge * 0.2);
    c.quadraticCurveTo(left - edge * 0.6, top - edge * 0.6, left - edge * 0.2, top - edge * 0.6);
    c.lineTo(left + 1, top - edge * 0.6);
  });
  pen.flat(deep(look, frame, 0.35), left - edge * 0.8, -edge * 0.5, 1 + edge * 1.6, edge * 0.36, edge * 0.18);
  const floor = deep(look, frame, 0.66);
  pen.box(floor, left - 0.008, top - 0.008, 1.016, 1.016, 0.03, 0.012);
  const at = (field: number): Dot => [left + (field % side) * step, top + Math.floor(field / side) * step];
  const [fx, fy] = at(free);
  for (let i = 0; i <= 3; i++) {
    pen.flat(deep(look, floor, 0.35), fx, fy + step * (0.14 + i * 0.24), step, step * 0.05);
    pen.flat(light(look, floor, 0.16), fx, fy + step * (0.19 + i * 0.24), step, step * 0.02);
  }
  const [mx, my] = at(moving);
  const slide: Dot = [(fx - mx) * progress, (fy - my) * progress];
  const gap = step * 0.018;
  tiles.forEach((tile, field) => {
    if (tile < 0) return;
    const [x, y] = field === moving ? [mx + slide[0], my + slide[1]] : at(field);
    const [w, r] = [step - gap * 2, step * 0.11];
    const outline = (dx: number, dy: number) => (c: Ctx) => c.roundRect(x + gap + dx, y + gap + dy, w, w, r);
    pen.form(withAlpha(look.ink, 0.5), outline(step * 0.02, step * 0.035), 0);
    pen.form(look.ink, outline(0, 0), step * 0.022, deep(look, frame, 0.8));
    pen.clip(outline(0, 0), () => {
      pen.at(x - (tile % side) * step, y - Math.floor(tile / side) * step, 1, (plane) => {
        const [u, v] = [(tile % side) * step, Math.floor(tile / side) * step];
        picture(new WindowPen(plane, [u, v, u + step, v + step]), tint);
      });
      // Edges in the light and in the shade
      const b = step * 0.05;
      pen.stroke(withAlpha(look.ink, 0.42), b * 1.5, (c) => {
        c.moveTo(x + gap + r * 0.3, y + gap + w);
        c.lineTo(x + gap + w - r * 0.5, y + gap + w);
        c.quadraticCurveTo(x + gap + w, y + gap + w, x + gap + w, y + gap + w - r * 0.5);
        c.lineTo(x + gap + w, y + gap + r * 0.3);
      });
      pen.stroke(withAlpha(look.pale, 0.62), b * 1.3, (c) => {
        c.moveTo(x + gap, y + gap + w - r);
        c.lineTo(x + gap, y + gap + r);
        c.quadraticCurveTo(x + gap, y + gap, x + gap + r, y + gap);
        c.lineTo(x + gap + w - r, y + gap);
      });
    });
  });
  // Somebody in the free field
  if (!worker) return;
  const level = slide[1] === 0;
  const size = step * (level ? 0.84 : slide[1] < 0 ? 0.8 - progress * 0.7 : 0.8);
  const toRight = mx > fx;
  const ground = fy + step - (slide[1] < 0 ? 0 : 0);
  const lifted = slide[1] < 0 ? -progress * step : 0;
  const face = hardHat(worker.hat);
  if (level) {
    const wall = toRight ? fx + step * (1 - progress) : fx + step * progress;
    const dir = toRight ? 1 : -1;
    if (progress > 0.22) pen.at(wall - dir * size * 0.42, ground, size, (body) => drawPerson(body, worker.wear, PUSH, face), 0, !toRight, 0.02);
    else {
      const [px, py] = [wall - dir * step * 0.5, ground];
      pen.line(look.ink, step * 0.05, [wall, py - size * 0.56], [px - dir * size * 0.1, py - size * 0.53], [px - dir * size * 0.3, py - size * 0.2]);
      pen.line(near(look, 42, 0.8), step * 0.028, [wall, py - size * 0.56], [px - dir * size * 0.1, py - size * 0.53], [px - dir * size * 0.3, py - size * 0.2]);
      pen.at(px, py, size, (body) => drawPerson(body, worker.wear, PULL, face), 0, !toRight, 0.02);
    }
  } else if (my < fy) pen.at(fx + step * 0.5, ground, step * (1 - progress) * 0.99, (body) => drawPerson(body, worker.wear, LIFT, face), 0, false, 0.02);
  else {
    pen.line(look.ink, step * 0.045, [fx + step * 0.54, fy], [fx + step * 0.54, ground + lifted - size * 0.5]);
    pen.at(fx + step * 0.5, ground + lifted, step * (1 - progress) * 0.9, (body) => drawPerson(body, worker.wear, RIDE, face), 0, false, 0.02);
  }
}

// ── The rest of the crew ─────────

interface Crew {
  wear: Outfit;
  hat: string;
  tint: string;
}

const ladder = (pen: Pen, color: string, foot: Dot, head: Dot, w: number) => {
  const a = Math.atan2(head[1] - foot[1], head[0] - foot[0]);
  const [nx, ny] = [Math.sin(a) * w, -Math.cos(a) * w];
  const count = Math.round(Math.hypot(head[0] - foot[0], head[1] - foot[1]) / 0.05);
  for (const [tone, more] of [[deep(pen.look, color, 0.7), 0.009], [color, 0]] as const) {
    for (let i = 1; i < count; i++) {
      const [x, y] = between(foot, head, i / count);
      pen.line(tone, 0.009 + more, [x - nx, y - ny], [x + nx, y + ny]);
    }
    for (const side of [-1, 1]) pen.line(tone, 0.013 + more, [foot[0] + nx * side, foot[1] + ny * side], [head[0] + nx * side, head[1] + ny * side]);
  }
};

/** People on top of a tray, about one unit tall */
const ON_TOP: readonly ((pen: Pen, crew: Crew, picture: Picture) => void)[] = [
  (pen, { wear, hat, tint }, picture) => { // Holds the plan: what it should look like
    drawPerson(pen, wear, { hip: [-0.05, -0.45], neck: [-0.06, -0.77], hands: [[0.24, -0.72], [0.24, -0.46]], feet: [[-0.13, 0], [0.04, 0]], nod: 0.1 }, hardHat(hat));
    pen.at(0.45, -0.58, 0.52, (sheet) => {
      sheet.box(pen.look.pale, -0.56, -0.56, 1.12, 1.12, 0.02, 0.06);
      sheet.clip((c) => c.rect(-0.48, -0.48, 0.96, 0.96), () => sheet.at(-0.48, -0.48, 0.96, (plane) => picture(plane, tint)));
    }, 0.08);
    pen.ball(wear.skin, 0.2, -0.46, 0.034);
  },
  (pen, { wear, hat }) => { // Tells them where to push
    drawPerson(pen, wear, { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[-0.13, -0.5], [0.36, -0.68]], feet: [[-0.1, 0], [0.1, 0]], nod: 0.2 }, hardHat(hat));
    pen.poly(pen.look.brights[0], [[0.18, -0.86], [0.18, -0.78], [0.44, -0.68], [0.5, -0.94]], 0.02);
    for (const [r, a] of [[0.12, 0.5], [0.2, 0.6]]) pen.arc(pen.look.ink, 0.024, 0.46, -0.81, r, -a, a);
  },
  (pen, { wear, hat }) => { // Tea break, legs over the edge
    drawPerson(pen, wear, { hip: [0, -0.05], neck: [-0.02, -0.37], hands: [[0.08, -0.08], [0.2, -0.3]], feet: [[0.17, 0.26], [0.24, 0.24]], legs: [1, 1], nod: -0.1 }, hardHat(hat));
    pen.box(pen.look.pale, 0.19, -0.38, 0.1, 0.11, 0.02);
    pen.curve(pen.look.pale, 0.02, [[0.23, -0.43], [0.26, -0.49], [0.22, -0.54]]);
  },
  (pen, { wear, hat, tint }) => { // A winch with a rope over the edge
    const rope = near(pen.look, 42, 0.8);
    pen.line(pen.look.ink, 0.045, [0.3, -0.36], [0.7, -0.34], [0.7, 0.5]);
    pen.line(rope, 0.022, [0.3, -0.36], [0.7, -0.34], [0.7, 0.5]);
    pen.line(deep(pen.look, tint, 0.5), 0.05, [0.2, 0], [0.32, -0.3], [0.44, 0]);
    pen.ball(tint, 0.32, -0.3, 0.13, 0.13, 0, 0.03);
    pen.line(pen.look.ink, 0.034, [0.32, -0.3], [0.2, -0.46]);
    pen.ball(pen.look.pale, 0.7, -0.34, 0.055, 0.055, 0, 0.03);
    drawPerson(pen, wear, { hip: [-0.16, -0.43], neck: [-0.06, -0.73], hands: [[0.17, -0.44], [0.2, -0.47]], feet: [[-0.28, 0], [-0.04, 0]], nod: 0.15 }, hardHat(hat));
  },
];

const BESIDE: readonly ((pen: Pen, crew: Crew) => void)[] = [
  (pen, { wear, hat }) => { // Scratches their head
    drawPerson(pen, wear, { hip: [-0.02, -0.45], neck: [-0.05, -0.77], hands: [[0.12, -0.44], [-0.12, -0.98]], feet: [[-0.1, 0], [0.08, 0]], nod: -0.3, arms: [1, -1] }, hardHat(hat));
  },
  (pen, { wear, hat, tint }) => { // Brings the oil
    drawPerson(pen, wear, { hip: [0.03, -0.45], neck: [0.07, -0.77], hands: [[-0.1, -0.48], [0.24, -0.5]], feet: [[-0.15, 0], [0.18, 0]], nod: 0.05 }, hardHat(hat));
    pen.poly(tint, [[0.18, -0.46], [0.34, -0.46], [0.38, -0.22], [0.14, -0.22]], 0.02);
    pen.line(pen.look.ink, 0.03, [0.35, -0.38], [0.52, -0.54]);
  },
  (pen, { wear, hat }) => { // A big lever
    pen.line(pen.look.ink, 0.07, [0.02, -0.7], [0.4, -0.04]);
    pen.line(near(pen.look, 210, 0.7), 0.035, [0.02, -0.7], [0.4, -0.04]);
    drawPerson(pen, wear, { hip: [-0.16, -0.43], neck: [-0.13, -0.75], hands: [[0.06, -0.62], [0.02, -0.7]], feet: [[-0.26, 0], [-0.06, 0]], nod: 0.2 }, hardHat(hat));
  },
];

// scheme-mode: semantic — bg for the workshop, foregrounds for trays and pictures
export const slidingPuzzlePictures: PatternGenerator = {
  name: 'sliding-puzzle-pictures',
  displayName: 'Sliding Puzzle Pictures',
  description:
    'Sliding tile puzzles of a tiger, a castle, a ship, a grandmother, an owl and a whale, nearly solved or hopelessly mixed up. Tiny workers in hard hats push the tiles, pull ropes and argue over the plan. One field is always free.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const disorder = getParam(options, paramDefs, 'disorder');
    const workers = getParam(options, paramDefs, 'workers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.54, 96);
    const [slideX, slideY, firstPicture, firstHue, stepRoll] = rolls(forkRand(rand), 5);
    const stride = pick([1, 3, 7, 9], stepRoll);
    const boardAt = forkPlaces(rand);
    const crewAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.006);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.5, 1.17];
    const [offX, offY] = [(slideX - 0.5) * across, 0.52 + (slideY - 0.5) * 0.3];
    const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.3)] : look.brights;
    const wall = night ? toned(look, lerpColor(bg, colors[0], 0.16), 0.1) : bg;
    const line = night ? lerpColor(wall, pale, 0.12) : lerpColor(wall, ink, 0.12);
    const steel = night ? toned(look, lerpColor(bg, near(look, 215, 0.5), 0.4), 0.34) : lerpColor(lerpColor(bg, ink, 0.42), near(look, 215, 0.5), 0.2);
    const hats = [near(look, 46, 0.78), near(look, 46, 0.78), look.pale, near(look, 16, 0.5)];

    pen.flat(wall, -halfX, -halfY, halfX * 2, halfY * 2);
    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const floor = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const reach = halfX + 0.1;
      // Scaffolding behind the trays
      for (let i = Math.floor((-reach - shift) / 0.5) - 1; i * 0.5 + shift < reach + 0.5; i++) {
        const x = shift + i * 0.5;
        pen.line(line, 0.012, [x, floor], [x + 0.5, floor - down]);
        pen.line(line, 0.012, [x + 0.5, floor], [x, floor - down]);
        pen.line(line, 0.024, [x, floor], [x, floor - down]);
      }
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across)];
      const tops: (() => void)[] = [];
      const shade = distinct(wall, [colors[wrap(row, colors.length)], ink, pale], 80);
      for (let i = Math.floor((-reach - shift) / (across / 2)); i * (across / 2) + shift < reach + 0.3; i++) {
        // Lamps over the gaps
        const [x, y] = [shift + (i + 0.02) * (across / 2), floor - down + 0.05];
        const beam = lerpColor(near(look, 48, 0.86), pale, 0.4);
        pen.facet(withAlpha(beam, night ? 0.1 : 0.4), [x - 0.05, y + 0.13], [x + 0.05, y + 0.13], [x + 0.24, floor], [x - 0.24, floor]);
        pen.line(night ? pale : ink, 0.008, [x, y], [x, y + 0.07]);
        pen.disc(beam, x, y + 0.13, 0.034, 0.024);
        pen.form(shade, (c) => {
          c.moveTo(x - 0.075, y + 0.13);
          c.quadraticCurveTo(x - 0.06, y + 0.06, x, y + 0.055);
          c.quadraticCurveTo(x + 0.06, y + 0.06, x + 0.075, y + 0.13);
          c.closePath();
        });
      }
      for (let col = from; col <= to; col++) {
        const [flip, stack, ...lots] = rolls(boardAt(row, col), 11);
        const x0 = shift + col * across;
        const serial = (col + row * 2) * 3;
        const crew = (k: number, ground: string): Crew & { there: number; what: number; where: number } => {
          const [there, what, where, dress, hat, paint] = rolls(crewAt(row, col, k), 6);
          const wear = outfitOf(look, forkRand(() => dress), ground);
          return { there, what, where, wear: { ...wear, skirt: false, style: 7, hat: wear.hair }, hat: distinct(ground, [pick(hats, hat), ...hats], 60), tint: colors[Math.floor(paint * colors.length)] };
        };
        const tray = (k: number, x: number, y: number, side: number, size: number, top: boolean) => {
          const [mixRoll, seedRoll, hue] = lots.slice(k * 3, k * 3 + 3);
          if (Math.abs(x) - size * 0.6 > halfX || y < -halfY || y - size * 1.4 > halfY) return;
          const frame = colors[wrap(serial + k + Math.floor(firstHue * 7) + Math.floor(hue * 2), colors.length)];
          const picture = PICTURES[wrap((serial + k) * stride + Math.floor(firstPicture * PICTURES.length), PICTURES.length)];
          const tint = colors[wrap(serial + k + 2 + Math.floor(firstHue * 7), colors.length)];
          const depth = mixRoll < 0.34 ? 5 : mixRoll < 0.62 ? 18 : 110;
          const board = shuffled(forkRand(() => seedRoll), side, 1 + Math.round(disorder * depth));
          const inner = size / 1.11;
          pen.flat(withAlpha(ink, night ? 0.4 : 0.22), x - size / 2 + 0.03, y - size + 0.035, size, size, 0.05);
          const pusher = crew(k * 3, deep(look, frame, 0.66));
          pen.at(x, y, inner, (plate) => drawBoard(plate, board, picture, tint, toned(look, frame, night ? 0.46 : 0.4), pusher.there < 0.35 + workers * 0.65 ? pusher : undefined), 0, false, 0.008);
          if (!top) return;
          const boss = crew(k * 3 + 1, wall);
          if (boss.there < workers) tops.push(() => pen.at(x + (boss.where - 0.5) * size * 0.56, y - size, 0.2, (body) => ON_TOP[Math.floor(boss.what * ON_TOP.length)](body, boss, picture), 0, boss.where > 0.5, 0.03));
        };
        const big = 0.92 * (0.94 + tileSize * 0.06);
        const xBig = x0 + (flip < 0.5 ? 0.5 : 1);
        const xSmall = x0 + (flip < 0.5 ? 1.24 : 0.26);
        // Feet
        for (const side of [-1, 1]) pen.box(deep(look, steel, 0.4), xBig + side * big * 0.36 - 0.05, floor - 0.03, 0.1, 0.034, 0.008);
        tray(0, xBig, floor - 0.024, tileSize > 1.05 ? 3 : 4, big, true);
        if (stack < 0.55) {
          tray(1, xSmall, floor, 3, 0.44, false);
          tray(2, xSmall + (flip - 0.5) * 0.04, floor - 0.442, 3, 0.4, true);
        } else {
          const helper = crew(7, wall);
          pen.box(near(look, 32, 0.52), xSmall - 0.17, floor - 0.16, 0.34, 0.16, 0.006);
          for (const dy of [0.05, 0.1]) pen.flat(deep(look, near(look, 32, 0.52), 0.35), xSmall - 0.17, floor - 0.16 + dy, 0.34, 0.008);
          tray(1, xSmall, floor - 0.16, 3, 0.5, true);
          if (helper.there < workers) tops.push(() => {
            const dir = xSmall > xBig ? 1 : -1;
            const [foot, head]: [Dot, Dot] = [[xSmall + dir * 0.3, floor], [xSmall + dir * 0.17, floor - 0.6]];
            ladder(pen, near(look, 42, 0.7), foot, head, 0.035);
            const [hx, hy] = between(foot, head, 0.4 + helper.where * 0.25);
            pen.at(hx + dir * 0.012, hy, 0.2, (body) => drawPerson(body, helper.wear, { hip: [-0.02, -0.42], neck: [0.02, -0.74], hands: [[0.2, -0.78], [0.16, -0.6]], feet: [[0.05, -0.12], [0.02, 0]], nod: -0.2, legs: [-1, -1] }, hardHat(helper.hat)), 0, dir > 0, 0.03);
          });
        }
        const walker = crew(8, wall);
        if (walker.there < workers) tops.push(() => pen.at(x0 + (flip < 0.5 ? 1.01 : 0.49), floor + 0.012, 0.21, (body) => BESIDE[Math.floor(walker.what * BESIDE.length)](body, walker), 0, walker.where < 0.5, 0.03));
      }
      pen.flat(steel, -reach, floor + 0.004, reach * 2, 0.05);
      pen.flat(light(look, steel, 0.4), -reach, floor + 0.004, reach * 2, 0.01);
      pen.flat(deep(look, steel, 0.5), -reach, floor + 0.046, reach * 2, 0.012);
      for (let i = Math.floor((-reach - shift) / 0.25) - 1; i * 0.25 + shift < reach; i++) pen.disc(deep(look, steel, 0.45), shift + i * 0.25, floor + 0.03, 0.008);
      for (const draw of tops) draw();
    }
    ctx.restore();
  },
};
