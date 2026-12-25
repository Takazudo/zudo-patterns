import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cabinSize', label: 'Cabin Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'traffic', label: 'Traffic', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'floors', label: 'Floors (tall halls to many low floors)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, from = 0, to = 1) => Math.max(from, Math.min(to, value));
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

type Paint = string | CanvasGradient;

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
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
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
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: Paint, ...points: Dot[]) {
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
    if (rim > 0) {
      ctx.fillStyle = deep(look, color, 0.72);
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = color;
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
    ctx.strokeStyle = color;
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

// ── People, one unit tall, feet at y = 0, turned to the right ─────────

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}
type Hat = 'none' | 'cap' | 'bobble' | 'brim' | 'band' | 'helmet' | 'scarf' | 'turban' | 'straw' | 'chef' | 'topper' | 'beret' | 'crown' | 'hood' | 'tarboosh';
type Mood = 'smile' | 'blow' | 'sleep' | 'wow' | 'sing' | 'grim';

interface Outfit {
  skin: string;
  hair: string;
  top: string;
  low: string;
  shoe: string;
  hat: string;
  trim: string;
  /** Hair, 0 to 6 */
  style: number;
  cap: Hat;
  dress: 'trousers' | 'skirt' | 'robe';
  /** Stripes on the shirt */
  striped: boolean;
}

function outfitOf(look: Look, rand: Rand, ground: string, hats: readonly Hat[] = ['none'], colors: readonly string[] = look.brights): Outfit {
  const [skinRoll, hairRoll, topRoll, lowRoll, shoeRoll, hatRoll, style, dress, capRoll, stripes] = rolls(rand, 10);
  const skin = distinct(ground, [pick(look.skins, skinRoll), ...look.skins], 45);
  const seen = (list: readonly string[]) => [...list.filter((color) => contrastRatio(color, ground) > 1.25), look.ink, look.pale];
  const top = distinct(skin, seen([pick(colors, topRoll), ...colors]), 85);
  const low = distinct(top, seen([pick(colors, lowRoll), look.ink, ...colors]), 85);
  const hair = distinct(skin, [pick(look.hairs, hairRoll), ...look.hairs, look.ink], 60);
  return {
    skin,
    hair,
    top,
    low,
    shoe: distinct(ground, [shoeRoll < 0.5 ? look.ink : top, look.ink, look.pale], 70),
    hat: distinct(hair, [pick(colors, hatRoll), ...colors, look.pale], 85),
    trim: distinct(top, [look.pale, low, look.ink], 80),
    style: Math.floor(style * 7),
    cap: pick(hats, capRoll),
    dress: dress < 0.36 ? 'skirt' : 'trousers',
    striped: stripes < 0.3,
  };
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
  mood?: Mood;
  /** Looks back over the shoulder */
  back?: boolean;
  /** Turn of each foot */
  soles?: readonly [number, number];
}

function drawPerson(pen: Pen, wear: Outfit, pose: Pose, held?: (pen: Pen) => void) {
  const { look } = pen;
  const { hip, neck, hands, feet, nod = 0, arms = [1, 1], legs = [-1, -1], mood = 'smile', back = false, soles = [0, 0] } = pose;
  const lean = Math.atan2(neck[0] - hip[0], hip[1] - neck[1]);
  const across = (from: Dot, side: number): Dot => [from[0] + Math.cos(lean) * side, from[1] + Math.sin(lean) * side];
  const bare = wear.dress === 'skirt';
  const leg = (i: 0 | 1) => {
    const start = across(hip, i ? 0.035 : -0.035);
    const foot: Dot = [feet[i][0], feet[i][1] - 0.03];
    const knee = elbow(start, foot, 0.225, 0.225, legs[i]);
    pen.limb(bare ? wear.skin : i ? wear.low : deep(look, wear.low, 0.16), [start, knee, foot], bare ? [0.036, 0.032, 0.026] : [0.054, 0.046, 0.036]);
    pen.at(foot[0], foot[1], 1, (sole) => sole.form(wear.shoe, (c) => {
      c.moveTo(-0.04, -0.014);
      c.lineTo(0.02, -0.016);
      c.quadraticCurveTo(0.095, 0, 0.09, 0.03);
      c.lineTo(-0.04, 0.03);
      c.closePath();
    }), soles[i]);
  };
  const arm = (i: 0 | 1) => {
    const start: Dot = [across(neck, i ? 0.03 : -0.02)[0], neck[1] + 0.055];
    const joint = elbow(start, hands[i], 0.165, 0.165, arms[i]);
    const wide = wear.dress === 'robe' ? 0.05 : 0.03;
    pen.limb(i ? wear.top : deep(look, wear.top, 0.18), [start, joint, between(joint, hands[i], 0.75)], [0.042, 0.036, wide]);
    pen.ball(wear.skin, hands[i][0], hands[i][1], 0.033);
  };
  arm(0);
  if (wear.dress === 'robe') {
    // A long gown shows only the tips of the shoes
    const [left, right] = [Math.min(feet[0][0], feet[1][0], hip[0]) - 0.09, Math.max(feet[0][0], feet[1][0], hip[0]) + 0.08];
    const hem = Math.max(feet[0][1], feet[1][1]) - 0.05;
    for (const foot of feet) pen.ball(wear.shoe, foot[0] + 0.04, foot[1] - 0.025, 0.062, 0.028);
    pen.form(wear.low, (c) => {
      c.moveTo(...across(neck, -0.06));
      c.bezierCurveTo(hip[0] - 0.1, mix(neck[1], hip[1], 0.7), left, hip[1] + 0.1, left, hem);
      c.quadraticCurveTo((left + right) / 2, hem + 0.05, right, hem);
      c.bezierCurveTo(right, hip[1] + 0.1, hip[0] + 0.1, mix(neck[1], hip[1], 0.7), ...across(neck, 0.06));
      c.closePath();
    });
    pen.curve(wear.trim, 0.022, [[left + 0.012, hem - 0.05], [(left + right) / 2, hem - 0.022], [right - 0.012, hem - 0.05]]);
  } else {
    leg(0);
    leg(1);
  }
  const [a, b, c, d] = [across(neck, -0.07), across(neck, 0.075), across(hip, 0.09), across(hip, -0.085)];
  if (wear.dress === 'skirt') {
    // The cloth falls from the hip towards the knees
    const knees = feet.map((foot, i) => elbow(hip, [foot[0], foot[1] - 0.03], 0.225, 0.225, legs[i]));
    const mid: Dot = [(knees[0][0] + knees[1][0]) / 2, (knees[0][1] + knees[1][1]) / 2];
    const [dx, dy] = [mid[0] - hip[0], mid[1] - hip[1]];
    const far = Math.max(0.05, Math.hypot(dx, dy));
    const [ux, uy] = [dx / far, dy / far];
    const hem = (side: number, reach: number): Dot => [hip[0] + ux * reach - uy * side, hip[1] + uy * reach + ux * side];
    pen.form(wear.low, (path) => {
      path.moveTo(...hem(-0.075, -0.04));
      path.lineTo(...hem(0.075, -0.04));
      path.quadraticCurveTo(...hem(0.12, 0.1), ...hem(0.165, 0.23));
      path.quadraticCurveTo(...hem(0, 0.275), ...hem(-0.165, 0.23));
      path.quadraticCurveTo(...hem(-0.12, 0.1), ...hem(-0.075, -0.04));
    });
  }
  const torso = (path: Ctx) => {
    path.moveTo(a[0], a[1] + 0.03);
    path.quadraticCurveTo(neck[0], neck[1] - 0.02, b[0], b[1] + 0.03);
    path.quadraticCurveTo(b[0] + 0.02, mix(b[1], c[1], 0.5), ...c);
    path.quadraticCurveTo(hip[0], hip[1] + 0.035, ...d);
    path.quadraticCurveTo(a[0] - 0.012, mix(a[1], d[1], 0.5), a[0], a[1] + 0.03);
  };
  if (wear.dress !== 'robe') {
    pen.form(wear.top, torso);
    if (wear.striped && pen.pixel > 60) pen.clip(torso, () => {
      for (const t of [0.25, 0.5, 0.75]) pen.line(wear.trim, 0.03, between(across(neck, -0.15), across(hip, -0.15), t), between(across(neck, 0.15), across(hip, 0.15), t));
    });
  } else pen.line(wear.trim, 0.03, across(between(hip, neck, 0.16), -0.09), across(between(hip, neck, 0.16), 0.09));
  pen.limb(wear.skin, [[neck[0], neck[1] + 0.02], [neck[0] + Math.sin(lean) * 0.05, neck[1] - 0.05]], [0.032, 0.03], 0);
  pen.at(neck[0] + Math.sin(lean + nod) * 0.115, neck[1] - Math.cos(lean + nod) * 0.115, 0.112, (head) => drawHead(head, wear, mood), lean * 0.6 + nod, back, 0.13);
  held?.(pen);
  arm(1);
}

/** A head of radius one, looking to the right */
function drawHead(pen: Pen, { skin, hair, hat, trim, style, cap }: Outfit, mood: Mood) {
  const { look } = pen;
  const feature = lerpColor(skin, look.ink, 0.88);
  const hidden = cap === 'scarf' || cap === 'hood' || cap === 'turban';
  if (!hidden) {
    if (style === 1 || style === 6) pen.blob(hair, style === 1 ? [[-0.2, -1.1], [-1.05, -0.7], [-1.35, 0.2], [-1.25, 1.3], [-0.6, 1.4], [0, 0.8]] : [[-0.2, -1.1], [-1.05, -0.7], [-1.22, 0.2], [-1.05, 0.85], [-0.4, 0.92], [0, 0.6]]);
    if (style === 2) pen.ball(hair, -0.78, cap === 'none' ? -0.95 : 0.1, 0.46);
    if (style === 4) pen.limb(hair, [[-0.8, -0.4], [-1.5, -0.1], [-1.5, 0.7]], [0.32, 0.34, 0.12]);
  }
  pen.ball(skin, 0, 0, 0.98, 1);
  if (!hidden) {
    if (style === 5) {
      // A beard and little hair
      pen.form(hair, (c) => {
        c.moveTo(-0.62, 0.0);
        c.bezierCurveTo(-0.8, 0.9, -0.1, 1.42, 0.5, 1.24);
        c.bezierCurveTo(0.95, 1.1, 1.05, 0.7, 0.9, 0.36);
        c.quadraticCurveTo(0.4, 0.2, -0.05, 0.42);
        c.quadraticCurveTo(-0.3, 0.3, -0.62, 0.0);
      });
      pen.form(hair, (c) => {
        c.moveTo(-0.5, 0.15);
        c.quadraticCurveTo(-1.15, 0.2, -0.98, -0.42);
        c.quadraticCurveTo(-0.7, -0.6, -0.5, -0.3);
        c.closePath();
      });
    } else {
      pen.form(hair, (c) => {
        c.moveTo(0.86, -0.5);
        c.quadraticCurveTo(0.2, -0.42, -0.12, -0.3);
        c.quadraticCurveTo(-0.2, 0.05, -0.42, 0.25);
        c.quadraticCurveTo(-0.6, 0.6, -0.78, 0.62);
        c.quadraticCurveTo(-1.2, 0.1, -0.98, -0.5);
        c.quadraticCurveTo(-0.6, -1.2, 0.08, -1.13);
        c.quadraticCurveTo(0.7, -1.05, 0.86, -0.5);
      });
      if (style === 3 && cap === 'none') for (const [x, y] of [[-0.85, -0.3], [-0.6, -0.85], [-0.1, -1.1], [0.42, -0.95]] as const) pen.ball(hair, x, y, 0.34, 0.34, 0, 0);
    }
  }
  if (!hidden) pen.disc(lerpColor(skin, hair, 0.14), -0.3, 0.2, 0.17, 0.22);
  // Two eyes and a mouth
  if (mood === 'sleep') for (const x of [0.2, 0.7]) pen.arc(feature, 0.1, x, -0.06, 0.14, 0.2, Math.PI - 0.2);
  else {
    const wide = mood === 'wow' ? 1.25 : 1;
    pen.disc(feature, 0.28, -0.04, 0.09 * wide, 0.125 * wide);
    pen.disc(feature, 0.72, -0.04, 0.08 * wide, 0.125 * wide);
  }
  if (mood === 'grim' || mood === 'blow') pen.line(feature, 0.08, [0.12, -0.34], [0.38, -0.26]);
  pen.disc(lerpColor(skin, look.single ? look.ink : near(look, 8, 0.5), 0.34), mood === 'blow' ? 0.5 : 0.12, 0.34, mood === 'blow' ? 0.34 : 0.17, mood === 'blow' ? 0.3 : 0.13);
  if (style !== 5 || hidden) {
    if (mood === 'smile') pen.stroke(feature, 0.1, (c) => {
      c.moveTo(0.3, 0.46);
      c.quadraticCurveTo(0.55, 0.66, 0.76, 0.42);
    });
    else if (mood === 'grim') pen.line(feature, 0.1, [0.36, 0.52], [0.74, 0.48]);
    else if (mood === 'sleep') pen.disc(feature, 0.56, 0.48, 0.07, 0.06);
    else pen.disc(feature, 0.58, 0.5, mood === 'sing' ? 0.17 : 0.1, mood === 'sing' ? 0.2 : 0.12);
  }
  drawHat(pen, cap, hat, trim);
}

function drawHat(pen: Pen, cap: Hat, hat: string, trim: string) {
  const { look } = pen;
  const dome = (c: Ctx) => {
    c.moveTo(-1.08, -0.42);
    c.quadraticCurveTo(-1.02, -1.42, 0.02, -1.42);
    c.quadraticCurveTo(0.95, -1.38, 1.02, -0.52);
    c.closePath();
  };
  if (cap === 'cap' || cap === 'bobble') pen.form(hat, dome);
  if (cap === 'cap') pen.form(deep(look, hat, 0.2), (c) => {
    c.moveTo(0.3, -0.58);
    c.quadraticCurveTo(1.1, -0.72, 1.62, -0.36);
    c.quadraticCurveTo(1.0, -0.4, 0.3, -0.4);
    c.closePath();
  });
  if (cap === 'bobble') {
    pen.ball(light(look, hat, 0.4), -0.05, -1.5, 0.24);
    pen.box(light(look, hat, 0.3), -1.14, -0.66, 2.22, 0.3, 0.14);
  }
  if (cap === 'helmet') {
    pen.form(hat, dome);
    pen.box(hat, -1.2, -0.64, 2.7, 0.22, 0.1);
    pen.form(light(look, hat, 0.4), (c) => {
      c.moveTo(-0.2, -0.66);
      c.quadraticCurveTo(-0.3, -1.6, 0.0, -1.52);
      c.quadraticCurveTo(0.32, -1.6, 0.2, -0.66);
      c.closePath();
    }, 0);
  }
  if (cap === 'brim' || cap === 'topper') {
    const high = cap === 'topper' ? 1.0 : 0.6;
    pen.box(hat, -0.72, -0.62 - high, 1.44, high, [0.3, 0.3, 0, 0]);
    pen.flat(trim, -0.72, -0.86, 1.44, 0.2);
    pen.box(hat, -1.35, -0.72, 2.7, 0.2, 0.1);
  }
  if (cap === 'straw') {
    pen.form(hat, (c) => {
      c.moveTo(-0.7, -0.6);
      c.quadraticCurveTo(-0.6, -1.4, 0, -1.4);
      c.quadraticCurveTo(0.6, -1.4, 0.7, -0.6);
      c.closePath();
    });
    pen.ball(hat, 0, -0.58, 1.6, 0.26);
    pen.curve(trim, 0.14, [[-0.68, -0.78], [0, -0.68], [0.68, -0.78]]);
  }
  if (cap === 'band') pen.stroke(hat, 0.22, (c) => c.arc(0, 0, 1.02, Math.PI * 1.02, Math.PI * 1.86));
  if (cap === 'chef') {
    for (const [x, y] of [[-0.5, -1.35], [0.45, -1.35], [0, -1.6]] as const) pen.ball(look.pale, x, y, 0.5);
    pen.box(look.pale, -0.8, -1.2, 1.6, 0.72, 0.08);
  }
  if (cap === 'beret') {
    pen.ball(hat, -0.12, -0.9, 1.14, 0.44, -0.16);
    pen.line(hat, 0.14, [-0.1, -1.3], [-0.05, -1.5]);
  }
  if (cap === 'crown') pen.poly(hat, [[-0.85, -0.5], [-1, -1.5], [-0.45, -1.05], [0, -1.65], [0.45, -1.05], [1, -1.5], [0.85, -0.55]]);
  if (cap === 'tarboosh') {
    pen.poly(hat, [[-0.8, -0.5], [-0.6, -1.5], [0.6, -1.5], [0.82, -0.56]]);
    pen.curve(trim, 0.1, [[0, -1.5], [-0.6, -1.4], [-0.8, -0.8]]);
  }
  if (cap === 'scarf' || cap === 'hood') {
    pen.form(hat, (c) => {
      c.moveTo(0.82, -0.62);
      c.quadraticCurveTo(0.6, -1.3, -0.1, -1.24);
      c.bezierCurveTo(-1.3, -1.2, -1.5, 0.2, -1.1, 1.2);
      c.quadraticCurveTo(-0.3, 1.5, 0.3, 1.06);
      c.bezierCurveTo(-0.1, 0.9, -0.3, 0.4, -0.16, -0.2);
      c.quadraticCurveTo(0.1, -0.6, 0.82, -0.62);
    });
    if (cap === 'scarf') pen.curve(trim, 0.12, [[0.6, -0.8], [0, -0.78], [-0.44, -0.2], [-0.4, 0.6]]);
  }
  if (cap === 'turban') {
    pen.blob(hat, [[-1.2, -0.5], [-1.1, -1.2], [-0.2, -1.62], [0.8, -1.35], [1.14, -0.72], [0.9, -0.44], [0, -0.6]]);
    for (const [x, y] of [[-0.3, -1.5], [-0.8, -1.2]] as const) pen.curve(trim, 0.09, [[x, y], [x + 0.7, y + 0.4], [x + 1.6, y + 0.62]]);
    pen.disc(trim, 0.62, -1.02, 0.16);
  }
}

// ── Animals, about one unit long, feet at y = 0, turned to the right ─────────

function drawCat(pen: Pen, fur: string, dark: string, pose: 'sit' | 'sleep' | 'walk' | 'reach') {
  const { look } = pen;
  const head = (x: number, y: number, shut = false) => pen.at(x, y, 0.24, (h) => {
    h.poly(fur, [[-0.95, -0.2], [-0.85, -1.35], [-0.2, -0.85], [0.2, -0.85], [0.85, -1.35], [0.95, -0.2]]);
    h.ball(fur, 0, 0, 1.02, 0.86);
    h.facet(fur, [-0.8, -0.2], [-0.7, -0.95], [0.7, -0.95], [0.8, -0.2]);
    if (shut) for (const side of [-1, 1]) h.arc(dark, 0.12, side * 0.42, -0.08, 0.2, 0.2, Math.PI - 0.2);
    else for (const side of [-1, 1]) h.disc(dark, side * 0.42, -0.02, 0.13, 0.2);
    h.facet(near(look, 350, 0.6), [-0.13, 0.22], [0.13, 0.22], [0, 0.38]);
    if (h.pixel > 16) for (const side of [-1, 1]) for (const dy of [0.22, 0.42]) h.line(dark, 0.05, [side * 0.55, dy], [side * 1.25, dy + (dy - 0.32) * 0.8]);
  }, 0, false, 0.1);
  if (pose === 'sleep') {
    pen.ball(fur, 0, -0.24, 0.52, 0.25);
    for (const x of [-0.14, 0.04, 0.22]) pen.curve(dark, 0.04, [[x, -0.47 + Math.abs(x) * 0.05], [x + 0.05, -0.38], [x + 0.03, -0.3]]);
    pen.limb(fur, [[-0.42, -0.14], [-0.4, -0.03], [0.05, -0.02], [0.26, -0.05]], [0.06, 0.07, 0.065, 0.05]);
    head(0.4, -0.24, true);
  } else if (pose === 'sit') {
    pen.limb(fur, [[-0.24, -0.08], [-0.5, -0.06], [-0.56, -0.3], [-0.46, -0.42]], [0.06, 0.06, 0.055, 0.04]);
    pen.form(fur, (c) => {
      c.moveTo(-0.3, 0);
      c.bezierCurveTo(-0.46, -0.4, -0.12, -0.5, -0.04, -0.78);
      c.lineTo(0.22, -0.78);
      c.quadraticCurveTo(0.3, -0.4, 0.26, 0);
      c.closePath();
    });
    pen.line(dark, 0.02, [0.12, 0], [0.12, -0.26]);
    head(0.1, -0.88);
  } else if (pose === 'walk') {
    pen.limb(fur, [[-0.4, -0.42], [-0.62, -0.56], [-0.6, -0.86], [-0.48, -0.94]], [0.05, 0.05, 0.05, 0.035]);
    for (const [x, to] of [[-0.3, -0.38], [0.22, 0.32]]) pen.limb(deep(look, fur, 0.2), [[x, -0.34], [to, 0]], [0.07, 0.05]);
    pen.blob(fur, [[-0.42, -0.5], [0, -0.52], [0.36, -0.56], [0.36, -0.3], [0, -0.24], [-0.4, -0.26]]);
    for (const [x, to] of [[-0.28, -0.2], [0.26, 0.18]]) pen.limb(fur, [[x, -0.34], [to, 0]], [0.075, 0.05]);
    for (const x of [-0.2, -0.02, 0.16]) pen.line(dark, 0.04, [x, -0.52], [x + 0.02, -0.4]);
    head(0.46, -0.68);
  } else {
    // Stands on its hind legs with a paw up
    pen.limb(fur, [[-0.1, -0.12], [-0.4, -0.04], [-0.6, -0.16], [-0.58, -0.36]], [0.05, 0.05, 0.05, 0.035]);
    pen.limb(fur, [[-0.04, -0.2], [0, 0]], [0.11, 0.06]);
    pen.limb(fur, [[0.08, -0.7], [0.32, -0.98], [0.36, -1.18]], [0.06, 0.05, 0.055]);
    pen.limb(fur, [[-0.06, -0.24], [0.02, -0.52], [0.06, -0.78]], [0.17, 0.14, 0.11]);
    pen.limb(fur, [[0.06, -0.7], [0.24, -0.6], [0.32, -0.7]], [0.06, 0.05, 0.05]);
    head(0.02, -0.98);
  }
}

function drawDog(pen: Pen, fur: string, dark: string, collar: string, sits = false) {
  const { look } = pen;
  if (sits) {
    pen.limb(fur, [[-0.26, -0.1], [-0.46, -0.16], [-0.54, -0.36]], [0.05, 0.05, 0.03]);
    pen.form(fur, (c) => {
      c.moveTo(-0.34, 0);
      c.bezierCurveTo(-0.42, -0.4, -0.06, -0.46, 0, -0.74);
      c.lineTo(0.24, -0.74);
      c.quadraticCurveTo(0.3, -0.36, 0.24, 0);
      c.closePath();
    });
  } else {
    pen.limb(fur, [[-0.42, -0.5], [-0.6, -0.66], [-0.62, -0.84]], [0.05, 0.045, 0.025]);
    for (const [x, to] of [[-0.34, -0.46], [0.24, 0.36]]) pen.limb(deep(look, fur, 0.22), [[x, -0.36], [to, 0]], [0.08, 0.05]);
    pen.blob(fur, [[-0.46, -0.56], [0, -0.56], [0.36, -0.66], [0.4, -0.36], [0.02, -0.28], [-0.42, -0.28]]);
    for (const [x, to] of [[-0.32, -0.24], [0.28, 0.18]]) pen.limb(fur, [[x, -0.38], [to, 0]], [0.085, 0.05]);
  }
  const [hx, hy] = sits ? [0.14, -0.86] : [0.46, -0.82];
  pen.line(collar, 0.07, [hx - 0.16, hy + 0.18], [hx + 0.06, hy + 0.2]);
  pen.blob(fur, [[hx - 0.2, hy - 0.12], [hx, hy - 0.22], [hx + 0.16, hy - 0.1], [hx + 0.42, hy - 0.02], [hx + 0.42, hy + 0.1], [hx + 0.1, hy + 0.18], [hx - 0.18, hy + 0.12]]);
  pen.ball(dark, hx + 0.42, hy, 0.05, 0.04, 0, 0);
  pen.disc(dark, hx + 0.1, hy - 0.06, 0.028, 0.036);
  pen.limb(deep(look, fur, 0.4), [[hx - 0.1, hy - 0.14], [hx - 0.2, hy + 0.04], [hx - 0.16, hy + 0.2]], [0.05, 0.075, 0.05]);
}

function drawCow(pen: Pen, hide: string, patch: string, nose: string) {
  const { look } = pen;
  const horn = light(look, patch, 0.6);
  for (const x of [-0.34, 0.24]) pen.limb(deep(look, hide, 0.24), [[x, -0.32], [x - 0.02, 0]], [0.07, 0.05]);
  pen.curve(deep(look, hide, 0.4), 0.03, [[-0.5, -0.62], [-0.6, -0.5], [-0.58, -0.3]]);
  pen.ball(patch, -0.58, -0.26, 0.04, 0.07);
  const body: readonly Dot[] = [[-0.52, -0.66], [-0.2, -0.7], [0.2, -0.7], [0.44, -0.72], [0.46, -0.36], [0.2, -0.24], [-0.24, -0.22], [-0.5, -0.32]];
  pen.ball(nose, -0.22, -0.22, 0.1, 0.07);
  pen.blob(hide, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.disc(patch, -0.26, -0.62, 0.17, 0.14, 0.3);
    pen.disc(patch, 0.12, -0.4, 0.15, 0.12, -0.4);
    pen.disc(patch, 0.36, -0.74, 0.14, 0.12);
  });
  for (const x of [-0.42, 0.34]) pen.limb(hide, [[x, -0.34], [x, 0]], [0.08, 0.052]);
  pen.at(0.56, -0.78, 1, (h) => {
    for (const side of [-1, 1]) h.curve(horn, 0.05, [[side * 0.09, -0.12], [side * 0.18, -0.2], [side * 0.15, -0.3]]);
    for (const side of [-1, 1]) h.limb(patch, [[side * 0.1, -0.08], [side * 0.26, -0.06]], [0.045, 0.03]);
    h.blob(hide, [[-0.14, -0.14], [0, -0.18], [0.14, -0.14], [0.14, 0.1], [0.12, 0.2], [-0.12, 0.2], [-0.14, 0.1]]);
    h.ball(nose, 0, 0.16, 0.15, 0.1);
    for (const side of [-1, 1]) {
      h.disc(look.ink, side * 0.07, -0.02, 0.024, 0.034);
      h.disc(deep(look, nose, 0.5), side * 0.06, 0.16, 0.02, 0.026);
    }
  });
}

