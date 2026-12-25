import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'figureSize', label: 'Figure Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'geometry', label: 'Geometry (light to heavy costumes)', min: 0.7, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stageLight', label: 'Stage Light', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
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
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string, ...points: Dot[]) {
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

// ── Solids, lit from the upper left with hard edges ─────────

function sphere(pen: Pen, color: string, x: number, y: number, r: number) {
  const { look } = pen;
  pen.ball(color, x, y, r);
  if (r * pen.pixel < 2) return;
  pen.clip((c) => c.arc(x, y, r, 0, TAU), () => {
    pen.form(deep(look, color, 0.4), (c) => {
      c.arc(x, y, r * 1.1, 0, TAU);
      c.moveTo(x + r * 0.8, y - r * 0.26);
      c.arc(x - r * 0.26, y - r * 0.26, r * 1.06, TAU, 0, true);
    }, 0);
    pen.disc(light(look, color, 0.6), x - r * 0.4, y - r * 0.42, r * 0.26, r * 0.17, -0.75);
  });
}

/** A cylinder or a cone: half width `a` at `from`, `b` at `to`. `open` shows the round face at one end. */
function tube(pen: Pen, color: string, from: Dot, to: Dot, a: number, b: number, open: -1 | 0 | 1 = 0) {
  const { look } = pen;
  const turn = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const long = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const lit = Math.cos(turn) - Math.sin(turn) > 0 ? -1 : 1;
  pen.at(from[0], from[1], 1, (part) => {
    const outline = (c: Ctx) => {
      c.moveTo(0, -a);
      c.lineTo(long, -b);
      c.ellipse(long, 0, b * 0.3, b, 0, -Math.PI / 2, Math.PI / 2);
      c.lineTo(0, a);
      c.ellipse(0, 0, a * 0.3, a, 0, Math.PI / 2, Math.PI * 1.5);
    };
    part.form(color, outline);
    if (Math.max(a, b) * pen.pixel < 1.5) return;
    part.clip(outline, () => {
      const band = (tone: string, near: number, far: number) =>
        part.facet(tone, [-a * 0.3, near * a * lit], [long + b * 0.3, near * b * lit], [long + b * 0.3, far * b * lit], [-a * 0.3, far * a * lit]);
      band(deep(look, color, 0.2), -0.12, -0.6);
      band(deep(look, color, 0.44), -0.58, -1.1);
      band(light(look, color, 0.55), 0.38, 0.66);
    });
    if (open) {
      const [at, r] = open > 0 ? [long, b] : [0, a];
      part.ball(light(look, color, 0.3), at, 0, r * 0.3, r);
      part.disc(deep(look, color, 0.5), at, 0, r * 0.17, r * 0.62);
    }
  }, turn);
}

/** A flat round plate with an edge, and light in two wedges like on turned metal. */
function plate(pen: Pen, color: string, x: number, y: number, rx: number, ry: number, turn = 0, thick = 0.02) {
  const { look } = pen;
  pen.at(x, y, 1, (part) => {
    part.ball(deep(look, color, 0.45), 0, thick, rx, ry);
    part.ball(color, 0, 0, rx, ry);
    part.clip((c) => c.ellipse(0, 0, rx, ry, 0, 0, TAU), () => {
      for (const [from, tone] of [[2.2, light(look, color, 0.42)], [2.2 + Math.PI, light(look, color, 0.42)], [0.7, deep(look, color, 0.2)], [0.7 + Math.PI, deep(look, color, 0.2)]] as const) {
        part.facet(tone, [0, 0], [Math.cos(from) * rx * 2, Math.sin(from) * ry * 2], [Math.cos(from + 0.62) * rx * 2, Math.sin(from + 0.62) * ry * 2]);
      }
    });
    part.disc(deep(look, color, 0.5), 0, 0, rx * 0.13, ry * 0.13);
  }, turn);
}

/** Half a round hoop: the far half goes behind a body, the near half in front of it. */
function hoop(pen: Pen, color: string, x: number, y: number, rx: number, ry: number, w: number, half: 'far' | 'near', turn = 0) {
  const { ctx, look, pixel } = pen;
  const [from, to] = half === 'far' ? [Math.PI * 0.99, TAU + 0.03] : [-0.03, Math.PI * 1.01];
  const tone = half === 'far' ? deep(look, color, 0.34) : color;
  pen.at(x, y, 1, () => {
    const arc = (paint: string, width: number, shift: number, a = from, b = to) => {
      ctx.strokeStyle = pen.flatColor ?? paint;
      ctx.lineWidth = Math.max(width, 0.8 / pixel);
      ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.ellipse(0, shift, rx, ry, 0, a, b);
      ctx.stroke();
    };
    arc(deep(look, color, 0.72), w + Math.max(pen.rim, 1.2 / pixel), 0);
    arc(tone, w, 0);
    if (pen.flatColor || w * pixel < 3) return;
    if (half === 'near') {
      arc(deep(look, color, 0.36), w * 0.36, w * 0.3);
      arc(light(look, color, 0.6), w * 0.24, -w * 0.18, Math.PI * 0.52, Math.PI * 0.9);
    }
  }, turn);
}

/** A ribbon that winds around an axis, wider and wider. */
function helix(pen: Pen, color: string, from: Dot, to: Dot, a: number, b: number, turns: number, w: number, half: 'far' | 'near') {
  const { look } = pen;
  const axis = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const steps = Math.ceil(turns * 20);
  const runs: Dot[][] = [];
  let run: Dot[] = [];
  let before: Dot | undefined;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const angle = t * turns * TAU + 0.4;
    const r = mix(a, b, t);
    const [side, depth] = [Math.cos(angle) * r, Math.sin(angle) * r * 0.3];
    const point: Dot = [mix(from[0], to[0], t) - Math.sin(axis) * side + Math.cos(axis) * depth, mix(from[1], to[1], t) + Math.cos(axis) * side + Math.sin(axis) * depth];
    if (Math.sin(angle) >= 0 === (half === 'near')) {
      if (run.length === 0 && before) run.push(before);
      run.push(point);
    } else if (run.length > 0) {
      runs.push([...run, point]);
      run = [];
    }
    before = point;
  }
  if (run.length > 1) runs.push(run);
  for (const points of runs) {
    pen.curve(deep(look, color, 0.72), w + pen.rim, points);
    pen.curve(half === 'far' ? deep(look, color, 0.42) : color, w, points);
    if (half === 'near') pen.curve(light(look, color, 0.5), w * 0.26, points.map(([x, y]): Dot => [x, y - w * 0.2]));
  }
}

