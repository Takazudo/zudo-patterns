import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bridgeSize', label: 'Bridge Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'trollMood', label: 'Troll Mood (grumpy to friendly)', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'travellers', label: 'Travellers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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

function drawSheep(pen: Pen, wool: string, face: string, grazes = false) {
  const { look } = pen;
  for (const x of [-0.26, -0.12, 0.14, 0.27]) pen.limb(face, [[x, -0.26], [x + 0.01, 0]], [0.045, 0.035]);
  pen.form(wool, (c) => {
    const puffs = 11;
    for (let i = 0; i < puffs; i++) {
      const a = (i / puffs) * TAU;
      c.moveTo(Math.cos(a) * 0.36 + 0.15, -0.48 + Math.sin(a) * 0.2);
      c.arc(Math.cos(a) * 0.36, -0.48 + Math.sin(a) * 0.2, 0.15, 0, TAU);
    }
  });
  pen.disc(wool, 0, -0.48, 0.42, 0.26);
  for (const [x, y] of [[-0.2, -0.5], [0.05, -0.58], [0.0, -0.38]]) pen.arc(deep(look, wool, 0.22), 0.025, x, y, 0.08, 0.4, 3);
  const [hx, hy] = grazes ? [0.56, -0.2] : [0.5, -0.66];
  pen.at(hx, hy, 1, (h) => {
    h.limb(face, [[-0.02, -0.06], [-0.16, -0.04]], [0.04, 0.03]);
    h.blob(face, [[-0.1, -0.13], [0.06, -0.14], [0.22, 0.04], [0.16, 0.13], [0, 0.12], [-0.12, 0.02]]);
    h.disc(distinct(face, [look.pale, look.ink], 90), 0.05, -0.03, 0.022, 0.028);
    h.ball(wool, -0.06, -0.14, 0.11, 0.08);
  }, grazes ? 0.9 : 0);
}

function drawGoat(pen: Pen, coat: string, dark: string, horn: string) {
  const { look } = pen;
  for (const [x, to] of [[-0.28, -0.36], [0.2, 0.3]]) pen.limb(deep(look, coat, 0.24), [[x, -0.34], [to, -0.18], [to, 0]], [0.06, 0.04, 0.03]);
  pen.limb(coat, [[-0.38, -0.56], [-0.5, -0.7]], [0.05, 0.03]);
  pen.blob(coat, [[-0.42, -0.6], [0, -0.58], [0.3, -0.7], [0.36, -0.4], [0, -0.28], [-0.4, -0.32]]);
  for (const [x, to] of [[-0.3, -0.24], [0.24, 0.16]]) pen.limb(coat, [[x, -0.36], [to, -0.18], [to, 0]], [0.07, 0.04, 0.03]);
  pen.limb(coat, [[0.24, -0.54], [0.4, -0.86]], [0.12, 0.09]);
  pen.curve(horn, 0.055, [[0.36, -0.96], [0.3, -1.14], [0.14, -1.18]]);
  pen.blob(coat, [[0.3, -0.94], [0.44, -1.02], [0.68, -0.84], [0.66, -0.74], [0.44, -0.74], [0.32, -0.8]]);
  pen.limb(deep(look, coat, 0.3), [[0.36, -0.88], [0.22, -0.8]], [0.035, 0.025]);
  pen.facet(deep(look, coat, 0.45), [0.54, -0.75], [0.64, -0.75], [0.58, -0.56]);
  pen.disc(dark, 0.48, -0.89, 0.024, 0.03);
}

function drawSnail(pen: Pen, body: string, shell: string, swirl: string) {
  const { look } = pen;
  pen.limb(body, [[-0.6, -0.05], [-0.1, -0.09], [0.34, -0.1], [0.52, -0.34]], [0.03, 0.09, 0.1, 0.09]);
  for (const x of [0.02, 0.12]) {
    pen.curve(body, 0.035, [[0.52, -0.38], [0.56 + x, -0.52], [0.58 + x * 1.6, -0.6]]);
    pen.disc(look.ink, 0.58 + x * 1.6, -0.61, 0.028);
  }
  pen.ball(shell, -0.06, -0.38, 0.32, 0.3);
  pen.stroke(swirl, 0.05, (c) => {
    for (let i = 0; i <= 30; i++) c.lineTo(-0.06 + Math.cos(i * 0.42) * 0.25 * (1 - i / 32), -0.38 + Math.sin(i * 0.42) * 0.24 * (1 - i / 32));
  });
}

interface Things {
  fog: string;
  moss: string;
  leaf: string;
  earth: string;
  water: string;
  ripple: string;
  stone: string;
  slate: string;
  wood: string;
  white: string;
  red: string;
  blue: string;
  gold: string;
  plum: string;
  coal: string;
  lamp: string;
}

// ── Trolls, one unit tall, feet at y = 0 ─────────

type Hair = 'moss' | 'twigs' | 'shaggy' | 'flowers' | 'sapling' | 'bald' | 'plates' | 'mushrooms';

interface Breed {
  hue: number;
  level: number;
  /** Grey is mixed in, so that some are more rock than beast */
  rocky: number;
  wide: number;
  nose: 'potato' | 'root' | 'hook' | 'block';
  eyes: 1 | 2 | 3;
  hair: Hair;
  ears: number;
  tusks: boolean;
  beard: boolean;
  heads: 1 | 2;
}

const BREEDS: readonly Breed[] = [
  { hue: 130, level: 0.46, rocky: 0.1, wide: 1.1, nose: 'potato', eyes: 2, hair: 'mushrooms', ears: 0.2, tusks: true, beard: false, heads: 1 },
  { hue: 215, level: 0.5, rocky: 0.8, wide: 1.2, nose: 'block', eyes: 2, hair: 'sapling', ears: 0.08, tusks: false, beard: false, heads: 1 },
  { hue: 28, level: 0.42, rocky: 0, wide: 0.8, nose: 'root', eyes: 2, hair: 'twigs', ears: 0.26, tusks: false, beard: false, heads: 1 },
  { hue: 205, level: 0.6, rocky: 0.2, wide: 1.05, nose: 'hook', eyes: 2, hair: 'shaggy', ears: 0.24, tusks: true, beard: false, heads: 1 },
  { hue: 300, level: 0.46, rocky: 0, wide: 1, nose: 'potato', eyes: 1, hair: 'bald', ears: 0.3, tusks: true, beard: false, heads: 1 },
  { hue: 45, level: 0.6, rocky: 0.1, wide: 0.9, nose: 'root', eyes: 3, hair: 'moss', ears: 0.34, tusks: false, beard: false, heads: 1 },
  { hue: 110, level: 0.56, rocky: 0.4, wide: 1.05, nose: 'potato', eyes: 2, hair: 'moss', ears: 0.22, tusks: false, beard: true, heads: 1 },
  { hue: 225, level: 0.36, rocky: 0.35, wide: 1.15, nose: 'block', eyes: 2, hair: 'plates', ears: 0.12, tusks: true, beard: false, heads: 1 },
  { hue: 150, level: 0.6, rocky: 0, wide: 0.95, nose: 'hook', eyes: 2, hair: 'flowers', ears: 0.28, tusks: false, beard: false, heads: 1 },
  { hue: 10, level: 0.46, rocky: 0.1, wide: 1.25, nose: 'potato', eyes: 2, hair: 'moss', ears: 0.16, tusks: true, beard: false, heads: 2 },
];

interface Mien {
  /** -1 grumpy, 1 happy */
  mood: number;
  asleep: boolean;
  laughs: boolean;
}