/** Trunk up or down, with room for a cloth on its back at y = -0.95 */
function drawElephant(pen: Pen, hide: string, cloth: string, trim: string, trunk: readonly Dot[] = [[0.62, -0.72], [0.8, -0.5], [0.78, -0.26], [0.9, -0.18]]) {
  const { look } = pen;
  const shade = deep(look, hide, 0.24);
  for (const x of [-0.3, 0.26]) pen.limb(shade, [[x, -0.4], [x, -0.03]], [0.13, 0.1]);
  pen.curve(shade, 0.035, [[-0.52, -0.72], [-0.62, -0.56], [-0.6, -0.36]]);
  const body: readonly Dot[] = [[-0.52, -0.72], [-0.3, -0.95], [0.1, -0.98], [0.42, -0.9], [0.46, -0.42], [0.1, -0.32], [-0.3, -0.32], [-0.5, -0.44]];
  pen.blob(hide, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.flat(cloth, -0.3, -1.05, 0.44, 0.52, 0.04);
    pen.flat(trim, -0.3, -0.6, 0.44, 0.055);
    for (const x of [-0.24, -0.08, 0.08]) pen.disc(trim, x, -0.76, 0.045);
  });
  for (const x of [-0.38, 0.36]) {
    pen.limb(hide, [[x, -0.44], [x, -0.05]], [0.15, 0.11]);
    for (const dx of [-0.06, 0, 0.06]) pen.disc(light(look, hide, 0.5), x + dx, -0.02, 0.026, 0.02);
  }
  pen.limb(hide, trunk, [0.13, 0.1, 0.07, 0.05]);
  pen.ball(hide, 0.5, -0.82, 0.24, 0.25);
  pen.curve(look.pale, 0.05, [[0.62, -0.64], [0.72, -0.58], [0.82, -0.62]]);
  pen.disc(look.ink, 0.6, -0.86, 0.028, 0.036);
  pen.blob(light(look, hide, 0.14), [[0.32, -1.02], [0.46, -0.96], [0.46, -0.72], [0.34, -0.54], [0.16, -0.66], [0.12, -0.9]]);
}