/** Half a ball with coloured panels, open below. */
function dome(pen: Pen, colors: readonly [string, string], x: number, y: number, r: number, high: number, turn = 0) {
  const { look } = pen;
  pen.at(x, y, 1, (part) => {
    const trace = (c: Ctx) => {
      c.ellipse(0, 0, r, high, 0, Math.PI, TAU);
      c.ellipse(0, 0, r, r * 0.2, 0, 0, Math.PI);
    };
    part.form(colors[0], trace);
    part.clip(trace, () => {
      for (const [i, [near, far]] of ([[-0.72, -0.3], [0.22, 0.68]] as const).entries()) {
        part.form(i ? deep(look, colors[1], 0.24) : colors[1], (c) => {
          c.moveTo(0, -high);
          c.bezierCurveTo(r * near, -high * 0.94, r * near * 1.2, -high * 0.3, r * near * 1.1, r * 0.3);
          c.lineTo(r * far * 1.1, r * 0.3);
          c.bezierCurveTo(r * far * 1.2, -high * 0.3, r * far, -high * 0.94, 0, -high);
        }, 0);
      }
      part.form(withAlpha(deep(look, colors[0], 0.8), 0.32), (c) => {
        c.moveTo(r * 0.3, -high * 1.1);
        c.quadraticCurveTo(r * 0.95, -high * 0.5, r * 0.62, r * 0.4);
        c.lineTo(r * 1.4, r * 0.4);
        c.lineTo(r * 1.4, -high * 1.1);
      }, 0);
      part.disc(withAlpha(look.pale, 0.6), -r * 0.5, -high * 0.66, r * 0.13, high * 0.07, -0.8);
    });
  }, turn);
}

/** Pleated paper: a fan of flat facets around a point. */
function pleats(pen: Pen, colors: readonly [string, string], x: number, y: number, r: number, from: number, to: number, count: number) {
  const { look } = pen;
  pen.form(deep(look, colors[0], 0.5), (c) => {
    c.moveTo(x, y);
    c.arc(x, y, r, from, to);
    c.closePath();
  });
  for (let i = 0; i < count; i++) {
    const [a, b] = [mix(from, to, i / count), mix(from, to, (i + 1) / count)];
    const [near, far] = [i % 2 ? r * 0.95 : r, i % 2 ? r : r * 0.95];
    pen.facet(i % 2 ? deep(look, colors[1], 0.12) : light(look, colors[0], 0.1), [x, y], [x + Math.cos(a) * near, y + Math.sin(a) * near], [x + Math.cos(b) * far, y + Math.sin(b) * far]);
  }
}

// ── Dancers, one unit tall, feet at y = 0 ─────────

interface Stance {
  hip: Dot;
  neck: Dot;
  /** The far one first */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  arms: readonly [number, number];
  legs: readonly [number, number];
}

const STANCES: readonly Stance[] = [
  // On the toes, arms in a crown
  { hip: [0, -0.5], neck: [0, -0.8], hands: [[-0.1, -1.1], [0.1, -1.1]], feet: [[-0.03, 0], [0.03, 0]], arms: [-1, 1], legs: [-1, 1] },
  // One leg far back
  { hip: [-0.02, -0.49], neck: [0.13, -0.74], hands: [[-0.17, -0.92], [0.48, -0.88]], feet: [[-0.49, -0.6], [0, 0]], arms: [-1, 1], legs: [1, -1] },
  // Wide lunge
  { hip: [-0.02, -0.4], neck: [-0.05, -0.71], hands: [[-0.39, -0.64], [0.31, -0.86]], feet: [[-0.38, 0], [0.32, 0]], arms: [1, 1], legs: [-1, -1] },
  // One foot at the other knee
  { hip: [0, -0.5], neck: [-0.02, -0.8], hands: [[-0.36, -0.84], [0.16, -1.1]], feet: [[-0.02, -0.25], [0, 0]], arms: [1, 1], legs: [1, -1] },
  // In the air
  { hip: [0, -0.62], neck: [0.05, -0.92], hands: [[-0.28, -1.05], [0.38, -1.02]], feet: [[-0.47, -0.46], [0.46, -0.5]], arms: [-1, 1], legs: [1, -1] },
  // Long strides
  { hip: [0, -0.485], neck: [0.03, -0.79], hands: [[0.27, -0.66], [-0.26, -0.6]], feet: [[-0.23, -0.04], [0.23, 0]], arms: [-1, -1], legs: [-1, -1] },
  // A kick to the side
  { hip: [-0.04, -0.49], neck: [-0.13, -0.77], hands: [[-0.46, -0.7], [0.14, -1.02]], feet: [[-0.03, 0], [0.44, -0.55]], arms: [1, 1], legs: [-1, -1] },
];

interface Paints {
  a: string;
  b: string;
  c: string;
  mask: string;
  metal: string;
  ink: string;
}

const leanOf = ({ hip, neck }: Stance) => Math.atan2(neck[0] - hip[0], hip[1] - neck[1]);
const kneeOf = ({ hip, feet, legs }: Stance, i: number) => elbow(hip, feet[i], 0.255, 0.255, legs[i]);
const elbowOf = ({ neck, hands, arms }: Stance, i: number) => elbow([neck[0], neck[1] + 0.05], hands[i], 0.185, 0.185, arms[i]);

function drawLeg(pen: Pen, pose: Stance, i: number, thigh: string, shin: string, w = 0.03, shoe = shin) {
  const { hip, feet } = pose;
  const knee = kneeOf(pose, i);
  const turn = Math.atan2(feet[i][1] - knee[1], feet[i][0] - knee[0]);
  const ankle: Dot = [feet[i][0] - Math.cos(turn) * 0.07, feet[i][1] - Math.sin(turn) * 0.07];
  tube(pen, thigh, [hip[0] + (i ? 0.025 : -0.025), hip[1]], knee, w * 1.35, w);
  tube(pen, shin, knee, ankle, w, w * 0.72);
  sphere(pen, thigh, knee[0], knee[1], w * 1.12);
  tube(pen, shoe, between(ankle, feet[i], -0.15), feet[i], w * 0.95, w * 0.18);
}