function trollHead(pen: Pen, things: Things, breed: Breed, coat: string, { mood, asleep, laughs }: Mien, x: number, y: number, size: number, tilt: number) {
  const { look } = pen;
  const dark = deep(look, coat, 0.34);
  const pink = lerpColor(coat, things.red, look.single ? 0 : 0.35);
  const rocky = breed.rocky > 0.6;
  pen.at(x, y, size, (head) => {
    for (const side of [-1, 1]) if (breed.ears > 0.1) {
      const [ex, ey] = [side * (0.34 + breed.ears * 1.5), -0.1 - mood * 0.16];
      head.poly(coat, [[side * 0.3, -0.2], [ex, ey], [side * 0.32, 0.06]]);
      head.facet(pink, [side * 0.32, -0.12], [mix(side * 0.3, ex, 0.75), ey + 0.01], [side * 0.33, 0.02]);
    }
    if (breed.hair === 'bald') for (const side of [-1, 1]) head.limb(things.white, [[side * 0.22, -0.32], [side * 0.36, -0.5], [side * 0.3, -0.66]], [0.07, 0.05, 0.015]);
    if (rocky) head.poly(coat, [[-0.4, -0.12], [-0.28, -0.38], [0.04, -0.44], [0.34, -0.34], [0.44, 0], [0.36, 0.28], [0.06, 0.36], [-0.3, 0.3]]);
    else head.blob(coat, [[-0.42, -0.04], [-0.3, -0.34], [0, -0.42], [0.3, -0.34], [0.42, -0.04], [0.4, 0.22], [0, 0.36], [-0.4, 0.22]]);
    if (rocky) {
      head.facet(light(look, coat, 0.24), [-0.4, -0.12], [-0.28, -0.38], [0.04, -0.44], [-0.1, -0.2]);
      head.facet(dark, [0.36, 0.28], [0.44, 0], [0.3, 0.08], [0.06, 0.36]);
    }
    // Mouth
    if (laughs) {
      head.form(things.coal, (c) => {
        c.moveTo(-0.24, 0.08);
        c.quadraticCurveTo(0, 0.14, 0.26, 0.08);
        c.quadraticCurveTo(0.18, 0.34, 0, 0.33);
        c.quadraticCurveTo(-0.18, 0.34, -0.24, 0.08);
      }, 0.02);
      head.disc(things.red, 0, 0.27, 0.1, 0.05);
      for (const dx of [-0.14, 0.12]) head.box(things.white, dx, 0.1, 0.07, 0.07, 0.02, 0.012);
    } else {
      const curl = asleep ? 0.02 : mood * 0.12;
      head.curve(things.coal, 0.04, [[-0.24, 0.18 - curl], [0, 0.2 + curl * 0.5], [0.26, 0.17 - curl]]);
      if (breed.tusks) for (const side of [-1, 1]) head.poly(things.white, [[side * 0.2, 0.19 - curl * 0.6], [side * 0.12, 0.2 - curl * 0.2], [side * 0.17, 0.05 - curl * 0.6]], 0.016);
    }
    // Eyes: amber, under heavy lids
    const spots: Dot[] = breed.eyes === 1 ? [[0.02, -0.16]] : breed.eyes === 3 ? [[-0.2, -0.1], [0.02, -0.24], [0.22, -0.1]] : [[-0.17, -0.12], [0.18, -0.12]];
    const r = breed.eyes === 1 ? 0.13 : 0.085;
    if (breed.hair !== 'shaggy' || asleep) spots.forEach(([ex, ey], i) => {
      if (asleep || (laughs && breed.eyes > 1)) head.curve(things.coal, 0.035, laughs ? [[ex - r, ey + 0.03], [ex, ey - 0.05], [ex + r, ey + 0.03]] : [[ex - r, ey - 0.01], [ex, ey + 0.05], [ex + r, ey - 0.01]]);
      else {
        head.ball(things.lamp, ex, ey, r, r * 0.92, 0, 0.022);
        head.disc(things.coal, ex + r * 0.3, ey + 0.01, r * 0.45);
        head.clip((c) => c.ellipse(ex, ey, r, r * 0.92, 0, 0, TAU), () => head.facet(dark, [ex - r, ey - r], [ex + r, ey - r], [ex + r, ey - r * mix(0.1, 0.7, (mood + 1) / 2)], [ex - r, ey - r * mix(0.1, 0.7, (mood + 1) / 2)]));
        const slant = (breed.eyes === 1 ? 0 : i === 0 ? 1 : i === spots.length - 1 ? -1 : 0) * -mood * 0.06;
        head.line(things.coal, 0.05, [ex - r * 1.1, ey - r * 1.3 - slant], [ex + r * 1.1, ey - r * 1.3 + slant]);
      }
    });
    // Nose
    if (breed.nose === 'root') head.limb(pink, [[0.03, -0.06], [0.16, 0.06], [0.12, 0.22], [0.24, 0.3]], [0.085, 0.09, 0.06, 0.03]);
    else if (breed.nose === 'hook') head.blob(pink, [[-0.04, -0.12], [0.1, -0.1], [0.26, 0.08], [0.16, 0.18], [-0.08, 0.1]]);
    else if (breed.nose === 'block') head.poly(light(look, coat, 0.14), [[-0.08, -0.1], [0.12, -0.1], [0.2, 0.08], [0.06, 0.13], [-0.13, 0.08]]);
    else {
      head.ball(pink, 0.03, 0.03, 0.17, 0.13);
      head.disc(light(look, pink, 0.4), -0.03, -0.02, 0.05, 0.035);
    }
    if (breed.beard) {
      head.blob(things.white, [[-0.36, 0.1], [-0.12, 0.24], [0.14, 0.24], [0.38, 0.1], [0.34, 0.48], [0.1, 0.86], [-0.04, 0.9], [-0.3, 0.5]]);
      for (const dx of [-0.14, 0.04, 0.2]) head.curve(deep(look, things.white, 0.25), 0.02, [[dx, 0.32], [dx * 0.8, 0.5], [dx * 0.4, 0.74]]);
      head.box(things.gold, -0.1, 0.62, 0.2, 0.08, 0.03, 0.02);
    }
    crownOf(head, things, breed.hair, dark);
  }, tilt);
}

function crownOf(head: Pen, things: Things, hair: Hair, dark: string) {
  const { look } = head;
  if (hair === 'moss' || hair === 'mushrooms' || hair === 'flowers') {
    head.blob(things.moss, [[-0.44, -0.1], [-0.42, -0.34], [-0.2, -0.52], [0.1, -0.54], [0.36, -0.4], [0.44, -0.12], [0.3, -0.26], [0.16, -0.24], [0.02, -0.34], [-0.14, -0.24], [-0.28, -0.28]]);
    for (const [x, y] of [[-0.24, -0.4], [0.02, -0.46], [0.24, -0.38]]) head.disc(light(look, things.moss, 0.3), x, y, 0.07, 0.04);
  }
  if (hair === 'mushrooms') for (const [x, y, s] of [[-0.16, -0.5, 1], [0.12, -0.52, 0.72], [0.3, -0.4, 0.56]]) {
    head.box(things.white, x - 0.035 * s, y - 0.14 * s, 0.07 * s, 0.16 * s, 0.02);
    head.form(things.red, (c) => {
      c.arc(x, y - 0.12 * s, 0.15 * s, Math.PI, TAU);
      c.closePath();
    });
    for (const dx of [-0.07, 0.05]) head.disc(things.white, x + dx * s, y - 0.18 * s, 0.026 * s);
  }
  if (hair === 'flowers') for (const [x, y, k] of [[-0.3, -0.38, 0], [-0.08, -0.5, 1], [0.14, -0.5, 0], [0.34, -0.34, 1]]) {
    for (let i = 0; i < 5; i++) head.ball(k ? things.white : things.plum, x + Math.cos(i * 1.257) * 0.07, y + Math.sin(i * 1.257) * 0.07, 0.05, 0.05, 0, 0.01);
    head.disc(things.gold, x, y, 0.035);
  }
  if (hair === 'twigs') for (const [x, tx, ty] of [[-0.26, -0.5, -0.66], [-0.1, -0.16, -0.8], [0.08, 0.16, -0.72], [0.24, 0.46, -0.62]]) {
    head.limb(things.earth, [[x, -0.3], [mix(x, tx, 0.6), -0.52], [tx, ty]], [0.05, 0.035, 0.015]);
    head.ball(things.leaf, tx + 0.05, ty + 0.05, 0.08, 0.045, 0.7, 0.016);
    head.ball(things.leaf, mix(x, tx, 0.7) - 0.07, -0.54, 0.07, 0.04, -0.6, 0.016);
  }
  if (hair === 'shaggy') {
    head.form(dark, (c) => {
      c.moveTo(-0.46, 0.2);
      c.quadraticCurveTo(-0.5, -0.5, 0, -0.56);
      c.quadraticCurveTo(0.5, -0.5, 0.46, 0.2);
      for (let i = 0; i < 9; i++) c.lineTo(0.4 - i * 0.1, i % 2 ? -0.02 : -0.16);
      c.closePath();
    });
    for (const dx of [-0.26, -0.06, 0.16, 0.32]) head.curve(light(look, dark, 0.24), 0.02, [[dx * 0.4, -0.5], [dx, -0.3], [dx, -0.1]]);
  }
  if (hair === 'sapling') {
    head.blob(things.moss, [[-0.34, -0.3], [-0.1, -0.5], [0.2, -0.48], [0.38, -0.28], [0.1, -0.34]]);
    head.limb(things.white, [[0.02, -0.42], [0.06, -0.66], [0, -0.9]], [0.04, 0.03, 0.02]);
    for (const [x, y] of [[-0.14, -0.8], [0.12, -0.78], [-0.04, -0.96], [0.12, -0.96]]) head.ball(things.leaf, x, y, 0.1, 0.075, x * 3, 0.016);
  }
  if (hair === 'plates') for (const [x, s] of [[-0.24, 0.8], [0, 1.1], [0.24, 0.8]]) head.poly(things.slate, [[x - 0.13, -0.32], [x - 0.05, -0.32 - 0.3 * s], [x + 0.07, -0.3 - 0.34 * s], [x + 0.14, -0.32]]);
}