function drawPenguin(pen: Pen, coat: string, belly: string, beak: string, wave = false) {
  for (const x of [-0.1, 0.14]) pen.ball(beak, x + 0.03, -0.03, 0.11, 0.045);
  pen.limb(coat, [[-0.2, -0.62], [-0.32, -0.42], [-0.32, -0.26]], [0.06, 0.07, 0.03]);
  pen.form(coat, (c) => {
    c.moveTo(-0.22, -0.06);
    c.bezierCurveTo(-0.38, -0.5, -0.2, -0.72, -0.18, -0.84);
    c.bezierCurveTo(-0.14, -1.06, 0.2, -1.06, 0.22, -0.84);
    c.bezierCurveTo(0.24, -0.7, 0.36, -0.5, 0.24, -0.06);
    c.closePath();
  });
  pen.form(belly, (c) => {
    c.moveTo(-0.06, -0.08);
    c.bezierCurveTo(-0.18, -0.46, -0.04, -0.62, 0.02, -0.7);
    c.bezierCurveTo(-0.04, -0.9, 0.18, -0.96, 0.19, -0.8);
    c.bezierCurveTo(0.28, -0.56, 0.3, -0.36, 0.2, -0.08);
    c.closePath();
  }, 0);
  pen.facet(beak, [0.17, -0.86], [0.36, -0.79], [0.17, -0.75]);
  pen.disc(coat, 0.12, -0.85, 0.026, 0.032);
  pen.limb(coat, wave ? [[0.16, -0.62], [0.34, -0.7], [0.42, -0.88]] : [[0.12, -0.62], [0.16, -0.42], [0.12, -0.26]], [0.055, 0.065, 0.03]);
}

// ── The tower in space ─────────

/** Drawing units: a passenger is one unit tall */
const SHAFT = 2.75;
const HALL = 3.1;
const WALL = 0.2;
const CABIN_W = 2.2;
const CABIN_H = 1.72;
/** Storeys that a cabin can reach, below one storey for the machines */
const TRAVEL = 4;
const PERIOD = HALL + SHAFT * 2 + WALL * 3;

/** Everything behind the cut moves towards the middle of the picture; the shift levels off, so that banners stay sound. */
const drift = (value: number, reach: number) => value / Math.hypot(1, value / reach) / reach;
const inSpace = (x: number, y: number, z: number): Dot => [x - z * 1.35 * drift(x, 7), y - z * 1.0 * drift(y, 4.5)];

type Rect = readonly [left: number, top: number, right: number, bottom: number];

/** The four sides of a box between two depths, in the order left, top, right, bottom */
function sidesOf([l, t, r, b]: Rect, near: number, far: number): Dot[][] {
  const front = [inSpace(l, t, near), inSpace(r, t, near), inSpace(r, b, near), inSpace(l, b, near)];
  const back = [inSpace(l, t, far), inSpace(r, t, far), inSpace(r, b, far), inSpace(l, b, far)];
  return [[front[0], back[0], back[3], front[3]], [front[0], front[1], back[1], back[0]], [front[1], back[1], back[2], front[2]], [front[3], front[2], back[2], back[3]]];
}
const faceOf = ([l, t, r, b]: Rect, z: number): Dot[] => [inSpace(l, t, z), inSpace(r, t, z), inSpace(r, b, z), inSpace(l, b, z)];
const outline = (points: readonly Dot[]) => (c: Ctx) => {
  points.forEach((point, i) => (i ? c.lineTo(...point) : c.moveTo(...point)));
  c.closePath();
};

// ── What the cabins carry: standing on y = 0, up to 2 units wide and 1.6 high ─────────

interface Things {
  wood: string;
  metal: string;
  brass: string;
  leaf: string;
  red: string;
  paper: string;
  water: string;
  cloth: string;
  cloth2: string;
  dark: string;
}
type Dress = (k: number) => Outfit;
type Load = (pen: Pen, dress: Dress, things: Things) => void;

const upright = (hands: Pose['hands'], more: Partial<Pose> = {}): Pose => ({ hip: [0, -0.45], neck: [0.01, -0.77], hands, feet: [[-0.08, 0], [0.09, 0]], ...more });
const WAITING = upright([[0.1, -0.44], [-0.02, -0.42]], { arms: [1, 1] });

const palm = (pen: Pen, { wood, leaf, cloth }: Things, x: number, high: number, lean: number) => {
  pen.limb(wood, [[x, -0.3], [x + lean * 0.4, -high * 0.6], [x + lean, -high]], [0.06, 0.045, 0.04]);
  for (let i = 0; i < 7; i++) {
    const a = Math.PI * (1.12 + (i / 6) * 0.76);
    const [cx, cy] = [Math.cos(a), Math.sin(a)];
    pen.limb(i % 2 ? leaf : deep(pen.look, leaf, 0.2), [[x + lean, -high], [x + lean + cx * 0.24, -high + cy * 0.2], [x + lean + cx * 0.46, -high + cy * 0.12 + 0.14]], [0.03, 0.07, 0.012]);
  }
  pen.poly(cloth, [[x - 0.19, -0.34], [x + 0.19, -0.34], [x + 0.14, 0], [x - 0.14, 0]]);
  pen.box(cloth, x - 0.22, -0.4, 0.44, 0.1, 0.02);
};

const suitcase = (pen: Pen, color: string, x: number, w: number, h: number) => {
  pen.arc(deep(pen.look, color, 0.5), 0.035, x, -h - 0.01, 0.07, Math.PI, TAU);
  pen.box(color, x - w / 2, -h, w, h, 0.04);
  for (const side of [-1, 1]) pen.flat(deep(pen.look, color, 0.4), x + side * w * 0.3 - 0.025, -h, 0.05, h);
};