function drawArm(pen: Pen, pose: Stance, i: number, upper: string, lower: string, w = 0.024, hand = lower) {
  const { neck, hands } = pose;
  const joint = elbowOf(pose, i);
  tube(pen, upper, [neck[0], neck[1] + 0.05], joint, w * 1.2, w);
  tube(pen, lower, joint, hands[i], w, w * 0.75);
  sphere(pen, upper, joint[0], joint[1], w * 1.1);
  sphere(pen, hand, hands[i][0], hands[i][1], w * 1.45);
}

const headOf = (pose: Stance, up = 0.125): Dot => {
  const lean = leanOf(pose) * 0.6;
  return [pose.neck[0] + Math.sin(lean) * up, pose.neck[1] - Math.cos(lean) * up];
};

/** A mask made of a ball: one half in colour, a straight nose, small eyes. */
function drawMask(pen: Pen, { mask, ink }: Paints, x: number, y: number, r: number, half: string, turn = 0) {
  sphere(pen, mask, x, y, r);
  pen.at(x, y, r, (head) => {
    head.form(half, (c) => {
      c.arc(0, 0, 0.98, -Math.PI / 2, Math.PI / 2);
      c.quadraticCurveTo(0.34, 0, 0, -0.98);
    }, 0);
    head.disc(light(pen.look, half, 0.5), 0.6, -0.4, 0.12, 0.2, 0.5);
    const line = distinct(mask, [ink, half], 80);
    head.line(line, 0.09, [-0.1, -0.42], [-0.16, 0.16], [0.02, 0.16]);
    head.line(line, 0.12, [-0.62, -0.12], [-0.36, -0.12]);
    head.line(distinct(half, [ink, mask], 80), 0.12, [0.24, -0.12], [0.5, -0.12]);
    head.disc(line, -0.06, 0.5, 0.17, 0.09);
  }, turn);
}

type Costume = (pen: Pen, pose: Stance, paints: Paints, heavy: number) => void;