function drawTroll(pen: Pen, things: Things, breed: Breed, mien: Mien, hands: readonly [Dot, Dot], held?: (pen: Pen) => void) {
  const { look } = pen;
  const coat = lerpColor(near(look, breed.hue, look.night ? Math.min(0.68, breed.level + 0.08) : breed.level), things.stone, breed.rocky * 0.8);
  const dark = deep(look, coat, 0.3);
  const w = breed.wide;
  const rocky = breed.rocky > 0.6;
  // The tail swings when the troll is in a good mood
  pen.limb(coat, [[-0.26 * w, -0.2], [-0.62 * w, -0.14], [-0.74 * w, -0.4 - mien.mood * 0.14]], [0.06, 0.045, 0.03]);
  pen.blob(dark, [[-0.7 * w, -0.36 - mien.mood * 0.14], [-0.84 * w, -0.5 - mien.mood * 0.14], [-0.74 * w, -0.62 - mien.mood * 0.14], [-0.64 * w, -0.48 - mien.mood * 0.14]]);
  const arm = (shoulder: Dot, hand: Dot, side: number, color: string) => {
    const bend = elbow(shoulder, hand, 0.4, 0.42, side);
    pen.limb(color, [shoulder, bend, hand], [0.12, 0.085, 0.075]);
    const a = Math.atan2(hand[1] - bend[1], hand[0] - bend[0]);
    for (const da of [-0.7, -0.24, 0.24, 0.7]) pen.limb(color, [hand, [hand[0] + Math.cos(a + da) * 0.15, hand[1] + Math.sin(a + da) * 0.15]], [0.045, 0.036]);
    pen.disc(color, hand[0], hand[1], 0.075);
  };
  arm([-0.3 * w, -0.52], hands[0], -1, dark);
  for (const side of [-1, 1]) pen.blob(dark, [[side * 0.24 * w - 0.17, -0.02], [side * 0.24 * w - 0.13, -0.24], [side * 0.24 * w + 0.13, -0.24], [side * 0.24 * w + 0.2, -0.02], [side * 0.24 * w, 0.03]]);
  if (rocky) {
    pen.poly(coat, [[-0.42 * w, -0.22], [-0.44 * w, -0.5], [-0.24 * w, -0.72], [0.22 * w, -0.72], [0.42 * w, -0.5], [0.44 * w, -0.2], [0.2 * w, -0.06], [-0.24 * w, -0.06]]);
    pen.facet(light(look, coat, 0.2), [-0.44 * w, -0.5], [-0.24 * w, -0.72], [-0.02, -0.66], [-0.2 * w, -0.42]);
    pen.facet(dark, [0.44 * w, -0.2], [0.2 * w, -0.06], [0.1, -0.24], [0.3 * w, -0.4]);
    pen.curve(dark, 0.02, [[-0.2, -0.3], [-0.06, -0.24], [-0.1, -0.12]]);
  } else {
    pen.blob(coat, [[-0.42 * w, -0.24], [-0.4 * w, -0.52], [-0.2 * w, -0.72], [0.2 * w, -0.72], [0.4 * w, -0.52], [0.43 * w, -0.24], [0.2 * w, -0.05], [-0.2 * w, -0.05]]);
    pen.blob(light(look, coat, 0.26), [[-0.24 * w, -0.24], [-0.16 * w, -0.44], [0.16 * w, -0.44], [0.25 * w, -0.24], [0.1 * w, -0.1], [-0.1 * w, -0.1]], 0);
    for (const [x, y] of [[-0.32, -0.42], [-0.33, -0.28], [0.33, -0.4], [0.34, -0.27], [-0.24, -0.58], [0.26, -0.56]]) pen.curve(dark, 0.022, [[x * w - 0.04, y - 0.03], [x * w, y + 0.03], [x * w + 0.04, y - 0.03]]);
  }
  // Moss grows on the shoulders of the slow ones
  for (const side of [-1, 1]) pen.blob(things.moss, [[side * 0.42 * w, -0.44], [side * 0.36 * w, -0.64], [side * 0.18 * w, -0.72], [side * 0.26 * w, -0.52]]);
  if (breed.heads === 2) {
    trollHead(pen, things, { ...breed, hair: 'twigs', nose: 'root', tusks: false }, coat, { ...mien, mood: -mien.mood, laughs: false }, -0.27, -0.8, 0.6, -0.16);
    trollHead(pen, things, breed, coat, mien, 0.27, -0.78, 0.66, 0.12);
  } else trollHead(pen, things, breed, coat, mien, 0.02, -0.74, 0.76, mien.asleep ? 0.16 : 0);
  held?.(pen);
  arm([0.32 * w, -0.52], hands[1], 1, coat);
}

// ── Travellers, about one unit tall, on their way to the right ─────────

const POSES = {
  walk: { hip: [0, -0.45], neck: [0.04, -0.77], hands: [[0.2, -0.48], [-0.14, -0.46]], feet: [[-0.17, -0.02], [0.16, 0]] },
  wait: { hip: [0, -0.45], neck: [0.01, -0.78], hands: [[0.12, -0.46], [0.16, -0.5]], feet: [[-0.09, 0], [0.09, 0]] },
  wave: { hip: [0, -0.45], neck: [0, -0.78], hands: [[0.14, -0.44], [0.26, -1.04]], feet: [[-0.09, 0], [0.09, 0]], nod: -0.1 },
  tiptoe: { hip: [0.02, -0.48], neck: [0.14, -0.78], hands: [[0.3, -0.56], [0.26, -0.9]], feet: [[-0.2, -0.05], [0.2, 0]], nod: 0.1, soles: [0.7, 0.3] },
  carry: { hip: [0, -0.45], neck: [0.0, -0.78], hands: [[0.24, -0.6], [0.28, -0.56]], feet: [[-0.13, 0], [0.13, 0]] },
  give: { hip: [-0.06, -0.44], neck: [0.1, -0.74], hands: [[0.1, -0.44], [0.36, -0.44]], feet: [[-0.16, 0], [0.04, 0]], nod: 0.2 },
} as const satisfies Record<string, Pose>;

interface Traveller {
  wide: number;
  draw: (pen: Pen, things: Things, wears: readonly Outfit[], roll: number) => void;
}

const wheel = (pen: Pen, things: Things, x: number, y: number, r: number) => {
  pen.ball(things.wood, x, y, r);
  pen.ball(things.earth, x, y, r * 0.76, r * 0.76, 0, 0.01);
  for (let i = 0; i < 4; i++) pen.line(things.wood, 0.045, [x - Math.cos(i * 0.785) * r * 0.8, y - Math.sin(i * 0.785) * r * 0.8], [x + Math.cos(i * 0.785) * r * 0.8, y + Math.sin(i * 0.785) * r * 0.8]);
  pen.ball(things.gold, x, y, r * 0.2, r * 0.2, 0, 0.012);
};