const LOADS: readonly Load[] = [
  (pen, dress, things) => { // A small jungle with a gardener
    palm(pen, things, -0.62, 1.24, 0.1);
    palm(pen, things, 0.66, 1.02, -0.06);
    pen.at(0.02, 0, 0.98, (body) => drawPerson(body, { ...dress(0), cap: 'straw' }, upright([[0.3, -0.62], [0.26, -0.5]]), (p) => {
      p.box(things.metal, 0.2, -0.56, 0.2, 0.2, 0.03);
      p.limb(things.metal, [[0.38, -0.44], [0.52, -0.56]], [0.03, 0.02]);
    }));
  },
  (pen, dress, things) => { // Wedding party
    pen.at(-0.62, 0, 0.94, (body) => drawPerson(body, { ...dress(1), cap: 'topper', hat: things.dark, top: things.dark, low: things.dark, dress: 'trousers', striped: false, trim: things.paper }, upright([[0.16, -0.46], [0.24, -0.6]])));
    const bride = dress(0);
    pen.at(-0.16, 0, 0.94, (body) => {
      drawPerson(body, { ...bride, cap: 'none', style: 2, dress: 'robe', top: things.paper, low: things.paper, trim: things.brass }, upright([[-0.1, -0.5], [0.16, -0.6]]), (p) => {
        for (const [x, y, color] of [[0.16, -0.7, things.red], [0.24, -0.64, things.brass], [0.22, -0.74, things.cloth2]] as const) p.ball(color, x, y, 0.055, 0.055, 0, 0.012);
      });
      body.form(withAlpha(things.paper, 0.72), (c) => {
        c.moveTo(-0.02, -1.02);
        c.bezierCurveTo(-0.34, -0.9, -0.3, -0.3, -0.46, -0.02);
        c.quadraticCurveTo(-0.26, -0.04, -0.14, -0.1);
        c.quadraticCurveTo(-0.12, -0.7, -0.02, -1.02);
      }, 0.012);
    });
    // The cake is as tall as the guests
    [[0.62, 0.34], [0.46, 0.28], [0.3, 0.24]].reduce((y, [w, h], i) => {
      pen.box(i % 2 ? things.red : things.paper, 0.56 - w / 2, y - h, w, h, 0.03);
      for (let k = 0; k < 4 - i; k++) pen.disc(i % 2 ? things.paper : things.red, 0.56 - w / 2 + ((k + 0.5) / (4 - i)) * w, y - h * 0.86, 0.045);
      return y - h;
    }, -0.24);
    pen.box(things.wood, 0.2, -0.24, 0.72, 0.24, 0.02);
    for (const x of [0.5, 0.62]) pen.ball(x < 0.55 ? things.dark : things.paper, x, -1.2, 0.045, 0.08, 0, 0.012);
  },
  (pen, _, things) => { // Penguins on ice
    for (const [x, h] of [[-0.6, 0.42], [0.1, 0.3], [0.66, 0.52]] as const) {
      pen.box(light(pen.look, things.water, 0.55), x - 0.32, -h, 0.64, h, 0.04);
      pen.line(pen.look.pale, 0.03, [x - 0.2, -h + 0.08], [x - 0.02, -h + 0.08]);
    }
    pen.at(-0.6, -0.42, 0.8, (bird) => drawPenguin(bird, things.dark, things.paper, things.brass, true));
    pen.at(0.1, -0.3, 0.98, (bird) => drawPenguin(bird, things.dark, things.paper, things.brass));
    pen.at(0.68, -0.52, 0.66, (bird) => drawPenguin(bird, things.dark, things.paper, things.brass, true), 0, true);
  },
  (pen, dress, things) => { // Elephant and page
    pen.at(-0.12, 0, 1.36, (animal) => drawElephant(animal, toned(pen.look, lerpColor(things.metal, things.cloth, 0.3), pen.look.night ? 0.56 : 0.6), things.red, things.brass, [[0.62, -0.72], [0.74, -0.56], [0.7, -0.34], [0.62, -0.3]]));
    pen.at(0.76, 0, 0.72, (body) => drawPerson(body, { ...dress(0), cap: 'tarboosh', hat: things.red }, upright([[0.12, -0.44], [0.16, -0.9]], { arms: [1, 1] })), 0, true);
  },
  (pen, _, things) => { // Fish tank
    pen.box(things.wood, -0.86, -0.24, 1.72, 0.24, 0.02);
    pen.box(things.water, -0.8, -1.3, 1.6, 1.06, 0.03);
    pen.flat(light(pen.look, things.water, 0.5), -0.8, -1.3, 1.6, 0.14);
    pen.flat(things.brass, -0.8, -0.34, 1.6, 0.1);
    for (const [x, h] of [[-0.6, 0.5], [-0.5, 0.36], [0.58, 0.6]] as const) pen.limb(things.leaf, [[x, -0.34], [x + 0.07, -0.34 - h * 0.5], [x - 0.02, -0.34 - h]], [0.04, 0.05, 0.015], 0.012);
    for (const [x, y, size, color, back] of [[-0.12, -0.78, 0.5, things.red, 0], [0.42, -1.0, 0.26, things.brass, 1], [0.16, -0.5, 0.24, things.cloth2, 1], [-0.5, -1.02, 0.22, things.brass, 0]] as const) pen.at(x, y, size, (fish) => {
      fish.facet(color, [-0.36, 0], [-0.7, -0.26], [-0.62, 0], [-0.7, 0.26]);
      fish.blob(color, [[-0.44, 0], [0, -0.3], [0.46, 0.02], [0, 0.28]]);
      fish.line(things.paper, 0.07, [0.02, -0.2], [0.02, 0.2]);
      fish.disc(pen.look.ink, 0.26, -0.05, 0.05);
    }, 0, back === 1);
    for (const [x, y] of [[0.14, -0.94], [0.18, -1.06], [-0.3, -1.1]] as const) pen.arc(pen.look.pale, 0.018, x, y, 0.035, 0, TAU);
    pen.stroke(things.metal, 0.05, (c) => c.roundRect(-0.8, -1.3, 1.6, 1.06, 0.03));
  },
  (pen, dress, things) => { // Bath time does not wait
    const wear = dress(0);
    pen.at(-0.24, -0.1, 0.96, (body) => drawPerson(body, { ...wear, top: wear.skin, cap: 'bobble', striped: false }, { hip: [-0.02, -0.3], neck: [-0.06, -0.66], hands: [[0.24, -0.84], [-0.3, -0.5]], feet: [[0.3, -0.1], [0.34, -0.1]], arms: [1, -1], mood: 'sing' }, (p) => {
      p.line(things.wood, 0.045, [0.2, -0.76], [0.34, -1.06]);
      p.box(things.brass, 0.27, -1.16, 0.15, 0.13, 0.03);
    }));
    for (const x of [-0.5, 0.52]) pen.ball(things.brass, x, -0.05, 0.08);
    pen.form(things.paper, (c) => {
      c.moveTo(-0.86, -0.58);
      c.bezierCurveTo(-0.78, 0.04, -0.5, -0.06, 0, -0.06);
      c.bezierCurveTo(0.5, -0.06, 0.78, 0.04, 0.86, -0.64);
      c.closePath();
    });
    pen.box(things.paper, -0.93, -0.64, 1.86, 0.1, 0.05);
    for (const [x, y, r] of [[-0.6, -0.7, 0.12], [0.06, -0.7, 0.15], [0.3, -0.74, 0.17], [0.55, -0.7, 0.13], [0.7, -1.05, 0.08], [0.5, -1.2, 0.06]] as const) pen.ball(light(pen.look, things.water, 0.72), x, y, r, r, 0, 0.018);
  },
  (pen, dress, things) => { // A cow on the way to the roof garden
    pen.at(-0.18, 0, 1.24, (animal) => drawCow(animal, things.paper, things.dark, near(pen.look, 350, 0.74)));
    pen.at(0.74, 0, 0.94, (body) => drawPerson(body, { ...dress(0), cap: 'straw' }, upright([[0.14, -0.6], [0.06, -0.5]])), 0, true);
  },
  (pen, dress, things) => { // Candle-light dinner
    pen.at(-0.66, 0, 0.94, (body) => drawPerson(body, dress(0), { hip: [-0.04, -0.44], neck: [-0.02, -0.77], hands: [[0.3, -0.7], [0.22, -0.54]], feet: [[0.14, 0], [0.22, 0]] }, (p) => p.poly(things.red, [[0.26, -0.88], [0.38, -0.88], [0.34, -0.74], [0.3, -0.74]])));
    pen.at(0.68, 0, 0.94, (body) => drawPerson(body, dress(1), { hip: [-0.04, -0.44], neck: [-0.02, -0.77], hands: [[0.24, -0.56], [0.26, -0.66]], feet: [[0.14, 0], [0.22, 0]] }), 0, true);
    for (const x of [-0.7, 0.72]) {
      pen.box(things.wood, x - 0.2, -0.42, 0.4, 0.08, 0.02);
      for (const dx of [-0.16, 0.16]) pen.line(things.wood, 0.045, [x + dx, -0.36], [x + dx, 0]);
      pen.box(things.wood, x + Math.sign(x) * 0.2 - 0.04, -0.84, 0.08, 0.48, 0.02);
    }
    pen.form(things.paper, (c) => {
      c.moveTo(-0.38, -0.54);
      c.lineTo(0.4, -0.54);
      c.lineTo(0.46, -0.06);
      c.lineTo(-0.44, -0.06);
      c.closePath();
    });
    pen.line(things.red, 0.03, [-0.42, -0.16], [0.44, -0.16]);
    pen.box(things.brass, -0.02, -0.72, 0.06, 0.18, 0.01);
    pen.ball(things.red, -0.18, -0.58, 0.11, 0.045);
    pen.ball(light(pen.look, things.brass, 0.6), 0.01, -0.79, 0.035, 0.07);
  },
  (pen, dress, things) => { // Brass band
    pen.at(0.62, 0, 0.92, (body) => drawPerson(body, { ...dress(1), cap: 'cap' }, upright([[0.16, -0.72], [0.28, -0.6]], { mood: 'sing' }), (p) => {
      p.ball(things.red, 0.24, -0.42, 0.14, 0.26);
      p.ball(things.paper, 0.32, -0.42, 0.09, 0.24);
      p.line(things.wood, 0.03, [0.2, -0.72], [0.4, -0.56]);
    }));
    pen.at(-0.26, 0, 0.98, (body) => drawPerson(body, { ...dress(0), cap: 'cap', hat: things.red }, upright([[0.1, -0.6], [0.26, -0.56]], { mood: 'blow' }), (p) => {
      // A tuba around the player
      p.stroke(deep(p.look, things.brass, 0.6), 0.15, (c) => c.ellipse(0.06, -0.52, 0.27, 0.2, 0.2, 0, TAU));
      p.stroke(things.brass, 0.12, (c) => c.ellipse(0.06, -0.52, 0.27, 0.2, 0.2, 0, TAU));
      p.limb(things.brass, [[-0.2, -0.54], [-0.3, -0.96], [-0.26, -1.16]], [0.06, 0.09, 0.14]);
      p.poly(things.brass, [[-0.42, -1.12], [-0.58, -1.42], [0.0, -1.48], [-0.1, -1.14]]);
      p.ball(deep(p.look, things.brass, 0.34), -0.29, -1.45, 0.29, 0.08, -0.08);
    }));
  },
  (pen, dress, things) => { // Books up to the ceiling
    pen.box(things.wood, -0.92, -1.5, 1.2, 1.5, 0.02);
    const colors = [things.red, things.cloth, things.brass, things.leaf, things.cloth2, things.paper];
    for (let row = 0; row < 4; row++) {
      const y = -0.08 - row * 0.36;
      pen.flat(deep(pen.look, things.wood, 0.5), -0.86, y - 0.3, 1.08, 0.3);
      for (let i = 0; i < 9; i++) pen.flat(colors[(i * 5 + row * 2) % 6], -0.85 + i * 0.12, y - 0.18 - ((i * 7 + row * 3) % 4) * 0.032, 0.105, 0.18 + ((i * 7 + row * 3) % 4) * 0.032);
    }
    pen.at(0.56, 0, 0.98, (body) => {
      body.box(things.red, -0.24, -0.3, 0.46, 0.3, 0.05);
      drawPerson(body, dress(0), { hip: [0.0, -0.34], neck: [0.04, -0.68], hands: [[0.26, -0.56], [0.24, -0.52]], feet: [[0.2, 0], [0.28, 0]], nod: 0.24 }, (p) => p.poly(things.cloth2, [[0.16, -0.54], [0.18, -0.76], [0.36, -0.74], [0.34, -0.52]]));
    }, 0, true);
  },
  (pen, _, things) => { // Snow people in a fridge mood
    for (const [x, size, hat] of [[-0.4, 1, things.dark], [0.5, 0.74, things.red]] as const) pen.at(x, 0, size, (snow) => {
      snow.ball(things.paper, 0, -0.36, 0.42, 0.38);
      snow.ball(things.paper, 0, -0.88, 0.29, 0.27);
      snow.limb(things.wood, [[0.24, -0.92], [0.5, -1.12]], [0.025, 0.02]);
      snow.limb(things.wood, [[-0.24, -0.92], [-0.48, -0.74]], [0.025, 0.02]);
      snow.ball(things.paper, 0, -1.24, 0.2);
      for (const dx of [-0.02, 0.11]) snow.disc(snow.look.ink, dx, -1.28, 0.022);
      snow.facet(things.red, [0.05, -1.24], [0.3, -1.2], [0.05, -1.17]);
      snow.box(things.cloth, -0.21, -1.12, 0.42, 0.1, 0.05);
      snow.box(things.cloth, -0.2, -1.08, 0.1, 0.3, 0.03);
      snow.box(hat, -0.16, -1.62, 0.32, 0.24, 0.02);
      snow.box(hat, -0.25, -1.41, 0.5, 0.07, 0.03);
      for (const y of [-0.92, -0.78]) snow.disc(snow.look.ink, 0.04, y, 0.026);
    }, 0, x > 0);
  },
  (pen, dress, things) => { // Moves house with everything
    pen.box(things.wood, -0.86, -0.52, 0.72, 0.52, 0.02);
    pen.line(things.paper, 0.05, [-0.5, -0.52], [-0.5, 0]);
    pen.box(things.brass, -0.76, -0.9, 0.52, 0.38, 0.02);
    pen.poly(things.red, [[-0.68, -1.12], [-0.3, -1.12], [-0.4, -1.42], [-0.58, -1.42]]);
    pen.line(things.metal, 0.04, [-0.49, -1.12], [-0.49, -0.9]);
    pen.at(0.02, 0, 0.98, (body) => drawPerson(body, dress(0), upright([[0.34, -0.72], [0.3, -0.62]], { neck: [-0.03, -0.77], mood: 'grim' }), (p) => {
      // A pile of boxes that leans
      for (const [x, y, w, h, color] of [[0.2, -0.86, 0.5, 0.32, things.paper], [0.24, -1.12, 0.4, 0.26, things.cloth], [0.22, -1.34, 0.34, 0.22, things.wood]] as const) {
        p.box(color, x, y, w, h, 0.015);
        p.line(deep(p.look, color, 0.3), 0.03, [x + w / 2, y], [x + w / 2, y + h]);
      }
    }));
    pen.at(0.78, 0, 0.6, (cat) => drawCat(cat, things.dark, things.brass, 'sit'), 0, true);
  },
  (pen, dress, things) => { // Astronaut and rocket model
    pen.at(-0.4, 0, 1, (suit) => {
      suit.box(things.metal, -0.26, -0.86, 0.24, 0.42, 0.05);
      drawPerson(suit, { ...dress(0), cap: 'none', top: things.paper, low: things.paper, shoe: things.metal, dress: 'trousers', striped: false }, upright([[0.26, -0.62], [0.22, -0.92]], { arms: [1, 1] }));
      suit.ball(withAlpha(light(pen.look, things.water, 0.5), 0.4), 0.02, -0.9, 0.2, 0.2, 0, 0.03);
      suit.arc(pen.look.pale, 0.03, 0.02, -0.9, 0.14, 3.5, 4.5);
      suit.box(things.red, -0.05, -0.68, 0.12, 0.08, 0.01);
    });
    pen.at(0.52, 0, 1, (rocket) => {
      for (const side of [-1, 1]) rocket.poly(things.red, [[side * 0.16, -0.42], [side * 0.36, -0.08], [side * 0.34, 0], [side * 0.14, -0.14]]);
      rocket.form(things.paper, (c) => {
        c.moveTo(-0.18, -0.12);
        c.bezierCurveTo(-0.28, -0.7, -0.14, -1.0, 0, -1.3);
        c.bezierCurveTo(0.14, -1.0, 0.28, -0.7, 0.18, -0.12);
        c.closePath();
      });
      rocket.form(things.red, (c) => {
        c.moveTo(-0.12, -0.98);
        c.quadraticCurveTo(-0.08, -1.14, 0, -1.3);
        c.quadraticCurveTo(0.08, -1.14, 0.12, -0.98);
        c.closePath();
      });
      rocket.ball(things.water, 0, -0.7, 0.09);
    });
  },
  (pen, dress, things) => { // Mountains of washing
    pen.at(0.1, 0, 0.98, (body) => drawPerson(body, { ...dress(0), cap: 'scarf' }, upright([[0.3, -0.9], [-0.24, -0.86]], { arms: [1, -1], mood: 'wow' })));
    for (const [x, w, h] of [[-0.56, 0.66, 0.44], [0.62, 0.6, 0.4]] as const) {
      [things.red, things.paper, things.cloth, things.brass, things.cloth2].forEach((color, i) => pen.ball(color, x - w * 0.3 + (i % 3) * w * 0.3, -h - 0.04 - Math.floor(i / 3) * 0.17, 0.18, 0.13, i * 0.7));
      pen.poly(things.wood, [[x - w * 0.54, -h], [x + w * 0.54, -h], [x + w * 0.44, 0], [x - w * 0.44, 0]]);
      for (const y of [-0.12, -0.24]) pen.line(deep(pen.look, things.wood, 0.35), 0.022, [x - w * 0.46, y], [x + w * 0.46, y]);
      pen.box(things.wood, x - w * 0.58, -h - 0.05, w * 1.16, 0.09, 0.03);
    }
  },
  (pen, dress, things) => { // The giraffe needs the hatch
    const hide = things.brass;
    for (const x of [-0.5, -0.32, 0.04, 0.2]) pen.limb(x === -0.32 || x === 0.04 ? hide : deep(pen.look, hide, 0.24), [[x, -0.7], [x, 0]], [0.06, 0.04]);
    pen.blob(hide, [[-0.62, -0.92], [-0.2, -1.0], [0.22, -1.08], [0.32, -0.8], [0.1, -0.62], [-0.54, -0.62]]);
    pen.limb(hide, [[0.2, -0.86], [0.38, -1.3], [0.46, -2.3]], [0.16, 0.1, 0.08]);
    for (const [x, y, r] of [[-0.44, -0.8, 0.08], [-0.24, -0.88, 0.08], [-0.04, -0.78, 0.09], [0.16, -0.9, 0.07], [0.3, -1.14, 0.055], [0.4, -1.46, 0.05], [0.42, -1.72, 0.045], [0.45, -1.98, 0.04]] as const) pen.disc(deep(pen.look, things.wood, 0.12), x, y, r, r * 0.86, 0.4);
    pen.blob(hide, [[0.36, -2.4], [0.5, -2.52], [0.82, -2.34], [0.8, -2.22], [0.46, -2.24]]);
    for (const x of [0.42, 0.5]) {
      pen.line(hide, 0.035, [x, -2.46], [x - 0.02, -2.6]);
      pen.disc(deep(pen.look, things.wood, 0.3), x - 0.02, -2.62, 0.035);
    }
    pen.limb(hide, [[0.4, -2.42], [0.24, -2.4]], [0.04, 0.02]);
    pen.disc(pen.look.ink, 0.56, -2.4, 0.03);
    pen.at(0.72, 0, 0.8, (body) => drawPerson(body, dress(0), upright([[0.14, -0.46], [0.1, -0.98]], { nod: -0.4, mood: 'wow' })), 0, true);
  },
];