const COSTUMES: readonly { stances: readonly number[]; draw: Costume }[] = [
  { // A skirt of rings
    stances: [0, 1, 3, 6],
    draw: (pen, pose, { a, b, c, metal, ...rest }, heavy) => {
      const { hip, neck } = pose;
      const count = Math.round(4 + heavy * 1.6);
      const tilt = leanOf(pose) * 0.7;
      const ring = (half: 'far' | 'near') => {
        for (let k = 0; k < count; k++) {
          const i = half === 'far' ? count - 1 - k : k;
          const r = 0.09 + (0.29 * heavy * (i + 1)) / count;
          hoop(pen, [a, metal, b, metal][i % 4], hip[0], hip[1] + 0.02 + i * 0.008, r, r * 0.33, 0.034, half, tilt);
        }
      };
      drawArm(pen, pose, 0, c, metal);
      ring('far');
      drawLeg(pen, pose, 0, b, c);
      drawLeg(pen, pose, 1, b, c);
      ring('near');
      tube(pen, a, [hip[0], hip[1] + 0.01], neck, 0.045, 0.098, 1);
      const [x, y] = headOf(pose);
      drawMask(pen, { a, b, c, metal, ...rest }, x, y, 0.088, b, tilt);
      tube(pen, a, [x, y - 0.06], [x + Math.sin(tilt) * 0.17, y - 0.2], 0.05, 0.002);
      drawArm(pen, pose, 1, c, metal);
    },
  },
  { // The man of cylinders
    stances: [2, 5, 6],
    draw: (pen, pose, paints, heavy) => {
      const { a, b, c, metal } = paints;
      const { hip, neck } = pose;
      const w = 0.047 * (0.6 + heavy * 0.4);
      const lean = leanOf(pose);
      drawArm(pen, pose, 0, a, metal, w * 0.85, b);
      drawLeg(pen, pose, 0, b, metal, w, a);
      drawLeg(pen, pose, 1, b, metal, w, a);
      const wide = 0.115 * (0.6 + heavy * 0.4);
      tube(pen, a, [hip[0] - Math.sin(lean) * 0.05, hip[1] + 0.05], neck, wide, wide, 1);
      for (const t of [0.24, 0.42, 0.6]) {
        const [x, y] = between(hip, neck, t);
        hoop(pen, t === 0.42 ? c : metal, x, y, wide * 1.04, wide * 0.3, 0.026, 'near', lean);
      }
      const [x, y] = headOf(pose, 0.05);
      tube(pen, paints.mask, [x, y + 0.03], [x, y - 0.15], 0.075, 0.075);
      const line = distinct(paints.mask, [paints.ink, a], 80);
      pen.flat(line, x - 0.055, y - 0.08, 0.035, 0.014);
      pen.flat(line, x + 0.012, y - 0.08, 0.035, 0.014);
      pen.line(line, 0.009, [x - 0.008, y - 0.09], [x - 0.012, y - 0.035], [x + 0.008, y - 0.035]);
      pen.flat(line, x - 0.03, y - 0.008, 0.045, 0.012);
      plate(pen, c, x, y - 0.155, 0.115, 0.035, 0, 0.022);
      tube(pen, c, [x, y - 0.165], [x, y - 0.25], 0.06, 0.05, 1);
      drawArm(pen, pose, 1, a, metal, w * 0.85, b);
    },
  },
  { // The diver: a bell of hoops and a helmet
    stances: [5, 2, 6],
    draw: (pen, pose, paints, heavy) => {
      const { a, b, metal } = paints;
      const { hip, neck } = pose;
      drawArm(pen, pose, 0, b, b, 0.036, metal);
      drawLeg(pen, pose, 0, b, b, 0.04);
      drawLeg(pen, pose, 1, b, b, 0.04);
      for (const foot of pose.feet) plate(pen, metal, foot[0] + 0.02, foot[1] - 0.025, 0.09, 0.03, 0, 0.028);
      const count = 6;
      for (let i = count; i >= 0; i--) {
        const t = i / count;
        const r = mix(0.1, 0.23 * (0.55 + heavy * 0.45), Math.sin(t * Math.PI * 0.62) / Math.sin(Math.PI * 0.62));
        const [x, y] = [mix(neck[0], hip[0], t), mix(neck[1] + 0.03, hip[1] + 0.09, t)];
        tube(pen, i % 2 ? a : light(pen.look, a, 0.45), [x - r + 0.022, y], [x + r - 0.022, y], 0.032, 0.032);
      }
      const [x, y] = headOf(pose, 0.12);
      const r = 0.125 * (0.7 + heavy * 0.3);
      // Air hose
      const hose: Dot[] = Array.from({ length: 26 }, (_, i): Dot => {
        const t = i / 25;
        return [x - r * 0.8 - t * 0.17 + Math.cos(t * 25) * 0.032, y - r * 0.5 - t * 0.27 + Math.sin(t * 25) * 0.032];
      });
      pen.curve(deep(pen.look, b, 0.72), 0.022 + pen.rim, hose);
      pen.curve(b, 0.022, hose);
      sphere(pen, metal, x, y, r);
      hoop(pen, a, x, y + r * 0.86, r * 0.82, r * 0.26, 0.034, 'near');
      for (const [dx, s] of [[0.18, 0.56], [-0.72, 0.26]] as const) {
        pen.ball(a, x + dx * r, y - r * 0.04, r * s, r * s * 1.02);
        const glass = lerpColor(paints.ink, near(pen.look, 200, 0.5), 0.5);
        pen.disc(glass, x + dx * r, y - r * 0.04, r * s * 0.7);
        pen.line(light(pen.look, glass, 0.6), 0.012, [x + (dx - s * 0.36) * r, y - r * 0.02], [x + (dx + 0.02) * r, y - r * s * 0.5]);
      }
      drawArm(pen, pose, 1, b, b, 0.036, metal);
    },
  },
  { // Twins who share one head
    stances: [0],
    draw: (pen, _pose, paints, heavy) => {
      const { a, b, c, metal } = paints;
      for (const side of [-1, 1]) {
        const [main, other] = side < 0 ? [a, b] : [b, a];
        pen.at(0, 0, 1, (half) => {
          const twin: Stance = { hip: [0.2, -0.47], neck: [0.075, -0.75], hands: [[0.02, -0.5], [0.44, -0.86]], feet: [[0.1, 0], [0.53, -0.24]], arms: [1, 1], legs: [-1, -1] };
          drawLeg(half, twin, 0, main, metal, 0.032, other);
          drawLeg(half, twin, 1, main, metal, 0.032, other);
          const r = 0.17 * (0.5 + heavy * 0.5);
          tube(half, other, [0.21, -0.42], [0.09, -0.72], r, 0.045);
          tube(half, main, [0.165, -0.56], [0.08, -0.76], 0.075, 0.05);
          drawArm(half, twin, 1, main, metal, 0.024, c);
        }, 0, side < 0);
      }
      sphere(pen, c, 0, -0.5, 0.045);
      hoop(pen, metal, 0, -0.79, 0.12, 0.036, 0.034, 'near');
      drawMask(pen, paints, 0, -0.9, 0.125, b);
      for (const side of [-1, 1]) tube(pen, side < 0 ? a : b, [side * 0.055, -0.99], [side * 0.15, -1.13], 0.042, 0.004);
    },
  },
  { // Wound into a spiral
    stances: [0, 3, 1],
    draw: (pen, pose, paints, heavy) => {
      const { a, b, c, metal } = paints;
      const { hip, neck } = pose;
      const lean = leanOf(pose);
      const low: Dot = [hip[0] - Math.sin(lean) * 0.12, hip[1] + 0.15];
      const wide = 0.3 * (0.4 + heavy * 0.6);
      const turns = 3 + heavy;
      drawArm(pen, pose, 0, b, b);
      helix(pen, a, neck, low, 0.06, wide, turns, 0.036, 'far');
      drawLeg(pen, pose, 0, b, c);
      drawLeg(pen, pose, 1, b, c);
      tube(pen, b, [hip[0], hip[1] + 0.02], neck, 0.05, 0.07);
      helix(pen, a, neck, low, 0.06, wide, turns, 0.036, 'near');
      const [x, y] = headOf(pose);
      drawMask(pen, paints, x, y, 0.086, c, lean);
      const r = 0.075 * (0.5 + heavy * 0.5);
      const curl = Array.from({ length: 30 }, (_, i): Dot => [x + 0.02 + Math.cos(i * 0.5 + 1.2) * r * (1.25 - i / 30), y - 0.1 - r + Math.sin(i * 0.5 + 1.2) * r * (1.25 - i / 30)]);
      pen.curve(deep(pen.look, a, 0.72), 0.02 + pen.rim, curl);
      pen.curve(a, 0.02, curl);
      drawArm(pen, pose, 1, b, b);
      for (const hand of pose.hands) hoop(pen, metal, hand[0], hand[1], 0.05, 0.016, 0.014, 'near');
    },
  },
  { // Dressed in discs
    stances: [2, 6, 3],
    draw: (pen, pose, paints, heavy) => {
      const { a, b, c, metal } = paints;
      const { hip, neck } = pose;
      const middle = between(hip, neck, 0.42);
      const r = 0.23 * (0.5 + heavy * 0.5);
      const lean = leanOf(pose);
      drawArm(pen, pose, 0, metal, b);
      drawLeg(pen, pose, 0, b, metal);
      plate(pen, a, middle[0], middle[1], r, r, lean, 0.016);
      drawLeg(pen, pose, 1, b, metal);
      pen.at(middle[0], middle[1], 1, (half) => {
        half.form(b, (path) => {
          path.arc(0, 0, r * 0.72, -Math.PI / 2, Math.PI / 2);
          path.closePath();
        });
        half.form(deep(pen.look, b, 0.3), (path) => {
          path.arc(0, 0, r * 0.72, 0, Math.PI / 2);
          path.lineTo(0, 0);
        }, 0);
        half.disc(metal, 0, 0, r * 0.2);
        half.disc(paints.ink, 0, 0, r * 0.09);
      }, lean);
      for (const [i, foot] of pose.feet.entries()) {
        const knee = kneeOf(pose, i);
        plate(pen, i ? a : c, ...between(knee, foot, 0.45), 0.065, 0.026, Math.atan2(foot[1] - knee[1], foot[0] - knee[0]) + Math.PI / 2, 0.012);
      }
      const [x, y] = headOf(pose);
      drawMask(pen, paints, x, y, 0.085, a, lean);
      plate(pen, c, x, y - 0.075, 0.16 * (0.5 + heavy * 0.5), 0.045, lean, 0.018);
      sphere(pen, a, x, y - 0.12, 0.034);
      drawArm(pen, pose, 1, metal, b);
      for (const [i, hand] of pose.hands.entries()) plate(pen, i ? c : a, hand[0], hand[1], 0.06, 0.06, 0, 0.01);
    },
  },
  { // A skirt of balls on rods
    stances: [0, 3, 1],
    draw: (pen, pose, paints, heavy) => {
      const { a, b, c, metal } = paints;
      const { hip, neck } = pose;
      const tilt = leanOf(pose) * 0.8;
      const count = 11;
      const spoke = (i: number): [number, number, number] => {
        const angle = (i / count) * TAU + 0.2;
        const [dx, dy] = [Math.cos(angle) * 0.29 * (0.5 + heavy * 0.5), Math.sin(angle) * 0.1 + 0.045];
        return [hip[0] + dx * Math.cos(tilt) - dy * Math.sin(tilt), hip[1] + dx * Math.sin(tilt) + dy * Math.cos(tilt), Math.sin(angle)];
      };
      const balls = (near: boolean) => {
        const list = Array.from({ length: count }, (_, i) => [...spoke(i), i] as const).filter(([, , z]) => z >= 0 === near).sort((p, q) => p[2] - q[2]);
        for (const [x, y] of list) pen.line(near ? metal : deep(pen.look, metal, 0.4), 0.012, [hip[0], hip[1]], [x, y]);
        for (const [x, y, z, i] of list) sphere(pen, near ? [a, b, c][i % 3] : deep(pen.look, [a, b, c][i % 3], 0.3), x, y, (0.047 + z * 0.01) * (0.6 + heavy * 0.4));
      };
      drawArm(pen, pose, 0, metal, metal, 0.016, a);
      balls(false);
      drawLeg(pen, pose, 0, a, a, 0.027);
      drawLeg(pen, pose, 1, a, a, 0.027);
      tube(pen, b, hip, neck, 0.05, 0.085, 1);
      balls(true);
      sphere(pen, a, ...between(hip, neck, 0.62), 0.028);
      const [x, y] = headOf(pose);
      drawMask(pen, paints, x, y, 0.085, a, tilt);
      for (const [dx, dy, s] of [[-0.07, -0.075, 0.034], [0.07, -0.075, 0.034], [0, -0.115, 0.045]] as const) sphere(pen, dx ? c : b, x + dx, y + dy, s);
      drawArm(pen, pose, 1, metal, metal, 0.016, a);
      for (const i of [0, 1]) for (const t of [0.4, 0.75]) sphere(pen, t < 0.5 ? b : c, ...between(elbowOf(pose, i), pose.hands[i], t), 0.026);
    },
  },
  { // All cones
    stances: [2, 4, 5],
    draw: (pen, pose, paints, heavy) => {
      const { a, b, c, metal } = paints;
      const { hip, neck, hands, feet } = pose;
      const fat = 0.5 + heavy * 0.5;
      const lean = leanOf(pose);
      const arm = (i: number) => {
        const joint = elbowOf(pose, i);
        tube(pen, c, [neck[0], neck[1] + 0.05], joint, 0.03, 0.026);
        tube(pen, i ? a : b, joint, hands[i], 0.012, 0.062 * fat, 1);
        sphere(pen, metal, hands[i][0], hands[i][1], 0.028);
      };
      const leg = (i: number) => {
        const knee = kneeOf(pose, i);
        tube(pen, i ? b : a, hip, knee, 0.075 * fat, 0.02);
        tube(pen, metal, knee, feet[i], 0.055 * fat, 0.006);
      };
      arm(0);
      leg(0);
      leg(1);
      tube(pen, a, [hip[0] - Math.sin(lean) * 0.05, hip[1] + 0.05], neck, 0.02, 0.155 * fat, 1);
      const [x, y] = headOf(pose, 0.11);
      const ruff = 0.15 * fat;
      pen.at(neck[0], neck[1] - 0.01, 1, (collar) => {
        collar.ball(deep(pen.look, metal, 0.4), 0, 0.012, ruff, ruff * 0.3);
        for (let i = 0; i < 12; i++) {
          const [p, q] = [(i / 12) * TAU, ((i + 1) / 12) * TAU];
          collar.facet(i % 2 ? metal : c, [0, 0], [Math.cos(p) * ruff, Math.sin(p) * ruff * 0.3], [Math.cos(q) * ruff, Math.sin(q) * ruff * 0.3]);
        }
      }, lean);
      drawMask(pen, paints, x, y, 0.08, b, lean);
      const tip: Dot = [x + Math.sin(lean) * 0.2 + 0.01, y - 0.05 - 0.25 * fat];
      tube(pen, b, [x, y - 0.05], tip, 0.082, 0.003);
      sphere(pen, a, tip[0], tip[1], 0.022);
      arm(1);
    },
  },
  { // A spinning top
    stances: [0, 3],
    draw: (pen, pose, paints, heavy) => {
      const { a, b, c, metal } = paints;
      const wide = 0.25 * (0.45 + heavy * 0.55);
      const profile: readonly (readonly [number, number])[] = [[0, 0.004], [-0.13, 0.022], [-0.2, 0.05], [-0.36, wide], [-0.42, wide * 1.05], [-0.5, wide * 0.8], [-0.6, 0.09], [-0.68, 0.05], [-0.78, 0.095]];
      const tilt = pose === STANCES[0] ? 0.1 : -0.12;
      pen.at(0, 0, 1, (top) => {
        const hand = (side: number): Dot => [side * 0.4, -0.78 - side * 0.1];
        tube(top, metal, hand(-1), hand(1), 0.017, 0.017);
        for (let i = 0; i < profile.length - 1; i++) {
          const [[y0, r0], [y1, r1]] = [profile[i], profile[i + 1]];
          tube(top, [metal, a, b, a, metal, b, a, c][i], [0, y0], [0, y1], r0, r1);
        }
        for (const side of [-1, 1]) plate(top, side < 0 ? b : c, ...hand(side), 0.035, 0.1 * (0.5 + heavy * 0.5), 0.12, 0);
        drawMask(top, paints, 0, -0.89, 0.09, a);
        tube(top, c, [0, -0.95], [0, -1.02], 0.075, 0.075);
        tube(top, c, [0, -1.02], [0, -1.12], 0.03, 0.022, 1);
      }, tilt);
      const trace = withAlpha(pen.look.night ? pen.look.pale : pen.look.ink, 0.55);
      for (const [r, y] of [[0.36, -0.36], [0.31, -0.24], [0.2, -0.08]] as const) for (const from of [0.35, 3.5]) {
        pen.stroke(trace, 0.009, (path) => path.ellipse(0, y, r * (0.6 + heavy * 0.4), r * 0.24, tilt, from, from + 0.75));
      }
    },
  },
  { // Half balls for skirt, hat and parasol
    stances: [0, 5, 3],
    draw: (pen, pose, paints, heavy) => {
      const { a, b, c, metal } = paints;
      const { hip, neck, hands } = pose;
      const lean = leanOf(pose);
      const r = 0.25 * (0.5 + heavy * 0.5);
      drawArm(pen, pose, 0, c, metal);
      drawLeg(pen, pose, 0, c, metal);
      drawLeg(pen, pose, 1, c, metal);
      dome(pen, [a, b], hip[0] - Math.sin(lean) * 0.14, hip[1] + 0.15, r, r * 0.86, lean * 0.5);
      tube(pen, c, [hip[0], hip[1] - 0.06], neck, 0.05, 0.08, 1);
      const [x, y] = headOf(pose);
      drawMask(pen, paints, x, y, 0.084, a, lean);
      dome(pen, [b, a], x, y - 0.035, 0.115, 0.1, lean);
      sphere(pen, metal, x + Math.sin(lean) * 0.1, y - 0.145, 0.022);
      drawArm(pen, pose, 1, c, metal);
      const [hx, hy] = hands[1];
      tube(pen, metal, [hx - 0.02, hy + 0.13], [hx + 0.045, hy - 0.2], 0.009, 0.009);
      dome(pen, [c, b], hx + 0.04, hy - 0.16, 0.17 * (0.5 + heavy * 0.5), 0.1, 0.2);
    },
  },
  { // Pleated wings
    stances: [2, 6, 1],
    draw: (pen, pose, paints, heavy) => {
      const { a, b, c, metal } = paints;
      const { hip, neck } = pose;
      const chest: Dot = [neck[0], neck[1] + 0.05];
      const r = 0.36 * (0.5 + heavy * 0.5);
      const wing = (i: number) => {
        const hand = pose.hands[i];
        const along = Math.atan2(hand[1] - chest[1], hand[0] - chest[0]);
        const down = hand[0] < chest[0] ? -1 : 1;
        const [from, to] = down > 0 ? [along, along + 1.25] : [along - 1.25, along];
        pleats(pen, i ? [a, b] : [b, c], chest[0], chest[1], r, from, to, 9);
        tube(pen, metal, chest, [chest[0] + Math.cos(along) * r, chest[1] + Math.sin(along) * r], 0.02, 0.014);
        sphere(pen, c, chest[0] + Math.cos(along) * r, chest[1] + Math.sin(along) * r, 0.032);
      };
      wing(0);
      drawLeg(pen, pose, 0, a, metal);
      drawLeg(pen, pose, 1, a, metal);
      wing(1);
      tube(pen, a, [hip[0], hip[1] + 0.03], neck, 0.052, 0.07);
      hoop(pen, c, hip[0], hip[1], 0.07, 0.024, 0.026, 'near', leanOf(pose));
      const [x, y] = headOf(pose);
      pleats(pen, [c, b], x, y, 0.16 * (0.5 + heavy * 0.5), -Math.PI * 0.88, -Math.PI * 0.12, 7);
      drawMask(pen, paints, x, y, 0.085, a, leanOf(pose));
    },
  },
  { // Hoops on every side
    stances: [4, 1, 3],
    draw: (pen, pose, paints, heavy) => {
      const { a, b, c, metal } = paints;
      const { hip, neck } = pose;
      const middle = between(hip, neck, 0.45);
      const r = 0.3 * (0.45 + heavy * 0.55);
      const hoops = [[a, 1, 0.3, -0.5], [c, 0.94, 0.26, 0.55], [b, 0.86, 0.22, 0]] as const;
      const all = (half: 'far' | 'near') => {
        for (const [color, size, flat, turn] of hoops) hoop(pen, color, middle[0], middle[1], r * size, r * flat, 0.03, half, turn);
      };
      all('far');
      drawArm(pen, pose, 0, b, metal);
      drawLeg(pen, pose, 0, b, a);
      drawLeg(pen, pose, 1, b, a);
      tube(pen, metal, [hip[0], hip[1] + 0.03], neck, 0.058, 0.082, 1);
      all('near');
      const [x, y] = headOf(pose);
      drawMask(pen, paints, x, y, 0.088, c, leanOf(pose));
      hoop(pen, a, x, y - 0.035, 0.115, 0.03, 0.022, 'near', leanOf(pose));
      sphere(pen, b, x, y - 0.1, 0.035);
      drawArm(pen, pose, 1, b, metal);
    },
  },
];