const TRAVELLERS: readonly Traveller[] = [
  { wide: 2.5, draw: (pen, things) => { // The three goats
    pen.at(-0.85, 0, 0.62, (goat) => drawGoat(goat, things.white, things.coal, things.gold));
    pen.at(-0.12, 0, 0.8, (goat) => drawGoat(goat, things.gold, things.coal, things.white));
    pen.at(0.78, 0, 1.06, (goat) => drawGoat(goat, things.white, things.wood, things.gold));
  } },
  { wide: 1.15, draw: (pen, things, [wear]) => { // The knight has a long lance and little patience
    const steel = toned(pen.look, things.white, 0.74);
    drawPerson(pen, { ...wear, top: steel, low: deep(pen.look, steel, 0.24), shoe: steel, hat: steel, trim: things.red, cap: 'helmet', dress: 'trousers', striped: false }, { ...POSES.wait, hands: [[-0.1, -0.5], [0.24, -0.56]], mood: 'grim' }, (p) => {
      p.line(things.wood, 0.05, [0.24, 0], [0.24, -1.7]);
      p.poly(things.white, [[0.18, -1.68], [0.3, -1.68], [0.24, -1.92]]);
      p.poly(things.red, [[0.25, -1.62], [0.66, -1.48], [0.25, -1.32]]);
    });
    pen.form(things.red, (c) => {
      c.moveTo(-0.34, -0.72);
      c.lineTo(0.06, -0.72);
      c.quadraticCurveTo(0.08, -0.36, -0.14, -0.22);
      c.quadraticCurveTo(-0.36, -0.36, -0.34, -0.72);
    });
    pen.facet(things.gold, [-0.18, -0.71], [-0.1, -0.71], [-0.12, -0.26], [-0.16, -0.26]);
    pen.facet(things.gold, [-0.33, -0.56], [0.05, -0.56], [0.04, -0.48], [-0.33, -0.48]);
  } },
  { wide: 1.1, draw: (pen, things, _, roll) => pen.at(0, 0, 0.95, (snail) => { // The snail has queued since spring
    drawSnail(snail, things.gold, roll < 0.5 ? things.plum : things.red, things.white);
    snail.box(things.wood, -0.24, -0.98, 0.3, 0.2, 0.03);
    snail.arc(things.coal, 0.03, -0.09, -0.98, 0.07, Math.PI, TAU);
  }) },
  { wide: 2.9, draw: (pen, things, [wear], roll) => { // Hay, and a donkey with an opinion
    const hay = near(pen.look, 46, pen.look.night ? 0.66 : 0.76);
    pen.blob(hay, [[-1.5, -0.62], [-1.56, -1.1], [-1.1, -1.44], [-0.5, -1.4], [-0.1, -1.08], [-0.14, -0.62]]);
    for (const [x, y] of [[-1.3, -0.9], [-1, -1.16], [-0.66, -0.9], [-0.4, -1.12], [-0.9, -0.76]]) pen.line(deep(pen.look, hay, 0.3), 0.025, [x, y], [x + 0.12, y + 0.08]);
    if (roll < 0.6) pen.at(-0.8, -1.36, 0.8, (man) => drawPerson(man, { ...wear, cap: 'straw' }, { hip: [0, -0.08], neck: [-0.02, -0.42], hands: [[0.24, -0.26], [0.3, -0.3]], feet: [[0.32, 0.04], [0.26, 0.08]] }));
    pen.poly(things.wood, [[-1.62, -0.7], [-0.02, -0.7], [-0.12, -0.38], [-1.52, -0.38]]);
    pen.line(things.wood, 0.06, [-0.1, -0.5], [0.7, -0.56]);
    wheel(pen, things, -0.84, -0.28, 0.28);
    drawDonkey(pen, things, 0.78);
  } },
  { wide: 1, draw: (pen, things, [wear]) => drawPerson(pen, { ...wear, cap: 'scarf', dress: 'skirt' }, POSES.carry, (p) => { // Eggs for the market
    p.arc(things.wood, 0.035, 0.32, -0.56, 0.16, Math.PI, TAU);
    for (const x of [0.22, 0.32, 0.42]) p.ball(things.white, x, -0.52, 0.06, 0.07);
    p.poly(things.wood, [[0.12, -0.5], [0.52, -0.5], [0.46, -0.28], [0.18, -0.28]]);
  }) },
  { wide: 1.1, draw: (pen, things, [wear]) => drawPerson(pen, { ...wear, cap: 'beret' }, { ...POSES.walk, hands: [[0.3, -0.72], [0.1, -0.52]], mood: 'sing' }, (p) => { // A singer with a lute
    p.limb(things.wood, [[0.12, -0.52], [0.46, -0.78]], [0.03, 0.022]);
    p.ball(things.wood, 0.08, -0.48, 0.18, 0.13, -0.6);
    p.disc(p.look.ink, 0.1, -0.5, 0.04);
    for (const [x, y] of [[0.5, -1.2], [0.74, -1.36]]) {
      p.disc(things.coal, x, y, 0.055, 0.045);
      p.line(things.coal, 0.025, [x + 0.05, y], [x + 0.05, y - 0.2], [x + 0.14, y - 0.16]);
    }
  }) },
  { wide: 1.05, draw: (pen, things, [wear]) => { // A pedlar who carries the whole shop
    drawPerson(pen, { ...wear, cap: 'brim' }, { ...POSES.walk, neck: [0.14, -0.74], hands: [[0.34, -0.56], [0.34, -0.6]] }, (p) => p.line(things.wood, 0.045, [0.38, 0], [0.34, -1.0]));
    pen.box(things.wood, -0.52, -1.1, 0.42, 0.66, 0.05);
    pen.box(things.red, -0.56, -1.3, 0.5, 0.18, 0.08);
    pen.ball(things.gold, -0.42, -0.62, 0.1, 0.12);
    pen.box(things.blue, -0.32, -0.98, 0.14, 0.2, 0.03);
    pen.line(things.coal, 0.025, [-0.5, -0.86], [-0.6, -0.7]);
    pen.ball(things.coal, -0.62, -0.6, 0.09, 0.08);
  } },
  { wide: 1.7, draw: (pen, things, _, roll) => { // Geese never pay
    for (const [i, x] of [-0.62, 0.0, 0.58].entries()) pen.at(x, 0, i === 2 ? 0.95 : 0.8, (goose) => {
      for (const dx of [-0.08, 0.1]) goose.line(things.gold, 0.05, [dx, -0.2], [dx + 0.03, 0], [dx + 0.12, 0]);
      goose.blob(things.white, [[-0.42, -0.5], [-0.1, -0.52], [0.22, -0.46], [0.26, -0.28], [0, -0.16], [-0.26, -0.24]]);
      goose.limb(things.white, [[0.16, -0.38], [0.26, -0.64], [0.22, -0.88]], [0.13, 0.07, 0.085]);
      goose.facet(things.gold, [0.28, -0.95], [0.48, -0.86], [0.28, -0.81]);
      goose.disc(things.coal, 0.24, -0.9, 0.022);
      if (i === 2 && roll < 0.5) goose.poly(things.red, [[0.14, -0.7], [0.32, -0.7], [0.3, -0.6], [0.08, -0.46], [0.16, -0.62]]);
    });
  } },
  { wide: 1.7, draw: (pen, things, [wear]) => { // A pig on a ribbon
    drawPerson(pen, wear, POSES.walk);
    pen.curve(things.red, 0.03, [[0.2, -0.48], [0.42, -0.36], [0.62, -0.44]]);
    const pink = pen.look.single ? things.white : lerpColor(things.red, things.white, 0.6);
    for (const x of [0.52, 0.66, 0.92, 1.04]) pen.line(deep(pen.look, pink, 0.2), 0.1, [x, -0.2], [x, -0.04]);
    pen.blob(pink, [[0.42, -0.4], [0.6, -0.58], [0.95, -0.58], [1.14, -0.4], [1.02, -0.16], [0.56, -0.16]]);
    pen.ball(pink, 1.16, -0.48, 0.18, 0.17);
    pen.ball(deep(pen.look, pink, 0.16), 1.3, -0.45, 0.07, 0.08);
    pen.facet(deep(pen.look, pink, 0.2), [1.04, -0.6], [1.08, -0.76], [1.18, -0.62]);
    pen.disc(things.coal, 1.2, -0.54, 0.022);
    pen.curve(pink, 0.04, [[0.42, -0.42], [0.32, -0.5], [0.36, -0.58], [0.4, -0.5]]);
  } },
  { wide: 1.35, draw: (pen, things, [wear, other]) => { // Two children and their paper dragon
    pen.at(-0.3, 0, 0.72, (kid) => drawPerson(kid, wear, POSES.wave));
    pen.at(0.32, 0, 0.66, (kid) => drawPerson(kid, other, POSES.walk));
    pen.curve(things.coal, 0.016, [[-0.1, -0.76], [0, -1.1], [0.14, -1.34]]);
    pen.poly(things.plum, [[0.14, -1.86], [0.38, -1.58], [0.14, -1.3], [-0.1, -1.58]]);
    pen.facet(things.gold, [0.14, -1.86], [0.38, -1.58], [0.14, -1.58]);
    pen.facet(things.gold, [0.14, -1.3], [-0.1, -1.58], [0.14, -1.58]);
  } },
  { wide: 1.1, draw: (pen, things, [wear]) => drawPerson(pen, { ...wear, top: things.plum, low: things.plum, trim: things.gold, dress: 'robe', cap: 'none' }, { ...POSES.wait, hands: [[0.12, -0.46], [0.3, -0.66]] }, (p) => { // A wizard who cannot make bridges either
    p.line(things.wood, 0.045, [0.3, 0], [0.3, -1.34]);
    p.ball(things.lamp, 0.3, -1.42, 0.1);
    p.poly(things.plum, [[-0.26, -1.0], [0.26, -1.04], [0.0, -1.62]]);
    for (const [x, y] of [[-0.04, -1.14], [0.06, -1.3]]) p.disc(things.gold, x, y, 0.035);
  }) },
  { wide: 1.5, draw: (pen, things, [wear]) => { // A wheelbarrow of cheese
    drawPerson(pen, { ...wear, cap: 'cap' }, { ...POSES.walk, hands: [[0.3, -0.46], [0.32, -0.42]] });
    for (const [x, y, k] of [[0.66, -0.56, 0], [0.92, -0.56, 1], [0.79, -0.76, 0]]) {
      pen.ball(k ? things.red : things.gold, x, y, 0.17, 0.13);
      pen.disc(things.white, x, y - 0.04, 0.09, 0.045);
    }
    pen.poly(things.wood, [[0.42, -0.5], [1.16, -0.5], [1.02, -0.24], [0.56, -0.24]]);
    pen.line(things.wood, 0.05, [0.28, -0.44], [0.6, -0.34]);
    wheel(pen, things, 1.06, -0.15, 0.15);
  } },
  { wide: 1.25, draw: (pen, things) => pen.at(0, 0, 1.0, (sheep) => drawSheep(sheep, things.white, things.coal)) },
  { wide: 2.0, draw: (pen, things, [wear, other]) => { // A sofa has to get over there
    drawPerson(pen, { ...wear, striped: true }, { ...POSES.carry, hands: [[0.2, -0.56], [0.24, -0.52]] });
    pen.at(1.5, 0, 1, (man) => drawPerson(man, other, { ...POSES.carry, back: true }), 0, true);
    pen.box(things.red, 0.22, -0.86, 1.06, 0.34, [0.12, 0.12, 0, 0]);
    pen.box(light(pen.look, things.red, 0.2), 0.2, -0.62, 1.1, 0.2, 0.06);
    for (const x of [0.16, 1.2]) pen.box(things.red, x, -0.7, 0.16, 0.3, 0.07);
    pen.at(0.74, -0.62, 0.5, (cat) => drawCat(cat, things.gold, things.wood, 'sleep'));
  } },
  { wide: 1.1, draw: (pen, things, [wear]) => drawPerson(pen, { ...wear, cap: 'hood' }, POSES.carry, (p) => { // Looks for something with a lantern
    p.line(things.coal, 0.03, [0.28, -0.56], [0.32, -0.46]);
    p.disc(withAlpha(things.lamp, 0.32), 0.32, -0.34, 0.26);
    p.box(things.lamp, 0.25, -0.46, 0.14, 0.2, 0.03);
    p.box(things.coal, 0.23, -0.48, 0.18, 0.05, 0.01);
  }) },
];

function drawDonkey(pen: Pen, things: Things, x: number) {
  const coat = toned(pen.look, lerpColor(things.stone, things.earth, 0.3), pen.look.night ? 0.56 : 0.5);
  pen.at(x, 0, 0.95, (ass) => {
    ass.limb(things.coal, [[-0.42, -0.72], [-0.56, -0.46]], [0.025, 0.04]);
    for (const [from, to] of [[-0.32, -0.38], [-0.2, -0.16], [0.24, 0.2], [0.34, 0.4]]) ass.limb(coat, [[from, -0.5], [to, -0.04]], [0.08, 0.05]);
    ass.blob(coat, [[-0.46, -0.66], [-0.1, -0.76], [0.34, -0.74], [0.42, -0.5], [0.1, -0.36], [-0.38, -0.4]]);
    ass.limb(coat, [[0.3, -0.64], [0.5, -0.94]], [0.16, 0.12]);
    for (const dx of [0, 0.12]) ass.blob(coat, [[0.42 + dx, -1.04], [0.34 + dx, -1.34], [0.44 + dx, -1.4], [0.52 + dx, -1.06]]);
    ass.limb(coat, [[0.5, -1.0], [0.76, -0.82]], [0.14, 0.09]);
    ass.disc(things.white, 0.77, -0.81, 0.075, 0.07);
    ass.disc(things.coal, 0.58, -1.02, 0.026);
    ass.line(things.red, 0.07, [0.22, -0.8], [0.4, -0.42]);
  });
}

// ── Bridges over a gap of about four units. The road lies at y = ROAD, the water at 0. ─────────

const WIDE = 7.4;
const HIGH = 6.0;
const ROAD = -2.35;
/** Size of the people on the road */
const TALL = 1.16;

interface Bridge {
  deck: (x: number) => number;
  back: (pen: Pen, things: Things, moss: number) => void;
  /** What stands in front of the travellers */
  front?: (pen: Pen, things: Things) => void;
  /** Where the troll stands, how tall it may be */
  troll: readonly [number, number];
}