/** The piano does not fit: drawn across the door, with the hall on its left */
function drawStuckPiano(pen: Pen, dress: Dress, things: Things) {
  pen.at(0.98, 0, 0.94, (body) => drawPerson(body, dress(1), { hip: [0.08, -0.42], neck: [-0.12, -0.7], hands: [[-0.36, -0.66], [-0.34, -0.56]], feet: [[-0.06, 0], [0.26, 0]], arms: [-1, -1], legs: [1, 1], back: true, mood: 'grim' }));
  const body = distinct(things.dark, [things.dark], 0);
  for (const x of [-0.62, 0.02, 0.5]) {
    pen.poly(body, [[x - 0.05, -0.4], [x + 0.05, -0.4], [x + 0.03, -0.04], [x - 0.03, -0.04]]);
    pen.ball(things.brass, x, -0.03, 0.04);
  }
  pen.form(body, (c) => {
    c.moveTo(-0.8, -0.72);
    c.lineTo(0.64, -0.72);
    c.quadraticCurveTo(0.74, -0.56, 0.6, -0.38);
    c.lineTo(-0.8, -0.38);
    c.closePath();
  }, undefined, light(pen.look, things.dark, 0.35));
  pen.form(body, (c) => { // The lid is up
    c.moveTo(-0.5, -0.74);
    c.lineTo(0.62, -0.74);
    c.bezierCurveTo(0.7, -1.06, 0.3, -1.08, 0.14, -1.24);
    c.quadraticCurveTo(-0.1, -1.46, -0.34, -1.42);
    c.closePath();
  }, undefined, light(pen.look, things.dark, 0.35));
  pen.form(things.brass, (c) => {
    c.moveTo(-0.4, -0.78);
    c.lineTo(0.52, -0.78);
    c.bezierCurveTo(0.54, -1.0, 0.26, -1.02, 0.1, -1.16);
    c.quadraticCurveTo(-0.1, -1.34, -0.28, -1.32);
    c.closePath();
  }, 0);
  for (let i = 0; i < 6; i++) pen.line(things.dark, 0.016, [-0.32 + i * 0.13, -0.78], [-0.24 + i * 0.1, -1.24 + i * 0.05]);
  pen.box(things.paper, -0.94, -0.62, 0.2, 0.09, 0.01);
  for (const x of [-0.9, -0.85, -0.8]) pen.flat(things.dark, x, -0.62, 0.02, 0.05);
  // One plays on, one pushes
  pen.at(-1.28, 0, 0.94, (figure) => drawPerson(figure, dress(0), { hip: [-0.1, -0.4], neck: [0.06, -0.68], hands: [[0.32, -0.66], [0.3, -0.56]], feet: [[-0.3, 0], [-0.02, 0]], mood: 'grim' }));
  for (const [x, y] of [[-1.02, -1.06], [-0.92, -1.24], [-1.12, -1.2]] as const) pen.line(things.paper, 0.035, [x, y], [x + (x + 1.02) * 0.6, y - 0.1]);
}

// ── People in the queues, turned to the lift ─────────