// ── The people who carry spare parts ─────────

const LOADS = 6;
function drawHand(pen: Pen, wear: Outfit, load: number, [a, b, c]: readonly [string, string, string]) {
  const stride: Pick<Pose, 'hip' | 'neck' | 'feet'> = { hip: [0, -0.46], neck: [0.03, -0.77], feet: [[-0.17, -0.02], [0.17, 0]] };
  if (load === 0) {
    // A tall cone on the shoulder
    drawPerson(pen, wear, { ...stride, hands: [[0.17, -0.74], [0.2, -0.66]], arms: [1, 1] });
    tube(pen, a, [-0.42, -0.62], [0.55, -0.92], 0.19, 0.005, -1);
    pen.ball(wear.skin, 0.2, -0.75, 0.036);
  } else if (load === 1) {
    // A ball, pushed along the floor
    sphere(pen, b, 0.52, -0.33, 0.33);
    drawPerson(pen, wear, { hip: [-0.12, -0.43], neck: [0.03, -0.71], feet: [[-0.36, 0], [-0.05, 0]], hands: [[0.25, -0.56], [0.24, -0.44]], arms: [-1, -1] });
  } else if (load === 2) {
    // A hoop, rolled like a wheel
    drawPerson(pen, wear, { ...stride, hands: [[0.24, -0.82], [0.26, -0.7]], arms: [-1, -1] });
    pen.arc(deep(pen.look, c, 0.72), 0.1 + pen.rim, 0.58, -0.4, 0.35, 0, TAU);
    pen.arc(c, 0.1, 0.58, -0.4, 0.35, 0, TAU);
    pen.arc(light(pen.look, c, 0.5), 0.026, 0.58, -0.4, 0.37, Math.PI * 1.05, Math.PI * 1.55);
    pen.arc(deep(pen.look, c, 0.35), 0.03, 0.58, -0.4, 0.32, 0.1, 1.4);
  } else if (load === 3) {
    // A spring under the arm
    drawPerson(pen, wear, { ...stride, hands: [[0.12, -0.52], [0.2, -0.5]], arms: [-1, -1] });
    helix(pen, a, [-0.4, -0.52], [0.6, -0.58], 0.13, 0.13, 6, 0.045, 'far');
    helix(pen, a, [-0.4, -0.52], [0.6, -0.58], 0.13, 0.13, 6, 0.045, 'near');
    pen.ball(wear.skin, 0.2, -0.45, 0.036);
  } else if (load === 4) {
    // Discs, stacked too high
    drawPerson(pen, wear, { ...stride, hands: [[0.33, -0.5], [0.3, -0.46]], arms: [-1, -1] });
    for (let i = 0; i < 6; i++) plate(pen, [a, b, c][i % 3], 0.33 + Math.sin(i * 1.7) * 0.025, -0.53 - i * 0.085, 0.2 - i * 0.012, 0.055, Math.sin(i) * 0.05, 0.045);
    pen.ball(wear.skin, 0.25, -0.46, 0.036);
  } else {
    // A mask held high
    drawPerson(pen, wear, { ...stride, hands: [[0.14, -1.12], [-0.06, -1.12]], arms: [1, -1] });
    sphere(pen, b, 0.04, -1.29, 0.19);
    tube(pen, c, [0.04, -1.42], [0.07, -1.72], 0.12, 0.004);
    pen.line(distinct(b, [pen.look.ink, pen.look.pale], 80), 0.02, [-0.06, -1.3], [0, -1.3]);
    pen.line(distinct(b, [pen.look.ink, pen.look.pale], 80), 0.02, [0.09, -1.3], [0.15, -1.3]);
  }
}