const hump = (rise: number, half = 2.7) => (x: number) => ROAD - (Math.abs(x) < half ? rise * (0.5 + 0.5 * Math.cos((x / half) * Math.PI)) : 0);
const profile = (deck: (x: number) => number, more: number, from = -2.7, to = 2.7, steps = 16): Dot[] => Array.from({ length: steps + 1 }, (_, i) => {
  const x = mix(from, to, i / steps);
  return [x, deck(x) + more];
});

/** Two strands that go over and under each other */
function drawBraid(pen: Pen, color: string, edge: string, path: readonly Dot[], size: number) {
  const strand = (phase: number) => path.map(([x, y], i): Dot => [x, y + (wrap(i + phase, 2) ? size : -size)]);
  for (const phase of [0, 1]) {
    pen.curve(edge, size * 1.3, strand(phase));
    pen.curve(color, size * 0.75, strand(phase));
  }
}

const spiral = (pen: Pen, color: string, x: number, y: number, r: number) => pen.stroke(color, r * 0.2, (c) => {
  for (let i = 0; i <= 26; i++) c.lineTo(x + Math.cos(i * 0.52) * r * (i / 26), y + Math.sin(i * 0.52) * r * (i / 26));
});

function stoneWork(pen: Pen, things: Things, outline: (c: Ctx) => void, arches: readonly (readonly [number, number, number])[]) {
  const { look } = pen;
  pen.form(things.stone, outline);
  pen.clip(outline, () => {
    for (let j = 0; j < 9; j++) for (let i = -6; i <= 6; i++) {
      const [x, y] = [i * 0.62 + (j % 2) * 0.31 + Math.sin(i * 5 + j * 3) * 0.06, -3.3 + j * 0.4];
      const shade = wrap(i * 7 + j * 5, 5);
      if (shade < 3) pen.flat(shade === 0 ? light(look, things.stone, 0.22) : deep(look, things.stone, shade === 1 ? 0.14 : 0.07), x + 0.03, y + 0.03, 0.54, 0.33, 0.1);
    }
    for (const x of [-2.5, -1.9, 1.8, 2.4]) pen.blob(things.moss, [[x - 0.3, -2.6], [x + 0.32, -2.6], [x + 0.2, -2.0], [x + 0.04, -1.5], [x - 0.14, -2.0]], 0);
  });
  for (const [ax, half, high] of arches) {
    const count = Math.round(half * 9);
    for (let i = 0; i < count; i++) {
      const at = (t: number, k: number): Dot => [ax - Math.cos(t * Math.PI) * half * k, 0.1 - Math.sin(t * Math.PI) * high * (1 + (k - 1) * (half / high))];
      const more = i === (count - 1) / 2 ? 1.28 : 1.2;
      pen.poly(i % 2 ? light(look, things.stone, 0.42) : light(look, things.stone, 0.16), [at(i / count, 1), at((i + 1) / count, 1), at((i + 1) / count, more), at(i / count, more)], 0.018);
    }
  }
}

const archTrace = (c: Ctx, deck: (x: number) => number, arches: readonly (readonly [number, number, number])[]) => {
  for (const point of profile(deck, 0)) c.lineTo(...point);
  c.lineTo(2.7, 0.4);
  for (const [x, half, high] of [...arches].reverse()) {
    c.lineTo(x + half, 0.4);
    c.lineTo(x + half, 0.1);
    c.ellipse(x, 0.1, half, high, 0, 0, Math.PI, true);
    c.lineTo(x - half, 0.4);
  }
  c.lineTo(-2.7, 0.4);
  c.closePath();
};

const parapet = (deck: (x: number) => number) => (pen: Pen, things: Things) => {
  const { look } = pen;
  pen.poly(light(look, things.stone, 0.08), [...profile(deck, -0.3), ...profile(deck, 0.12).reverse()]);
  drawBraid(pen, things.gold, deep(look, things.stone, 0.6), profile(deck, -0.09, -2.5, 2.5, 26), 0.075);
  pen.curve(light(look, things.stone, 0.5), 0.1, profile(deck, -0.32));
  for (const x of [-2.75, 2.75]) {
    pen.box(things.stone, x - 0.17, deck(x) - 0.62, 0.34, 0.8, 0.05);
    spiral(pen, deep(look, things.stone, 0.55), x, deck(x) - 0.28, 0.13);
  }
};

const high = hump(0.6);
const low = hump(0.3);
const sag = (x: number) => ROAD + (Math.abs(x) < 2.2 ? 0.42 * Math.cos((x / 2.2) * (Math.PI / 2)) : 0) - 0.12;

const BRIDGES: readonly Bridge[] = [
  { deck: high, troll: [0, 2.25], back: (pen, things) => stoneWork(pen, things, (c) => archTrace(c, high, [[0, 1.65, 2.25]]), [[0, 1.65, 2.25]]), front: parapet(high) },
  { deck: low, troll: [-1.12, 1.8], back: (pen, things) => stoneWork(pen, things, (c) => archTrace(c, low, [[-1.12, 0.92, 1.86], [1.12, 0.92, 1.86]]), [[-1.12, 0.92, 1.86], [1.12, 0.92, 1.86]]), front: parapet(low) },
  // A trunk that fell the right way
  { deck: () => ROAD - 0.02, troll: [0, 2.2], back: (pen, things, moss) => {
    const { look } = pen;
    for (const [x, y] of [[-3.0, -2.7], [-3.1, -2.2], [-2.9, -1.7], [-3.0, -2.4]]) pen.limb(things.earth, [[-2.4, -2.05], [mix(-2.4, x, 0.6), mix(-2.05, y, 0.4)], [x, y]], [0.16, 0.09, 0.03]);
    pen.limb(things.wood, [[-2.5, -2.02], [0, -1.98], [2.5, -2.04]], [0.38, 0.35, 0.33]);
    for (const [x, y, w] of [[-2.0, -2.16, 1.1], [-0.6, -2.08, 1.4], [1.1, -2.14, 1.0], [-1.4, -1.9, 1.2], [0.4, -1.86, 1.5]]) pen.line(deep(look, things.wood, 0.34), 0.03, [x, y], [x + w, y + 0.02]);
    pen.ball(light(look, things.wood, 0.45), 2.56, -2.04, 0.2, 0.34);
    pen.arc(things.wood, 0.03, 2.56, -2.04, 0.1, 0, TAU);
    for (const [x, w] of [[-1.7, 0.7], [0.1 + moss * 0.6, 0.5], [1.6, 0.4]]) pen.blob(things.moss, [[x - w, -2.36], [x + w, -2.36], [x + w * 0.6, -2.12], [x, -2.02], [x - w * 0.6, -2.16]]);
    pen.limb(things.wood, [[1.2, -1.8], [1.4, -1.4], [1.34, -1.1]], [0.12, 0.08, 0.05]);
    for (const [x, y] of [[1.46, -1.14], [1.24, -1.04]]) pen.ball(things.leaf, x, y, 0.13, 0.08, 0.6);
  }, front: (pen, things) => {
    for (const x of [-2.4, -0.8, 0.8, 2.4]) pen.limb(things.earth, [[x, -2.2], [x + 0.04, -2.98]], [0.055, 0.045]);
    for (const x of [-2.4, -0.8, 0.8]) pen.curve(things.white, 0.045, [[x + 0.04, -2.9], [x + 0.84, -2.68], [x + 1.64, -2.9]]);
  } },
  // Slabs on slabs
  { deck: () => ROAD - 0.02, troll: [-0.04, 2.0], back: (pen, things) => {
    const { look } = pen;
    for (const side of [-1, 1]) for (let i = 0; i < 9; i++) {
      const [w, dx] = [0.44 + Math.abs(Math.sin(i * 3.1 + side)) * 0.18, Math.sin(i * 2.3 + side) * 0.07];
      pen.box(i % 3 ? things.slate : light(look, things.slate, 0.18), side * 1.62 + dx - w, 0.2 - (i + 1) * 0.245, w * 2, 0.235, 0.05);
    }
    for (const [x, w, k] of [[-2.9, 1.8, 0], [1.1, 1.8, 0], [-1.72, 3.5, 1]] as const) {
      pen.box(k ? light(look, things.slate, 0.2) : things.slate, x, ROAD - 0.02 + (k ? 0 : 0.06), w, 0.28, 0.06);
      pen.line(light(look, things.slate, 0.5), 0.035, [x + 0.08, ROAD + 0.04 + (k ? 0 : 0.05)], [x + w - 0.1, ROAD + 0.04 + (k ? 0 : 0.05)]);
    }
    for (const x of [-1.4, 1.5]) pen.blob(things.moss, [[x - 0.3, -2.12], [x + 0.32, -2.12], [x + 0.2, -1.8], [x, -1.6], [x - 0.16, -1.84]]);
  } },
  // A roof with dragon heads
  { deck: () => ROAD - 0.04, troll: [0, 2.0], back: (pen, things) => {
    const { look } = pen;
    pen.flat(withAlpha(things.coal, 0.62), -2.3, -4.1, 4.6, 1.9);
    for (const side of [-1, 1]) {
      pen.limb(things.wood, [[side * 2.5, 0.2], [side * 1.5, -2.2]], [0.11, 0.1]);
      pen.limb(things.wood, [[side * 2.6, -1.0], [side * 0.7, -2.2]], [0.08, 0.08]);
    }
    pen.box(things.wood, -2.8, -2.4, 5.6, 0.26, 0.03);
    for (let i = 0; i < 14; i++) pen.line(deep(look, things.wood, 0.4), 0.025, [-2.6 + i * 0.4, -2.38], [-2.6 + i * 0.4, -2.16]);
  }, front: (pen, things) => {
    const { look } = pen;
    pen.box(things.wood, -2.4, -2.86, 4.8, 0.14, 0.03);
    drawBraid(pen, things.gold, deep(look, things.wood, 0.6), profile(() => -2.58, 0, -2.2, 2.2, 22), 0.08);
    for (const x of [-2.32, -0.8, 0.8, 2.32]) pen.box(things.wood, x - 0.09, -4.02, 0.18, 1.8, 0.03);
    const roof: Dot[] = [[-2.95, -3.92], [2.95, -3.92], [2.35, -4.72], [-2.35, -4.72]];
    pen.poly(things.red, roof);
    pen.clip((c) => roof.forEach((point) => c.lineTo(...point)), () => {
      for (let j = 0; j < 4; j++) for (let i = -8; i <= 8; i++) pen.arc(deep(look, things.red, 0.36), 0.026, (i + (j % 2) * 0.5) * 0.38, -4.72 + j * 0.2, 0.19, 0, Math.PI);
    });
    for (const side of [-1, 1]) {
      pen.limb(things.gold, [[side * 2.2, -4.7], [side * 2.62, -4.98], [side * 2.66, -5.24], [side * 2.96, -5.24]], [0.09, 0.08, 0.09, 0.05]);
      pen.disc(things.coal, side * 2.72, -5.26, 0.025);
    }
  } },
  // Planks and rope
  { deck: sag, troll: [0, 1.85], back: (pen, things) => {
    pen.curve(things.earth, 0.06, profile(sag, 0.1, -2.4, 2.4, 10));
  }, front: (pen, things) => {
    const { look } = pen;
    for (let i = 0; i < 13; i++) {
      const x = mix(-2.2, 2.2, i / 12);
      if (i !== 8) pen.at(x, sag(x) + 0.05, 1, (plank) => plank.box(i % 3 ? things.wood : light(look, things.wood, 0.2), -0.16, -0.06, 0.32, 0.13, 0.02), -x * 0.06);
      pen.line(things.white, 0.028, [x, sag(x)], [x, sag(x) - 0.62]);
    }
    pen.curve(things.white, 0.06, [[-2.55, -3.36], ...profile(sag, -0.62, -1.9, 1.9, 8), [2.55, -3.36]]);
    for (const side of [-1, 1]) {
      pen.limb(things.earth, [[side * 2.6, -2.1], [side * 2.58, -3.5]], [0.16, 0.14]);
      pen.ball(things.earth, side * 2.58, -3.58, 0.2, 0.17);
      pen.line(things.gold, 0.07, [side * 2.58 - 0.14, -3.2], [side * 2.58 + 0.14, -3.2]);
      spiral(pen, things.gold, side * 2.59, -2.84, 0.12);
    }
  } },
];