const QUEUE: readonly ((pen: Pen, wear: Outfit, things: Things) => void)[] = [
  (pen, wear, things) => { // On the way to the station
    suitcase(pen, things.wood, -0.3, 0.34, 0.4);
    drawPerson(pen, wear, upright([[0.14, -0.44], [0.12, -0.42]]));
  },
  (pen, wear, things) => drawPerson(pen, wear, upright([[0.1, -0.46], [0.18, -0.74]], { nod: 0.2, mood: 'grim' }), (p) => p.disc(things.brass, 0.13, -0.68, 0.035)), // Looks at the watch
  (pen, wear, things) => { // Has waited for so long that the suitcase is a chair
    suitcase(pen, things.red, -0.04, 0.5, 0.32);
    drawPerson(pen, wear, { hip: [-0.04, -0.38], neck: [0.05, -0.69], hands: [[0.24, -0.62], [0.16, -0.56]], feet: [[0.2, 0], [0.26, 0]], nod: 0.2, mood: 'sleep' });
  },
  (pen, wear, things) => // Flowers for somebody upstairs
    drawPerson(pen, wear, upright([[0.12, -0.5], [0.22, -0.64]]), (p) => {
      p.facet(things.leaf, [0.14, -0.72], [0.36, -0.76], [0.24, -0.5]);
      for (const [x, y, color] of [[0.14, -0.78, things.red], [0.24, -0.84, things.brass], [0.34, -0.8, things.red], [0.25, -0.73, things.paper]] as const) p.ball(color, x, y, 0.055, 0.055, 0, 0.012);
    }),
  (pen, wear, things) => { // Skis in the city
    for (const x of [-0.12, -0.06]) pen.limb(things.red, [[x, 0], [x + 0.02, -1.36], [x + 0.1, -1.46]], [0.025, 0.025, 0.02]);
    drawPerson(pen, { ...wear, cap: 'bobble' }, upright([[-0.08, -0.72], [0.12, -0.48]], { arms: [-1, 1] }));
  },
  (pen, wear, things) => { // The dog pulls
    pen.at(0.46, 0, 0.56, (dog) => drawDog(dog, things.brass, pen.look.ink, things.red, true));
    pen.line(things.red, 0.024, [0.16, -0.5], [0.5, -0.42]);
    drawPerson(pen, wear, upright([[0.16, -0.52], [-0.02, -0.44]]));
  },
  (pen, wear, things) => drawPerson(pen, wear, upright([[0.3, -0.72], [0.26, -0.7]]), (p) => { // Balances a cake
    p.box(things.paper, 0.12, -0.8, 0.4, 0.05, 0.02);
    p.box(things.red, 0.16, -0.98, 0.32, 0.18, 0.03);
    p.flat(things.paper, 0.16, -0.98, 0.32, 0.06, 0.03);
    p.ball(things.red, 0.32, -1.02, 0.04);
  }),
];

// ── Cabins ─────────

interface Cabin {
  kind: number;
  rect: Rect;
  main: string;
  trim: string;
  inner: string;
}

function drawCabinBack(pen: Pen, { kind, rect, main, trim, inner }: Cabin, things: Things) {
  const { look, ctx } = pen;
  const [near0, far] = [0.14, 0.86];
  const outside = sidesOf(rect, near0, far);
  const shell = kind === 1 ? deep(look, trim, 0.35) : deep(look, main, 0.38);
  outside.forEach((side, i) => pen.poly(i === 1 ? light(look, shell, 0.16) : shell, side));
  const front = faceOf(rect, near0);
  pen.clip(outline(front), () => {
    pen.poly(inner, faceOf(rect, far));
    const [left, top, right, bottom] = outside;
    pen.poly(deep(look, inner, 0.13), left, 0.012);
    pen.poly(deep(look, inner, 0.2), right, 0.012);
    pen.poly(light(look, inner, 0.45), top, 0.012);
    pen.poly(kind === 3 ? things.wood : deep(look, trim, 0.24), bottom, 0.012);
    const [l, t, r, b] = rect;
    const at = (u: number, v: number): Dot => inSpace(mix(l, r, u), mix(t, b, v), far);
    if (kind === 0) for (const u of [0.04, 0.36, 0.68]) { // Panelled wood with a mirror
      pen.poly(light(look, inner, 0.12), [at(u, 0.62), at(u + 0.28, 0.62), at(u + 0.28, 0.94), at(u, 0.94)], 0.016);
      pen.poly(u === 0.36 ? light(look, things.water, 0.5) : light(look, inner, 0.12), [at(u, 0.1), at(u + 0.28, 0.1), at(u + 0.28, 0.54), at(u, 0.54)], 0.016);
    }
    if (kind === 1) pen.stroke(trim, 0.02, (c) => { // Lattice
      for (let i = -6; i < 11; i++) for (const way of [0, 1]) {
        c.moveTo(...at(i / 10 + way * 0.6, 0));
        c.lineTo(...at(i / 10 + (1 - way) * 0.6, 1));
      }
    });
    if (kind === 2) for (const u of [0.25, 0.5, 0.75]) pen.line(light(look, inner, 0.5), 0.05, at(u, 0), at(u, 1));
    if (kind === 3) for (let i = 1; i < 7; i++) pen.line(deep(look, inner, 0.24), 0.03, at(0, i / 7), at(1, i / 7));
    if (kind === 4) { // Velvet buttons
      for (let row = 0; row < 4; row++) for (let i = 0; i < 6; i++) pen.disc(trim, ...at((i + 0.3 + (row % 2) * 0.4) / 6, 0.14 + row * 0.2), 0.03);
    }
    if (kind === 5) for (let i = 0; i < 5; i++) pen.poly(i % 2 ? light(look, inner, 0.3) : inner, [at(i / 5, 0), at((i + 1) / 5, 0), at((i + 1) / 5, 1), at(i / 5, 1)], 0);
    // Lamp on the ceiling, and its light
    const [lx, ly] = inSpace((l + r) / 2, t, 0.5);
    ctx.globalAlpha = look.night ? 0.3 : 0.4;
    pen.facet(light(look, things.brass, 0.7), [lx - 0.3, ly], [lx + 0.3, ly], inSpace(r - 0.1, b, 0.5), inSpace(l + 0.1, b, 0.5));
    ctx.globalAlpha = 1;
    pen.ball(light(look, things.brass, 0.75), lx, ly + 0.03, 0.3, 0.07);
  });
}

function drawCabinFront(pen: Pen, { kind, rect, main, trim }: Cabin, things: Things, open: number) {
  const { look } = pen;
  const [[l, t], , [r, b]] = faceOf(rect, 0.14);
  const [w, h] = [r - l, b - t];
  const edge = 0.1;
  if (kind === 2) {
    // A glass front shines
    for (const [u, wide] of [[0.12, 0.1], [0.26, 0.04]] as const) pen.facet(withAlpha(look.pale, 0.42), [l + w * u, b], [l + w * (u + wide), b], [l + w * (u + wide + 0.2), t], [l + w * (u + 0.2), t]);
  }
  if (kind === 1 || kind === 3) {
    // Folding gate, half closed on the side away from the door
    const from = open < 0 ? l + w * 0.76 : l;
    const wide = w * 0.24;
    pen.stroke(trim, 0.028, (c) => {
      for (let i = 0; i <= 3; i++) {
        c.moveTo(from + (i / 3) * wide, t);
        c.lineTo(from + (i / 3) * wide, b);
      }
      for (let k = 0; k < 6; k++) {
        c.moveTo(from, t + (k / 6) * h);
        c.lineTo(from + wide, t + ((k + 1) / 6) * h);
        c.moveTo(from + wide, t + (k / 6) * h);
        c.lineTo(from, t + ((k + 1) / 6) * h);
      }
    });
  }
  if (kind === 4) for (const side of [-1, 1]) {
    const x = side < 0 ? l : r;
    pen.form(main, (c) => { // Curtains
      c.moveTo(x, t);
      c.lineTo(x - side * w * 0.3, t);
      c.quadraticCurveTo(x - side * w * 0.24, t + h * 0.4, x - side * 0.1, t + h * 0.56);
      c.lineTo(x - side * 0.14, b);
      c.lineTo(x, b);
      c.closePath();
    });
  }
  const { ctx } = pen;
  ctx.beginPath();
  ctx.rect(l - edge, t - edge, w + edge * 2, h + edge * 2);
  if (kind === 2) ctx.roundRect(l + 0.02, t + 0.02, w - 0.04, h - 0.04, 0.34);
  else ctx.rect(l, t, w, h);
  ctx.lineWidth = Math.max(pen.rim, 1.2 / pen.pixel);
  ctx.strokeStyle = deep(look, main, 0.72);
  ctx.stroke();
  ctx.fillStyle = main;
  ctx.fill('evenodd');
  pen.flat(light(look, main, 0.4), l - edge + 0.02, t - edge + 0.02, w + edge * 2 - 0.04, 0.03);
  if (kind === 3) for (let i = 0; i < 9; i++) pen.facet(i % 2 ? look.ink : things.brass, [l - edge + (i / 9) * (w + 0.2), b], [l - edge + ((i + 1) / 9) * (w + 0.2), b], [l - edge + ((i + 1) / 9) * (w + 0.2) - 0.05, b + edge], [l - edge + (i / 9) * (w + 0.2) - 0.05, b + edge]);
  else for (const x of [l + w * 0.2, l + w * 0.5, l + w * 0.8]) pen.disc(trim, x, b + edge / 2, 0.03);
}

/** Beam, wheel and lamps on top of a cabin */
function drawCabinTop(pen: Pen, { kind, rect, main, trim }: Cabin, things: Things) {
  const { look } = pen;
  const [cx, cy] = inSpace((rect[0] + rect[2]) / 2, rect[1], 0.5);
  if (kind === 1 || kind === 4) pen.form(kind === 1 ? trim : main, (c) => {
    c.moveTo(cx - 0.86, cy);
    c.bezierCurveTo(cx - 0.7, cy - 0.34, cx - 0.2, cy - 0.2, cx, cy - 0.5);
    c.bezierCurveTo(cx + 0.2, cy - 0.2, cx + 0.7, cy - 0.34, cx + 0.86, cy);
    c.closePath();
  });
  pen.box(things.metal, cx - 0.5, cy - 0.13, 1, 0.12, 0.02);
  for (const side of [-1, 1]) pen.line(things.metal, 0.045, [cx + side * 0.44, cy - 0.12], [cx, cy - 0.46]);
  pen.ball(things.metal, cx, cy - 0.46, 0.15);
  pen.ball(deep(look, things.metal, 0.4), cx, cy - 0.46, 0.05, 0.05, 0, 0);
}

function drawMechanic(pen: Pen, wear: Outfit, things: Things, busy: boolean) {
  const suit: Outfit = { ...wear, cap: 'helmet', hat: things.brass, dress: 'trousers', low: things.cloth, top: distinct(things.cloth, [things.paper, things.red], 90) };
  pen.box(things.red, 0.34, -0.2, 0.34, 0.18, 0.02);
  pen.arc(things.metal, 0.03, 0.51, -0.2, 0.07, Math.PI, TAU);
  if (busy) drawPerson(pen, suit, { hip: [-0.04, -0.42], neck: [0.08, -0.72], hands: [[0.32, -0.76], [0.26, -0.6]], feet: [[-0.16, 0], [0.1, 0]] }, (p) => p.limb(things.metal, [[0.22, -0.56], [0.42, -0.84]], [0.02, 0.035]));
  else drawPerson(pen, suit, { hip: [0, -0.08], neck: [-0.04, -0.42], hands: [[0.16, -0.4], [0.14, -0.36]], feet: [[0.34, 0.0], [0.4, 0.0]], nod: 0.1 }, (p) => {
    p.facet(things.brass, [0.1, -0.44], [0.26, -0.48], [0.22, -0.36]);
    p.facet(things.leaf, [0.1, -0.43], [0.25, -0.46], [0.24, -0.43], [0.11, -0.4]);
  });
}