// scheme-mode: semantic — bg for the stage, foregrounds for costumes and lights
export const geometricStagePuppets: PatternGenerator = {
  name: 'geometric-stage-puppets',
  displayName: 'Geometric Stage Puppets',
  description:
    'Stage dancers built from cones, cylinders, discs, spheres and spirals: a skirt of rings, a diver, twins with one head, a spinning top. Stage hands carry spare parts through hard-edged spotlights. Abstract 1920s ballet costumes.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const figureSize = getParam(options, paramDefs, 'figureSize');
    const geometry = getParam(options, paramDefs, 'geometry');
    const stageLight = getParam(options, paramDefs, 'stageLight');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.92, 64);
    const [slideX, slideY, firstKind, firstHue, firstLoad, stepRoll] = rolls(forkRand(rand), 6);
    // Steps that share no factor with the number of costumes, so every one gets its turn
    const stride = pick([1, 5, 7, 11], stepRoll);
    const placeAt = forkPlaces(rand);
    const helperAt = forkPlaces(rand);
    const lampAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.005);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [0.7, 1.06];
    const [offX, offY] = [(slideX - 0.5) * across, 0.42 + (slideY - 0.5) * 0.06];
    const colors = look.single ? [look.brights[0], ink, look.brights[1]] : look.brights;
    const metal = lerpColor(lerpColor(pale, ink, 0.2), near(look, 215, 0.6), 0.14);
    const [deck, horizon] = [0.09, -0.2];

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const floor = offY + row * down;
      const [top, reach] = [floor - down + deck, halfX + 0.1];
      const hue = colors[wrap(row * 2 + Math.floor(firstHue * 7), colors.length)];
      const other = colors[wrap(row * 2 + 1 + Math.floor(firstHue * 7), colors.length)];
      const wall = look.night ? toned(look, lerpColor(bg, hue, 0.4), 0.14) : lerpColor(bg, look.single ? ink : hue, look.single ? 0.22 : 0.42);
      const ground = look.night ? toned(look, lerpColor(bg, other, 0.35), 0.3) : lerpColor(bg, look.single ? ink : other, look.single ? 0.42 : 0.62);
      const mark = look.night ? light(look, ground, 0.5) : light(look, ground, 0.72);
      pen.flat(wall, -reach, top, reach * 2, down);

      const shift = offX + wrap(row, 2) * across * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const cells = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        const [stance, mirror, hueRoll, size, step, spot] = rolls(placeAt(row, col), 6);
        const serial = col + row * 5;
        const kind = wrap(serial * stride + Math.floor(firstKind * COSTUMES.length), COSTUMES.length);
        const start = Math.floor(hueRoll * colors.length);
        const own = colors.map((_color, k) => colors[(start + k) % colors.length]);
        const a = distinct(wall, [...own, pale, ink], 80);
        const b = distinct(a, [...withoutColor(own, a), ink, pale], 90);
        const c = distinct(b, [...withoutColor(withoutColor(own, a), b), pale, ink].filter((color) => color !== a), 80);
        return { x: shift + col * across + (step - 0.5) * 0.06, col, kind, pose: STANCES[pick(COSTUMES[kind].stances, stance)], mirror: mirror < 0.5, size: 0.7 * figureSize * (0.95 + size * 0.1), paints: { a, b, c, mask: toned(look, lerpColor(pale, a, 0.06), look.night ? 0.95 : 0.97), metal, ink } satisfies Paints, spot };
      });

      // Light on the wall: a round spot behind some dancers, a cone of light over the others
      const glow = look.night ? lerpColor(wall, lerpColor(pale, other, 0.35), 0.18 + stageLight * 0.42) : lerpColor(wall, lerpColor(pale, other, 0.05), 0.3 + stageLight * 0.66);
      const lamps: { x: number; aim: number; color: string }[] = [];
      for (const { x, col, spot } of cells) {
        const lampX = x + (spot - 0.5) * 0.5;
        const wide = 0.2 + stageLight * 0.12;
        lamps.push({ x: lampX, aim: Math.atan2(x - lampX, 0.9), color: glow });
        if (wrap(col + row, 2)) pen.disc(glow, x, floor - 0.44, wide * 1.24);
        else pen.facet(glow, [lampX - 0.03, top], [lampX + 0.03, top], [x + wide, floor], [x - wide, floor]);
      }
      // Floor with the lines of the dance
      pen.flat(ground, -reach, floor + horizon + 0.12, reach * 2, deck - horizon - 0.12);
      pen.clip((c) => c.rect(-reach, floor + horizon + 0.12, reach * 2, deck - horizon - 0.12), () => {
        const wide = 0.26;
        for (let i = Math.floor(-reach / wide) - 1; i * wide < reach + wide; i++) {
          pen.line(lerpColor(ground, mark, 0.55), 0.004, [i * wide * 0.72, floor - 0.09], [i * wide * 1.24, floor + deck]);
        }
        for (const y of [-0.05, 0.015]) pen.line(lerpColor(ground, mark, 0.55), 0.004, [-reach, floor + y], [reach, floor + y]);
        for (const { x, col } of cells) {
          pen.disc(look.night ? lerpColor(ground, pale, 0.12 + stageLight * 0.24) : lerpColor(ground, pale, 0.2 + stageLight * 0.6), x, floor + 0.005, 0.225, 0.056);
          pen.stroke(mark, 0.008, (c) => c.ellipse(x, floor + 0.005, 0.262, 0.068, 0, 0, TAU));
          if (wrap(col, 2)) pen.line(mark, 0.008, [x + 0.24, floor - 0.022], [x + across - 0.24, floor + 0.032]);
          else pen.stroke(mark, 0.008, (c) => {
            c.moveTo(x + 0.24, floor + 0.032);
            c.bezierCurveTo(x + across * 0.47, floor + 0.09, x + across * 0.53, floor - 0.08, x + across - 0.24, floor - 0.022);
          });
        }
      });
      pen.flat(deep(look, ground, 0.45), -reach, floor + deck - 0.022, reach * 2, 0.024);

      const helpers = (behind: boolean) => {
        for (const { x, col } of cells) {
          const [there, load, face, place, paint, ...seeds] = rolls(helperAt(row, col), 6);
          const back = place < 0.5;
          if (there > 0.72 || back !== behind) continue;
          const own = colors.map((_color, k) => colors[(Math.floor(paint * colors.length) + k) % colors.length]);
          const parts = [own[0], own[1 % own.length], own[2 % own.length]] as const;
          const dress = outfitOf(look, forkRand(() => seeds[0]), glow, [ink, deep(look, colors[0], 0.55)]);
          const [px, py] = [x + across / 2 + (place - 0.5) * 0.1, floor + (back ? -0.062 : 0.045)];
          pen.disc(withAlpha(ink, 0.25), px, py + 0.002, 0.11, 0.014);
          pen.at(px, py, back ? 0.29 : 0.34, (body) => drawHand(body, dress, wrap(col * 5 + row + Math.floor(firstLoad * LOADS) + Math.floor(load * 2), LOADS), parts), 0, face < 0.5, 0.018);
        }
      };
      helpers(true);
      for (const { x, kind, pose, mirror, size, paints } of cells) {
        const air = pose === STANCES[4] ? 0.6 : 1;
        pen.disc(withAlpha(ink, look.night ? 0.5 : 0.32), x + 0.03, floor + 0.008, 0.2 * air, 0.026 * air);
        pen.at(x, floor, size, (body) => COSTUMES[kind].draw(body, pose, paints, geometry), 0, mirror, 0.011);
      }
      helpers(false);

      // Hard beams cross the stage and change every colour they meet
      for (const { x, col } of cells) for (const k of [0, 1]) {
        const [aim, wide, tint] = rolls(lampAt(row, col, k), 3);
        if (k && stageLight < 0.55) continue;
        const [x0, slant] = [x + across * (0.25 + k * 0.5), (aim - 0.5) * 1.5];
        const w = 0.05 + wide * 0.11;
        lamps.push({ x: x0, aim: Math.atan2(slant, down), color: glow });
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(x0 - 0.012, top);
        ctx.lineTo(x0 + 0.012, top);
        ctx.lineTo(x0 + slant + w, floor + deck);
        ctx.lineTo(x0 + slant - w, floor + deck);
        ctx.closePath();
        ctx.globalCompositeOperation = look.night || k ? 'screen' : 'multiply';
        const paint = colors[Math.floor(tint * colors.length)];
        ctx.fillStyle = withAlpha(look.single && !look.night ? look.brights[0] : paint, (look.night ? 0.12 : 0.1) + stageLight * 0.24);
        ctx.fill();
        ctx.restore();
      }
      // The rail with its lamps, on the front edge of the stage above
      const rail = look.night ? toned(look, ink, 0.05) : deep(look, wall, 0.8);
      pen.flat(rail, -reach, top - 0.002, reach * 2, 0.018);
      for (const { x, aim, color } of lamps) pen.at(x, top + 0.02, 1, (lamp) => {
        lamp.box(rail, -0.022, -0.01, 0.044, 0.045, 0.008, 0);
        lamp.facet(rail, [-0.022, 0.03], [0.022, 0.03], [0.032, 0.055], [-0.032, 0.055]);
        lamp.disc(light(look, color, 0.6), 0, 0.055, 0.03, 0.009);
      }, -aim * 0.7);
    }
    ctx.restore();
  },
};