// ── What the toll is. Hands are given in the picture around the bridge. ─────────

interface Toll {
  mien: (mood: number) => Mien;
  /** Far hand and near hand of the troll, counted in troll heights */
  hands: (mood: number) => readonly [Dot, Dot];
  gift?: (pen: Pen, things: Things) => void;
  held?: (pen: Pen, things: Things) => void;
  payer: (pen: Pen, things: Things, wear: Outfit) => void;
}

const smiles = (mood: number): Mien => ({ mood, asleep: false, laughs: mood > 0.72 });
const REACH: Dot = [0.56, -1.12];

const TOLLS: readonly Toll[] = [
  // A cheese
  { mien: smiles, hands: (mood) => [mood > 0 ? [-0.52, -0.96] : [-0.2, -0.34], REACH], gift: (pen, things) => {
    pen.ball(things.gold, 0, -0.16, 0.26, 0.2);
    pen.disc(things.white, 0, -0.22, 0.17, 0.09);
    for (const [x, y] of [[-0.1, -0.08], [0.08, -0.05], [0.16, -0.14]]) pen.disc(deep(pen.look, things.gold, 0.4), x, y, 0.03);
  }, payer: (pen, _, wear) => drawPerson(pen, wear, POSES.give) },
  // A song
  { mien: (mood) => ({ mood: Math.max(0.2, mood), asleep: false, laughs: false }), hands: () => [[-0.62, -0.94], [0.62, -0.98]], payer: (pen, things, wear) => {
    drawPerson(pen, { ...wear, cap: 'beret' }, { ...POSES.wait, hands: [[0.32, -0.74], [0.1, -0.52]], mood: 'sing' }, (p) => {
      p.limb(things.wood, [[0.12, -0.52], [0.48, -0.8]], [0.03, 0.022]);
      p.ball(things.wood, 0.08, -0.48, 0.18, 0.13, -0.6);
      p.disc(p.look.ink, 0.1, -0.5, 0.04);
    });
    for (const [x, y] of [[0.44, -1.22], [0.72, -1.42], [0.94, -1.1]]) {
      pen.ball(things.gold, x, y, 0.07, 0.055, -0.3, 0.02);
      pen.line(things.gold, 0.035, [x + 0.06, y], [x + 0.06, y - 0.26], [x + 0.18, y - 0.2]);
    }
  } },
  // A joke, told for the second time
  { mien: (mood) => ({ mood, asleep: false, laughs: mood > -0.2 }), hands: () => [[-0.16, -0.3], [0.2, -0.28]], payer: (pen, things, wear) => drawPerson(pen, { ...wear, top: things.red, low: things.gold, trim: things.gold, cap: 'none', striped: false }, { ...POSES.wave, hands: [[-0.3, -0.98], [0.32, -0.98]], mood: 'wow' }, (p) => {
    for (const side of [-1, 1]) {
      p.limb(side < 0 ? things.red : things.gold, [[side * 0.06, -1.06], [side * 0.26, -1.24], [side * 0.38, -1.08]], [0.13, 0.08, 0.02]);
      p.ball(things.white, side * 0.39, -1.03, 0.05);
    }
    for (const [x, y] of [[-0.2, -1.5], [0.1, -1.62], [0.36, -1.44]]) p.ball(things.blue, x, y, 0.07);
  }) },
  // A button for the collection
  { mien: smiles, hands: () => [[-0.5, -0.36], REACH], gift: (pen, things) => {
    pen.ball(things.red, 0, -0.12, 0.17);
    for (const dx of [-0.05, 0.05]) pen.disc(things.white, dx, -0.12, 0.028);
  }, held: (pen, things) => {
    pen.curve(things.white, 0.02, [[-0.36, -0.5], [-0.12, -0.34], [0.14, -0.34], [0.36, -0.5]]);
    [things.red, things.gold, things.blue, things.white, things.plum].forEach((color, i) => {
      const [x, y] = [-0.28 + i * 0.14, -0.37 + Math.abs(i - 2) * -0.03];
      pen.ball(color, x, y, 0.062, 0.062, 0, 0.014);
      for (const dx of [-0.018, 0.018]) pen.disc(things.coal, x + dx, y, 0.01);
    });
  }, payer: (pen, _, wear) => drawPerson(pen, wear, POSES.give) },
  // Nothing at all: it sleeps, so everybody tiptoes past
  { mien: () => ({ mood: 0.3, asleep: true, laughs: false }), hands: () => [[-0.3, -0.2], [0.34, -0.22]], held: (pen, things) => {
    for (const [x, y, r] of [[0.46, -0.98, 0.05], [0.58, -1.12, 0.08], [0.76, -1.26, 0.11]]) pen.ball(withAlpha(things.white, 0.8), x, y, r, r, 0, 0.014);
  }, payer: (pen, _, wear) => drawPerson(pen, wear, POSES.tiptoe) },
  // A flower for a shy one, who looks through its fingers
  { mien: (mood) => ({ mood, asleep: false, laughs: false }), hands: (mood) => (mood > 0.3 ? [[-0.24, -0.6], REACH] : [[-0.5, -0.36], [0.2, -0.84]]), gift: (pen, things) => {
    pen.line(things.leaf, 0.04, [0, 0.05], [0.04, -0.3]);
    for (let i = 0; i < 6; i++) pen.ball(things.white, 0.04 + Math.cos(i * 1.047) * 0.1, -0.36 + Math.sin(i * 1.047) * 0.1, 0.06, 0.06, 0, 0.014);
    pen.disc(things.gold, 0.04, -0.36, 0.055);
  }, payer: (pen, _, wear) => pen.at(0, 0, 0.74, (kid) => drawPerson(kid, wear, POSES.give)) },
];

// ── The banks ─────────

function drawFern(pen: Pen, color: string, size: number, lean: number) {
  pen.at(0, 0, size, (fern) => {
    for (const [i, a] of [-1.05, -0.62, -0.2, 0.24, 0.66, 1.08].entries()) {
      const tone = i % 2 ? color : light(fern.look, color, 0.16);
      const spine = (t: number): Dot => [Math.sin(a + lean) * t * 0.95, -Math.cos(a + lean) * t * 0.95 + t * t * 0.3 * Math.abs(a)];
      fern.stroke(tone, 0.035, (c) => {
        for (let k = 0; k <= 6; k++) c.lineTo(...spine(k / 6));
        for (let k = 1; k < 7; k++) {
          const [x, y] = spine(k / 7);
          const reach = 0.19 * (1 - k / 8.5);
          for (const side of [-1, 1]) {
            c.moveTo(x, y);
            c.lineTo(x + Math.cos(a + lean) * reach * side + Math.sin(a) * 0.05, y + Math.sin(a + lean) * reach * side - 0.05);
          }
        }
      });
    }
  });
}