// scheme-mode: semantic — bg tints the halls, foregrounds for cabins, loads and people
export const elevatorTowerShafts: PatternGenerator = {
  name: 'elevator-tower-shafts',
  displayName: 'Elevator Tower Shafts',
  description:
    'A tower cut open to show its lifts in deep shafts: glowing cabins with palm trees, a wedding party, penguins, an elephant and a grand piano that is stuck, with ropes, counterweights, a mechanic on the roof and queues on every floor.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cabinSize = getParam(options, paramDefs, 'cabinSize');
    const traffic = getParam(options, paramDefs, 'traffic');
    const floors = getParam(options, paramDefs, 'floors');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.152 * cabinSize, 24);
    const [slideX, slideY, firstHue, firstLoad, strideRoll, phaseRoll] = rolls(forkRand(rand), 6);
    const stride = pick([1, 3, 7, 9], strideRoll);
    const shaftAt = forkPlaces(rand);
    const hallAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const storey = mix(2.9, 2.18, floors);
    const offX = (slideX - 0.5) * PERIOD;
    const offY = (slideY - 0.5) * storey;
    const colors = single ? [look.brights[0], look.brights[1], look.brights[2]] : look.brights;
    const things: Things = {
      wood: near(look, 28, night ? 0.52 : 0.46),
      metal: toned(look, lerpColor(near(look, 215, 0.6), pale, 0.4), night ? 0.62 : 0.64),
      brass: near(look, 45, night ? 0.78 : 0.72),
      leaf: near(look, 135, night ? 0.56 : 0.42),
      red: near(look, 6, single ? 0.3 : 0.46),
      paper: toned(look, pale, night ? 0.94 : 0.98),
      water: near(look, 205, night ? 0.5 : 0.5),
      cloth: near(look, 215, night ? 0.5 : 0.4),
      cloth2: near(look, 300, night ? 0.56 : 0.46),
      dark: toned(look, near(look, 230, 0.12), night ? 0.16 : 0.08),
    };
    const abyss = toned(look, near(look, 225, 0.16), night ? 0.1 : single ? 0.12 : 0.16);
    const shaftSide = light(look, abyss, night ? 0.1 : 0.12);
    const slab = night ? toned(look, lerpColor(bg, near(look, 30, 0.5), 0.4), 0.36) : toned(look, lerpColor(pale, near(look, 25, 0.7), 0.24), single ? 0.92 : 0.86);
    const glow = light(look, near(look, 45, 0.84), 0.2);
    const floorRange: [number, number] = [Math.floor((-halfY - offY) / storey) - 1, Math.ceil((halfY - offY) / storey) + 1];
    const yOf = (k: number) => offY + k * storey;

    /** Cabins of one shaft: a number per shaft, then the groups of storeys that share a machine room */
    const cabinsOf = (id: number) => {
      // Neighbours never have their machines on the same floor
      const phase = wrap(id * 2 + Math.floor(phaseRoll * (TRAVEL + 1)), TRAVEL + 1);
      const groups: { foot: number; cabins: { floor: number; index: number; extra: Rand }[] }[] = [];
      for (let g = Math.floor((floorRange[0] - phase) / (TRAVEL + 1)) - 1; g * (TRAVEL + 1) + phase <= floorRange[1] + TRAVEL + 1; g++) {
        const foot = g * (TRAVEL + 1) + phase; // The floor line below the lowest storey
        const rest = shaftAt(id, g);
        const [a, b, settleA, settleB, onlyOne] = rolls(rest, 5);
        const settle = (value: number, roll: number) => (roll < 0.55 ? Math.round(value) : value);
        const low = settle(a * 1.2, settleA);
        const high = settle(2 + b, settleB);
        const spots = onlyOne < traffic * 1.1 ? [low, high] : [a < 0.5 ? low : high];
        groups.push({ foot, cabins: spots.map((up, k) => ({ floor: foot - up, index: wrap((id * 4 + wrap(g, 2) * 2 + k) * stride + Math.floor(firstLoad * (LOADS.length + 1)), LOADS.length + 1), extra: shaftAt(id, g, k + 1) })) });
      }
      return groups;
    };

    const strip = (x: number, w: number) => x + w > -halfX && x < halfX;
    for (let col = Math.floor((-halfX - offX) / PERIOD) - 1; offX + col * PERIOD < halfX; col++) {
      const x0 = offX + col * PERIOD;

      // ── The hall
      const hall: Dot = [x0 + WALL, x0 + WALL + HALL];
      if (strip(x0, HALL + WALL * 2)) for (let k = floorRange[0]; k <= floorRange[1]; k++) {
        const [top, bottom] = [yOf(k - 1) + 0.09, yOf(k) - 0.09];
        const place = hallAt(col, k);
        const [hueRoll, deco, count, side, firstWho] = rolls(place, 5);
        const hue = colors[wrap(k * 2 + col + Math.floor(firstHue * 7) + (hueRoll < 0.3 ? 1 : 0), colors.length)];
        const wall = night ? toned(look, lerpColor(bg, hue, 0.45), 0.24) : lerpColor(bg, toned(look, hue, 0.66), single ? 0.4 : 0.62);
        const rect: Rect = [hall[0], top, hall[1], bottom];
        const [left, ceiling, right, floor] = sidesOf(rect, 0, 0.8);
        pen.clip((c) => c.rect(hall[0], top, HALL, bottom - top), () => {
          pen.poly(wall, faceOf(rect, 0.8), 0.012);
          pen.poly(deep(look, wall, 0.12), left, 0.012);
          pen.poly(deep(look, wall, 0.18), right, 0.012);
          pen.poly(light(look, wall, 0.4), ceiling, 0.012);
          pen.poly(deep(look, wall, 0.36), floor, 0.012);
          const back = (u: number, v: number): Dot => inSpace(mix(hall[0], hall[1], u), mix(top, bottom, v), 0.8);
          for (let i = 1; i < 12; i += 2) pen.poly(light(look, wall, 0.16), [back(i / 12, 0), back((i + 1) / 12, 0), back((i + 1) / 12, 0.68), back(i / 12, 0.68)], 0);
          pen.line(deep(look, wall, 0.3), 0.035, back(0, 0.69), back(1, 0.69));
          const [dx, dy] = back(0.5, 1);
          pen.at(dx, dy, 1, (room) => {
            if (deco < 0.3) { // A door ajar
              room.box(light(look, wall, 0.5), -0.44, -1.46, 0.88, 1.46, 0.02);
              room.box(toned(look, colors[wrap(k + 2, colors.length)], night ? 0.36 : 0.36), -0.36, -1.38, 0.72, 1.38, 0.02);
              room.disc(things.brass, 0.24, -0.66, 0.045);
              for (const y of [-1.24, -0.6]) room.stroke(light(look, wall, 0.2), 0.02, (c) => c.rect(-0.24, y, 0.36, 0.44));
            } else if (deco < 0.55) { // Pictures
              for (const [px, w, h] of [[-0.62, 0.6, 0.5], [0.2, 0.5, 0.66]] as const) {
                room.box(things.brass, px - w / 2, -1.5, w, h, 0.02);
                room.flat(light(look, things.water, 0.4), px - w / 2 + 0.06, -1.44, w - 0.12, h - 0.12);
                room.facet(things.leaf, [px - w / 2 + 0.06, -1.5 + h - 0.06], [px - 0.02, -1.5 + h * 0.4], [px + w / 2 - 0.06, -1.5 + h - 0.06]);
              }
            } else if (deco < 0.8) { // Potted plant
              for (const [px, py] of [[-0.36, -0.9], [-0.16, -1.2], [0.14, -1.24], [0.38, -0.88]] as const) room.limb(things.leaf, [[0, -0.36], [px * 0.6, py * 0.8], [px, py]], [0.03, 0.1, 0.02]);
              room.poly(things.red, [[-0.24, -0.42], [0.24, -0.42], [0.16, 0], [-0.16, 0]]);
            } else { // Window to the sky
              room.box(light(look, wall, 0.55), -0.6, -1.52, 1.2, 0.92, 0.02);
              room.flat(night ? toned(look, near(look, 225, 0.2), 0.14) : light(look, things.water, 0.4), -0.52, -1.44, 1.04, 0.76);
              if (night) for (const [px, py] of [[-0.3, -1.2], [0.2, -1.3], [0.34, -0.9]]) room.disc(things.paper, px, py, 0.03);
              else for (const [px, r] of [[-0.12, 0.13], [0.06, 0.18], [0.24, 0.12]]) room.disc(pale, px, -1.04, r, r * 0.7);
              room.line(light(look, wall, 0.55), 0.05, [0, -1.48], [0, -0.64]);
            }
          }, 0, false, 0.018);
        });

        // Doors of the two lifts, and the queue
        const nextTo = [cabinsOf(col * 2 - 1), cabinsOf(col * 2)];
        for (const end of [0, 1]) {
          const near0 = nextTo[end].flatMap((group) => group.cabins).reduce((best, cabin) => (Math.abs(cabin.floor - k) < Math.abs(best) ? cabin.floor - k : best), 9);
          const x = end ? hall[1] : hall[0];
          const inward = end ? -1 : 1;
          // A hand that turns and a lamp show where the lift is
          const [px, py] = [x + inward * 0.36, bottom - 1.72];
          pen.line(things.metal, 0.05, [x, py], [px, py]);
          pen.form(things.brass, (c) => {
            c.arc(px, py, 0.27, Math.PI, TAU);
            c.closePath();
          });
          pen.form(things.paper, (c) => {
            c.arc(px, py - 0.02, 0.2, Math.PI, TAU);
            c.closePath();
          }, 0);
          const turn = Math.PI * (1.5 + clamp(-near0 / 3, -1, 1) * 0.42);
          pen.line(things.red, 0.04, [px, py - 0.02], [px + Math.cos(turn) * 0.18, py - 0.02 + Math.sin(turn) * 0.18]);
          pen.ball(Math.abs(near0) < 0.3 ? glow : deep(look, things.red, 0.3), px, py + 0.09, 0.07);
        }
        const people = Math.round((0.5 + count * 2.6) * traffic);
        const toRight = side < 0.5;
        const jam = nextTo[toRight ? 1 : 0].some((group) => group.cabins.some((cabin) => cabin.index === LOADS.length && Math.abs(cabin.floor - k) < 0.01));
        for (let i = 0; i < Math.max(1, people); i++) {
          const wear = outfitOf(look, forkRand(place), wall, ['none', 'none', 'cap', 'scarf', 'brim', 'beret', 'none']);
          const who = Math.floor(firstWho * 7) + i * 3;
          const x = toRight ? hall[1] - 0.52 - (i + (jam ? 1.9 : 0)) * 0.78 : hall[0] + 0.52 + (i + (jam ? 1.9 : 0)) * 0.78;
          if (x > hall[1] - 0.3 || x < hall[0] + 0.3) continue;
          const [px, py] = inSpace(x, bottom, 0.32);
          pen.disc(withAlpha(ink, 0.26), px, py, 0.26, 0.05);
          pen.at(px, py, 0.98, (body) => QUEUE[who % QUEUE.length](body, wear, things), 0, !toRight);
        }
      }

      // ── Two shafts side by side
      for (const which of [0, 1]) {
        const l = x0 + WALL * 2 + HALL + which * (SHAFT + WALL);
        const r = l + SHAFT;
        if (!strip(l - 0.6, SHAFT + 1.2)) continue;
        const id = col * 2 + which;
        const cx = (l + r) / 2;
        const groups = cabinsOf(id);
        const [weightX] = inSpace(which ? l + 0.3 : r - 0.3, 0, 0.92);
        pen.clip((c) => c.rect(l, -halfY - 1, SHAFT, halfY * 2 + 2), () => {
          pen.flat(abyss, l, -halfY - 1, SHAFT, halfY * 2 + 2);
          const [bl, br] = [inSpace(l, 0, 1)[0], inSpace(r, 0, 1)[0]];
          if (bl > l) pen.flat(shaftSide, l, -halfY - 1, bl - l, halfY * 2 + 2);
          if (br < r) pen.flat(shaftSide, br, -halfY - 1, r - br, halfY * 2 + 2);
          pen.stroke(light(look, abyss, night ? 0.2 : 0.16), 0.022, (c) => { // Joints of the wall
            for (let k = floorRange[0] * 3; k <= floorRange[1] * 3; k++) {
              const y = yOf(k / 3);
              c.moveTo(...inSpace(l, y, 0));
              c.lineTo(...inSpace(l, y, 1));
              c.lineTo(...inSpace(r, y, 1));
              c.lineTo(...inSpace(r, y, 0));
            }
            for (const x of [bl, br]) {
              c.moveTo(x, -halfY - 1);
              c.lineTo(x, halfY + 1);
            }
          });
          for (const x of [l + 0.34, r - 0.34]) { // Rails
            const [rx] = inSpace(x, 0, 0.94);
            pen.flat(deep(look, things.metal, 0.35), rx - 0.05, -halfY - 1, 0.1, halfY * 2 + 2);
            pen.flat(things.metal, rx - 0.05, -halfY - 1, 0.035, halfY * 2 + 2);
          }
          for (let k = floorRange[0]; k <= floorRange[1]; k++) { // Work lamps and a ladder at the back
            const [lx, ly] = inSpace(cx, yOf(k) - storey * 0.5, 1);
            const halo = ctx.createRadialGradient(lx, ly, 0.05, lx, ly, 0.7);
            halo.addColorStop(0, withAlpha(glow, 0.5));
            halo.addColorStop(1, withAlpha(glow, 0));
            pen.disc(halo, lx, ly, 0.7);
            pen.box(things.metal, lx - 0.1, ly - 0.2, 0.2, 0.1, 0.02);
            pen.ball(glow, lx, ly, 0.1, 0.13);
          }
          const [ladder] = inSpace(which ? r - 0.8 : l + 0.8, 0, 1);
          for (const dx of [-0.15, 0.15]) pen.line(light(look, abyss, 0.32), 0.045, [ladder + dx, -halfY - 1], [ladder + dx, halfY + 1]);
          pen.stroke(light(look, abyss, 0.32), 0.035, (c) => {
            for (let k = floorRange[0] * 8; k <= floorRange[1] * 8; k++) {
              c.moveTo(ladder - 0.15, inSpace(0, yOf(k / 8), 1)[1]);
              c.lineTo(ladder + 0.15, inSpace(0, yOf(k / 8), 1)[1]);
            }
          });
          for (const { foot, cabins } of groups) {
            const [ropeX] = inSpace(cx, 0, 0.5);
            const wheelY = yOf(foot - TRAVEL) - storey * 0.46;
            for (const cabin of cabins) { // Light on the walls
              const middle = yOf(cabin.floor) - 0.1 - CABIN_H / 2;
              if (Math.abs(middle) > halfY + 3) continue;
              const shine = ctx.createLinearGradient(0, middle - 2.3, 0, middle + 2.3);
              shine.addColorStop(0, withAlpha(glow, 0));
              shine.addColorStop(0.36, withAlpha(glow, night ? 0.3 : 0.4));
              shine.addColorStop(0.64, withAlpha(glow, night ? 0.3 : 0.4));
              shine.addColorStop(1, withAlpha(glow, 0));
              pen.flat(shine, l, middle - 2.3, SHAFT, 4.6);
            }
            cabins.forEach((cabin, i) => { // Ropes and counterweights
              const y = yOf(cabin.floor) - 0.1 - CABIN_H;
              for (const dx of [-0.05, 0.05]) pen.line(things.brass, 0.028, [ropeX + dx, y], [ropeX + dx, wheelY]);
              const wy = yOf(foot - TRAVEL + (foot - cabin.floor)) + 0.5 + i * 0.2;
              const wx = weightX + (which ? 1 : -1) * i * 0.34;
              pen.line(things.brass, 0.028, [wx, wheelY], [wx, wy]);
              pen.box(things.metal, wx - 0.17, wy, 0.34, 1.06, 0.02);
              for (let n = 1; n < 6; n++) pen.line(deep(look, things.metal, 0.45), 0.026, [wx - 0.15, wy + n * 0.176], [wx + 0.15, wy + n * 0.176]);
              pen.flat(things.red, wx - 0.17, wy, 0.34, 0.1);
            });
            // Springs at the foot of the shaft
            const pit = yOf(foot) - 0.05;
            if (pit > -halfY - 1 && pit < halfY + 1) for (const x of [cx - 0.5, cx + 0.5]) {
              const [sx, sy] = inSpace(x, pit, 0.5);
              pen.curve(things.brass, 0.045, Array.from({ length: 11 }, (_, n): Dot => [sx + (n % 2 ? 0.13 : -0.13), sy - n * 0.045]));
              pen.box(things.red, sx - 0.18, sy - 0.54, 0.36, 0.08, 0.02);
            }
            for (const [i, { floor, index, extra }] of cabins.entries()) {
              const bottom = yOf(floor) - 0.1;
              const rect: Rect = [cx - CABIN_W / 2, bottom - CABIN_H, cx + CABIN_W / 2, bottom];
              const [kindRoll, hueRoll, manRoll, busyRoll] = rolls(extra, 4);
              const crew = [outfitOf(look, forkRand(extra), abyss, ['none', 'cap', 'none', 'scarf']), outfitOf(look, forkRand(extra), abyss, ['none', 'brim', 'none']), outfitOf(look, forkRand(extra), abyss)];
              if (bottom < -halfY - 1.4 || rect[1] > halfY + 1.6) continue;
              const kind = index === 2 ? 5 : index === 1 ? 4 : Math.floor(kindRoll * 6);
              const hue = colors[wrap(id + i * 2 + Math.floor(hueRoll * 2) + Math.floor(firstHue * 7), colors.length)];
              const main = toned(look, hue, night ? 0.52 : single ? 0.46 : 0.46);
              const cabin: Cabin = { kind, rect, main, trim: distinct(main, [things.brass, things.paper, ink], 90), inner: night ? toned(look, lerpColor(glow, main, 0.28), 0.78) : toned(look, lerpColor(glow, main, 0.22), 0.86) };
              drawCabinBack(pen, cabin, things);
              const [px, py] = inSpace(cx, bottom, 0.5);
              const dress: Dress = (k) => crew[k];
              const isPiano = index === LOADS.length;
              const atFloor = Math.abs(floor - Math.round(floor)) < 0.001;
              const front = () => pen.clip(outline(faceOf(rect, 0.14)), () => pen.at(px, py, 1, (load) => LOADS[isPiano ? 12 : index](load, dress, things)));
              const tall = index === 14;
              if (tall) {
                drawCabinTop(pen, cabin, things);
                pen.at(px, py, 1, (load) => LOADS[index](load, dress, things));
                drawCabinFront(pen, cabin, things, which ? 1 : -1);
              } else {
                if (!isPiano || !atFloor) front();
                drawCabinFront(pen, cabin, things, which ? 1 : -1);
                drawCabinTop(pen, cabin, things);
                if (manRoll < 0.42) {
                  const [mx, my] = inSpace(cx - 0.62, bottom - CABIN_H, 0.4);
                  pen.at(mx, my - 0.02, 0.9, (body) => drawMechanic(body, crew[2], things, busyRoll < 0.55));
                }
              }
            }
            // The machine room
            const [roomTop, roomFloor] = [yOf(foot - TRAVEL - 1) + 0.09, yOf(foot - TRAVEL) - 0.09];
            if (roomFloor < -halfY - 0.4 || roomTop > halfY + 0.4) continue;
            const room = night ? toned(look, lerpColor(bg, near(look, 200, 0.4), 0.5), 0.2) : lerpColor(bg, near(look, 200, 0.6), single ? 0.3 : 0.5);
            const rect: Rect = [l, roomTop, r, roomFloor];
            const [left, ceiling, right, ground] = sidesOf(rect, 0, 0.8);
            pen.poly(room, faceOf(rect, 0.8), 0.012);
            for (const [side, by] of [[left, 0.12], [right, 0.18], [ceiling, -0.3], [ground, 0.34]] as const) pen.poly(by < 0 ? light(look, room, -by) : deep(look, room, by), side, 0.012);
            const wheel = Math.min(0.78, storey * 0.31);
            const [wx, wy] = [(ropeX + weightX) / 2, wheelY];
            for (const x of [wx - 0.5, wx + 0.5]) pen.limb(things.red, [[wx, wy], [x, roomFloor - 0.04]], [0.07, 0.09]);
            pen.ball(things.brass, wx, wy, wheel);
            pen.ball(room, wx, wy, wheel * 0.76);
            for (let n = 0; n < 6; n++) pen.line(things.brass, 0.09, [wx, wy], [wx + Math.cos(n * 1.047 + foot) * wheel * 0.8, wy + Math.sin(n * 1.047 + foot) * wheel * 0.8]);
            pen.ball(things.red, wx, wy, wheel * 0.2);
            pen.arc(things.metal, 0.05, wx, wy, wheel, Math.PI, TAU);
            const [ex, ey] = inSpace(which ? r - 0.5 : l + 0.5, roomFloor, 0.3);
            pen.at(ex, ey, 0.96, (body) => drawPerson(body, { ...outfitOf(look, forkRand(shaftAt(id, foot, 7)), room), cap: 'cap' }, upright([[0.34, -0.86], [0.2, -0.56]]), (p) => {
              p.poly(things.metal, [[0.28, -0.94], [0.42, -0.94], [0.44, -0.78], [0.26, -0.78]]);
              p.line(things.metal, 0.03, [0.42, -0.88], [0.6, -1.0]);
            }), 0, which === 1);
          }
        });
        // Floors of concrete around the machine rooms
        for (const { foot } of groups) for (const k of [foot - TRAVEL - 1, foot - TRAVEL]) pen.box(slab, l - 0.02, yOf(k) - 0.09, SHAFT + 0.04, 0.18, 0, 0.016);
      }

      // ── The cut through walls and floors
      if (strip(x0, HALL + WALL * 2)) for (let k = floorRange[0]; k <= floorRange[1]; k++) pen.box(slab, x0 + WALL - 0.02, yOf(k) - 0.09, HALL + 0.04, 0.18, 0, 0.016);
      for (const [i, x] of [x0, x0 + WALL + HALL, x0 + WALL * 2 + HALL + SHAFT].entries()) {
        if (!strip(x, WALL)) continue;
        pen.box(slab, x, -halfY - 1, WALL, halfY * 2 + 2, 0, 0.016);
        if (i === 2) continue;
        const beside = cabinsOf(col * 2 + (i ? 0 : -1)).flatMap((group) => group.cabins);
        for (let k = floorRange[0]; k <= floorRange[1]; k++) {
          const isOpen = beside.some((cabin) => Math.abs(cabin.floor - k) < 0.02);
          const door = toned(look, colors[wrap(k + i + Math.floor(firstHue * 7), colors.length)], night ? 0.46 : 0.42);
          pen.box(isOpen ? glow : door, x + 0.02, yOf(k) - 1.62, WALL - 0.04, 1.53, 0.01, 0.016);
        }
      }
    }
    // What is stuck in a door comes last
    for (let col = Math.floor((-halfX - offX) / PERIOD) - 1; offX + col * PERIOD < halfX; col++) {
      for (const which of [0, 1]) {
        const l = offX + col * PERIOD + WALL * 2 + HALL + which * (SHAFT + WALL);
        for (const { cabins } of cabinsOf(col * 2 + which)) for (const { floor, index, extra } of cabins) {
          if (index !== LOADS.length || Math.abs(floor - Math.round(floor)) > 0.001) continue;
          rolls(extra, 4);
          const crew = [outfitOf(look, forkRand(extra), abyss, ['none', 'cap', 'none', 'scarf']), outfitOf(look, forkRand(extra), abyss, ['none', 'brim', 'none'])];
          const [sx, sy] = inSpace(which ? l + SHAFT - 0.1 : l + 0.1, yOf(floor) - 0.08, 0.4);
          pen.at(sx, sy, 1.08, (scene) => drawStuckPiano(scene, (k) => crew[k], things), 0, which === 1);
        }
      }
    }
    ctx.restore();
  },
};