const drawPine = (pen: Pen, color: string, trunk: string, x: number, y: number, size: number) => {
  pen.line(trunk, 0.1 * size, [x, y], [x, y - 0.4 * size]);
  pen.form(color, (c) => {
    c.moveTo(x, y - 2.1 * size);
    for (const [i, side] of [[0, 1], [1, 1], [2, 1], [2, -1], [1, -1], [0, -1]] as const) {
      const [wide, foot] = [(0.26 + i * 0.16) * size, y - (1.45 - i * 0.56) * size];
      if (side > 0) {
        c.lineTo(x + wide, foot);
        c.lineTo(x + wide * 0.45, foot - 0.04 * size);
      } else {
        c.lineTo(x - wide * 0.45, foot - 0.04 * size);
        c.lineTo(x - wide, foot);
      }
    }
    c.closePath();
  }, 0);
};

// scheme-mode: semantic — bg tints the fog, foregrounds for trolls, bridges and travellers
export const trollBridgeTolls: PatternGenerator = {
  name: 'troll-bridge-tolls',
  displayName: 'Troll Bridge Tolls',
  description:
    'Under every old bridge of stone, logs or slate lives a troll of moss, roots or rock who takes a toll: a cheese, a song, a joke, a button. Goats, carts, a knight and a snail wait in line over dark water, with ferns, lanterns, braided bands and foggy hills.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bridgeSize = getParam(options, paramDefs, 'bridgeSize');
    const trollMood = getParam(options, paramDefs, 'trollMood');
    const travellers = getParam(options, paramDefs, 'travellers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.104 * bridgeSize, 18);
    const [slideX, slideY, firstBridge, firstTroll, firstToll, firstGuest, hillRoll] = rolls(forkRand(rand), 7);
    const cellAt = forkPlaces(rand);
    const day = (hue: number, level: number, after: number) => near(look, hue, night ? after : level);
    const fog = toned(look, lerpColor(bg, near(look, 205, 0.7), night ? 0.3 : 0.18), night ? 0.25 : 0.9);
    const things: Things = {
      fog,
      moss: day(110, single ? 0.62 : 0.56, 0.46),
      leaf: day(135, single ? 0.5 : 0.46, 0.5),
      earth: day(28, single ? 0.24 : 0.28, 0.24),
      water: day(215, single ? 0.17 : 0.2, 0.1),
      ripple: toned(look, near(look, 205, 0.6), night ? 0.44 : 0.62),
      stone: toned(look, lerpColor(lerpColor(ink, pale, 0.6), near(look, 210, 0.6), 0.14), night ? 0.5 : 0.62),
      slate: toned(look, lerpColor(lerpColor(ink, pale, 0.4), near(look, 215, 0.5), 0.4), night ? 0.4 : 0.44),
      wood: day(28, single ? 0.38 : 0.44, 0.44),
      white: toned(look, pale, night ? 0.9 : 0.98),
      red: day(6, single ? 0.44 : 0.48, 0.54),
      blue: day(215, single ? 0.32 : 0.44, 0.54),
      gold: day(45, single ? 0.76 : 0.74, 0.76),
      plum: day(300, single ? 0.5 : 0.44, 0.52),
      coal: toned(look, ink, 0.05),
      lamp: near(look, 45, night ? 0.88 : 0.84),
    };
    const clothes = single ? [things.white, things.red, things.gold] : [things.red, things.gold, things.blue, things.white, things.plum];
    const meadow = day(115, single ? 0.4 : 0.42, 0.28);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.022);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const offY = mix(-0.4, 2.6, slideY);
    const [left, right] = [-halfX - 1, halfX + 1];

    for (let row = Math.floor((-halfY - offY) / HIGH) - 1; row <= Math.ceil((halfY - offY) / HIGH) + 1; row++) {
      const water = offY + row * HIGH;
      const offX = (slideX + wrap(row, 2) / 2) * WIDE;
      if (water - 5.6 > halfY || water + 1.6 < -halfY) continue;
      const phase = rolls(cellAt(row, 0, 9), 3);
      const hill = (x: number, k: number) => Math.sin(x * 0.42 + phase[k] * TAU) * 0.42 + Math.sin(x * 0.93 + phase[(k + 1) % 3] * TAU + hillRoll * 3) * 0.2;
      const ridge = (k: number, base: number, color: string) => pen.form(color, (c) => {
        c.moveTo(left, water + 0.3);
        for (let x = left; x <= right + 0.3; x += 0.3) c.lineTo(x, water + base + hill(x, k) - (k === 1 ? 0.5 : 0) * Math.sin((x - offX) * (TAU / WIDE)));
        c.lineTo(right + 0.3, water + 0.3);
        c.closePath();
      }, 0);
      const mist = (y: number, high: number, strength: number) => {
        const veil = ctx.createLinearGradient(0, water + y, 0, water + y + high);
        veil.addColorStop(0, withAlpha(fog, 0));
        veil.addColorStop(0.7, withAlpha(fog, strength));
        veil.addColorStop(1, withAlpha(fog, strength * 0.7));
        pen.flat(veil, left, water + y, right - left, high);
      };
      const cols: number[] = [];
      for (let col = Math.floor((left - offX) / WIDE - 0.5); (col - 0.6) * WIDE + offX < right; col++) cols.push(col);

      // Hills in the fog
      ridge(0, -4.75, fog);
      ridge(0, -4.45, lerpColor(fog, meadow, 0.2));
      for (const col of cols) for (let i = 0; i < 5; i++) {
        const [dx, size] = rolls(cellAt(row, col, 20 + i), 2);
        const x = offX + (col - 0.5 + (i + dx) / 5) * WIDE;
        drawPine(pen, lerpColor(fog, meadow, 0.34), lerpColor(fog, meadow, 0.34), x, water - 4.0 + hill(x, 0), 0.5 + size * 0.34);
      }
      mist(-4.6, 1.6, 0.8);
      ridge(1, -3.5, lerpColor(fog, meadow, 0.46));
      for (const col of cols) for (let i = 0; i < 3; i++) {
        const [dx, size] = rolls(cellAt(row, col, 30 + i), 2);
        const x = offX + (col - 0.5 + (i + 0.2 + dx * 0.6) / 3) * WIDE;
        drawPine(pen, lerpColor(fog, things.leaf, 0.66), lerpColor(fog, things.earth, 0.6), x, water - 2.7 + hill(x, 1) * 0.5, 0.8 + size * 0.4);
      }
      // More of them come down through the fog
      for (const col of cols) for (let i = 0; i < 4; i++) {
        const place = cellAt(row, col, 50 + i);
        const [dx, there, lean, what] = rolls(place, 4);
        const wear = outfitOf(look, forkRand(place), lerpColor(fog, meadow, 0.46), ['none', 'hood', 'brim', 'cap'], clothes);
        if (there * 0.9 > travellers) continue;
        const x = offX + (col - 0.5 + (i + 0.2 + dx * 0.6) / 4) * WIDE;
        const y = water - 3.44 + hill(x, 1) - 0.5 * Math.sin((x - offX) * (TAU / WIDE));
        const veil = (color: string) => lerpColor(color, fog, 0.36);
        pen.at(x, y, 0.62, (p) => {
          if (what < 0.25) drawSheep(p, veil(things.white), veil(things.coal));
          else if (what < 0.4) drawGoat(p, veil(things.gold), veil(things.coal), veil(things.white));
          else drawPerson(p, { ...wear, skin: veil(wear.skin), hair: veil(wear.hair), top: veil(wear.top), low: veil(wear.low), shoe: veil(wear.shoe), hat: veil(wear.hat), trim: veil(wear.trim) }, POSES.walk, what > 0.75 ? (h) => {
            h.line(veil(things.wood), 0.05, [-0.3, -0.92], [0.24, -0.62]);
            h.ball(veil(things.red), -0.36, -0.86, 0.17, 0.16);
          } : undefined);
        }, 0, lean < 0.5);
      }
      mist(-3.4, 2.4, 0.86);

      for (const col of cols) {
        const middle = offX + col * WIDE;
        const place = cellAt(row, col);
        const [flip, moss, moodRoll, crowdRoll, orderRoll, giftRoll, sizeRoll, sideRoll, lampRoll, smallRoll, paidRoll] = rolls(place, 11);
        const wears = Array.from({ length: 8 }, () => outfitOf(look, forkRand(place), lerpColor(fog, meadow, 0.46), ['none', 'cap', 'brim', 'hood', 'scarf', 'beret', 'none', 'none'], clothes));
        const bridge = BRIDGES[wrap(col * 5 + row * 2 + Math.floor(firstBridge * BRIDGES.length), BRIDGES.length)];
        const breed = BREEDS[wrap(col * 3 + row * 4 + Math.floor(firstTroll * BREEDS.length), BREEDS.length)];
        const toll = TOLLS[wrap(col * 5 + row * 3 + Math.floor(firstToll * TOLLS.length), TOLLS.length)];
        const mood = clamp((trollMood * 1.7 - 0.75) + (moodRoll - 0.5) * 0.7, -1, 1);

        pen.at(middle, water, 1, (scene) => {
          // Ground on both sides, down to the water
          for (const side of [-1, 1]) {
            const bank: Dot[] = [[side * (WIDE / 2 + 0.05), ROAD], [side * 2.45, ROAD], [side * 2.2, ROAD + 0.2], [side * 2.36, ROAD + 0.8], [side * 2.0, -0.9], [side * 1.86, 0.4], [side * (WIDE / 2 + 0.05), 0.4]];
            scene.poly(things.earth, bank, 0);
            scene.clip((c) => bank.forEach((point) => c.lineTo(...point)), () => {
              for (const [x, y, r] of [[2.7, -1.5, 0.34], [3.3, -1.0, 0.42], [2.4, -0.5, 0.38], [3.0, -0.2, 0.4], [3.55, -1.9, 0.3], [3.6, -0.3, 0.34]]) scene.ball(deep(look, things.stone, 0.16 + wrap(x * 7 + moss * 3, 1) * 0.2), side * (x + (moss - 0.5) * 0.3), y + (sideRoll - 0.5) * 0.24, r, r * 0.72, side * 0.2, 0.02);
              scene.blob(meadow, [[side * 1.9, ROAD - 0.2], [side * 3.9, ROAD - 0.2], [side * 3.9, ROAD + 0.5], [side * 3.2, ROAD + 0.36], [side * 2.8, ROAD + 0.66], [side * 2.36, ROAD + 0.36]], 0);
            });
          }
          // Somebody lives in the bank
          if (smallRoll < 0.6) scene.at(sideRoll < 0.5 ? -3.12 : 3.12, 0.02, 1, (home) => {
            const paint = sideRoll * 4 % 2 < 1 ? things.red : things.gold;
            home.ball(things.stone, 0, -0.62, 0.62, 0.68);
            home.ball(paint, 0, -0.6, 0.48, 0.54);
            for (const dx of [-0.24, 0, 0.24]) home.line(deep(look, paint, 0.34), 0.03, [dx, -0.6 - Math.sqrt(0.24 - dx * dx)], [dx, -0.1]);
            home.ball(things.lamp, 0, -0.76, 0.16);
            home.line(things.coal, 0.035, [-0.16, -0.76], [0.16, -0.76]);
            home.line(things.coal, 0.035, [0, -0.92], [0, -0.6]);
            home.disc(things.coal, 0.3, -0.5, 0.045);
          });
          bridge.back(scene, things, moss);

          // The queue
          const facing = flip < 0.5 ? 1 : -1;
          scene.at(0, 0, 1, (road) => {
            const show = (x: number, draw: (pen: Pen) => void) => road.at(x, bridge.deck(x * facing) + 0.02, TALL, draw);
            let x = 0.72;
            show(x, (p) => toll.payer(p, things, wears[0]));
            x -= 0.66;
            for (let i = 0; i < 4; i++) {
              const guest = TRAVELLERS[wrap(Math.floor(firstGuest * 15) + col * 4 + row * 7 + i * (orderRoll < 0.5 ? 1 : 4), TRAVELLERS.length)];
              const room = guest.wide * TALL;
              const spot = x - room / 2;
              if (spot - room / 2 < -WIDE / 2 - 0.1) break;
              // The last in the queue leave first when it gets quiet
              if (0.1 + crowdRoll * 0.34 + i * 0.2 < travellers) show(spot, (p) => guest.draw(p, things, [wears[1 + i * 2] ?? wears[1], wears[2 + i] ?? wears[2]], giftRoll));
              x -= room + 0.06;
            }
            if (paidRoll < travellers) show(2.6, (p) => {
              if (paidRoll < 0.3) TRAVELLERS[2].draw(p, things, wears, giftRoll);
              else drawPerson(p, wears[7], paidRoll < 0.6 ? POSES.wave : POSES.walk);
            });
          }, 0, facing < 0);
          bridge.front?.(scene, things);

          // Lanterns on the banks
          for (const side of [-1, 1]) if (lampRoll < 0.5 === side < 0 || lampRoll > 0.8) {
            const x = side * 3.18;
            scene.disc(withAlpha(things.lamp, 0.22), x + 0.26, ROAD - 1.02, 0.56);
            scene.disc(withAlpha(things.lamp, 0.3), x + 0.26, ROAD - 1.02, 0.34);
            scene.limb(things.earth, [[x, ROAD + 0.3], [x, ROAD - 1.3], [x + 0.26, ROAD - 1.36]], [0.055, 0.045, 0.035]);
            scene.line(things.coal, 0.025, [x + 0.26, ROAD - 1.34], [x + 0.26, ROAD - 1.2]);
            scene.box(things.lamp, x + 0.15, ROAD - 1.18, 0.22, 0.3, 0.05);
            scene.poly(things.coal, [[x + 0.1, ROAD - 1.16], [x + 0.42, ROAD - 1.16], [x + 0.26, ROAD - 1.32]]);
          }

          // The troll
          const [tx, tall] = bridge.troll;
          const size = tall * mix(0.92, 1.02, sizeRoll);
          const hands = toll.hands(mood);
          scene.at(tx, 0.22, size, (figure) => {
            drawTroll(figure, things, breed, toll.mien(mood), hands, toll.held && ((p) => toll.held?.(p, things)));
          }, 0, facing < 0, 0.012);
          if (toll.gift && hands[1] === REACH) scene.at(tx + facing * REACH[0] * size, 0.22 + REACH[1] * size - 0.12, 1.15, (gift) => toll.gift?.(gift, things));
          // Bridges with two arches have a second lodger
          if (tx < -0.5) scene.at(1.14, 0.22, 1.5 * mix(0.85, 1, moss), (figure) => drawTroll(figure, things, BREEDS[wrap(col + row * 3 + 4, BREEDS.length)], { mood, asleep: false, laughs: false }, mood > 0 ? [[-0.3, -0.3], [0.5, -0.98]] : [[-0.22, -0.32], [0.24, -0.3]]), 0, facing > 0, 0.014);
        });
      }

      // Dark water over the feet
      pen.flat(things.water, left, water - 0.02, right - left, 2);
      pen.flat(withAlpha(things.ripple, 0.5), left, water - 0.02, right - left, 0.045);
      for (const col of cols) {
        const middle = offX + col * WIDE;
        const [a, b, c, d] = rolls(cellAt(row, col, 1), 4);
        for (const [dx, dy, w] of [[-1.3 + a, 0.2, 0.8], [0.3 + b * 0.8, 0.3, 1.1], [-2.6 + c, 0.46, 0.9], [1.8 + d, 0.52, 0.8], [-0.6 + d * 0.6, 0.6, 1.0]]) pen.line(things.ripple, 0.032, [middle + dx, water + dy], [middle + dx + w, water + dy]);
        for (const r of [1.0, 1.36]) pen.stroke(withAlpha(things.ripple, 0.7), 0.03, (path) => path.ellipse(middle, water + 0.04, r, r * 0.12, 0, 0.1, Math.PI - 0.1));
        // Reflections of the lanterns
        for (let i = 0; i < 4; i++) pen.line(withAlpha(things.lamp, 0.6 - i * 0.12), 0.045, [middle + 3.3 - 0.16 + i * 0.03, water + 0.14 + i * 0.13], [middle + 3.3 + 0.2 - i * 0.03, water + 0.14 + i * 0.13]);
      }

      // The near bank, with ferns, toadstools, stones and small trolls
      const shore = (x: number) => water + 0.9 + Math.sin((x - offX) * (TAU / WIDE) + 1.4) * 0.16 + Math.sin(x * 1.7 + phase[0] * 5) * 0.05;
      pen.form(meadow, (c) => {
        for (let x = left; x <= right + 0.3; x += 0.3) c.lineTo(x, shore(x));
        c.lineTo(right + 0.3, water + 3);
        c.lineTo(left, water + 3);
        c.closePath();
      }, 0.03);
      for (const col of cols) {
        const middle = offX + col * WIDE;
        for (let i = 0; i < 5; i++) {
          const [what, dx, size, lean, moodRoll, breedRoll] = rolls(cellAt(row, col, 40 + i), 6);
          const x = middle + (-0.5 + (i + 0.2 + dx * 0.6) / 5) * WIDE;
          const y = shore(x) + 0.2;
          if (what < 0.5) pen.at(x, y + 0.1, 1, (p) => drawFern(p, things.leaf, 0.75 + size * 0.4, (lean - 0.5) * 0.4));
          else if (what < 0.64) pen.at(x, y, 0.8 + size * 0.5, (p) => {
            for (const [mx, s] of [[0, 1], [0.3, 0.66], [-0.26, 0.54]]) {
              p.box(things.white, mx - 0.06 * s, -0.36 * s, 0.12 * s, 0.4 * s, 0.04);
              p.form(things.red, (c) => {
                c.moveTo(mx - 0.26 * s, -0.3 * s);
                c.quadraticCurveTo(mx, -0.82 * s, mx + 0.26 * s, -0.3 * s);
                c.closePath();
              });
              for (const [px, py] of [[-0.09, -0.4], [0.06, -0.48], [0.13, -0.36]]) p.disc(things.white, mx + px * s, py * s, 0.035 * s);
            }
          });
          else if (what < 0.76) pen.at(x, y + 0.06, 1, (p) => { // A carved stone
            p.blob(things.stone, [[-0.36, 0], [-0.32, -0.66], [-0.06, -0.98 - size * 0.2], [0.26, -0.7], [0.36, 0]]);
            spiral(p, deep(look, things.stone, 0.6), -0.02, -0.56, 0.2);
            drawBraid(p, things.gold, deep(look, things.stone, 0.6), Array.from({ length: 6 }, (_, k): Dot => [-0.24 + k * 0.1, -0.17]), 0.05);
          });
          else { // Small ones watch from the ferns
            const small = BREEDS[Math.floor(breedRoll * BREEDS.length)];
            const mood = clamp(trollMood * 1.7 - 0.7 + (moodRoll - 0.5) * 0.7, -1, 1);
            pen.at(x, y + 0.34, 1.05 + size * 0.3, (p) => drawTroll(p, things, { ...small, heads: 1, beard: false }, { mood, asleep: false, laughs: mood > 0.6 }, mood > 0.1 ? [[-0.4, -0.3], [0.5, -0.96]] : [[-0.3, -0.24], [0.3, -0.24]]), 0, lean < 0.5, 0.018);
            pen.form(meadow, (c) => {
              c.moveTo(x - 0.8, y + 0.7);
              c.quadraticCurveTo(x, y - 0.16, x + 0.8, y + 0.7);
              c.closePath();
            }, 0);
            pen.at(x - 0.42, y + 0.4, 1, (p) => drawFern(p, things.leaf, 0.5, 0));
          }
        }
      }
    }
    ctx.restore();
  },
};
